// Renderer-side pure logic. Node 22.6+ strips TS types natively, so these .ts modules import directly.
import test from 'node:test'
import { isLocalFileHref, normalizeLineHref, resolveClientAbsPath } from '../src/filePresentation.ts'
import { defaultUrlTransform } from 'react-markdown'
import assert from 'node:assert/strict'
import { parseStepsWithMeta, buildTimelineSegments, summarizeStepGroup, fenceSafeCut, extractStepImages } from '../src/steps.ts'
import { cleanError } from '../src/errors.ts'
import { preprocessMathDelimiters } from '../src/markdownMath.ts'

const step = o => '::step::' + JSON.stringify(o)

test('meta steps become header tags: model/effort first, context last, with its detail kept', () => {
  const log = [
    step({ id: 'meta-context', kind: 'info', title: '上下文 · 带入最新 1 条（Claude） · 归档 4 条', status: 'done', detail: '#012 Claude: …' }),
    '模型 · gpt-6.2-astra',
    '请求思考强度 · high',
    step({ id: 't1', kind: 'cmd', title: 'Bash · ls', status: 'done' })
  ].join('\n')
  const r = parseStepsWithMeta(log, true)
  assert.deepEqual(r.metaTags, ['gpt-6.2-astra', 'high', '上下文 带入最新 1 条（Claude） · 归档 4 条'])
  assert.equal(r.contextDetail, '#012 Claude: …')
  assert.deepEqual(r.steps.map(s => s.id), ['t1'])
})

test('empty finished thoughts are dropped, running ones are kept', () => {
  const log = [
    step({ id: 'th1', kind: 'thought', title: '思考过程', status: 'done' }),
    step({ id: 'th2', kind: 'thought', title: '思考过程', status: 'done', detail: '有内容' }),
    step({ id: 'th3', kind: 'thought', title: '思考过程', status: 'running' })
  ].join('\n')
  assert.deepEqual(parseStepsWithMeta(log, false).steps.map(s => s.id), ['th2', 'th3'])
})

test('unfinished steps take the message end state instead of always showing ✓', () => {
  const log = [
    step({ id: 'a', kind: 'cmd', title: 'Bash · npm test', status: 'done' }),
    step({ id: 'b', kind: 'cmd', title: 'Bash · npm run build', status: 'running' }),
    step({ id: 'c', kind: 'tool', title: '写入文件', status: 'waiting', interaction: { cascadeId: 'x', stepIndex: 1, kind: 'perm', title: '?', options: [] } })
  ].join('\n')
  const status = endState => parseStepsWithMeta(log, true, endState).steps.map(s => s.status)
  assert.deepEqual(status('done'), ['done', 'done', 'done'])
  assert.deepEqual(status('error'), ['done', 'error', 'error'])
  assert.deepEqual(status('stopped'), ['done', 'stopped', 'stopped'])
  assert.ok(parseStepsWithMeta(log, true, 'stopped').steps.every(s => !s.interaction), 'ended steps drop pending interactions')
  assert.deepEqual(parseStepsWithMeta(log, false).steps.map(s => s.status), ['done', 'running', 'waiting'])
})

test('step updates merge by id and keep earlier detail', () => {
  const log = [
    step({ id: 'x', kind: 'cmd', title: 'Bash · ls', status: 'running', detail: 'out' }),
    step({ id: 'x', kind: 'cmd', title: 'Bash · ls', status: 'done' })
  ].join('\n')
  const [s] = parseStepsWithMeta(log, true).steps
  assert.equal(s.status, 'done')
  assert.equal(s.detail, 'out')
})

test('cleanError strips the Electron IPC envelope but keeps the real message', () => {
  const wrapped = "Error invoking remote method 'send': Error: Codex 正在执行 (Error: inner)"
  assert.equal(cleanError(new Error(wrapped)), 'Codex 正在执行 (Error: inner)')
  assert.equal(cleanError(String(new Error(wrapped))), 'Codex 正在执行 (Error: inner)')
  assert.equal(cleanError(new Error('plain')), 'plain')
  assert.equal(cleanError(null), '未知错误')
})

import { appendItem, prioritizeItem, removeItem, drainableHeads, restoreFailed } from '../src/sendQueue.ts'

const q = (id, room, targetList) => ({ id, room, raw: id, targets: targetList, targetList, images: [] })

test('send queue: FIFO per room, prioritize moves to head, remove drops empty rooms', () => {
  let s = {}
  s = appendItem(s, q('a', 'r1', ['Codex']))
  s = appendItem(s, q('b', 'r1', ['Claude']))
  s = appendItem(s, q('c', 'r2', ['Codex']))
  assert.deepEqual(s.r1.map(x => x.id), ['a', 'b'])
  s = prioritizeItem(s, s.r1[1])
  assert.deepEqual(s.r1.map(x => x.id), ['b', 'a'], 'already-queued item moves, not duplicates')
  s = removeItem(s, 'r2', 'c')
  assert.ok(!('r2' in s), 'empty room key removed')
  assert.equal(removeItem(s, 'r1', 'missing'), s, 'no-op returns same state')
})

test('send queue: a room head drains only when its targets are idle in that room', () => {
  const s = {
    r1: [q('a', 'r1', ['Codex']), q('b', 'r1', ['Claude'])],
    r2: [q('c', 'r2', ['Claude', 'Codex'])],
    r3: [q('d', 'r3', ['Codex'])]
  }
  const running = [{ room: 'r1', agent: 'Codex' }, { room: 'r2', agent: 'Codex' }]
  // r1 head waits for Codex (even though Claude is free: strict FIFO), r2 waits for Codex,
  // r3 is free (Codex busy elsewhere doesn't matter), r3 skipped when already draining
  assert.deepEqual(drainableHeads(s, running, new Set()).map(x => x.id), ['d'])
  assert.deepEqual(drainableHeads(s, running, new Set(['r3'])).map(x => x.id), [])
  assert.deepEqual(drainableHeads(s, [], new Set()).map(x => x.id), ['a', 'c', 'd'])
})

