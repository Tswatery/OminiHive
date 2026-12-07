import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { cleanTitle, looksLikeSmartTitle, buildTitlePrompt, appendClaudeTitle } from '../desktop/auto-title.mjs'
import { Store } from '../desktop/store.mjs'
import { syncRoomExternal, nativeTail } from '../desktop/sync.mjs'

test('cleanTitle strips labels, quotes and trailing punctuation', () => {
  assert.equal(cleanTitle('标题：“客户端项目同步修复”。\n多余的第二行'), '客户端项目同步修复')
  assert.equal(cleanTitle('  《Gemini 改动审核》  '), 'Gemini 改动审核')
  assert.equal(cleanTitle(''), '')
  assert.ok(cleanTitle('一'.repeat(80)).length <= 24)
})

test('looksLikeSmartTitle rejects titles that just echo the user message', () => {
  const task = '@Codex @Antigravity 我觉得这个客户端的同步有问题 帮我看看'
  assert.equal(looksLikeSmartTitle('我觉得这个客户端的同步有问题', task), false)
  assert.equal(looksLikeSmartTitle('我觉得这个客户端', task), false)
  assert.equal(looksLikeSmartTitle('客户端同步问题排查', task), true)
  assert.equal(looksLikeSmartTitle('<user_task> 我觉得', task), false)
  assert.equal(looksLikeSmartTitle('', task), false)
})

test('buildTitlePrompt drops leading mentions and caps length', () => {
  const p = buildTitlePrompt('@Codex @Claude ' + '问'.repeat(3000), '答'.repeat(3000))
  assert.ok(!p.includes('@Codex'))
  assert.ok(p.length < 2600)
})

