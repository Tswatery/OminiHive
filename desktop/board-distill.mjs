import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { spawnResolved, killProcessTree } from './platform.mjs'

export const BOARD_CATEGORIES = ['constraint', 'decision', 'open', 'artifact']

export function readDefaultDistillModel(agent) {
  try {
    if (agent === 'Codex') {
      const p = path.join(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'config.toml')
      if (existsSync(p)) {
        const raw = readFileSync(p, 'utf8')
        const m = raw.match(/^\s*model\s*=\s*['"]([^'"]+)['"]/m)?.[1]?.trim()
        if (m) return m
      }
      return ''
    }
    if (agent === 'Claude') {
      const p = path.join(homedir(), '.claude', 'settings.json')
      if (existsSync(p)) {
        const cfg = JSON.parse(readFileSync(p, 'utf8'))
        const role = String(cfg?.model || '').trim()
        if (role) return cfg?.env?.[`ANTHROPIC_DEFAULT_${role.toUpperCase()}_MODEL_NAME`] || cfg?.env?.[`ANTHROPIC_DEFAULT_${role.toUpperCase()}_MODEL`] || role
      }
      return 'default'
    }
    if (agent === 'Kimi') {
      for (const p of [path.join(homedir(), '.kimi-code', 'config.toml'), path.join(homedir(), '.kimi', 'config.toml')]) {
        if (!existsSync(p)) continue
        const raw = readFileSync(p, 'utf8')
        const dm = raw.match(/^\s*default_model\s*=\s*['"]([^'"]+)['"]/m)?.[1]?.trim()
        if (dm) return dm
      }
      return ''
    }
  } catch {}
  return ''
}

export function normalizeBoardCategory(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'constraint' || s === 'constraints' || s === '约束' || s === '硬约束') return 'constraint'
  if (s === 'decision' || s === 'decisions' || s === '决策' || s === '已定决策' || s === '共识') return 'decision'
  if (s === 'open' || s === 'todo' || s === 'issue' || s === 'issues' || s === '分歧' || s === '待办') return 'open'
  if (s === 'artifact' || s === 'artifacts' || s === '产出' || s === '关键产出' || s === '文件') return 'artifact'
  return 'decision'
}

export function buildDistillPrompt({ messages = [], existingItems = [], factsBlock = '' } = {}) {
  const recent = messages
    .filter(m => m && m.status !== '执行中' && String(m.body || '').trim())
    .slice(-24)

  let budget = 22000
  const transcript = []
  for (let i = recent.length - 1; i >= 0 && budget > 400; i--) {
    const m = recent[i]
    const raw = String(m.body || '').trim()
    const clean = raw.length > 1800 ? raw.slice(0, 900) + '\n…\n' + raw.slice(-700) : raw
    const line = `[${m.author}]: ${clean}`
    if (line.length > budget && transcript.length > 0) break
    budget -= line.length
    transcript.unshift(line)
  }

  const pinnedLines = existingItems
    .filter(it => it && it.pinned && it.status !== 'resolved')
    .map(it => `- [${it.category}] ${it.content}`)

  return [
    '你是多 Agent 研发讨论的「共识黑板提炼器」。请阅读以下项目群聊记录，将高价值共享上下文压缩为结构化 JSON，供后续所有 Agent 对齐。',
    '',
    '严格分类定义（category 只能取以下 4 个值）：',
    '1. "constraint"：用户明确提出或确认的硬约束、边界条件、禁止项（例如“不要麦克风”、“必须兼容旧格式”）。',
    '2. "decision"：已经敲定的技术方案、架构选型、最终结论。',
    '3. "open"：尚未解决的问题、Agent 间的方案分歧、明确待办事项。',
    '4. "artifact"：实际产出或重点涉及的核心文件路径、接口契约、关键改动点。',
    '',
    '输出规范：',
    '- 只输出一个合法 JSON 对象，格式为：{"items":[{"category":"constraint|decision|open|artifact","content":"精炼中文单句（不超过80字）","source_agent":"我|Codex|Claude|..."}]}',
    '- 不要输出任何 Markdown 围栏之外的解释文字。',
    '- 每个分类最多 6 条，总数不超过 16 条；去重合并，剔除过程废话和已过时方案。',
    pinnedLines.length ? '- 下方「用户手动钉选条目」已永久保留，不要重复输出相同意思的条目。' : '',
    '',
    pinnedLines.length ? '【用户手动钉选条目（勿重复）】\n' + pinnedLines.join('\n') : '',
    factsBlock ? `【工作区客观事实】\n${factsBlock}` : '',
    '【对话记录】',
    transcript.join('\n\n---\n\n')
  ].filter(Boolean).join('\n')
}

export function parseDistilledBoardItems(rawText = '') {
  const s = String(rawText || '').trim()
  if (!s) return []
  const candidates = []
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi
  for (const m of s.matchAll(fenceRe)) {
    if (m[1]?.trim()) candidates.push(m[1].trim())
  }
  const firstBrace = s.indexOf('{')
  const lastBrace = s.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(s.slice(firstBrace, lastBrace + 1))
  }
  candidates.push(s)

  let parsed = null
  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand)
      if (obj && (Array.isArray(obj.items) || Array.isArray(obj))) {
        parsed = Array.isArray(obj) ? obj : obj.items
        break
      }
    } catch {}
  }
  if (!Array.isArray(parsed)) return []

  const seen = new Set()
  const perCat = { constraint: 0, decision: 0, open: 0, artifact: 0 }
  const out = []
  for (const row of parsed) {
    if (!row || typeof row !== 'object') continue
    const category = normalizeBoardCategory(row.category)
    const content = String(row.content || row.text || '').replace(/\s+/g, ' ').trim().slice(0, 160)
    if (content.length < 3) continue
    const dedupKey = category + ':' + content.toLowerCase().replace(/[\s，。,.!?！？:：\-]+/g, '')
    if (seen.has(dedupKey)) continue
    if (perCat[category] >= 6) continue
    seen.add(dedupKey)
    perCat[category] += 1
    const source_agent = String(row.source_agent || row.source || '').trim().slice(0, 32)
    out.push({ category, content, source_agent })
    if (out.length >= 16) break
  }
  return out
}

