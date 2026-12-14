// Subscription quota for Codex (ChatGPT plan rate limits) and Antigravity (agy /usage).
// Both reads spend no model turns: Codex asks its app-server, agy answers /usage as a slash command.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { execFileResolved, spawnResolved, killProcessTree } from './platform.mjs'

const SESSION_MINUTES = 300
const WEEKLY_MINUTES = 10080
const MONTHLY_MINUTES = 43200
const MIN_AGY_USAGE_VERSION = '1.1.11'

export async function runInProcessGroup(exe, args = [], options = {}) {
  try {
    const result = await execFileResolved(exe, args, { timeout: 20000, maxBuffer: 512 * 1024, ...options })
    return { ...result, code: 0, timedOut: false, error: null }
  } catch (error) {
    return {
      stdout: error.stdout || '', stderr: error.stderr || error.message || '',
      code: Number.isInteger(error.code) ? error.code : null, timedOut: Boolean(error.timedOut), error
    }
  }
}

const VOLC_PERIOD_META = {
  session: { label: '5h', minutes: SESSION_MINUTES },
  weekly: { label: '每周', minutes: WEEKLY_MINUTES },
  monthly: { label: '每月', minutes: MONTHLY_MINUTES }
}

/** Map `volc-quota` Coding Plan reading into the unified `ProviderQuota` shape. */
export function mapVolcQuota(res) {
  if (!res || typeof res !== 'object') return failure('Volcengine', '火山方舟未返回额度信息')
  if (res.state !== 'ready') {
    const mappedState = res.state === 'login' ? 'login' : res.state === 'empty' ? 'unavailable' : 'error'
    return failure('Volcengine', res.message || '暂时无法获取火山方舟额度', mappedState)
  }
  const buckets = []
  for (const w of res.windows || []) {
    const used = finite(w?.used)
    if (used === null) continue
    const meta = VOLC_PERIOD_META[w.id] || { label: String(w.id || ''), minutes: 0 }
    buckets.push({
      id: String(w.id),
      label: meta.label,
      minutes: meta.minutes,
      usedPercent: clampPct(Math.round(used * 100) / 100),
      resetsAt: finite(w.reset)
    })
  }
  if (!buckets.length) return failure('Volcengine', '火山方舟未返回有效窗口数据', 'unavailable')
  buckets.sort((a, b) => (a.minutes || 0) - (b.minutes || 0))
  return {
    provider: 'Volcengine',
    state: 'ready',
    plan: 'Coding Plan',
    account: '',
    groups: [{ name: '', buckets }],
    resetCredits: 0,
    updatedAt: finite(res.checkedAt) || Date.now()
  }
}

