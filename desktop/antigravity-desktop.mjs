import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {lstat, readFile, readdir, realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {promisify} from 'node:util'
import {antigravityContextFromGenerators, antigravitySessionFile, maxAntigravityGeneratorStep} from './context-usage.mjs'

const run = promisify(execFile)
const appPaths = ['/Applications/Antigravity.app', path.join(homedir(), 'Applications/Antigravity.app')]
export const desktopApp = () => appPaths.find(dir => existsSync(path.join(dir, 'Contents/Resources/bin/language_server')))
const registry = path.join(homedir(), '.gemini/antigravity/daemon')
const projectRequests = new Map()
const callbackWatchers = new Map()
const activeDesktopRpcs = new Map()
let watcherTimer = null

function parseToolArgs(step) {
  const rawArgs = step?.metadata?.toolCall?.argumentsJson
  if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try { return JSON.parse(rawArgs) } catch {}
  }
  const gArgs = step?.generic?.args
  if (gArgs && typeof gArgs === 'object') return gArgs
  if (typeof gArgs === 'string' && gArgs.trim()) {
    try { return JSON.parse(gArgs) } catch {}
  }
  return null
}

function stepRenderTitle(step) {
  const info = step?.generic?.result?.stepRenderInfo
  if (!info || typeof info !== 'object') return ''
  if (typeof info.title === 'string' && info.title.trim()) return info.title.trim()
  const parts = []
  if (typeof info.titlePrefix === 'string' && info.titlePrefix.trim()) parts.push(info.titlePrefix.trim())
  if (Array.isArray(info.titleParts)) {
    for (const p of info.titleParts) {
      if (typeof p?.text === 'string' && p.text.trim()) parts.push(p.text.trim())
    }
  }
  return parts.join(' ').trim()
}

const VALID_PLAN_STATUSES = new Set(['pending', 'in_progress', 'done', 'skipped', 'failed'])
const PLAN_MARK_TO_STATUS = {
  x: 'done',
  X: 'done',
  '>': 'in_progress',
  '~': 'in_progress',
  '!': 'failed',
  '-': 'skipped',
  ' ': 'pending'
}

export function parseAgPlanSteps(step) {
  if (step?.metadata?.toolCall?.name !== 'update_steps') return null
  const parsedArgs = parseToolArgs(step)
  const renderInfo = step?.generic?.result?.stepRenderInfo
  let steps = []
  if (Array.isArray(parsedArgs?.steps)) {
    steps = parsedArgs.steps
      .filter(item => item && typeof item.title === 'string' && item.title.trim())
      .map(item => ({
        title: item.title.trim(),
        status: VALID_PLAN_STATUSES.has(item.status) ? item.status : 'pending'
      }))
  }
  if (!steps.length && typeof renderInfo?.markdown === 'string') {
    for (const line of renderInfo.markdown.split(/\r?\n/)) {
      const m = line.match(/^\s*-\s*\[([xX>~! -])\]\s+(.+)$/)
      if (!m) continue
      const title = m[2].trim()
      if (title) steps.push({ title, status: PLAN_MARK_TO_STATUS[m[1]] || 'pending' })
    }
  }
  if (!steps.length) return null
  const title = typeof renderInfo?.title === 'string' && renderInfo.title.trim() ? renderInfo.title.trim() : '执行计划'
  return { title, steps }
}

function emitAgSpecialStep(step, emit) {
  const plan = parseAgPlanSteps(step)
  if (plan) {
    const allDone = plan.steps.every(s => s.status === 'done' || s.status === 'skipped')
    emit('log', '::step::' + JSON.stringify({
      id: 'ag-plan-steps',
      kind: 'plan',
      title: plan.title,
      status: allDone ? 'done' : 'running',
      planSteps: plan.steps
    }))
    const active = plan.steps.find(s => s.status === 'in_progress')
    if (active) emit('progress', { phase: 'tool', label: active.title })
    return true
  }
  if (step?.metadata?.toolCall?.name === 'update_focus') {
    const focus = stepRenderTitle(step) || parseToolArgs(step)?.focus || ''
    if (focus) emit('progress', { phase: 'tool', label: String(focus).trim() })
    return false
  }
  return false
}

