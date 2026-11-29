import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

let configFile = ''
let cachedConfig = { mode: 'system', url: '' }
let scutilCache = { at: 0, text: '' }

function normalizeMode(mode) {
  return mode === 'custom' || mode === 'off' ? mode : 'system'
}

export function validateProxyUrl(raw) {
  const url = String(raw || '').trim()
  if (!url) return ''
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw Error('代理地址格式无效，请填写如 http://127.0.0.1:7897')
  }
  if (!/^(https?|socks5h?):$/i.test(parsed.protocol) || !parsed.hostname) {
    throw Error('仅支持 http://、https:// 或 socks5:// 代理地址')
  }
  return url.replace(/\/+$/, '')
}

export function initProxyConfig(userDataDir) {
  if (!userDataDir) return
  configFile = path.join(userDataDir, 'proxy-config.json')
  try {
    if (existsSync(configFile)) {
      const parsed = JSON.parse(readFileSync(configFile, 'utf8'))
      cachedConfig = {
        mode: normalizeMode(parsed?.mode),
        url: typeof parsed?.url === 'string' ? parsed.url.trim() : ''
      }
    }
  } catch {
    cachedConfig = { mode: 'system', url: '' }
  }
}

export function setProxyConfig(next = {}) {
  const mode = normalizeMode(next?.mode)
  const rawUrl = typeof next?.url === 'string' ? next.url.trim() : cachedConfig.url
  const url = mode === 'custom' ? validateProxyUrl(rawUrl) : (rawUrl ? validateProxyUrl(rawUrl) : '')
  if (mode === 'custom' && !url) throw Error('请输入自定义代理地址，例如 http://127.0.0.1:7897')
  cachedConfig = { mode, url }
  if (configFile) {
    try {
      writeFileSync(configFile, JSON.stringify(cachedConfig, null, 2), 'utf8')
    } catch {}
  }
  return cachedConfig
}

async function readScutilProxy() {
  if (process.platform !== 'darwin') return ''
  const now = Date.now()
  if (scutilCache.text && now - scutilCache.at < 10000) return scutilCache.text
  try {
    const text = (await run('/usr/sbin/scutil', ['--proxy'], { timeout: 1200 })).stdout
    scutilCache = { at: now, text }
    return text
  } catch {
    return scutilCache.text || ''
  }
}

function appendNoProxy(env, extraHosts = []) {
  const existing = (env.NO_PROXY || env.no_proxy || '').split(',').map(s => s.trim()).filter(Boolean)
  const merged = [...new Set([...existing, 'localhost', '127.0.0.1', '::1', ...extraHosts.filter(Boolean)])]
  env.NO_PROXY = env.no_proxy = merged.join(',')
}

function parseDarwinSystemProxy(text) {
  if (!text) return null
  const field = k => text.match(new RegExp('^\\s*' + k + '\\s*:\\s*(\\S+)', 'm'))?.[1]
  if (field('ProxyAutoConfigEnable') === '1' || field('ProxyAutoDiscoveryEnable') === '1') return null
  const out = { http: '', https: '', socks: '', exceptions: [] }
  for (const [scheme, targetKey, proto] of [['HTTP', 'http', 'http'], ['HTTPS', 'https', 'http'], ['SOCKS', 'socks', 'socks5h']]) {
    if (field(scheme + 'Enable') !== '1') continue
    const host = field(scheme + 'Proxy')
    const port = Number(field(scheme + 'Port'))
    if (!host || !/^[-\w.:[\]]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) continue
    const address = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
    out[targetKey] = `${proto}://${address}:${port}`
  }
  const exceptions = text.match(/ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/)?.[1] || ''
  out.exceptions = [...exceptions.matchAll(/\d+\s*:\s*(\S+)/g)].map(m => m[1])
  if (!out.http && !out.https && !out.socks) return null
  return out
}

// Finder-launched apps usually lack the proxy variables inherited by Terminal.
// Injects custom or macOS system proxy into child CLI environments (Codex, Antigravity, etc.).
export async function antigravityEnv(base = process.env) {
  const env = { ...base }
  const { mode, url } = cachedConfig

  if (mode === 'off') {
    for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
      delete env[k]
    }
    return env
  }

  if (mode === 'custom' && url) {
    env.HTTP_PROXY = env.http_proxy = url
    env.HTTPS_PROXY = env.https_proxy = url
    if (/^socks5h?:/i.test(url)) env.ALL_PROXY = env.all_proxy = url
    appendNoProxy(env)
    return env
  }

  if (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy) {
    appendNoProxy(env)
    return env
  }

  const sys = parseDarwinSystemProxy(await readScutilProxy())
  if (!sys) return env

  const httpUrl = sys.http || sys.https || sys.socks
  const httpsUrl = sys.https || sys.http || sys.socks
  if (httpUrl) env.HTTP_PROXY = env.http_proxy = httpUrl
  if (httpsUrl) env.HTTPS_PROXY = env.https_proxy = httpsUrl
  if (!sys.http && !sys.https && sys.socks) env.ALL_PROXY = env.all_proxy = sys.socks
  appendNoProxy(env, sys.exceptions)
  return env
}

export async function getProxyStatus(base = process.env) {
  const resolved = await antigravityEnv(base)
  const effectiveProxy = resolved.HTTPS_PROXY || resolved.https_proxy || resolved.HTTP_PROXY || resolved.http_proxy || resolved.ALL_PROXY || resolved.all_proxy || ''
  let systemProxy = ''
  const sys = parseDarwinSystemProxy(await readScutilProxy())
  if (sys) systemProxy = sys.https || sys.http || sys.socks || ''
  return {
    mode: cachedConfig.mode,
    url: cachedConfig.url,
    effectiveProxy,
    systemProxy
  }
}