test('buildTimelineSegments interleaves text and step groups by offset and falls back for legacy logs', () => {
  // Legacy steps without offset -> returns null so UI keeps legacy layout
  const legacySteps = parseStepsWithMeta(step({ id: 't1', kind: 'cmd', title: 'Bash · ls', status: 'done' }), true).steps
  assert.equal(buildTimelineSegments('hello', legacySteps), null)

  // Interleaved: text -> [read, bash] -> text -> [write] -> text
  const body = '先看配置：\n\n确认了问题。\n\n已完成修改。'
  const offset1 = '先看配置：'.length
  const offset2 = '先看配置：\n\n确认了问题。'.length
  const log = [
    step({ id: 's1', kind: 'tool', title: 'Read · src/App.tsx', status: 'running', offset: offset1 }),
    step({ id: 's1', kind: 'tool', title: 'Read · src/App.tsx', status: 'done', offset: offset2 }), // later update must keep original offset1
    step({ id: 's2', kind: 'cmd', title: 'Bash · npm test', status: 'done', offset: offset1 }),
    step({ id: 's3', kind: 'tool', title: 'Write · src/steps.ts', status: 'done', offset: offset2 })
  ].join('\n')

  const { steps } = parseStepsWithMeta(log, true)
  assert.equal(steps[0].offset, offset1)
  const segs = buildTimelineSegments(body, steps)
  assert.ok(segs)
  assert.equal(segs.length, 5)
  assert.deepEqual(segs.map(s => s.type), ['text', 'steps', 'text', 'steps', 'text'])
  assert.equal(segs[0].type === 'text' ? segs[0].content : '', '先看配置：')
  assert.deepEqual(segs[1].type === 'steps' ? segs[1].steps.map(x => x.id) : [], ['s1', 's2'])
  assert.equal(segs[2].type === 'text' ? segs[2].content : '', '确认了问题。')
  assert.deepEqual(segs[3].type === 'steps' ? segs[3].steps.map(x => x.id) : [], ['s3'])
  assert.equal(segs[4].type === 'text' ? segs[4].content : '', '已完成修改。')

  assert.equal(summarizeStepGroup(segs[1].type === 'steps' ? segs[1].steps : []), '已读取/搜索 1 次，运行 1 条命令')
  assert.equal(summarizeStepGroup(segs[3].type === 'steps' ? segs[3].steps : []), 'Write · src/steps.ts')
})

test('interleaving never splits a fenced code block and keeps first-line indentation', () => {
  const body = '运行下面的命令：\n```bash\nnpm test\nnpm run build\n```\n结果正常。\n\n    indented code\n继续'
  const midFence = body.indexOf('npm run build')            // a step that "arrived" mid-fence
  assert.equal(fenceSafeCut(body, midFence), body.indexOf('结果正常'), 'cut moves past the closing fence')
  assert.equal(fenceSafeCut(body, 3), 3, 'outside a fence the cut is untouched')
  assert.equal(fenceSafeCut('```js\nstill streaming', 8), '```js\nstill streaming'.length, 'unclosed fence → end')

  const steps = [
    { id: 'a', kind: 'cmd', title: 'Bash · npm test', status: 'done', offset: midFence },
    { id: 'b', kind: 'cmd', title: 'Bash · ls', status: 'done', offset: body.indexOf('    indented') }
  ]
  const segs = buildTimelineSegments(body, steps)
  assert.deepEqual(segs.map(x => x.type), ['text', 'steps', 'text', 'steps', 'text'])
  assert.ok(segs[0].content.endsWith('```'), 'code block stays whole in the first segment')
  assert.ok(segs[4].content.startsWith('    indented code'), 'indentation preserved')
})

test('buildTimelineSegments snaps mid-line/mid-URL subagent offsets to line end without breaking Markdown', () => {
  const body = '详见 **核心说明** 与 [Muse 设计说明](https://muse.ai/blog/how-we-designed-muse)。\n\n下一段总结。'
  const midBold = body.indexOf('说明**')
  const midUrl = body.indexOf('use.ai/blog')
  const steps = [
    { id: 'sub-1', kind: 'tool', title: '[子代理] WebSearch · Muse', status: 'done', offset: midBold },
    { id: 'sub-2', kind: 'info', title: '[子代理] 已完成调研', status: 'done', offset: midUrl }
  ]
  const segs = buildTimelineSegments(body, steps)
  assert.ok(segs)
  assert.deepEqual(segs.map(s => s.type), ['text', 'steps', 'text'])
  assert.equal(segs[0].content, '详见 **核心说明** 与 [Muse 设计说明](https://muse.ai/blog/how-we-designed-muse)。')
  assert.deepEqual(segs[1].steps.map(s => s.id), ['sub-1', 'sub-2'])
  assert.equal(segs[2].content, '下一段总结。')
})

test('step group summary recognises Chinese titles and the provider meta step', () => {
  const s = (title, kind = 'tool') => ({ id: title, kind, title, status: 'done' })
  assert.equal(summarizeStepGroup([s('读取 · a.ts'), s('编辑 · b.ts'), s('执行 · npm test')]), '已读取/搜索 1 次，修改 1 个文件，运行 1 条命令')
  assert.equal(summarizeStepGroup([s('Readme 生成器'), s('Read · x')]), '已读取/搜索 1 次，调用工具 1 次', '"Readme" is not "read"')
  const r = parseStepsWithMeta('::step::' + JSON.stringify({ id: 'meta-provider', kind: 'info', title: '渠道 · 智谱', status: 'done' }), true)
  assert.deepEqual(r.metaTags, ['智谱'])
  assert.equal(r.steps.length, 0)
})

test('parseStepsWithMeta ignores truncated leading base64/JSON log fragments', () => {
  const log = [
    'u2Ocs2xHMdIQAgh80wSWAQWnIpsb+T+EmeUAhYCGzCJc1jHzk7Z3OTCxfHCHIJ36jiL2XDXPR4nETIGC',
    '::step::' + JSON.stringify({ id: 'c1', kind: 'cmd', title: 'Bash · ls', status: 'done', offset: 10 })
  ].join('\n')
  const { steps } = parseStepsWithMeta(log, true)
  assert.deepEqual(steps.map(s => s.id), ['c1'])
})