function cleanPathLike(raw) {
  if (typeof raw !== 'string') return ''
  let s = raw.trim()
  if (s.startsWith('file://')) {
    try { s = fileURLToPath(s) } catch { s = s.replace(/^file:\/\//, '') }
  }
  return s
}

function buildAgToolStep(step, idx, status) {
  const name = step.metadata?.toolCall?.name || step.type?.replace('CORTEX_STEP_TYPE_', '').toLowerCase()
  if (!name) return null
  const parsedArgs = parseToolArgs(step)
  const renderTitle = stepRenderTitle(step)
  const hintRaw =
    step.taskDetails?.title ||
    parsedArgs?.toolSummary ||
    renderTitle ||
    step.taskDetails?.description ||
    step.runCommand?.commandLine ||
    step.viewFile?.absolutePathUri ||
    step.grepSearch?.query ||
    parsedArgs?.CommandLine || parsedArgs?.command || parsedArgs?.Path || parsedArgs?.AbsolutePath || parsedArgs?.TargetFile || parsedArgs?.Query || parsedArgs?.focus || ''
  const hint = cleanPathLike(hintRaw).replace(/\s+/g, ' ')
  const title = hint ? `${name} · ${hint.length > 68 ? hint.slice(0, 68) + '…' : hint}` : name
  const parts = []
  if (parsedArgs) {
    try {
      const s = JSON.stringify(parsedArgs, null, 2)
      if (s && s !== '{}') parts.push('输入：\n' + s.slice(0, 800))
    } catch {}
  } else if (hint) {
    parts.push('输入：\n' + hint.slice(0, 800))
  }
  const errText = step.error?.userErrorMessage || step.error?.shortError || (typeof step.error === 'string' ? step.error : '')
  if (errText) parts.push('错误：\n' + errText.slice(0, 800))
  return { id: 'ag-' + idx, kind: 'tool', title, status, detail: parts.length ? parts.join('\n\n') : undefined }
}

const isTerminalStep = step => ['DONE','ERROR','CANCELED','INTERRUPTED','INVALID','CLEARED'].some(s => step.status?.endsWith('_' + s))
const isWaitingStep = step => Boolean(step?.status?.endsWith('_WAITING'))

export function extractBackgroundTasksFromSteps(steps = [], startOffset = 0) {
  const out = []
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    if (!step || isTerminalStep(step)) continue
    if (step.plannerResponse || step.errorMessage || step.userInput) continue
    const parsedArgs = parseToolArgs(step)
    const renderTitle = stepRenderTitle(step)
    const rawTitle =
      step.taskDetails?.title ||
      parsedArgs?.toolSummary ||
      renderTitle ||
      step.taskDetails?.description ||
      step.runCommand?.commandLine ||
      parsedArgs?.CommandLine ||
      parsedArgs?.command ||
      step.metadata?.toolCall?.name ||
      step.type?.replace('CORTEX_STEP_TYPE_', '').toLowerCase() ||
      '后台任务'
    const clean = cleanPathLike(String(rawTitle || '')).replace(/\s+/g, ' ').trim()
    const title = clean.length > 72 ? clean.slice(0, 72) + '…' : (clean || '后台任务')
    out.push({ id: 'ag-' + (startOffset + i), title })
  }
  return out
}

function permissionTitleForAction(action) {
  const a = String(action || '').toLowerCase()
  if (a.includes('read')) return '允许读取此路径？'
  if (a.includes('write') || a.includes('edit')) return '允许修改此路径？'
  if (a.includes('command') || a.includes('exec') || a.includes('unsandbox')) return '允许执行此命令？'
  if (a.includes('mcp')) return '允许调用此 MCP 工具？'
  if (a.includes('url') || a.includes('web') || a.includes('browser')) return '允许访问此链接？'
  return action ? `允许执行 ${action}？` : '需要你的授权确认'
}

function buildAgInteraction(step, idx, cascadeId, trajectoryId) {
  const req = step?.requestedInteraction || {}
  const parsedArgs = parseToolArgs(step)
  const base = { cascadeId, trajectoryId: trajectoryId || cascadeId, stepIndex: idx }

  if (req.permission) {
    const spec = req.permission
    const action = spec.resource?.action || step.metadata?.toolCall?.name || ''
    const target = cleanPathLike(
      spec.resource?.target ||
      parsedArgs?.Path || parsedArgs?.AbsolutePath || parsedArgs?.TargetFile || parsedArgs?.CommandLine || ''
    )
    const allowPersist = spec.persistSuggestionType !== 'PERSIST_SUGGESTION_TYPE_BLOCKED'
    const options = [
      { id: 'once', label: '允许这一次', payload: { permission: { allow: true, scope: 'PERMISSION_SCOPE_ONCE' } } },
      ...(allowPersist ? [
        { id: 'conversation', label: '本会话始终允许', payload: { permission: { allow: true, scope: 'PERMISSION_SCOPE_CONVERSATION' } } },
        { id: 'global', label: '始终允许', payload: { permission: { allow: true, scope: 'PERMISSION_SCOPE_GLOBAL' } } }
      ] : []),
      { id: 'deny', label: '拒绝', danger: true, payload: { permission: { allow: false } } }
    ]
    return {
      ...base,
      kind: 'permission',
      title: spec.actionDescription || permissionTitleForAction(action),
      target,
      reason: spec.reason || '',
      options
    }
  }

  if (req.filePermission) {
    const spec = req.filePermission
    const rawUri = spec.absolutePathUri || ''
    const target = cleanPathLike(rawUri)
    const blockNote = spec.blockReason === 'BLOCK_REASON_OUTSIDE_WORKSPACE'
      ? '该路径位于当前工作区之外'
      : spec.blockReason === 'BLOCK_REASON_GITIGNORED'
        ? '该路径位于 .gitignore 忽略范围内'
        : ''
    return {
      ...base,
      kind: 'filePermission',
      title: spec.isDirectory ? '允许访问此目录？' : '允许读取此路径？',
      target,
      reason: blockNote,
      options: [
        { id: 'once', label: '允许这一次', payload: { filePermission: { allow: true, scope: 'PERMISSION_SCOPE_ONCE', absolutePathUri: rawUri } } },
        { id: 'conversation', label: '本会话始终允许', payload: { filePermission: { allow: true, scope: 'PERMISSION_SCOPE_CONVERSATION', absolutePathUri: rawUri } } },
        { id: 'global', label: '始终允许', payload: { filePermission: { allow: true, scope: 'PERMISSION_SCOPE_GLOBAL', absolutePathUri: rawUri } } },
        { id: 'deny', label: '拒绝', danger: true, payload: { filePermission: { allow: false, scope: 'PERMISSION_SCOPE_ONCE', absolutePathUri: rawUri } } }
      ]
    }
  }

  if (req.runCommand) {
    const cmd = step.runCommand?.commandLine || parsedArgs?.CommandLine || parsedArgs?.command || ''
    return {
      ...base,
      kind: 'runCommand',
      title: '允许执行此命令？',
      target: cmd,
      reason: '',
      options: [
        { id: 'allow', label: '允许执行', payload: { runCommand: { confirm: true, proposedCommandLine: cmd, submittedCommandLine: cmd } } },
        { id: 'deny', label: '拒绝', danger: true, payload: { runCommand: { confirm: false, proposedCommandLine: cmd, submittedCommandLine: cmd } } }
      ]
    }
  }

  if (req.mcp) {
    const toolName = step.metadata?.toolCall?.name || 'MCP 工具'
    return {
      ...base,
      kind: 'mcp',
      title: `允许调用 ${toolName}？`,
      target: parsedArgs ? JSON.stringify(parsedArgs).slice(0, 240) : '',
      reason: '',
      options: [
        { id: 'allow', label: '允许调用', payload: { mcp: { confirm: true } } },
        { id: 'deny', label: '拒绝', danger: true, payload: { mcp: { confirm: false } } }
      ]
    }
  }

  if (req.approvalInteraction) {
    const toolName = step.metadata?.toolCall?.name || ''
    return {
      ...base,
      kind: 'approvalInteraction',
      title: toolName ? `确认执行 ${toolName}？` : '需要你的确认',
      target: cleanPathLike(parsedArgs?.Path || parsedArgs?.CommandLine || ''),
      reason: '',
      options: [
        { id: 'allow', label: '确认允许', payload: { approvalInteraction: { confirm: true } } },
        { id: 'deny', label: '拒绝', danger: true, payload: { approvalInteraction: { confirm: false } } }
      ]
    }
  }

  const fallbackKind = Object.keys(req).find(k => req[k] != null) || 'unknown'
  return {
    ...base,
    kind: fallbackKind,
    title: '正在等待你在 Antigravity 客户端中确认',
    target: cleanPathLike(parsedArgs?.Path || parsedArgs?.AbsolutePath || parsedArgs?.CommandLine || ''),
    reason: '此交互类型暂需在 Antigravity 原生窗口处理',
    fallbackOnly: true,
    options: []
  }
}

export async function respondDesktopInteraction({ cascadeId, trajectoryId, stepIndex, payload }) {
  if (!cascadeId || stepIndex == null || !payload || typeof payload !== 'object') {
    throw Error('无效的交互响应参数')
  }
  const active = activeDesktopRpcs.get(cascadeId)
  const app = active?.app || desktopApp()
  const rpc = active?.rpc || (app ? await connect(app, AbortSignal.timeout(10000)) : null)
  if (!rpc) throw Error('无法连接 Antigravity 客户端')
  const interaction = {
    trajectoryId: trajectoryId || cascadeId,
    stepIndex: Number(stepIndex),
    ...payload
  }
  await rpc('HandleCascadeUserInteraction', { cascadeId, interaction })
  return true
}

/** Email of the Google account the desktop app is signed into; '' when the app can't tell us. */
export async function readDesktopAccount(app = desktopApp()) {
  if (!app) return ''
  try {
    const rpc = await connect(app, AbortSignal.timeout(10000))
    const res = await rpc('GetUserStatus', {})
    return String(res?.userStatus?.email || '').trim().toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Native cascades belong to the account that created them, so each signed-in account gets its own
 * session key. The first account ever seen keeps the legacy `Antigravity` key so existing rooms
 * resume where they were; any other account starts (or resumes) `Antigravity:acct:<email>`.
 */
export function antigravityAccountKey(email, home) {
  if (!email || !home || email === home) return 'Antigravity'
  return 'Antigravity:acct:' + email
}

export async function focusDesktopApp() {
  const app = desktopApp()
  if (!app) return false
  await run('/usr/bin/open', ['-a', app])
  return true
}

export function isDesktopCascadeActive(allSummaries, cascadeId) {
  const summary = allSummaries?.[cascadeId]
  if (!summary) return false
  if (summary.status && !summary.status.endsWith('_IDLE')) return true
  if (summary.notFullyIdle) return true
  if (Number(summary.activeSubagentCount || summary.runningSubagentCount || 0) > 0) return true
  for (const [subId, sub] of Object.entries(allSummaries || {})) {
    if (!sub || subId === cascadeId) continue
    const parentId =
      sub.parentCascadeId ||
      sub.trajectoryMetadata?.parentCascadeId ||
      sub.subagentMetadata?.parentCascadeId ||
      sub.subtrajectoryMetadata?.parentCascadeId ||
      ''
    if (parentId !== cascadeId) continue
    if ((sub.status && !sub.status.endsWith('_IDLE')) || sub.notFullyIdle) return true
  }
  return false
}

async function pollCallbackWatchers() {
  const now = Date.now()
  for (const [cascadeId, w] of callbackWatchers) {
    if (now > w.expiresAt) {
      if (w.isActive) { w.isActive = false; w.onFollowup('status', '完成') }
      callbackWatchers.delete(cascadeId)
      continue
    }
    try {
      const rpc = w.rpc || await findDesktop(w.app)
      if (!rpc) continue
      const summaries = (await rpc('GetAllCascadeTrajectories', {excludeSubtrajectories:false})).trajectorySummaries || {}
      const summary = summaries[cascadeId]
      if (!summary) {
        if (w.isActive) { w.isActive = false; w.onFollowup('status', '完成') }
        callbackWatchers.delete(cascadeId)
        continue
      }
      const stepCount = Number(summary.stepCount || 0)
      const summaryActive = isDesktopCascadeActive(summaries, cascadeId)
      if (stepCount !== w.lastStepCount || summaryActive) {
        w.lastStepCount = stepCount
        w.lastProgressAt = now
        if (summaryActive) w.expiresAt = Math.max(w.expiresAt, now + 30 * 60 * 1000)
      }
      if (stepCount <= w.offset && w.settled.size === 0 && !summaryActive && !w.isActive) continue
      const startOffset = w.offset
      const {steps = []} = await rpc('GetCascadeTrajectorySteps', {cascadeId, stepOffset:startOffset, trajectoryVerbosity:2})
      const waitingByIndex = new Map()
      for (const ws of Array.isArray(summary.waitingSteps) ? summary.waitingSteps : []) {
        if (ws && ws.stepIndex != null && ws.step) waitingByIndex.set(Number(ws.stepIndex), ws.step)
      }
      let hitNewUser = false
      let liveCount = 0
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i], idx = startOffset + i
        if (step.userInput) { hitNewUser = true; break }
        if (w.settled.has(idx)) continue
        if (!isTerminalStep(step)) {
          liveCount++
          const overlay = waitingByIndex.get(idx)
          const waitingStep = overlay ? { ...step, requestedInteraction: step.requestedInteraction || overlay.requestedInteraction } : step
          if (w.accessMode === 'full' && !w.autoApproved.has(idx) && (isWaitingStep(waitingStep) || waitingStep.requestedInteraction)) {
            const approval = autoApprovalPayload(buildAgInteraction(waitingStep, idx, cascadeId, summary.trajectoryId || cascadeId))
            if (approval) {
              w.autoApproved.add(idx)
              await rpc('HandleCascadeUserInteraction', {cascadeId, interaction: {trajectoryId: summary.trajectoryId || cascadeId, stepIndex: idx, ...approval}})
                .catch(() => w.autoApproved.delete(idx))
            }
          }
          if (!step.plannerResponse && !step.errorMessage && !w.reportedRunning.has(idx) && step.metadata?.toolCall?.name !== 'update_steps') {
            const item = buildAgToolStep(step, idx, 'running')
            if (item) {
              w.reportedRunning.add(idx)
              w.onFollowup('log', '::step::' + JSON.stringify(item))
            }
          }
          continue
        }
        w.settled.add(idx)
        w.reportedRunning.delete(idx)
        w.lastProgressAt = now
        const thinking = step.plannerResponse?.thinking
        if (typeof thinking === 'string' && thinking.trim()) {
          w.onFollowup('log', '::step::' + JSON.stringify({ id: 'ag-think-' + idx, kind: 'thought', title: '思考过程', status: 'done', detail: thinking.trim().slice(-2000) }))
        }
        const text = step.plannerResponse?.modifiedResponse || step.plannerResponse?.response || step.notifyUser?.notificationContent
        if (text) {
          w.onFollowup('text', '\n\n' + text)
          w.expiresAt = Date.now() + 30 * 60 * 1000
        }
        if (step.errorMessage) {
          const errMsg = step.errorMessage.error?.userErrorMessage || step.errorMessage.error?.shortError || 'Antigravity 执行失败'
          w.onFollowup('log', '::step::' + JSON.stringify({ id: 'ag-err-' + idx, kind: 'info', title: '客户端提示 · ' + String(errMsg).slice(0, 160), status: 'error' }))
        }
        if (!step.plannerResponse && !step.errorMessage) {
          if (emitAgSpecialStep(step, w.onFollowup)) continue
          const item = buildAgToolStep(step, idx, step.error ? 'error' : 'done')
          if (item) w.onFollowup('log', '::step::' + JSON.stringify(item))
        }
      }
      while (w.settled.has(w.offset)) { w.settled.delete(w.offset); w.reportedRunning.delete(w.offset); w.offset++ }
      if (summaryActive || w.isActive || steps.length) void emitDesktopContext(w.onFollowup, rpc, cascadeId)
      const bgTasks = hitNewUser ? [] : extractBackgroundTasksFromSteps(steps, startOffset)
      if (bgTasks.length > 0) {
        w.expiresAt = Math.max(w.expiresAt, now + 30 * 60 * 1000)
      }
      const bgSig = JSON.stringify(bgTasks)
      if (bgSig !== w.lastBgSig) {
        w.lastBgSig = bgSig
        w.onFollowup('bgTasks', bgTasks)
      }
      // Foreground turn active is driven by cascade status (IDLE vs RUNNING/notFullyIdle),
      // while long-running background commands are surfaced separately as Background Tasks
      // without locking the composer or timing out after 5 minutes.
      const nextActive = !hitNewUser && summaryActive
      if (nextActive !== w.isActive) {
        w.isActive = nextActive
        w.onFollowup('status', nextActive ? '执行中' : '完成')
      }
      if (hitNewUser) callbackWatchers.delete(cascadeId)
    } catch {
      // The desktop app restarts its language server on a new port (it posts "server restart"
      // notices); a cached RPC would then fail every poll forever. Look the server up again next time.
      w.rpc = null
    }
  }
  if (callbackWatchers.size === 0 && watcherTimer) {
    clearInterval(watcherTimer)
    watcherTimer = null
  }
}

export function watchDesktopCallbacks({app, cascadeId, offset, settled, reportedRunning = null, onFollowup, rpc, initialRunning = false, initialBgTasks = [], stepCount = 0, accessMode = ''}) {
  if (!cascadeId || typeof onFollowup !== 'function') return
  const now = Date.now()
  const bgList = Array.isArray(initialBgTasks) ? initialBgTasks : []
  const bgSig = JSON.stringify(bgList)
  callbackWatchers.set(cascadeId, {
    app,
    rpc,
    offset,
    settled: new Set(settled || []),
    reportedRunning: new Set(reportedRunning || []),
    onFollowup,
    accessMode,
    autoApproved: new Set(),
    isActive: Boolean(initialRunning),
    lastBgSig: bgSig,
    lastStepCount: Number(stepCount || 0),
    lastProgressAt: now,
    expiresAt: now + 30 * 60 * 1000
  })
  if (bgList.length > 0) onFollowup('bgTasks', bgList)
  if (initialRunning) onFollowup('status', '执行中')
  if (!watcherTimer) {
    watcherTimer = setInterval(() => { void pollCallbackWatchers() }, 2500)
    watcherTimer.unref?.()
  }
}

export function stopWatchingDesktopCallbacks(cascadeId) {
  callbackWatchers.delete(cascadeId)
  if (callbackWatchers.size === 0 && watcherTimer) {
    clearInterval(watcherTimer)
    watcherTimer = null
  }
}

/**
 * Stop a background (callback-watched) desktop turn: drop the watcher so no more events
 * are emitted, cancel the cascade in the desktop app, then wait briefly for it to go idle
 * so an immediate follow-up turn is not rejected as "still running".
 */
export async function cancelDesktopBackground(cascadeId) {
  if (!cascadeId) return false
  const w = callbackWatchers.get(cascadeId)
  const active = activeDesktopRpcs.get(cascadeId)
  stopWatchingDesktopCallbacks(cascadeId)
  activeDesktopRpcs.delete(cascadeId)
  const app = w?.app || active?.app || desktopApp()
  const rpc = w?.rpc || active?.rpc || (app ? await findDesktop(app) : null)
  if (!rpc) return false
  await rpc('CancelCascadeInvocation', {cascadeId}).catch(() => {})
  for (let i = 0; i < 12; i++) {
    const meta = await rpc('GetAllCascadeTrajectories', {excludeSubtrajectories:true}).catch(() => null)
    const s = meta?.trajectorySummaries?.[cascadeId]
    if (!s || !((s.status && !s.status.endsWith('_IDLE')) || s.notFullyIdle)) return true
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  return false
}

// Cache the discovered desktop RPC endpoint for 60s to avoid spawning /bin/ps + /usr/sbin/lsof
// on every background poll. Invalidated immediately if any request fails.
let cachedDesktopRpc = null

// The CLI publishes descriptors here too. Only use a listener owned by the installed desktop executable.
async function findDesktop(app) {
  const now = Date.now()
  if (cachedDesktopRpc && cachedDesktopRpc.app === app && now - cachedDesktopRpc.at < 60_000) {
    return cachedDesktopRpc.rpc
  }
  const expected = path.join(app, 'Contents/Resources/bin/language_server')
  const entries = await readdir(registry).catch(() => [])
  for (const name of entries.filter(name => /^hub_\d+\.json$/.test(name))) {
    const file = path.join(registry, name)
    try {
      const st = await lstat(file)
      if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077)) continue
      const {pid, httpPort, csrfToken} = JSON.parse(await readFile(file, 'utf8'))
      if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535 || !csrfToken) continue
      const ps = await run('/bin/ps', ['-p', String(pid), '-o', 'comm='])
      if (ps.stdout.trim() !== expected) continue
      const listener = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP:' + httpPort, '-sTCP:LISTEN', '-Fn'])
      if (!listener.stdout.split('\n').some(s => s.startsWith('n') && s.endsWith(':' + httpPort))) continue
      const rpc = async (method, body, signal) => {
        try {
          const response = await fetch('http://127.0.0.1:' + httpPort + '/exa.language_server_pb.LanguageServerService/' + method, {
            method: 'POST', redirect: 'error', headers: {'content-type':'application/json', 'x-codeium-csrf-token':csrfToken},
            body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)
          })
          const result = await response.json()
          if (!response.ok) throw Object.assign(Error(result.message || 'Antigravity 客户端请求失败'), {code:result.code})
          return result
        } catch (err) {
          if (cachedDesktopRpc?.rpc === rpc) cachedDesktopRpc = null
          throw err
        }
      }
      cachedDesktopRpc = { app, rpc, at: Date.now() }
      return rpc
    } catch { /* A stale descriptor can outlive the process. */ }
  }
  cachedDesktopRpc = null
}