function finite(value) {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

function clampPct(value) {
  return Math.min(100, Math.max(0, value))
}

function windowLabel(minutes) {
  if (Math.abs(minutes - SESSION_MINUTES) <= 1) return '5h'
  if (Math.abs(minutes - WEEKLY_MINUTES) <= 1) return '每周'
  if (minutes >= 43000 && minutes <= 44700) return '每月'
  if (minutes > 0 && minutes % 1440 === 0) return minutes / 1440 + '天'
  if (minutes > 0 && minutes % 60 === 0) return minutes / 60 + 'h'
  return ''
}

/** Map `account/rateLimits/read` to display windows (used percent, reset epoch ms). */
export function mapCodexRateLimits(result, account) {
  const limits = result?.rateLimits
  if (!limits || typeof limits !== 'object') return null
  const windows = []
  for (const raw of [limits.primary, limits.secondary]) {
    const used = finite(raw?.usedPercent)
    if (used === null) continue
    const minutes = finite(raw.windowDurationMins) || 0
    const reset = finite(raw.resetsAt)
    windows.push({
      id: minutes ? 'w' + minutes : 'w' + windows.length,
      label: windowLabel(minutes) || (windows.length ? '每周' : '5h'),
      minutes,
      usedPercent: clampPct(used),
      resetsAt: reset && reset > 0 ? reset * 1000 : null
    })
  }
  const individual = finite(limits.individualLimit?.remainingPercent)
  if (!windows.length && individual !== null) {
    const reset = finite(limits.individualLimit?.resetsAt)
    windows.push({ id: 'monthly', label: '每月', minutes: 43200, usedPercent: clampPct(100 - individual), resetsAt: reset ? reset * 1000 : null })
  }
  windows.sort((a, b) => (a.minutes || 0) - (b.minutes || 0))
  const credits = result?.rateLimitResetCredits
  const resetCredits = finite(credits?.availableCount)
  const plan = String(limits.planType || account?.planType || '')
  return {
    provider: 'Codex',
    state: 'ready',
    plan,
    account: String(account?.email || ''),
    groups: [{ name: '', buckets: windows }],
    resetCredits: resetCredits !== null && resetCredits > 0 ? resetCredits : 0,
    reachedType: limits.rateLimitReachedType || null,
    updatedAt: Date.now()
  }
}

/** Short status-bar label for an agy group name. */
function agyGroupShort(name) {
  const n = String(name || '')
  if (/^gemini/i.test(n)) return 'Gemini'
  if (/claude/i.test(n) && /gpt/i.test(n)) return 'Claude/GPT'
  return n.replace(/\s+models?$/i, '')
}

/** Parse the `agy -p /usage --output-format json` envelope. Null when it is not a usage reply. */
export function parseAgyUsage(stdout) {
  for (const line of String(stdout || '').split('\n')) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    let value
    try { value = JSON.parse(t) } catch { continue }
    if (value?.status !== 'SUCCESS' || value?.command?.name !== 'usage') continue
    const groups = []
    if (!Array.isArray(value.command.data?.groups)) continue
    for (const g of value.command.data.groups) {
      if (!g?.name || !Array.isArray(g.buckets)) continue
      const buckets = []
      for (const b of g.buckets) {
        const fraction = finite(b?.remaining_fraction)
        // Disabled buckets are unmetered; showing them as unused would invent headroom.
        if (!b?.id || fraction === null || b.disabled === true) continue
        const minutes = b.window === 'weekly' ? WEEKLY_MINUTES : b.window === '5h' ? SESSION_MINUTES : 0
        const reset = Date.parse(b.reset_time || '')
        buckets.push({
          id: String(b.id),
          label: windowLabel(minutes) || String(b.window || b.name || ''),
          minutes,
          usedPercent: clampPct(Math.round((1 - fraction) * 1000) / 10),
          resetsAt: Number.isFinite(reset) ? reset : null
        })
      }
      buckets.sort((a, b) => (b.minutes || 0) - (a.minutes || 0))
      if (buckets.length) groups.push({ name: agyGroupShort(g.name), buckets })
    }
    return { provider: 'Antigravity', state: 'ready', plan: '', account: '', groups, resetCredits: 0, updatedAt: Date.now() }
  }
  return null
}

/** True when agy treated the command as a billed prompt (conversation or turns recorded). */
export function agyRanModelTurn(stdout) {
  for (const line of String(stdout || '').split('\n')) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    try {
      const v = JSON.parse(t)
      if ((typeof v.num_turns === 'number' && v.num_turns > 0) || (typeof v.conversation_id === 'string' && v.conversation_id)) return true
    } catch {}
  }
  return false
}

export function versionAtLeast(version, min) {
  const a = String(version || '').match(/(\d+)\.(\d+)\.(\d+)/)
  const b = min.split('.').map(Number)
  if (!a) return false
  for (let i = 0; i < 3; i++) {
    const x = Number(a[i + 1])
    if (x !== b[i]) return x > b[i]
  }
  return true
}

function failure(provider, message, state = 'error') {
  return { provider, state, message, groups: [], updatedAt: Date.now() }
}

