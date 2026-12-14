import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** Safely parse JSON / JSONC (strips // line comments, /* block comments, and trailing commas). */
export function parseJsonLenient(raw = '') {
  const s = String(raw || '').trim()
  if (!s) return null
  try {
    return JSON.parse(s)
  } catch {}
  try {
    let out = ''
    let inStr = false
    let quote = ''
    let i = 0
    while (i < s.length) {
      const ch = s[i]
      const next = s[i + 1]
      if (inStr) {
        out += ch
        if (ch === '\\' && i + 1 < s.length) {
          out += s[i + 1]
          i += 2
          continue
        }
        if (ch === quote) inStr = false
        i++
        continue
      }
      if (ch === '"' || ch === "'") {
        inStr = true
        quote = ch
        out += ch
        i++
        continue
      }
      if (ch === '/' && next === '/') {
        while (i < s.length && s[i] !== '\n') i++
        continue
      }
      if (ch === '/' && next === '*') {
        i += 2
        while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++
        i += 2
        continue
      }
      out += ch
      i++
    }
    const noTrailing = out.replace(/,\s*([}\]])/g, '$1')
    return JSON.parse(noTrailing)
  } catch {
    return null
  }
}

export function parseDotEnv(raw = '') {
  const env = {}
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const m = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!m) continue
    let val = m[2].trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    } else {
      val = val.replace(/\s+#.*$/, '').trim()
    }
    env[m[1]] = val
  }
  return env
}

function finalizeModelList(items = [], defaultId = '') {
  const map = new Map()
  for (const item of items) {
    const id = String(item?.id || '').trim()
    if (!id) continue
    const label = String(item?.label || id).trim() || id
    const prev = map.get(id)
    const isDefault = Boolean(prev?.isDefault || item?.isDefault || (defaultId && (id === defaultId || id.endsWith('/' + defaultId))))
    map.set(id, {
      ...(prev || {}),
      ...item,
      id,
      label,
      efforts: Array.isArray(item?.efforts) ? item.efforts : (prev?.efforts || []),
      isDefault
    })
  }
  const list = [...map.values()]
  if (list.length && !list.some(m => m.isDefault)) list[0].isDefault = true
  return list
}

export function parseGeminiConfiguredModels({ envText = '', settingsText = '', hasOauthCreds = false, processEnv = {} } = {}) {
  const dot = parseDotEnv(envText)
  const cfg = parseJsonLenient(settingsText) || {}
  const explicit = String(
    dot.GEMINI_MODEL ||
    processEnv.GEMINI_MODEL ||
    (typeof cfg.model === 'string' ? cfg.model : cfg.model?.name) ||
    ''
  ).trim()

  const items = []
  if (explicit) {
    items.push({ id: explicit, label: explicit, isDefault: true })
  }
  if (Array.isArray(cfg.models)) {
    for (const m of cfg.models) {
      const id = typeof m === 'string' ? m : (m?.id || m?.name || '')
      const label = typeof m === 'string' ? m : (m?.label || m?.displayName || m?.name || id)
      if (id) items.push({ id, label, isDefault: id === explicit })
    }
  }
  if (items.length) return finalizeModelList(items, explicit)

  // Google official OAuth login (no custom gateway needed) exposes official Gemini CLI models.
  const hasApiKey = Boolean(dot.GEMINI_API_KEY || dot.GOOGLE_API_KEY || processEnv.GEMINI_API_KEY || processEnv.GOOGLE_API_KEY)
  const hasCustomBase = Boolean(dot.GOOGLE_GEMINI_BASE_URL || processEnv.GOOGLE_GEMINI_BASE_URL)
  if (hasOauthCreds || (hasApiKey && !hasCustomBase)) {
    return finalizeModelList([
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', isDefault: true },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }
    ])
  }
  return []
}