async function connect(app, signal) {
  let rpc = await findDesktop(app)
  if (rpc) return rpc
  await run('/usr/bin/open', ['-g', '-a', app])
  for (let i = 0; i < 25; i++) {
    await delay(450, null, {signal})
    rpc = await findDesktop(app)
    if (rpc) return rpc
  }
  throw Error('无法连接 Antigravity 桌面端，请打开客户端后重试。')
}

function samePath(a, b) {
  if (!a || !b) return false
  if (a === b) return true
  return process.platform === 'darwin' && a.toLowerCase() === b.toLowerCase()
}

async function normalizeFolder(raw) {
  if (!raw || typeof raw !== 'string') return ''
  let fsPath = raw
  if (raw.startsWith('file:')) {
    try { fsPath = fileURLToPath(raw) } catch { fsPath = cleanPathLike(raw) }
  }
  const resolved = path.resolve(fsPath)
  return realpath(resolved).catch(() => resolved)
}

async function ensureProject(rpc, cwd, preferred, projectName = '') {
  const normCwd = await normalizeFolder(cwd)
  const uri = pathToFileURL(normCwd || cwd).href
  const baseName = path.basename(normCwd || cwd)
  const targetName = String(projectName || '').trim() || baseName
  const {projectIds = []} = await rpc('ListProjects', {})
  const {projects = [], failedIds = []} = projectIds.length ? await rpc('ReadProjects', {ids:projectIds}) : {}
  if (failedIds.length) throw Error('Antigravity 未能读取项目列表，请稍后重试。')
  const matches = []
  const nameMatches = []
  const usedNames = new Set()
  for (const project of projects) {
    if (project?.name) usedNames.add(String(project.name).trim().toLowerCase())
    if (project.archived || project.sidecar) continue
    let folderMatched = false
    let hasOtherFolder = false
    for (const resource of project.projectResources?.resources || []) {
      const rawUri = resource?.folderUri || resource?.workspaceUri || resource?.uri || resource?.path || ''
      if (!rawUri) continue
      const resPath = await normalizeFolder(rawUri)
      if (samePath(resPath, normCwd)) {
        matches.push(project.id)
        folderMatched = true
        break
      }
      if (resPath) hasOtherFolder = true
    }
    if (!folderMatched && !hasOtherFolder && project.name && String(project.name).trim().toLowerCase() === targetName.toLowerCase()) {
      nameMatches.push(project.id)
    }
  }
  if (matches.includes(preferred)) return preferred
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) throw Error('Antigravity 有多个项目使用同一目录，请在客户端保留唯一的项目映射。')
  if (nameMatches.includes(preferred)) return preferred
  if (nameMatches.length === 1) return nameMatches[0]

  let candidateName = targetName
  if (usedNames.has(candidateName.toLowerCase())) {
    const parent = path.basename(path.dirname(normCwd || cwd))
    if (parent && !usedNames.has(`${targetName} (${parent})`.toLowerCase())) {
      candidateName = `${targetName} (${parent})`
    } else {
      let n = 2
      while (usedNames.has(`${targetName} (${n})`.toLowerCase())) n++
      candidateName = `${targetName} (${n})`
    }
  }
  const id = randomUUID()
  try {
    await rpc('CreateProject', {project:{id, name:candidateName, projectResources:{resources:[{folderUri:uri}]}}})
    return id
  } catch (err) {
    const msg = String(err?.message || '')
    if (/already_exists|already exists/i.test(msg)) {
      const fallbackName = `${targetName}-${id.slice(0, 6)}`
      await rpc('CreateProject', {project:{id, name:fallbackName, projectResources:{resources:[{folderUri:uri}]}}})
      return id
    }
    throw err
  }
}

