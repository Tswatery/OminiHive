import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const DEFAULT_BAGA_BASE_URL = ''
const DEFAULT_TIMEOUT_MS = 15000

const MEMBER_REWRITE_RESOURCES = new Set([
  'workspace',
  'cockpits',
  'endpoints',
  'clients',
  'receivers',
  'sessions',
  'session',
  'requests',
  'request-errors',
  'cache-stats',
  'usage'
])

function finite(value) {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

function clampPct(value) {
  return Math.min(100, Math.max(0, value))
}

export function mapMemberApiPath(apiPath, role) {
  if (role === 'member' && apiPath.startsWith('/api/admin/')) {
    const rest = apiPath.slice('/api/admin/'.length)
    const resource = rest.split('/', 1)[0].split('?', 1)[0]
    if (MEMBER_REWRITE_RESOURCES.has(resource)) {
      if (apiPath === '/api/admin/workspace') return '/api/workspace'
      return apiPath.replace('/api/admin/', '/api/workspace/')
    }
  }
  return apiPath
}

function parseSetCookieHeaders(headers, jar) {
  const list = typeof headers?.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers?.get?.('set-cookie') ? [headers.get('set-cookie')] : [])
  for (const raw of list) {
    if (!raw) continue
    const parts = String(raw).split(';').map(s => s.trim())
    const first = parts[0] || ''
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    const maxAgeAttr = parts.slice(1).find(p => /^max-age=/i.test(p))
    const maxAge = maxAgeAttr ? Number(maxAgeAttr.split('=')[1]) : null
    if (!value || (maxAge !== null && Number.isFinite(maxAge) && maxAge <= 0)) {
      jar.delete(name)
    } else {
      jar.set(name, value)
    }
  }
}

