import { useState, useEffect, useRef } from 'react'
import { Button, Dialog, Flex, IconButton, Popover, Select, Switch, Text } from '@radix-ui/themes'
import { AlertCircle, Check, ChevronDown, Download, Gauge, RefreshCw, RotateCcw, Settings2, Waypoints, X, Zap } from 'lucide-react'
import type { Option } from './Controls'
import { ModelIcon } from './ModelIcon'
import { AgentIcon } from './AgentIcon'
import { agentLabel } from './agentMeta'
import { ScrollArea } from './OverlayScrollbar'
import { Tip } from './Tip'
import { cleanError } from './errors'
import { QUOTA_PROVIDER_LABELS, QUOTA_PROVIDERS, type ClaudeQuotaConfigStatus, type ProviderQuota, type QuotaProvider } from './usageFormat'

export type ModelOption = Option & { efforts: string[]; defaultEffort?: string; isDefault?: boolean }
export type ClientInfo = {
  agent: string
  hint?: string
  canInstall?: boolean
  candidates: { version: string; path: string }[]
  latest?: string
  status?: string
  checked?: string
  installing?: boolean
  installProgress?: { stage: string; line?: string; percent?: number | null; startedAt?: number }
  outcome?: { error?: boolean; message: string }
}

const EFFORT_META: Record<string, { short: string; compact: string; desc: string; bars: number }> = {
  auto:    { short: 'Auto',    compact: 'Auto',  desc: '跟随默认', bars: 2 },
  off:     { short: 'Off',     compact: 'Off',   desc: '关闭思考', bars: 0 },
  minimal: { short: 'Minimal', compact: 'Min',   desc: '极简思考', bars: 1 },
  low:     { short: 'Low',     compact: 'Low',   desc: '轻量快速', bars: 1 },
  medium:  { short: 'Medium',  compact: 'Med',   desc: '均衡推理', bars: 2 },
  high:    { short: 'High',    compact: 'High',  desc: '深度思考', bars: 3 },
  xhigh:   { short: 'XHigh',   compact: 'XHigh', desc: '超深推演', bars: 4 },
  max:     { short: 'Max',     compact: 'Max',   desc: '极限推演', bars: 4 },
  ultra:   { short: 'Ultra',   compact: 'Ultra', desc: '极限推演', bars: 4 }
}

function effortLabel(raw: string, compact = false): string {
  const key = (raw || '').toLowerCase()
  const hit = EFFORT_META[key]
  if (!hit) return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Auto'
  return compact ? hit.compact : hit.short
}

function effortDesc(raw: string): string {
  const key = (raw || '').toLowerCase()
  return EFFORT_META[key]?.desc || '自动匹配'
}

/** 4-bar ascending reasoning depth meter (replaces the generic lightning bolt). */
function ReasoningMeterIcon({ level, size = 13 }: { level: string; size?: number }) {
  const key = (level || '').toLowerCase()
  const activeBars = EFFORT_META[key]?.bars ?? (key ? 2 : 2)
  const heights = [4.5, 7, 9.5, 12]
  const xs = [1.5, 5, 8.5, 12]
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 15 14"
      fill="none"
      className="reasoning-meter-ico"
      aria-hidden="true"
    >
      {heights.map((h, idx) => {
        const lit = idx < activeBars
        return (
          <rect
            key={idx}
            x={xs[idx]}
            y={13 - h}
            width="2.2"
            height={h}
            rx="1"
            fill="currentColor"
            fillOpacity={lit ? 1 : 0.22}
          />
        )
      })}
    </svg>
  )
}

function EffortCapsuleSlider({
  steps,
  value,
  onChange,
}: {
  steps: string[]
  value: string
  onChange: (v: string) => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ pointerId: number; startX: number; moved: boolean } | null>(null)
  const [dragPos, setDragPos] = useState<number | null>(null)

  const activeIdx = Math.max(0, steps.indexOf(value))
  const displayPos = dragPos !== null ? dragPos : activeIdx
  const highlightedIdx = dragPos !== null ? Math.round(dragPos) : activeIdx
  const useCompact = steps.length >= 5

  const getPosFromClientX = (clientX: number) => {
    const el = trackRef.current
    if (!el || steps.length <= 1) return 0
    const rect = el.getBoundingClientRect()
    const pad = 2.5
    const innerWidth = Math.max(1, rect.width - pad * 2)
    const segWidth = innerWidth / steps.length
    const raw = (clientX - (rect.left + pad) - segWidth / 2) / segWidth
    return Math.max(0, Math.min(steps.length - 1, raw))
  }

  const getSegFromClientX = (clientX: number) => {
    const el = trackRef.current
    if (!el || steps.length <= 1) return 0
    const rect = el.getBoundingClientRect()
    const pad = 2.5
    const innerWidth = Math.max(1, rect.width - pad * 2)
    const segWidth = innerWidth / steps.length
    const idx = Math.floor((clientX - (rect.left + pad)) / segWidth)
    return Math.max(0, Math.min(steps.length - 1, idx))
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || steps.length <= 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, moved: false }
    setDragPos(getPosFromClientX(e.clientX))
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    if (!drag.moved && Math.abs(e.clientX - drag.startX) > 3) {
      drag.moved = true
    }
    setDragPos(getPosFromClientX(e.clientX))
  }

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    dragRef.current = null
    setDragPos(null)
    if (!commit) return
    const nextIdx = drag.moved
      ? Math.round(getPosFromClientX(e.clientX))
      : getSegFromClientX(e.clientX)
    const nextStep = steps[nextIdx]
    if (nextStep && nextStep !== value) {
      onChange(nextStep)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault()
      const next = Math.max(0, activeIdx - 1)
      if (steps[next] !== value) onChange(steps[next])
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = Math.min(steps.length - 1, activeIdx + 1)
      if (steps[next] !== value) onChange(steps[next])
    }
  }

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label="思考强度"
      className={'effort-capsule' + (dragPos !== null ? ' dragging' : '')}
      style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={e => finishDrag(e, true)}
      onPointerCancel={e => finishDrag(e, false)}
      onKeyDown={handleKeyDown}
    >
      <div
        className="effort-capsule-thumb"
        style={{
          width: `calc((100% - 5px) / ${steps.length})`,
          transform: `translateX(${displayPos * 100}%)`,
        }}
        aria-hidden="true"
      />
      {steps.map((s, i) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={i === highlightedIdx}
          tabIndex={i === activeIdx ? 0 : -1}
          className="effort-capsule-item"
          onClick={e => {
            if (e.detail === 0 && s !== value) onChange(s)
          }}
        >
          {effortLabel(s, useCompact)}
        </button>
      ))}
    </div>
  )
}

