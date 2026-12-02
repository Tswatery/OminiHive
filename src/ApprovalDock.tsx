import React, { useEffect, useState } from 'react'
import { Check, MessageCircleQuestion, ExternalLink, ShieldAlert } from 'lucide-react'
import { AgentIcon } from './AgentIcon'
import { agentColor } from './agentMeta'
import { cleanError } from './errors'
import type { PendingInteractionItem, StepInteractionOption } from './steps'

/**
 * Fixed approval & question dock perched directly above the composer so waiting agents
 * are always visible and actionable regardless of scroll position.
 */
export function ApprovalDock({
  items,
  onRespondInteraction,
  onFocusAntigravity
}: {
  items: PendingInteractionItem[]
  onRespondInteraction: (payload: {
    cascadeId: string
    trajectoryId?: string
    stepIndex: number
    payload: Record<string, unknown>
  }) => Promise<unknown>
  onFocusAntigravity: () => Promise<unknown>
}) {
  const [selectedKey, setSelectedKey] = useState('')
  const [submittingId, setSubmittingId] = useState('')
  const [submittedByKey, setSubmittedByKey] = useState<Record<string, string>>({})
  const [submitErr, setSubmitErr] = useState('')
  const [customAnswer, setCustomAnswer] = useState('')

  const active = items.find(i => i.key === selectedKey) || items[0] || null

  useEffect(() => {
    setSubmitErr('')
    setCustomAnswer('')
    setSubmittingId('')
  }, [active?.key])

  // Drop stale submitted badges once their waiting items resolve.
  useEffect(() => {
    const liveKeys = new Set(items.map(i => i.key))
    setSubmittedByKey(prev => {
      let changed = false
      const next: Record<string, string> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (liveKeys.has(k)) next[k] = v
        else changed = true
      }
      return changed ? next : prev
    })
  }, [items])

  if (!active) return null

  const { interaction } = active
  const submittedLabel = submittedByKey[active.key] || ''

  const isQuestion = interaction?.kind === 'question'
  const RequestIcon = isQuestion ? MessageCircleQuestion : ShieldAlert

  async function pickOption(opt: StepInteractionOption) {
    if (!active || submittingId) return
    setSubmittingId(opt.id)
    setSubmitErr('')
    try {
      await onRespondInteraction({
        cascadeId: interaction.cascadeId,
        trajectoryId: interaction.trajectoryId,
        stepIndex: interaction.stepIndex,
        payload: opt.payload
      })
      setSubmittedByKey(prev => ({ ...prev, [active.key]: opt.label }))
    } catch (e) {
      setSubmitErr(cleanError(e))
    } finally {
      setSubmittingId('')
    }
  }

  async function submitCustom() {
    const clean = customAnswer.trim()
    if (!active || !clean || submittingId) return
    setSubmittingId('__custom__')
    setSubmitErr('')
    try {
      await onRespondInteraction({
        cascadeId: interaction.cascadeId,
        trajectoryId: interaction.trajectoryId,
        stepIndex: interaction.stepIndex,
        payload: { answer: clean }
      })
      setSubmittedByKey(prev => ({ ...prev, [active.key]: clean }))
      setCustomAnswer('')
    } catch (e) {
      setSubmitErr(cleanError(e))
    } finally {
      setSubmittingId('')
    }
  }

  return (
    <div className="approval-dock" role="region" aria-label="等待你确认的请求">
      <div className="approval-dock-bar">
        <div className="approval-dock-who">
          <RequestIcon size={13} className="approval-dock-ico" />
          {items.length > 1 ? (
            <div className="approval-dock-tabs">
              {items.map(item => (
                <button
                  key={item.key}
                  type="button"
                  className={'approval-dock-tab' + (item.key === active.key ? ' active' : '')}
                  style={{ '--agent-color': agentColor(item.agent) } as React.CSSProperties}
                  onClick={() => setSelectedKey(item.key)}
                >
                  <AgentIcon name={item.agent} size={13} />
                  <span>{item.agent}</span>
                  {submittedByKey[item.key] ? <Check size={11} /> : <i className="approval-dock-dot" />}
                </button>
              ))}
            </div>
          ) : (
            <span className="approval-dock-single">
              <AgentIcon name={active.agent} size={13} />
              <strong>{active.agent}</strong>
              <span className="approval-dock-badge">{isQuestion ? '请回答' : '需要你确认'}</span>
            </span>
          )}
        </div>
        {(!interaction.provider || interaction.provider === 'Antigravity') && (
          <button
            type="button"
            className="step-interact-open"
            onClick={() => void onFocusAntigravity()}
            title="切换到 Antigravity 客户端"
          >
            <span>去 Antigravity</span>
            <ExternalLink size={11} />
          </button>
        )}
      </div>

      <div className="approval-dock-body">
        <div className="approval-dock-title">{interaction.title}</div>
        {interaction.target && (
          <div className="step-interact-target">{interaction.target}</div>
        )}
        {interaction.reason && (
          <div className="step-interact-reason">{interaction.reason}</div>
        )}
        {submittedLabel ? (
          <div className="step-interact-sent">
            <Check size={12} />
            <span>已选择「{submittedLabel}」，正在等待客户端继续执行…</span>
          </div>
        ) : (
          <>
            {interaction.options.length > 0 ? (
              <div className={'step-interact-opts' + (isQuestion ? ' question-options' : '')}>
                {interaction.options.map((opt, idx) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={Boolean(submittingId)}
                    title={opt.description || opt.label}
                    className={'step-interact-opt' + (opt.danger ? ' danger' : '') + (idx === 0 && !opt.danger ? ' primary' : '')}
                    onClick={() => void pickOption(opt)}
                  >
                    <span className="opt-num">{idx + 1}</span>
                    <span>{submittingId === opt.id ? '提交中…' : opt.label}</span>
                  </button>
                ))}
              </div>
            ) : (!interaction.allowCustom && (
              <div className="step-interact-opts">
                <button
                  type="button"
                  className="step-interact-opt primary"
                  onClick={() => void onFocusAntigravity()}
                >
                  <ExternalLink size={12} />
                  <span>打开 Antigravity 处理</span>
                </button>
              </div>
            ))}
            {interaction.allowCustom && (
              <div className="step-interact-custom">
                <input
                  type="text"
                  aria-label="自定义回答"
                  placeholder="输入自定义回答…"
                  value={customAnswer}
                  disabled={Boolean(submittingId)}
                  onChange={e => setCustomAnswer(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void submitCustom()
                    }
                  }}
                />
                <button
                  type="button"
                  className="step-interact-opt primary"
                  disabled={!customAnswer.trim() || Boolean(submittingId)}
                  onClick={() => void submitCustom()}
                >
                  {submittingId === '__custom__' ? '提交中…' : '发送'}
                </button>
              </div>
            )}
          </>
        )}
        {submitErr && <div className="step-interact-err" role="alert">{submitErr}</div>}
      </div>
    </div>
  )
}