test('extractStepImages collects explicit imagePath and Read image tool steps without duplicates', () => {
  const log = [
    step({ id: 'i1', kind: 'file', title: '查看图像 · fig1.png', status: 'done', imagePath: '/tmp/fig1.png' }),
    step({ id: 'i2', kind: 'tool', title: 'Read · /tmp/fig2.jpg', status: 'done', detail: '输入：\n{"file_path": "/tmp/fig2.jpg"}' }),
    step({ id: 'i3', kind: 'tool', title: 'Read · /tmp/fig1.png', status: 'done', detail: '输入：\n{"file_path": "/tmp/fig1.png"}' }),
    step({ id: 'c1', kind: 'cmd', title: 'Bash · ls', status: 'done' })
  ].join('\n')
  const { steps } = parseStepsWithMeta(log, true)
  const imgs = extractStepImages(steps)
  assert.deepEqual(imgs, [
    { path: '/tmp/fig1.png', name: 'fig1.png' },
    { path: '/tmp/fig2.jpg', name: 'fig2.jpg' }
  ])
})

test('file preview labels hide noisy absolute paths and UUID attachment names', async () => {
  const { friendlyDir, friendlyFileName, imageMetaLine, formatBytes } = await import('../src/filePresentation.ts')
  const proj = '/Users/lin/Desktop/赛力斯/1218交流报告工作区'
  assert.equal(friendlyDir(proj + '/build/P43重绘/p43.png', proj), 'build/P43重绘')
  assert.equal(friendlyDir(proj + '/p43.png', proj), '项目根目录')
  assert.equal(friendlyDir('/Users/lin/a/b/c/d/e/f.png'), '~/a/…/d/e')
  assert.equal(friendlyDir('/Users/lin/Library/Application Support/OminiHive/attachments/x.png'), '对话附件')
  assert.equal(friendlyFileName('', '/x/f7eeadd3-8870-4776-bdb3-ae41b5394330.png'), '图片附件')
  assert.equal(friendlyFileName('p43_imagegen.png', '/x/p43_imagegen.png'), 'p43_imagegen.png')
  assert.equal(imageMetaLine({ width: 2048, height: 1152, name: 'a.png', size: 1.2 * 1024 * 1024 }), '2048×1152 · PNG · 1.2 MB')
  assert.equal(imageMetaLine({ name: 'noext' }), '')
  assert.equal(formatBytes(undefined), '')
})

test('sidebar completion dots know which agent finished in which room', async () => {
  const { finishedAgentsByRoom, runKey, agentColor } = await import('../src/agentMeta.ts')
  const prev = [runKey('r1', 'Codex'), runKey('r1', 'Claude'), runKey('r2', 'Antigravity')]
  assert.deepEqual(finishedAgentsByRoom(prev, [{ room: 'r1', agent: 'Claude' }]), { r1: ['Codex'], r2: ['Antigravity'] })
  assert.deepEqual(finishedAgentsByRoom(prev, [{ room: 'r1', agent: 'Codex' }, { room: 'r1', agent: 'Claude' }, { room: 'r2', agent: 'Antigravity' }]), {})
  assert.notEqual(agentColor('Codex'), agentColor('Antigravity'))
  assert.equal(agentColor('Unknown'), 'var(--accent)')
})

test('step titles show project-relative paths and fold the home folder', async () => {
  const { shortenPathsInText } = await import('../src/filePresentation.ts')
  assert.equal(shortenPathsInText('Read · /Users/lin/code/OminiHive/src/App.tsx', '/Users/lin/code/OminiHive'), 'Read · src/App.tsx')
  assert.equal(shortenPathsInText('Bash · cat "/Users/lin/Desktop/a.txt"', '/Users/lin/code/OminiHive'), 'Bash · cat "~/Desktop/a.txt"')
  assert.equal(shortenPathsInText('Read · /etc/hosts', ''), 'Read · /etc/hosts')
})

test('frontend mention parsing routes exactly like the backend', async () => {
  const { buildMentionTools } = await import('../src/mentions.ts')
  const { ALL_AGENTS } = await import('../src/agentMeta.ts')
  const { parseMentionedAgents } = buildMentionTools(ALL_AGENTS)
  const { routeTargets } = await import('../desktop/store.mjs')
  const cases = [
    '@Codex 参考 @Claude 的方案',
    '@Codex @Claude 对比一下',
    '看下 @Claude 的方案',
    '你怎么看 @Antigravity @codex',
    '@Codex帮我看看',
    '@Codex，帮我看看',
    '@all 你怎么看',
    '@Claude\n第二行提到 @Codex'
  ]
  for (const text of cases) {
    const front = parseMentionedAgents(text).agents
    let back = []
    try { back = routeTargets(text, []).agents } catch {}
    assert.deepEqual([...front].sort(), [...back].sort(), text)
  }
})

test('changing recipients in a mentioned draft keeps the menu and send routing in sync', async () => {
  const { buildMentionTools } = await import('../src/mentions.ts')
  const { replaceDraftRecipients, parseMentionedAgents } = buildMentionTools(['Codex', 'Claude', 'Kimi'])
  const task = '参考 @Claude 的回复'
  const narrowed = replaceDraftRecipients('@all ' + task, ['Codex', 'Kimi'])
  assert.equal(narrowed, '@Codex @Kimi ' + task)
  assert.deepEqual(parseMentionedAgents(narrowed).agents, ['Codex', 'Kimi'])
  const cleared = replaceDraftRecipients(narrowed, [])
  assert.equal(cleared, '参考 Claude 的回复')
  assert.deepEqual(parseMentionedAgents(cleared).agents, [])
  assert.equal(replaceDraftRecipients('@Codex', []), '')
})

