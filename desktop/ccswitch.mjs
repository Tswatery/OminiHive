import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

import { IS_WIN, samePathForPlatform, userAppDataDir } from './platform.mjs'

const DB_PATH = path.join(homedir(), '.cc-switch', 'cc-switch.db')
const ALL_AGENTS = ['Claude', 'Codex', 'Antigravity', 'Gemini', 'OpenCode', 'Kimi', 'Qwen', 'OpenClaw', 'Grok', 'Hermes', 'Pi', 'MiniMax', 'DeepSeek', 'OhMyPi', 'WorkBuddy']
const APP_TO_AGENT = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  kimi: 'Kimi',
  'kimi-code': 'Kimi',
  qwen: 'Qwen',
  grokbuild: 'Grok',
  grok: 'Grok',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  'hermes-agent': 'Hermes',
  pi: 'Pi',
  minimax: 'MiniMax',
  'minimax-code': 'MiniMax',
  deepseek: 'DeepSeek',
  'deepseek-harness': 'DeepSeek',
  dsh: 'DeepSeek',
  omp: 'OhMyPi',
  'oh-my-pi': 'OhMyPi',
  ohmypi: 'OhMyPi',
  workbuddy: 'WorkBuddy',
  codebuddy: 'WorkBuddy'
}
const AGENT_TO_APPS = ALL_AGENTS.reduce((acc, ag) => {
  acc[ag] = Object.entries(APP_TO_AGENT).filter(([, v]) => v === ag).map(([k]) => k)
  return acc
}, {})
const emptyProviders = () => Object.fromEntries(ALL_AGENTS.map(a => [a, []]))

function openDb() {
  if (!existsSync(DB_PATH)) return null
  return new DatabaseSync(DB_PATH, { readOnly: true })
}

function parseJson(raw, fallback = {}) {
  try { return JSON.parse(raw) } catch { return fallback }
}

export function extractProviderModels(agent, cfg = {}) {
  if (!cfg || typeof cfg !== 'object') return []
  if (agent === 'Claude' && cfg.env) {
    return extractClaudeModelsFromEnv(cfg.env).map(m => ({ ...m, isDefault: m.role === cfg.model || m.id === cfg.model }))
  }
  if (agent === 'Codex') {
    const out = []
    const tomlModel = typeof cfg.config === 'string'
      ? (cfg.config.match(/^\s*model\s*=\s*['"]([^'"]+)['"]/m)?.[1]?.trim() || '')
      : ''
    if (Array.isArray(cfg.modelCatalog?.models)) {
      for (const m of cfg.modelCatalog.models) {
        const id = String(m?.id || m?.slug || m || '').trim()
        if (id) out.push({ id, label: String(m?.display_name || m?.name || id), isDefault: id === tomlModel })
      }
    }
    if (tomlModel && !out.some(m => m.id === tomlModel)) {
      out.unshift({ id: tomlModel, label: tomlModel, isDefault: true })
    }
    if (out.length && !out.some(m => m.isDefault)) out[0].isDefault = true
    return out
  }
  if ((agent === 'Gemini' || agent === 'Antigravity') && cfg.env) {
    const gm = String(cfg.env.GEMINI_MODEL || '').trim()
    if (gm) return [{ id: gm, label: gm, isDefault: true }]
  }
  if (Array.isArray(cfg.models)) {
    const out = cfg.models
      .map(m => {
        const id = String(typeof m === 'string' ? m : (m?.id || m?.slug || m?.model || m?.name || '')).trim()
        const label = String(typeof m === 'string' ? m : (m?.display_name || m?.displayName || m?.label || m?.name || id)).trim()
        return id ? { id, label: label || id, isDefault: id === cfg.model } : null
      })
      .filter(Boolean)
    if (out.length && !out.some(m => m.isDefault)) out[0].isDefault = true
    return out
  }
  if (cfg.models && typeof cfg.models === 'object') {
    const provPrefix = agent === 'OpenCode' && cfg.provider ? `${cfg.provider}/` : ''
    const out = Object.entries(cfg.models)
      .map(([k, v]) => {
        const id = String(k || '').trim()
        if (!id) return null
        const fullId = provPrefix && !id.includes('/') ? provPrefix + id : id
        const label = String((v && typeof v === 'object' && (v.display_name || v.displayName || v.name || v.label)) || id).trim()
        return { id: fullId, label: label || id, isDefault: fullId === cfg.model || id === cfg.model }
      })
      .filter(Boolean)
    if (out.length && !out.some(m => m.isDefault)) out[0].isDefault = true
    return out
  }
  if (typeof cfg.model === 'string' && cfg.model.trim()) {
    const id = cfg.model.trim()
    return [{ id, label: id, isDefault: true }]
  }
  return []
}
export function extractClaudeModelsFromEnv(env = {}) {
  return ['sonnet', 'opus', 'fable', 'haiku'].map(role => {
    const key = 'ANTHROPIC_DEFAULT_' + role.toUpperCase() + '_MODEL'
    return {
      role,
      id: env[key] || role,
      label: env[key + '_NAME'] || env[key] || role
    }
  })
}

