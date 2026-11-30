import { useCallback, useEffect, useState } from 'react'
import { Popover } from '@radix-ui/themes'
import { ChevronDown, LogIn, RefreshCw } from 'lucide-react'
import { AgentIcon } from './AgentIcon'
import { Tip } from './Tip'
import { formatAgo, formatResetCompact, formatResetIn, planLabel, tightestBucket, type ProviderQuota, type QuotaBucket } from './usageFormat'

type Mode = 'remaining' | 'used'
type Provider = ProviderQuota['provider']
const PROVIDERS: Provider[] = ['Codex', 'Antigravity', 'Volcengine']
const POLL_MS = 5 * 60 * 1000

const PROVIDER_DISPLAY_NAME: Record<Provider, string> = {
  Codex: 'Codex',
  Antigravity: 'Antigravity',
  Volcengine: '火山方舟'
}

const rawValue = (b: QuotaBucket, mode: Mode) => (mode === 'remaining' ? 100 - b.usedPercent : b.usedPercent)
const shownCompact = (b: QuotaBucket, mode: Mode) => Math.round(rawValue(b, mode))
function shownPrecise(b: QuotaBucket, mode: Mode): string {
  const v = Math.max(0, Math.min(100, rawValue(b, mode)))
  if (v > 0 && v < 1) return v.toFixed(2).replace(/0$/, '')
  if (v > 99 && v < 100) return v.toFixed(2).replace(/0$/, '')
  return String(Math.round(v))
}

const tone = (b?: QuotaBucket) => (!b ? 'ok' : b.usedPercent >= 90 ? 'critical' : b.usedPercent >= 70 ? 'warn' : 'ok')
const bucketName = (group: string, b: QuotaBucket) => [group, b.label].filter(Boolean).join(' · ')

function Bar({ bucket, mode, thin = false }: { bucket: QuotaBucket; mode: Mode; thin?: boolean }) {
  return (
    <div className={'qp-bar ' + tone(bucket) + (thin ? ' thin' : '')}>
      <i style={{ width: Math.max(2, shownCompact(bucket, mode)) + '%' }} />
    </div>
  )
}

