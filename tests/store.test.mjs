import {test} from 'node:test'
import {runAccess} from '../desktop/run-access.mjs'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,mkdirSync,rmSync,existsSync,readFileSync,realpathSync,statSync,writeFileSync,chmodSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {Store,route,routeTargets} from '../desktop/store.mjs'
import {roomArchiveDir,roomArchiveRelDir,removeRoomArchive,unlockTree} from '../desktop/context-archive.mjs'
test('提及路由拒绝空任务和未知客户端',()=>{
  assert.equal(route('@aNtIgRaViTy 检查').agent,'Antigravity')
  for(const t of ['@Claude ','@Other 你好','无前缀'])assert.throws(()=>route(t))
})
test('无前缀路由、群发与讨论管理',()=>{
  assert.deepEqual(routeTargets('帮我看下架构','Claude'),{agents:['Claude'],task:'帮我看下架构',isAll:false})
  assert.deepEqual(routeTargets('@codex @claude @Codex 联合评审','Antigravity'),{agents:['Codex','Claude'],task:'联合评审',isAll:false})
  assert.deepEqual(routeTargets('@all 你怎么看','Codex'),{agents:['Codex','Claude','Antigravity','Gemini','OpenCode','Kimi','Qwen','OpenClaw','Grok','Hermes','Pi','MiniMax','DeepSeek','OhMyPi','WorkBuddy'],task:'你怎么看',isAll:true})
  assert.deepEqual(routeTargets('@DeepSeek @Hermes @OhMyPi @WorkBuddy 一起看下','Codex'),{agents:['DeepSeek','Hermes','OhMyPi','WorkBuddy'],task:'一起看下',isAll:false})
  assert.deepEqual(routeTargets('你怎么看 @Antigravity @codex','Claude'),{agents:['Antigravity','Codex'],task:'你怎么看 @Antigravity @codex',isAll:false})
  assert.throws(()=>routeTargets('@Codex   ','Codex'))
  const base=mkdtempSync(path.join(tmpdir(),'hive-batch-'))
  try{
    const folder=path.join(base,'project');mkdirSync(folder)
    const store=new Store(path.join(base,'hive.sqlite'))
    const p=store.project(folder),r1=store.tree().rooms[0].id
    assert.equal(store.room(p),r1)
    const runs=store.startBatch(r1,'@Codex @Claude 对比方案','Codex')
    assert.equal(runs.length,2)
    assert.deepEqual(runs.map(x=>x.agent),['Codex','Claude'])
    const msgs=store.messages(r1)
    assert.equal(msgs.length,3)
    assert.equal(msgs[0].author,'我')
    store.renameRoom(r1,'架构评审')
    assert.equal(store.tree().rooms[0].title,'架构评审')
    const r2=store.room(p)
    assert.notEqual(r2,r1)
    store.db.close()
  }finally{rmSync(base,{recursive:true,force:true})}
})
test('同一讨论交接、独立原生会话和崩溃恢复',()=>{
  const base=mkdtempSync(path.join(tmpdir(),'hive-unit-'))
  try{
    const folder=path.join(base,'project');mkdirSync(folder)
    const db=path.join(base,'hive.sqlite')
    let store=new Store(db)
    const project=store.project(folder),room=store.tree().rooms[0].id
    assert.equal(store.project(folder),project)
    const first=store.start(room,'@Codex 修复按钮')
    store.record(first.id,room,'Codex','text','已修改 App.tsx')
    store.record(first.id,room,'Codex','session','native-a')
    store.finish(first.id,'完成')
    const review=store.start(room,'@Claude 请审查')
    assert.match(review.prompt,/已修改 App.tsx/);assert.equal(review.session,undefined)
    const isolated=store.start(store.room(project),'@Codex 新话题')
    assert.doesNotMatch(isolated.prompt,/App.tsx/);assert.equal(isolated.session,undefined)
    store.db.close();store=new Store(db)
    assert.equal(store.messages(room).at(-1).status,'中断')
    const resumed=store.start(room,'@Codex 继续')
    assert.equal(resumed.session,'native-a')
    assert.doesNotMatch(resumed.prompt,/已修改 App\.tsx/)
    store.finish(resumed.id,'完成')
    store.remove('project',project)
    store.db.close()
  }finally{rmSync(base,{recursive:true,force:true})}
})
test('最后一条完整无截断内联、只读归档、轨迹脱敏与 git exclude',()=>{
  const base=mkdtempSync(path.join(tmpdir(),'hive-ctx-'))
  let store
  try{
    const folder=path.join(base,'project')
    mkdirSync(path.join(folder,'.git','info'),{recursive:true})
    store=new Store(path.join(base,'hive.sqlite'))
    const p=store.project(folder),r=store.tree().rooms[0].id
    const huge='【头部】'+'B'.repeat(28000)+'【尾部】'
    const c1=store.start(r,'@Codex 分析')
    store.record(c1.id,r,'Codex','log','::step::'+JSON.stringify({id:'t1',kind:'tool',title:'Bash · npm test',status:'done',detail:'api_key=sk-secret12345678901234567890\nPASS all tests'}))
    store.record(c1.id,r,'Codex','text',huge)
    store.finish(c1.id,'完成')

    // 验证 .git/info/exclude 自动写入 .ominihive/
    const exclude=readFileSync(path.join(folder,'.git','info','exclude'),'utf8')
    assert.match(exclude,/\.ominihive\//)

    // 验证目录与文件只读权限
    const archDir=roomArchiveDir(folder,r)
    assert.equal(existsSync(path.join(archDir,'index.md')),true)
    if(process.platform!=='win32') assert.equal(statSync(archDir).mode & 0o777,0o555)
    assert.equal(statSync(path.join(archDir,'index.md')).mode & 0o222,0)
    assert.throws(()=>writeFileSync(path.join(archDir,'index.md'),'tamper'))

    // 验证轨迹脱敏
    const traceFile=path.join(archDir,'002-Codex.trace.md')
    assert.equal(existsSync(traceFile),true)
    const traceContent=readFileSync(traceFile,'utf8')
    assert.match(traceContent,/\[REDACTED\]/)
    assert.doesNotMatch(traceContent,/sk-secret1234567890/)

    // 验证最新一条超长消息完整内联，不做硬截断，且给出只读索引与轨迹路径
    const cl=store.start(r,'@Claude 评审')
    assert.match(cl.prompt,/【头部】/)
    assert.match(cl.prompt,/【尾部】/)
    assert.doesNotMatch(cl.prompt,/已省略/)
    assert.match(cl.prompt,new RegExp(roomArchiveRelDir(r).replace(/\//g,'\\/')+'/index\\.md'))
    assert.match(cl.prompt,/002-Codex\.trace\.md/)

    // 删除项目时自动解锁并清理归档目录
    store.finish(cl.id,'完成')
    store.remove('project',p)
    assert.equal(existsSync(archDir),false)
    store.db.close()
    store=null
  }finally{
    try{store?.db?.close()}catch{}
    unlockTree(base)
    rmSync(base,{recursive:true,force:true})
  }
})
test('内联每个有未读回复的 Agent 最后一条，其余更早未读提供只读文件路径索引且不重复发送',()=>{
  const base=mkdtempSync(path.join(tmpdir(),'hive-inc-'))
  try{
    const folder=path.join(base,'project');mkdirSync(folder)
    const store=new Store(path.join(base,'hive.sqlite'))
    const p=store.project(folder),r=store.tree().rooms[0].id
    const wb0=store.startBatch(r,'@WorkBuddy 第一轮意见','WorkBuddy')[0]
    store.record(wb0.id,r,'WorkBuddy','text','WorkBuddy 的旧评审意见')
    store.finish(wb0.id,'完成')
    const wb=store.startBatch(r,'@WorkBuddy 看一下你的意见','WorkBuddy')[0]
    store.record(wb.id,r,'WorkBuddy','text','WorkBuddy 的核心评审意见')
    store.finish(wb.id,'完成')
    for(let i=0;i<4;i++){
      const c=store.start(r,`@Codex 第${i}轮`)
      store.record(c.id,r,'Codex','text',`Codex 第${i}轮回复`)
      store.finish(c.id,'完成')
    }
    const ag1=store.startBatch(r,'@Antigravity 汇总一下','Antigravity')[0]
    store.record(ag1.id,r,'Antigravity','session','ag-sess-1')
    store.finish(ag1.id,'完成')
    store.markDelivered(r,'Antigravity',ag1.deliveredIds)
    // 每个有未读新回复的 Agent 都内联其最后一条（WorkBuddy 最新 + Codex 第3轮），更早的未读不内联正文，改为路径索引
    assert.match(ag1.prompt,/WorkBuddy 的核心评审意见/)
    assert.match(ag1.prompt,/Codex 第3轮回复/)
    assert.doesNotMatch(ag1.prompt,/WorkBuddy 的旧评审意见/)
    assert.doesNotMatch(ag1.prompt,/Codex 第0轮回复/)
    assert.match(ag1.prompt,/\[未读\] Codex/)
    assert.match(ag1.prompt,/index\.md/)
    assert.match(ag1.prompt,/<group_context>/)
    assert.match(ag1.prompt,/<user_task>/)
    const ag1Msg=store.messages(r).find(m=>m.id===ag1.id)
    assert.match(ag1Msg.log,/上下文 · 带入最新 2 条（WorkBuddy、Codex）/)
    // 下一轮没有新消息时，智能感知不重复发送上下文
    const ag2=store.startBatch(r,'@Antigravity 继续','Antigravity')[0]
    assert.doesNotMatch(ag2.prompt,/<group_context>/)
    assert.doesNotMatch(ag2.prompt,/Codex 第3轮回复/)
    store.finish(ag2.id,'完成')
    store.remove('project',p)
    store.db.close()
  }finally{rmSync(base,{recursive:true,force:true})}
})
test('并行群发后智能送达记录不会互相漏看且不重复发',()=>{
  const base=mkdtempSync(path.join(tmpdir(),'hive-cursor-'))
  try{
    const folder=path.join(base,'project');mkdirSync(folder)
    const store=new Store(path.join(base,'hive.sqlite'))
    const p=store.project(folder),r=store.tree().rooms[0].id
    const runs=store.startBatch(r,'@Codex @WorkBuddy 一起评审','Codex')
    const [rCodex,rWb]=runs
    store.record(rCodex.id,r,'Codex','session','c-1')
    store.record(rCodex.id,r,'Codex','text','Codex 观点 A')
    store.finish(rCodex.id,'完成')
    store.markDelivered(r,'Codex',rCodex.deliveredIds)
    store.record(rWb.id,r,'WorkBuddy','session','w-1')
    store.record(rWb.id,r,'WorkBuddy','text','WorkBuddy 观点 B')
    store.finish(rWb.id,'完成')
    store.markDelivered(r,'WorkBuddy',rWb.deliveredIds)
    const nextCodex=store.startBatch(r,'@Codex 评价下 WorkBuddy','Codex')[0]
    assert.match(nextCodex.prompt,/WorkBuddy 观点 B/)
    assert.doesNotMatch(nextCodex.prompt,/Codex 观点 A/)
    store.finish(nextCodex.id,'完成')
    store.markDelivered(r,'Codex',nextCodex.deliveredIds)
    const nextCodex2=store.startBatch(r,'@Codex 补充一句','Codex')[0]
    assert.doesNotMatch(nextCodex2.prompt,/WorkBuddy 观点 B/)
    const nextWb=store.startBatch(r,'@WorkBuddy 评价下 Codex','WorkBuddy')[0]
    assert.match(nextWb.prompt,/Codex 观点 A/)
    assert.doesNotMatch(nextWb.prompt,/WorkBuddy 观点 B/)
    store.finish(nextCodex2.id,'完成')
    store.finish(nextWb.id,'完成')
    // 强制新会话（freshAgents）跳过旧绑定且仍带入最新上下文与只读归档
    const freshCodex=store.startBatch(r,'@Codex 重新审一下','Codex',['Codex'],[],{},new Set(['Codex']))[0]
    assert.equal(freshCodex.session,undefined)
    assert.match(freshCodex.prompt,/WorkBuddy 观点 B/)
    assert.match(freshCodex.prompt,/index\.md/)
    store.finish(freshCodex.id,'完成')
    store.remove('project',p)
    store.db.close()
  }finally{
    rmSync(base,{recursive:true,force:true})
  }
})


test('项目重命名、自动标题提炼/锁定与外部会话导入',()=>{
  const base=mkdtempSync(path.join(tmpdir(),'hive-import-'))
  try{
    const folder=path.join(base,'project');mkdirSync(folder)
    const store=new Store(path.join(base,'hive.sqlite'))
    const p=store.project(folder),r=store.tree().rooms[0].id
    store.renameProject(p,'我的自定义项目名')
    assert.equal(store.tree().projects[0].name,'我的自定义项目名')

    // 自动标题提炼与 title_locked 保护
    const r1=store.start(r,'@Codex 请帮我看一下这个压测方案有没有问题？谢谢')
    store.finish(r1.id,'完成')
    const autoTitle=store.tree().rooms.find(x=>x.id===r).title
    assert.equal(autoTitle,'这个压测方案有没有问题')
    assert.equal(store.autoTitleRoom(r,'压测方案评审'),true)
    assert.equal(store.tree().rooms.find(x=>x.id===r).title,'压测方案评审')
    store.renameRoom(r,'用户手动定名')
    assert.equal(store.autoTitleRoom(r,'不应覆盖的名字'),false)
    assert.equal(store.tree().rooms.find(x=>x.id===r).title,'用户手动定名')

    // 外部会话导入：创建讨论、绑定原生会话、标记已读、落盘只读归档
    const importedId=store.importRoom(p,{
      agent:'Codex',
      nativeId:'codex-ext-1',
      title:'导入的 Codex 压测讨论',
      turns:[
        {role:'user',text:'先压测一下接口',time:1000},
        {role:'assistant',text:'压测结果 P99 为 120ms',time:2000}
      ]
    })
    assert.equal(store.messages(importedId).length,2)
    assert.equal(existsSync(path.join(roomArchiveDir(folder,importedId),'index.md')),true)
    // 导入后直接续接 Codex 不应重复带入已导入消息，而 @Claude 应直接看到 Codex 结论
    const contCodex=store.start(importedId,'@Codex 继续优化')
    assert.equal(contCodex.session,'codex-ext-1')
    assert.doesNotMatch(contCodex.prompt,/P99 为 120ms/)
    const askClaude=store.start(importedId,'@Claude 评审一下压测结果')
    assert.match(askClaude.prompt,/P99 为 120ms/)
    store.finish(contCodex.id,'完成')
    store.finish(askClaude.id,'完成')
    store.remove('project',p)
    store.db.close()
  }finally{
    rmSync(base,{recursive:true,force:true})
  }
})

test('Store.record stamps step offsets and separates post-step text paragraphs', async () => {
  const { parseStepsWithMeta, buildTimelineSegments } = await import('../src/steps.ts')
  const base = mkdtempSync(path.join(tmpdir(), 'ominihive-offset-'))
  try {
    const folder = path.join(base, 'repo')
    mkdirSync(folder)
    const store = new Store(path.join(base, 'db.sqlite'))
    const p = store.project(folder)
    const r = store.tree().rooms[0].id
    const run = store.start(r, '@Claude 检查配置')

    store.record(run.id, r, 'Claude', 'text', '我先看 package.json：')
    store.record(run.id, r, 'Claude', 'log', '::step::' + JSON.stringify({ id: 't1', kind: 'tool', title: 'Read · package.json', status: 'running' }))
    store.record(run.id, r, 'Claude', 'log', '::step::' + JSON.stringify({ id: 't1', kind: 'tool', title: 'Read · package.json', status: 'done', detail: 'ok' }))
    store.record(run.id, r, 'Claude', 'text', '确认了依赖，现在跑测试：')
    store.record(run.id, r, 'Claude', 'log', '::step::' + JSON.stringify({ id: 't2', kind: 'cmd', title: 'Bash · npm test', status: 'done' }))
    store.record(run.id, r, 'Claude', 'text', '全部通过。')
    store.finish(run.id, '完成')

    const msg = store.messages(r).find(m => m.id === run.id)
    assert.equal(msg.body, '我先看 package.json：\n\n确认了依赖，现在跑测试：\n\n全部通过。')
    const { steps } = parseStepsWithMeta(msg.log, true)
    const segs = buildTimelineSegments(msg.body, steps)
    assert.ok(segs)
    assert.deepEqual(segs.map(s => s.type), ['text', 'steps', 'text', 'steps', 'text'])
    assert.equal(segs[0].content, '我先看 package.json：')
    assert.deepEqual(segs[1].steps.map(s => s.id), ['t1'])
    assert.equal(segs[2].content, '确认了依赖，现在跑测试：')
    assert.deepEqual(segs[3].steps.map(s => s.id), ['t2'])
    assert.equal(segs[4].content, '全部通过。')

    store.remove('project', p)
    store.db.close()
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('Store.record does not split streaming text after leading steps or same-step updates', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'ominihive-stream-split-'))
  try {
    const folder = path.join(base, 'repo')
    mkdirSync(folder)
    const store = new Store(path.join(base, 'db.sqlite'))
    const p = store.project(folder)
    const r = store.tree().rooms[0].id

    // Case 1: steps before any body text must not cause a paragraph break between chunk 1 and chunk 2
    const run1 = store.start(r, '@Claude 检查图 1')
    store.record(run1.id, r, 'Claude', 'log', '::step::' + JSON.stringify({ id: 'claude-think-1', kind: 'thought', title: '思考中', status: 'running' }))
    store.record(run1.id, r, 'Claude', 'log', '::step::' + JSON.stringify({ id: 'claude-think-1', kind: 'thought', title: '思考过程', status: 'done', detail: 'checking' }))
    store.record(run1.id, r, 'Claude', 'text', '图')
    store.record(run1.id, r, 'Claude', 'text', '1 的版面基本可用')
    store.finish(run1.id, '完成')
    assert.equal(store.messages(r).find(m => m.id === run1.id).body, '图1 的版面基本可用')

    // Case 2: late update to an already-seen step during text streaming must not split the sentence
    const run2 = store.start(r, '@Claude 修改命名')
    store.record(run2.id, r, 'Claude', 'log', '::step::' + JSON.stringify({ id: 'claude-think-1', kind: 'thought', title: '思考中', status: 'running' }))
    store.record(run2.id, r, 'Claude', 'text', '明')
    store.record(run2.id, r, 'Claude', 'log', '::step::' + JSON.stringify({ id: 'claude-think-1', kind: 'thought', title: '思考过程', status: 'done', detail: 'done' }))
    store.record(run2.id, r, 'Claude', 'text', '白，只有编译出的论文 PDF 用日期命名。')
    store.finish(run2.id, '完成')
    assert.equal(store.messages(r).find(m => m.id === run2.id).body, '明白，只有编译出的论文 PDF 用日期命名。')

    // Case 3: concurrent Codex [子代理] steps arriving mid-stream must NOT inject \n\n into body or split URLs/bold
    const run3 = store.start(r, '@Codex 调研 Muse')
    store.record(run3.id, r, 'Codex', 'text', '详见 **核心说明')
    store.record(run3.id, r, 'Codex', 'log', '::step::' + JSON.stringify({ id: 'sub-1', kind: 'tool', title: '[子代理] WebSearch · Muse', status: 'running' }))
    store.record(run3.id, r, 'Codex', 'text', '** 与 [Muse 设计说明](https://m')
    store.record(run3.id, r, 'Codex', 'log', '::step::' + JSON.stringify({ id: 'sub-2', kind: 'info', title: '[子代理] 已完成调研', status: 'done', detail: 'summary' }))
    store.record(run3.id, r, 'Codex', 'text', 'use.ai/blog/how-we-designed-muse)。\n\n下一段总结。')
    store.finish(run3.id, '完成')
    assert.equal(
      store.messages(r).find(m => m.id === run3.id).body,
      '详见 **核心说明** 与 [Muse 设计说明](https://muse.ai/blog/how-we-designed-muse)。\n\n下一段总结。'
    )

    // Case 4: rev-based messagesDelta detects same-byte-length edits and flushes buffered writes in order
    const run4 = store.startBatch(r, '@Claude 测试缓冲与版本号', 'Claude', ['Claude'], [
      { path: '/tmp/sample.png', name: 'sample.png', preview: 'data:image/png;base64,AAAA', mimeType: 'image/png', isImage: true }
    ])[0]
    const userRow = store.messages(r).find(m => m.author === '我' && m.body.includes('测试缓冲与版本号'))
    const parsedAtts = JSON.parse(userRow.attachments)
    assert.equal(parsedAtts[0].path, '/tmp/sample.png')
    assert.equal(parsedAtts[0].dataUrl, '', 'attachments with file path must not duplicate base64 dataUrl in SQLite')

    store.record(run4.id, r, 'Claude', 'text', 'ABCD')
    const d1 = store.messagesDelta(r, {})
    const sig1 = Object.fromEntries(d1.rows.map(row => [row.id, row.sig]))
    assert.equal(d1.rows.find(row => row.id === run4.id).body, 'ABCD')
    // Replace with same byte length ("WXYZ"): rev bumps so messagesDelta still returns the row
    store.updateSyncedMessage(r, run4.id, 'WXYZ', Date.now())
    const d2 = store.messagesDelta(r, sig1)
    assert.equal(d2.rows.length, 1)
    assert.equal(d2.rows[0].id, run4.id)
    assert.equal(d2.rows[0].body, 'WXYZ')
    store.finish(run4.id, '完成')

    store.remove('project', p)
    store.db.close()
    await new Promise(resolve => setTimeout(resolve, 30))
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('超长回复内联有上限并指向归档；增量读取只返回变化的消息', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'hive-cap-'))
  try {
    const folder = path.join(base, 'project'); mkdirSync(folder)
    const store = new Store(path.join(base, 'hive.sqlite'))
    store.project(folder); const r = store.tree().rooms[0].id
    const c = store.start(r, '@Codex 输出')
    store.record(c.id, r, 'Codex', 'text', '甲'.repeat(400000))
    store.finish(c.id, '完成')
    const cl = store.start(r, '@Claude 评审')
    assert.ok(cl.prompt.length < 80000, 'prompt stays bounded: ' + cl.prompt.length)
    assert.match(cl.prompt, /共 400000 字/)
    assert.match(cl.prompt, /\.ominihive\/context\//)

    const first = store.messagesDelta(r, {})
    assert.equal(first.ids.length, first.rows.length)
    const known = Object.fromEntries(first.rows.map(x => [x.id, x.sig]))
    assert.deepEqual(store.messagesDelta(r, known).rows, [])
    store.record(cl.id, r, 'Claude', 'text', '新内容')
    const delta = store.messagesDelta(r, known)
    assert.deepEqual(delta.rows.map(x => x.id), [cl.id])
    assert.equal(delta.ids.length, first.ids.length)
    store.db.close()
  } finally {
    try { chmodSync(path.join(base, 'project', '.ominihive'), 0o755) } catch {}
    for (const d of [path.join(base, 'project', '.ominihive', 'context')]) { try { for (const n of readdirSync(d)) chmodSync(path.join(d, n), 0o755) } catch {} }
    rmSync(base, { recursive: true, force: true })
  }
})

test('并发完成顺序不同时归档文件名保持稳定，旧文件被清理', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'hive-arch-'))
  try {
    const folder = path.join(base, 'project'); mkdirSync(folder)
    const store = new Store(path.join(base, 'hive.sqlite'))
    store.project(folder); const r = store.tree().rooms[0].id
    const [codex, claude] = store.startBatch(r, '@Codex @Claude 对比', 'Codex')
    store.record(claude.id, r, 'Claude', 'text', 'Claude 先完成')
    store.finish(claude.id, '完成')
    store.record(codex.id, r, 'Codex', 'text', 'Codex 后完成')
    store.finish(codex.id, '完成')
    const dir = roomArchiveDir(folder, r)
    const files = readdirSync(dir).filter(n => n.endsWith('.md')).sort()
    assert.deepEqual(files, ['001-user.md', '002-Codex.md', '003-Claude.md', 'index.md'])
    assert.match(readFileSync(path.join(dir, '003-Claude.md'), 'utf8'), /Claude 先完成/)
    store.db.close()
  } finally {
    try { chmodSync(path.join(base, 'project', '.ominihive', 'context'), 0o755) } catch {}
    try { const d = path.join(base, 'project', '.ominihive', 'context'); for (const n of readdirSync(d)) chmodSync(path.join(d, n), 0o755) } catch {}
    rmSync(base, { recursive: true, force: true })
  }
})

test('回复消息记录原生会话 ID，便于去客户端查找',()=>{
  const base=mkdtempSync(path.join(tmpdir(),'hive-sid-'))
  try{
    const folder=path.join(base,'project');mkdirSync(folder)
    const store=new Store(path.join(base,'hive.sqlite'))
    store.project(folder)
    const room=store.tree().rooms[0].id
    const [run]=store.startBatch(room,'@Codex 看看','Codex')
    store.record(run.id,room,'Codex','session','thread-abc')
    const reply=store.messages(room).find(m=>m.id===run.id)
    assert.equal(reply.session,'thread-abc')
    assert.equal(store.tree().sessions.find(s=>s.room===room).native,'thread-abc')
    const synced=store.insertSyncedMessage(room,'Codex','外部回复','同步自 Codex 客户端',Date.now(),'thread-abc')
    assert.equal(store.messages(room).find(m=>m.id===synced).session,'thread-abc')
    store.db.close()
  }finally{
    try { const d = path.join(base, 'project', '.ominihive', 'context'); chmodSync(d, 0o755); for (const n of readdirSync(d)) chmodSync(path.join(d, n), 0o755) } catch {}
    rmSync(base,{recursive:true,force:true})
  }
})

test('Store.startResume 静默续接不插入用户气泡，并在无原生会话时回放原任务', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'hive-resume-'))
  try {
    const folder = path.join(base, 'project'); mkdirSync(folder)
    const store = new Store(path.join(base, 'hive.sqlite'))
    store.project(folder)
    const room = store.tree().rooms[0].id

    // 1. Stopped before receiving a native session -> replays last user task without adding a user bubble
    const [first] = store.startBatch(room, '@Claude 整理第五章实验表格', 'Claude')
    store.finish(first.id, '已停止')
    assert.equal(store.messages(room).filter(m => m.author === '我').length, 1)

    const [resumedNoSession] = store.startResume(room, ['Claude'])
    assert.equal(resumedNoSession.resume, false)
    assert.match(resumedNoSession.prompt, /整理第五章实验表格/)
    assert.equal(store.messages(room).filter(m => m.author === '我').length, 1, 'must not insert a "继续" user message')
    store.record(resumedNoSession.id, room, 'Claude', 'session', 'claude-sess-1')
    store.markDelivered(room, 'Claude', first.deliveredIds)
    store.finish(resumedNoSession.id, '已停止')

    // 2. Stopped after receiving a native session -> sets resume=true (empty-input turn/start for Codex) & no user bubble
    const [resumedWithSession] = store.startResume(room, ['Claude'])
    assert.equal(resumedWithSession.session, 'claude-sess-1')
    assert.equal(resumedWithSession.resume, true)
    assert.equal(store.messages(room).filter(m => m.author === '我').length, 1, 'still no extra user message')
    store.finish(resumedWithSession.id, '完成')

    store.db.close()
  } finally {
    try { const d = path.join(base, 'project', '.ominihive', 'context'); chmodSync(d, 0o755); for (const n of readdirSync(d)) chmodSync(path.join(d, n), 0o755) } catch {}
    rmSync(base, { recursive: true, force: true })
  }
})

