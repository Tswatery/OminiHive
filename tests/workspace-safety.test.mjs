import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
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
    symlinkSync(externalSkill, path.join(fakeHome, '.agents', 'skills', 'cua-driver'), 'dir')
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