function serializeCookieJar(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

function readJsonConfigFile(filePath) {
  if (!filePath || !existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    const username = String(parsed?.username || '').trim()
    const password = String(parsed?.password || '')
    const baseUrl = String(parsed?.baseUrl || DEFAULT_BAGA_BASE_URL).trim().replace(/\/+$/, '')
    if (!baseUrl || !username || !password) return null
    return { baseUrl, username, password }
  } catch {
    return null
  }
}

export function ancestorConfigCandidates(startPath, fileName = 'baga.config.json', maxDepth = 7) {
  const out = []
  if (!startPath) return out
  let dir = path.resolve(startPath)
  for (let i = 0; i < maxDepth; i++) {
    out.push(path.join(dir, fileName))
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return out
}

export function resolveBagaConfig({ configPaths = [], cacheFile = '', env = process.env } = {}) {
  const envUser = String(env?.BAGA_USERNAME || '').trim()
  const envPass = String(env?.BAGA_PASSWORD || '')
  const envBase = String(env?.BAGA_BASE_URL || DEFAULT_BAGA_BASE_URL).trim().replace(/\/+$/, '')
  if (envBase && envUser && envPass) {
    return { baseUrl: envBase, username: envUser, password: envPass }
  }

  const candidates = [env?.BAGA_CONFIG_FILE, ...configPaths].filter(Boolean)
  for (const candidate of candidates) {
    const cfg = readJsonConfigFile(candidate)
    if (cfg) {
      if (cacheFile && path.resolve(candidate) !== path.resolve(cacheFile)) {
        try {
          mkdirSync(path.dirname(cacheFile), { recursive: true })
          writeFileSync(cacheFile, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 })
        } catch {}
      }
      return cfg
    }
  }

  if (cacheFile) {
    const cached = readJsonConfigFile(cacheFile)
    if (cached) return cached
  }
  return null
}

function parseBagaWindow(id, label, minutes, win, snapshotAt, nowSec) {
  if (!win || typeof win !== 'object') return null
  const rawReset = finite(win.resets_at)
  const refSec = snapshotAt !== null ? snapshotAt : nowSec
  const expired = Boolean(win.expired) || (
    rawReset !== null && refSec !== null && rawReset <= refSec
  )
  const ratio = finite(win.used_ratio)
  if (expired) {
    return {
      id,
      label,
      minutes,
      usedPercent: 0,
      resetsAt: null,
      precise: true,
      resetPassed: true
    }
  }
  if (ratio !== null && ratio >= 0) {
    return {
      id,
      label,
      minutes,
      usedPercent: clampPct(Math.round(ratio * 1000) / 10),
      resetsAt: rawReset && rawReset > 0 ? Math.round(rawReset * 1000) : null,
      precise: true
    }
  }
  if (win.status === 'rejected') {
    return {
      id,
      label,
      minutes,
      usedPercent: 100,
      resetsAt: rawReset && rawReset > 0 ? Math.round(rawReset * 1000) : null,
      precise: true
    }
  }
  return null
}

/**
 * Parse Baga `/api/workspace` (or `/api/admin/workspace`) payload into unified `ProviderQuota`
 * under provider `'Claude'`.
 */
export function parseBagaWorkspace(workspace, updatedAt = Date.now()) {
  if (!workspace || typeof workspace !== 'object') return null
  const entries = []
  const seenAccounts = new Set()
  const nowSec = Number.isFinite(updatedAt) ? updatedAt / 1000 : null

  for (const cockpit of workspace.cockpits || []) {
    const cockpitName = String(cockpit?.name || cockpit?.id || '').trim()
    for (const inst of cockpit?.instances || []) {
      const accId = String(inst?.id || '')
      if (accId) seenAccounts.add(accId)
      const accountName = String(inst?.display_name || inst?.machine_name || accId || '').trim()
      const online = Boolean(inst?.online && inst?.enabled)
      const q = inst?.quota || {}
      const windows = q.windows || {}
      const snap = finite(q.snapshot_at)
      const buckets = [
        parseBagaWindow('five_hour', '5h', 300, windows.five_hour, snap, nowSec),
        parseBagaWindow('seven_day', '7d', 10080, windows.seven_day, snap, nowSec)
      ].filter(Boolean)
      for (const [modelName, mwin] of Object.entries(q.model_windows || {})) {
        const parsed = parseBagaWindow(`model:${modelName}`, modelName, 10080, mwin, snap, nowSec)
        if (parsed) buckets.push(parsed)
      }
      if (buckets.length) {
        entries.push({ cockpitName, accountName, online, buckets })
      }
    }
  }

  for (const acc of workspace.accounts || []) {
    const accId = String(acc?.id || '')
    if (accId && seenAccounts.has(accId)) continue
    const cockpitName = String(acc?.cockpits?.[0]?.name || '').trim()
    const accountName = String(acc?.display_name || acc?.machine_name || accId || '').trim()
    const online = Boolean(acc?.online && acc?.enabled)
    const q = acc?.quota || {}
    const windows = q.windows || {}
    const snap = finite(q.snapshot_at)
    const buckets = [
      parseBagaWindow('five_hour', '5h', 300, windows.five_hour, snap, nowSec),
      parseBagaWindow('seven_day', '7d', 10080, windows.seven_day, snap, nowSec)
    ].filter(Boolean)
    if (buckets.length) {
      entries.push({ cockpitName, accountName, online, buckets })
    }
  }

  if (!entries.length) return null

  if (entries.length === 1) {
    const [only] = entries
    return {
      provider: 'Claude',
      state: 'ready',
      plan: only.accountName,
      cockpit: only.cockpitName,
      account: only.accountName,
      online: only.online,
      groups: [{ name: '', buckets: only.buckets }],
      resetCredits: 0,
      updatedAt
    }
  }

  return {
    provider: 'Claude',
    state: 'ready',
    plan: entries[0].accountName || '',
    cockpit: entries[0].cockpitName || '',
    account: `${entries.length} 个账号`,
    online: entries.some(e => e.online),
    groups: entries.map(e => ({
      name: [e.cockpitName, e.accountName].filter(Boolean).join(' / ') + (e.online ? '（在线）' : '（离线）'),
      buckets: e.buckets
    })),
    resetCredits: 0,
    updatedAt
  }
}

export function createBagaQuotaClient({ resolveConfig, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let cookieJar = new Map()
  let sessionUser = null
  let sessionKey = ''
  let pendingRead = null

  async function requestApi(cfg, apiPath, body = null) {
    const mapped = mapMemberApiPath(apiPath, sessionUser?.role)
    const url = `${cfg.baseUrl}${mapped}`
    const headers = {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; ominihive-baga-quota/1.0)'
    }
    const cookieHeader = serializeCookieJar(cookieJar)
    if (cookieHeader) headers.Cookie = cookieHeader

    let method = 'GET'
    let payload
    if (body !== null) {
      method = 'POST'
      headers['Content-Type'] = 'application/json'
      headers.Origin = cfg.baseUrl
      headers.Referer = `${cfg.baseUrl}/`
      if (sessionUser?.csrf) headers['x-csrf-token'] = String(sessionUser.csrf)
      payload = JSON.stringify(body)
    }

    const res = await fetchImpl(url, {
      method,
      headers,
      body: payload,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs)
    })
    parseSetCookieHeaders(res.headers, cookieJar)
    const text = await res.text()
    let data = {}
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        if (!res.ok) {
          const err = Error(`HTTP ${res.status}: ${text.trim().slice(0, 160)}`)
          err.status = res.status
          throw err
        }
      }
    }
    if (!res.ok) {
      const apiMsg = data?.error?.message || `HTTP ${res.status}`
      const err = Error(apiMsg)
      err.status = res.status
      err.code = data?.error?.code
      throw err
    }
    return data
  }

  async function login(cfg) {
    cookieJar = new Map()
    sessionUser = null
    await requestApi(cfg, '/api/login', { username: cfg.username, password: cfg.password })
    const sess = await requestApi(cfg, '/api/session')
    if (!sess?.authenticated || !sess?.user || typeof sess.user !== 'object') {
      const err = Error('Baga 登录成功但会话未认证')
      err.status = 401
      throw err
    }
    sessionUser = sess.user
    sessionKey = `${cfg.baseUrl}|${cfg.username}|${cfg.password}`
  }

  async function query() {
    const cfg = typeof resolveConfig === 'function' ? resolveConfig() : null
    if (!cfg) {
      return { state: 'unavailable', message: '未配置 baga.config.json' }
    }
    const key = `${cfg.baseUrl}|${cfg.username}|${cfg.password}`
    if (key !== sessionKey) {
      cookieJar = new Map()
      sessionUser = null
      sessionKey = ''
    }

    try {
      if (!sessionUser) {
        await login(cfg)
      }
      let workspace
      try {
        workspace = await requestApi(cfg, '/api/admin/workspace')
      } catch (err) {
        if (err?.status === 401 || err?.status === 403) {
          await login(cfg)
          workspace = await requestApi(cfg, '/api/admin/workspace')
        } else {
          throw err
        }
      }
      const mapped = parseBagaWorkspace(workspace, Date.now())
      if (!mapped) {
        return { state: 'unavailable', message: '驾驶舱暂无可用账号窗口数据' }
      }
      return mapped
    } catch (err) {
      const status = err?.status
      if (status === 401 || status === 403) {
        sessionUser = null
        return { state: 'login', message: `Baga 认证失败：${err.message || '账号或密码无效'}` }
      }
      return { state: 'error', message: `Baga 额度读取失败：${err?.message || '网络异常'}` }
    }
  }

  return {
    read: () => (pendingRead ??= query().finally(() => { pendingRead = null }))
  }
}