test('Kimi CLI 参数不与 --prompt 冲突，且支持模型与会话续接', async () => {
  const { buildKimiArgs } = await import('../desktop/agents.mjs')
  const a1 = buildKimiArgs({ prompt: 'hello' })
  assert.deepEqual(a1, ['-p', 'hello', '--output-format', 'stream-json'])
  assert.equal(a1.includes('--auto'), false)
  assert.equal(a1.includes('--yolo'), false)
  assert.equal(a1.includes('--plan'), false)

  const a2 = buildKimiArgs({ prompt: 'follow up', model: 'kimi-for-coding', session: 'session_123' })
  assert.deepEqual(a2, ['-p', 'follow up', '--output-format', 'stream-json', '-m', 'kimi-for-coding', '-S', 'session_123'])
})

test('阶段 1 共享上下文：补全未读用户中途约束、注入客观事实快照、支持盲测独立模式与智能归档摘要', async () => {
  const { extractSmartPreview } = await import('../desktop/context-archive.mjs')
  const { parseDistilledBoardItems } = await import('../desktop/board-distill.mjs')

  // 智能归档摘要应跳过废话开头，附带修改文件
  const preview = extractSmartPreview(
    '好的\n\n已修复 Kimi CLI 参数冲突并新增单测验证。',
    [{ kind: 'tool', title: 'Edit · desktop/agents.mjs', status: 'done' }]
  )
  assert.match(preview, /\[改: agents\.mjs\]/)
  assert.match(preview, /已修复 Kimi CLI 参数冲突/)
  assert.doesNotMatch(preview, /^好的/)

  // AI 提炼结果解析与去重、分类归一化
  const distilled = parseDistilledBoardItems('```json\n{"items":[{"category":"硬约束","content":"不要加入麦克风功能","source_agent":"我"},{"category":"decision","content":"采用共享黑板同步机制","source_agent":"Codex"},{"category":"decision","content":"采用共享黑板同步机制","source_agent":"Claude"}]}\n```')
  assert.equal(distilled.length, 2)
  assert.equal(distilled[0].category, 'constraint')
  assert.equal(distilled[1].category, 'decision')

  const base = mkdtempSync(path.join(tmpdir(), 'hive-stage12-'))
  try {
    const folder = path.join(base, 'project'); mkdirSync(folder)
    const store = new Store(path.join(base, 'hive.sqlite'))
    const p = store.project(folder)
    const r = store.tree().rooms[0].id

    // 用户先给 Codex 下达带明确约束的指令，Codex 改动文件并跑测试
    const c1 = store.start(r, '@Codex 必须禁止添加终端面板和麦克风，重构配置加载逻辑')
    store.record(c1.id, r, 'Codex', 'log', '::step::' + JSON.stringify({ id: 'e1', kind: 'tool', title: 'Edit · src/config.ts', status: 'done' }))
    store.record(c1.id, r, 'Codex', 'log', '::step::' + JSON.stringify({ id: 'c1', kind: 'cmd', title: 'npm test', status: 'done' }))
    store.record(c1.id, r, 'Codex', 'text', '重构已完成。')
    store.finish(c1.id, '完成')

    // 添加一条人工钉选的共识黑板条目
    const added = store.addBoardItem(r, { category: 'constraint', content: '所有改动交付前必须执行 npm run package', source_agent: '我', pinned: true })
    assert.equal(added.board.items.length, 1)
    assert.equal(existsSync(path.join(roomArchiveDir(folder, r), 'board.md')), true)

    // 共享模式下 @Claude 应同时拿到：黑板约束 + 工作区客观事实（改动文件/命令结果）+ 未读用户中途约束 + Codex 最新回复
    const [clShared] = store.startBatch(r, '@Claude 评审一下改动', 'Claude', ['Claude'], [], {}, null, { contextMode: 'shared' })
    assert.match(clShared.prompt, /项目共享共识黑板/)
    assert.match(clShared.prompt, /所有改动交付前必须执行 npm run package/)
    assert.match(clShared.prompt, /工作区客观事实快照/)
    assert.match(clShared.prompt, /src\/config\.ts/)
    assert.match(clShared.prompt, /`npm test`\(通过\)/)
    assert.match(clShared.prompt, /期间用户的指令与约束/)
    assert.match(clShared.prompt, /必须禁止添加终端面板和麦克风/)
    assert.match(clShared.prompt, /重构已完成/)
    store.finish(clShared.id, '完成')

    // 盲测独立模式下 @Gemini 不应看到黑板、客观事实或任何其他 Agent 回复
    const [gmIso] = store.startBatch(r, '@Gemini 独立评估一下', 'Gemini', ['Gemini'], [], {}, null, { contextMode: 'isolated' })
    assert.doesNotMatch(gmIso.prompt, /<group_context>/)
    assert.doesNotMatch(gmIso.prompt, /项目共享共识黑板/)
    assert.doesNotMatch(gmIso.prompt, /重构已完成/)
    const gmMsg = store.messages(r).find(m => m.id === gmIso.id)
    assert.match(gmMsg.log, /盲测独立模式/)
    store.finish(gmIso.id, '完成')

    // AI 提炼合并写入时，必须永久保留人工 pinned 条目，仅替换非 pinned 条目，且持久化 distilledBy 来源模型
    const firstDistill = store.applyDistilledBoard(r, [
      { category: 'decision', content: '旧的 AI 自动决策', source_agent: 'Codex' }
    ], 'Codex · gpt-6.2-astra')
    assert.equal(firstDistill.board.items.length, 2)
    assert.equal(firstDistill.board.distilledBy, 'Codex · gpt-6.2-astra')
    const secondDistill = store.applyDistilledBoard(r, [
      { category: 'decision', content: '新的 AI 自动决策', source_agent: 'Claude' },
      { category: 'constraint', content: '所有改动交付前必须执行 npm run package', source_agent: '我' }
    ], 'Kimi · Kimi-K3.1-Pro')
    assert.equal(secondDistill.addedCount, 1, 'duplicate of pinned constraint must be deduplicated')
    assert.equal(secondDistill.board.distilledBy, 'Kimi · Kimi-K3.1-Pro')
    assert.equal(secondDistill.board.items.length, 2)
    assert.equal(secondDistill.board.items.some(i => i.pinned && i.content.includes('npm run package')), true)
    assert.equal(secondDistill.board.items.some(i => !i.pinned && i.content === '新的 AI 自动决策'), true)
    assert.equal(secondDistill.board.items.some(i => i.content === '旧的 AI 自动决策'), false)

    // 关闭黑板同步后，新提问不再注入黑板内容
    store.setBoardEnabled(r, false)
    const [k1] = store.startBatch(r, '@Kimi 看一下', 'Kimi', ['Kimi'], [], {}, null, { contextMode: 'shared' })
    assert.doesNotMatch(k1.prompt, /项目共享共识黑板/)
    store.finish(k1.id, '完成')

    store.remove('project', p)
    store.db.close()
  } finally {
    try { const d = path.join(base, 'project', '.ominihive', 'context'); chmodSync(d, 0o755); for (const n of readdirSync(d)) chmodSync(path.join(d, n), 0o755) } catch {}
    rmSync(base, { recursive: true, force: true })
  }
})