export function ccSwitchSummary() {
  const db = openDb()
  if (!db) {
    return { installed: false, providers: emptyProviders(), prompts: [], mcps: [], skills: [] }
  }
  try {
    const providers = emptyProviders()
    const rows = db.prepare(
      'SELECT id, app_type, name, category, is_current, settings_config, sort_index FROM providers ORDER BY is_current DESC, COALESCE(sort_index, 999), rowid'
    ).all()
    for (const r of rows) {
      const agent = APP_TO_AGENT[r.app_type]
      if (!agent) continue
      const cfg = parseJson(r.settings_config, {})
      const models = extractProviderModels(agent, cfg)
      providers[agent].push({
        id: r.id,
        name: r.name,
        category: r.category || '',
        isCurrent: Boolean(r.is_current),
        models
      })
    }

    let prompts = []
    try {
      prompts = db.prepare('SELECT id, app_type, name, description, content, enabled FROM prompts WHERE enabled=1 ORDER BY rowid DESC').all()
        .map(p => ({ id: p.id, appType: p.app_type, agent: APP_TO_AGENT[p.app_type] || '', name: p.name, description: p.description || '', content: p.content }))
    } catch {}

    let mcps = []
    try {
      mcps = db.prepare('SELECT id, name, description, enabled_claude, enabled_codex, enabled_agy FROM mcp_servers').all()
        .filter(m => m.enabled_claude || m.enabled_codex || m.enabled_agy)
        .map(m => ({
          id: m.id,
          name: m.name,
          description: m.description || '',
          agents: [m.enabled_claude && 'Claude', m.enabled_codex && 'Codex', m.enabled_agy && 'Antigravity'].filter(Boolean)
        }))
    } catch {}

    let skills = []
    try {
      skills = db.prepare('SELECT id, name, description, directory, enabled_claude, enabled_codex, enabled_agy FROM skills').all()
        .filter(s => s.enabled_claude || s.enabled_codex || s.enabled_agy)
        .map(s => ({
          id: s.id,
          name: s.name,
          description: s.description || '',
          directory: s.directory,
          agents: [s.enabled_claude && 'Claude', s.enabled_codex && 'Codex', s.enabled_agy && 'Antigravity'].filter(Boolean)
        }))
    } catch {}

    return { installed: true, providers, prompts, mcps, skills }
  } finally {
    db.close()
  }
}

export function resolveProviderConfig(agent, providerId) {
  if (!providerId) return null
  const appTypes = AGENT_TO_APPS[agent]
  if (!appTypes?.length) return null
  const db = openDb()
  if (!db) return null
  try {
    const placeholders = appTypes.map(() => '?').join(',')
    const row = db.prepare(`SELECT id, name, settings_config FROM providers WHERE id=? AND app_type IN (${placeholders})`).get(providerId, ...appTypes)
    if (!row) return null
    const cfg = parseJson(row.settings_config, {})
    return { id: row.id, name: row.name, cfg }
  } finally {
    db.close()
  }
}

export function legacyCodexRollout(provider, session) {
  if (!provider || !session) return
  const old = path.join(tmpdir(), 'ominihive-codex-' + provider.id.replace(/[^a-zA-Z0-9_-]/g, '_'), 'state_5.sqlite')
  if (!existsSync(old)) return
  const db = new DatabaseSync(old, {readOnly:true})
  try {
    const row = db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(session)
    return row?.rollout_path && existsSync(row.rollout_path) ? row.rollout_path : undefined
  } finally { db.close() }
}

export function prepareCodexHome(provider, sharedHome) {
  if (!provider?.cfg) return null
  const dir = path.join(userAppDataDir(), 'providers', encodeURIComponent(provider.id).replace(/\./g,'%2E'))
  mkdirSync(dir, { recursive:true, mode:0o700 })
  const shared = path.join(sharedHome, 'sessions')
  mkdirSync(shared, {recursive:true, mode:0o700})
  const link = path.join(dir, 'sessions')
  try { symlinkSync(shared, link, IS_WIN ? 'junction' : 'dir') } catch (e) {
    if (e.code !== 'EEXIST' || !samePathForPlatform(realpathSync(link), realpathSync(shared))) throw e
  }
  if (provider.cfg.auth && typeof provider.cfg.auth === 'object') {
    writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(provider.cfg.auth, null, 2), {mode:0o600})
  }
  if (typeof provider.cfg.config === 'string') {
    writeFileSync(path.join(dir, 'config.toml'), provider.cfg.config, {mode:0o600})
  }
  return dir
}
