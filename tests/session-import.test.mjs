import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import {
  antigravityRoute, LOCAL_AG_CLI, stripWindowsNamespace,
  listCodexSessions,
  listExternalSessions,
  listAntigravityCliSessions,
  searchAntigravitySessions,
  searchAntigravityWithStatus,
  loadExternalSessionTurns,
  syncRoomExternal
} from '../desktop/sync.mjs'
import { removeRoomArchive } from '../desktop/context-archive.mjs'
import { createHistorySearch } from '../desktop/history-search.mjs'
import { Store } from '../desktop/store.mjs'
import { identifyShare, parseChatGPTShare, parseGeminiShare } from '../desktop/shared-chat.mjs'

test('Codex 搜索查到第 81 条之后和已归档的会话，可按项目名匹配并读取正文', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-search-'))
  const oldHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = dir
  const db = new DatabaseSync(path.join(dir, 'state_5.sqlite'))
  try {
    db.exec('CREATE TABLE projects(id TEXT, name TEXT); CREATE TABLE threads(id TEXT, project_id TEXT, title TEXT, cwd TEXT, archived INTEGER, updated_at INTEGER, rollout_path TEXT)')
    db.prepare('INSERT INTO projects VALUES(?,?)').run('p', '健康管理')
    const file = path.join(dir, 'record.jsonl')
    writeFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: '正文' } }))
    const insert = db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?)')
    for (let i = 0; i < 90; i++) insert.run(String(i), i < 2 ? 'p' : '', i < 2 ? '睡眠RTSP' : '其他', dir, Number(i === 0), i, file)
    assert.equal(listCodexSessions(dir).length, 80)
    for (const term of ['健康', 'rtsp']) {
      const hits = listCodexSessions(dir, term)
      assert.deepEqual(hits.map(hit => hit.nativeId), ['1', '0'])
      assert.ok(hits[1].archived && hits[1].sameProject)
    }
    assert.equal(listCodexSessions(dir, '%').length, 0)
    if (process.platform === 'win32') {
      insert.run('local', '', 'windows', path.toNamespacedPath(dir), 0, 100, file)
      insert.run('other', '', 'windows', path.toNamespacedPath(dir + '-other'), 0, 99, file)
      for (const query of ['', 'windows']) {
        const rows = listCodexSessions(dir, query)
        assert.equal(rows.find(row => row.nativeId === 'local').sameProject, true)
        assert.equal(rows.find(row => row.nativeId === 'other').sameProject, false)
      }
    }
    assert.equal((await loadExternalSessionTurns('Codex', '0'))[0].text, '正文')
  } finally {
    db.close()
    if (oldHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = oldHome
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('普通聊天按当前分支导入，保留原回复并作为新 Codex 会话的上下文', () => {
  const msg = (role, text, parent) => ({ parent, message: { author: { role }, content: { content_type: 'text', parts: [text] } } })
  const data = { title: '睡眠录制', current_node: 'b', mapping: {
    u: msg('user', '问题', null), a: msg('assistant', '旧回复', 'u'), b: msg('assistant', '已选回复', 'u')
  } }
  const chat = parseChatGPTShare(data)
  assert.deepEqual(chat.turns.map(t => t.text), ['问题', '已选回复'])
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-chat-import-'))
  const store = new Store(':memory:')
  try {
    const room = store.importRoom(store.project(dir), { agent: 'ChatGPT', ...chat })
    assert.deepEqual(store.messages(room).map(m => m.author), ['我', 'ChatGPT'])
    const run = store.start(room, '@Codex 继续')
    assert.equal(run.session, undefined)
    assert.match(run.prompt, /已选回复/)
  } finally {
    for (const room of store.tree().rooms) removeRoomArchive(dir, room.id)
    store.db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('Gemini 分享长短链接采用同一个 ID，保留多轮顺序', () => {
  const id = '0123abcdef12'
  for (const prefix of ['https://g.co/gemini/share/', 'https://gemini.google.com/share/']) {
    assert.deepEqual(identifyShare(prefix + id + '?hl=zh'), { agent: 'Gemini', id })
  }
  assert.throws(() => identifyShare('https://example.org/share/' + id))
  const exchange = n => [null, null, [['问题' + n]], [[['candidate', ['回答' + n]]]], [1700000000 + n]]
  const root = [null, [exchange(1), exchange(2)], [null, '示例'], id]
  const raw = ")]}'\n\n" + JSON.stringify([['wrb.fr', 'ujx1Bf', JSON.stringify([root])]])
  const chat = parseGeminiShare(raw, id)
  assert.equal(chat.title, '示例')
  assert.deepEqual(chat.turns.map(t => t.text), ['问题1', '回答1', '问题2', '回答2'])
  assert.throws(() => parseGeminiShare(raw, 'other'))
})

function writeAgTranscript(cliHome, id, records, fileName = 'transcript_full.jsonl') {
  const logsDir = path.join(cliHome, 'brain', id, '.system_generated', 'logs')
  mkdirSync(logsDir, { recursive: true })
  const filePath = path.join(logsDir, fileName)
  writeFileSync(filePath, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8')
  return filePath
}

test('Antigravity CLI 会话发现、过滤、正文解析与历史标题/正文搜索（含未入 FTS 兜底）', async () => {
  const cliHome = mkdtempSync(path.join(tmpdir(), 'hive-ag-cli-'))
  const projDir = mkdtempSync(path.join(tmpdir(), 'hive-ag-proj-'))
  const otherDir = mkdtempSync(path.join(tmpdir(), 'hive-ag-other-'))
  const oldCliHome = process.env.ANTIGRAVITY_CLI_HOME
  process.env.ANTIGRAVITY_CLI_HOME = cliHome

  const db = new DatabaseSync(path.join(cliHome, 'conversation_summaries.db'))
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        preview TEXT NOT NULL DEFAULT '',
        step_count INTEGER NOT NULL DEFAULT 0,
        last_modified_time TEXT NOT NULL,
        workspace_uris TEXT NOT NULL DEFAULT '[]',
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        nesting_depth INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE conversations_fts (
        conversation_id TEXT,
        step_count INTEGER DEFAULT 0,
        title TEXT DEFAULT '',
        workspace TEXT DEFAULT '',
        project TEXT DEFAULT '',
        user_body TEXT DEFAULT '',
        agent_body TEXT DEFAULT ''
      );
    `)
    const insertSummary = db.prepare(
      'INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?)'
    )
    const insertFts = db.prepare(
      'INSERT INTO conversations_fts VALUES(?,?,?,?,?,?,?)'
    )

    const projUri = JSON.stringify([pathToFileURL(projDir).href])
    const otherUri = JSON.stringify([pathToFileURL(otherDir).href])

    // 85 old sessions to verify list cap (80) vs search (no cap)
    for (let i = 0; i < 85; i++) {
      const id = `old-${String(i).padStart(3, '0')}`
      const day = String(1 + (i % 28)).padStart(2, '0')
      const mtime = `2026-01-${day} 00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}+00:00`
      insertSummary.run(id, i === 0 ? '极早期排查记录' : `常规会话 ${i}`, '', 10, mtime, otherUri, '', 0)
      writeAgTranscript(cliHome, id, [
        { type: 'USER_INPUT', status: 'DONE', created_at: mtime, content: `<USER_REQUEST>\n问题 ${i}\n</USER_REQUEST>` },
        { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: mtime, content: `回答 ${i}` }
      ])
      insertFts.run(
        id,
        10,
        i === 0 ? '极早期排查记录' : `常规会话 ${i}`,
        otherDir,
        '',
        i === 0 ? '如何配置双显卡训练环境' : `问题 ${i}`,
        i === 0 ? '可以通过 CUDA_VISIBLE_DEVICES 指定显卡' : `回答 ${i}`
      )
    }

    // Filtered out: empty steps, subagent, missing transcript
    insertSummary.run('empty-0', '空会话', '', 0, '2026-12-13 12:00:00+00:00', projUri, '', 0)
    insertSummary.run('child-0', '子代理会话', '', 5, '2026-12-13 12:00:00+00:00', projUri, 'old-000', 1)
    writeAgTranscript(cliHome, 'child-0', [{ type: 'USER_INPUT', status: 'DONE', content: '子任务' }])
    insertSummary.run('missing-tr', '缺少记录文件', '', 5, '2026-12-13 12:00:00+00:00', projUri, '', 0)

    // Active / brand-new session NOT yet indexed in conversations_fts, with both USER_REQUEST shapes + tool/error noise
    insertSummary.run('live-1', 'Windows 终端导入排查', '预览', 20, '2026-12-13 12:40:00+00:00', projUri, '', 0)
    writeAgTranscript(cliHome, 'live-1', [
      {
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-13T12:30:00Z',
        content: '<USER_REQUEST>\n<user_task>\n检查 Antigravity 终端导入能力\n</user_task>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>'
      },
      { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T12:30:05Z', tool_calls: [{ name: 'read_file' }] },
      { type: 'GENERIC', status: 'DONE', created_at: '2026-12-13T12:30:06Z', content: 'tool output' },
      { type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-13T12:30:07Z', content: 'sys msg' },
      { type: 'PLANNER_RESPONSE', status: 'ERROR', created_at: '2026-12-13T12:30:08Z', content: '失败错误不应导入' },
      { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T12:30:10Z', content: '第一段答复' },
      { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T12:30:12Z', content: '第二段补充：支持量子同步算法' },
      {
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-13T12:31:00Z',
        content: '<USER_REQUEST>\n不用 user_task 标签的直接提问\n</USER_REQUEST>\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>'
      },
      { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T12:31:05Z', content: '好的，已收到' }
    ])

    // Compact transcript.jsonl fallback when transcript_full.jsonl is absent
    insertSummary.run('compact-1', '紧凑记录回退', '', 4, '2026-12-12 10:00:00+00:00', projUri, '', 0)
    writeAgTranscript(
      cliHome,
      'compact-1',
      [
        { type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-12T10:00:00Z', content: '<USER_REQUEST>\n回退读取\n</USER_REQUEST>' },
        { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12T10:00:02Z', content: '回退成功' }
      ],
      'transcript.jsonl'
    )

    const broken = writeAgTranscript(cliHome, 'compact-1', [])
    writeFileSync(broken, '')
    assert.equal((await loadExternalSessionTurns('Antigravity', 'compact-1', projDir, 'cli')).length, 2)
    writeFileSync(broken, '{invalid json')
    db.prepare("UPDATE conversation_summaries SET title=? WHERE conversation_id='compact-1'").run('长'.repeat(75) + '末尾标题')
    for (const term of ['末尾标题', '回退成功']) {
      const hits = await searchAntigravitySessions(projDir, term)
      assert.deepEqual(hits.map(x => x.nativeId), ['compact-1'])
      assert.equal(hits[0].title.length, 60)
      assert.equal(hits[0].source, 'cli')
    }
    rmSync(broken)

    // 1. Default listing: capped at 80, excludes empty/child/missing-transcript, marks sameProject (case-insensitive on win32)
    const projLookup = process.platform === 'win32' ? projDir.toLowerCase() : projDir
    const listed = listAntigravityCliSessions(projLookup)
    assert.equal(listed.length, 80)
    assert.ok(!listed.some(x => ['empty-0', 'child-0', 'missing-tr'].includes(x.nativeId)))
    const liveItem = listed.find(x => x.nativeId === 'live-1')
    assert.ok(liveItem && liveItem.sameProject)

    // 2. Transcript parsing (full + compact fallback)
    const turns = await loadExternalSessionTurns('Antigravity', 'live-1', projDir)
    assert.deepEqual(
      turns.map(t => [t.role, t.text]),
      [
        ['user', '检查 Antigravity 终端导入能力'],
        ['assistant', '第一段答复\n\n第二段补充：支持量子同步算法'],
        ['user', '不用 user_task 标签的直接提问'],
        ['assistant', '好的，已收到']
      ]
    )
    const compactTurns = await loadExternalSessionTurns('Antigravity', 'compact-1', projDir)
    assert.deepEqual(compactTurns.map(t => t.text), ['回退读取', '回退成功'])

    // 3. Search beyond 80 limit by historical title & FTS body (English + Chinese)
    const oldBodyHits = await searchAntigravitySessions(projDir, 'cuda_visible_devices')
    assert.deepEqual(oldBodyHits.map(x => x.nativeId), ['old-000'])
    assert.match(oldBodyHits[0].matchSnippet || '', /CUDA_VISIBLE_DEVICES/)

    const oldZhHits = await searchAntigravitySessions(projDir, '双显卡训练')
    assert.deepEqual(oldZhHits.map(x => x.nativeId), ['old-000'])
    assert.match(oldZhHits[0].matchSnippet || '', /双显卡训练/)

    // 4. Search unindexed live session by body (fallback scanning transcript)
    const liveBodyHits = await searchAntigravitySessions(projDir, '量子同步算法')
    assert.deepEqual(liveBodyHits.map(x => x.nativeId), ['live-1'])
    assert.ok(liveBodyHits[0].sameProject)
    assert.match(liveBodyHits[0].matchSnippet || '', /量子同步算法/)

    // 5. Special characters do not crash or falsely match
    assert.deepEqual(await searchAntigravitySessions(projDir, '%*"'), [])
  } finally {
    db.close()
    if (oldCliHome === undefined) delete process.env.ANTIGRAVITY_CLI_HOME
    else process.env.ANTIGRAVITY_CLI_HOME = oldCliHome
    rmSync(cliHome, { recursive: true, force: true, maxRetries: 3 })
    rmSync(projDir, { recursive: true, force: true, maxRetries: 3 })
    rmSync(otherDir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('导入 Antigravity CLI 会话后绑定原生会话 ID 续聊并支持后续终端对话增量同步', async () => {
  const cliHome = mkdtempSync(path.join(tmpdir(), 'hive-ag-sync-'))
  const projDir = mkdtempSync(path.join(tmpdir(), 'hive-ag-sync-proj-'))
  const oldCliHome = process.env.ANTIGRAVITY_CLI_HOME
  process.env.ANTIGRAVITY_CLI_HOME = cliHome
  const store = new Store(':memory:')
  const db = new DatabaseSync(path.join(cliHome, 'conversation_summaries.db'))
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        preview TEXT NOT NULL DEFAULT '',
        step_count INTEGER NOT NULL DEFAULT 0,
        last_modified_time TEXT NOT NULL,
        workspace_uris TEXT NOT NULL DEFAULT '[]',
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        nesting_depth INTEGER NOT NULL DEFAULT 0
      );
    `)
    const convId = 'ag-cli-conv-1'
    const projUri = JSON.stringify([pathToFileURL(projDir).href])
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?)').run(
      convId, '导入后同步测试', '', 4, '2026-12-13 12:00:00+00:00', projUri, '', 0
    )
    const initialRecords = [
      { type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-13T12:00:00Z', content: '<USER_REQUEST>\n第一轮问题\n</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T12:00:02Z', content: '第一轮答复' }
    ]
    writeAgTranscript(cliHome, convId, initialRecords)

    const projectId = store.project(projDir)
    const turns = await loadExternalSessionTurns('Antigravity', convId, projDir)
    const roomId = store.importRoom(projectId, {
      agent: 'Antigravity',
      nativeId: convId,
      sessionKey: LOCAL_AG_CLI,
      title: '导入后同步测试',
      turns
    })

    // Bound session ID is reused on follow-up @Antigravity turn
    const bindings = store.listSessions(roomId)
    const desktop = () => 'Antigravity:acct:other'
    const route = await antigravityRoute(bindings, '', desktop)
    assert.deepEqual(route, { key: LOCAL_AG_CLI, cli: true })
    assert.deepEqual(await antigravityRoute([{ agent: 'Antigravity', native: convId }], '', desktop),
      { key: 'Antigravity', cli: true })
    assert.deepEqual(await antigravityRoute([], '', desktop), { key: desktop(), cli: false })
    const provider = await antigravityRoute(bindings, 'custom', desktop)
    assert.deepEqual(provider, { key: 'Antigravity:cli:custom', cli: true, handoff: true })
    assert.ok(!bindings.find(b => b.agent === provider.key))
    assert.equal((await antigravityRoute([...bindings, { agent: provider.key, native: 'other' }], 'custom', desktop)).handoff, false)
    const [run] = store.startBatch(roomId, '@Antigravity 接着排查', 'Antigravity', ['Antigravity'], [], { Antigravity: route.key })
    assert.equal(run.session, convId)

    // Subsequent turns appended in terminal sync back incrementally without duplicating old turns
    const nextRecords = [
      ...initialRecords,
      { type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-13T12:05:00Z', content: '<USER_REQUEST>\n终端新增提问\n</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-13T12:05:05Z', content: '终端新增回复' }
    ]
    writeAgTranscript(cliHome, convId, nextRecords, 'transcript.jsonl')
    writeAgTranscript(cliHome, convId, [{type:'USER_INPUT', status:'ERROR', content:'ignore'}])
    const added = await syncRoomExternal(store, roomId, new Set(), {
      readDesktopHistory: async () => null,
      readDesktopTitle: async () => ''
    })
    assert.equal(added, 2)
    const bodies = store.messages(roomId).map(m => m.body)
    assert.ok(bodies.includes('@Antigravity 终端新增提问'))
    assert.ok(bodies.includes('终端新增回复'))
    // Re-running sync does not duplicate
    const addedAgain = await syncRoomExternal(store, roomId, new Set(), {
      readDesktopHistory: async () => null,
      readDesktopTitle: async () => ''
    })
    assert.equal(addedAgain, 0)
  } finally {
    for (const room of store.tree().rooms) removeRoomArchive(projDir, room.id)
    store.db.close()
    db.close()
    if (oldCliHome === undefined) delete process.env.ANTIGRAVITY_CLI_HOME
    else process.env.ANTIGRAVITY_CLI_HOME = oldCliHome
    rmSync(cliHome, { recursive: true, force: true, maxRetries: 3 })
    rmSync(projDir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('Windows extended drive and UNC prefixes normalize without changing ordinary paths', () => {
  const slash = String.fromCharCode(92)
  const prefix = slash + slash + '?' + slash
  const share = ['server', 'share', 'repo'].join(slash)
  assert.equal(stripWindowsNamespace(prefix + 'UNC' + slash + share), slash + slash + share)
  assert.equal(stripWindowsNamespace(prefix + 'D:' + slash + 'repo'), 'D:' + slash + 'repo')
  assert.equal(stripWindowsNamespace(slash + slash + share), slash + slash + share)
})

test('Windows Codex \\\\?\\ 扩展路径同时清理展示 cwd 并匹配 sameProject，长标题尾部命中带出摘要', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-win-path-'))
  const oldCodex = process.env.CODEX_HOME
  const oldAg = process.env.ANTIGRAVITY_CLI_HOME
  process.env.CODEX_HOME = dir
  process.env.ANTIGRAVITY_CLI_HOME = dir
  const codexDb = new DatabaseSync(path.join(dir, 'state_5.sqlite'))
  const agDb = new DatabaseSync(path.join(dir, 'conversation_summaries.db'))
  try {
    const storedCwd = process.platform === 'win32' ? '\\\\?\\' + dir : dir
    codexDb.exec('CREATE TABLE threads(id TEXT, title TEXT, cwd TEXT, archived INTEGER, updated_at INTEGER, rollout_path TEXT)')
    codexDb.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?)').run('c1', 'Win path test', storedCwd, 0, 1000, '')
    const codexRows = listCodexSessions(dir)
    assert.equal(codexRows.length, 1)
    assert.equal(codexRows[0].sameProject, true)
    assert.ok(!codexRows[0].cwd.startsWith('\\\\?\\'))
    const resilient = await listExternalSessions(dir, () => Promise.reject(new Error('worker exited')))
    assert.ok(resilient.some(r => r.agent === 'Codex' && r.nativeId === 'c1'))

    const longTitle = '这是一个超过六十个字符的超长历史会话标题用于验证截断后的尾部关键词能否在搜索时展示出准确的命中片段_TAIL_TOKEN_99'
    assert.ok(longTitle.length > 60)
    agDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        preview TEXT NOT NULL DEFAULT '',
        step_count INTEGER NOT NULL DEFAULT 0,
        last_modified_time TEXT NOT NULL,
        workspace_uris TEXT NOT NULL DEFAULT '[]'
      );
    `)
    agDb.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)').run(
      'long-title-1', longTitle, '', 2, '2026-12-13 12:00:00+00:00', JSON.stringify([pathToFileURL(dir).href])
    )
    writeAgTranscript(dir, 'long-title-1', [{ type: 'USER_INPUT', status: 'DONE', content: 'hi' }])
    for (const indexed of [false, true]) {
      if (indexed) {
        agDb.exec('CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, title, user_body)')
        agDb.prepare('INSERT INTO conversations_fts VALUES(?,?,?)').run('long-title-1', longTitle, 'hi')
      }
      const hits = await searchAntigravitySessions(dir, 'tail_token_99')
      assert.deepEqual(hits.map(h => h.nativeId), ['long-title-1'])
      assert.match(hits[0].matchSnippet || '', /TAIL_TOKEN_99/)
    }
  } finally {
    codexDb.close()
    agDb.close()
    if (oldCodex === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = oldCodex
    if (oldAg === undefined) delete process.env.ANTIGRAVITY_CLI_HOME
    else process.env.ANTIGRAVITY_CLI_HOME = oldAg
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('Antigravity keyword search preserves matching rows and reports only the failed source', async () => {
  const desktop = () => [
    { nativeId: 'title', title: 'My Project', updatedAt: 2 },
    { nativeId: 'dir', cwd: '/project', updatedAt: 1 },
    { nativeId: 'unrelated', title: 'other' }
  ]
  const fail = () => { throw Error('internal details') }
  for (const cli of [fail, async () => fail()]) {
    const result = await searchAntigravityWithStatus('', ' PROJECT ', cli, desktop)
    assert.deepEqual(result.rows.map(row => row.nativeId), ['title', 'dir'])
    assert.match(result.error, /CLI/)
    assert.doesNotMatch(result.error, /桌面端|internal details/)
  }
  const cli = () => [{ nativeId: 'body', matchSnippet: 'project' }]
  const partial = await searchAntigravityWithStatus('', 'project', cli, fail)
  assert.deepEqual(partial.rows, cli())
  assert.match(partial.error, /桌面端/)
  const both = await searchAntigravityWithStatus('', 'project', fail, fail)
  assert.deepEqual(both.rows, [])
  assert.match(both.error, /桌面端.*CLI/)
  assert.equal((await searchAntigravityWithStatus('', 'project', cli, desktop)).error, '')
})

test('offline desktop history and title cannot fall through to a same-ID CLI transcript', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'hive-ag-source-'))
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const saved = { [homeKey]: process.env[homeKey], ANTIGRAVITY_CLI_HOME: process.env.ANTIGRAVITY_CLI_HOME }
  process.env[homeKey] = process.env.ANTIGRAVITY_CLI_HOME = home
  const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'))
  try {
    const native = 'same-id'
    const desktop = path.join(home, '.gemini', 'antigravity', 'conversations')
    mkdirSync(desktop, { recursive: true })
    writeFileSync(path.join(desktop, native + '.db'), '')
    db.exec("CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT); INSERT INTO conversation_summaries VALUES('same-id','CLI title')")
    writeAgTranscript(home, native, [{ type: 'USER_INPUT', content: 'CLI message' }])
    const savedValues = []
    const binding = { agent: 'Antigravity', native }
    const store = {
      listSessions: () => [binding], get: () => null, messages: () => [],
      roomTitleState: () => ({ title_auto: 0 }),
      autoTitleRoom: (_, title) => savedValues.push(title),
      insertSyncedMessage: (_, author, body) => savedValues.push(body)
    }
    const offline = { readDesktopTitle: async () => '', readDesktopHistory: async () => null }
    assert.equal((await antigravityRoute([binding], '', () => 'Antigravity')).cli, false)
    for (const key of ['Antigravity', 'Antigravity:acct:other']) {
      binding.agent = key
      assert.equal(await syncRoomExternal(store, 'room', new Set(), offline), 0)
    }
    assert.deepEqual(savedValues, [])
    binding.agent = LOCAL_AG_CLI
    await syncRoomExternal(store, 'room', new Set(), offline)
    assert.deepEqual(savedValues, ['CLI title', '@Antigravity CLI message'])
  } finally {
    db.close()
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('CLI search worker handles a large FTS index, skips superseded queries and preserves substring matches', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'hive-search-worker-'))
  const old = process.env.ANTIGRAVITY_CLI_HOME
  process.env.ANTIGRAVITY_CLI_HOME = home
  const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'))
  try {
    db.exec(`
      CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, step_count INTEGER);
      CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, step_count UNINDEXED, user_body, agent_body);
      BEGIN;
    `)
    const add = db.prepare('INSERT INTO conversations_fts VALUES(?,?,?,?)')
    const summary = db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?)')
    for (let i = 0; i < 1500; i++) {
      summary.run('id-' + i, 'test', 2)
      add.run('id-' + i, 2, 'history '.repeat(256), i === 1499 ? '包含中文子串测试' : 'response')
    }
    db.exec('COMMIT')
    writeAgTranscript(home, 'id-1499', [{type:'USER_INPUT',content:'test'}])
    const search = createHistorySearch()
    const [first, skipped, latest] = await Promise.all(['not-found', 'history', '文子串'].map(q => search('', q)))
    assert.deepEqual(first, [])
    assert.deepEqual(skipped, [])
    assert.deepEqual(latest.map(row => row.nativeId), ['id-1499'])
    assert.match(latest[0].matchSnippet, /中文子串/)
    db.exec('BEGIN EXCLUSIVE')
    // Only a responsive main loop can release this lock while the worker waits.
    const unlock = setTimeout(() => db.exec('ROLLBACK'), 80)
    try {
      const list = await search('')
      assert.deepEqual(list.map(row => row.nativeId), ['id-1499'])
    } finally {
      clearTimeout(unlock)
    }
  } finally {
    db.close()
    if (old === undefined) delete process.env.ANTIGRAVITY_CLI_HOME
    else process.env.ANTIGRAVITY_CLI_HOME = old
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