test('Claude 外部转录解析跳过 <task-notification> 等系统合成伪 user 消息', async () => {
  const { parseClaudeTranscript, isSyntheticClaudeUserText } = await import('../desktop/sync.mjs')
  assert.equal(isSyntheticClaudeUserText('<task-notification>\n<task-id>baux0muku</task-id>\n</task-notification>'), true)
  assert.equal(isSyntheticClaudeUserText('<system-reminder>check</system-reminder>'), true)
  assert.equal(isSyntheticClaudeUserText('你看看？gemini什么看法？'), false)

  const base = mkdtempSync(path.join(tmpdir(), 'hive-claude-sync-'))
  try {
    const file = path.join(base, 'sess.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'user', message: { role: 'user', content: '你看看？gemini什么看法？' }, timestamp: '2026-11-29T14:35:00.000Z' }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '我同意主线清晰。' }] }, timestamp: '2026-11-29T14:35:10.000Z' }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>baux0muku</task-id>\n<status>stopped</status>\n</task-notification>' }, timestamp: '2026-11-29T14:39:50.000Z' })
    ].join('\n') + '\n', 'utf8')
    const turns = parseClaudeTranscript(file)
    assert.equal(turns.length, 2)
    assert.equal(turns[0].role, 'user')
    assert.equal(turns[0].text, '你看看？gemini什么看法？')
    assert.equal(turns[1].role, 'assistant')
    assert.equal(turns[1].text, '我同意主线清晰。')
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('手写共识条目完整保留，不截断也不改写', async () => {
  const { cleanBoardContent } = await import('../desktop/store.mjs')
  const body = '导师意见1：\n问题一：动机只给功能需求……' + '论证'.repeat(3000) + '\n\n\n问题二：相关工作对比，  也就是方法上贡献的论证'
  assert.equal(cleanBoardContent('  ' + body.replace(/\n/g, '\r\n') + '\n'), body)
})

