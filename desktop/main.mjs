import { runAccess } from './run-access.mjs'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, session, shell } from 'electron'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { createQuotaClient } from './volc-quota.mjs'
import { createBagaQuotaClient, resolveBagaConfig, ancestorConfigCandidates, getBagaConfigStatus, saveBagaConfig, clearBagaConfig } from './baga-quota.mjs'
import { createContextUsage } from './context-usage.mjs'
import { createAgentQuota } from './agent-quota.mjs'
import { createAppUpdater } from './app-updater.mjs'
import { createPendingInputTracker } from './pending-input.mjs'
import { probeClaudeWindow } from './claude-window.mjs'
import { antigravityEnv, initProxyConfig, getProxyStatus, setProxyConfig } from './antigravity-env.mjs'
import { createCatalog } from './catalog.mjs'
import { readSharedChat } from './shared-chat.mjs'
import { Store, routeTargets } from './store.mjs'
import { execute, availability, respondAgentInteraction, syncCodexProject, setCodexThreadName } from './agents.mjs'
import { respondDesktopInteraction, focusDesktopApp, cancelDesktopBackground, ensureDesktopProject, readDesktopTitle, setDesktopTitle, readDesktopContext, readDesktopActiveCascades, attachDesktopWatcher, desktopApp, readDesktopAccount, antigravityAccountKey } from './antigravity-desktop.mjs'
import { initClients, inventory, updates, upgrade, isUpgrading, binary, dirs } from './clients.mjs'
import { ccSwitchSummary } from './ccswitch.mjs'
import { listFiles, listSubdirs, previewFile, listAgentSkills, resolveLocalFilePath, getGitStatus, getFileDiff, opensAsProgram } from './workspace.mjs'
import { checkAppUpdate } from './app-update.mjs'
import { createHistorySearch } from './history-search.mjs'
import { antigravityRoute, LOCAL_AG_CLI, syncRoomExternal, listCodexSessions, searchAntigravityWithStatus, listExternalSessions, loadExternalSessionTurns, findClaudeTranscript } from './sync.mjs'
import { generateTitleWithCodex, looksLikeSmartTitle, appendClaudeTitle } from './auto-title.mjs'
import { distillRoomBoard } from './board-distill.mjs'
import { formatWorkspaceFactsBlock } from './context-facts.mjs'
import { startProcessGuard, shutdownProcesses } from './process-manager.mjs'
import { IS_MAC, IS_WIN, joinPathEnv } from './platform.mjs'
import { normalizeRunProgress } from './run-progress.mjs'

