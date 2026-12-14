import { test } from 'node:test'
import { resolveClientAbsPath } from '../src/filePresentation.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { previewFile, opensAsProgram, isSensitivePath, resolveLocalFilePath, listAgentSkills } from '../desktop/workspace.mjs'

test('预览拒绝命名管道和设备文件，不会卡住主进程', { skip: process.platform === 'win32' }, async () => {
  const d = mkdtempSync(path.join(tmpdir(), 'hive-ws-'))
  try {
    execFileSync('/usr/bin/mkfifo', [path.join(d, 'pipe.png')])
    await assert.rejects(previewFile(d, 'pipe.png'), /不是普通文件/)
    await assert.rejects(previewFile(d, '/dev/zero'), /不是普通文件/)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('大文本只读取开头部分', async () => {
  const d = mkdtempSync(path.join(tmpdir(), 'hive-ws-'))
  try {
    writeFileSync(path.join(d, 'big.log'), Buffer.alloc(3 * 1024 * 1024, 'a'))
    const r = await previewFile(d, 'big.log')
    assert.equal(r.kind, 'text')
    assert.equal(r.content.length, 262144)
    assert.equal(r.truncated, true)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('脚本和可执行文件不会被直接打开，凭据目录不预览', () => {
  const d = mkdtempSync(path.join(tmpdir(), 'hive-ws-'))
  try {
    writeFileSync(path.join(d, 'run.command'), 'echo hi')
    const binName = process.platform === 'win32' ? 'tool.cmd' : 'tool'
    writeFileSync(path.join(d, binName), 'x')
    if (process.platform !== 'win32') chmodSync(path.join(d, binName), 0o755)
    writeFileSync(path.join(d, 'notes.md'), '# hi')
    assert.equal(opensAsProgram(path.join(d, 'run.command')), true)
    assert.equal(opensAsProgram(path.join(d, binName)), true)
    assert.equal(opensAsProgram(path.join(d, 'notes.md')), false)
    assert.equal(isSensitivePath(path.join(homedir(), '.ssh', 'id_rsa')), true)
    assert.equal(isSensitivePath(path.join(d, 'notes.md')), false)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('Agent cd 进子工作区后输出的相对路径也能找到文件', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hive-subws-'))
  try {
    mkdirSync(path.join(root, '1218工作区', '交付'), { recursive: true })
    const real = path.join(root, '1218工作区', '交付', '报告.pptx')
    writeFileSync(real, 'x')
    writeFileSync(path.join(root, '顶层.md'), 'x')
    assert.equal(resolveLocalFilePath(root, '交付/报告.pptx'), real)
    assert.equal(resolveLocalFilePath(root, path.join(root, '交付', '报告.pptx')), real)
    assert.equal(resolveLocalFilePath(root, '顶层.md'), path.join(root, '顶层.md'))
    assert.equal(resolveLocalFilePath(root, '不存在/x.md'), path.join(root, '不存在', 'x.md'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('listAgentSkills 扫描 ~/.agents/skills、软链接和项目级 .agents/skills', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hive-skills-'))
  try {
    const fakeHome = path.join(root, 'home')
    const fakeProj = path.join(root, 'proj')
    const externalSkill = path.join(root, 'ext-cua')
    mkdirSync(path.join(fakeHome, '.agents', 'skills'), { recursive: true })
    mkdirSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'paper-writer'), { recursive: true })
    mkdirSync(path.join(fakeProj, '.agents', 'skills', 'proj-only'), { recursive: true })
    mkdirSync(externalSkill, { recursive: true })
    writeFileSync(path.join(externalSkill, 'SKILL.md'), '---\nname: cua-driver\ndescription: Drive GUI apps\n---\n')
    symlinkSync(externalSkill, path.join(fakeHome, '.agents', 'skills', 'cua-driver'), process.platform === 'win32' ? 'junction' : 'dir')
    writeFileSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'paper-writer', 'SKILL.md'), '---\nname: paper-writer\ndescription: Write papers\n---\n')
    writeFileSync(path.join(fakeProj, '.agents', 'skills', 'proj-only', 'SKILL.md'), '---\nname: proj-only\ndescription: Local skill\n---\n')

    const skills = listAgentSkills(fakeProj, { homeDir: fakeHome })
    for (const agent of ['Antigravity', 'Claude', 'Codex', 'Gemini']) {
      const names = skills[agent].map(s => s.name)
      assert.ok(names.includes('cua-driver'), `${agent} 应包含 ~/.agents/skills/cua-driver`)
      assert.ok(names.includes('proj-only'), `${agent} 应包含项目 .agents/skills/proj-only`)
    }
    assert.ok(skills.Antigravity.some(s => s.name === 'paper-writer' && s.source === 'Antigravity 配置'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Markdown link opens the real file via the desktop preview resolver', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'hive-mdlink-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'desktop'), { recursive: true })
  const file = path.join(root, 'desktop', 'upgrade.mjs')
  writeFileSync(file, 'line1\nline2\nline3')
  const link = resolveClientAbsPath('./desktop/upgrade.mjs#L2', root)
  const result = await previewFile(root, link)
  assert.equal(result.path, file)
  assert.deepEqual(result.range, { startLine: 2, endLine: 2 })
  if (process.platform === 'win32') assert.equal((await previewFile(root, '/' + link)).path, file)
})

test('folder links, line ranges, encoded hashes and literal filenames stay distinct', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'preview-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(await previewFile(dir, './'), { kind: 'directory', path: dir })
  const demo = path.join(dir, 'demo.md')
  writeFileSync(demo, 'a\nb\nc')
  assert.equal((await previewFile(dir, 'demo.md')).kind, 'markdown')
  const result = await previewFile(dir, 'demo.md#L2-L3')
  assert.equal(result.kind, 'text')
  assert.deepEqual(result.range, { startLine: 2, endLine: 3 })
  assert.deepEqual((await previewFile(dir, 'demo.md%23L2-L3')).range, { startLine: 2, endLine: 3 })
  assert.deepEqual((await previewFile(dir, pathToFileURL(demo).href + '#L2-L3')).range, { startLine: 2, endLine: 3 })
  assert.deepEqual((await previewFile(dir, 'demo.md:2:5')).range, { startLine: 2, endLine: 2 })
  assert.equal((await previewFile(dir, 'demo.md#L0')).range, undefined)
  writeFileSync(path.join(dir, 'demo.md#L2'), 'literal')
  const literal = await previewFile(dir, 'demo.md#L2')
  assert.equal(literal.content, 'literal')
  assert.equal(literal.range, undefined)
})

test('renderer and desktop decode a Markdown path only once, including encoded separators', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'link-encoding-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'src'))
  writeFileSync(path.join(root, 'src', 'demo.md'), 'nested')
  const literal = path.join(root, 'src%2Fdemo.md')
  const link = resolveClientAbsPath('./src%252Fdemo.md', root)
  for (const input of [link, pathToFileURL(literal).href, 'src%252Fdemo.md']) {
    assert.equal(resolveLocalFilePath(root, input), literal)
  }
  writeFileSync(literal, 'literal')
  const result = await previewFile(root, link + '#L1')
  assert.equal(result.content, 'literal')
  assert.equal(result.range.startLine, 1)
})
