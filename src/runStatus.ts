/** Keep in sync with steps.ts `formatDuration`; duplicated so this module stays node:test-friendly. */
function formatElapsed(ms: number): string {
  if (!ms || ms < 0) return '0s'
  const s = ms / 1000
  if (s < 60) return s.toFixed(1) + 's'
  const m = Math.floor(s / 60)
  const rem = Math.round(s % 60)
  return `${m}m ${rem}s`
}

/** A harness has produced no observable event for this long before the UI calls it "quiet". */
export const RUN_QUIET_MS = 3 * 60 * 1000

export type RunProgress = {
  /** Latest native phase reported by the harness (thinking, streaming, tool_args, tool, retry, …). */
  phase?: string
  /** Short human label for the latest phase. */
  label?: string
  /** Longer explanation, used as the status tooltip. */
  detail?: string
  /** True only when the harness explicitly reported a retry/disconnect/timeout error. */
  alert?: boolean
  at?: number
}

export type RunStatusView = {
  kind: 'waiting' | 'alert' | 'quiet' | 'running'
  label: string
  title?: string
}

function pillText(text: string, max = 48): string {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

/** Whether no observable progress has arrived for long enough to stop calling it active. */
export function isRunQuiet(lastActivityAt?: number, startedAt?: number, now: number = Date.now(), quietMs = RUN_QUIET_MS): boolean {
  const ref = lastActivityAt || startedAt || 0
  return ref > 0 && now - ref >= quietMs
}

/**
 * Turn timing + the last native progress phase into a status pill. Silence is reported as
 * "waiting" rather than "stuck": most harnesses only surface events at step boundaries, so
 * an empty stream for a few minutes does not prove the model or process failed.
 */
export function resolveRunStatus(input: {
  startTime: number
  lastActivityAt?: number
  hasWaiting: boolean
  progress?: RunProgress
  now: number
  quietMs?: number
}): RunStatusView {
  const { startTime, lastActivityAt, hasWaiting, progress, now, quietMs = RUN_QUIET_MS } = input
  const total = formatElapsed(Math.max(0, now - startTime))
  if (hasWaiting) return { kind: 'waiting', label: `等待确认 · ${total}` }

  if (progress?.alert) {
    const label = pillText(progress.label || '连接异常', 28)
    return {
      kind: 'alert',
      label: `${label || '连接异常'} · ${total}`,
      title: progress.detail || progress.label || 'Agent 客户端报告连接异常'
    }
  }

  const ref = lastActivityAt || startTime
  const idleMs = Math.max(0, now - ref)
  const phase = String(progress?.phase || '')
  if (idleMs >= quietMs) {
    const idleMin = Math.max(1, Math.floor(idleMs / 60000))
    const waitLabel = phase === 'tool' ? '等待工具返回' : phase === 'tool_args' ? '等待工具参数' : '等待模型返回'
    const last = progress?.label ? `最后确认的状态是「${progress.label}」。` : ''
    return {
      kind: 'quiet',
      label: `${waitLabel} · ${idleMin}m 无新事件`,
      title: `总耗时 ${total}，已连续 ${idleMin} 分钟未收到新的 CLI 事件。${last}这不等于卡住：部分 Agent 的推理要到本步结束才写入会话文件，OminiHive 看不到逐个 token。`
    }
  }

  const label = pillText(progress?.label || '')
  if (label) return { kind: 'running', label: `${label} · ${total}`, title: progress?.detail || undefined }
  return { kind: 'running', label: `执行中 · ${total}` }
}