export function ModelEffortPicker({
  agent, models, model, onModel, effort, onEffort, fast, onToggleFast, onOpen, hint, loading = false, installed = true
}: {
  agent: string
  models: ModelOption[]
  model: string
  onModel: (v: string) => void
  effort: string
  onEffort: (v: string) => void
  fast?: boolean
  onToggleFast?: () => void
  onOpen: () => void
  hint?: string
  loading?: boolean
  installed?: boolean
}) {
  const selectableModels = models.filter(m => Boolean(m.id))
  const active = selectableModels.find(m => m.id === model) || selectableModels.find(m => m.isDefault) || selectableModels[0]
  const activeId = active?.id || ''
  const unavailable = !loading && selectableModels.length === 0
  const rawSteps = active?.efforts || []
  const hasExplicitDefault = Boolean(active?.defaultEffort && rawSteps.includes(active.defaultEffort))
  const steps = rawSteps.length > 1 && !hasExplicitDefault ? ['auto', ...rawSteps] : rawSteps
  const level = effort || (hasExplicitDefault ? active!.defaultEffort! : (steps[0] || 'auto'))
  const modelLabel = active
    ? active.label
    : loading
      ? '读取模型…'
      : (!installed ? '未安装 CLI' : '不可用 · 未配置')
  const effortTitle = effort || level || 'auto'
  const handleEffortSelect = (next: string) => onEffort(next === 'auto' ? '' : next)
  const canFast = agent === 'Codex' && Boolean(onToggleFast) && !unavailable
  const fastOn = canFast && Boolean(fast)

  return (
    <Popover.Root onOpenChange={open => { if (open) onOpen() }}>
      <Popover.Trigger>
        <button
          type="button"
          className={'tool-chip model-chip' + (unavailable ? ' unavailable' : '')}
          aria-label={agent + ' 模型与思考强度'}
        >
          {unavailable ? (
            <AlertCircle size={13} className="model-unavail-ico" />
          ) : (
            <ModelIcon model={activeId} label={active?.label} size={13} />
          )}
          <span className="tool-chip-label">{modelLabel}</span>
          {!unavailable && steps.length > 1 ? (
            <span className={'tool-chip-sub' + (fastOn ? ' fast-on' : '')}>
              {fastOn && <Zap size={10.5} fill="currentColor" />}
              <ReasoningMeterIcon level={effortTitle} size={12} />
              <span>{effortLabel(effortTitle, true)}</span>
            </span>
          ) : !unavailable && fastOn ? (
            <span className="tool-chip-sub fast-on">
              <Zap size={10.5} fill="currentColor" />
              <span>Fast</span>
            </span>
          ) : null}
          <ChevronDown size={12} className="tool-chip-caret" />
        </button>
      </Popover.Trigger>
      <Popover.Content side="top" align="start" sideOffset={8} width="308px" className="model-panel">
        <div className="panel-section">
          <div className="panel-head">
            <span>{agent} 已配置模型</span>
            {hint && <span className="panel-hint">{hint}</span>}
          </div>
          {selectableModels.length > 0 ? (
            <ScrollArea className="model-list" variant="input" insetTop={4} insetBottom={4}>
              {selectableModels.map(m => {
                const isSelected = activeId === m.id
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={'model-item ' + (isSelected ? 'selected' : '')}
                    onClick={() => onModel(m.id)}
                  >
                    <ModelIcon model={m.id} label={m.label} size={14} />
                    <span className="option-text">{m.label}</span>
                    {m.isDefault && <span className="model-badge">默认</span>}
                    {isSelected && <Check size={14} />}
                  </button>
                )
              })}
            </ScrollArea>
          ) : (
            <div className="model-unavailable-empty">
              <strong>{loading ? '正在读取本机配置…' : (!installed ? `${agent} 尚未安装` : `${agent} 不可用（未配置模型）`)}</strong>
              <p>
                {loading
                  ? '正在从本机 CLI 配置与环境中核对可用模型列表。'
                  : (!installed
                      ? '请先在左下角「设置与 CLI」中安装该客户端。'
                      : agent === 'OhMyPi'
                          ? '请在终端用 omp models 检查可用模型，登录后重新打开列表。'
                          : '未检测到任何已配置的模型。请先在对应 CLI 本地配置文件或「设置与 CLI → 渠道与模型」中配置模型后重试。')}
              </p>
            </div>
          )}
        </div>

        {selectableModels.length > 0 && (
          <div className="panel-section panel-effort">
            <div className="effort-top">
              <span className="effort-label">
                <ReasoningMeterIcon level={level} size={13} />
                <span>思考强度</span>
              </span>
              <span className="effort-head-right">
                {canFast && (
                  <Tip
                    side="top"
                    content={fastOn ? 'Fast 模式已开启（1.5–2x 速度，用量更多）· 点击关闭' : '开启 Codex Fast 模式（1.5–2x 速度，用量更多）'}
                  >
                    <button
                      type="button"
                      className={'fast-mode-pill' + (fastOn ? ' active' : '')}
                      aria-label={fastOn ? '关闭 Fast 模式' : '开启 Fast 模式'}
                      aria-pressed={fastOn}
                      onClick={onToggleFast}
                    >
                      <Zap size={10.5} fill={fastOn ? 'currentColor' : 'none'} />
                      <span>Fast</span>
                    </button>
                  </Tip>
                )}
                <span className="effort-desc-tag">{effortDesc(level)}</span>
                {effort && (
                  <Tip side="top" content="恢复模型默认强度">
                    <button
                      type="button"
                      className="effort-reset-btn"
                      aria-label="恢复默认强度"
                      onClick={() => onEffort('')}
                    >
                      <RotateCcw size={11.5} />
                    </button>
                  </Tip>
                )}
              </span>
            </div>
            {steps.length > 1 ? (
              <div className="effort-steps">
                <EffortCapsuleSlider steps={steps} value={level} onChange={handleEffortSelect} />
              </div>
            ) : (
              <p className="panel-note">
                {steps.length ? '固定档位 · ' + effortLabel(steps[0]) : '当前模型自动管理思考深度'}
              </p>
            )}
            {agent === 'Claude' && (
              <p className="panel-note">档位由 Claude Code 提供，实际效果取决于当前路由。</p>
            )}
          </div>
        )}
      </Popover.Content>
    </Popover.Root>
  )
}

