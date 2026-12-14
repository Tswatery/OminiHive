import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, statSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { binary, names } from './clients.mjs'
import { modelList } from './agents.mjs'
import { normalizeModelEfforts } from './reasoning.mjs'
import { harnessConfigFiles } from './harness-models.mjs'

// Model lists only change when the CLI binary, account identity, or model-related config changes;
// keep cached entries valid for 24h instead of re-spawning CLIs every 10 minutes.
const TTL_MS = 24 * 60 * 60 * 1000

function sha256(text) {
  return createHash('sha256').update(String(text || '')).digest('hex').slice(0, 24)
}

function exeStamp(file) {
  try {
    const st = statSync(file)
    return [realpathSync(file), st.ino, st.size, st.mtimeMs]
  } catch {
    return null
  }
}

/**
 * Extracts only the model/account-relevant fingerprint of a config file so volatile churn
 * (OAuth token refreshes in Codex `auth.json` or `[projects."..."]` trust blocks in `config.toml`)
 * does not invalidate the cached model list.
 */
export function configContentFingerprint(agent, filePath, rawContent = null) {
  const base = path.basename(String(filePath || '')).toLowerCase()
  if (rawContent == null && /\.db(?:-wal)?$/i.test(base)) {
    try {
      const st = statSync(filePath)
      return ['stat', st.size, st.mtimeMs]
    } catch {
      return null
    }
  }
  let raw = rawContent
  if (raw == null) {
    try { raw = readFileSync(filePath, 'utf8') } catch { return null }
  }
  if (agent === 'Codex' && base === 'auth.json') {
    try {
      const obj = JSON.parse(raw)
      const identity = {
        auth_mode: obj?.auth_mode || '',
        account_id: obj?.tokens?.account_id || obj?.account_id || '',
        email: obj?.email || '',
        has_api_key: Boolean(obj?.OPENAI_API_KEY),
        api_key_hash: obj?.OPENAI_API_KEY ? sha256(obj.OPENAI_API_KEY) : ''
      }
      return ['codex-auth', sha256(JSON.stringify(identity))]
    } catch {
      return ['raw', sha256(raw)]
    }
  }
  if (agent === 'Codex' && base === 'config.toml') {
    // Strip `[projects."..."]` trust entries (added whenever Codex opens a new folder)
    const stripped = String(raw)
      .replace(/\r\n?/g, '\n')
      .replace(/^\[projects\.[^\]]+\][\s\S]*?(?=^\[|$(?![\s\S]))/gm, '')
      .trim()
    return ['codex-cfg', sha256(stripped)]
  }
  return ['raw', sha256(raw)]
}

function fingerprint(agent) {
  const exe = binary(agent)
  if (!Object.hasOwn(names, agent) || !exe) throw Error('未找到本机客户端')
  const configs = harnessConfigFiles(agent)
  return JSON.stringify([exeStamp(exe), ...configs.map(f => configContentFingerprint(agent, f))])
}

// OMP writes its own registry during discovery. Only the executable and YAML
// must stay unchanged during a probe. Compare registry stamps between probes.
function registryStamp(agent) {
  if (agent !== 'OhMyPi') return undefined
  return JSON.stringify(['models.db', 'models.db-wal'].map(name =>
    configContentFingerprint(agent, path.join(homedir(), '.omp', 'agent', name))))
}

function sanitizeRealModels(agent, rawList) {
  if (!Array.isArray(rawList)) return []
  // Strict policy: drop any empty-id "follow default" placeholder; keep only concrete configured models.
  const real = rawList.filter(m => typeof m?.id === 'string' && m.id.trim().length > 0 && Array.isArray(m.efforts))
  return normalizeModelEfforts(agent, real)
}

export function createCatalog(dir, load = modelList, fingerprintOf = fingerprint, stampOf = registryStamp) {
  const entries = new Map()
  const pending = new Map()
  const file = path.join(dir, 'model-lists-v3.json')
  try {
    for (const [agent, e] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
      if (Object.hasOwn(names, agent) && Array.isArray(e?.list)) {
        entries.set(agent, { ...e, list: sanitizeRealModels(agent, e.list) })
      }
    }
  } catch {}

  function peek(agent) {
    try {
      const entry = entries.get(agent)
      if (entry?.list?.length && entry.key === fingerprintOf(agent) && entry.registry === stampOf(agent)) {
        return { list: entry.list, reference: false }
      }
    } catch {}
    return { list: [], reference: false }
  }

  function get(agent, opts = {}) {
    let key
    try { key = fingerprintOf(agent) } catch { return Promise.resolve([]) }
    const entry = entries.get(agent)
    const ttl = Number(opts?.ttlMs) > 0 ? Number(opts.ttlMs) : (agent === 'OhMyPi' ? 60_000 : TTL_MS)
    const fresh = !opts?.force && entry?.key === key && entry.list?.length > 0 &&
      Date.now() - entry.time < ttl && entry.registry === stampOf(agent)
    if (fresh) return Promise.resolve(entry.list)
    const running = pending.get(agent)
    if (running?.key === key) return running.promise
    const promise = Promise.resolve().then(() => load(agent, dir)).then(raw => {
      const list = sanitizeRealModels(agent, raw)
      if (fingerprintOf(agent) !== key) throw Error('CLI 配置已变化，请重试')
      entries.set(agent, { key, registry: stampOf(agent), list, time: Date.now() })
      try {
        writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(entries)), { mode: 0o600 })
        renameSync(file + '.tmp', file)
      } catch {} // In-memory reuse still works if the profile cannot be written.
      return list
    }, err => {
      // Probe failed (timeout under load, transient CLI error): keep the last known real list instead of
      // reporting "no models". Not re-stamped, so the next call retries.
      const last = entries.get(agent)?.list
      if (last?.length) return last
      throw err
    }).finally(() => {
      if (pending.get(agent)?.promise === promise) pending.delete(agent)
    })
    pending.set(agent, { key, promise })
    return promise
  }

  return { peek, get }
}
