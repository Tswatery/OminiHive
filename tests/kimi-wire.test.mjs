import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { kimiThoughtsFromWire, findNewKimiWire, createKimiWireWatcher } from '../desktop/kimi-wire.mjs'
import { createStepAdapter } from '../desktop/step-tracker.mjs'

const line = o => JSON.stringify(o) + '\n'
const think = (text, agentId = 'main') => line({ type: 'context.append_loop_event', agentId, event: { type: 'content.part', part: { type: 'think', think: text } } })

function makeSession(root, { id, cwd, createdAt, prompt }) {
  const dir = path.join(root, 'wd_x_1', id)
  mkdirSync(path.join(dir, 'agents', 'main'), { recursive: true })
  writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id, cwd, createdAt }))
  const wire = path.join(dir, 'agents', 'main', 'wire.jsonl')
  writeFileSync(wire, line({ type: 'metadata' }) + line({ type: 'turn.prompt', agentId: 'main', input: [{ type: 'text', text: prompt }] }))
  return wire
}

test('kimiThoughtsFromWire keeps main-agent think parts only', () => {
  const text = think('先算乘法') + think('子代理的想法', 'sub') + line({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', part: { type: 'text', text: 'think' } } }) + think('  ')
  assert.deepEqual(kimiThoughtsFromWire(text), ['先算乘法'])
})

test('findNewKimiWire matches the session started by this run in this folder with this prompt', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kimi-wire-'))
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimi-cwd-')))
  const since = Date.now()
  makeSession(root, { id: 'session_old', cwd, createdAt: since - 60000, prompt: '你好' })
  makeSession(root, { id: 'session_other_room', cwd, createdAt: since + 10, prompt: '别的房间的问题' })
  makeSession(root, { id: 'session_other_dir', cwd: '/elsewhere', createdAt: since + 10, prompt: '你好' })
  const wire = makeSession(root, { id: 'session_mine', cwd, createdAt: since + 20, prompt: '你好' })
  assert.deepEqual(findNewKimiWire({ cwd, since, prompt: '你好', roots: [root] }), { sessionId: 'session_mine', file: wire })
  assert.equal(findNewKimiWire({ cwd, since, prompt: '没人问过', roots: [root] }), null)
})

test('wire watcher feeds a resumed run only its new thinking, ahead of the stdout message', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kimi-wire-'))
  const wire = makeSession(root, { id: 'session_r', cwd: '/w', createdAt: 1, prompt: '旧问题' })
  appendFileSync(wire, think('上一轮的思考'))

  const order = []
  let adapter
  const watcher = createKimiWireWatcher({
    cwd: '/w', session: 'session_r', findWire: () => wire,
    onThought: t => adapter.addThought(t),
    onUsage: u => order.push('usage ' + u.usedTokens)
  })
  adapter = createStepAdapter('Kimi', {
    emit: (type, value) => {
      if (type === 'log') { const s = JSON.parse(String(value).slice(8)); order.push(`${s.kind} ${s.status} ${s.detail?.split('\n')[0] || ''}`) }
    },
    append: s => order.push('text ' + s),
    fail: e => { throw e },
    beforeLine: () => watcher.drain()
  })

  watcher.drain()
  appendFileSync(wire, think('这一轮先想') + line({ type: 'usage.record', agentId: 'main', usage: { inputOther: 100, output: 20 }, usageScope: 'turn' }))
  adapter.handleLine(JSON.stringify({ role: 'assistant', tool_calls: [{ id: 't1', function: { name: 'Bash', arguments: '{"command":"ls"}' } }] }))
  appendFileSync(wire, think('再想一次'))
  adapter.handleLine(JSON.stringify({ role: 'assistant', content: '好了' }))
  watcher.stop()

  assert.deepEqual(order, [
    'thought done 这一轮先想',
    'usage 120',
    'tool running 输入：',
    'thought done 再想一次',
    'text 好了'
  ])
})
