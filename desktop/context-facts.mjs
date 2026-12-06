import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { parseTraceSteps } from './context-archive.mjs'

const FILE_TOOL_RE = /^(?:edit|write|multiedit|multi_edit|replace|patch|apply_patch|create_file|update_file|modify|修改文件)/i
const CMD_TOOL_RE = /^(?:bash|shell|command|exec|run|terminal)/i
const PATH_LINE_RE = /^[^\s<>|*?]+(?:\.[A-Za-z0-9_-]{1,12})$/

function normalizeRel(projectDir, rawPath) {
  const s = String(rawPath || '').trim().replace(/^["'`]+|["'`]+$/g, '')
  if (!s || s.length > 260) return ''
  if (projectDir && path.isAbsolute(s)) {
    const rel = path.relative(projectDir, s)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel
  }
  return s.replace(/^\.\//, '')
}

function extractFilesFromStep(step, projectDir) {
  const files = []
  const kind = String(step?.kind || '')
  const title = String(step?.title || '').trim()
  const detail = String(step?.detail || '')

  // Explicit file-change steps (Codex fileChange, etc.)
  if (kind === 'file' && /修改|编辑|写入|创建|删除|change|edit|write/i.test(title)) {
    for (const line of detail.split(/\r?\n/)) {
      const cleaned = line.trim().replace(/^[-*•]\s*/, '').replace(/^[AMD?R]\s+/, '')
      if (cleaned && (cleaned.includes('/') || PATH_LINE_RE.test(cleaned))) {
        const rel = normalizeRel(projectDir, cleaned)
        if (rel) files.push(rel)
      }
    }
    const titlePath = title.split('·').slice(1).join('·').trim()
    if (titlePath && !/\d+\s*个/.test(titlePath) && (titlePath.includes('/') || PATH_LINE_RE.test(titlePath))) {
      const rel = normalizeRel(projectDir, titlePath)
      if (rel) files.push(rel)
    }
    return files
  }

  // Tool calls like `Edit · src/App.tsx` or `Write · foo.mjs`
  if (kind === 'tool' && FILE_TOOL_RE.test(title)) {
    const afterDot = title.split('·').slice(1).join('·').trim()
    if (afterDot) {
      const candidate = afterDot.split(/\s+/)[0]
      if (candidate && (candidate.includes('/') || PATH_LINE_RE.test(candidate))) {
        const rel = normalizeRel(projectDir, candidate)
        if (rel) files.push(rel)
      }
    }
    const jsonMatch = detail.match(/"(?:file_path|path|target_file)"\s*:\s*"([^"]+)"/)
    if (jsonMatch?.[1]) {
      const rel = normalizeRel(projectDir, jsonMatch[1])
      if (rel) files.push(rel)
    }
  }
  return files
}

function extractCommandFromStep(step) {
  const kind = String(step?.kind || '')
  const title = String(step?.title || '').trim()
  if (kind !== 'cmd' && !(kind === 'tool' && CMD_TOOL_RE.test(title))) return null
  const status = step?.status === 'error' ? '失败' : step?.status === 'done' ? '通过' : ''
  if (!status) return null
  const cmd = title
    .replace(/^\[子代理\]\s*/, '')
    .replace(/^(?:Bash|Shell|Command|Terminal)\s*·\s*/i, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 80)
  if (!cmd) return null
  return { cmd, status }
}

/**
 * Extract structured ground-truth actions (modified files & executed commands)
 * from a list of messages' execution logs (`::step::`).
 */
export function extractAgentActivityFacts(messages = [], projectDir = '') {
  const byAgent = new Map()
  for (const m of messages) {
    if (!m || m.author === '我' || !m.log) continue
    const steps = parseTraceSteps(m.log)
    if (!steps.length) continue
    let entry = byAgent.get(m.author)
    if (!entry) {
      entry = { agent: m.author, files: new Set(), commands: [] }
      byAgent.set(m.author, entry)
    }
    for (const s of steps) {
      for (const f of extractFilesFromStep(s, projectDir)) entry.files.add(f)
      const cmd = extractCommandFromStep(s)
      if (cmd) entry.commands.push(cmd)
    }
  }
  const out = []
  for (const entry of byAgent.values()) {
    const files = [...entry.files].slice(0, 12)
    // Keep only the last 4 commands per agent to stay crisp.
    const commands = entry.commands.slice(-4)
    if (files.length || commands.length) {
      out.push({ agent: entry.agent, files, commands })
    }
  }
  return out
}

const NOT_REPO = Object.freeze({ isRepo: false, branch: '', files: [], totalChanged: 0 })

function gitOpts(projectDir) {
  // GIT_OPTIONAL_LOCKS=0: a read-only snapshot must never grab index.lock and collide with an agent's own git commands.
  return {
    cwd: projectDir,
    encoding: 'utf8',
    timeout: 1200,
    maxBuffer: 256 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  }
}

function isGitRepo(projectDir) {
  return Boolean(projectDir) && existsSync(path.join(projectDir, '.git'))
}

/** Build the facts object from raw git outputs; `statusRaw === null` means `git status` failed. */
function buildGitFacts(branchRaw, statusRaw, numstatRaw) {
  const branch = String(branchRaw || '').trim()
  if (statusRaw === null) return { isRepo: true, branch, files: [], totalChanged: 0 }
  const statusMap = new Map()
  for (const line of String(statusRaw).split(/\r?\n/)) {
    if (!line || line.length < 4) continue
    const xy = line.slice(0, 2)
    let file = line.slice(3).trim()
    if (file.includes(' -> ')) file = file.split(' -> ').pop().trim()
    file = file.replace(/^"|"$/g, '')
    if (!file || file.startsWith('.ominihive/')) continue
    const code = xy === '??' ? 'U' : xy.includes('D') ? 'D' : xy.includes('A') ? 'A' : xy.includes('R') ? 'R' : 'M'
    statusMap.set(file, { path: file, status: code, added: 0, deleted: 0 })
  }
  for (const line of String(numstatRaw || '').split(/\r?\n/)) {
    if (!line) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const item = statusMap.get(parts[2].trim())
    if (!item) continue
    const add = Number(parts[0])
    const del = Number(parts[1])
    if (Number.isFinite(add)) item.added = add
    if (Number.isFinite(del)) item.deleted = del
  }
  const allFiles = [...statusMap.values()]
  return { isRepo: true, branch, totalChanged: allFiles.length, files: allFiles.slice(0, 14) }
}

/**
 * Synchronous git working-tree snapshot (fails gracefully if non-git).
 * Blocks the calling thread — only for one-off prompt assembly; UI paths must use readGitFactsAsync.
 */
export function readGitFacts(projectDir) {
  if (!isGitRepo(projectDir)) return { ...NOT_REPO }
  const opts = gitOpts(projectDir)
  const run = args => { try { return execFileSync('git', args, opts) } catch { return null } }
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD'])
  const status = run(['status', '--porcelain=v1', '-uall'])
  const numstat = status === null ? '' : run(['diff', '--numstat', 'HEAD'])
  return buildGitFacts(branch, status, numstat)
}

const gitFactsCache = new Map() // projectDir -> { at, value, pending }

/**
 * Non-blocking git snapshot for UI refreshes. Results are cached per project for `maxAgeMs`, and concurrent
 * callers share one in-flight scan, so a burst of change notifications costs at most one git run.
 */
export function readGitFactsAsync(projectDir, { maxAgeMs = 3000 } = {}) {
  if (!isGitRepo(projectDir)) return Promise.resolve({ ...NOT_REPO })
  const entry = gitFactsCache.get(projectDir)
  if (entry?.value && Date.now() - entry.at < maxAgeMs) return Promise.resolve(entry.value)
  if (entry?.pending) return entry.pending
  const opts = gitOpts(projectDir)
  const run = args => new Promise(resolve => {
    execFile('git', args, opts, (err, stdout) => resolve(err ? null : stdout))
  })
  const pending = Promise.all([
    run(['rev-parse', '--abbrev-ref', 'HEAD']),
    run(['status', '--porcelain=v1', '-uall']),
    run(['diff', '--numstat', 'HEAD'])
  ]).then(([branch, status, numstat]) => {
    const value = buildGitFacts(branch, status, numstat)
    gitFactsCache.set(projectDir, { at: Date.now(), value, pending: null })
    return value
  })
  gitFactsCache.set(projectDir, { at: entry?.at || 0, value: entry?.value || null, pending })
  return pending
}

/**
 * Collect both workspace git facts and recent agent activity facts for prompt injection (synchronous).
 */
export function collectWorkspaceFacts(projectDir, messages = [], precomputedGit = null) {
  const git = precomputedGit || readGitFacts(projectDir)
  const agentActivity = extractAgentActivityFacts(messages, projectDir)
  return { git, agentActivity }
}

/** Async variant for UI/IPC paths: never blocks the Electron main thread on git. */
export async function collectWorkspaceFactsAsync(projectDir, messages = []) {
  const git = await readGitFactsAsync(projectDir)
  const agentActivity = extractAgentActivityFacts(messages, projectDir)
  return { git, agentActivity }
}

/**
 * Format compact `<workspace_facts>` block for prompt injection.
 * Returns empty string if there are no meaningful facts to report.
 */
export function formatWorkspaceFactsBlock(facts) {
  if (!facts) return ''
  const lines = []
  const activity = Array.isArray(facts.agentActivity) ? facts.agentActivity : []
  for (const item of activity) {
    const parts = []
    if (item.files?.length) parts.push(`修改文件：${item.files.slice(0, 8).join(', ')}${item.files.length > 8 ? ` 等 ${item.files.length} 个` : ''}`)
    if (item.commands?.length) {
      const cmdStr = item.commands.map(c => `\`${c.cmd}\`(${c.status})`).join('；')
      parts.push(`执行命令：${cmdStr}`)
    }
    if (parts.length) lines.push(`- [${item.agent}] ${parts.join(' | ')}`)
  }
  const git = facts.git
  if (git?.isRepo && git.totalChanged > 0) {
    const fileSummaries = git.files.slice(0, 10).map(f => {
      const stat = (f.added || f.deleted) ? ` (+${f.added}/-${f.deleted})` : ''
      return `${f.status} ${f.path}${stat}`
    })
    const more = git.totalChanged > fileSummaries.length ? ` 等共 ${git.totalChanged} 个文件` : ''
    lines.push(`- [Git 工作区${git.branch ? ` · ${git.branch}` : ''}] 未提交变更：${fileSummaries.join(', ')}${more}`)
  }
  if (!lines.length) return ''
  return ['[工作区客观事实快照（来自工具轨迹与 Git，高于自然语言转述）]', ...lines].join('\n')
}