app.setName('OminiHive')
protocol.registerSchemesAsPrivileged([
  { scheme: 'ominihive-preview', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])
const root = fileURLToPath(new URL('../', import.meta.url))
const page = path.join(root, 'dist/index.html')
let win, store, timer, activeRoomId = '', contextUsage, liveSizeTimer = null, lastLiveSig = ''
const jobs = new Map()
const bgRunning = new Map()
const roomBgTasks = new Map()
let lastBgTasksSig = ''
let bgTasksInflight = false
let bgTasksTimer = null
// Messages the user explicitly stopped: late events from a background watcher must not revive them.
const stoppedMsgIds = new Set()
// room:agent -> in-flight desktop cancellation, so an "interrupt and send" waits for it.
const bgCancels = new Map()
// Waiting interactions surfaced in the sidebar even when the room is hidden.
const pendingInputs = createPendingInputTracker()
// Most recent explicit access mode used per room:agent (used only within this session; defaults to 'workspace').
const lastRoomAccess = new Map()
const attachingCascades = new Set()

function createDesktopEventSink({
  room,
  family,
  agent,
  access,
  msgId,
  sessionKey = agent,
  getCascadeId,
  setCascadeId,
  job = null,
  onCompleted = null
}) {
  const key = room + ':' + agent
  return (type, value) => {
    if (stoppedMsgIds.has(msgId)) return
    // Native progress (thinking/streaming/tool-args deltas) updates liveness and the last
    // confirmed phase, but is deliberately not rendered as a log line or step.
    if (type === 'progress') {
      const ts = Date.now()
      const progress = normalizeRunProgress(value, ts)
      if (progress) {
        const bg = bgRunning.get(key)
        const prev = job?.progress || (bg && bg.msgId === msgId ? bg.progress : null)
        const progressChanged = !prev
          || prev.phase !== progress.phase
          || prev.label !== progress.label
          || prev.detail !== progress.detail
          || Boolean(prev.alert) !== Boolean(progress.alert)
        if (job) {
          job.lastActivityAt = ts
          job.progress = progress
        }
        if (bg && bg.msgId === msgId) {
          bg.lastActivityAt = ts
          bg.progress = progress
        }
        const lastPush = job ? (job.lastProgressPushAt || 0) : (bg?.lastProgressPushAt || 0)
        if (progressChanged || ts - lastPush >= 2000) {
          if (job) job.lastProgressPushAt = ts
          if (bg && bg.msgId === msgId) bg.lastProgressPushAt = ts
          changed({ tree: true })
        }
      }
      return
    }
    if (type !== 'context' && type !== 'title') {
      const ts = Date.now()
      if (job) job.lastActivityAt = ts
      const bg = bgRunning.get(key)
      if (bg && bg.msgId === msgId) bg.lastActivityAt = ts
    }
    if (type === 'title') {
      const clean = String(value || '').trim()
      const st = store.roomTitleState(room)
      if (clean && st && !st.title_locked && !st.title_auto && store.autoTitleRoom(room, clean, 1)) {
        changed({ tree: true })
        void writeBackTitle(room, clean, { skipAgents: [agent] }).catch(() => {})
      }
      return
    }
    if (type === 'session' && agent === 'Antigravity' && setCascadeId) {
      setCascadeId(String(value || ''))
    }
    if (type === 'context') {
      contextUsage.update(room, agent, value && typeof value === 'object' ? value : {})
      changed({ contextRoom: room })
      return
    }
    if (type === 'bgTasks') {
      const list = Array.isArray(value) ? value : []
      if (list.length > 0) roomBgTasks.set(room, list)
      else roomBgTasks.delete(room)
      lastBgTasksSig = JSON.stringify([...roomBgTasks.entries()].sort((a, b) => a[0].localeCompare(b[0])))
      changed({ tree: true })
      return
    }
    if (type === 'status') {
      const isLive = value === '执行中'
      contextUsage.setLive(room, agent, isLive)
      if (isLive) {
        watchLiveSizes()
        const nowBg = Date.now()
        const prevBg = bgRunning.get(key)
        bgRunning.set(key, {
          room,
          family,
          access,
          agent,
          msgId,
          cascadeId: getCascadeId(),
          startedAt: prevBg?.startedAt || job?.startedAt || nowBg,
          lastActivityAt: nowBg,
          progress: prevBg?.progress || job?.progress
        })
        store.setStatus(msgId, '执行中')
      } else {
        if (bgRunning.get(key)?.msgId === msgId) bgRunning.delete(key)
        // Late background callbacks finish asynchronously after the main turn; keep their original position.
        store.finish(msgId, String(value || '完成'), { promote: false })
        // Background desktop turns finish after run() returned; name the room once they do.
        void autoNameRoom(room)
        onCompleted?.()
      }
      changed()
      return
    }
    if (type === 'log') {
      const hadPending = pendingInputs.hasForMessage(msgId)
      if (pendingInputs.track(room, { id: msgId, agent }, value)) {
        const promoted = !hadPending && pendingInputs.hasForMessage(msgId) && store.bumpMessageToBottom(msgId)
        changed(promoted ? { tree: true, messageRoom: room } : { tree: true })
      }
    }
    store.record(msgId, room, type === 'session' ? sessionKey : agent, type, value)
    changed(type === 'session' ? { tree: true, messageRoom: room } : { messageRoom: room })
  }
}

async function attachLiveAntigravityRoom(roomId, cascadeId) {
  if (!store || !roomId || !cascadeId) return false
  const agent = 'Antigravity'
  const key = roomId + ':' + agent
  if (jobs.has(key) || bgRunning.has(key) || bgCancels.has(key) || attachingCascades.has(key)) return false
  const targetMsg = store.findLiveAttachMessage(roomId, agent, cascadeId)
  if (!targetMsg || stoppedMsgIds.has(targetMsg.id) || targetMsg.status === '已停止') return false
  if (!targetMsg.session && cascadeId) {
    store.run('UPDATE messages SET session=?, rev=COALESCE(rev,0)+1 WHERE id=?', cascadeId, targetMsg.id)
  }
  const family = store.get('SELECT parent_room FROM rooms WHERE id=?', roomId)?.parent_room || roomId
  const access = lastRoomAccess.get(key) || 'workspace'
  attachingCascades.add(key)
  try {
    const onFollowup = createDesktopEventSink({
      room: roomId,
      family,
      agent,
      access,
      msgId: targetMsg.id,
      getCascadeId: () => cascadeId,
      onCompleted: () => {
        setTimeout(() => { void syncRoom(roomId, { force: true }) }, 1800)
        setTimeout(() => { void syncRoom(roomId, { force: true }) }, 6000)
      }
    })
    return await attachDesktopWatcher({ cascadeId, onFollowup, accessMode: access })
  } catch {
    return false
  } finally {
    attachingCascades.delete(key)
  }
}

function stopBackground(key) {
  const bg = bgRunning.get(key)
  if (!bg) return null
  bgRunning.delete(key)
  contextUsage?.setLive(bg.room, bg.agent, false)
  stoppedMsgIds.add(bg.msgId)
  if (stoppedMsgIds.size > 200) stoppedMsgIds.delete(stoppedMsgIds.values().next().value)
  store.finish(bg.msgId, '已停止')
  if (pendingInputs.clearForMessage(bg.msgId)) changed({ tree: true })
  if (!bg.cascadeId) return null
  const p = cancelDesktopBackground(bg.cascadeId).catch(() => false).finally(() => {
    if (bgCancels.get(key)?.promise === p) bgCancels.delete(key)
  })
  bgCancels.set(key, { ...bg, promise: p })
  return p
}
const syncInflight = new Map()
const lastSyncAt = new Map()
const previewTokens = new Map()
const previewPathToUrl = new Map()

function issuePreviewUrl(filePath, ext = '.pdf') {
  const cleanExt = /^\.[a-z0-9]{1,8}$/i.test(ext || '') ? ext.toLowerCase() : '.bin'
  const existing = previewPathToUrl.get(filePath)
  if (existing) return existing
  const token = randomUUID()
  const url = `ominihive-preview://file/${token}${cleanExt}`
  previewTokens.set(token, filePath)
  previewPathToUrl.set(filePath, url)
  if (previewTokens.size > 512) {
    const first = previewTokens.keys().next().value
    if (first) {
      const oldPath = previewTokens.get(first)
      previewTokens.delete(first)
      if (oldPath) previewPathToUrl.delete(oldPath)
    }
  }
  return url
}

function allRunning() {
  const map = new Map()
  for (const j of jobs.values()) {
    map.set(j.room + ':' + j.agent, {
      room: j.room,
      agent: j.agent,
      startedAt: j.startedAt,
      lastActivityAt: j.lastActivityAt,
      ...(j.progress ? { progress: j.progress } : {})
    })
  }
  for (const j of bgRunning.values()) {
    const k = j.room + ':' + j.agent
    const prev = map.get(k)
    const useBg = (j.lastActivityAt || 0) >= (prev?.lastActivityAt || 0)
    const progress = useBg ? (j.progress || prev?.progress) : (prev?.progress || j.progress)
    map.set(k, {
      room: j.room,
      agent: j.agent,
      startedAt: prev?.startedAt || j.startedAt,
      lastActivityAt: Math.max(prev?.lastActivityAt || 0, j.lastActivityAt || 0) || j.startedAt,
      ...(progress ? { progress } : {})
    })
  }
  return [...map.values()]
}

/** Session key for the desktop app's signed-in account; the first account seen keeps the legacy key. */
async function antigravityDesktopSessionKey() {
  const email = await readDesktopAccount()
  if (!email) return 'Antigravity'
  const file = path.join(app.getPath('userData'), 'antigravity-account.json')
  let home = ''
  try { home = String(JSON.parse(readFileSync(file, 'utf8'))?.home || '') } catch {}
  if (!home) {
    home = email
    try { writeFileSync(file, JSON.stringify({ home })) } catch {}
  }
  return antigravityAccountKey(email, home)
}

async function refreshAntigravityBgTasks() {
  if (!store || bgTasksInflight) return
  bgTasksInflight = true
  try {
    const rows = store.all("SELECT room, native FROM sessions WHERE (agent='Antigravity' OR agent LIKE 'Antigravity:acct:%') AND native!=''")
    if (!rows.length) {
      if (roomBgTasks.size > 0) {
        roomBgTasks.clear()
        lastBgTasksSig = ''
        changed({ tree: true })
      }
      return
    }
    const cascadeToRooms = new Map()
    const priorityIds = []
    for (const r of rows) {
      const id = String(r.native || '')
      if (!id) continue
      if (!cascadeToRooms.has(id)) cascadeToRooms.set(id, [])
      cascadeToRooms.get(id).push(r.room)
      if (r.room === activeRoomId || roomBgTasks.has(r.room)) priorityIds.push(id)
    }
    const res = await readDesktopActiveCascades([...cascadeToRooms.keys()], { priorityIds }).catch(() => null)
    if (!res) return
    const byCascade = res.tasksByCascade || {}
    const activeCascades = res.activeCascades || []
    const next = new Map()
    for (const [cid, tasks] of Object.entries(byCascade)) {
      if (!Array.isArray(tasks) || !tasks.length) continue
      for (const rid of (cascadeToRooms.get(cid) || [])) {
        next.set(rid, tasks)
      }
    }
    const nextSig = JSON.stringify([...next.entries()].sort((a, b) => a[0].localeCompare(b[0])))
    if (nextSig !== lastBgTasksSig) {
      lastBgTasksSig = nextSig
      roomBgTasks.clear()
      for (const [k, v] of next) roomBgTasks.set(k, v)
      changed({ tree: true })
    }
    for (const cid of new Set([...activeCascades, ...Object.keys(byCascade)])) {
      for (const rid of (cascadeToRooms.get(cid) || [])) {
        void attachLiveAntigravityRoom(rid, cid).catch(() => {})
      }
    }
  } catch {} finally {
    bgTasksInflight = false
  }
}

async function syncRoom(roomId, { force = false } = {}) {
  if (!roomId || !store) return 0
  if (syncInflight.has(roomId)) return syncInflight.get(roomId)
  const now = Date.now()
  if (!force && now - (lastSyncAt.get(roomId) || 0) < 1500) return 0
  const busy = new Set(allRunning().filter(j => j.room === roomId).map(j => j.agent))
  const p = syncRoomExternal(store, roomId, busy)
    .then(added => {
      lastSyncAt.set(roomId, Date.now())
      if (added > 0) changed({ tree: true, messageRoom: roomId, board: true })
      return added
    })
    .catch(() => 0)
    .finally(() => syncInflight.delete(roomId))
  syncInflight.set(roomId, p)
  return p
}

function syncExternalProjects(cwd, projectName = '') {
  if (!cwd) return
  void syncCodexProject(cwd, projectName).catch(() => null)
  void ensureDesktopProject({ cwd, projectName }).catch(() => null)
}

// room\nagent\nnative -> title already written to that native session (avoids repeats).
const titleWritten = new Map()

// Pushes a room title into every native client session bound to the room. Sessions that don't
// exist yet or are busy are skipped and picked up after a later turn, since this runs again then.
async function writeBackTitle(roomId, title, { custom = false, skipAgents = [] } = {}) {
  const st = store.roomTitleState(roomId)
  if (!st || !title) return
  const busy = new Set(allRunning().filter(j => j.room === roomId).map(j => j.agent))
  await Promise.all(store.listSessions(roomId).map(async ({ agent, native }) => {
    if (!native || skipAgents.includes(agent)) return
    const key = roomId + '\n' + agent + '\n' + native
    if (!custom && titleWritten.get(key) === title) return
    let ok = false
    try {
      // Provider-specific sessions live in separate homes or CLIs that native clients don't show.
      if (agent === 'Codex') ok = await setCodexThreadName(native, title)
      else if (agent === 'Antigravity') ok = await setDesktopTitle(native, title)
      else if (agent.split(':')[0] === 'Claude' && !busy.has('Claude')) {
        ok = appendClaudeTitle(findClaudeTranscript(native, st.dir), native, title, { custom })
      }
    } catch {}
    if (ok) titleWritten.set(key, title)
  }))
}

const autoNaming = new Set()
const namingAttempts = new Map()
const MAX_NAMING_ATTEMPTS = 3

// Replaces the "first words of the message" title with a summary as soon as the first message
// is sent (not after a reply: a long or stopped first turn would otherwise leave it unnamed).
// Antigravity names its own conversations, so when it takes part its title wins; otherwise Codex
// generates one. Called again after every turn: retries a failed attempt (bounded) and writes the
// title back to native sessions that didn't exist or were busy the first time.
async function autoNameRoom(roomId) {
  if (!store || autoNaming.has(roomId)) return
  const st = store.roomTitleState(roomId)
  if (!st || st.title_locked) return
  if (st.title_auto > 0) {
    await writeBackTitle(roomId, st.title).catch(() => {})
    return
  }
  const first = store.get("SELECT body FROM messages WHERE room=? AND author='我' ORDER BY time, rowid LIMIT 1", roomId)
  if (!first?.body) return
  if ((namingAttempts.get(roomId) || 0) >= MAX_NAMING_ATTEMPTS) return
  namingAttempts.set(roomId, (namingAttempts.get(roomId) || 0) + 1)
  autoNaming.add(roomId)
  try {
    const usesAntigravity = () => store.listSessions(roomId).some(s => s.agent === 'Antigravity') ||
      allRunning().some(j => j.room === roomId && j.agent === 'Antigravity')
    if (usesAntigravity()) {
      for (let i = 0; i < 15; i++) {
        const now = store.roomTitleState(roomId)
        if (!now || now.title_locked) return
        if (now.title_auto > 0) {
          await writeBackTitle(roomId, now.title, { skipAgents: ['Antigravity'] })
          return
        }
        // The Antigravity session id only appears once its turn has started.
        const ag = store.listSessions(roomId).find(s => s.agent === 'Antigravity' && s.native)
        const t = ag ? String(await readDesktopTitle(ag.native).catch(() => '') || '').trim() : ''
        if (looksLikeSmartTitle(t, first.body)) {
          if (store.autoTitleRoom(roomId, t, 1)) changed()
          await writeBackTitle(roomId, t, { skipAgents: ['Antigravity'] })
          return
        }
        await new Promise(r => setTimeout(r, 2000))
      }
    }
    await initClients()
    const exe = binary('Codex')
    if (!exe) return
    const reply = store.get("SELECT body FROM messages WHERE room=? AND author<>'我' AND body<>'' ORDER BY time, rowid LIMIT 1", roomId)
    const title = await generateTitleWithCodex({ exe, env: await antigravityEnv(agentEnv()), task: first.body, reply: reply?.body || '' })
    if (!title) return
    const now = store.roomTitleState(roomId)
    if (!now || now.title_locked || now.title_auto > 0) return
    if (store.autoTitleRoom(roomId, title, 2)) changed({ tree: true })
    await writeBackTitle(roomId, title)
  } catch {} finally {
    autoNaming.delete(roomId)
  }
}

function agentEnv() {
  const env = { ...process.env, PATH: joinPathEnv(dirs) }
  for (const k of Object.keys(env)) if ((k.startsWith('CODEX_') && k !== 'CODEX_HOME') || k === 'CLAUDECODE') delete env[k]
  return env
}

/** While an agent runs, a silent tool call still grows its session file; poll sizes so the UI stays live. */
function watchLiveSizes() {
  if (liveSizeTimer) return
  liveSizeTimer = setInterval(() => {
    const sig = contextUsage.liveSignature()
    if (!sig) { clearInterval(liveSizeTimer); liveSizeTimer = null; lastLiveSig = ''; return }
    if (sig !== lastLiveSig) { lastLiveSig = sig; changed({ allContext: true }) }
  }, 2000)
  liveSizeTimer.unref?.()
}

let pendingChange = null

function changed(scope) {
  if (!pendingChange) {
    pendingChange = {
      tree: false,
      allMessages: false,
      messageRooms: new Set(),
      allContext: false,
      contextRooms: new Set(),
      board: false
    }
  }
  if (!scope) {
    pendingChange.tree = true
    pendingChange.allMessages = true
    pendingChange.allContext = true
    pendingChange.board = true
  } else {
    if (scope.tree) pendingChange.tree = true
    if (scope.allMessages) pendingChange.allMessages = true
    if (scope.messageRoom) pendingChange.messageRooms.add(scope.messageRoom)
    if (scope.allContext) pendingChange.allContext = true
    if (scope.contextRoom) pendingChange.contextRooms.add(scope.contextRoom)
    if (scope.board) pendingChange.board = true
  }
  if (!timer) timer = setTimeout(() => {
    timer = null
    const batch = pendingChange
    pendingChange = null
    if (win && !win.isDestroyed() && batch) {
      win.webContents.send('changed', {
        tree: batch.tree,
        allMessages: batch.allMessages,
        messageRooms: batch.allMessages ? [] : [...batch.messageRooms],
        allContext: batch.allContext,
        contextRooms: batch.allContext ? [] : [...batch.contextRooms],
        board: batch.board
      })
    }
  }, 60)
}

function handle(name, fn) {
  ipcMain.handle(name, (event, ...args) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(page).href) {
      throw Error('无效的页面来源')
    }
    return fn(...args)
  })
}