function projectFor(rpc, cwd, preferred, projectName = '') {
  // Coalesce first-use creation when multiple rooms use a newly added folder.
  if (!projectRequests.has(cwd)) projectRequests.set(cwd, ensureProject(rpc, cwd, preferred, projectName).finally(() => projectRequests.delete(cwd)))
  return projectRequests.get(cwd)
}

export async function ensureDesktopProject({ app = desktopApp(), cwd, projectName = '' } = {}) {
  if (!app || !cwd) return null
  try {
    const rpc = await findDesktop(app)
    if (!rpc) return null
    return await projectFor(rpc, cwd, '', projectName)
  } catch {
    return null
  }
}

const LEGACY_ORCHESTRATOR_MAP = {
  'gemini-pro-orchestrator-neon': 'orchestrator:gemini-4-neon',
  'gemini-pro-orchestrator': 'orchestrator:gemini-4-carbon'
}

export function pickDesktopModel(clientModelConfigs = [], defaultModelOrAlias = null, model = '', effort = '') {
  const all = (clientModelConfigs || []).filter(x => !x?.disabled)
  const family = id => id?.replace(/-(minimal|low|medium|high|xhigh|max|ultra)$/, '')
  const def = all.find(x => JSON.stringify(x.modelOrAlias) === JSON.stringify(defaultModelOrAlias))
  const mappedLegacy = LEGACY_ORCHESTRATOR_MAP[model]
  const effectiveModel = mappedLegacy && all.some(x => family(x.modelId) === mappedLegacy.slice('orchestrator:'.length))
    ? mappedLegacy
    : model
  const isOrchestrator = effectiveModel.startsWith('orchestrator:')
  const base = isOrchestrator
    ? effectiveModel.slice('orchestrator:'.length)
    : (effectiveModel || family(def?.modelId))
  const choices = all.filter(x => family(x.modelId) === base)
  const exact = choices.find(x => x.modelId === base)
  // Standalone models have no `-<effort>` variants: ignore any stale effort instead of failing.
  const picked = effort
    ? (choices.find(x => x.modelId === base + '-' + effort) || (choices.length === 1 && exact ? exact : null))
    : (choices.find(x => x === def || x.modelId === base || x.modelId === base + '-medium') || choices[0])
  if (!picked?.modelOrAlias) throw Error('Antigravity 桌面端没有所选模型或思考强度，请重新选择。')
  if (!isOrchestrator) return picked
  const exec = all.find(x => x.modelId === 'gemini-4-hydrogen-high') || all.find(x => family(x.modelId) === 'gemini-4-hydrogen')
  return {
    ...picked,
    label: 'Orchestrator · ' + picked.label,
    ...(exec?.modelOrAlias?.model ? { planExecuteConfig: { executionModel: exec.modelOrAlias.model } } : {})
  }
}

async function modelFor(rpc, model, effort, signal) {
  if (!model && !effort) return
  const data = await rpc('GetCascadeModelConfigData', {}, signal)
  return pickDesktopModel(data.clientModelConfigs, data.defaultOverrideModelConfig?.modelOrAlias, model, effort)
}