function runCodexDistill({ exe, env, prompt, model = '', timeoutMs }) {
  return new Promise(resolve => {
    let dir
    try { dir = mkdtempSync(path.join(tmpdir(), 'ominihive-board-')) } catch { return resolve('') }
    const out = path.join(dir, 'board.json')
    const runOnce = (lean) => new Promise(res => {
      const args = ['exec', '--ephemeral', '--skip-git-repo-check',
        ...(model ? ['-m', model] : []),
        '-c', 'model_reasoning_effort="low"', '-s', 'read-only', '-C', dir, '-o', out]
      if (lean) args.push('--ignore-user-config', '--ignore-rules', '-c', 'project_doc_max_bytes=0')
      args.push('-')
      let child
      let settled = false
      const done = text => {
        if (settled) return
        settled = true
        if (child) killProcessTree(child, 'SIGTERM')
        res(text)
      }
      try {
        child = spawnResolved(exe, args, {
          cwd: dir, env, stdio: ['pipe', 'ignore', 'ignore'],
          timeout: timeoutMs, onTimeout: () => done('')
        })
      } catch {
        return done('')
      }
      child.stdin.once('error', () => done(''))
      child.once('error', () => done(''))
      child.once('close', code => {
        let text = ''
        if (code === 0) { try { text = readFileSync(out, 'utf8') } catch {} }
        done(text)
      })
      child.stdin.end(prompt)
    })

    ;(async () => {
      try {
        for (const lean of [true, false]) {
          const text = await runOnce(lean)
          if (text.trim()) return resolve(text)
        }
        resolve('')
      } finally {
        try { rmSync(dir, { recursive: true, force: true }) } catch {}
      }
    })()
  })
}

function runStdoutCli({ exe, args, env, stdinText = '', timeoutMs }) {
  return new Promise(resolve => {
    let stdout = ''
    let child
    let settled = false
    const done = text => {
      if (settled) return
      settled = true
      if (child) killProcessTree(child, 'SIGTERM')
      resolve(text)
    }
    try {
      child = spawnResolved(exe, args, {
        env, stdio: ['pipe', 'pipe', 'ignore'],
        timeout: timeoutMs, onTimeout: () => done(stdout)
      })
    } catch {
      return done('')
    }
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stdin.once('error', () => done(''))
    child.once('error', () => done(''))
    child.once('close', code => done(code === 0 ? stdout : ''))
    if (stdinText) child.stdin.end(stdinText)
    else child.stdin.end()
  })
}

/**
 * Distills room conversation into structured consensus board items using the user's
 * chosen local CLI (or falling back Codex -> Claude -> Kimi), returning the exact engine & model used.
 */
export async function distillRoomBoard({
  binaries = {},
  env = process.env,
  messages = [],
  existingItems = [],
  factsBlock = '',
  preferredAgent = '',
  preferredModel = '',
  preferredModelLabel = '',
  timeoutMs = 60000
} = {}) {
  const prompt = buildDistillPrompt({ messages, existingItems, factsBlock })
  const order = ['Codex', 'Claude', 'Kimi']
  const candidates = preferredAgent && order.includes(preferredAgent)
    ? [preferredAgent, ...order.filter(a => a !== preferredAgent)]
    : order

  let raw = ''
  let engine = ''
  let usedModel = ''

  for (const agent of candidates) {
    const exe = binaries[agent]
    if (!exe) continue
    const explicitModel = agent === preferredAgent ? String(preferredModel || '').trim() : ''
    const resolvedModel = explicitModel || readDefaultDistillModel(agent)

    if (agent === 'Codex') {
      raw = await runCodexDistill({ exe, env, prompt, model: resolvedModel, timeoutMs })
    } else if (agent === 'Claude') {
      const args = ['-p', '--output-format', 'text', '--permission-mode', 'dontAsk', '--restricted', '--strict-mcp-config']
      if (explicitModel) args.push('--model', explicitModel)
      raw = await runStdoutCli({ exe, args, env, stdinText: prompt, timeoutMs })
    } else if (agent === 'Kimi') {
      const args = ['-p', prompt, '--output-format', 'text']
      if (explicitModel) args.push('-m', explicitModel)
      raw = await runStdoutCli({ exe, args, env, timeoutMs })
    }

    if (raw && raw.trim()) {
      engine = agent
      usedModel = (agent === preferredAgent && preferredModelLabel)
        ? String(preferredModelLabel).trim()
        : (resolvedModel || '默认模型')
      break
    }
  }

  const items = parseDistilledBoardItems(raw)
  const distilledBy = engine ? (usedModel && usedModel !== 'default' ? `${engine} · ${usedModel}` : engine) : ''
  return { items, engine, model: usedModel, distilledBy }
}