export type ProviderInfo = {
  id: string
  name: string
  category: string
  isCurrent: boolean
  models: { id: string; label: string; role?: string; isDefault?: boolean }[]
}
export type CCSwitchPrompt = { id: string; appType: string; agent?: string; name: string; description: string; content: string }
export type CCSwitchItem = { id: string; name: string; description: string; agents: string[] }
export type CCSwitchSummary = {
  installed: boolean
  providers: Record<string, ProviderInfo[]>
  prompts: CCSwitchPrompt[]
  mcps: CCSwitchItem[]
  skills: CCSwitchItem[]
}

function AgentGlyph({ name, size = 20 }: { name: string; size?: number }) {
  return <AgentIcon name={name} size={size} />
}

import type { AppUpdateInfo } from './UpdateModal'
import {
  CJK_FONT_OPTIONS,
  DEFAULT_TYPOGRAPHY,
  LATIN_FONT_OPTIONS,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  type TypographyPrefs
} from './typography'

export function Settings({
  ompModels, ompLoading, onLoadOmp,
  missingCount, ccSwitch, enabledAgents, onToggleAgent, providers, onProviderChange,
  appVersion, appUpdate, checkingUpdate, onCheckUpdate, onShowUpdate,
  typography, onChangeTypography,
  busySendMode = 'queue', onChangeBusySendMode,
  quotaEnabled, hiddenQuotaProviders, onToggleQuotaProvider
}: {
  ompModels: ModelOption[]
  ompLoading: boolean
  onLoadOmp: () => void
  missingCount?: number
  ccSwitch?: CCSwitchSummary
  enabledAgents: Record<string, boolean>
  onToggleAgent: (agent: string, enabled: boolean) => void
  providers: Record<string, string>
  onProviderChange: (agent: string, providerId: string) => void
  appVersion?: string
  appUpdate?: AppUpdateInfo | null
  checkingUpdate?: boolean
  onCheckUpdate?: () => Promise<void> | void
  onShowUpdate?: () => void
  typography?: TypographyPrefs
  onChangeTypography?: (next: TypographyPrefs) => void
  busySendMode?: 'queue' | 'interrupt'
  onChangeBusySendMode?: (mode: 'queue' | 'interrupt') => void
  quotaEnabled?: Partial<Record<QuotaProvider, boolean>>
  hiddenQuotaProviders?: Partial<Record<QuotaProvider, boolean>>
  onToggleQuotaProvider?: (provider: QuotaProvider, visible: boolean) => void
}) {
  const [tab, setTab] = useState<'apps' | 'routes' | 'general'>('apps')
  const [rows, setRows] = useState<ClientInfo[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [installNow, setInstallNow] = useState(() => Date.now())
  const anyInstalling = rows.some(r => r.installing)
  useEffect(() => {
    if (!anyInstalling) return
    setInstallNow(Date.now())
    const id = setInterval(() => setInstallNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [anyInstalling])
  const [proxyMode, setProxyMode] = useState<'system' | 'custom' | 'off'>('system')
  const [proxyUrl, setProxyUrl] = useState('')
  const [effectiveProxy, setEffectiveProxy] = useState('')
  const [systemProxy, setSystemProxy] = useState('')
  const [proxySaving, setProxySaving] = useState(false)
  const [proxyMsg, setProxyMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const [volcQuota, setVolcQuota] = useState<ProviderQuota | null>(null)
  const [volcBusy, setVolcBusy] = useState(false)
  const [volcMsg, setVolcMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const [claudeCfg, setClaudeCfg] = useState<ClaudeQuotaConfigStatus | null>(null)
  const [claudeQuota, setClaudeQuota] = useState<ProviderQuota | null>(null)
  const [claudeEditOpen, setClaudeEditOpen] = useState(false)
  const [claudeUrl, setClaudeUrl] = useState('')
  const [claudeUser, setClaudeUser] = useState('')
  const [claudePass, setClaudePass] = useState('')
  const canReusePassword = claudeCfg?.hasPassword && claudeCfg.baseUrl === claudeUrl.trim().replace(/\/+$/, '')
    && claudeCfg.username === claudeUser.trim()
  const [claudeBusy, setClaudeBusy] = useState(false)
  const [claudeMsg, setClaudeMsg] = useState<{ text: string; error?: boolean } | null>(null)

  useEffect(() => window.hive.onUpgrade(next => {
    setRows(curr => curr.map(row => row.agent === next.agent ? next : row))
  }), [])

  function setRowError(agent: string, message: string) {
    setRows(curr => curr.map(row => row.agent === agent ? { ...row, outcome: { error: true, message } } : row))
  }

  async function loadProxy() {
    try {
      const st = await window.hive.getProxyConfig()
      setProxyMode(st.mode)
      setProxyUrl(st.url || st.systemProxy || 'http://127.0.0.1:7897')
      setEffectiveProxy(st.effectiveProxy)
      setSystemProxy(st.systemProxy)
    } catch {}
  }

  async function applyProxy(nextMode: 'system' | 'custom' | 'off', nextUrl = proxyUrl) {
    setProxySaving(true)
    setProxyMsg(null)
    try {
      const st = await window.hive.setProxyConfig({ mode: nextMode, url: nextMode === 'custom' ? nextUrl.trim() : undefined })
      setProxyMode(st.mode)
      if (st.url) setProxyUrl(st.url)
      setEffectiveProxy(st.effectiveProxy)
      setSystemProxy(st.systemProxy)
      setProxyMsg({ text: st.effectiveProxy ? `已生效：${st.effectiveProxy}` : '已切换为直连（无代理）' })
    } catch (e) {
      setProxyMsg({ text: cleanError(e), error: true })
    } finally {
      setProxySaving(false)
    }
  }

  async function refresh(remote: boolean) {
    setBusy(true); setError('')
    void loadProxy()
    try { setRows(await (remote ? window.hive.updates() : window.hive.clients())) }
    catch (e) { setError(cleanError(e)) }
    finally { setBusy(false) }
  }

  async function loadVolc(force = false) {
    try { setVolcQuota(await window.hive.agentQuota(force, 'Volcengine')) } catch {}
  }

  async function loadClaudeQuotaConfig() {
    try {
      const st = await window.hive.getClaudeQuotaConfig()
      setClaudeCfg(st)
      setClaudeUrl(st.baseUrl || '')
      setClaudeUser(st.username || '')
      setClaudePass('')
      if (st.configured && !hiddenQuotaProviders?.Claude) {
        const q = await window.hive.agentQuota(false, 'Claude').catch(() => null)
        if (q) setClaudeQuota(q)
      } else {
        setClaudeQuota(null)
      }
    } catch {}
  }

  async function saveClaudeQuota() {
    setClaudeBusy(true)
    setClaudeMsg(null)
    try {
      const { config, quota } = await window.hive.setClaudeQuotaConfig({
        baseUrl: claudeUrl.trim(),
        username: claudeUser.trim(),
        password: claudePass
      })
      setClaudeCfg(config)
      setClaudeQuota(quota)
      setClaudePass('')
      if (quota.state === 'ready') {
        if (hiddenQuotaProviders?.Claude) onToggleQuotaProvider?.('Claude', true)
        window.dispatchEvent(new Event('ominihive:quota-refresh'))
        setClaudeEditOpen(false)
        setClaudeMsg({ text: `已连接${quota.account ? ' · ' + quota.account : ''}，底部状态栏已同步。` })
      } else {
        window.dispatchEvent(new Event('ominihive:quota-refresh'))
        setClaudeMsg({ text: quota.message || '配置已保存，但未能读取到额度。', error: true })
      }
    } catch (e) {
      setClaudeMsg({ text: cleanError(e), error: true })
    } finally {
      setClaudeBusy(false)
    }
  }

  async function disconnectClaudeQuota() {
    setClaudeBusy(true)
    setClaudeMsg(null)
    try {
      const { config, quota } = await window.hive.clearClaudeQuotaConfig()
      setClaudeCfg(config)
      setClaudeQuota(quota)
      setClaudeUrl('')
      setClaudeUser('')
      setClaudePass('')
      setClaudeEditOpen(false)
      window.dispatchEvent(new Event('ominihive:quota-refresh'))
      setClaudeMsg({ text: '已断开 Claude 驾驶舱额度连接。' })
    } catch (e) {
      setClaudeMsg({ text: cleanError(e), error: true })
    } finally {
      setClaudeBusy(false)
    }
  }

  async function loginVolc() {
    setVolcBusy(true)
    setVolcMsg(null)
    try {
      await window.hive.volcLogin()
      const next = await window.hive.agentQuota(true, 'Volcengine')
      setVolcQuota(next)
      if (next.state === 'ready') {
        if (hiddenQuotaProviders?.Volcengine) onToggleQuotaProvider?.('Volcengine', true)
        window.dispatchEvent(new Event('ominihive:quota-refresh'))
        setVolcMsg({ text: '已连接，底部状态栏会显示 Coding Plan 额度。' })
      } else {
        window.dispatchEvent(new Event('ominihive:quota-refresh'))
        setVolcMsg({ text: next.state === 'login' ? '浏览器授权未完成，请重试。' : (next.message || '登录未完成，请重试。'), error: true })
      }
    } catch (e) {
      setVolcMsg({ text: cleanError(e), error: true })
    } finally {
      setVolcBusy(false)
    }
  }

  const volcHidden = Boolean(hiddenQuotaProviders?.Volcengine)
  const volcStatusLabel = volcBusy
    ? '等待授权…'
    : volcHidden
      ? '已隐藏'
      : !volcQuota
        ? '检测中…'
        : volcQuota.state === 'ready'
          ? '已连接'
          : volcQuota.state === 'login'
            ? '需重新登录'
            : volcQuota.state === 'unavailable'
              ? '未连接'
              : '暂不可用'

  const claudeHidden = Boolean(hiddenQuotaProviders?.Claude)
  const claudeStatusLabel = claudeBusy
    ? '连接测试中…'
    : claudeHidden
      ? '已隐藏'
      : !claudeCfg
        ? '检测中…'
        : !claudeCfg.configured
          ? '未配置'
          : claudeQuota?.state === 'ready'
            ? '已连接'
            : claudeQuota?.state === 'login'
              ? '认证失败'
              : claudeQuota?.state === 'error'
                ? '连接异常'
                : '已配置'

  const quotaCandidates = quotaEnabled ? QUOTA_PROVIDERS.filter(p => quotaEnabled[p]) : []
  const shownQuotaCount = quotaCandidates.filter(p => !hiddenQuotaProviders?.[p]).length

  async function install(row: ClientInfo) {
    try { await window.hive.upgrade(row.agent) }
    catch (e) { setRowError(row.agent, cleanError(e)) }
  }

  return (
    <Dialog.Root onOpenChange={open => {
      if (!open) return
      if (!busy) {
        void refresh(false)
        void loadClaudeQuotaConfig()
        if (!volcHidden) void loadVolc()
      }
      if (tab === 'routes' && !ccSwitch?.providers.OhMyPi?.length) onLoadOmp()
    }}>
      <Dialog.Trigger>
        <button type="button" className="settings-btn">
          <Settings2 size={15} />
          <span>设置与 CLI</span>
          {appUpdate?.hasUpdate ? (
            <span className="settings-update-pill" title={`发现新版本 v${appUpdate.latestVersion}`}>
              v{appUpdate.latestVersion}
            </span>
          ) : (
            !!missingCount && missingCount > 0 && <span className="settings-dot" title="部分已启用 CLI 未检测到" />
          )}
        </button>
      </Dialog.Trigger>
      <Dialog.Content maxWidth="650px" className="settings-dialog">
        <Flex align="center" justify="between">
          <div className="settings-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'apps'} className={tab === 'apps' ? 'active' : ''} onClick={() => setTab('apps')}>
              CLI 与安装
            </button>
            <button type="button" role="tab" aria-selected={tab === 'routes'} className={tab === 'routes' ? 'active' : ''} onClick={() => {
              setTab('routes')
              if (!ccSwitch?.providers.OhMyPi?.length) onLoadOmp()
            }}>
              渠道与模型
            </button>
            <button type="button" role="tab" aria-selected={tab === 'general'} className={tab === 'general' ? 'active' : ''} onClick={() => setTab('general')}>
              通用与外观
              {appUpdate?.hasUpdate && <span className="settings-tab-dot" />}
            </button>
          </div>
          <Dialog.Close>
            <IconButton variant="ghost" color="gray" aria-label="关闭设置"><X size={17} /></IconButton>
          </Dialog.Close>
        </Flex>

        {tab === 'apps' ? (
          <div className="settings-pane">
            <ScrollArea className="settings-scroll app-list-scroll">
              <div className="app-list">
                {[
                  { label: '已安装', items: rows.filter(r => r.candidates.length > 0) },
                  { label: '未安装', items: rows.filter(r => r.candidates.length === 0) }
                ].filter(g => g.items.length > 0).map(group => (
                  <div key={group.label} className="app-group">
                    <div className="app-group-label">{group.label} · {group.items.length}</div>
                    {group.items.map(row => {
                      const isInstalled = row.candidates.length > 0
                      const hasUpdate = row.status === '有新版'
                      const showInstallBtn = (!isInstalled && row.canInstall) || hasUpdate || row.installing
                      const isEnabled = enabledAgents[row.agent] ?? isInstalled
                      const verText = row.candidates[0]?.version === '0.0.0' ? '已安装' : row.candidates[0]?.version
                      return (
                        <section key={row.agent} className="app-row">
                          <div className="app-row-main">
                            <div className="app-icon-box">
                              <AgentGlyph name={row.agent} size={22} />
                            </div>
                            <div className="app-meta">
                              <strong>{agentLabel(row.agent)}</strong>
                              <span>{row.hint || row.candidates[0]?.path || ''}</span>
                            </div>
                            <div className="app-ver">
                              {isInstalled ? (
                                <>
                                  <code>{verText}</code>
                                  {hasUpdate && <small className="has-update">有新版 {row.latest}</small>}
                                </>
                              ) : (
                                <span className="not-installed">未安装</span>
                              )}
                            </div>
                            <div className="app-actions">
                              {showInstallBtn && (
                                <Button
                                  size="1"
                                  variant="soft"
                                  disabled={row.installing}
                                  loading={row.installing}
                                  onClick={() => void install(row)}
                                >
                                  <Download size={12} />
                                  {isInstalled ? '升级' : '安装'}
                                </Button>
                              )}
                              <Switch
                                size="1"
                                checked={isEnabled}
                                disabled={!isInstalled}
                                title={isInstalled ? '控制该 Agent 是否允许被拉入讨论群聊' : '请先安装后再启用'}
                                onCheckedChange={checked => onToggleAgent(row.agent, checked)}
                              />
                            </div>
                          </div>
                          {row.candidates[0] && <p className="version-path">{row.candidates[0].path}</p>}
                          {row.installing && (
                            <div className="cli-install-progress" role="status" aria-live="polite">
                              <div className="cli-install-progress-head">
                                <span className="cli-install-stage">{row.installProgress?.stage || '正在安装…'}</span>
                                <span className="cli-install-meta">
                                  {typeof row.installProgress?.percent === 'number' ? `${row.installProgress.percent}% · ` : ''}
                                  {Math.max(0, Math.floor((installNow - (row.installProgress?.startedAt || installNow)) / 1000))}s
                                </span>
                              </div>
                              <div className="cli-install-bar" aria-hidden="true">
                                <div
                                  className={'cli-install-bar-fill' + (typeof row.installProgress?.percent === 'number' ? ' det' : ' indet')}
                                  style={typeof row.installProgress?.percent === 'number' ? { width: `${Math.max(6, Math.min(100, row.installProgress.percent))}%` } : undefined}
                                />
                              </div>
                              {row.installProgress?.line && (
                                <p className="cli-install-log" title={row.installProgress.line}>{row.installProgress.line}</p>
                              )}
                            </div>
                          )}
                          {row.outcome && (
                            <Text as="p" size="1" mt="1" color={row.outcome.error ? 'red' : 'green'} role={row.outcome.error ? 'alert' : 'status'}>
                              {row.outcome.message}
                            </Text>
                          )}
                        </section>
                      )
                    })}
                  </div>
                ))}
              </div>
            </ScrollArea>
            {error && <p className="error-inline" role="alert">{error}</p>}
            <Flex justify="between" align="center" gap="2" mt="3">
              <Text size="1" color="gray">
                {rows.find(r => r.checked)?.checked
                  ? '上次检查 ' + new Date(rows.find(r => r.checked)!.checked!).toLocaleTimeString()
                  : '启用后可在讨论顶部点击「群成员」拉入协作'}
              </Text>
              <Button size="2" variant="soft" loading={busy} onClick={() => void refresh(true)}>
                <RefreshCw size={13} /> 检查更新
              </Button>
            </Flex>
          </div>
        ) : tab === 'general' ? (
          <div className="settings-pane settings-general-pane">
            {onCheckUpdate && (
              <div className="app-update-card">
                <div className="app-update-info">
                  <strong>OminiHive</strong>
                  {appVersion && <span className="app-ver-tag">v{appVersion}</span>}
                  {appUpdate?.hasUpdate && (
                    <span className="app-ver-new">新版本 v{appUpdate.latestVersion} 可用</span>
                  )}
                </div>
                <div className="app-update-btns">
                  {appUpdate?.hasUpdate && onShowUpdate ? (
                    <Button size="1" onClick={onShowUpdate}>
                      查看更新
                    </Button>
                  ) : null}
                  <Button
                    size="1"
                    variant="soft"
                    color="gray"
                    loading={checkingUpdate}
                    onClick={() => void onCheckUpdate()}
                  >
                    <RefreshCw size={12} />
                    <span>检查更新</span>
                  </Button>
                </div>
              </div>
            )}
            <div className="proxy-config-card">
              <div className="proxy-config-head">
                <div className="proxy-config-title">
                  <Waypoints size={14} />
                  <strong>CLI 网络代理</strong>
                  <span className="proxy-effective-badge">
                    {effectiveProxy ? `生效中 · ${effectiveProxy}` : '当前直连'}
                  </span>
                </div>
                <Select.Root
                  size="1"
                  value={proxyMode}
                  onValueChange={v => {
                    const m = v as 'system' | 'custom' | 'off'
                    setProxyMode(m)
                    setProxyMsg(null)
                    if (m !== 'custom') void applyProxy(m)
                  }}
                >
                  <Select.Trigger className="settings-select-trigger" aria-label="CLI 代理模式" />
                  <Select.Content position="popper" sideOffset={4} className="settings-select-content">
                    <Select.Item value="system">跟随系统代理{systemProxy ? ` (${systemProxy})` : ''}</Select.Item>
                    <Select.Item value="custom">自定义代理地址</Select.Item>
                    <Select.Item value="off">直连（不注入代理）</Select.Item>
                  </Select.Content>
                </Select.Root>
              </div>
              {proxyMode === 'custom' && (
                <div className="proxy-config-custom">
                  <input
                    type="text"
                    className="proxy-url-input"
                    placeholder="http://127.0.0.1:7897"
                    value={proxyUrl}
                    onChange={e => setProxyUrl(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') void applyProxy('custom', proxyUrl) }}
                  />
                  <Button size="1" variant="soft" loading={proxySaving} onClick={() => void applyProxy('custom', proxyUrl)}>
                    保存并生效
                  </Button>
                </div>
              )}
              <p className="proxy-config-note">
                自动为 Codex、Antigravity 等子进程注入 <code>HTTP_PROXY</code> / <code>HTTPS_PROXY</code>，下一次任务立即生效，无需重启。
                {proxyMsg && (
                  <span className={proxyMsg.error ? 'proxy-msg error' : 'proxy-msg ok'}> · {proxyMsg.text}</span>
                )}
              </p>
            </div>
            {onToggleQuotaProvider && quotaCandidates.length > 0 && (
              <div className="proxy-config-card">
                <div className="proxy-config-head">
                  <div className="proxy-config-title">
                    <Gauge size={14} />
                    <strong>状态栏额度显示</strong>
                    <span className="proxy-effective-badge">
                      {shownQuotaCount === 0 ? '全部已隐藏' : `显示 ${shownQuotaCount}/${quotaCandidates.length}`}
                    </span>
                  </div>
                </div>
                <div className="quota-pref-grid">
                  {quotaCandidates.map(p => {
                    const visible = !hiddenQuotaProviders?.[p]
                    return (
                      <label key={p} className={'quota-pref-item' + (visible ? '' : ' off')}>
                        <span className="quota-pref-label">
                          <AgentGlyph name={p} size={14} />
                          <span>{QUOTA_PROVIDER_LABELS[p]}</span>
                        </span>
                        <Switch
                          size="1"
                          checked={visible}
                          aria-label={`显示 ${QUOTA_PROVIDER_LABELS[p]} 额度`}
                          onCheckedChange={checked => onToggleQuotaProvider(p, checked)}
                        />
                      </label>
                    )
                  })}
                </div>
                <p className="proxy-config-note">
                  关闭后将不在底部状态栏和额度面板中显示，并停止后台轮询；也可在左下角「额度监控」面板中随时切换。
                </p>
              </div>
            )}
            <div className="proxy-config-card">
              <div className="proxy-config-head">
                <div className="proxy-config-title">
                  <AgentGlyph name="Claude" size={15} />
                  <strong>Claude 驾驶舱额度</strong>
                  <span className="proxy-effective-badge">{claudeStatusLabel}</span>
                </div>
                <div className="claude-quota-head-actions">
                  {claudeCfg?.configured && claudeCfg.source !== 'env' && (
                    <Button size="1" variant="ghost" color="gray" disabled={claudeBusy} onClick={() => void disconnectClaudeQuota()}>
                      断开
                    </Button>
                  )}
                  <Button
                    size="1"
                    variant="soft"
                    disabled={claudeBusy || claudeCfg?.source === 'env'}
                    onClick={() => { setClaudeEditOpen(v => !v); setClaudeMsg(null) }}
                  >
                    {claudeEditOpen ? '收起' : claudeCfg?.configured ? '修改配置' : '配置'}
                  </Button>
                </div>
              </div>
              {claudeEditOpen && (
                <div className="claude-quota-form">
                  <div className="claude-quota-fields">
                    <input
                      type="url"
                      className="proxy-url-input"
                      placeholder="驾驶舱站点地址，例如 https://baga.example.com"
                      value={claudeUrl}
                      onChange={e => setClaudeUrl(e.target.value)}
                    />
                    <div className="claude-quota-creds">
                      <input
                        type="text"
                        className="proxy-url-input"
                        placeholder="用户名"
                        autoComplete="username"
                        value={claudeUser}
                        onChange={e => setClaudeUser(e.target.value)}
                      />
                      <input
                        type="password"
                        className="proxy-url-input"
                        placeholder={canReusePassword ? '密码（留空保持不变）' : '密码'}
                        autoComplete="current-password"
                        value={claudePass}
                        onChange={e => setClaudePass(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') void saveClaudeQuota() }}
                      />
                    </div>
                  </div>
                  <div className="claude-quota-actions">
                    <Button size="1" variant="soft" loading={claudeBusy} onClick={() => void saveClaudeQuota()}>
                      保存并测试连接
                    </Button>
                  </div>
                </div>
              )}
              <p className="proxy-config-note">
                {claudeCfg?.source === 'env'
                  ? `当前由环境变量注入（${claudeCfg.baseUrl} · ${claudeCfg.username}）。`
                  : claudeCfg?.configured
                    ? `当前连接：${claudeCfg.baseUrl}（账号 ${claudeCfg.username}），凭据仅保存在本机应用目录。`
                    : '可选配置兼容的 Claude 驾驶舱站点（如 Baga）来监控 5h / 7d 窗口额度；未配置时不显示。'}
                {claudeMsg && (
                  <span className={claudeMsg.error ? 'proxy-msg error' : 'proxy-msg ok'}> · {claudeMsg.text}</span>
                )}
              </p>
            </div>
            <div className="proxy-config-card">
              <div className="proxy-config-head">
                <div className="proxy-config-title">
                  <AgentGlyph name="Volcengine" size={15} />
                  <strong>火山方舟 Coding Plan</strong>
                  <span className="proxy-effective-badge">{volcStatusLabel}</span>
                </div>
                <Button size="1" variant="soft" loading={volcBusy} onClick={() => void loginVolc()}>
                  {volcQuota?.state === 'ready' ? '重新登录' : '登录火山账号'}
                </Button>
              </div>
              <p className="proxy-config-note">
                只有已登录且开通 Coding Plan 的火山账号才会在底部状态栏显示额度；可在上方随时隐藏或恢复显示。
                {volcMsg && (
                  <span className={volcMsg.error ? 'proxy-msg error' : 'proxy-msg ok'}> · {volcMsg.text}</span>
                )}
              </p>
            </div>
            {onChangeBusySendMode && (
              <div className="proxy-config-card">
                <div className="proxy-config-head">
                  <div className="proxy-config-title">
                    <Zap size={14} />
                    <strong>忙碌时发送行为</strong>
                  </div>
                  <Select.Root
                    size="1"
                    value={busySendMode}
                    onValueChange={v => onChangeBusySendMode(v === 'interrupt' ? 'interrupt' : 'queue')}
                  >
                    <Select.Trigger className="settings-select-trigger" aria-label="忙碌时发送行为" />
                    <Select.Content position="popper" sideOffset={4} className="settings-select-content">
                      <Select.Item value="queue">默认排队发送（⌘Enter 打断）</Select.Item>
                      <Select.Item value="interrupt">默认打断发送（⌘Enter 排队）</Select.Item>
                    </Select.Content>
                  </Select.Root>
                </div>
                <p className="proxy-config-note">
                  {busySendMode === 'interrupt'
                    ? 'Agent 正在执行时按 Enter 将立即打断当前任务并发送新消息，按 ⌘Enter 改为排队发送。'
                    : 'Agent 正在执行时按 Enter 将加入待发队列自动接力，按 ⌘Enter 改为立即打断发送。'}
                </p>
              </div>
            )}
            {typography && onChangeTypography && (
              <div className="typography-card">
                <div className="typography-head">
                  <div className="typography-title">
                    <strong>字体与字号</strong>
                  </div>
                  {(typography.latinFont !== DEFAULT_TYPOGRAPHY.latinFont ||
                    typography.cjkFont !== DEFAULT_TYPOGRAPHY.cjkFont ||
                    typography.fontSize !== DEFAULT_TYPOGRAPHY.fontSize) && (
                    <button
                      type="button"
                      className="typography-reset"
                      onClick={() => onChangeTypography({ ...DEFAULT_TYPOGRAPHY })}
                    >
                      恢复默认
                    </button>
                  )}
                </div>
                <div className="typography-grid">
                  <div className="typography-field">
                    <label>中文字体</label>
                    <Select.Root
                      size="1"
                      value={typography.cjkFont}
                      onValueChange={v => onChangeTypography({ ...typography, cjkFont: v })}
                    >
                      <Select.Trigger className="settings-select-trigger" aria-label="中文字体" />
                      <Select.Content position="popper" sideOffset={4} className="settings-select-content">
                        {CJK_FONT_OPTIONS.map(opt => (
                          <Select.Item key={opt.id} value={opt.id}>{opt.label}</Select.Item>
                        ))}
                      </Select.Content>
                    </Select.Root>
                  </div>
                  <div className="typography-field">
                    <label>英文字体</label>
                    <Select.Root
                      size="1"
                      value={typography.latinFont}
                      onValueChange={v => onChangeTypography({ ...typography, latinFont: v })}
                    >
                      <Select.Trigger className="settings-select-trigger" aria-label="英文字体" />
                      <Select.Content position="popper" sideOffset={4} className="settings-select-content">
                        {LATIN_FONT_OPTIONS.map(opt => (
                          <Select.Item key={opt.id} value={opt.id}>{opt.label}</Select.Item>
                        ))}
                      </Select.Content>
                    </Select.Root>
                  </div>
                </div>
                <div className="typography-size-row">
                  <label htmlFor="typography-size-slider">字体大小</label>
                  <input
                    id="typography-size-slider"
                    type="range"
                    className="typography-slider"
                    min={MIN_FONT_SIZE}
                    max={MAX_FONT_SIZE}
                    step={1}
                    value={typography.fontSize}
                    onChange={e => onChangeTypography({ ...typography, fontSize: Number(e.target.value) })}
                  />
                  <span className="typography-size-val">{typography.fontSize}px</span>
                </div>
                <div className="typography-preview">
                  OminiHive · 中英混排预览 Codex &amp; Claude 2026
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="routes-tab">
            {!ccSwitch?.installed ? (
              <div className="cc-empty">未检测到本机 CC Switch 数据库（~/.cc-switch/cc-switch.db），当前直接跟随各 CLI 自身配置文件。</div>
            ) : (
              <>
                <Text size="2" color="gray" as="p" mt="2" mb="3">
                  读取本机 CC Switch 的供应商与模型配置；选择后在 OminiHive 中独立生效，不覆盖全局设置。
                </Text>
                <div className="route-cards">
                  {Object.entries(ccSwitch.providers).map(([ag, list]) => {
                    if (!list.length) return null
                    const pickedId = providers[ag] || ''
                    const current = list.find(p => p.isCurrent)
                    const active = list.find(p => p.id === pickedId) || current
                    const selectVal = pickedId || '__follow__'
                    return (
                      <section key={ag} className="version-card">
                        <div className="route-card-head">
                          <AgentGlyph name={ag} size={18} />
                          <strong>{agentLabel(ag)}</strong>
                          <Select.Root
                            size="1"
                            value={selectVal}
                            onValueChange={v => onProviderChange(ag, v === '__follow__' ? '' : v)}
                          >
                            <Select.Trigger className="route-select-trigger" aria-label={agentLabel(ag) + ' 供应商路由'} />
                            <Select.Content position="popper" sideOffset={4} className="route-select-content">
                              <Select.Item value="__follow__">
                                跟随 CC Switch 当前{current ? ` (${current.name})` : ''}
                              </Select.Item>
                              <Select.Separator />
                              {list.map(p => (
                                <Select.Item key={p.id} value={p.id}>
                                  {p.name}{p.isCurrent ? ' (当前)' : ''}
                                </Select.Item>
                              ))}
                            </Select.Content>
                          </Select.Root>
                        </div>
                        {active && active.models.length > 0 && (
                          <div className="cc-eco-tags">
                            {active.models.map(m => (
                              <span key={m.id + (m.role || '')} className="cc-tag">
                                {m.role ? `${m.role}: ` : ''}{m.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </section>
                    )
                  })}
                </div>

                <div className="cc-eco-box">
                  <div className="cc-eco-head">
                    <Waypoints size={13} />
                    <strong>已启用 MCP / Skills / Prompts</strong>
                    <span>MCP {ccSwitch.mcps.length} · Skills {ccSwitch.skills.length} · Prompts {ccSwitch.prompts.length}</span>
                  </div>
                  {(ccSwitch.mcps.length > 0 || ccSwitch.skills.length > 0) && (
                    <div className="cc-eco-tags">
                      {ccSwitch.mcps.map(m => <span key={m.id} className="cc-tag">MCP · {m.name}</span>)}
                      {ccSwitch.skills.map(s => <span key={s.id} className="cc-tag skill">Skill · {s.name}</span>)}
                    </div>
                  )}
                </div>
              </>
            )}
            {!ccSwitch?.providers.OhMyPi?.length && (
              <div className="cc-eco-box">
                <div className="cc-eco-head">
                  <AgentGlyph name="OhMyPi" size={13} />
                  <strong>OhMyPi 模型配置</strong>
                  <span>{ompLoading ? '正在读取…' : '本地配置'}</span>
                </div>
                {ompModels.length > 0 ? (
                  <div className="cc-eco-tags">
                    {ompModels.map(m => <span key={m.id} className="cc-tag" title={m.id}>{m.label}</span>)}
                  </div>
                ) : !ompLoading && (
                  <p className="proxy-config-note">未读取到本地模型。请在终端用 <code>omp models</code> 检查可用模型，登录后重新打开此页。</p>
                )}
              </div>
            )}
          </div>
        )}
      </Dialog.Content>
    </Dialog.Root>
  )
}