// Antigravity enums (exa.cortex_pb.AutoInteractionBehavior / exa.codeium_common_pb.AgentPermissionPreset).
const AUTO_INTERACTION_ALLOW_ALL = 1
const AUTO_INTERACTION_DENY_ALL = 2
const PERMISSION_PRESET_REQUEST_REVIEW = 2
const PERMISSION_PRESET_TURBO = 3

/** Per-turn tool policy matching OminiHive's access mode. */
export function desktopToolConfig(accessMode, cwd) {
  if (accessMode === 'full') {
    // "完全访问" = YOLO: Turbo preset plus auto-allow, so file reads outside the workspace,
    // commands, MCP and network calls never stop the turn for confirmation.
    return {
      autoInteractionBehavior: AUTO_INTERACTION_ALLOW_ALL,
      permissionConfig: {permissionsV2: true, effectivePermissionPreset: PERMISSION_PRESET_TURBO, effectiveGrants: {
        allow: ['read_file(*)', 'write_file(*)', 'command(*)', 'unsandboxed(*)', 'mcp(*)', 'execute_url(*)', 'download_url(*)']
      }}
    }
  }
  if (accessMode === 'workspace') return {}
  return {
    autoInteractionBehavior: AUTO_INTERACTION_DENY_ALL,
    permissionConfig: {permissionsV2: true, effectivePermissionPreset: PERMISSION_PRESET_REQUEST_REVIEW, effectiveGrants: {
      allow: ['read_file(' + cwd + ')'], deny: ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'mcp(*)', 'execute_url(*)', 'download_url(*)']
    }}
  }
}

const AUTO_APPROVE_KINDS = new Set(['permission', 'filePermission', 'runCommand', 'mcp', 'approvalInteraction'])
/** Full access must not wait on a human: answer approval prompts that slip through, scoped to this conversation. */
export function autoApprovalPayload(interaction) {
  if (!interaction || !AUTO_APPROVE_KINDS.has(interaction.kind)) return null
  const options = interaction.options || []
  const pick = options.find(o => o.id === 'conversation') || options.find(o => o.id === 'once') || options.find(o => o.id === 'allow')
  return pick?.payload || null
}

const generatorCounts = new Map()
const checkpointScans = new Map()

/** Count completed `/compact` checkpoint steps in an Antigravity trajectory slice. */
export function countAntigravityCheckpoints(steps = []) {
  if (!Array.isArray(steps)) return 0
  let count = 0
  for (const st of steps) {
    if (st?.type === 'CORTEX_STEP_TYPE_CHECKPOINT' && st?.status === 'CORTEX_STEP_STATUS_DONE') count++
  }
  return count
}

/** Newest context window reading for a desktop conversation. Fetches only generator rows added since the last read, plus incremental steps to catch `/compact` checkpoints and total compaction count. */
export async function readDesktopContext(cascadeId, rpc, signal, { knownSteps = null, knownStepOffset = null } = {}) {
  if (!cascadeId) return null
  if (!rpc) {
    const app = desktopApp()
    rpc = app ? await findDesktop(app).catch(() => null) : null
    if (!rpc) return null
  }
  const timeout = AbortSignal.timeout(6000)
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout
  const known = generatorCounts.get(cascadeId) || 0
  let offset = Math.max(0, known - 1)
  let list = (await rpc('GetCascadeTrajectoryGeneratorMetadata', {cascadeId, generatorMetadataOffset: offset}, sig)).generatorMetadata || []
  if (!list.length && offset > 0) {
    offset = 0
    list = (await rpc('GetCascadeTrajectoryGeneratorMetadata', {cascadeId, generatorMetadataOffset: 0}, sig)).generatorMetadata || []
  }
  generatorCounts.set(cascadeId, offset + list.length)

  // Incrementally scan trajectory steps to count completed compaction checkpoints across the whole conversation.
  const prevScan = checkpointScans.get(cascadeId) || { offset: 0, count: 0 }
  let scanSteps = null
  let scanOffset = prevScan.offset
  if (Array.isArray(knownSteps) && Number.isInteger(knownStepOffset) && knownStepOffset <= prevScan.offset) {
    scanSteps = knownSteps.slice(prevScan.offset - knownStepOffset)
    scanOffset = prevScan.offset
  } else {
    try {
      const res = await rpc('GetCascadeTrajectorySteps', {cascadeId, stepOffset: prevScan.offset, trajectoryVerbosity: 2}, sig)
      if (Array.isArray(res?.steps)) scanSteps = res.steps
    } catch {}
  }
  let compactionCount = prevScan.count
  if (Array.isArray(scanSteps)) {
    // Stop advancing before any in-progress checkpoint so it is counted once it finishes.
    let advanceTo = scanSteps.length
    for (let i = 0; i < scanSteps.length; i++) {
      const st = scanSteps[i]
      if (st?.type === 'CORTEX_STEP_TYPE_CHECKPOINT' && st?.status !== 'CORTEX_STEP_STATUS_DONE') {
        advanceTo = i
        break
      }
    }
    const settledSlice = scanSteps.slice(0, advanceTo)
    compactionCount = prevScan.count + countAntigravityCheckpoints(settledSlice)
    checkpointScans.set(cascadeId, { offset: scanOffset + advanceTo, count: compactionCount })
  }

  const maxGenStep = maxAntigravityGeneratorStep(list)
  let tailSteps = Array.isArray(knownSteps) ? knownSteps : []
  let tailOffset = Number.isInteger(knownStepOffset) ? knownStepOffset : null
  if (!tailSteps.length && Array.isArray(scanSteps) && scanSteps.length && maxGenStep >= 0 && scanOffset <= maxGenStep + 1) {
    const startIdx = Math.max(0, maxGenStep + 1 - scanOffset)
    tailSteps = scanSteps.slice(startIdx)
    tailOffset = scanOffset + startIdx
  } else if (!tailSteps.length && maxGenStep >= 0) {
    tailOffset = maxGenStep + 1
    try {
      const res = await rpc('GetCascadeTrajectorySteps', {cascadeId, stepOffset: tailOffset, trajectoryVerbosity: 2}, sig)
      if (Array.isArray(res?.steps)) tailSteps = res.steps
    } catch {}
  }
  const usage = antigravityContextFromGenerators(list, tailSteps, { tailOffset })
  if (!usage && !compactionCount) return null
  return { ...(usage || {}), compactionCount }
}

function emitDesktopContext(emit, rpc, cascadeId, signal, opts) {
  return readDesktopContext(cascadeId, rpc, signal, opts)
    .then(usage => emit('context', {sessionId: cascadeId, sessionFile: antigravitySessionFile(cascadeId), ...(usage || {})}))
    .catch(() => {})
}

const FALLBACK_SLASH_INFOS = {
  compact: { name: 'compact', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'collapse_all' },
  goal: { name: 'goal', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'timer' },
  schedule: { name: 'schedule', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'schedule' },
  browser: { name: 'browser', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'language' },
  plan: { name: 'plan', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'ballot' },
  'grill-me': { name: 'grill-me', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'forum' },
  teamwork: { name: 'teamwork', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'graph_2' },
  learn: { name: 'learn', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'lightbulb_2' },
  boost: { name: 'boost', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'bolt' }
}

const SLASH_CMD_RE = /^\s*\/(compact|goal|schedule|browser|plan|grill-me|teamwork|learn|boost)(?=\s|$)[ \t]*([\s\S]*)$/i

export function extractAntigravitySlashCommand(rawPrompt) {
  const str = String(rawPrompt || '')
  const direct = str.match(SLASH_CMD_RE)
  if (direct) {
    return { name: direct[1].toLowerCase(), restText: direct[2] || '' }
  }
  const taskWrap = str.match(/^([\s\S]*?<user_task>\r?\n?)([\s\S]*?)(\r?\n?<\/user_task>[\s\S]*)$/)
  if (taskWrap) {
    const inner = taskWrap[2].match(SLASH_CMD_RE)
    if (inner) {
      const rebuilt = inner[2].trim()
        ? `${taskWrap[1]}${inner[2]}${taskWrap[3]}`
        : str.replace(/<user_task>[\s\S]*?<\/user_task>/, '').trim()
      return { name: inner[1].toLowerCase(), restText: rebuilt }
    }
  }
  return null
}

