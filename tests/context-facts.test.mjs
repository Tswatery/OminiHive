import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {readGitFacts,readGitFactsAsync} from '../desktop/context-facts.mjs'

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'ominihive-facts-'))
  const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'})
  git('init', '-q')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 't')
  writeFileSync(path.join(dir, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  return {dir, git}
}

test('异步 Git 事实与同步版本结果一致，并跳过 .ominihive 目录', async () => {
  const {dir} = makeRepo()
  try {
    writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n')
    writeFileSync(path.join(dir, 'b.txt'), 'new\n')
    writeFileSync(path.join(dir, '.ominihive-skip'), '')
    const sync = readGitFacts(dir)
    const async = await readGitFactsAsync(dir, {maxAgeMs: 0})
    assert.deepEqual(async, sync)
    assert.equal(async.isRepo, true)
    const a = async.files.find(f => f.path === 'a.txt')
    assert.deepEqual(a, {path: 'a.txt', status: 'M', added: 1, deleted: 0})
    assert.equal(async.files.find(f => f.path === 'b.txt')?.status, 'U')
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('异步 Git 事实按项目缓存并合并并发请求，过期后重新扫描', async () => {
  const {dir} = makeRepo()
  try {
    const [p1, p2] = [readGitFactsAsync(dir), readGitFactsAsync(dir)]
    assert.equal(p1, p2, '并发调用应共享同一次扫描')
    const first = await p1
    assert.equal(first.totalChanged, 0)
    writeFileSync(path.join(dir, 'c.txt'), 'x\n')
    assert.equal((await readGitFactsAsync(dir)).totalChanged, 0, '缓存有效期内不重新扫描')
    assert.equal((await readGitFactsAsync(dir, {maxAgeMs: 0})).totalChanged, 1, '过期后应读到新改动')
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('只读快照不占用 index.lock，非仓库目录直接返回', async () => {
  const {dir} = makeRepo()
  try {
    writeFileSync(path.join(dir, 'a.txt'), 'changed\n')
    await readGitFactsAsync(dir, {maxAgeMs: 0})
    readGitFacts(dir)
    assert.equal(existsSync(path.join(dir, '.git', 'index.lock')), false)
  } finally { rmSync(dir, {recursive: true, force: true}) }
  const plain = mkdtempSync(path.join(tmpdir(), 'ominihive-plain-'))
  try {
    assert.deepEqual(await readGitFactsAsync(plain), {isRepo: false, branch: '', files: [], totalChanged: 0})
  } finally { rmSync(plain, {recursive: true, force: true}) }
})