function ProviderCard({ q, mode, expanded, onToggle, loading, onLogin }: {
  q: ProviderQuota
  mode: Mode
  expanded: boolean
  onToggle: () => void
  loading: boolean
  onLogin?: () => void
}) {
  const tight = tightestBucket(q)
  const rest = q.groups.flatMap(g => g.buckets.map(b => ({ group: g.name, b }))).filter(x => x.b !== tight?.bucket)
  const canExpand = q.state === 'ready' && rest.length > 0
  const displayName = PROVIDER_DISPLAY_NAME[q.provider] || q.provider
  return (
    <div className={'qp-card' + (expanded ? ' open' : '')}>
      <div className="qp-card-main-wrap">
        <button type="button" className="qp-card-main" onClick={canExpand ? onToggle : undefined} aria-expanded={canExpand ? expanded : undefined}>
          <span className="qp-icon"><AgentIcon name={q.provider} size={17} /></span>
          <span className="qp-body">
            <span className="qp-title">
              <strong>{displayName}</strong>
              {q.plan && <span className="qp-plan">{planLabel(q.plan)}</span>}
              {loading && <RefreshCw size={11} className="spin qp-loading" />}
            </span>
            {q.state === 'ready' && tight ? (
              <>
                <Bar bucket={tight.bucket} mode={mode} />
                <span className="qp-sub">
                  {bucketName(tight.group, tight.bucket)}
                  {tight.bucket.resetsAt ? ` · ${formatResetIn(tight.bucket.resetsAt)}后重置` : ''}
                </span>
              </>
            ) : (
              <span className="qp-sub">
                {loading && q.state === 'login' ? '请在浏览器完成授权…' : (q.message || '暂时无法获取额度')}
              </span>
            )}
          </span>
          {q.state === 'ready' && tight && (
            <span className={'qp-pct ' + tone(tight.bucket)}>{shownPrecise(tight.bucket, mode)}<small>%</small></span>
          )}
          {canExpand && <ChevronDown size={14} className="qp-caret" />}
        </button>
        {q.state === 'login' && onLogin && (
          <div className="qp-login-row">
            <button type="button" className="qp-login-btn" disabled={loading} onClick={onLogin}>
              <LogIn size={12} />
              <span>{loading ? '正在等待浏览器授权…' : '登录火山账号'}</span>
            </button>
          </div>
        )}
      </div>
      {expanded && canExpand && (
        <div className="qp-more">
          {rest.map(({ group, b }) => (
            <div className="qp-more-row" key={group + b.id}>
              <div className="qp-more-line">
                <span>{bucketName(group, b)}</span>
                <span className="qp-more-reset">{b.resetsAt ? formatResetIn(b.resetsAt) + '后重置' : ''}</span>
                <b>{shownPrecise(b, mode)}%</b>
              </div>
              <Bar bucket={b} mode={mode} thin />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Bottom status bar (or sidebar) quota strip with thin progress bars; click for the detailed popover. */
export function AgentQuota({
  enabled,
  variant = 'statusbar'
}: {
  enabled: Partial<Record<Provider, boolean>>
  variant?: 'sidebar' | 'statusbar'
}) {
  const [quotas, setQuotas] = useState<Partial<Record<Provider, ProviderQuota>>>({})
  const [loading, setLoading] = useState<Partial<Record<Provider, boolean>>>({})
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<Provider | ''>('')
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('quotaMode') === 'used' ? 'used' : 'remaining'))
  const [, tick] = useState(0)

  const providers = PROVIDERS.filter(p => enabled[p])
  const providerKey = providers.join(',')

  const load = useCallback((force: boolean) => {
    // Each provider lands on its own: Codex answers in ~2s, agy/arkcli settle independently.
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
    // Countdowns are minute-precise; re-render so they keep moving.
    const clock = window.setInterval(() => tick(n => n + 1), 60000)
    return () => { alive = false; window.clearInterval(poll); window.clearInterval(clock) }
  }, [load])

  useEffect(() => { localStorage.setItem('quotaMode', mode) }, [mode])

  // Hide optional plan providers (e.g. Volcengine when user has no active Coding Plan) from the compact strip,
  // while keeping them inspectable inside the popover if needed or ready/login.
  const stripProviders = providers.filter(p => {
    const q = quotas[p]
    if (p === 'Volcengine' && q && q.state === 'unavailable') return false
    return true
  })

  if (!providers.length) return null
  const anyLoading = providers.some(p => loading[p])
  const newest = Math.max(0, ...providers.map(p => quotas[p]?.updatedAt || 0))
  const credits = quotas.Codex?.state === 'ready' ? quotas.Codex.resetCredits || 0 : 0

  return (
    <div className={'quota-bar' + (variant === 'statusbar' ? ' statusbar' : '')}>
      <Popover.Root open={open} onOpenChange={next => { setOpen(next); if (next) load(false) }}>
        <Popover.Trigger>
          <button type="button" className="quota-bar-btn" aria-label="查看套餐与 Agent 额度">
            {variant !== 'statusbar' && <span className="quota-bar-label">{mode === 'remaining' ? '剩余' : '已用'}</span>}
            {(stripProviders.length ? stripProviders : providers.slice(0, 1)).map(p => {
              const q = quotas[p]
              const tight = q?.state === 'ready' ? tightestBucket(q) : null
              const allBuckets = q?.state === 'ready'
                ? q.groups.flatMap(g => g.buckets)
                : []
              const summaryBuckets = allBuckets.length > 0 ? allBuckets.slice(0, 2) : (tight ? [tight.bucket] : [])
              const primaryBucket = tight?.bucket || summaryBuckets[0]
              const barPct = primaryBucket ? Math.max(2, shownCompact(primaryBucket, mode)) : 0
              return (
                <span key={p} className={'quota-bar-item ' + (primaryBucket ? tone(primaryBucket) : 'muted')} title={PROVIDER_DISPLAY_NAME[p]}>
                  <AgentIcon name={p} size={12} />
                  {variant === 'statusbar' && primaryBucket && (
                    <span className={'quota-mini-track ' + tone(primaryBucket)} aria-hidden="true">
                      <i style={{ width: barPct + '%' }} />
                    </span>
                  )}
                  {summaryBuckets.length > 0 ? (
                    <span className="quota-bar-windows">
                      {summaryBuckets.map((b, idx) => (
                        <span key={b.id || idx} className="quota-bar-win">
                          {idx > 0 && <span className="quota-bar-sep">·</span>}
                          <b>{shownCompact(b, mode)}%</b>
                          {b.resetsAt ? <span className="quota-bar-reset">{formatResetCompact(b.resetsAt)}</span> : null}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <b>{q ? (q.state === 'login' ? '登录' : '—') : '…'}</b>
                  )}
                </span>
              )
            })}
          </button>
        </Popover.Trigger>
        <Popover.Content side="top" align="start" sideOffset={10} className="qp">
          <div className="qp-head">
            <strong>使用量</strong>
            <Tip content="刷新额度">
              <button type="button" className="qp-icon-btn" aria-label="刷新额度" disabled={anyLoading} onClick={() => load(true)}>
                <RefreshCw size={13} className={anyLoading ? 'spin' : ''} />
              </button>
            </Tip>
            <span className="qp-flex" />
            <div className="qp-seg" role="tablist" aria-label="显示方式">
              <button type="button" role="tab" aria-selected={mode === 'remaining'} className={mode === 'remaining' ? 'on' : ''} onClick={() => setMode('remaining')}>剩余</button>
              <button type="button" role="tab" aria-selected={mode === 'used'} className={mode === 'used' ? 'on' : ''} onClick={() => setMode('used')}>已用</button>
            </div>
          </div>
          <div className="qp-list">
            {providers
              .filter(p => !(p === 'Volcengine' && quotas[p]?.state === 'unavailable'))
              .map(p => quotas[p] ? (
                <ProviderCard
                  key={p}
                  q={quotas[p]!}
                  mode={mode}
                  loading={!!loading[p]}
                  expanded={expanded === p}
                  onToggle={() => setExpanded(e => (e === p ? '' : p))}
                  onLogin={p === 'Volcengine' ? handleVolcLogin : undefined}
                />
              ) : (
                <div key={p} className="qp-card qp-skeleton">
                  <span className="qp-icon"><AgentIcon name={p} size={17} /></span>
                  <span className="qp-body"><strong>{PROVIDER_DISPLAY_NAME[p]}</strong><span className="qp-sub">正在读取额度…</span></span>
                </div>
              ))}
          </div>
          <div className="qp-foot">
            <span>{newest ? '更新于 ' + formatAgo(newest) : '读取中…'}</span>
            {credits > 0 && <span>Codex 可重置限额 {credits} 次</span>}
          </div>
        </Popover.Content>
      </Popover.Root>
      <Tip content="刷新额度">
        <button type="button" className="quota-icon-btn" aria-label="刷新额度" disabled={anyLoading} onClick={() => load(true)}>
          <RefreshCw size={12} className={anyLoading ? 'spin' : ''} />
        </button>
      </Tip>
    </div>
  )
}