async function resolveSlashCommandInfo(rpc, name, cascadeConfig, customAgentSpec, signal) {
  try {
    const res = await rpc('GetSlashCommands', { cascadeConfig, customAgentSpec }, signal)
    const hit = (res?.commands || []).find(c => String(c?.info?.name || '').toLowerCase() === name)
    if (hit?.info) return hit.info
  } catch {}
  return FALLBACK_SLASH_INFOS[name] || { name, type: 'SLASH_COMMAND_TYPE_SYSTEM' }
}

export async function runDesktopTurn({app, cwd, projectName = '', session, prompt, historyPrompt, title, titleLocked = false, images = [], model, effort, write, accessMode, signal, emit, rpc}) {
  const access = accessMode || (write ? 'workspace' : 'read-only')
  if (session) stopWatchingDesktopCallbacks(session)
  rpc ??= await connect(app, signal)
  const selected = await modelFor(rpc, model, effort, signal)
  const summaries = async () => (await rpc('GetAllCascadeTrajectories', {excludeSubtrajectories:false}, signal)).trajectorySummaries || {}
  const previous = session ? (await summaries())[session] : null
  const project = await projectFor(rpc, cwd, previous?.trajectoryMetadata?.projectId, projectName)
  const parsedSlashPre = extractAntigravitySlashCommand(prompt)
  if (parsedSlashPre?.name === 'compact' && (!previous || previous.trajectoryMetadata?.projectId !== project || previous.source === 'CORTEX_TRAJECTORY_SOURCE_CLI' || !Number(previous.stepCount || 0))) {
    emit('text', '当前讨论尚未建立可压缩的 Antigravity 历史上下文。')
    return
  }
  let id = session, offset = 0
  if (previous && previous.trajectoryMetadata?.projectId === project && previous.source !== 'CORTEX_TRAJECTORY_SOURCE_CLI') {
    if ((previous.status && !previous.status.endsWith('_IDLE')) || previous.notFullyIdle) throw Error('这条 Antigravity 会话仍在运行，请等当前轮次结束。')
    offset = Number(previous.stepCount || 0)
    if (!offset && historyPrompt) prompt = historyPrompt
    emit('session', id)
  } else {
    if (session) {
      if (!historyPrompt) throw Error('旧 Antigravity 会话缺少可用于交接的讨论记录。')
      prompt = historyPrompt
      emit('log', '旧会话保留，已将最近的讨论记录带入桌面项目。')
    }
    signal.throwIfAborted()
    const state = await rpc('StartCascade', {cascadeId:randomUUID(), source:'CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT',
      projectEnvConfig:{projectId:project, defaultProjectEnvironment:{}}}, signal)
    id = state.cascadeId
    if (!id) throw Error('Antigravity 未返回桌面会话 ID')
    emit('session', id)
  }
  if (titleLocked && title && (id !== session || title !== previous?.annotations?.title)) await rpc('UpdateConversationAnnotations', {cascadeIds:[id], annotations:{title}, mergeAnnotations:true}, signal)
  emit('log', '已连接 Antigravity 项目会话' + (selected ? ' · ' + selected.label : ''))
  const toolConfig = desktopToolConfig(access, cwd)
  const autoApproved = new Set()
  const messageId = randomUUID()
  const plannerConfig = {
    toolConfig,
    ...(selected ? {requestedModel:selected.modelOrAlias} : {}),
    ...(selected?.planExecuteConfig ? {planExecuteConfig:selected.planExecuteConfig} : {})
  }
  const cascadeConfig = {plannerConfig}
  const customAgentSpec = {builtinAgent:{defaultAgent:{isGoogle:false, isInteractive:true, surface:'AGENT_SURFACE_HUB'}}}
  const imageMedia = images.filter(x => x.isImage !== false && String(x.mimeType || '').startsWith('image/'))
  const fileNotes = images.filter(x => !imageMedia.includes(x))
  const finalPrompt = fileNotes.length
    ? prompt + '\n\n[用户附带了以下文件，请按需读取：\n' + fileNotes.map(f => `${f.name}: ${f.path}`).join('\n') + '\n]'
    : prompt
  const parsedSlash = extractAntigravitySlashCommand(finalPrompt)
  let items
  if (parsedSlash) {
    const slashInfo = await resolveSlashCommandInfo(rpc, parsedSlash.name, cascadeConfig, customAgentSpec, signal)
    items = [{item:{slashCommand:{info:slashInfo}}}]
    if (parsedSlash.restText.trim()) items.push({text:parsedSlash.restText})
  } else {
    items = [{text:finalPrompt}]
  }
  const isCompactTurn = parsedSlash?.name === 'compact'
  const body = {cascadeId:id, clientMessageId:messageId, items, media:imageMedia.map(x => ({mimeType:x.mimeType, inlineData:x.base64})),
    cascadeConfig, customAgentSpec}
  let sending = false, mine = false, output = false, nextUser = false, lastError = '', idleConfirm = 0, lastSeenCount = -1, lastCheckpointStep = null
  const settled = new Set(), stepStates = new Map()
  const isTerminal = isTerminalStep
  activeDesktopRpcs.set(id, { rpc, app })
  try {
    sending = true
    if (isCompactTurn) {
      emit('log', '::step::' + JSON.stringify({ id: 'ag-compact', kind: 'info', title: '正在压缩会话上下文 (/compact)…', status: 'running' }))
    }
    await rpc('SendUserCascadeMessage', body, signal)
    const sentAt = Date.now()
    let lastContextAt = 0
    void emitDesktopContext(emit, rpc, id, signal)
    for (;;) {
      if (Date.now() - lastContextAt > 3000) { lastContextAt = Date.now(); void emitDesktopContext(emit, rpc, id, signal) }
      const allSummaries = await summaries()
      const summary = allSummaries[id]
      if (!summary) throw Error('Antigravity 会话已经不可用。')
      const trajectoryId = summary.trajectoryId || id
      const waitingByIndex = new Map()
      if (Array.isArray(summary.waitingSteps)) {
        for (const ws of summary.waitingSteps) {
          if (ws && ws.stepIndex != null && ws.step) waitingByIndex.set(Number(ws.stepIndex), ws.step)
        }
      }
      const startOffset = offset
      const {steps = []} = await rpc('GetCascadeTrajectorySteps', {cascadeId:id, stepOffset:startOffset, trajectoryVerbosity:2}, signal)
      let pendingResponse = false
      for (let i = 0; i < steps.length; i++) {
        const rawStep = steps[i], idx = startOffset + i
        const waitingOverlay = waitingByIndex.get(idx)
        const step = waitingOverlay
          ? {
              ...rawStep,
              status: isWaitingStep(rawStep) ? rawStep.status : (waitingOverlay.status || rawStep.status),
              requestedInteraction: rawStep.requestedInteraction || waitingOverlay.requestedInteraction
            }
          : rawStep
        if (step.userInput) {
          if (step.userInput.clientMessageId === messageId) mine = true
          else if (mine) { nextUser = true; break }
        }
        if (settled.has(idx)) continue
        if (!isTerminal(step)) {
          if (mine && step.plannerResponse) pendingResponse = true
          if (mine && !step.userInput && !step.plannerResponse && !step.errorMessage) {
            const waiting = isWaitingStep(step) || Boolean(step.requestedInteraction)
            if (waiting) {
              const interaction = buildAgInteraction(step, idx, id, trajectoryId)
              const approval = access === 'full' ? autoApprovalPayload(interaction) : null
              if (approval) {
                if (!autoApproved.has(idx)) {
                  autoApproved.add(idx)
                  stepStates.set(idx, 'running')
                  const item = buildAgToolStep(step, idx, 'running')
                  if (item) emit('log', '::step::' + JSON.stringify({ ...item, interaction: null }))
                  await rpc('HandleCascadeUserInteraction', {cascadeId: id, interaction: {trajectoryId, stepIndex: idx, ...approval}}, signal)
                    .catch(() => autoApproved.delete(idx))
                }
                continue
              }
              const sig = 'waiting:' + interaction.kind + ':' + (interaction.target || '')
              if (stepStates.get(idx) !== sig) {
                const baseItem = buildAgToolStep(step, idx, 'waiting') || { id: 'ag-' + idx, kind: 'tool', title: interaction.title, status: 'waiting' }
                stepStates.set(idx, sig)
                emit('log', '::step::' + JSON.stringify({ ...baseItem, status: 'waiting', interaction }))
              }
            } else if (stepStates.get(idx) !== 'running' && step.metadata?.toolCall?.name !== 'update_steps') {
              const item = buildAgToolStep(step, idx, 'running')
              if (item) {
                stepStates.set(idx, 'running')
                emit('progress', {phase: 'tool', label: '正在执行工具'})
                emit('log', '::step::' + JSON.stringify({ ...item, interaction: null }))
              }
            }
          }
          continue
        }
        settled.add(idx)
        if (!mine || step.userInput) continue
        if (step.type === 'CORTEX_STEP_TYPE_CHECKPOINT' && step.status === 'CORTEX_STEP_STATUS_DONE') {
          lastCheckpointStep = { step, idx }
        }
        const thinking = step.plannerResponse?.thinking
        if (typeof thinking === 'string' && thinking.trim()) {
          lastError = ''
          emit('progress', {phase: 'thinking', label: '收到推理内容'})
          emit('log', '::step::' + JSON.stringify({ id: 'ag-think-' + idx, kind: 'thought', title: '思考过程', status: 'done', detail: thinking.trim().slice(-2000) }))
        }
        const text = step.plannerResponse?.modifiedResponse || step.plannerResponse?.response || step.notifyUser?.notificationContent
        if (text) {
          lastError = ''
          emit('progress', {phase: 'streaming', label: '正在生成回复'})
          emit('text', (output ? '\n\n' : '') + text); output = true
        }
        if (step.errorMessage) {
          lastError = step.errorMessage.error?.userErrorMessage || step.errorMessage.error?.shortError || 'Antigravity 执行失败'
          emit('progress', {phase: 'client_error', label: '客户端报错 · ' + String(lastError).slice(0, 120), detail: String(lastError), alert: true})
          emit('log', '::step::' + JSON.stringify({ id: 'ag-err-' + idx, kind: 'info', title: '客户端提示 · ' + String(lastError).slice(0, 160), status: 'error' }))
        }
        if (!step.plannerResponse && !step.errorMessage) {
          if (!step.error) lastError = ''
          if (emitAgSpecialStep(step, emit)) continue
          const item = buildAgToolStep(step, idx, step.error ? 'error' : 'done')
          if (item) {
            emit('progress', {phase: 'thinking', label: '正在处理工具结果'})
            emit('log', '::step::' + JSON.stringify({ ...item, interaction: null }))
          }
        }
      }
      while (settled.has(offset)) { settled.delete(offset); stepStates.delete(offset); offset++ }
      const stepCount = Number(summary.stepCount || 0)
      const cascadeActive = isDesktopCascadeActive(allSummaries, id)
      const fullyIdle = !cascadeActive
      const reachedEnd = startOffset + steps.length >= stepCount
      if (mine && cascadeActive && summary.status?.endsWith('_IDLE')) {
        emit('progress', { phase: 'tool', label: '子代理后台执行中' })
      }
      if (!mine && fullyIdle && Date.now() - sentAt > 20000) throw Error('客户端未确认这条消息，请检查该项目的原生会话。')
      if (nextUser) break
      if (mine && fullyIdle && reachedEnd && !pendingResponse) {
        if (stepStates.size > 0 && (idleConfirm < 1 || stepCount !== lastSeenCount)) {
          idleConfirm++
          lastSeenCount = stepCount
        } else {
          break
        }
      } else {
        idleConfirm = 0
        lastSeenCount = stepCount
      }
      await delay(750, null, {signal})
    }
    await emitDesktopContext(emit, rpc, id, undefined, lastCheckpointStep ? { knownSteps: [lastCheckpointStep.step], knownStepOffset: lastCheckpointStep.idx } : undefined)
    if (isCompactTurn && !lastError) {
      emit('log', '::step::' + JSON.stringify({ id: 'ag-compact', kind: 'info', title: '已完成会话上下文压缩', status: 'done' }))
      if (!output) {
        emit('text', '已完成当前会话的上下文压缩（`/compact`）。')
        output = true
      }
    }
    const initBgTasks = []
    if (stepStates.size > 0 || !lastError || !output) {
      const tail = await rpc('GetCascadeTrajectorySteps', { cascadeId: id, stepOffset: offset, trajectoryVerbosity: 2 }).catch(() => ({ steps: [] }))
      initBgTasks.push(...extractBackgroundTasksFromSteps(tail?.steps || [], offset))
    }
    if (!nextUser && (!lastError || initBgTasks.length > 0)) {
      watchDesktopCallbacks({
        app,
        cascadeId: id,
        offset,
        settled,
        onFollowup: (type, value) => emit(type, value),
        rpc: rpc,
        initialRunning: false,
        initialBgTasks: initBgTasks,
        stepCount: lastSeenCount,
        accessMode: access
      })
    }
    if (lastError || (!output && initBgTasks.length === 0)) throw Error(lastError || 'Antigravity 已结束本轮，未返回正文。')
  } finally {
    if (!callbackWatchers.has(id)) activeDesktopRpcs.delete(id)
    if (signal.aborted && sending && !nextUser) {
      // Only stop our own turn; a new user message may already be running in the desktop.
      const meta = await rpc('GetAllCascadeTrajectories', {excludeSubtrajectories:true}).catch(() => null)
      const last = meta?.trajectorySummaries?.[id]?.lastUserInputStepIndex
      if (last != null) {
        const tail = await rpc('GetCascadeTrajectorySteps', {cascadeId:id,stepOffset:last,trajectoryVerbosity:2}).catch(() => null)
        if (tail?.steps?.[0]?.userInput?.clientMessageId === messageId) await rpc('CancelCascadeInvocation', {cascadeId:id}).catch(() => {})
      }
    }
  }
}