test('a failed queued dispatch is kept at the head and pauses the room until retried', () => {
  const item = (id, room, targets) => ({ id, room, raw: id, targets, targetList: targets, images: [] })
  let state = appendItem({}, item('b', 'r1', ['Codex']))
  state = restoreFailed(state, item('a', 'r1', ['Claude']), 'CLI 不存在')
  assert.deepEqual(state.r1.map(x => x.id), ['a', 'b'])
  assert.equal(state.r1[0].error, 'CLI 不存在')
  assert.deepEqual(drainableHeads(state, [], new Set()), [])
  state = prioritizeItem(state, state.r1[0])
  assert.equal(state.r1[0].error, undefined)
  assert.deepEqual(drainableHeads(state, [], new Set()).map(x => x.id), ['a'])
})

test('preprocessMathDelimiters converts LaTeX brackets outside code blocks and inline code', () => {
  const input = [
    '行内 \\(1/(N+1)\\) 与行内代码 `\\(keep\\)`',
    '\\[\\lfloor N/2 \\rfloor + 1\\]',
    '```tex',
    '\\(inside fence\\)',
    '```'
  ].join('\n')
  const out = preprocessMathDelimiters(input)
  assert.equal(out, [
    '行内 $1/(N+1)$ 与行内代码 `\\(keep\\)`',
    '$$\\lfloor N/2 \\rfloor + 1$$',
    '```tex',
    '\\(inside fence\\)',
    '```'
  ].join('\n'))
})

test('markdown math pipeline renders inline and block LaTeX formulas via KaTeX without breaking inline code', async () => {
  const React = (await import('react')).default
  const { renderToStaticMarkup } = await import('react-dom/server')
  const Markdown = (await import('react-markdown')).default
  const gfm = (await import('remark-gfm')).default
  const remarkMath = (await import('remark-math')).default
  const rehypeKatex = (await import('rehype-katex')).default

  const render = md => renderToStaticMarkup(React.createElement(Markdown, {
    remarkPlugins: [gfm, remarkMath],
    rehypePlugins: [[rehypeKatex, { throwOnError: false, strict: false }]]
  }, preprocessMathDelimiters(md)))

  const inline1 = render('迁移约 $1/(N+1)$）与热点治理')
  assert.match(inline1, /class="katex"/)
  assert.doesNotMatch(inline1, /\$1\/\(N\+1\)\$/)

  const inline2 = render('多数派提交（$\\lfloor N/2 \\rfloor + 1$），只讲原理')
  assert.match(inline2, /class="katex"/)
  assert.match(inline2, /<span class="mopen">⌊<\/span>/)
  assert.doesNotMatch(inline2, /\$\\lfloor/)

  const latexParen = render('复杂度为 \\(O(\\log N)\\)')
  assert.match(latexParen, /class="katex"/)

  const inlineCode = render('保留行内代码 `$1/(N+1)$` 与 `report.docx`')
  assert.doesNotMatch(inlineCode, /class="katex"/)
  assert.match(inlineCode, /<code>\$1\/\(N\+1\)\$<\/code>/)

  // Multiline \[ ... \] and inline-fenced multiline $$...$$ must render as display math
  // without swallowing the following prose or headings into a KaTeX error block.
  const multiBracket = render([
    '计算组内相对优势：',
    '',
    '\\[',
    'A_i=\\frac{R_i-\\operatorname{mean}(R)}',
    '{\\operatorname{std}(R)+\\epsilon}',
    '\\]',
    '',
    '高于平均水平的动作获得正向更新。',
    '',
    '### 3. 我们已经具备大部分基础设施'
  ].join('\n'))
  assert.match(multiBracket, /class="katex-display"/)
  assert.doesNotMatch(multiBracket, /katex-error/)
  assert.match(multiBracket, /<h3>3\. 我们已经具备大部分基础设施<\/h3>/)

  const multiDollar = render('前缀\n$$x = \\frac{1}\n{2}$$\n后续段落')
  assert.match(multiDollar, /class="katex-display"/)
  assert.doesNotMatch(multiDollar, /katex-error/)
  assert.match(multiDollar, /<p>后续段落<\/p>/)
})

test('remarkHtmlBr renders <br> tags in tables and paragraphs while keeping code and other HTML safe', async () => {
  const React = (await import('react')).default
  const { renderToStaticMarkup } = await import('react-dom/server')
  const Markdown = (await import('react-markdown')).default
  const gfm = (await import('remark-gfm')).default
  const { remarkHtmlBr } = await import('../src/remarkHtmlBr.ts')

  const render = md => renderToStaticMarkup(React.createElement(Markdown, {
    remarkPlugins: [gfm, remarkHtmlBr]
  }, md))

  const tableHtml = render([
    '| 幕次 | 要点 |',
    '| --- | --- |',
    '| **第一幕：破题与亮底牌<br>**《车企》 | 开局先给结论。<br>· **给领导**：痛点<br/>· **亮肌肉**：实绩 |'
  ].join('\n'))
  assert.match(tableHtml, /<br\s*\/>/)
  assert.doesNotMatch(tableHtml, /&lt;br\s*\/?&gt;/i)

  const variants = render('第一行<br />第二行<BR><br/>第三行')
  assert.equal((variants.match(/<br\s*\/>/g) || []).length, 3)

  const safeCode = render('行内 `<br>` 与 <span>raw</span>\n\n```html\n<br>\n```')
  assert.match(safeCode, /<code>&lt;br&gt;<\/code>/)
  assert.match(safeCode, /&lt;span&gt;raw&lt;\/span&gt;/)
  assert.doesNotMatch(safeCode, /<br\s*\/>/)
})

