import test from 'node:test'
import assert from 'node:assert/strict'
import { createPendingInputTracker, parseStepLog } from '../desktop/pending-input.mjs'

const event = step => '::step::' + JSON.stringify(step)

test('pending input tracker surfaces a question until it is answered', () => {
  const tracker = createPendingInputTracker()
  const item = { id: 'm1', agent: 'Codex' }
  const question = {
    id: 's1',
    title: '请回答',
    status: 'waiting',
    interaction: { cascadeId: 'codex-ask-1', stepIndex: 1, title: '模式 B 需要你裁决', kind: 'question' }
  }

  assert.equal(tracker.track('room-a', item, event(question)), true)
  assert.deepEqual(tracker.tree(), [{ room: 'room-a', agent: 'Codex', title: '模式 B 需要你裁决' }])

  // Repeated identical emits must not cause another tree refresh.
  assert.equal(tracker.track('room-a', item, event(question)), false)
  assert.equal(tracker.acknowledge({ cascadeId: 'codex-ask-1', stepIndex: 1 }), true)
  assert.deepEqual(tracker.tree(), [])

  // The eventual done step is harmless after the acknowledgement.
  assert.equal(tracker.track('room-a', item, event({ ...question, status: 'done', interaction: null })), false)
})

test('pending input tracker ignores non-actionable logs and clears by message/room', () => {
  const tracker = createPendingInputTracker()
  const codex = { id: 'm1', agent: 'Codex' }
  const claude = { id: 'm2', agent: 'Claude' }
  const approval = {
    id: 's2', title: 'Codex 请求执行命令', status: 'waiting',
    interaction: { cascadeId: 'codex-approval-1', stepIndex: 0, title: 'Codex 请求执行命令', kind: 'permission' }
  }
  const otherApproval = {
    id: 's3', title: '其他审批', status: 'waiting',
    interaction: { cascadeId: 'codex-approval-1', stepIndex: 4, title: '其他审批', kind: 'permission' }
  }

  assert.equal(tracker.track('room-a', codex, 'just a normal log'), false)
  assert.equal(tracker.track('room-a', codex, '::step::not-json'), false)
  assert.equal(tracker.track('room-a', codex, event({ id: 's4', status: 'waiting', title: '无交互的等待' })), false)

  assert.equal(tracker.track('room-a', codex, event(approval)), true)
  assert.equal(tracker.track('room-a', codex, event(otherApproval)), true)
  assert.equal(tracker.track('room-b', claude, event({ ...approval, id: 's5', interaction: { ...approval.interaction, cascadeId: 'codex-approval-2' } })), true)
  assert.deepEqual(tracker.tree().map(x => x.room).sort(), ['room-a', 'room-b'])

  // Only the exact step is acknowledged; the sibling approval stays visible.
  assert.equal(tracker.acknowledge({ cascadeId: 'codex-approval-1', stepIndex: 0 }), true)
  assert.deepEqual(tracker.tree().map(x => x.room), ['room-a', 'room-b'])
  assert.equal(tracker.clearForMessage('m1'), true)
  assert.deepEqual(tracker.tree().map(x => x.room), ['room-b'])

  // A stale interaction cannot be cleared by another message's request.
  assert.equal(tracker.acknowledge({ cascadeId: 'codex-approval-2', stepIndex: 0 }), true)
  assert.deepEqual(tracker.tree(), [])
})

test('parseStepLog keeps only valid step objects', () => {
  assert.equal(parseStepLog('hello'), null)
  assert.equal(parseStepLog('::step::'), null)
  assert.equal(parseStepLog('::step::{"title":"no id"}'), null)
  assert.equal(parseStepLog('::step::{"id":"ok","status":"waiting"}')?.id, 'ok')
})