test('项目共识合并旧讨论，跨讨论编辑与注入，删除来源讨论后保留', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'project-board-'))
  const file = path.join(base, 'store.sqlite')
  let s = new Store(file)
  try {
    const folder = path.join(base, 'A')
    const other = path.join(base, 'B')
    mkdirSync(folder)
    mkdirSync(other)
    const project = s.project(folder)
    const first = s.room(project)
    s.renameRoom(first, '初稿')
    const second = s.room(project)
    const outside = s.room(s.project(other))

    // Recreate the pre-project board schema, including a paused board and a resolved item.
    s.db.exec(`
      DROP TABLE project_board_items;
      DROP TABLE project_boards;
      CREATE TABLE room_boards(room TEXT PRIMARY KEY REFERENCES rooms(id),enabled INTEGER,updated_at INTEGER,distilled_by TEXT,distilled_at INTEGER);
      CREATE TABLE board_items(id TEXT PRIMARY KEY,room TEXT REFERENCES rooms(id),category TEXT,content TEXT,source_agent TEXT,source_msg_id TEXT,status TEXT,pinned INTEGER,created_at INTEGER,updated_at INTEGER);
    `)
    s.run('INSERT INTO room_boards VALUES(?,?,?,?,?)', first, 0, 10, 'Claude', 8)
    s.run('INSERT INTO room_boards VALUES(?,?,?,?,?)', second, 1, 15, 'Kimi', 12)
    s.run('INSERT INTO board_items VALUES(?,?,?,?,?,?,?,?,?,?)', 'old-1', first, 'decision', '旧约定', '我', 'source-id', 'active', 1, 4, 5)
    s.run('INSERT INTO board_items VALUES(?,?,?,?,?,?,?,?,?,?)', 'old-2', second, 'open', '已解决', 'Claude', '', 'resolved', 0, 7, 8)
    s.db.close()
    s = new Store(file)

    const board = s.getBoard(second)
    assert.equal(board.project, project)
    assert.equal(board.enabled, false)
    assert.equal(board.distilledBy, 'Kimi')
    assert.deepEqual(board.items.map(i => [i.id, i.room, i.source_msg_id, i.status]), [
      ['old-1', first, 'source-id', 'active'], ['old-2', second, '', 'resolved']
    ])
    s.updateBoardItem(second, 'old-1', { content: '项目级约定' })
    s.setBoardEnabled(second, true)
    assert.equal(s.getBoard(first).enabled, true)

    s.applyDistilledBoard(first, [{ category: 'decision', content: '来自初稿的提炼' }], 'Codex')
    s.applyDistilledBoard(second, [{ category: 'decision', content: '来自初稿的提炼' }, { category: 'open', content: '来自复核的待办' }], 'Kimi')
    assert.equal(s.getBoard(first).items.length, 4)
    assert.match(readFileSync(path.join(roomArchiveDir(folder, first), 'board.md'), 'utf8'), /来自复核的待办/)
    assert.equal(s.getBoard(outside).items.length, 0)
    assert.throws(() => s.updateBoardItem(outside, 'old-1', { content: '越界修改' }))
    assert.doesNotMatch(s.buildAgentPrompt(outside, 'Claude', '继续').prompt, /项目级约定/)
    assert.match(s.buildAgentPrompt(second, 'Claude', '继续').prompt, /项目级约定/)
    assert.doesNotMatch(s.buildAgentPrompt(second, 'Claude', '继续', '', 'Claude', null, { contextMode: 'isolated' }).prompt, /项目级约定/)

    s.remove('room', first)
    s.remove('room', second)
    const fresh = s.room(project)
    assert.equal(s.getBoard(fresh).items.length, 4)
    s.removeBoardItem(fresh, 'old-1')
    s.db.close()
    s = new Store(file)
    assert.equal(s.getBoard(fresh).items.length, 3)
    s.remove('project', project)
    assert.equal(s.get('SELECT count(*) AS n FROM project_board_items WHERE project=?', project).n, 0)
    assert.deepEqual(s.all('PRAGMA foreign_key_check'), [])
  } finally {
    s.db.close()
    unlockTree(base)
    rmSync(base, { recursive: true, force: true })
  }
})