test('composer action state machine: stopped targets become resumable play button and Esc stops once', async () => {
  const { findResumableTargets, resolveComposerButtonMode, shouldStopOnEscape } = await import('../src/composerAction.ts')

  const msgs = [
    { author: '我', status: '完成' },
    { author: 'Claude', status: '已停止' },
    { author: 'Codex', status: '完成' },
    { author: 'Antigravity', status: '中断' }
  ]

  assert.deepEqual(
    findResumableTargets(msgs, ['Claude'], new Set(), new Set()),
    ['Claude']
  )
  assert.deepEqual(
    findResumableTargets(msgs, ['Antigravity'], new Set(), new Set()),
    ['Antigravity']
  )
  assert.deepEqual(
    findResumableTargets(msgs, ['Codex'], new Set(), new Set()),
    []
  )
  // Busy, fresh-session, or queued agents must not show resume
  assert.deepEqual(findResumableTargets(msgs, ['Claude'], new Set(['Claude']), new Set()), [])
  assert.deepEqual(findResumableTargets(msgs, ['Claude'], new Set(), new Set(['Claude'])), [])
  assert.deepEqual(findResumableTargets(msgs, ['Claude'], new Set(), new Set(), [{ targetList: ['Claude'] }]), [])
  assert.deepEqual(findResumableTargets(msgs, ['Claude', 'Codex'], new Set(), new Set()), ['Claude'])

  // Button mode transitions
  assert.equal(resolveComposerButtonMode({ targetBusy: true, hasDraft: false, resumableCount: 0 }), 'stop')
  assert.equal(resolveComposerButtonMode({ targetBusy: true, hasDraft: true, resumableCount: 1 }), 'busy-send')
  assert.equal(resolveComposerButtonMode({ targetBusy: false, hasDraft: false, resumableCount: 1 }), 'resume')
  assert.equal(resolveComposerButtonMode({ targetBusy: false, hasDraft: true, resumableCount: 1 }), 'send')
  assert.equal(resolveComposerButtonMode({ targetBusy: false, hasDraft: false, resumableCount: 0 }), 'send')

  // Single-press Escape stops only when idle of overlays & IME
  const baseEsc = { key: 'Escape', inChatView: true, hasRoom: true, canStop: true, hasBlockingOverlay: false }
  assert.equal(shouldStopOnEscape(baseEsc), true)
  assert.equal(shouldStopOnEscape({ ...baseEsc, key: 'Enter' }), false)
  assert.equal(shouldStopOnEscape({ ...baseEsc, isComposing: true }), false)
  assert.equal(shouldStopOnEscape({ ...baseEsc, keyCode: 229 }), false)
  assert.equal(shouldStopOnEscape({ ...baseEsc, defaultPrevented: true }), false)
  assert.equal(shouldStopOnEscape({ ...baseEsc, hasBlockingOverlay: true }), false)
  assert.equal(shouldStopOnEscape({ ...baseEsc, canStop: false }), false)
  assert.equal(shouldStopOnEscape({ ...baseEsc, metaKey: true }), false)
})

test('selection quote & inline file notes formatting produce clean actionable prompts', async () => {
  const {
    formatQuotedSnippet,
    appendQuotedToDraft,
    formatInlineNotesPrompt,
    parseStandaloneQuoteBlock,
    composeMessageWithQuotes,
    parseUserDisplayBlocks
  } = await import('../src/quoteNotes.ts')
  const { buildMentionTools } = await import('../src/mentions.ts')
  const { LEADING_MENTIONS_RE, parseMentionedAgents } = buildMentionTools(['Codex', 'Claude'])

  assert.equal(formatQuotedSnippet('第一行\n\n第二行'), '> 第一行\n>\n> 第二行\n\n')
  assert.equal(formatQuotedSnippet('const x = 1', 'src/App.tsx'), '> [src/App.tsx]\n> const x = 1\n\n')
  assert.equal(appendQuotedToDraft('已有草稿', '> 引用\n\n'), '已有草稿\n\n> 引用\n\n')
  assert.equal(appendQuotedToDraft('', '> 引用\n\n'), '> 引用\n\n')

  // Unpacking standalone blockquotes (e.g. from FilePreviewPanel) into structured quote chips
  assert.deepEqual(parseStandaloneQuoteBlock(formatQuotedSnippet('const x = 1', 'src/App.tsx')), {
    text: 'const x = 1',
    sourceLabel: 'src/App.tsx'
  })
  assert.equal(parseStandaloneQuoteBlock('请修改以下代码：\n> const x = 1'), null)

  // Leading @mentions stay at the very start so @Claude inside a quote never hijacks routing
  const composed = composeMessageWithQuotes(
    '@Codex 这段怎么看？',
    [{ id: 'q1', text: '普通 CUA 是把 AI 当成 @Claude 那样用' }],
    LEADING_MENTIONS_RE
  )
  assert.deepEqual(parseMentionedAgents(composed), { agents: ['Codex'], isAll: false })

  // Sent user bubbles unpack `> ...` into structured quote cards + plain text
  const blocks = parseUserDisplayBlocks(composed)
  assert.deepEqual(blocks, [
    { kind: 'text', text: '@Codex' },
    { kind: 'quote', text: '普通 CUA 是把 AI 当成 @Claude 那样用' },
    { kind: 'text', text: '这段怎么看？' }
  ])

  const prompt = formatInlineNotesPrompt(
    '/repo/src/App.tsx',
    [
      { id: '2', startLine: 40, endLine: 42, codeSnippet: 'line40\nline41\nline42', comment: '抽成工具函数' },
      { id: '1', startLine: 10, endLine: 10, codeSnippet: 'const a = 1', comment: '改个清晰命名' }
    ],
    '/repo'
  )
  assert.match(prompt, /请根据以下文件批注修改 `src\/App\.tsx`/)
  assert.ok(prompt.indexOf('L10') < prompt.indexOf('L40-L42'), 'notes sorted by line order')
  assert.match(prompt, /批注：改个清晰命名/)
  assert.match(prompt, /批注：抽成工具函数/)
})

