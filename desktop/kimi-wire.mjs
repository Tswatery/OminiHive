// Live reader for a Kimi Code session's `wire.jsonl`.
// `kimi -p --output-format stream-json` prints text and tool calls but never the model's
// thinking or token usage; both are only written to the session wire, so a run tails it.
import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { kimiUsageFromWire, kimiWindowFor } from './context-usage.mjs'

export function kimiSessionRoots() {
  return [path.join(homedir(), '.kimi-code', 'sessions'), path.join(homedir(), '.kimi', 'sessions')]
}

function wireOf(sessionDir) {
  return path.join(sessionDir, 'agents', 'main', 'wire.jsonl')
}

/** Wire of an existing session, by id. */
export function findKimiWireSync(sessionId, roots = kimiSessionRoots()) {
  if (!sessionId) return ''
  for (const root of roots) {
    let dirs = []
    try { dirs = readdirSync(root) } catch { continue }
    for (const wd of dirs) {
      const file = wireOf(path.join(root, wd, sessionId))
      if (existsSync(file)) return file
    }
  }
  return ''
}

function promptKey(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200)
}

/** First user prompt recorded in a wire, read from its head. */
function firstPrompt(file) {
  let fd
  try {
    fd = openSync(file, 'r')
    const buf = Buffer.alloc(256 * 1024)
    const n = readSync(fd, buf, 0, buf.length, 0)
    for (const line of buf.subarray(0, n).toString('utf8').split('\n')) {
      if (!line.includes('"turn.prompt"')) continue
      try {
        const e = JSON.parse(line)
        const text = (Array.isArray(e.input) ? e.input : []).map(p => p?.text || '').join('')
        return text
      } catch { return '' }
    }
  } catch {} finally { if (fd !== undefined) try { closeSync(fd) } catch {} }
  return ''
}

/**
 * The wire of a session this run just created: started after `since`, in `cwd`,
 * and opened with `prompt` (so two runs in one folder cannot swap sessions).
 */
export function findNewKimiWire({ cwd, since, prompt, roots = kimiSessionRoots() }) {
  let real = cwd
  try { real = realpathSync(cwd) } catch {}
  const want = promptKey(prompt)
  for (const root of roots) {
    let dirs = []
    try { dirs = readdirSync(root) } catch { continue }
    for (const wd of dirs) {
      const wdPath = path.join(root, wd)
      try { if (statSync(wdPath).mtimeMs < since - 5000) continue } catch { continue }
      let sessions = []
      try { sessions = readdirSync(wdPath) } catch { continue }
      for (const sid of sessions) {
        if (!sid.startsWith('session_')) continue
        const dir = path.join(wdPath, sid)
        let state
        try { state = JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')) } catch { continue }
        if (!(state.createdAt >= since - 2000)) continue
        if (state.cwd && state.cwd !== real && state.cwd !== cwd) continue
        const file = wireOf(dir)
        if (!existsSync(file)) continue
        if (want && promptKey(firstPrompt(file)) !== want) continue
        return { sessionId: state.id || sid, file }
      }
    }
  }
  return null
}

/** Main-agent thinking blocks in a chunk of wire lines. */
export function kimiThoughtsFromWire(text) {
  const out = []
  for (const line of String(text || '').split('\n')) {
    if (!line.includes('"think"')) continue
    let e
    try { e = JSON.parse(line) } catch { continue }
    if (e.agentId && e.agentId !== 'main') continue
    const part = e.type === 'context.append_loop_event' && e.event?.type === 'content.part' ? e.event.part : null
    if (part?.type === 'think' && typeof part.think === 'string' && part.think.trim()) out.push(part.think)
  }
  return out
}

/**
 * Tail a Kimi wire while a run is going. `drain()` is synchronous so stdout handling can pull
 * in any thinking written just before the message it is about to show, keeping steps in order.
 */
export function createKimiWireWatcher({ cwd, session = '', prompt = '', since = Date.now(), findWire = findKimiWireSync, onThought, onUsage, interval = 500 }) {
  let file = '', sessionId = session, offset = 0, rest = '', timer = null, lastLookup = 0, windowTokens = 0, windowModel = ''

  function locate() {
    if (file) return true
    const now = Date.now()
    if (now - lastLookup < 400) return false
    lastLookup = now
    if (session) {
      const f = findWire?.(session)
      if (f && existsSync(f)) {
        file = f
        // Resumed session: only what this run appends.
        try { offset = statSync(f).size } catch { offset = 0 }
      }
    } else {
      const hit = findNewKimiWire({ cwd, since, prompt })
      if (hit) { file = hit.file; sessionId = hit.sessionId; offset = 0 }
    }
    return Boolean(file)
  }

  function drain() {
    if (!locate()) return
    let size = 0
    try { size = statSync(file).size } catch { return }
    if (size <= offset) return
    let fd
    let chunk = ''
    try {
      fd = openSync(file, 'r')
      const buf = Buffer.alloc(size - offset)
      const n = readSync(fd, buf, 0, buf.length, offset)
      offset += n
      chunk = buf.subarray(0, n).toString('utf8')
    } catch { return } finally { if (fd !== undefined) try { closeSync(fd) } catch {} }
    const text = rest + chunk
    const cut = text.lastIndexOf('\n')
    if (cut < 0) { rest = text; return }
    rest = text.slice(cut + 1)
    const lines = text.slice(0, cut)
    for (const t of kimiThoughtsFromWire(lines)) onThought?.(t)
    const usage = kimiUsageFromWire(lines)
    if (usage && (usage.usedTokens || usage.compacted)) {
      if (usage.model && usage.model !== windowModel) { windowModel = usage.model; windowTokens = kimiWindowFor(usage.model) }
      onUsage?.({ sessionId, sessionFile: file, ...usage, ...(windowTokens ? { windowTokens } : {}) })
    }
  }

  return {
    start() { if (!timer) { timer = setInterval(drain, interval); timer.unref?.() } },
    drain,
    stop() { if (timer) { clearInterval(timer); timer = null } drain() },
    get sessionId() { return sessionId },
    get file() { return file }
  }
}