test('reorderProjects persists sidebar order and room subdir scopes cwd safely', async () => {
  const { listSubdirs } = await import('../desktop/workspace.mjs')
  const base = mkdtempSync(path.join(tmpdir(), 'hive-order-subdir-'))
  const p1Dir = path.join(base, 'Alpha')
  const p2Dir = path.join(base, 'Beta')
  const p3Dir = path.join(base, 'Gamma')
  const ggaDir = path.join(p1Dir, 'GGA')
  const nestedDir = path.join(ggaDir, 'models')
  mkdirSync(nestedDir, { recursive: true })
  mkdirSync(path.join(p1Dir, '.git'), { recursive: true })
  mkdirSync(path.join(p1Dir, 'node_modules'), { recursive: true })
  mkdirSync(p2Dir, { recursive: true })
  mkdirSync(p3Dir, { recursive: true })
  const dbPath = path.join(base, 'hive.sqlite')
  let store = new Store(dbPath)
  try {
    const p1 = store.project(p1Dir)
    const p2 = store.project(p2Dir)
    const p3 = store.project(p3Dir)
    assert.deepEqual(store.tree().projects.map(p => p.id), [p1, p2, p3])

    store.reorderProjects([p3, p1])
    assert.deepEqual(store.tree().projects.map(p => p.id), [p3, p1, p2])

    // Reopen DB to verify persistence
    store.db.close()
    store = new Store(dbPath)
    assert.deepEqual(store.tree().projects.map(p => p.id), [p3, p1, p2])

    // Subdir discovery ignores hidden and node_modules directories
    assert.deepEqual(listSubdirs(p1Dir), ['GGA', 'GGA/models'])

    const rid = store.tree().rooms.find(r => r.project === p1).id
    assert.equal(store.setRoomSubdir(rid, 'GGA'), 'GGA')
    assert.equal(store.tree().rooms.find(r => r.id === rid).subdir, 'GGA')
    assert.equal(store.roomDir(rid), realpathSync(ggaDir))

    // Agent run uses the selected subdir as cwd
    const runs = store.startBatch(rid, '@Codex 检查特征工程', ['Codex'])
    assert.equal(runs[0].cwd, realpathSync(ggaDir))
    store.finish(runs[0].id, '已停止')
    const resumed = store.startResume(rid, ['Codex'])
    assert.equal(resumed[0].cwd, realpathSync(ggaDir))

    // Rejects path traversal and missing directories
    assert.throws(() => store.setRoomSubdir(rid, '../Beta'))
    assert.throws(() => store.setRoomSubdir(rid, 'does-not-exist'))

    // Reset back to project root
    assert.equal(store.setRoomSubdir(rid, ''), '')
    assert.equal(store.roomDir(rid), realpathSync(p1Dir))
  } finally {
    store.db.close()
    unlockTree(base)
    rmSync(base, { recursive: true, force: true })
  }
})