function readCodexQuota(exe, env) {
  return new Promise(resolve => {
    let child
    try {
      child = spawnResolved(exe, ['app-server', '--stdio'], {
        env, stdio: 'pipe', timeout: 20000,
        onTimeout: () => done(failure('Codex', 'Codex 额度查询超时'))
      })
    } catch (e) {
      resolve(failure('Codex', 'Codex CLI 无法启动'))
      return
    }
    let settled = false, stderr = '', account = null, rl = null
    const done = result => {
      if (settled) return
      settled = true
      try { rl?.close() } catch {}
      try { child.stdin?.end() } catch {}
      killProcessTree(child)
      resolve(result)
    }
    const send = obj => { try { child.stdin.write(JSON.stringify(obj) + '\n') } catch {} }
    child.on('error', () => done(failure('Codex', 'Codex CLI 无法启动')))
    child.stdin.on('error', () => {})
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-2000) })
    child.on('close', () => {
      done(failure('Codex', /login|auth|sign in/i.test(stderr) ? '请先登录 Codex（ChatGPT 账号）' : 'Codex 进程已退出'))
    })
    rl = createInterface({ input: child.stdout })
    rl.on('line', line => {
      let msg
      try { msg = JSON.parse(line) } catch { return }
      if (msg.id === 1) {
        send({ method: 'initialized', params: {} })
        send({ id: 3, method: 'account/read', params: {} })
        send({ id: 2, method: 'account/rateLimits/read', params: {} })
      } else if (msg.id === 3) {
        account = msg.result?.account || null
      } else if (msg.id === 2) {
        if (msg.error) {
          const text = String(msg.error.message || '')
          done(failure('Codex', /api key|apikey/i.test(text) ? 'API Key 登录没有订阅额度可查' : /auth|login|token/i.test(text) ? '请先登录 Codex（ChatGPT 账号）' : 'Codex 额度暂不可用', /auth|login|api key/i.test(text) ? 'login' : 'error'))
          return
        }
        // account/read usually answers first; give it a beat so the plan name is filled.
        setTimeout(() => {
          const mapped = mapCodexRateLimits(msg.result, account)
          done(mapped || failure('Codex', 'Codex 未返回额度信息'))
        }, account ? 0 : 300)
      }
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'ominihive', title: 'OminiHive', version: '0.1.0' } } })
  })
}

function classifyAgyFailure(stdout, stderr) {
  const text = stdout + '\n' + stderr
  if (/sign.?in|log.?in|unauthenticated|credential/i.test(text)) {
    return failure('Antigravity', '请先运行 agy 登录 Google 账号', 'login')
  }
  if (/429|rate.?limit|resource.?exhausted/i.test(text)) {
    return failure('Antigravity', 'Antigravity 额度接口限流，请稍后刷新')
  }
  return null
}