export function parseOpenCodeConfiguredModels({ jsonTexts = [] } = {}) {
  const items = []
  let defaultModel = ''
  for (const raw of jsonTexts) {
    const cfg = parseJsonLenient(raw)
    if (!cfg || typeof cfg !== 'object') continue
    if (!defaultModel && typeof cfg.model === 'string' && cfg.model.trim()) {
      defaultModel = cfg.model.trim()
    }
    const providers = cfg.provider || cfg.providers
    if (providers && typeof providers === 'object') {
      for (const [provKey, prov] of Object.entries(providers)) {
        if (!prov || typeof prov !== 'object') continue
        const models = prov.models
        if (Array.isArray(models)) {
          for (const m of models) {
            const rawId = typeof m === 'string' ? m : (m?.id || m?.name || '')
            if (!rawId) continue
            const fullId = rawId.includes('/') ? rawId : `${provKey}/${rawId}`
            items.push({ id: fullId, label: (typeof m === 'object' && (m?.name || m?.label)) || rawId })
          }
        } else if (models && typeof models === 'object') {
          for (const [mKey, mVal] of Object.entries(models)) {
            const fullId = mKey.includes('/') ? mKey : `${provKey}/${mKey}`
            const label = (mVal && typeof mVal === 'object' && (mVal.name || mVal.displayName || mVal.label)) || mKey
            items.push({ id: fullId, label })
          }
        }
      }
    }
  }
  if (defaultModel && !items.some(x => x.id === defaultModel)) {
    items.unshift({ id: defaultModel, label: defaultModel.split('/').pop() || defaultModel, isDefault: true })
  }
  return finalizeModelList(items, defaultModel)
}

export function parseOpenClawConfiguredModels({ jsonText = '' } = {}) {
  const cfg = parseJsonLenient(jsonText)
  if (!cfg || typeof cfg !== 'object') return []
  const primary = String(
    cfg?.agents?.defaults?.model?.primary ||
    (typeof cfg?.agents?.defaults?.model === 'string' ? cfg.agents.defaults.model : '') ||
    cfg?.model ||
    ''
  ).trim()
  const items = []
  const providers = cfg?.models?.providers || cfg?.providers
  if (providers && typeof providers === 'object') {
    for (const [provKey, prov] of Object.entries(providers)) {
      if (!prov || typeof prov !== 'object') continue
      const models = prov.models
      if (Array.isArray(models)) {
        for (const m of models) {
          const rawId = typeof m === 'string' ? m : (m?.id || m?.name || '')
          if (!rawId) continue
          const fullId = primary.includes('/') && !rawId.includes('/') ? `${provKey}/${rawId}` : rawId
          items.push({
            id: fullId,
            label: (typeof m === 'object' && (m?.name || m?.label)) || rawId,
            isDefault: fullId === primary || `${provKey}/${rawId}` === primary || rawId === primary
          })
        }
      }
    }
  }
  if (primary && !items.length) {
    items.push({ id: primary, label: primary.split('/').pop() || primary, isDefault: true })
  }
  return finalizeModelList(items, primary)
}