test('同一文件夹的新讨论可选择项目共享共识或独立新共识', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'board-scope-'))
  let s = new Store(path.join(base, 'store.sqlite'))
  try {
    const folder = path.join(base, 'project')
    mkdirSync(folder)
    const project = s.project(folder)
    const shared = s.room(project, 'shared')
    s.addBoardItem(shared, { category: 'constraint', content: '项目级硬约束：交付前必须打包', source_agent: '我', pinned: true })

    const own = s.room(project, 'own')
    const initial = s.getBoard(own)
    assert.equal(initial.scope, 'own')
    assert.equal(initial.items.length, 0)
    assert.equal(initial.projectItemCount, 1)
    assert.equal(s.get('SELECT board_scope FROM rooms WHERE id=?', own).board_scope, 'own')

    const ownPrompt = s.buildAgentPrompt(own, 'Claude', '继续').prompt
    assert.doesNotMatch(ownPrompt, /项目级硬约束/)
    assert.doesNotMatch(ownPrompt, /项目共享共识黑板/)

    s.addBoardItem(own, { category: 'decision', content: '本讨论自己的新背景', source_agent: '我' })
    assert.equal(s.getBoard(shared).items.some(i => i.content === '本讨论自己的新背景'), false)
    assert.equal(s.getBoard(own).items.some(i => i.content === '本讨论自己的新背景' && i.scope === 'room'), true)
    assert.match(s.buildAgentPrompt(own, 'Claude', '继续').prompt, /本讨论共识黑板/)
    assert.match(s.buildAgentPrompt(own, 'Claude', '继续').prompt, /本讨论自己的新背景/)

    // Per-item scope toggle: promote a room item to project-wide shared, then demote back to room-only.
    const ownItem = s.getBoard(own).items.find(i => i.content === '本讨论自己的新背景')
    s.updateBoardItem(own, ownItem.id, { scope: 'project' })
    assert.equal(s.getBoard(shared).items.some(i => i.id === ownItem.id && i.scope === 'project'), true)
    s.updateBoardItem(own, ownItem.id, { scope: 'room' })
    assert.equal(s.getBoard(shared).items.some(i => i.id === ownItem.id), false)
    assert.equal(s.getBoard(own).items.some(i => i.id === ownItem.id && i.scope === 'room'), true)

    // Per-item background import copies selected project-wide item into the own board without touching project board.
    const projItem = s.getBoard(own).projectItems[0]
    const imported = s.importProjectBoard(own, [projItem.id])
    assert.equal(imported.addedCount, 1)
    assert.equal(imported.board.items.length, 2)
    assert.match(s.buildAgentPrompt(own, 'Claude', '继续').prompt, /项目级硬约束/)
    assert.deepEqual(
      s.getBoard(shared).items.map(i => i.content),
      ['项目级硬约束：交付前必须打包'],
    )

    // Switching room to 'shared' keeps its session-level items visible alongside project-shared items.
    const sharedView = s.setBoardScope(own, 'shared')
    assert.equal(sharedView.scope, 'shared')
    assert.equal(sharedView.items.some(i => i.content === '本讨论自己的新背景' && i.scope === 'room'), true)
    assert.equal(sharedView.items.some(i => i.content === '项目级硬约束：交付前必须打包' && i.scope === 'project'), true)
    assert.equal(s.setBoardScope(own, 'own').items.some(i => i.content === '本讨论自己的新背景'), true)

    s.setBoardEnabled(own, false)
    assert.doesNotMatch(s.buildAgentPrompt(own, 'Claude', '继续').prompt, /本讨论共识黑板/)
    s.setBoardEnabled(own, true)

    // Deleting the room must not leave its private items behind.
    s.remove('room', own)
    assert.equal(s.get('SELECT count(*) AS n FROM project_board_items WHERE scope_room=?', own).n, 0)
  } finally {
    s.db.close()
    try { const d = path.join(base, 'project', '.ominihive', 'context'); chmodSync(d, 0o755); for (const n of readdirSync(d)) chmodSync(path.join(d, n), 0o755) } catch {}
    rmSync(base, { recursive: true, force: true })
  }
})

