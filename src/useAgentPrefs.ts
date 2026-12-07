import { useEffect, useRef, useState } from 'react'
import type { Agent } from './agentMeta'
import type { AccessMode } from './ComposerToolbar'
import type { ModelOption } from './Preferences'
import { loadJson } from './storage'

/** Per-agent run settings sent to the main process with every message. */
export type AgentPrefs = Partial<Record<Agent, {
  model: string
  effort: string
  fast?: boolean
  write?: boolean
  access?: AccessMode
  provider?: string
  fresh?: boolean
}>>

function loadAccessModes(): Partial<Record<Agent, AccessMode>> {
  const raw = loadJson<Record<string, unknown>>('ominihive:writes', {})
  const next: Partial<Record<Agent, AccessMode>> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (v === 'read-only' || v === 'workspace' || v === 'full') next[k as Agent] = v
    else if (v === true) next[k as Agent] = 'workspace'
    else if (v === false) next[k as Agent] = 'read-only'
  }
  return next
}

export function resolveConfiguredModel(list: ModelOption[] | undefined, pickedId?: string): ModelOption | undefined {
  const valid = (list || []).filter(m => Boolean(m?.id))
  if (!valid.length) return undefined
  if (pickedId) {
    const exact = valid.find(m => m.id === pickedId)
    if (exact) return exact
  }
  return valid.find(m => m.isDefault) || valid[0]
}

/**
 * Owns everything that decides *how* an agent runs: chosen model, effort per model,
 * access mode, CC Switch provider, "fresh session" flags, and the model catalog.
 * Strict policy: no implicit empty-model fallback; always resolves to an explicit configured model.
 */
