import { useCallback, useEffect, useState } from 'react'
import { Popover } from '@radix-ui/themes'
import { Eye, EyeOff, LogIn, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { AgentIcon } from './AgentIcon'
import { Tip } from './Tip'
import {
  effectiveBucket,
  filterActiveQuotaProviders,
  formatAgo,
  formatResetAt,
  formatResetIn,
  planLabel,
  QUOTA_PROVIDER_LABELS,
  QUOTA_PROVIDERS,
  tightestBucket,
  type ProviderQuota,
  type QuotaBucket,
  type QuotaProvider
} from './usageFormat'

type Mode = 'remaining' | 'used'
type Provider = QuotaProvider
const OPTIONAL_PROVIDERS = new Set<Provider>(['Claude', 'Volcengine'])
const POLL_MS = 5 * 60 * 1000

const rawValue = (b: QuotaBucket, mode: Mode) =>
  Math.max(0, Math.min(100, mode === 'remaining' ? 100 - b.usedPercent : b.usedPercent))

export function formatPct(b: QuotaBucket, mode: Mode, compact = false): string {
  const v = rawValue(b, mode)
  if (v <= 0) return '0'
  if (v >= 100) return '100'
  if (v > 0 && v < 1) return v.toFixed(2).replace(/0$/, '')
  if (v > 99 && v < 100) return v.toFixed(2).replace(/0$/, '')
  if (!compact && b.precise) return (Math.round(v * 10) / 10).toFixed(1)
  if (!compact && Math.round(v * 10) % 10 !== 0) return (Math.round(v * 10) / 10).toFixed(1)
  return String(Math.round(v))
}

const tone = (b?: QuotaBucket) =>
  !b ? 'ok' : b.usedPercent >= 90 ? 'critical' : b.usedPercent >= 70 ? 'warn' : 'ok'

const bucketName = (group: string, b: QuotaBucket) => [group, b.label].filter(Boolean).join(' · ')

function fmtSidePct(v: number, precise?: boolean): string {
  const clamped = Math.max(0, Math.min(100, v))
  if (clamped <= 0) return '0'
  if (clamped >= 100) return '100'
  return precise ? clamped.toFixed(1) : String(Math.round(clamped * 10) / 10)
}

function windowTooltip(providerName: string, group: string, b: QuotaBucket): string {
  const usedStr = fmtSidePct(b.usedPercent, b.precise)
  const remStr = fmtSidePct(100 - b.usedPercent, b.precise)
  const parts = [
    `${providerName} · ${bucketName(group, b) || '默认窗口'}`,
    `已用 ${usedStr}% / 剩余 ${remStr}%`
  ]
  if (b.resetsAt) {
    parts.push(`重置时间 ${formatResetAt(b.resetsAt, true)}（${formatResetIn(b.resetsAt)}后）`)
  } else if (b.resetPassed) {
    parts.push('上周期已重置，下次调用后开始新周期计时')
  }
  return parts.join(' · ')
}

function Meter({ bucket, mode, label, mini = false }: {
  bucket: QuotaBucket
  mode: Mode
  label: string
  mini?: boolean
}) {
  const val = rawValue(bucket, mode)
  return (
    <progress
      className={(mini ? 'quota-mini-progress ' : 'qp-progress ') + tone(bucket)}
      max={100}
      value={val}
      aria-label={label}
    />
  )
}

function normalizeGroupMeta(g: ProviderQuota['groups'][number]): { label: string; online?: boolean } {
  const raw = String(g.name || '').trim()
  if (typeof g.online === 'boolean') {
    return { label: raw.replace(/（(?:在线|离线)）$/, '').trim(), online: g.online }
  }
  if (raw.endsWith('（在线）')) return { label: raw.slice(0, -4).trim(), online: true }
  if (raw.endsWith('（离线）')) return { label: raw.slice(0, -4).trim(), online: false }
  return { label: raw }
}

function ProviderCard({ q, mode, loading, onLogin, onHide }: {
  q: ProviderQuota
  mode: Mode
  loading: boolean
  onLogin?: () => void
  onHide?: () => void
}) {
  const displayName = QUOTA_PROVIDER_LABELS[q.provider] || q.provider
  const modeLabel = mode === 'remaining' ? '剩余' : '已用'
  const now = Date.now()
  const preparedGroups = q.state === 'ready'
    ? q.groups
        .map(g => {
          const meta = normalizeGroupMeta(g)
          const buckets = [...g.buckets]
            .sort((a, b) => (a.minutes || 0) - (b.minutes || 0))
            .map(raw => effectiveBucket(raw, now))
          return { ...meta, buckets }
        })
        .filter(g => g.buckets.length > 0)
    : []

  const useSectionGroups =
    preparedGroups.length > 1 &&
    preparedGroups.some(g => typeof g.online === 'boolean' || g.label.length > 12)

  const allRows = preparedGroups.flatMap(g => g.buckets.map(b => ({ group: g.label, b })))

  const hasCockpitMeta = Boolean(q.cockpit) || (Boolean(q.account) && typeof q.online === 'boolean')
  const cockpitSummary = q.cockpit
    ? `驾驶舱 ${q.cockpit}${q.account ? ` / ${q.account}` : ''}`
    : (q.account || '')
  const badgeText = !hasCockpitMeta && q.plan ? planLabel(q.plan) : ''

  const renderBucketRow = (groupLabel: string, b: QuotaBucket, compactName: boolean) => {
    const pct = formatPct(b, mode, false)
    const name = compactName ? (b.label || '默认') : (bucketName(groupLabel, b) || '默认')
    const resetClock = b.resetsAt ? formatResetAt(b.resetsAt, false) : (b.resetPassed ? '已重置' : '—')
    return (
      <div
        className="qp-win-row"
        key={groupLabel + ':' + b.id}
        title={windowTooltip(displayName, groupLabel, b)}
      >
        <span className="qp-win-name">{name}</span>
        <Meter bucket={b} mode={mode} label={`${displayName} ${name} ${modeLabel} ${pct}%`} />
        <b className={'qp-win-pct ' + tone(b)}>{pct}%</b>
        <span className={'qp-win-reset' + (b.resetPassed && !b.resetsAt ? ' reset-done' : '')}>{resetClock}</span>
      </div>
    )
  }

  return (
    <section className="qp-card" aria-label={displayName + ' 使用量'}>
      <div className="qp-card-head">
        <span className="qp-icon"><AgentIcon name={q.provider} size={14} /></span>
        <strong className="qp-provider-name">{displayName}</strong>
        {hasCockpitMeta ? (
          <span className="qp-cockpit-meta" title={cockpitSummary}>
            <span>{cockpitSummary}</span>
            {typeof q.online === 'boolean' && (
              <span className={'qp-online-pill ' + (q.online ? 'on' : 'off')}>
                <i aria-hidden="true" />
                {q.online ? '在线' : '离线'}
              </span>
            )}
          </span>
        ) : (
          badgeText && <span className="qp-plan">{badgeText}</span>
        )}
        {q.stale && <span className="qp-stale-badge" title={q.message || '上次刷新失败'}>待更新</span>}
        <span className="qp-flex" />
        {loading && <RefreshCw size={11} className="spin qp-loading" aria-hidden="true" />}
        {onHide && (
          <Tip content={`隐藏 ${displayName} 额度`}>
            <button
              type="button"
              className="qp-card-hide"
              aria-label={`隐藏 ${displayName} 额度`}
              onClick={onHide}
            >
              <EyeOff size={11.5} aria-hidden="true" />
            </button>
          </Tip>
        )}
      </div>

      {q.state === 'ready' && allRows.length > 0 ? (
        <>
        {useSectionGroups ? (
          <div className="qp-group-list">
            {preparedGroups.map((g, idx) => (
              <div className="qp-group-block" key={g.label + ':' + idx}>
                {g.label && (
                  <div className="qp-group-head">
                    <span className="qp-group-name" title={g.label}>{g.label}</span>
                    {typeof g.online === 'boolean' && (
                      <span className={'qp-online-pill ' + (g.online ? 'on' : 'off')}>
                        <i aria-hidden="true" />
                        {g.online ? '在线' : '离线'}
                      </span>
                    )}
                  </div>
                )}
                <div className="qp-rows">
                  {g.buckets.map(b => renderBucketRow(g.label, b, true))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="qp-rows">
            {allRows.map(({ group, b }) => renderBucketRow(group, b, false))}
          </div>
        )}
        {q.stale && (
          <div className="qp-stale-note" role="status">
            <span>{q.message || '上次刷新失败，正在显示旧读数。'}</span>
            {onLogin && (
              <button type="button" className="qp-login-btn" disabled={loading} onClick={onLogin}>
                <LogIn size={11} aria-hidden="true" />
                <span>{loading ? '等待授权…' : '重新登录'}</span>
              </button>
            )}
          </div>
        )}
        </>
      ) : (
        <div className="qp-empty-line">
          <span>{loading && q.state === 'login' ? '请在浏览器完成授权…' : (q.message || '暂时无法获取额度')}</span>
          {q.state === 'login' && onLogin && (
            <button type="button" className="qp-login-btn" disabled={loading} onClick={onLogin}>
              <LogIn size={11} aria-hidden="true" />
              <span>{loading ? '等待授权…' : '登录火山账号'}</span>
            </button>
          )}
        </div>
      )}
    </section>
  )
}

/** Compact scalable bottom status-bar pills + explicit multi-window usage popover. */
export function AgentQuota({
  enabled,
  hidden = {},
  onToggleProvider,
  onShowAllProviders,
  variant = 'statusbar'
}: {
  enabled: Partial<Record<Provider, boolean>>
  hidden?: Partial<Record<Provider, boolean>>
  onToggleProvider?: (provider: Provider, visible: boolean) => void
  onShowAllProviders?: () => void
  variant?: 'sidebar' | 'statusbar'
}) {
  const [quotas, setQuotas] = useState<Partial<Record<Provider, ProviderQuota>>>({})
  const [loading, setLoading] = useState<Partial<Record<Provider, boolean>>>({})
  const [open, setOpen] = useState(false)
  const [showFilter, setShowFilter] = useState(false)
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('quotaMode') === 'used' ? 'used' : 'remaining'))
  const [, tick] = useState(0)

  const modeLabel = mode === 'remaining' ? '剩余' : '已用'
  const availableProviders = QUOTA_PROVIDERS.filter(p => enabled[p])
  const providers = filterActiveQuotaProviders(enabled, hidden)
  const hiddenProviders = availableProviders.filter(p => Boolean(hidden[p]))
  const providerKey = providers.join(',')

  const load = useCallback((force: boolean) => {
    for (const p of providerKey.split(',').filter(Boolean) as Provider[]) {
      setLoading(prev => ({ ...prev, [p]: true }))
      window.hive.agentQuota(force, p)
        .then(q => setQuotas(prev => ({ ...prev, [p]: q })))
        .catch(() => {})
        .finally(() => setLoading(prev => ({ ...prev, [p]: false })))
    }
  }, [providerKey])

  const handleVolcLogin = useCallback(() => {
    setLoading(prev => ({ ...prev, Volcengine: true }))
    window.hive.volcLogin()
      .then(() => window.hive.agentQuota(true, 'Volcengine'))
      .then(q => setQuotas(prev => ({ ...prev, Volcengine: q })))
      .catch(() => {})
      .finally(() => setLoading(prev => ({ ...prev, Volcengine: false })))
  }, [])

  useEffect(() => {
    if (!providerKey) return
    let alive = true
    window.hive.agentQuotaCached().then(list => {
      if (!alive) return
      setQuotas(prev => {
        const next = { ...prev }
        for (const q of list) if (!next[q.provider]) next[q.provider] = q
        return next
      })
    }).catch(() => {})
    load(false)
    const poll = window.setInterval(() => load(false), POLL_MS)
    const clock = window.setInterval(() => tick(n => n + 1), 60000)
    return () => { alive = false; window.clearInterval(poll); window.clearInterval(clock) }
  }, [load, providerKey])

  // Settings can finish a Volcano login while the popover/status bar is already mounted.
  useEffect(() => {
    const refresh = () => load(true)
    window.addEventListener('ominihive:quota-refresh', refresh)
    return () => window.removeEventListener('ominihive:quota-refresh', refresh)
  }, [load])

  useEffect(() => { localStorage.setItem('quotaMode', mode) }, [mode])

  const visibleProviders = providers.filter(p => {
    const q = quotas[p]
    // Never advertise Volcano before its account is checked; everyone else gets a skeleton.
    if (!q) return p !== 'Volcengine'
    if (OPTIONAL_PROVIDERS.has(p) && q.state === 'unavailable') return false
    return true
  })

  if (!availableProviders.length) return null
  const anyLoading = providers.some(p => loading[p])
  const newest = Math.max(0, ...providers.map(p => quotas[p]?.updatedAt || 0))
  const credits = !hidden.Codex && quotas.Codex?.state === 'ready' ? quotas.Codex.resetCredits || 0 : 0
  // Optional providers stay dark until their state is known: a never-connected Volcano account
  // must not flash a login pill on every launch.
  const pillProviders = visibleProviders.filter(p => quotas[p] || !OPTIONAL_PROVIDERS.has(p))
  const filterExpanded = showFilter || providers.length === 0

  return (
    <div className={'quota-bar' + (variant === 'statusbar' ? ' statusbar' : '')}>
      <Popover.Root
        open={open}
        onOpenChange={next => {
          setOpen(next)
          if (next) load(false)
          else setShowFilter(false)
        }}
      >
        <Popover.Trigger>
          <button type="button" className="quota-bar-btn" aria-label="查看套餐与 Agent 额度">
            {providers.length === 0 ? (
              <>
                <span className="quota-bar-label">额度</span>
                <span className="quota-bar-empty">已隐藏</span>
              </>
            ) : (
              <>
                <span className="quota-bar-label">{modeLabel}</span>
                {pillProviders.length > 0 ? (
                  <span className="quota-pill-list">
                    {pillProviders.map(p => {
                      const q = quotas[p]
                      const tight = q?.state === 'ready' ? tightestBucket(q) : null
                      const pName = QUOTA_PROVIDER_LABELS[p] || p
                      const allSummary = q?.state === 'ready'
                        ? q.groups.flatMap(g => g.buckets.map(b => windowTooltip(pName, g.name, b))).join('\n')
                        : `${pName} · ${q?.message || '读取中…'}`
                      const pctCompact = tight ? formatPct(tight.bucket, mode, true) : ''
                      const pillTone = tight ? tone(tight.bucket) : 'muted'
                      const stale = Boolean(q?.stale)

                      return (
                        <span
                          key={p}
                          className={'quota-bar-item ' + pillTone + (stale ? ' stale' : '')}
                          title={stale ? `数据待更新${q?.message ? '：' + q.message : ''}\n${allSummary}` : allSummary}
                        >
                          <AgentIcon name={p} size={12} />
                          {tight ? (
                            <>
                              {variant === 'statusbar' && (
                                <Meter
                                  bucket={tight.bucket}
                                  mode={mode}
                                  label={`${pName} ${modeLabel} ${pctCompact}%`}
                                  mini
                                />
                              )}
                              <b>{pctCompact}%</b>
                              {stale && <span className="quota-stale-dot" aria-label="数据待更新" title={q?.message || '数据待更新'} />}
                            </>
                          ) : (
                            <b>{q ? (q.state === 'login' ? '登录' : '—') : '…'}</b>
                          )}
                        </span>
                      )
                    })}
                  </span>
                ) : (
                  <span className="quota-bar-empty">{anyLoading ? '读取中…' : '管理显示'}</span>
                )}
              </>
            )}
          </button>
        </Popover.Trigger>
        <Popover.Content side="top" align="start" sideOffset={8} className="qp">
          <div className="qp-head">
            <strong>额度监控</strong>
            <Tip content="立即刷新">
              <button
                type="button"
                className="qp-icon-btn"
                aria-label="刷新额度"
                disabled={anyLoading || !providers.length}
                onClick={() => load(true)}
              >
                <RefreshCw size={12} className={anyLoading ? 'spin' : ''} />
              </button>
            </Tip>
            <span className="qp-flex" />
            {onToggleProvider && (
              <Tip content="选择显示的额度来源">
                <button
                  type="button"
                  className={'qp-icon-btn qp-filter-btn' + (filterExpanded ? ' active' : '') + (hiddenProviders.length > 0 ? ' has-hidden' : '')}
                  aria-label="选择显示的额度来源"
                  aria-expanded={filterExpanded}
                  onClick={() => setShowFilter(v => !v)}
                >
                  <SlidersHorizontal size={12} />
                </button>
              </Tip>
            )}
            <div className="qp-seg" role="tablist" aria-label="额度显示方式">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'remaining'}
                className={mode === 'remaining' ? 'on' : ''}
                onClick={() => setMode('remaining')}
              >
                剩余
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'used'}
                className={mode === 'used' ? 'on' : ''}
                onClick={() => setMode('used')}
              >
                已用
              </button>
            </div>
          </div>
          {onToggleProvider && filterExpanded && (
            <div className="qp-filter-bar" aria-label="显示的额度来源">
              <div className="qp-filter-head">
                <span>显示的额度来源</span>
                {hiddenProviders.length > 0 && onShowAllProviders && (
                  <button type="button" className="qp-filter-reset" onClick={onShowAllProviders}>
                    全部显示
                  </button>
                )}
              </div>
              <div className="qp-filter-chips">
                {availableProviders.map(p => {
                  const on = !hidden[p]
                  return (
                    <button
                      key={p}
                      type="button"
                      className={'qp-filter-chip' + (on ? ' on' : '')}
                      aria-pressed={on}
                      onClick={() => onToggleProvider(p, !on)}
                    >
                      <AgentIcon name={p} size={13} />
                      <span>{QUOTA_PROVIDER_LABELS[p]}</span>
                      {on ? (
                        <Eye size={11} className="qp-filter-state" aria-hidden="true" />
                      ) : (
                        <EyeOff size={11} className="qp-filter-state" aria-hidden="true" />
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          <div className="qp-list">
            {providers.length === 0 ? (
              <div className="qp-all-hidden">已隐藏全部额度来源，点击上方标签可重新开启。</div>
            ) : visibleProviders.length === 0 ? (
              <div className="qp-all-hidden">当前已选来源暂无可展示的额度数据。</div>
            ) : (
              visibleProviders.map(p => quotas[p] ? (
                <ProviderCard
                  key={p}
                  q={quotas[p]!}
                  mode={mode}
                  loading={!!loading[p]}
                  onLogin={p === 'Volcengine' ? handleVolcLogin : undefined}
                  onHide={onToggleProvider ? () => onToggleProvider(p, false) : undefined}
                />
              ) : (
                <div key={p} className="qp-card qp-skeleton">
                  <div className="qp-card-head">
                    <span className="qp-icon"><AgentIcon name={p} size={14} /></span>
                    <strong className="qp-provider-name">{QUOTA_PROVIDER_LABELS[p]}</strong>
                    <span className="qp-sub">读取中…</span>
                    <span className="qp-flex" />
                    {onToggleProvider && (
                      <Tip content={`隐藏 ${QUOTA_PROVIDER_LABELS[p]} 额度`}>
                        <button
                          type="button"
                          className="qp-card-hide"
                          aria-label={`隐藏 ${QUOTA_PROVIDER_LABELS[p]} 额度`}
                          onClick={() => onToggleProvider(p, false)}
                        >
                          <EyeOff size={11.5} aria-hidden="true" />
                        </button>
                      </Tip>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="qp-foot">
            <span>{providers.length === 0 ? '已暂停轮询' : (newest ? '更新于 ' + formatAgo(newest) : '读取中…')}</span>
            <span className="qp-foot-right">
              {credits > 0 && <span>Codex 可重置限额 {credits} 次</span>}
              {hiddenProviders.length > 0 && onToggleProvider && (
                <button
                  type="button"
                  className="qp-hidden-btn"
                  onClick={() => setShowFilter(v => !v)}
                >
                  已隐藏 {hiddenProviders.length} 项
                </button>
              )}
            </span>
          </div>
        </Popover.Content>
      </Popover.Root>
      {providers.length > 0 && (
        <Tip content="刷新额度">
          <button type="button" className="quota-icon-btn" aria-label="刷新额度" disabled={anyLoading} onClick={() => load(true)}>
            <RefreshCw size={11} className={anyLoading ? 'spin' : ''} />
          </button>
        </Tip>
      )}
    </div>
  )
}