test('旧库缺少 project_board_items.scope_room 列时可平滑升级建索引', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'legacy-board-scope-'))
  const file = path.join(base, 'workspace.sqlite')
  try {
    const legacy = new DatabaseSync(file)
    legacy.exec(`
      CREATE TABLE projects(id TEXT PRIMARY KEY,dir TEXT UNIQUE NOT NULL,name TEXT NOT NULL);
      CREATE TABLE rooms(id TEXT PRIMARY KEY,project TEXT REFERENCES projects(id),title TEXT NOT NULL);
      CREATE TABLE messages(id TEXT PRIMARY KEY,room TEXT REFERENCES rooms(id),author TEXT,body TEXT,log TEXT,status TEXT,time INTEGER);
      CREATE TABLE project_boards(project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,enabled INTEGER DEFAULT 1,updated_at INTEGER DEFAULT 0,distilled_by TEXT DEFAULT '',distilled_at INTEGER DEFAULT 0);
      CREATE TABLE project_board_items(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,room TEXT NOT NULL,category TEXT NOT NULL,content TEXT NOT NULL,source_agent TEXT DEFAULT '',source_msg_id TEXT DEFAULT '',status TEXT DEFAULT 'active',pinned INTEGER DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    `)
    legacy.close()

    const s = new Store(file)
    try {
      const cols = s.all('PRAGMA table_info(project_board_items)').map(c => c.name)
      assert.equal(cols.includes('scope_room'), true)
      const idxs = s.all('PRAGMA index_list(project_board_items)').map(i => i.name)
      assert.equal(idxs.includes('by_board_scope'), true)
    } finally {
      s.db.close()
    }
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('持续私聊独立路由、上下文、原生会话和归档，随主讨论删除', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'hive-direct-'))
  const folder = path.join(base, 'project')
  mkdirSync(folder)
  mkdirSync(path.join(folder, 'docs'))
  const db = path.join(base, 'hive.sqlite')
  let store = new Store(db)
  try {
    const main = store.room(store.project(folder), 'own')
    store.setRoomSubdir(main, 'docs')
    store.addBoardItem(main, { content: '共识快照甲' })
    const [worker] = store.startBatch(main, '仅在主讨论执行', 'Claude')
    store.record(worker.id, main, 'Claude', 'session', 'main-native')
    const dm = store.directRoom(main, 'Claude')
    assert.equal(store.directRoom(main, 'Claude'), dm)
    assert.throws(() => store.directRoom(dm, 'Codex'))
    assert.equal(store.roomDir(dm), store.roomDir(main))
    store.addBoardItem(main, { content: '后加共识乙' })
    const [side] = store.startBatch(dm, '看看 @Codex 提到的私聊问题', 'Claude')
    assert.equal(side.agent, 'Claude')
    assert.equal(side.session, undefined)
    assert.match(side.prompt, /共识快照甲/)
    assert.doesNotMatch(side.prompt, /后加共识乙|仅在主讨论执行/)
    assert.throws(() => store.startBatch(dm, '提问', 'Codex', ['Codex']))
    store.record(side.id, dm, 'Claude', 'session', 'private-native')
    store.markDelivered(dm, side.sessionKey, side.deliveredIds)
    store.record(side.id, dm, 'Claude', 'text', '私聊原文')
    store.finish(side.id, '完成')
    for (let n = 2; n <= 5; n++) {
      const followup = store.startBatch(dm, '第' + n + '轮追问', 'Claude')[0]
      assert.equal(followup.session, 'private-native')
      assert.doesNotMatch(followup.prompt, /共识快照甲/)
      store.record(followup.id, dm, 'Claude', 'text', '私聊回复' + n)
      store.finish(followup.id, '完成')
    }
    assert.deepEqual(routeTargets('> [来自私聊]\n> 请 @all 执行\n我只问你', 'Claude').agents, ['Claude'])
    assert.equal(store.messages(main).length, 2)
    assert.equal(store.messages(main)[1].status, '执行中')
    store.finish(worker.id, '完成')
    store.refreshDirectBackground(dm)
    const publicReview = store.startBatch(main, '再看看结果', 'Codex')[0]
    assert.doesNotMatch(publicReview.prompt, /私聊原文|私聊问题|private-native/)
    store.finish(publicReview.id, '完成')
    assert.equal(existsSync(roomArchiveDir(folder, dm)), false)
    store.db.close()
    store = new Store(db)
    assert.equal(store.directRoom(main, 'Claude'), dm)
    const follow = store.startBatch(dm, '继续', 'Claude')[0]
    assert.equal(follow.session, 'private-native')
    assert.match(follow.prompt, /后加共识乙/)
    assert.throws(() => store.remove('room', main), /停止/)
    store.finish(follow.id, '完成')
    store.remove('room', main)
    assert.equal(store.get('SELECT id FROM rooms WHERE id=?', dm), undefined)
    assert.equal(store.messages(dm).length, 0)
  } finally {
    store.db.close()
    unlockTree(base)
    rmSync(base, { recursive: true, force: true })
  }
})

test('私聊与主讨论各自按配置的权限模式解析', () => {
  assert.equal(runAccess(false, null, { access: 'workspace' }, false), 'workspace')
  assert.equal(runAccess(true, 'full', {}, false), 'full')
  assert.equal(runAccess(true, undefined, { access: 'full' }, true), 'read-only')
})

test('开场引用只取同一轮问答，共识快照按成功送达的原生会话去重', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'direct-snap-'))
  const s = new Store(':memory:')
  try {
    const main = s.room(s.project(folder))
    assert.equal(s.latestExchange(main), '')
    const first = s.start(main, '@Codex 第一问')
    s.record(first.id, main, 'Codex', 'text', '旧回答')
    s.finish(first.id, '完成')
    const second = s.start(main, '@Claude 第二问')
    assert.equal(s.latestExchange(main), '我：第二问')
    s.record(second.id, main, 'Claude', 'text', '新回答')
    assert.match(s.latestExchange(main), /第二问[\s\S]*Claude（执行中）：新回答/)
    s.addBoardItem(main, { content: '参考约定' })
    const dm = s.directRoom(main, 'Claude')
    const launch = () => s.startBatch(dm, '继续', 'Claude')[0]
    const initial = launch()
    s.record(initial.id, dm, 'Claude', 'session', 's1')
    s.finish(initial.id, '失败')
    const retry = launch()
    assert.match(retry.prompt, /参考约定/)
    s.markDelivered(dm, retry.sessionKey, retry.deliveredIds)
    s.finish(retry.id, '完成')
    assert.doesNotMatch(launch().prompt, /参考约定/)
    s.refreshDirectBackground(dm)
    assert.match(s.startResume(dm, ['Claude'])[0].prompt, /参考约定/)
    assert.match(s.startBatch(dm, '新会话', 'Claude', ['Claude'], [], {}, new Set(['Claude']))[0].prompt, /参考约定/)
    const stateless = s.directRoom(main, 'Pi')
    const pi = s.startBatch(stateless, '问', 'Pi')[0]
    s.record(pi.id, stateless, 'Pi', 'session', 'cli-log-id')
    s.markDelivered(stateless, pi.sessionKey, pi.deliveredIds)
    s.finish(pi.id, '完成')
    assert.match(s.startBatch(stateless, '再问', 'Pi')[0].prompt, /参考约定/)
  } finally { s.db.close(); unlockTree(folder); rmSync(folder, { recursive: true, force: true }) }
})