export async function readDesktopHistory(cascadeId) {
  if (!cascadeId) return null
  const app = desktopApp()
  if (!app) return null
  const rpc = await findDesktop(app).catch(() => null)
  if (!rpc) return null
  const signal = AbortSignal.timeout(4000)
  const {steps = []} = await rpc('GetCascadeTrajectorySteps', {cascadeId, stepOffset:0, trajectoryVerbosity:2}, signal).catch(() => ({steps:[]}))
  if (!steps.length) return null
  const turns = []
  let assistantBuf = []
  const flushAssistant = () => {
    const text = assistantBuf.join('\n\n').trim()
    if (text) turns.push({role:'assistant', text, time:Date.now()})
    assistantBuf = []
  }
  for (const step of steps) {
    if (step.userInput) {
      flushAssistant()
      const items = Array.isArray(step.userInput.items) ? step.userInput.items : []
      const text = items.map(it => it?.text || '').filter(Boolean).join('\n').trim()
      if (text) turns.push({role:'user', text, time:Date.now()})
      continue
    }
    if (!isTerminalStep(step)) continue
    const text = step.plannerResponse?.modifiedResponse || step.plannerResponse?.response || step.notifyUser?.notificationContent
    if (text && text.trim()) assistantBuf.push(text.trim())
  }
  flushAssistant()
  return turns
}

export async function readDesktopTitle(cascadeId) {
  if (!cascadeId) return ''
  const app = desktopApp()
  if (!app) return ''
  const rpc = await findDesktop(app).catch(() => null)
  if (!rpc) return ''
  const signal = AbortSignal.timeout(3000)
  const meta = await rpc('GetAllCascadeTrajectories', { excludeSubtrajectories: true }, signal).catch(() => null)
  const info = meta?.trajectorySummaries?.[cascadeId]
  const title = info?.annotations?.title || info?.summary || ''
  return typeof title === 'string' ? title.trim() : ''
}

export async function setDesktopTitle(cascadeId, title) {
  if (!cascadeId || !title) return false
  const app = desktopApp()
  if (!app) return false
  const rpc = await findDesktop(app).catch(() => null)
  if (!rpc) return false
  await rpc('UpdateConversationAnnotations', { cascadeIds: [cascadeId], annotations: { title }, mergeAnnotations: true }, AbortSignal.timeout(5000))
  return true
}