function saveAttachments(images) {
  if (!Array.isArray(images) || !images.length) return []
  const dir = path.join(app.getPath('userData'), 'attachments')
  mkdirSync(dir, { recursive: true })
  const saved = []
  for (const img of images.slice(0, 8)) {
    const m = String(img?.dataUrl || '').match(/^data:([^;]*);base64,(.*)$/i)
    if (!m) continue
    const mimeType = (m[1] || 'application/octet-stream').toLowerCase()
    const base64 = m[2]
    const isImage = mimeType.startsWith('image/')
    const rawName = path.basename(String(img.name || '')).replace(/[\\/:*?"<>|]/g, '_')
    const nameExt = path.extname(rawName).slice(0, 16)
    const fallbackExt = isImage
      ? (mimeType.includes('png') ? '.png' : mimeType.includes('webp') ? '.webp' : mimeType.includes('gif') ? '.gif' : '.jpg')
      : ''
    const ext = nameExt || fallbackExt
    const filePath = path.join(dir, randomUUID() + ext)
    writeFileSync(filePath, Buffer.from(base64, 'base64'))
    saved.push({
      path: filePath,
      mimeType,
      isImage,
      base64: isImage ? base64 : '',
      name: rawName || ((isImage ? 'image' : 'file') + ext),
      preview: ''
    })
  }
  return saved
}

async function run(room, text, allowWrite, modelOrPrefs = '', effort = '', targetAgents = '', images = [], options = {}) {
  const direct = store.get('SELECT dm_agent FROM rooms WHERE id=?', room)?.dm_agent
  const { agents: parsedAgents, isAll } = direct ? { agents: [direct], isAll: false } : routeTargets(text, targetAgents)
  const avail = availability()
  const roomScope = Array.isArray(targetAgents) && targetAgents.length ? targetAgents : null
  const agents = isAll
    ? parsedAgents.filter(a => avail[a] && (!roomScope || roomScope.includes(a)))
    : parsedAgents
  return runAgents({ room, text, agents, targetAgents, allowWrite, modelOrPrefs, effort, images, isResume: false, options })
}

async function resumeRun(room, allowWrite, modelOrPrefs = '', effort = '', targetAgents = '', options = {}) {
  const rawList = Array.isArray(targetAgents) ? targetAgents : (targetAgents ? [targetAgents] : [])
  const avail = availability()
  const agents = [...new Set(rawList.filter(a => avail[a]))]
  return runAgents({ room, text: '', agents, targetAgents, allowWrite, modelOrPrefs, effort, images: [], isResume: true, options })
}

async function runAgents({ room, text, agents, targetAgents, allowWrite, modelOrPrefs = '', effort = '', images = [], isResume = false, options = {} }) {
  const avail = availability()
  if (!agents.length) throw Error('未找到可用的 Agent CLI')
  const prefs = typeof modelOrPrefs === 'object' && modelOrPrefs !== null ? modelOrPrefs : null
  const discussion = store.get('SELECT parent_room,dm_agent FROM rooms WHERE id=?', room)
  const direct = discussion?.dm_agent
  if (direct && (agents.length !== 1 || agents[0] !== direct)) throw Error('私聊仅可发送给 ' + direct)
  const family = discussion?.parent_room || room
  const accessByAgent = new Map()
  for (const agent of agents) {
    const access = runAccess(direct, options?.directAccess, prefs?.[agent], allowWrite)
    accessByAgent.set(agent, access)
    const key = room + ':' + agent
    if (jobs.has(key)) throw Error(agent + ' 正在当前讨论中执行，请稍候或先停止')
    if (isUpgrading(agent)) throw Error(agent + ' 正在更新，请稍后发送')
    if (!avail[agent]) throw Error('未找到 ' + agent + ' CLI')
    const m = prefs ? (prefs[agent]?.model || '') : modelOrPrefs
    if (typeof m !== 'string' || m.length > 200) throw Error('无效的模型')
  }
  // Reserve every target synchronously, before the first await, so a second send
  // arriving while we sync/prepare cannot start a duplicate run of the same agent.
  const reserved = new Map()
  const nowStart = Date.now()
  for (const agent of agents) {
    const entry = { room, family, agent, access: accessByAgent.get(agent), controller: new AbortController(), startedAt: nowStart, lastActivityAt: nowStart }
    jobs.set(room + ':' + agent, entry)
    reserved.set(agent, entry)
  }
  changed()
  let runs
  let agRoute
  let savedImages
  try {
    const contextMode = options?.contextMode === 'isolated' ? 'isolated' : 'shared'
    // Never block sending on external transcript sync: kick it off in the background if idle,
    // and bound the git facts lookup so user & agent bubbles render immediately.
    void syncRoom(room)
    const [gitFacts] = await Promise.all([
      !direct && contextMode === 'shared'
        ? Promise.race([
            store.getRoomFactsAsync(room).then(f => f?.git || null).catch(() => null),
            new Promise(r => setTimeout(() => r(null), 100))
          ])
        : Promise.resolve(null),
      // Interrupting a background Antigravity turn: cancel it in the desktop app first,
      // otherwise the new turn is rejected because the session is still running.
      Promise.all(agents.map(agent => stopBackground(room + ':' + agent) || bgCancels.get(room + ':' + agent)?.promise))
    ])
    savedImages = isResume ? [] : saveAttachments(images)
  const sessionKeys = {}
  const freshAgents = new Set()
  for (const agent of agents) {
    const pv = prefs?.[agent]?.provider || ''
    if (agent === 'Antigravity') {
      agRoute = await antigravityRoute(store.listSessions(room), pv,
        () => desktopApp() ? antigravityDesktopSessionKey() : 'Antigravity')
      sessionKeys[agent] = agRoute.key
    } else if (pv) {
      sessionKeys[agent] = agent + ':p:' + pv
    } else if (agent === 'Claude') {
      try {
        const cfgFile = path.join(homedir(), '.claude', 'settings.json')
        if (existsSync(cfgFile)) {
          const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'))
          const baseUrl = String(cfg?.env?.ANTHROPIC_BASE_URL || '').trim()
          if (baseUrl) {
            const host = new URL(baseUrl).host.toLowerCase()
            if (host && host !== 'api.anthropic.com') sessionKeys.Claude = 'Claude:route:' + host
          }
        }
      } catch {}
    }
    if (prefs?.[agent]?.fresh) freshAgents.add(agent)
  }
    const promptOptions = { contextMode, gitFacts: gitFacts || { isRepo: false, branch: '', files: [], totalChanged: 0 } }
    runs = isResume
      ? store.startResume(room, agents, sessionKeys, freshAgents, promptOptions)
      : store.startBatch(room, text, targetAgents, agents, savedImages, sessionKeys, freshAgents, promptOptions)
    // Paint the newly inserted user & agent bubbles immediately before launching child CLIs.
    changed()
    // Name the room right away from the message; it doesn't need to wait for a reply.
    if (!isResume) void autoNameRoom(room)
  } catch (e) {
    for (const [agent, entry] of reserved) {
      if (jobs.get(room + ':' + agent) === entry) jobs.delete(room + ':' + agent)
    }
    changed()
    throw e
  }
  await Promise.all(runs.map(async item => {
    const key = room + ':' + item.agent
    const job = reserved.get(item.agent)
    const controller = job.controller
    let cascadeId = item.agent === 'Antigravity' ? (item.session || '') : ''
    changed()
    const m = prefs ? (prefs[item.agent]?.model || '') : modelOrPrefs
    const ef = prefs ? (prefs[item.agent]?.effort || '') : effort
    const pv = prefs ? (prefs[item.agent]?.provider || '') : ''
    const fast = item.agent === 'Codex' && Boolean(prefs?.[item.agent]?.fast)
    const access = job.access
    lastRoomAccess.set(key, access)
    const canWrite = access !== 'read-only'
    contextUsage.setLive(room, item.agent, true)
    watchLiveSizes()
    const sink = createDesktopEventSink({
      room,
      family,
      agent: item.agent,
      access,
      msgId: item.id,
      sessionKey: item.sessionKey,
      getCascadeId: () => cascadeId,
      setCascadeId: id => { cascadeId = id },
      job
    })
    try {
      await execute({
        ...item,
        images: savedImages,
        model: m,
        effort: ef,
        fast,
        providerId: pv,
        agRoute: item.agent === 'Antigravity' ? agRoute : undefined,
        write: canWrite,
        access,
        signal: controller.signal,
        emit: sink
      })
      if (bgRunning.get(key)?.msgId !== item.id && !stoppedMsgIds.has(item.id)) {
        store.finish(item.id, '完成')
      }
      store.markSeen(room, item.sessionKey, item.seenRowid)
      if (!controller.signal.aborted && !stoppedMsgIds.has(item.id)) store.markDelivered(room, item.sessionKey, item.deliveredIds)
      setTimeout(() => { void syncRoom(room, { force: true }) }, 1800)
      setTimeout(() => { void syncRoom(room, { force: true }) }, 6000)
    } catch (e) {
      if (bgRunning.get(key)?.msgId === item.id) bgRunning.delete(key)
      store.record(item.id, room, item.agent, 'log', e.message)
      store.finish(item.id, controller.signal.aborted ? '已停止' : '失败')
    } finally {
      pendingInputs.clearForMessage(item.id)
      if (jobs.get(key) === job) jobs.delete(key)
      if (bgRunning.get(key)?.msgId !== item.id) contextUsage.setLive(room, item.agent, false)
      changed()
    }
  }))
  void autoNameRoom(room)
}

function winTitleBarOverlay(isDark = nativeTheme.shouldUseDarkColors) {
  return {
    color: '#00000000',
    symbolColor: isDark ? '#f0eeea' : '#181715',
    height: 48
  }
}

function openWindow() {
  const isDark = nativeTheme.shouldUseDarkColors
  const frameOpts = IS_MAC
    ? {
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 16, y: 15 },
        vibrancy: 'sidebar',
        visualEffectState: 'active',
        backgroundColor: '#00000000'
      }
    : IS_WIN
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: winTitleBarOverlay(isDark),
          backgroundColor: isDark ? '#141413' : '#f7f5f0',
          icon: path.join(root, 'assets/OminiHive.ico')
        }
      : {
          backgroundColor: isDark ? '#141413' : '#f7f5f0'
        }

  win = new BrowserWindow({
    title: 'OminiHive',
    width: 1220,
    height: 820,
    minWidth: 780,
    minHeight: 560,
    ...frameOpts,
    webPreferences: {
      preload: path.join(root, 'desktop/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.on('focus', () => { if (activeRoomId) void syncRoom(activeRoomId) })
  win.loadFile(page)
}

if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(async () => {
  protocol.handle('ominihive-preview', req => {
    try {
      const u = new URL(req.url)
      const token = decodeURIComponent(u.pathname.replace(/^\/+/, '')).replace(/\.[^./]+$/i, '')
      const filePath = previewTokens.get(token)
      if (!filePath || !existsSync(filePath)) return new Response('Not Found', { status: 404 })
      return net.fetch(pathToFileURL(filePath).href)
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
  })
  startProcessGuard()
  initProxyConfig(app.getPath('userData'))
  await initClients()
  store = new Store(path.join(app.getPath('userData'), 'workspace.sqlite'))
  contextUsage = createContextUsage({
    file: path.join(app.getPath('userData'), 'context-usage.json'),
    readAntigravityContext: id => readDesktopContext(id),
    probeWindow: async (_agent, model) => probeClaudeWindow({ exe: binary('Claude'), env: await antigravityEnv(agentEnv()), model }),
    onChange: () => changed()
  })
  const arkName = IS_WIN ? 'arkcli.exe' : 'arkcli'
  const arkBinary = app.isPackaged ? path.join(process.resourcesPath, arkName) : path.join(root, 'node_modules/.cache/ominihive', arkName)
  const quota = createQuotaClient(arkBinary)
  const bagaCacheFile = path.join(app.getPath('userData'), 'baga-config.json')
  const bagaResolveOpts = () => ({
    configPaths: [
      path.join(root, 'baga.config.json'),
      ...ancestorConfigCandidates(path.dirname(process.execPath), 'baga.config.json', 7)
    ],
    cacheFile: bagaCacheFile,
    env: process.env
  })
  const bagaClient = createBagaQuotaClient({
    resolveConfig: () => resolveBagaConfig(bagaResolveOpts())
  })
  const agentQuota = createAgentQuota({
    binary,
    volcClient: existsSync(arkBinary) ? quota : null,
    bagaClient,
    file: path.join(app.getPath('userData'), 'agent-quota.json'),
    env: async () => antigravityEnv(agentEnv())
  })
  // Warm the cache before the window asks, so the status bar is filled on first paint.
  void agentQuota.read(false)
  const appUpdater = createAppUpdater({
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    platform: process.platform,
    userData: app.getPath('userData'),
    version: app.getVersion(),
    fetchImpl: (url, opts) => net.fetch(url, opts),
    quit: () => app.quit(),
    onProgress: progress => {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('app-update-progress', progress)
    }
  })
  appUpdater.cleanup()
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  handle('tree', () => ({
    ...store.tree(),
    agents: availability(),
    running: allRunning(),
    bgTasks: Object.fromEntries(roomBgTasks),
    needsInput: pendingInputs.tree()
  }))
  handle('messages', room => { activeRoomId = room; void syncRoom(room); void refreshAntigravityBgTasks(); return store.messages(room) })
  // Streaming refreshes: only changed rows. External-client sync runs on the first load
  // of a room (empty `known`) and on the renderer's periodic syncRoom, not on every delta.
  handle('messagesDelta', (room, known) => {
    const first = !known || !Object.keys(known).length
    if (first || activeRoomId !== room) { activeRoomId = room; void syncRoom(room); void refreshAntigravityBgTasks() }
    return store.messagesDelta(room, known && typeof known === 'object' ? known : {})
  })
  handle('syncRoom', room => syncRoom(room, { force: true }))
  handle('add', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择本地项目', properties: ['openDirectory'] })
    if (r.canceled) return null
    const id = store.project(r.filePaths[0])
    const proj = store.get('SELECT dir, name FROM projects WHERE id=?', id)
    if (proj?.dir) syncExternalProjects(proj.dir, proj.name)
    return id
  })
  // Projects are synced when a folder is added and on every Codex/Antigravity turn; not per new room.
  handle('room', (id, boardScope) => store.room(id, boardScope))
  handle('directRoom', (parent, agent, withExchange = false) => {
    const id = store.directRoom(parent, agent)
    changed({ tree: true })
    return { id, exchange: withExchange ? store.latestExchange(parent) : '' }
  })
  handle('refreshDirectBackground', id => store.refreshDirectBackground(id))
  handle('renameProject', (id, name) => {
    store.renameProject(id, name)
    const proj = store.get('SELECT dir, name FROM projects WHERE id=?', id)
    if (proj?.dir) syncExternalProjects(proj.dir, proj.name)
    changed()
  })
  handle('reorderProjects', ids => {
    store.reorderProjects(ids)
    changed()
  })
  handle('listSubdirs', projectId => {
    const proj = store.get('SELECT dir FROM projects WHERE id=?', projectId)
    return proj?.dir ? listSubdirs(proj.dir) : []
  })
  handle('setRoomSubdir', (roomId, subdir) => {
    const next = store.setRoomSubdir(roomId, subdir)
    changed()
    return next
  })
  handle('renameRoom', (id, title) => {
    store.renameRoom(id, title)
    changed()
    const st = store.roomTitleState(id)
    if (st?.title) void writeBackTitle(id, st.title, { custom: true })
  })
  // Listing and typing must not supersede each other's worker requests.
  const listCli = createHistorySearch()
  handle('externalSessions', async projectId => {
    const proj = store.get('SELECT dir FROM projects WHERE id=?', projectId)
    return listExternalSessions(proj?.dir || '', listCli)
  })
  handle('searchCodexSessions', (projectId, query) => {
    const project = store.get('SELECT dir FROM projects WHERE id=?', projectId)
    return listCodexSessions(project?.dir || '', query)
  })
  const searchCli = createHistorySearch()
  handle('searchAntigravitySessions', async (projectId, query) => {
    const project = store.get('SELECT dir FROM projects WHERE id=?', projectId)
    return searchAntigravityWithStatus(project?.dir || '', query, searchCli)
  })
  handle('importSharedChat', async (projectId, url) => {
    const chat = await readSharedChat(url, (endpoint, options) => net.fetch(endpoint, options))
    const id = store.importRoom(projectId, { ...chat, shared: true })
    changed()
    return id
  })
  handle('importSession', async (projectId, item) => {
    const proj = store.get('SELECT id, dir FROM projects WHERE id=?', projectId)
    if (!proj) throw Error('未找到对应项目')
    const agent = String(item?.agent || '')
    const nativeId = String(item?.nativeId || '')
    if (!agent || !nativeId) throw Error('无效的会话参数')
    const cli = agent === 'Antigravity' && item?.source === 'cli'
    const turns = await loadExternalSessionTurns(agent, nativeId, proj.dir, cli ? 'cli' : 'desktop')
    if ((agent === 'Codex' || agent === 'Antigravity') && !turns.length) throw Error('本机会话索引中有此记录，但未读到可导入的消息。')
    const roomId = store.importRoom(projectId, {
      agent,
      nativeId,
      sessionKey: cli ? LOCAL_AG_CLI : agent,
      title: item?.title || `导入自 ${agent}`,
      turns
    })
    changed()
    return roomId
  })
  handle('remove', (kind, id) => { store.remove(kind, id); changed(); return store.tree() })
  handle('volcQuota', quota.read)
  handle('agentQuota', (force, provider) => provider ? agentQuota.readOne(String(provider), Boolean(force)) : agentQuota.read(Boolean(force)))
  handle('agentQuotaCached', () => agentQuota.peek())
  handle('volcLogin', async () => {
    const res = await quota.login()
    void agentQuota.readOne('Volcengine', true)
    return res
  })
  handle('getClaudeQuotaConfig', () => getBagaConfigStatus(bagaResolveOpts()))
  handle('setClaudeQuotaConfig', async cfg => {
    saveBagaConfig(bagaCacheFile, cfg, bagaResolveOpts())
    const quotaRes = await agentQuota.readOne('Claude', true)
    return { config: getBagaConfigStatus(bagaResolveOpts()), quota: quotaRes }
  })
  handle('clearClaudeQuotaConfig', async () => {
    clearBagaConfig(bagaCacheFile)
    const quotaRes = await agentQuota.readOne('Claude', true)
    return { config: getBagaConfigStatus(bagaResolveOpts()), quota: quotaRes }
  })
  handle('contextUsage', room => {
    const id = String(room || '')
    if (!id) return {}
    const bindings = store.all('SELECT agent, native FROM sessions WHERE room=?', id)
    void contextUsage.hydrate(id, bindings).then(touched => { if (touched) changed({ contextRoom: id }) })
    return contextUsage.snapshot(id)
  })
  handle('clients', inventory)
  handle('ccSwitch', ccSwitchSummary)
  handle('getProxyConfig', () => getProxyStatus(agentEnv()))
  handle('setProxyConfig', async cfg => {
    setProxyConfig(cfg)
    return getProxyStatus(agentEnv())
  })
  handle('files', (roomId, relDir = '') => {
    const dir = store.roomDir(roomId)
    return dir ? listFiles(dir, relDir) : []
  })
  handle('gitStatus', roomId => {
    const dir = store.roomDir(roomId)
    return dir ? getGitStatus(dir) : { isRepo: false, branch: '', files: {}, dirs: {}, changes: [] }
  })
  handle('fileDiff', (roomId, filePath) => {
    const dir = roomId ? store.roomDir(roomId) : ''
    return dir ? getFileDiff(dir, filePath) : { hasDiff: false, isUntracked: false, rawDiff: '' }
  })
  handle('boardGet', roomId => store.getBoard(String(roomId || '')))
  handle('boardSetScope', (roomId, scope) => {
    const board = store.setBoardScope(String(roomId || ''), String(scope || 'shared'))
    changed()
    return board
  })
  handle('boardImportProject', (roomId, itemIds) => {
    const res = store.importProjectBoard(String(roomId || ''), Array.isArray(itemIds) ? itemIds : null)
    changed()
    return res
  })
  handle('boardSetEnabled', (roomId, enabled) => {
    const board = store.setBoardEnabled(String(roomId || ''), Boolean(enabled))
    changed()
    return board
  })
  handle('boardAddItem', (roomId, item) => {
    const res = store.addBoardItem(String(roomId || ''), item || {})
    changed()
    return res
  })
  handle('boardUpdateItem', (roomId, itemId, patch) => {
    const res = store.updateBoardItem(String(roomId || ''), String(itemId || ''), patch || {})
    changed()
    return res
  })
  handle('boardRemoveItem', (roomId, itemId) => {
    const board = store.removeBoardItem(String(roomId || ''), String(itemId || ''))
    changed()
    return board
  })
  handle('boardDistill', async (roomId, opts = {}) => {
    const rid = String(roomId || '')
    const msgs = store.messages(rid).filter(m => m.status !== '执行中' && String(m.body || '').trim())
    if (!msgs.length) throw Error('当前讨论尚无足够对话可供提炼')
    await initClients()
    const binaries = { Codex: binary('Codex'), Claude: binary('Claude'), Kimi: binary('Kimi') }
    if (!binaries.Codex && !binaries.Claude && !binaries.Kimi) {
      throw Error('未检测到可用的本地 CLI（Codex / Claude / Kimi），请手动添加共识条目')
    }
    const existing = store.getBoard(rid)
    const factsBlock = formatWorkspaceFactsBlock(await store.getRoomFactsAsync(rid))
    const { items, engine, model, distilledBy } = await distillRoomBoard({
      binaries,
      env: await antigravityEnv(agentEnv()),
      messages: msgs,
      existingItems: existing.items,
      factsBlock,
      preferredAgent: String(opts?.agent || ''),
      preferredModel: String(opts?.model || ''),
      preferredModelLabel: String(opts?.modelLabel || '')
    })
    if (!items.length) throw Error('未能从当前对话提炼出结构化共识，请稍后重试或手动钉选')
    const { board, addedCount } = store.applyDistilledBoard(rid, items, distilledBy)
    changed()
    return { board, engine, model, distilledBy, addedCount }
  })
  handle('roomFacts', roomId => store.getRoomFactsAsync(String(roomId || '')))
  handle('previewFile', async (roomId, filePath) => {
    const dir = roomId ? store.roomDir(roomId) : ''
    const res = await previewFile(dir, filePath, { preferStreamUrl: true })
    if (res && res.kind === 'pdf' && res.pdfFilePath) {
      const { pdfFilePath, ...rest } = res
      return { ...rest, dataUrl: issuePreviewUrl(pdfFilePath, '.pdf') }
    }
    if (res && res.kind === 'image' && res.imageFilePath) {
      const { imageFilePath, ...rest } = res
      return { ...rest, dataUrl: issuePreviewUrl(imageFilePath, path.extname(imageFilePath) || '.png') }
    }
    return res
  })
  handle('agentSkills', roomId => {
    const dir = roomId ? store.roomDir(roomId) : ''
    return listAgentSkills(dir)
  })
  handle('updates', updates)
  handle('appVersion', () => app.getVersion())
  handle('checkAppUpdate', () => checkAppUpdate({
    currentVersion: app.getVersion(),
    fetchImpl: (url, opts) => net.fetch(url, opts)
  }))
  handle('downloadAppUpdate', async () => {
    const info = await checkAppUpdate({
      currentVersion: app.getVersion(),
      fetchImpl: (url, opts) => net.fetch(url, opts)
    })
    if (!info.hasUpdate) throw Error('当前已是最新版本')
    return appUpdater.download(info)
  })
  handle('appUpdateState', () => appUpdater.status())
  handle('installAppUpdate', () => {
    if ([...jobs.values()].length || bgRunning.size) throw Error('请先等待当前任务结束再更新')
    return appUpdater.install()
  })
  handle('upgrade', async agent => {
    if ([...jobs.values()].some(job => job.agent === agent)) throw Error('请等待 ' + agent + ' 当前任务结束后再更新')
    await upgrade(agent, row => { if (win && !win.isDestroyed()) win.webContents.send('upgrade-state', row) })
    changed()
  })
  const catalog = createCatalog(app.getPath('userData'))
  handle('cachedModels', agent => catalog.peek(agent))
  handle('models', agent => catalog.get(agent))
  handle('send', run)
  handle('resume', resumeRun)
  handle('stop', (room, agent) => {
    if (agent) {
      const k = room + ':' + agent
      jobs.get(k)?.controller.abort()
      if (bgRunning.has(k)) { void stopBackground(k); changed() }
      return
    }
    for (const [k, job] of jobs.entries()) {
      if (job.room === room) job.controller.abort()
    }
    let bgCleared = false
    for (const [k, bg] of [...bgRunning.entries()]) {
      if (bg.room === room) { void stopBackground(k); bgCleared = true }
    }
    if (bgCleared) changed()
  })
  handle('openExternal', async url => {
    const parsed = new URL(String(url))
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw Error('不支持的链接协议')
    await shell.openExternal(parsed.href)
  })
  handle('openPath', async (targetPath, roomId) => {
    const dir = roomId ? store.roomDir(roomId) : ''
    const resolved = resolveLocalFilePath(dir, targetPath)
    if (!resolved || !existsSync(resolved)) return false
    // A click on a link in agent output must never launch an app or script; reveal it instead.
    if (opensAsProgram(resolved)) { shell.showItemInFolder(resolved); return true }
    const err = await shell.openPath(resolved)
    if (err) shell.showItemInFolder(resolved)
    return true
  })
  handle('resolvePath', (targetPath, roomId) => {
    const dir = roomId ? store.roomDir(roomId) : ''
    const resolved = resolveLocalFilePath(dir, targetPath)
    return resolved && existsSync(resolved) ? resolved : ''
  })
  handle('revealPath', (targetPath, roomId) => {
    const dir = roomId ? store.roomDir(roomId) : ''
    const resolved = resolveLocalFilePath(dir, targetPath)
    if (!resolved || !existsSync(resolved)) return false
    shell.showItemInFolder(resolved)
    return true
  })
  // The renderer normalises every format (svg, webp, gif…) to PNG first; the system clipboard
  // then gets a real image that pastes into any app, not a data URL string.
  handle('copyImage', pngDataUrl => {
    const raw = String(pngDataUrl || '')
    if (!raw.startsWith('data:image/png;base64,') || raw.length > 80 * 1024 * 1024) throw Error('无法复制该图片')
    const img = nativeImage.createFromDataURL(raw)
    if (img.isEmpty()) throw Error('无法复制该图片')
    clipboard.writeImage(img)
    return true
  })
  // navigator.clipboard is blocked by the deny-all permission handler above, so text copies
  // go through the main process instead.
  handle('copyText', text => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  handle('respondInteraction', async req => {
    if (String(req?.interactionId || req?.cascadeId).startsWith('codex-')) {
      if (await respondAgentInteraction(req)) {
        if (pendingInputs.acknowledge(req)) changed({ tree: true })
        return true
      }
      throw Error('这条 Codex 请求已结束或正在提交。')
    }
    const ok = await respondDesktopInteraction(req)
    if (ok && pendingInputs.acknowledge(req)) changed({ tree: true })
    return ok
  })
  handle('focusAntigravity', () => focusDesktopApp())
  handle('setTheme', mode => {
    nativeTheme.themeSource = mode === 'dark' || mode === 'light' ? mode : 'system'
    const isDark = nativeTheme.shouldUseDarkColors
    if (IS_WIN && win && !win.isDestroyed()) {
      try {
        win.setTitleBarOverlay(winTitleBarOverlay(isDark))
        win.setBackgroundColor(isDark ? '#141413' : '#f7f5f0')
      } catch {}
    }
    return isDark
  })
  openWindow()
  void refreshAntigravityBgTasks()
  if (!bgTasksTimer) {
    bgTasksTimer = setInterval(() => {
      if (win && !win.isDestroyed() && win.isVisible()) void refreshAntigravityBgTasks()
    }, 15000)
    bgTasksTimer.unref?.()
  }
  // Only warm up installed agents that have no cached model list yet (avoids spawning all 11 CLIs on every launch).
  for (const [agent, installed] of Object.entries(availability())) {
    if (installed && !catalog.peek(agent).list.length) void catalog.get(agent).catch(() => {})
  }
})

app.on('second-instance', () => win?.focus())
app.on('before-quit', () => {
  for (const job of jobs.values()) job.controller.abort()
  shutdownProcesses()
  try { store?.flushAll() } catch {}
})
app.on('window-all-closed', () => app.quit())
