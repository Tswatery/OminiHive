import test from 'node:test'
import assert from 'node:assert/strict'

test('run status reports quiet waits, native phases, and explicit alerts separately', async () => {
  const { resolveRunStatus, isRunQuiet } = await import('../src/runStatus.ts')

  // Kimi-style silence: no observable CLI event for four minutes is a wait, not a failure.
  const quiet = resolveRunStatus({
    startTime: 1000,
    lastActivityAt: 1000,
    hasWaiting: false,
    now: 1000 + 4 * 60 * 1000
  })
  assert.equal(quiet.kind, 'quiet')
  assert.equal(quiet.label, '等待模型返回 · 4m 无新事件')
  assert.match(quiet.title, /这不等于卡住/)
  assert.equal(isRunQuiet(1000, 1000, 1000 + 4 * 60 * 1000), true)
  assert.equal(isRunQuiet(1000, 1000, 1000 + 2 * 60 * 1000), false)

  // Claude's partial_json keeps the job active even though the tool input is not rendered yet.
  const toolArgs = resolveRunStatus({
    startTime: 1000,
    lastActivityAt: 1000 + 59_000,
    hasWaiting: false,
    now: 1000 + 60_000,
    progress: { phase: 'tool_args', label: '正在生成工具参数' }
  })
  assert.equal(toolArgs.kind, 'running')
  assert.equal(toolArgs.label, '正在生成工具参数 · 1m 0s')

  // An explicit retry/error from the harness is the only state rendered as an alert.
  const alert = resolveRunStatus({
    startTime: 1000,
    lastActivityAt: 1000 + 30_000,
    hasWaiting: false,
    now: 1000 + 60_000,
    progress: {
      phase: 'retry',
      label: 'API 报错重试中 (1/5) · 429 触发限流',
      detail: '将在 2.0s 后自动重试',
      alert: true
    }
  })
  assert.equal(alert.kind, 'alert')
  assert.equal(alert.label, 'API 报错重试中 (1/5) · 429 触发限流 · 1m 0s')
  assert.equal(alert.title, '将在 2.0s 后自动重试')

  // Permission prompts still win over every progress label.
  const waiting = resolveRunStatus({
    startTime: 1000,
    lastActivityAt: 1000,
    hasWaiting: true,
    now: 1000 + 4 * 60 * 1000,
    progress: { phase: 'retry', label: 'API 重试中', alert: true }
  })
  assert.equal(waiting.kind, 'waiting')
  assert.equal(waiting.label, '等待确认 · 4m 0s')
})

test('run progress values are sanitized before reaching the running-job tree', async () => {
  const { normalizeRunProgress } = await import('../desktop/run-progress.mjs')

  assert.deepEqual(
    normalizeRunProgress({ phase: ' tool_args ', label: ' 正在生成工具参数 ', detail: ' x ', alert: true }, 123),
    { phase: 'tool_args', label: '正在生成工具参数', detail: 'x', alert: true, at: 123 }
  )
  assert.equal(normalizeRunProgress(null), null)
  assert.equal(normalizeRunProgress({}), null)
  assert.equal(normalizeRunProgress({ phase: '', label: '' }), null)
  assert.equal(normalizeRunProgress({ phase: 'thinking', alert: 'yes' }).alert, undefined)
})