export async function listDesktopSessions(projectDir = '') {
  const app = desktopApp()
  if (!app) return []
  const rpc = await findDesktop(app).catch(() => null)
  if (!rpc) return []
  const signal = AbortSignal.timeout(5000)
  const [meta, projList] = await Promise.all([
    rpc('GetAllCascadeTrajectories', { excludeSubtrajectories: true }, signal).catch(() => null),
    rpc('ListProjects', {}, signal).catch(() => ({ projectIds: [] }))
  ])
  const summaries = meta?.trajectorySummaries || {}
  const projectDirs = new Map()
  const projectIds = projList?.projectIds || []
  if (projectIds.length) {
    const { projects = [] } = await rpc('ReadProjects', { ids: projectIds }, signal).catch(() => ({ projects: [] }))
    for (const p of projects) {
      const res = p?.projectResources?.resources || []
      const folder = res.find(r => r?.folderUri?.startsWith('file:'))
      if (folder?.folderUri) {
        const fsPath = await realpath(fileURLToPath(folder.folderUri)).catch(() => cleanPathLike(folder.folderUri))
        projectDirs.set(p.id, fsPath)
      }
    }
  }
  const normTarget = projectDir ? await realpath(projectDir).catch(() => projectDir) : ''
  const out = []
  for (const [id, info] of Object.entries(summaries)) {
    if (!info || Number(info.stepCount || 0) <= 0) continue
    const title = String(info?.annotations?.title || info?.summary || '').trim() || '未命名 Antigravity 会话'
    let cwd = ''
    const ws = Array.isArray(info.workspaces) ? info.workspaces : []
    for (const w of ws) {
      const uri = w?.workspaceFolderAbsoluteUri || w?.gitRootAbsoluteUri || ''
      if (uri) { cwd = cleanPathLike(uri); break }
    }
    if (!cwd && info.projectId && projectDirs.has(info.projectId)) {
      cwd = projectDirs.get(info.projectId)
    }
    const normCwd = cwd ? await realpath(cwd).catch(() => cwd) : ''
    const updatedAt = info.lastModifiedTime ? (Date.parse(info.lastModifiedTime) || 0) : (info.createdTime ? (Date.parse(info.createdTime) || 0) : 0)
    out.push({
      agent: 'Antigravity',
      nativeId: id,
      title,
      cwd: normCwd || cwd,
      updatedAt,
      sameProject: Boolean(normTarget && normCwd && normTarget === normCwd)
    })
  }
  return out.sort((a, b) => (Number(b.sameProject) - Number(a.sameProject)) || (b.updatedAt - a.updatedAt))
}

/**
 * Queries Antigravity Desktop for both background tasks (non-terminal tool/command/schedule steps)
 * and active cascades across the given cascadeIds.
 */
export async function readDesktopActiveCascades(cascadeIds = [], opts = {}) {
  const uniqueIds = [...new Set((cascadeIds || []).filter(Boolean).map(String))]
  if (!uniqueIds.length) return { tasksByCascade: {}, activeCascades: [] }
  let rpc = opts.rpc || null
  if (!rpc) {
    const app = desktopApp()
    if (!app) return { tasksByCascade: {}, activeCascades: [] }
    rpc = await findDesktop(app).catch(() => null)
    if (!rpc) return { tasksByCascade: {}, activeCascades: [] }
  }
  const signal = opts.signal || AbortSignal.timeout(5000)
  const meta = await rpc('GetAllCascadeTrajectories', { excludeSubtrajectories: false }, signal).catch(() => null)
  const summaries = meta?.trajectorySummaries || {}
  const now = Date.now()
  const prioritySet = new Set((opts.priorityIds || []).filter(Boolean).map(String))
  const tasksByCascade = {}
  const activeCascades = []
  for (const id of uniqueIds) {
    const info = summaries[id]
    if (!info) continue
    const stepCount = Number(info.stepCount || 0)
    if (stepCount <= 0) continue
    const updatedAt = info.lastModifiedTime ? (Date.parse(info.lastModifiedTime) || 0) : 0
    const isActive = isDesktopCascadeActive(summaries, id)
    if (isActive) activeCascades.push(id)
    // Skip very old inactive conversations unless explicitly prioritized (e.g. active room or previously had tasks)
    if (!isActive && !prioritySet.has(id) && updatedAt > 0 && now - updatedAt > 12 * 60 * 60 * 1000) continue
    const tailSize = 120
    const startOffset = Math.max(0, stepCount - tailSize)
    const res = await rpc('GetCascadeTrajectorySteps', { cascadeId: id, stepOffset: startOffset, trajectoryVerbosity: 2 }, signal).catch(() => null)
    const tasks = extractBackgroundTasksFromSteps(res?.steps || [], startOffset)
    if (tasks.length > 0) tasksByCascade[id] = tasks
  }
  return { tasksByCascade, activeCascades }
}

/**
 * Queries Antigravity Desktop for running background tasks (non-terminal tool/command steps)
 * across the given cascadeIds, including tasks started in earlier turns or directly in the desktop app.
 */
export async function readDesktopBackgroundTasks(cascadeIds = [], opts = {}) {
  const { tasksByCascade } = await readDesktopActiveCascades(cascadeIds, opts)
  return tasksByCascade
}

/**
 * Re-attaches a callback watcher to an already-running or background-task-holding Antigravity
 * cascade (e.g. after OminiHive restarted or recovered from a transient mid-turn error).
 */
export async function attachDesktopWatcher({ app = desktopApp(), cascadeId, onFollowup, accessMode = 'workspace', rpc = null } = {}) {
  if (!cascadeId || typeof onFollowup !== 'function') return false
  if (callbackWatchers.has(cascadeId) || activeDesktopRpcs.has(cascadeId)) return false
  if (!rpc) {
    if (!app) return false
    rpc = await findDesktop(app).catch(() => null)
    if (!rpc) return false
  }
  const signal = AbortSignal.timeout(5000)
  const meta = await rpc('GetAllCascadeTrajectories', { excludeSubtrajectories: false }, signal).catch(() => null)
  const summaries = meta?.trajectorySummaries || {}
  const summary = summaries[cascadeId]
  if (!summary) return false
  const stepCount = Number(summary.stepCount || 0)
  const isActive = isDesktopCascadeActive(summaries, cascadeId)
  const rawUserIdx = summary.lastUserInputStepIndex != null ? Number(summary.lastUserInputStepIndex) : NaN
  const rawStartOffset = Number.isFinite(rawUserIdx) && rawUserIdx >= 0
    ? rawUserIdx
    : Math.max(0, stepCount - 120)
  const res = await rpc('GetCascadeTrajectorySteps', { cascadeId, stepOffset: rawStartOffset, trajectoryVerbosity: 2 }, signal).catch(() => null)
  const allSteps = Array.isArray(res?.steps) ? res.steps : []
  let sliceFrom = 0
  for (let i = allSteps.length - 1; i >= 0; i--) {
    if (allSteps[i]?.userInput) { sliceFrom = i; break }
  }
  const startOffset = rawStartOffset + sliceFrom
  const steps = allSteps.slice(sliceFrom)
  const initialBgTasks = extractBackgroundTasksFromSteps(steps, startOffset)
  if (!isActive && initialBgTasks.length === 0) return false

  const settled = new Set()
  const reportedRunning = new Set()
  let lastPlanStep = null
  let lastFocusStep = null
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i], idx = startOffset + i
    if (!step) continue
    if (isTerminalStep(step)) {
      settled.add(idx)
      if (!step.userInput && !step.plannerResponse && !step.errorMessage) {
        if (parseAgPlanSteps(step)) lastPlanStep = step
        else if (step.metadata?.toolCall?.name === 'update_focus') lastFocusStep = step
      }
      continue
    }
    if (!step.userInput && !step.plannerResponse && !step.errorMessage && step.metadata?.toolCall?.name !== 'update_steps') {
      const item = buildAgToolStep(step, idx, 'running')
      if (item) {
        reportedRunning.add(idx)
        onFollowup('log', '::step::' + JSON.stringify(item))
      }
    }
  }
  if (lastPlanStep) emitAgSpecialStep(lastPlanStep, onFollowup)
  if (lastFocusStep) emitAgSpecialStep(lastFocusStep, onFollowup)
  let watchOffset = startOffset
  while (settled.has(watchOffset)) {
    settled.delete(watchOffset)
    watchOffset++
  }
  watchDesktopCallbacks({
    app,
    cascadeId,
    offset: watchOffset,
    settled,
    reportedRunning,
    onFollowup,
    rpc,
    initialRunning: isActive,
    initialBgTasks,
    stepCount,
    accessMode
  })
  return true
}