test('appendClaudeTitle writes ai-title or custom-title records on a new line and deduplicates repeats', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ominihive-claude-title-'))
  try {
    const file = path.join(dir, 's1.jsonl')
    writeFileSync(file, '{"type":"user"}')
    appendClaudeTitle(file, 's1', '客户端修复讨论')
    appendClaudeTitle(file, 's1', '客户端修复讨论')
    appendClaudeTitle(file, 's1', '我的标题', { custom: true })
    appendClaudeTitle(file, 's1', '我的标题', { custom: true })
    const lines = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(lines.length, 3)
    assert.deepEqual(lines[1], { type: 'ai-title', aiTitle: '客户端修复讨论', sessionId: 's1' })
    assert.deepEqual(lines[2], { type: 'custom-title', customTitle: '我的标题', sessionId: 's1' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Store.autoTitleRoom tracks title source and respects user renames', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ominihive-store-title-'))
  const projDir = path.join(root, 'Demo')
  mkdirSync(projDir, { recursive: true })
  const store = new Store(path.join(root, 'hive.db'))
  try {
    const rid = store.room(store.project(projDir))
    assert.equal(store.roomTitleState(rid).title_auto, 0)
    assert.equal(store.autoTitleRoom(rid, 'AI 标题', 2), true)
    assert.equal(store.roomTitleState(rid).title_auto, 2)
    // A later native-client title keeps the higher source level.
    assert.equal(store.autoTitleRoom(rid, '客户端标题', 1), true)
    assert.equal(store.roomTitleState(rid).title_auto, 2)
    store.renameRoom(rid, '我改的')
    assert.equal(store.autoTitleRoom(rid, '又一个 AI 标题', 2), false)
    assert.equal(store.roomTitleState(rid).title, '我改的')
  } finally {
    store.db.close()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

test('syncRoomExternal adopts a smart title once and never ping-pongs across divergent agent titles', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ominihive-sync-title-'))
  const projDir = path.join(root, 'Demo')
  mkdirSync(projDir, { recursive: true })
  const store = new Store(path.join(root, 'hive.db'))
  try {
    const rid = store.room(store.project(projDir))
    const run = store.start(rid, '@Antigravity @Codex @Claude 帮我看看这一版PPT的节奏是不是太密了')
    store.finish(run.id, '完成')
    store.run('INSERT INTO sessions(room,agent,native,last_seen_rowid) VALUES(?,?,?,0)', rid, 'Antigravity', 'ag-1')
    store.run('INSERT INTO sessions(room,agent,native,last_seen_rowid) VALUES(?,?,?,0)', rid, 'Claude:route:example', 'cl-1')
    store.run('INSERT INTO sessions(room,agent,native,last_seen_rowid) VALUES(?,?,?,0)', rid, 'Codex', 'cx-1')

    const deps = {
      readDesktopTitle: async () => 'V7.6 可编辑 PPT 审核',
      readDesktopHistory: async () => [],
      readClaudeTitle: () => '赛力斯PPT内容重构与扩充',
      readCodexTitle: () => '赛力斯PPT内容重构与扩充'
    }

    // First sync picks up the first smart title and marks title_auto = 1.
    const added1 = await syncRoomExternal(store, rid, new Set(), deps)
    assert.equal(added1, 1)
    assert.equal(store.roomTitleState(rid).title, 'V7.6 可编辑 PPT 审核')
    assert.equal(store.roomTitleState(rid).title_auto, 1)

    // Subsequent syncs (even when Antigravity is busy or idle) must not flip the title to Claude/Codex's title.
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 0)
    assert.equal(store.roomTitleState(rid).title, 'V7.6 可编辑 PPT 审核')
    assert.equal(await syncRoomExternal(store, rid, new Set(['Antigravity']), deps), 0)
    assert.equal(store.roomTitleState(rid).title, 'V7.6 可编辑 PPT 审核')
  } finally {
    store.db.close()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

test('syncRoomExternal expands previously synced partial Codex commentary once the full reply finishes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ominihive-sync-expand-'))
  const projDir = path.join(root, 'Kaggle')
  mkdirSync(projDir, { recursive: true })
  const store = new Store(path.join(root, 'hive.db'))
  try {
    const rid = store.room(store.project(projDir))
    store.renameRoom(rid, 'GGA')
    store.run('INSERT INTO sessions(room,agent,native,last_seen_rowid) VALUES(?,?,?,0)', rid, 'Codex', 'cx-gga')

    const userPrompt = 'muse在云端回复了你在kaggle上的结果 opus估计也有建议了 你综合一下 规划下一步地优化方案'
    const opening = '**GPT-6 + Codex（本地）**。我先核对 Muse 的 Kaggle 云端结果和 Opus 的原话，再对照本地逐游戏成绩，判断下一版先改什么、怎样验证。'
    const fullReply = opening + '\n\n**GPT-6 + Codex（本地）**\n\n下一版我建议先修菜单和重开，再做地牢的有效探索，最后找回射击退步的分数。'

    let currentTurns = [
      { role: 'user', text: userPrompt, time: 1000 },
      { role: 'assistant', text: opening, time: 1010 }
    ]
    const deps = {
      readCodexTitle: () => '',
      readTurns: async () => currentTurns
    }

    // First sync captures the user prompt + opening commentary while Codex is still running.
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 2)
    assert.equal(store.messages(rid).length, 2)
    assert.equal(store.messages(rid)[1].body, opening)

    // Minutes later Codex finishes and writes the merged full reply.
    currentTurns = [
      { role: 'user', text: userPrompt, time: 1000 },
      { role: 'assistant', text: fullReply, time: 5000 }
    ]
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 1)
    const msgs = store.messages(rid)
    assert.equal(msgs.length, 2)
    assert.equal(msgs[1].body, fullReply)
    assert.equal(msgs[1].time, 5000)

    // Subsequent sync is idempotent and does not duplicate or overwrite.
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 0)
    assert.equal(store.messages(rid).length, 2)
  } finally {
    store.db.close()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

test('syncRoomExternal expands a native OminiHive Antigravity message when a late background callback arrives after restart', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hive-ag-late-sync-'))
  const projDir = path.join(root, 'proj')
  mkdirSync(projDir, { recursive: true })
  const store = new Store(path.join(root, 'workspace.sqlite'))
  try {
    const pid = store.project(projDir)
    const rid = store.room(pid)
    const runs = store.startBatch(rid, '@Antigravity 跑一下 14 款配对对照', 'Antigravity', ['Antigravity'])
    const msgId = runs[0].id
    const initialBody = '本地 28 passed，已启动 14 款配对对照，预计 14 分钟。跑完立刻拉回本地看原生 JS 原始分！'
    const lateCallback = '1. 接上 HUD 分数好坏反馈后，首次在同批配对下翻正：7W / 1T / 6L（均分 +0.034）。\n\n下一步怎么走？'
    const mergedFull = initialBody + '\n\n' + lateCallback
    store.record(msgId, rid, 'Antigravity', 'session', 'ag-cas-99')
    store.record(msgId, rid, 'Antigravity', 'text', initialBody)
    store.finish(msgId, '完成')

    const deps = {
      readDesktopTitle: async () => '',
      readDesktopHistory: async () => [
        { role: 'user', text: '跑一下 14 款配对对照', time: 1000 },
        { role: 'assistant', text: mergedFull, time: 9000 }
      ]
    }
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 1)
    const msgs = store.messages(rid)
    assert.equal(msgs.length, 2)
    assert.equal(msgs[1].id, msgId)
    assert.equal(msgs[1].body, mergedFull)
    // Idempotent on second sync
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 0)
  } finally {
    store.db.close()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

test('nativeTail appends only the new text and tolerates different paragraph breaks', () => {
  assert.equal(nativeTail('A 段', 'A 段\n\n回调'), '\n\n回调')
  assert.equal(nativeTail('A 段\n\nB 段', 'A 段\nB 段\n\n回调'), '\n\n回调')
  assert.equal(nativeTail('A 段', 'A 段'), null)
  assert.equal(nativeTail('abc', 'xabc'), null)
})

test('late callback keeps native tool-step offsets and re-delivers the message to other agents', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hive-ag-late-offsets-'))
  const projDir = path.join(root, 'proj')
  mkdirSync(projDir, { recursive: true })
  const store = new Store(path.join(root, 'workspace.sqlite'))
  try {
    const pid = store.project(projDir)
    const rid = store.room(pid)
    const runs = store.startBatch(rid, '@Antigravity 跑对照', 'Antigravity', ['Antigravity'])
    const msgId = runs[0].id
    store.record(msgId, rid, 'Antigravity', 'session', 'ag-cas-offsets')
    store.record(msgId, rid, 'Antigravity', 'text', '已改好 v11.6，开始跑本地测试。')
    store.record(msgId, rid, 'Antigravity', 'log', '::step::' + JSON.stringify({ id: 's1', kind: 'command', title: 'run_command' }))
    store.record(msgId, rid, 'Antigravity', 'text', '本地 28 passed，已启动 14 款配对对照，跑完立刻拉回本地看结果。')
    store.finish(msgId, '完成')
    const before = store.messages(rid).find(m => m.id === msgId).body
    const stepOffset = JSON.parse(store.get('SELECT log FROM messages WHERE id=?', msgId).log.split('\n').find(l => l.startsWith('::step::')).slice(8)).offset

    // Codex already read the short version of this reply.
    store.record(null, rid, 'Codex', 'session', 'codex-thread-1')
    store.markDelivered(rid, 'Codex', [msgId])
    assert.equal(store.get('SELECT COUNT(*) AS n FROM session_seen WHERE msg_id=?', msgId).n, 1)

    // The client joins paragraphs with a single newline, unlike OminiHive's double newline.
    const merged = '已改好 v11.6，开始跑本地测试。\n本地 28 passed，已启动 14 款配对对照，跑完立刻拉回本地看结果。\n\n对照结果：7W / 1T / 6L，均分 +0.034。'
    const deps = {
      readDesktopTitle: async () => '',
      readDesktopHistory: async () => [
        { role: 'user', text: '跑对照', time: 1000 },
        { role: 'assistant', text: merged, time: 9000 }
      ]
    }
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 1)
    const after = store.messages(rid).find(m => m.id === msgId).body
    assert.ok(after.startsWith(before), 'original text (and so every step offset) is untouched')
    assert.ok(after.endsWith('对照结果：7W / 1T / 6L，均分 +0.034。'))
    assert.equal(after.slice(0, stepOffset), before.slice(0, stepOffset))
    assert.equal(store.get('SELECT COUNT(*) AS n FROM session_seen WHERE msg_id=?', msgId).n, 0)
    assert.equal(await syncRoomExternal(store, rid, new Set(), deps), 0)
  } finally {
    store.db.close()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})