export function parseHermesConfiguredModels({ yamlText = '' } = {}) {
  const raw = String(yamlText || '')
  if (!raw.trim()) return []
  const modelSection = raw.match(/^model:\s*\r?\n((?:[ \t]+.*\r?\n?)*)/m)?.[1] || ''
  const defaultModel = modelSection.match(/^\s*default:\s*['"]?([^\s'"#]+)['"]?/m)?.[1]?.trim()
    || raw.match(/^\s*default_model:\s*['"]?([^\s'"#]+)['"]?/m)?.[1]?.trim()
    || ''

  const items = []
  const lines = raw.split(/\r?\n/)
  let inProviders = false
  let inModels = false
  let modelsIndent = -1

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const indent = line.match(/^[ \t]*/)?.[0].length ?? 0
    if (indent === 0) {
      inProviders = /^providers:\s*$/.test(line.trim())
      inModels = false
      continue
    }
    if (!inProviders) continue
    if (/^models:\s*$/.test(line.trim())) {
      inModels = true
      modelsIndent = indent
      continue
    }
    if (inModels) {
      if (indent <= modelsIndent) {
        inModels = false
        continue
      }
      const listMatch = line.match(/^[ \t]+-\s*(?:id:\s*)?['"]?([A-Za-z0-9_./:-]+)['"]?/)
      const mapMatch = line.match(/^[ \t]+['"]?([A-Za-z0-9_./:-]+)['"]?\s*:/)
      const id = (listMatch?.[1] || mapMatch?.[1] || '').trim()
      if (id && id !== 'name' && id !== 'api' && id !== 'transport') {
        items.push({ id, label: id })
      }
    }
  }
  if (defaultModel && !items.some(x => x.id === defaultModel)) {
    items.unshift({ id: defaultModel, label: defaultModel, isDefault: true })
  }
  return finalizeModelList(items, defaultModel)
}

export function parseQwenConfiguredModels({ envText = '', settingsText = '', processEnv = {} } = {}) {
  const dot = parseDotEnv(envText)
  const cfg = parseJsonLenient(settingsText) || {}
  const explicit = String(
    dot.OPENAI_MODEL ||
    dot.QWEN_MODEL ||
    processEnv.QWEN_MODEL ||
    (typeof cfg.model === 'string' ? cfg.model : cfg.model?.name) ||
    cfg?.selectedAuthType === 'qwen-oauth' ? (cfg?.model?.name || '') : ''
  ).trim()

  const items = []
  if (explicit) items.push({ id: explicit, label: explicit, isDefault: true })
  const providers = cfg.modelProviders || cfg.providers
  if (providers && typeof providers === 'object') {
    for (const list of Object.values(providers)) {
      const arr = Array.isArray(list) ? list : (Array.isArray(list?.models) ? list.models : [])
      for (const m of arr) {
        const id = typeof m === 'string' ? m : (m?.id || m?.model || m?.name || '')
        const label = typeof m === 'string' ? m : (m?.label || m?.name || id)
        if (id) items.push({ id, label })
      }
    }
  }
  return finalizeModelList(items, explicit)
}

export function parseGrokModelsOutput({ stdout = '', hasApiKey = false } = {}) {
  const text = String(stdout || '')
  if (/not authenticated|please log ?in|unauthenticated/i.test(text) && !hasApiKey) {
    return []
  }
  const defaultMatch = text.match(/Default model:\s*([^\s()]+)/i)?.[1]?.trim() || ''
  const items = []
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([*-])\s+([A-Za-z0-9_./:-]+)(?:\s*\((default)\))?/i)
    if (!m) continue
    const id = m[2].trim()
    const isDef = m[1] === '*' || Boolean(m[3]) || id === defaultMatch
    items.push({ id, label: id, isDefault: isDef })
  }
  return finalizeModelList(items, defaultMatch)
}

export function parsePiConfiguredModels({ settingsText = '', modelsText = '' } = {}) {
  const settings = parseJsonLenient(settingsText) || {}
  const modelsCfg = parseJsonLenient(modelsText) || {}
  const defaultModel = String(settings.defaultModel || settings.model || modelsCfg.defaultModel || '').trim()
  const items = []
  const providers = modelsCfg.providers || settings.providers
  if (providers && typeof providers === 'object') {
    for (const prov of Object.values(providers)) {
      const arr = Array.isArray(prov?.models) ? prov.models : []
      for (const m of arr) {
        const id = typeof m === 'string' ? m : (m?.id || m?.name || '')
        const label = typeof m === 'string' ? m : (m?.name || m?.label || id)
        if (id) items.push({ id, label })
      }
    }
  }
  if (defaultModel && !items.some(x => x.id === defaultModel)) {
    items.unshift({ id: defaultModel, label: defaultModel, isDefault: true })
  }
  return finalizeModelList(items, defaultModel)
}

export function parseMiniMaxConfiguredModels({ jsonText = '', envText = '', processEnv = {} } = {}) {
  const cfg = parseJsonLenient(jsonText) || {}
  const dot = parseDotEnv(envText)
  const explicit = String(
    cfg.model || cfg.default_model || cfg.defaultModel ||
    dot.MCODE_MODEL || dot.MINIMAX_MODEL ||
    processEnv.MCODE_MODEL || processEnv.MINIMAX_MODEL || ''
  ).trim()
  const items = []
  if (explicit) items.push({ id: explicit, label: explicit, isDefault: true })
  if (Array.isArray(cfg.models)) {
    for (const m of cfg.models) {
      const id = typeof m === 'string' ? m : (m?.id || m?.name || '')
      const label = typeof m === 'string' ? m : (m?.label || m?.name || id)
      if (id) items.push({ id, label })
    }
  }
  if (!items.length) {
    items.push({ id: 'MiniMax-M4', label: 'MiniMax-M4', isDefault: true })
  }
  return finalizeModelList(items, explicit || 'MiniMax-M4')
}

export function parseOmpModels(raw, defaultSpec = '') {
  const { models } = JSON.parse(raw)
  if (!Array.isArray(models)) throw Error('Invalid OMP model list')
  const seen = new Set()
  const result = []
  for (const m of models) {
    if (typeof m?.id !== 'string' || !m.id.trim() || (m.kind && m.kind !== 'chat')) continue
    const id = m.selector || (m.provider ? m.provider + '/' + m.id : m.id)
    if (typeof id !== 'string' || seen.has(id)) continue
    seen.add(id)
    const thinking = Array.isArray(m.thinking)
      ? m.thinking.filter(x => typeof x === 'string' && x.trim() && x !== 'off')
      : []
    result.push({
      id, label: m.name || m.id,
      efforts: thinking.length ? ['off', ...thinking] : [],
      fixedEffort: m.reasoning === false || (Array.isArray(m.thinking) && thinking.length === 0),
      isDefault: defaultSpec === id || defaultSpec === m.id
    })
  }
  if (result.length && !result.some(m => m.isDefault)) result[0].isDefault = true
  return result
}

export function harnessConfigFiles(agent) {
  const h = homedir()
  switch (agent) {
    case 'Claude':
      return [path.join(h, '.claude/settings.json'), path.join(h, '.claude/.credentials.json')]
    case 'Codex':
      return [path.join(process.env.CODEX_HOME || path.join(h, '.codex'), 'config.toml'), path.join(process.env.CODEX_HOME || path.join(h, '.codex'), 'auth.json')]
    case 'Gemini':
      return [path.join(h, '.gemini/.env'), path.join(h, '.gemini/settings.json'), path.join(h, '.gemini/oauth_creds.json')]
    case 'OpenCode':
      return [path.join(h, '.config/opencode/opencode.jsonc'), path.join(h, '.config/opencode/opencode.json')]
    case 'Kimi':
      return [path.join(h, '.kimi-code/config.toml'), path.join(h, '.kimi/config.toml')]
    case 'Qwen':
      return [path.join(h, '.qwen/.env'), path.join(h, '.qwen/settings.json'), path.join(h, '.qwen/oauth_creds.json')]
    case 'OpenClaw':
      return [path.join(h, '.openclaw/openclaw.json'), path.join(h, '.openclaw/config.json')]
    case 'Grok':
      return [path.join(h, '.grok/config.toml'), path.join(h, '.grok/auth.json')]
    case 'Hermes':
      return [path.join(h, '.hermes/config.yaml'), path.join(h, '.hermes/config.yml')]
    case 'Pi':
      return [path.join(h, '.pi/agent/settings.json'), path.join(h, '.pi/agent/models.json')]
    case 'MiniMax':
      return [
        path.join(h, '.minimax-code/config.json'),
        path.join(h, '.minimax-code/settings.json'),
        path.join(h, '.minimax-code/.env'),
        path.join(h, '.minimax/config.json'),
        path.join(h, '.minimax/.env')
      ]
    case 'DeepSeek':
      return [path.join(h, '.dsh/profiles/headless/cordis.patch.yml'), path.join(h, '.dsh/profiles/web/cordis.patch.yml'), path.join(h, '.dsh/profiles/desktop/cordis.patch.yml')]
    case 'OhMyPi':
      return [
        path.join(h, '.omp/agent/config.yml'),
        path.join(h, '.omp/agent/models.yml')
      ]
    case 'WorkBuddy':
      return [path.join(h, '.workbuddy/settings.json')]
    default:
      return []
  }
}

export function readFileIfExists(p) {
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : ''
  } catch {
    return ''
  }
}