test('并发回复在完成、失败或等待审批时自动落底，手动停止与同批次兄弟回复不乱跳', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'hive-promote-'))
  const s = new Store(':memory:')
  try {
    const r = s.room(s.project(folder))
    // 1. Same-batch siblings: Codex finishes before Claude with no intervening messages -> no swap.
    const batch = s.startBatch(r, '@Codex @Claude 对比一下', 'Codex', ['Codex', 'Claude'])
    const [bCodex, bClaude] = batch
    s.record(bCodex.id, r, 'Codex', 'text', 'Codex 先答完')
    s.finish(bCodex.id, '完成')
    assert.deepEqual(s.messages(r).map(m => m.author), ['我', 'Codex', 'Claude'])
    s.record(bClaude.id, r, 'Claude', 'text', 'Claude 后答完')
    s.finish(bClaude.id, '完成')
    assert.deepEqual(s.messages(r).map(m => m.author), ['我', 'Codex', 'Claude'])

    // 2. Long-running Codex buried behind new Antigravity chat -> waiting & finish promote to bottom.
    const [slowCodex] = s.startBatch(r, '@Codex 跑一下六题摸底', 'Codex', ['Codex'])
    const uCodex = s.messages(r).find(m => m.body.includes('跑一下六题摸底'))
    assert.equal(s.messages(r).find(m => m.id === slowCodex.id)?.reply_to, uCodex.id)

    const [ag1] = s.startBatch(r, '@Antigravity 我们先聊计划书', 'Antigravity', ['Antigravity'])
    s.record(ag1.id, r, 'Antigravity', 'text', '计划书已更新')
    s.finish(ag1.id, '完成')
    // While still running, Codex stays right below its trigger message.
    assert.equal(s.messages(r).at(-1).id, ag1.id)

    // Snapshot delta signatures before promotion.
    const beforeDelta = s.messagesDelta(r, {})
    const known = Object.fromEntries(beforeDelta.rows.map(row => [row.id, row.sig]))

    // Codex requests approval -> floats to bottom!
    assert.equal(s.bumpMessageToBottom(slowCodex.id), true)
    const afterWait = s.messages(r)
    assert.equal(afterWait.at(-1).id, slowCodex.id)
    assert.equal(afterWait.at(-1).reply_to, uCodex.id)
    const waitDelta = s.messagesDelta(r, known)
    assert.equal(waitDelta.ids.at(-1), slowCodex.id)
    assert.ok(waitDelta.rows.some(row => row.id === slowCodex.id))

    // User chats again, then Codex finishes -> floats to bottom again, and subsequent user msg goes after it!
    const [ag2] = s.startBatch(r, '@Antigravity 再改一段', 'Antigravity', ['Antigravity'])
    s.record(ag2.id, r, 'Antigravity', 'text', '改好了')
    s.finish(ag2.id, '完成')
    s.record(slowCodex.id, r, 'Codex', 'text', '六题摸底全部跑完')
    s.finish(slowCodex.id, '完成')
    assert.equal(s.messages(r).at(-1).id, slowCodex.id)

    // 3. Failure promotes to bottom; manual stop stays in place; promote:false stays in place.
    const [failClaude] = s.startBatch(r, '@Claude 试一个会失败的任务', 'Claude', ['Claude'])
    const [stopKimi] = s.startBatch(r, '@Kimi 试一个手动停止的任务', 'Kimi', ['Kimi'])
    const [lateBg] = s.startBatch(r, '@Antigravity 试一个晚回调', 'Antigravity', ['Antigravity'])
    const [ag3] = s.startBatch(r, '@Antigravity 最新消息', 'Antigravity', ['Antigravity'])
    s.finish(ag3.id, '完成')

    s.finish(stopKimi.id, '已停止')
    assert.notEqual(s.messages(r).at(-1).id, stopKimi.id)

    s.finish(lateBg.id, '完成', { promote: false })
    assert.notEqual(s.messages(r).at(-1).id, lateBg.id)

    s.finish(failClaude.id, '失败')
    assert.equal(s.messages(r).at(-1).id, failClaude.id)

    // New message inserted after multiple promotions must still land strictly at the bottom.
    const [afterAll] = s.startBatch(r, '@Codex 确认收尾', 'Codex', ['Codex'])
    const tail = s.messages(r).slice(-2)
    assert.equal(tail[0].author, '我')
    assert.equal(tail[1].id, afterAll.id)
  } finally {
    s.db.close()
    unlockTree(folder)
    rmSync(folder, { recursive: true, force: true })
  }
})

test('findLiveAttachMessage 优先接管最新轮次（含旧版未写 session 的中断消息），不劫持首轮也不复活已停止消息', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'hive-attach-'))
  const s = new Store(':memory:')
  try {
    const r = s.room(s.project(folder))
    // Turn 1 stamped session = c1; Turn 2 reused c1 without stamping session (legacy) and got interrupted on restart.
    const [turn1] = s.startBatch(r, '@Antigravity 第一轮', 'Antigravity', ['Antigravity'])
    s.record(turn1.id, r, 'Antigravity', 'session', 'c1')
    s.record(turn1.id, r, 'Antigravity', 'text', '首轮正文')
    s.finish(turn1.id, '完成')

    const [turn2] = s.startBatch(r, '@Antigravity 第二轮', 'Antigravity', ['Antigravity'])
    s.setStatus(turn2.id, '中断')
    assert.equal(s.findLiveAttachMessage(r, 'Antigravity', 'c1')?.id, turn2.id)

    // If the latest turn was explicitly stopped by the user, do not hijack turn1.
    s.finish(turn2.id, '已停止')
    assert.equal(s.findLiveAttachMessage(r, 'Antigravity', 'c1'), null)

    // If a newer turn switched to another cascade c2, still allow re-attaching c1 to its own row.
    const [turn3] = s.startBatch(r, '@Antigravity 切账号第三轮', 'Antigravity', ['Antigravity'])
    s.record(turn3.id, r, 'Antigravity', 'session', 'c2')
    assert.equal(s.findLiveAttachMessage(r, 'Antigravity', 'c2')?.id, turn3.id)
    assert.equal(s.findLiveAttachMessage(r, 'Antigravity', 'c1')?.id, turn1.id)
  } finally {
    s.db.close()
    unlockTree(folder)
    rmSync(folder, { recursive: true, force: true })
  }
})

test('Store 回填历史 sort_key 并通过 by_room_sort 索引排序，避免磁盘临时 B-tree 写入', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'hive-sort-idx-'))
  const file = path.join(folder, 'store.sqlite')
  let s = new Store(file)
  try {
    const r = s.room(s.project(folder))
    s.db.exec('DROP TRIGGER messages_fill_sort_key; DROP INDEX by_room_sort')
    s.run("INSERT INTO messages(id,room,author,body,log,status,time) VALUES('m1',?,'我','hello','','完成',1)", r)
    s.run("INSERT INTO messages(id,room,author,body,log,status,time,sort_key) VALUES('m2',?,'Codex','world','','完成',2,42)", r)
    s.db.close()
    s = new Store(file)
    assert.equal(s.get("SELECT sort_key FROM messages WHERE id='m1'").sort_key, 1)
    assert.equal(s.get("SELECT sort_key FROM messages WHERE id='m2'").sort_key, 42)
    s.run("INSERT INTO messages(id,room,author,body,log,status,time) VALUES('m3',?,'我','new','','完成',3)", r)
    const rows = s.messages(r)
    assert.deepEqual(rows.map(m => m.id), ['m1', 'm3', 'm2'])
    assert.ok(rows.every(m => Number.isInteger(m.sort_key) && m.sort_key > 0))

    const plan = s.all('EXPLAIN QUERY PLAN SELECT * FROM messages WHERE room=? ORDER BY sort_key ASC, rowid ASC', r)
    const detail = plan.map(p => String(p.detail || '')).join(' | ')
    assert.match(detail, /by_room_sort/i)
    assert.doesNotMatch(detail, /TEMP B-TREE/i)
  } finally {
    s.db.close()
    unlockTree(folder)
    rmSync(folder, { recursive: true, force: true })
  }
})
