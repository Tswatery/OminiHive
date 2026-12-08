import { execFileResolved } from './platform.mjs'

const run = execFileResolved
const periods = ['session', 'weekly', 'monthly']
const AUTH_STATUS_TTL = 5 * 60 * 1000

function failure(details) {
  if (/not configured|auth login|volc-sso|requires Volcengine Ark SSO|CredentialInvalid|not logged in|unauthenticated|expired.*token|token.*expired|invalid_grant/i.test(details)) {
    return { state: 'login', message: '火山登录已失效或未完成，请重新登录购买 Coding Plan 的火山账号。' }
  }
  if (/accessdenied|access denied|forbidden/i.test(details)) {
    return { state: 'error', message: '当前账号缺少套餐用量查询权限，请使用订阅账号登录。' }
  }
  return { state: 'error', message: '暂时无法获取火山额度，请稍后刷新。' }
}

function parseJson(text) {
  const raw = String(text || '').trim()
  try { return JSON.parse(raw) } catch {}
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)) } catch {}
  }
  return null
}

/**
 * `arkcli auth status` tells apart a machine that never had Volcano credentials from one whose
 * Coding Plan login merely expired: only the latter keeps `profiles_summary` / `active_profile`.
 * Returning null means "unknown" so callers never hide the quota on a failed probe.
 */
export function parseVolcAuthStatus(data) {
  if (!data || typeof data !== 'object') return null
  const loggedIn = data.logged_in === true
  const profiles = Array.isArray(data.profiles_summary) ? data.profiles_summary : []
  const hasProfiles = profiles.length > 0
  const hasCodingPlan = String(data.active_profile?.type || '') === 'coding-plan' ||
    profiles.some(row => String(row?.type || '') === 'coding-plan')
  const hasAccount = loggedIn || hasProfiles ||
    (typeof data.auth_method === 'string' && data.auth_method !== 'none')
  return { loggedIn, hasAccount, hasProfiles, hasCodingPlan }
}

export function readPlan(data) {
  if (data?.error) return failure(JSON.stringify(data.error))
  const item = data?.items?.find?.(row => row?.product === 'coding-plan')
  if (item?.error) return failure(JSON.stringify(item.error))
  if (item?.subscribed === false) return { state: 'empty', message: '当前火山账号没有生效的个人 Coding Plan。' }
  if (item?.subscribed !== true || !Array.isArray(item.periods)) return failure('')
  const windows = periods.map(id => {
    const row = item.periods.find(row => row?.label === id)
    const percent = row?.percent
    const reset = Date.parse(row?.reset_at)
    return { id, used: Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : null,
      reset: Number.isFinite(reset) ? reset : null }
  })
  if (windows.every(row => row.used === null)) return failure('')
  return { state: 'ready', windows, checkedAt: Date.now() }
}

export function createQuotaClient(binary) {
  let pendingRead, pendingLogin, pendingStatus, statusCache
  async function query() {
    try {
      const { stdout } = await run(binary, ['usage', 'plan', '--product', 'coding-plan', '--format', 'json', '--ui-lang', 'en_us'], { timeout: 20000 })
      return readPlan(parseJson(stdout))
    } catch (error) {
      return failure([error.stdout, error.stderr].join(' '))
    }
  }
  async function probeStatus() {
    try {
      const { stdout } = await run(binary, ['auth', 'status', '--format', 'json', '--ui-lang', 'en_us'], { timeout: 12000 })
      const parsed = parseVolcAuthStatus(parseJson(stdout))
      statusCache = parsed ? { value: parsed, at: Date.now() } : null
      return parsed
    } catch {
      statusCache = null
      return null
    }
  }
  function status(force = false) {
    if (!force && statusCache && Date.now() - statusCache.at < AUTH_STATUS_TTL) {
      return Promise.resolve(statusCache.value)
    }
    pendingStatus ??= probeStatus().finally(() => { pendingStatus = null })
    return pendingStatus
  }
  async function login() {
    statusCache = null
    try {
      // Coding Plan usage reads need the Ark SSO STS; the plain `auth login` flow only
      // provisions an API key and leaves `usage plan` returning CredentialInvalid.
      await run(binary, ['auth', 'login', 'volc-sso'], { timeout: 240000 })
    } catch {
      return { state: 'login', message: '火山授权未完成，请重新登录。' }
    } finally {
      statusCache = null
    }
    return query()
  }
  return {
    read: () => pendingLogin ?? (pendingRead ??= query().finally(() => { pendingRead = null })),
    login: () => pendingLogin ??= login().finally(() => { pendingLogin = null }),
    status
  }
}