test('user bubble text parses inline code spans and fenced code blocks', async () => {
  const { parseUserInlineParts, parseUserBubbleBlocks, parseUserDisplayBlocks } = await import('../src/quoteNotes.ts')

  // Inline backticks become code spans; the visible text keeps surrounding punctuation/spacing.
  assert.deepEqual(parseUserInlineParts('字段 `search_base_url`、`fetch_base_url`、`apikey` 开始测试'), [
    { kind: 'text', text: '字段 ' },
    { kind: 'code', text: 'search_base_url' },
    { kind: 'text', text: '、' },
    { kind: 'code', text: 'fetch_base_url' },
    { kind: 'text', text: '、' },
    { kind: 'code', text: 'apikey' },
    { kind: 'text', text: ' 开始测试' }
  ])
  // Unclosed backticks stay literal instead of swallowing the rest of the message.
  assert.deepEqual(parseUserInlineParts('未闭合 ` 反引号'), [{ kind: 'text', text: '未闭合 ` 反引号' }])
  // Paired multi-backtick spans may contain single backticks.
  assert.deepEqual(parseUserInlineParts('``a`b``'), [{ kind: 'code', text: 'a`b' }])

  const blocks = parseUserBubbleBlocks('看这里：\n```json\n{"search_base_url": "x"}\n```\n然后 `apikey` 再测')
  assert.deepEqual(blocks, [
    { kind: 'text', text: '看这里：', parts: [{ kind: 'text', text: '看这里：' }] },
    { kind: 'code', lang: 'json', text: '{"search_base_url": "x"}' },
    {
      kind: 'text',
      text: '然后 `apikey` 再测',
      parts: [{ kind: 'text', text: '然后 ' }, { kind: 'code', text: 'apikey' }, { kind: 'text', text: ' 再测' }]
    }
  ])

  // Blockquote markers inside a fence must not turn into quote cards, and unclosed fences stay code.
  assert.deepEqual(parseUserBubbleBlocks('说明\n```\n> 不是引用\n```'), [
    { kind: 'text', text: '说明', parts: [{ kind: 'text', text: '说明' }] },
    { kind: 'code', lang: '', text: '> 不是引用' }
  ])
  assert.deepEqual(parseUserBubbleBlocks('前\n```sh\nnpm test'), [
    { kind: 'text', text: '前', parts: [{ kind: 'text', text: '前' }] },
    { kind: 'code', lang: 'sh', text: 'npm test' }
  ])

  // @mentions inside code spans stay code (the renderer only resolves chips for text runs).
  const mention = parseUserBubbleBlocks('`@Codex` 看')
  assert.deepEqual(mention[0].parts, [{ kind: 'code', text: '@Codex' }, { kind: 'text', text: ' 看' }])

  // Leading @mention prefixed onto a quote keeps the first quoted line inside the quote card.
  assert.deepEqual(parseUserBubbleBlocks('@Antigravity > 第一行引用\n> 第二行引用\n\n正文内容'), [
    { kind: 'text', text: '@Antigravity', parts: [{ kind: 'text', text: '@Antigravity' }] },
    { kind: 'quote', text: '第一行引用\n第二行引用' },
    { kind: 'text', text: '正文内容', parts: [{ kind: 'text', text: '正文内容' }] }
  ])

  // Legacy quote parsing keeps its shape and simply omits fenced code blocks.
  assert.deepEqual(parseUserDisplayBlocks('看：\n```\ncode\n```\n> 引用'), [
    { kind: 'text', text: '看：' },
    { kind: 'quote', text: '引用' }
  ])
})

test('per-quote targeted comments compose cleanly and pair each quote with its own reply', async () => {
  const { composeMessageWithQuotes, parseUserBubbleBlocks, groupUserBubbleBlocks } = await import('../src/quoteNotes.ts')
  const mentionRe = /^((?:@(?:Antigravity|Claude|Codex|all)\s+)+)/i

  const composed = composeMessageWithQuotes(
    '@Antigravity 整体我觉得视觉落盘是要的',
    [
      { id: 'q1', text: '画面变化 < 0.15%', comment: '这个阈值审计不够' },
      { id: 'q2', text: '连续重复 ≥4 次', comment: '同坐标判断也不太稳' }
    ],
    mentionRe
  )
  assert.equal(
    composed,
    '@Antigravity\n> 画面变化 < 0.15%\n\n这个阈值审计不够\n\n> 连续重复 ≥4 次\n\n同坐标判断也不太稳\n\n---\n\n整体我觉得视觉落盘是要的'
  )

  const grouped = groupUserBubbleBlocks(parseUserBubbleBlocks(composed))
  assert.deepEqual(
    grouped.map(g => g.kind),
    ['text', 'quotePair', 'quotePair', 'divider', 'text']
  )
  assert.equal(grouped[1].kind === 'quotePair' ? grouped[1].index : 0, 1)
  assert.equal(grouped[1].kind === 'quotePair' ? grouped[1].reply?.text : '', '这个阈值审计不够')
  assert.equal(grouped[2].kind === 'quotePair' ? grouped[2].index : 0, 2)
  assert.equal(grouped[2].kind === 'quotePair' ? grouped[2].reply?.text : '', '同坐标判断也不太稳')
  assert.equal(grouped[4].kind === 'text' ? grouped[4].text : '', '整体我觉得视觉落盘是要的')

  // Legacy stacked multi-quote without per-quote comments keeps shared bottom text separate
  const legacy = '> 第一段\n\n> 第二段\n\n统一提问'
  const legacyGrouped = groupUserBubbleBlocks(parseUserBubbleBlocks(legacy))
  assert.deepEqual(legacyGrouped.map(g => g.kind), ['quotePair', 'quotePair', 'text'])
  assert.equal(legacyGrouped[0].kind === 'quotePair' ? legacyGrouped[0].reply : 'x', undefined)
  assert.equal(legacyGrouped[1].kind === 'quotePair' ? legacyGrouped[1].reply : 'x', undefined)
})

test('approval dock extracts only live waiting interactions and deduplicates keys', async () => {
  const { collectPendingInteractions } = await import('../src/steps.ts')
  const interact = {
    provider: 'Codex',
    cascadeId: 'c1',
    stepIndex: 0,
    kind: 'permission',
    title: 'Codex 请求执行命令',
    target: 'npm test',
    options: [{ id: 'accept', label: '允许本次', payload: { decision: 'accept' } }]
  }
  const msgs = [
    { id: 'm1', author: 'Codex', status: '执行中', log: step({ id: 's1', kind: 'cmd', title: 'Bash', status: 'waiting', interaction: interact }) },
    { id: 'm2', author: 'Claude', status: '完成', log: step({ id: 's2', kind: 'cmd', title: 'Bash', status: 'waiting', interaction: interact }) },
    { id: 'm3', author: '我', status: '完成', log: '' }
  ]
  const items = collectPendingInteractions(msgs)
  assert.equal(items.length, 1)
  assert.equal(items[0].agent, 'Codex')
  assert.equal(items[0].interaction.title, 'Codex 请求执行命令')
})