export function useAgentPrefs() {
  const [accessModes, setAccessModes] = useState<Partial<Record<Agent, AccessMode>>>(loadAccessModes)
  const [providers, setProviders] = useState<Partial<Record<Agent, string>>>(() => loadJson('ominihive:providers', {}))
  const [selected, setSelected] = useState<Partial<Record<Agent, string>>>(() => loadJson('ominihive:models', {}))
  const [roomModels, setRoomModels] = useState<Record<string, Partial<Record<Agent, string>>>>(() => loadJson('ominihive:room-models', {}))
  const [projectModels, setProjectModels] = useState<Record<string, Partial<Record<Agent, string>>>>(() => loadJson('ominihive:project-models', {}))
  const [efforts, setEfforts] = useState<Record<string, string>>(() => loadJson('ominihive:efforts', {}))
  const [roomEfforts, setRoomEfforts] = useState<Record<string, Record<string, string>>>(() => loadJson('ominihive:room-efforts', {}))
  const [projectEfforts, setProjectEfforts] = useState<Record<string, Record<string, string>>>(() => loadJson('ominihive:project-efforts', {}))
  const [codexFast, setCodexFast] = useState<boolean>(() => Boolean(loadJson<boolean>('ominihive:codex-fast', false)))
  /** key: `${roomId}:${agent}` → next send starts a new native session */
  const [freshSessions, setFreshSessions] = useState<Record<string, boolean>>({})
  const [catalog, setCatalog] = useState<Partial<Record<Agent, ModelOption[]>>>({})
  const [loadedModels, setLoadedModels] = useState<Partial<Record<Agent, boolean>>>({})
  const [loadingModels, setLoadingModels] = useState<Partial<Record<Agent, boolean>>>({})
  const [hints, setHints] = useState<Partial<Record<Agent, string>>>({})
  const requests = useRef<Partial<Record<Agent, number>>>({})
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog

  useEffect(() => { localStorage.setItem('ominihive:writes', JSON.stringify(accessModes)) }, [accessModes])
  useEffect(() => { localStorage.setItem('ominihive:providers', JSON.stringify(providers)) }, [providers])
  useEffect(() => { localStorage.setItem('ominihive:models', JSON.stringify(selected)) }, [selected])
  useEffect(() => { localStorage.setItem('ominihive:room-models', JSON.stringify(roomModels)) }, [roomModels])
  useEffect(() => { localStorage.setItem('ominihive:project-models', JSON.stringify(projectModels)) }, [projectModels])
  useEffect(() => { localStorage.setItem('ominihive:efforts', JSON.stringify(efforts)) }, [efforts])
  useEffect(() => { localStorage.setItem('ominihive:room-efforts', JSON.stringify(roomEfforts)) }, [roomEfforts])
  useEffect(() => { localStorage.setItem('ominihive:project-efforts', JSON.stringify(projectEfforts)) }, [projectEfforts])
  useEffect(() => { localStorage.setItem('ominihive:codex-fast', JSON.stringify(codexFast)) }, [codexFast])

  function getSelectedModel(a: Agent, roomId = '', projectId = ''): string | undefined {
    return (roomId ? roomModels[roomId]?.[a] : undefined)
      ?? (projectId ? projectModels[projectId]?.[a] : undefined)
      ?? selected[a]
  }

  function getSelectedEffort(a: Agent, modelId: string, roomId = '', projectId = ''): string {
    const k = a + '/' + modelId
    return (roomId ? roomEfforts[roomId]?.[k] : undefined)
      ?? (projectId ? projectEfforts[projectId]?.[k] : undefined)
      ?? efforts[k]
      ?? ''
  }

  function setScopedModel(a: Agent, modelId: string, roomId = '', projectId = '') {
    if (roomId) {
      setRoomModels(prev => ({ ...prev, [roomId]: { ...(prev[roomId] || {}), [a]: modelId } }))
    }
    if (projectId) {
      setProjectModels(prev => ({ ...prev, [projectId]: { ...(prev[projectId] || {}), [a]: modelId } }))
    }
    if (!roomId && !projectId) {
      setSelected(prev => ({ ...prev, [a]: modelId }))
    }
  }

  function setScopedEffort(a: Agent, modelId: string, value: string, roomId = '', projectId = '') {
    const k = a + '/' + modelId
    if (roomId) {
      setRoomEfforts(prev => ({ ...prev, [roomId]: { ...(prev[roomId] || {}), [k]: value } }))
    }
    if (projectId) {
      setProjectEfforts(prev => ({ ...prev, [projectId]: { ...(prev[projectId] || {}), [k]: value } }))
    }
    if (!roomId && !projectId) {
      setEfforts(prev => ({ ...prev, [k]: value }))
    }
  }

  /** Show the cached list immediately, then refresh from the client; stale responses are dropped. */
  async function loadModels(a: Agent) {
    const request = (requests.current[a] || 0) + 1
    requests.current[a] = request
    setLoadingModels(prev => ({ ...prev, [a]: true }))
    let cached: ModelOption[] = []
    try {
      const initial = await window.hive.cachedModels(a)
      cached = (initial.list || []).filter(m => Boolean(m?.id))
      if (requests.current[a] !== request) return
      if (cached.length) {
        setCatalog(c => ({ ...c, [a]: cached }))
        setLoadedModels(l => ({ ...l, [a]: true }))
      }
      setHints(h => ({ ...h, [a]: cached.length ? '' : '正在核对已配置模型…' }))
      const rawList = await window.hive.models(a)
      const list = (rawList || []).filter(m => Boolean(m?.id))
      if (requests.current[a] !== request) return
      setCatalog(c => ({ ...c, [a]: list }))
      setLoadedModels(l => ({ ...l, [a]: true }))
      setHints(h => ({ ...h, [a]: '' }))
    } catch {
      if (requests.current[a] !== request) return
      // A failed refresh must not wipe a list we already know about.
      const kept = cached.length ? cached : (catalogRef.current[a] || [])
      setCatalog(c => ({ ...c, [a]: cached.length ? cached : (c[a] || []) }))
      setLoadedModels(l => ({ ...l, [a]: true }))
      setHints(h => ({ ...h, [a]: kept.length ? '刷新失败，显示缓存' : '读取模型失败，点开重试' }))
    } finally {
      if (requests.current[a] === request) {
        setLoadingModels(prev => ({ ...prev, [a]: false }))
      }
    }
  }

  function buildPrefs(
    members: Agent[],
    forRoom: string,
    extraAgents: Agent[] = [],
    providerModelsByAgent?: Partial<Record<Agent, ModelOption[]>>,
    forProject = ''
  ): AgentPrefs {
    const prefs: AgentPrefs = {}
    for (const a of new Set<Agent>([...members, ...extraAgents])) {
      const pool = providerModelsByAgent?.[a]?.length ? providerModelsByAgent[a] : catalog[a]
      const scopedModel = getSelectedModel(a, forRoom, forProject)
      const activeM = resolveConfiguredModel(pool, scopedModel)
      const resolvedId = activeM?.id || scopedModel || ''
      const rawEf = getSelectedEffort(a, resolvedId, forRoom, forProject)
      const ef = activeM?.efforts?.includes(rawEf) ? rawEf : ''
      const acc: AccessMode = accessModes[a] || 'read-only'
      prefs[a] = {
        model: resolvedId,
        effort: ef,
        ...(a === 'Codex' ? { fast: codexFast } : {}),
        write: acc !== 'read-only',
        access: acc,
        provider: providers[a] || '',
        fresh: Boolean(forRoom && freshSessions[forRoom + ':' + a])
      }
    }
    return prefs
  }

  return {
    accessModes, setAccessModes,
    providers, setProviders,
    selected, setSelected,
    efforts, setEfforts,
    getSelectedModel, getSelectedEffort,
    setScopedModel, setScopedEffort,
    codexFast, setCodexFast,
    freshSessions, setFreshSessions,
    catalog, loadedModels, loadingModels, hints, loadModels,
    buildPrefs
  }
}