function isUnsupportedAgySubcommand(stdout, stderr, code) {
  if (!Number.isInteger(code) || code <= 0) return false
  const text = stdout + '\n' + stderr
  return /(?:unknown|unrecognized|invalid)\s+(?:sub)?command\s*:?\s*['"`]?usage\b/i.test(text)
}

export async function readAgyQuota(exe, env, state = {}, execCmd = runInProcessGroup) {
  if (state.unsupported) return failure('Antigravity', '当前 agy 版本不支持 /usage，请升级 agy CLI', 'unavailable')
  const probeEnv = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }

  // Prefer the dedicated `agy usage --json` subcommand: it reads quota directly without
  // spinning up a print session or launching configured MCP servers.
  if (!state.subcommandUnsupported) {
    const direct = await execCmd(exe, ['usage', '--json'], { env: probeEnv, timeout: 20000, maxBuffer: 512 * 1024 })
    if (direct.timedOut) return failure('Antigravity', 'Antigravity 额度查询超时')
    if (agyRanModelTurn(direct.stdout)) {
      state.unsupported = true
      return failure('Antigravity', 'agy 将额度查询当作模型请求，已暂停查询', 'unavailable')
    }
    const directReading = parseAgyUsage(direct.stdout)
    if (directReading) {
      return directReading.groups.length ? directReading : failure('Antigravity', 'agy 未报告此账号的额度', 'unavailable')
    }
    const directErr = classifyAgyFailure(direct.stdout, direct.stderr)
    if (directErr) return directErr
    if (!isUnsupportedAgySubcommand(direct.stdout, direct.stderr, direct.code)) {
      return failure('Antigravity', 'Antigravity 未返回有效额度信息')
    }
    state.subcommandUnsupported = true
  }

  // Fallback for older agy builds without the `usage` subcommand: verify the minimum version
  // before invoking `-p /usage`, since very old builds treat `/usage` as a billed prompt.
  const verRes = await execCmd(exe, ['--version'], { env: probeEnv, timeout: 6000, maxBuffer: 64 * 1024 })
  if (verRes.code !== 0 || verRes.timedOut) return failure('Antigravity', '无法确认 agy 版本')
  const version = (verRes.stdout || verRes.stderr || '').trim()
  if (!versionAtLeast(version, MIN_AGY_USAGE_VERSION)) {
    return failure('Antigravity', `需要 agy ${MIN_AGY_USAGE_VERSION} 及以上版本${version ? '（当前 ' + version + '）' : ''}`, 'unavailable')
  }
  const res = await execCmd(exe, ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'], { env: probeEnv, timeout: 30000, maxBuffer: 512 * 1024 })
  const stdout = res.stdout || ''
  const stderr = res.stderr || ''
  const reading = parseAgyUsage(stdout)
  if (reading) return reading.groups.length ? reading : failure('Antigravity', 'agy 未报告此账号的额度', 'unavailable')
  if (agyRanModelTurn(stdout)) {
    state.unsupported = true
    return failure('Antigravity', '当前 agy 版本不支持 /usage，请升级 agy CLI', 'unavailable')
  }
  return classifyAgyFailure(stdout, stderr) || failure('Antigravity', 'Antigravity 未返回额度信息')
}

export function mapBagaQuota(res) {
  if (!res || typeof res !== 'object') return failure('Claude', '驾驶舱未返回额度信息')
  if (res.state === 'ready' && Array.isArray(res.groups) && res.groups.length) return res
  const mappedState = res.state === 'login' ? 'login' : res.state === 'unavailable' ? 'unavailable' : 'error'
  return failure('Claude', res.message || '暂时无法获取驾驶舱额度', mappedState)
}

/**
 * Cached quota reader. `read(force)` returns the last snapshot unless it is older than
 * `maxAgeMs` (or forced); concurrent reads share one in-flight request per provider.
 */
export function createAgentQuota({ binary, env, volcClient, bagaClient, file, maxAgeMs = 4 * 60 * 1000 } = {}) {
  const cache = new Map()
  // The last good reading survives restarts so the status bar paints instantly, then refreshes.
  try {
    if (file && existsSync(file)) {
      for (const q of JSON.parse(readFileSync(file, 'utf8'))) if (q?.provider && q.state === 'ready') cache.set(q.provider, q)
    }
  } catch {}
  const persist = () => {
    if (!file) return
    try { writeFileSync(file, JSON.stringify([...cache.values()].filter(q => q.state === 'ready'))) } catch {}
  }
  const inflight = new Map()
  const agyState = { unsupported: false }
  const readers = {
    Codex: async () => {
      const exe = binary('Codex')
      if (!exe) return failure('Codex', '未安装 Codex CLI', 'unavailable')
      return readCodexQuota(exe, await env('Codex'))
    },
    Claude: async () => {
      if (!bagaClient) return failure('Claude', '未配置驾驶舱额度', 'unavailable')
      const res = await bagaClient.read()
      return mapBagaQuota(res)
    },
    Antigravity: async () => {
      const exe = binary('Antigravity')
      if (!exe) return failure('Antigravity', '未安装 agy CLI', 'unavailable')
      return readAgyQuota(exe, await env('Antigravity'), agyState)
    },
    Volcengine: async () => {
      if (!volcClient) return failure('Volcengine', '未检测到 arkcli', 'unavailable')
      const res = await volcClient.read()
      const mapped = mapVolcQuota(res)
      // A machine that never logged into Volcano, or an account that only has an Ark API key
      // and no Coding Plan, must not advertise a login card. A failed probe stays unknown so
      // an actual plan holder can still re-authenticate.
      if ((mapped.state === 'login' || mapped.state === 'error') && volcClient.status) {
        const auth = await volcClient.status().catch(() => null)
        const certain = auth && (!auth.hasAccount || auth.hasProfiles)
        if (certain && !auth.hasCodingPlan) {
          return failure('Volcengine', auth.hasAccount ? '当前火山账号没有 Coding Plan 套餐' : '未连接火山方舟 Coding Plan', 'unavailable')
        }
      }
      return mapped
    }
  }
  function readOne(provider, force) {
    if (!readers[provider]) return Promise.resolve(failure(provider, '不支持的额度来源', 'unavailable'))
    const hit = cache.get(provider)
    if (!force && hit && Date.now() - hit.updatedAt < maxAgeMs) return Promise.resolve(hit)
    if (inflight.has(provider)) return inflight.get(provider)
    const p = readers[provider]()
      .catch(() => failure(provider, '额度查询失败'))
      .then(result => {
        // Keep the last good reading visible when a refresh fails transiently,
        // but clear it immediately when the provider is explicitly unavailable/disconnected.
        const prev = cache.get(provider)
        const next = result.state !== 'ready' && result.state !== 'unavailable' && prev?.state === 'ready'
          ? { ...prev, stale: true, message: result.message }
          : result
        cache.set(provider, next)
        persist()
        return next
      })
      .finally(() => inflight.delete(provider))
    inflight.set(provider, p)
    return p
  }
  return {
    peek: () => Object.keys(readers).map(p => cache.get(p)).filter(Boolean),
    readOne,
    read: async (force = false) => Promise.all(Object.keys(readers).map(p => readOne(p, force)))
  }
}