test('room search and quick jump ranking behave consistently', async () => {
  const { findRoomMessageMatches, filterQuickJumpItems } = await import('../src/searchTools.ts')

  const matches = findRoomMessageMatches(
    [
      { id: '1', author: '我', body: '检查 DriverBench 第五章' },
      { id: '2', author: 'Claude', body: '已完成 fifth chapter 表格' },
      { id: '3', author: 'Codex', body: 'DriverBench 表格与第五章对齐' }
    ],
    'driverbench 第五章'
  )
  assert.deepEqual(matches, ['1', '3'])

  const jumped = filterQuickJumpItems(
    [{ id: 'p1', name: 'OminiHive', dir: '/a' }, { id: 'p2', name: 'DriverBench', dir: '/b' }],
    [
      { id: 'r1', project: 'p1', title: '新功能设计' },
      { id: 'r2', project: 'p2', title: '第五章撰写' }
    ],
    [{ room: 'r2', agent: 'Claude' }],
    'r1',
    ''
  )
  assert.equal(jumped[0].roomId, 'r2', 'running room floats to top')
  const filtered = filterQuickJumpItems(
    [{ id: 'p1', name: 'OminiHive', dir: '/a' }, { id: 'p2', name: 'DriverBench', dir: '/b' }],
    [
      { id: 'r1', project: 'p1', title: '新功能设计' },
      { id: 'r2', project: 'p2', title: '第五章撰写' }
    ],
    [],
    'r1',
    'oh'
  )
  assert.deepEqual(filtered.map(x => x.roomId), ['r1'])
})

test('diffTools parses unified diffs, extracts edited files from steps, and formats compact relative ages', async () => {
  const { parseUnifiedDiff, extractTurnEditedFiles, formatCompactTimeAgo } = await import('../src/diffTools.ts')

  const sampleDiff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -10,3 +10,4 @@ function demo() {',
    ' const a = 1',
    '-const b = 2',
    '+const b = 3',
    '+const c = 4',
    ' return a + b'
  ].join('\n')
  const parsed = parseUnifiedDiff(sampleDiff)
  assert.equal(parsed.added, 2)
  assert.equal(parsed.removed, 1)
  assert.deepEqual(parsed.rows.map(r => r.type), ['hunk', 'ctx', 'del', 'add', 'add', 'ctx'])
  assert.equal(parsed.rows[2].oldLine, 11)
  assert.equal(parsed.rows[3].newLine, 11)
  assert.equal(parsed.rows[4].newLine, 12)

  const edited = extractTurnEditedFiles([
    { id: '1', kind: 'tool', title: 'Edit · /repo/src/App.tsx', status: 'done' },
    { id: '2', kind: 'tool', title: 'Edit · /repo/src/App.tsx', status: 'done' },
    { id: '3', kind: 'file', title: '修改文件 · 2 个', status: 'done', detail: '/repo/src/style.css\n/repo/src/diffTools.ts' },
    { id: '4', kind: 'tool', title: 'Read · /repo/package.json', status: 'done' }
  ], '/repo')
  assert.deepEqual(edited.map(f => [f.path, f.edits]), [
    ['src/App.tsx', 2],
    ['src/style.css', 1],
    ['src/diffTools.ts', 1]
  ])

  const now = 1_700_000_000_000
  assert.equal(formatCompactTimeAgo(now - 20_000, now), '刚刚')
  assert.equal(formatCompactTimeAgo(now - 12 * 60_000, now), '12m')
  assert.equal(formatCompactTimeAgo(now - 3 * 3600_000, now), '3h')
  assert.equal(formatCompactTimeAgo(now - 2 * 86400_000, now), '2d')
})

test('Codex ::browser-complete directives fold into browser steps without splitting contiguous step groups, and CUA/shell titles clean up', async () => {
  const {
    parseStepsWithMeta,
    buildTimelineSegments,
    stripCodexDirectives,
    classifyStepVisualKind,
    unwrapShellCommand,
    formatStepDisplayTitle,
    summarizeStepGroup
  } = await import('../src/steps.ts')

  const intro = '先核对控制台目录。'
  const dir1 = '\n\n::browser-complete{title="已检查浏览器连接状态"}'
  const dir2 = '\n\n::browser-complete{title="已核对控制台模型与模态"}'
  const body = intro + dir1 + dir2 + '\n\n核对完毕。'
  const off1 = intro.length
  const off2 = (intro + dir1).length

  const log = [
    '::step::' + JSON.stringify({
      id: 'cua-1',
      kind: 'tool',
      title: 'js · await cua.getState()',
      status: 'done',
      detail: '输入：\n{\n  "code": "await cua.getState()",\n  "title": "查找已登录的腾讯云模型目录"\n}',
      offset: off1
    }),
    '::step::' + JSON.stringify({
      id: 'cmd-1',
      kind: 'cmd',
      title: '/bin/zsh -lc "curl -fLsS https://cloud.tencent.com/product/tokenhub"',
      status: 'done',
      offset: off2
    }),
    '::step::' + JSON.stringify({
      id: 'ws-1',
      kind: 'tool',
      title: "WebSearch · 'step-5'",
      status: 'done',
      offset: off2
    })
  ].join('\n')

  const { steps } = parseStepsWithMeta(log, true)
  // Legacy `js · ...` upgraded to its human-readable CUA title
  assert.equal(steps[0].title, '查找已登录的腾讯云模型目录')
  assert.equal(classifyStepVisualKind(steps[0]), 'browser')
  assert.equal(classifyStepVisualKind(steps[1]), 'web')
  assert.equal(classifyStepVisualKind(steps[2]), 'search')
  assert.equal(unwrapShellCommand(steps[1].title), 'curl -fLsS https://cloud.tencent.com/product/tokenhub')
  assert.equal(formatStepDisplayTitle(steps[2]), "已搜索网页: 'step-5'")

  const segs = buildTimelineSegments(body, steps)
  assert.ok(segs)
  // Intro text -> single merged steps group (cua-1 + browser-complete 1 + cmd-1 + ws-1 + browser-complete 2) -> closing text
  assert.deepEqual(segs.map(s => s.type), ['text', 'steps', 'text'])
  assert.equal(segs[0].content, '先核对控制台目录。')
  assert.deepEqual(segs[1].steps.map(s => s.title), [
    '查找已登录的腾讯云模型目录',
    '已检查浏览器连接状态',
    '/bin/zsh -lc "curl -fLsS https://cloud.tencent.com/product/tokenhub"',
    "WebSearch · 'step-5'",
    '已核对控制台模型与模态'
  ])
  assert.equal(segs[2].content, '核对完毕。')
  assert.equal(summarizeStepGroup(segs[1].steps), '已操作浏览器 3 次，搜索网页 1 次，运行 1 条命令')

  // Directives inside fenced code blocks must stay untouched
  const withFence = '示例：\n```\n::browser-complete{title="保留代码块"}\n```\n::browser-complete{title="应被移除"}'
  assert.equal(stripCodexDirectives(withFence), '示例：\n```\n::browser-complete{title="保留代码块"}\n```')
})

test('promoted concurrent reply helpers detect detached reply targets and bottom promotions', async () => {
  const { formatReplyPreview, findDetachedReplyTarget, detectPromotedBottomReply } = await import('../src/messageOrder.ts')

  assert.equal(formatReplyPreview('@Codex @Claude 跑一下 v1.0 六题摸底\n并输出表格'), '跑一下 v1.0 六题摸底 并输出表格')
  assert.equal(formatReplyPreview('   '), '原消息')

  // Adjacent sibling replies in the same @batch do NOT show a detached reply header.
  const sameBatch = [
    { id: 'u1', author: '我', body: '@Codex @Claude 对比', status: '完成', time: 1 },
    { id: 'a1', author: 'Codex', body: 'ok', status: '完成', time: 2, reply_to: 'u1' },
    { id: 'a2', author: 'Claude', body: 'ok', status: '完成', time: 3, reply_to: 'u1' }
  ]
  assert.equal(findDetachedReplyTarget(sameBatch, 1), null)
  assert.equal(findDetachedReplyTarget(sameBatch, 2), null)

  // Promoted reply separated by later chat DOES resolve its triggering user message.
  const promoted = [
    { id: 'u1', author: '我', body: '@Codex 跑一下 v1.0 六题摸底', status: '完成', time: 10 },
    { id: 'u2', author: '我', body: '@Antigravity 聊计划书', status: '完成', time: 20 },
    { id: 'a2', author: 'Antigravity', body: '已改好', status: '完成', time: 21, reply_to: 'u2' },
    { id: 'a1', author: 'Codex', body: '跑完了', status: '完成', time: 11, reply_to: 'u1' }
  ]
  assert.equal(findDetachedReplyTarget(promoted, 2), null)
  assert.deepEqual(findDetachedReplyTarget(promoted, 3), {
    id: 'u1',
    preview: '跑一下 v1.0 六题摸底',
    time: 10
  })

  // Detect promotion when an existing non-bottom message moves to the bottom.
  assert.deepEqual(
    detectPromotedBottomReply(['u1', 'a1', 'u2', 'a2'], promoted),
    { id: 'a1', author: 'Codex', status: '完成' }
  )
  // Brand-new message appended at the bottom is NOT a promotion.
  assert.equal(
    detectPromotedBottomReply(['u1', 'u2', 'a2'], promoted),
    null
  )
})

test('Markdown paths preserve drive, file URL, UNC share and POSIX root without double decoding', () => {
  const base = 'D:\\Projects\\OminiHive'
  assert.equal(resolveClientAbsPath('./desktop/upgrade.mjs#L251', base), 'D:/Projects/OminiHive/desktop/upgrade.mjs#L251')
  for (const p of ['E:\\中文 文件\\a.ts', 'file:///E:/中文%20文件/a.ts', '/E:/中文 文件/a.ts', 'E:/中文 文件/a.ts']) {
    assert.equal(resolveClientAbsPath(p, base), 'E:/中文 文件/a.ts')
  }
  assert.equal(resolveClientAbsPath('..\\..\\..\\a.ts', base), 'D:/a.ts')
  assert.equal(resolveClientAbsPath('../a', '\\\\host\\share\\repo'), '//host/share/a')
  assert.equal(resolveClientAbsPath('../a', '/Users/test/repo'), '/Users/test/a')
  assert.equal(resolveClientAbsPath('file:///Users/lin/a.ts', base), '/Users/lin/a.ts')
  assert.equal(resolveClientAbsPath('foo%20bar.ts', base, { decode: false }), 'D:/Projects/OminiHive/foo%20bar.ts')
  assert.equal(resolveClientAbsPath('file:///D:/foo%20bar.ts', base, { decode: false }), 'D:/foo bar.ts')

  for (const local of [
    'D:/Projects/OminiHive', 'D:\\Projects\\OminiHive', 'D:%5CProjects%5COminiHive',
    'D:/Projects/OminiHive/Makefile', '\\\\host\\share\\repo',
    './src', '../desktop', '/Users/lin/code', '~/docs', 'desktop/upgrade.mjs#L88', 'file:///D:/a',
    'README', 'Makefile', 'src/components', 'src\\components', 'src/Makefile:12',
    'upgrade.mjs:251', 'Dockerfile:5:2', '%5C%5Chost%5Cshare%5Crepo'
  ]) {
    assert.equal(isLocalFileHref(local), true, local)
  }
  for (const nonLocal of ['https://example.com/a.ts', 'mailto:a@b.com', '#heading', 'plain-word', '',
    'javascript:alert(1)', 'data:text/plain,hello', 'tel:123', '//example.org/docs', 'custom://docs/file.ts']) {
    assert.equal(isLocalFileHref(nonLocal), false, nonLocal)
  }
  assert.equal(defaultUrlTransform(normalizeLineHref('upgrade.mjs:251')), './upgrade.mjs:251')
  assert.equal(defaultUrlTransform(normalizeLineHref('Makefile:12:5')), './Makefile:12:5')
  assert.equal(defaultUrlTransform(normalizeLineHref('javascript:123')), '')
})
