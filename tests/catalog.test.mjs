import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createCatalog, configContentFingerprint } from '../desktop/catalog.mjs'
import { harnessConfigFiles, parseOmpModels } from '../desktop/harness-models.mjs'

const model = { id: 'gpt-x', label: 'GPT X', isDefault: true, efforts: ['low', 'high'] }

test('OMP registry writes during discovery do not invalidate its own result, but later changes do', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-omp-registry-'))
  try {
    const files = harnessConfigFiles('OhMyPi').map(file => path.basename(file))
    assert.deepEqual(files, ['config.yml', 'models.yml'])
    const db = path.join(dir, 'models.db-wal')
    const stamp = () => JSON.stringify(configContentFingerprint('OhMyPi', db))
    let calls = 0, config = 'initial'
    const load = async () => {
      writeFileSync(db, Buffer.alloc(++calls))
      if (calls === 3) config = 'edited while loading'
      return parseOmpModels(JSON.stringify({ models: [
        { id: 'fixed', thinking: [] }, { id: 'unspecified' }, { id: 'disabled', thinking: ['off'] }
      ] }))
    }
    const catalog = createCatalog(dir, load, () => config, stamp)
    const rows = await catalog.get('OhMyPi')
    assert.deepEqual(rows[0].efforts, [])
    assert.ok(rows[1].efforts.length)
    assert.deepEqual(rows[2].efforts, [])
    assert.deepEqual(await catalog.get('OhMyPi'), rows)
    assert.equal(calls, 1)
    const reopened = createCatalog(dir, load, () => config, stamp)
    assert.deepEqual(reopened.peek('OhMyPi').list, rows)
    writeFileSync(db, 'external registry update')
    assert.deepEqual(reopened.peek('OhMyPi').list, [])
    await reopened.get('OhMyPi')
    assert.equal(calls, 2)
    await assert.rejects(reopened.get('OhMyPi', { force: true }), /配置已变化/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('catalog keeps the last known models when a probe fails instead of reporting none', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-catalog-'))
  try {
    let fp = 'v1'
    let fail = false
    const catalog = createCatalog(dir, async () => {
      if (fail) throw Error('timeout')
      return [model]
    }, () => fp)
    assert.deepEqual((await catalog.get('Codex')).map(m => m.id), ['gpt-x'])

    // Config changed (cache invalid) and the CLI probe times out under load.
    fp = 'v2'
    fail = true
    assert.deepEqual((await catalog.get('Codex')).map(m => m.id), ['gpt-x'])

    // Once the probe works again the fresh result is used.
    fail = false
    assert.deepEqual((await catalog.get('Codex')).map(m => m.id), ['gpt-x'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('catalog surfaces a probe failure when nothing was ever known', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-catalog-'))
  try {
    const catalog = createCatalog(dir, async () => { throw Error('timeout') }, () => 'v1')
    await assert.rejects(catalog.get('Codex'), /timeout/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('configContentFingerprint ignores Codex token refreshes and project trust churn', () => {
  const auth1 = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'acc-1', access_token: 'tok-a' }, last_refresh: '2026-12-01T00:00:00Z' })
  const auth2 = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'acc-1', access_token: 'tok-b' }, last_refresh: '2026-12-06T00:00:00Z' })
  const authOther = JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'acc-2', access_token: 'tok-b' } })
  assert.deepEqual(configContentFingerprint('Codex', '/tmp/auth.json', auth1), configContentFingerprint('Codex', '/tmp/auth.json', auth2))
  assert.notDeepEqual(configContentFingerprint('Codex', '/tmp/auth.json', auth1), configContentFingerprint('Codex', '/tmp/auth.json', authOther))

  const cfg1 = 'model = "gpt-5"\n[projects."/a"]\ntrust_level = "trusted"\n'
  const cfg2 = 'model = "gpt-5"\n[projects."/a"]\ntrust_level = "trusted"\n[projects."/b"]\ntrust_level = "trusted"\n'
  const cfgChanged = 'model = "gpt-6"\n[projects."/a"]\ntrust_level = "trusted"\n'
  assert.deepEqual(configContentFingerprint('Codex', '/tmp/config.toml', cfg1), configContentFingerprint('Codex', '/tmp/config.toml', cfg2))
  assert.notDeepEqual(configContentFingerprint('Codex', '/tmp/config.toml', cfg1), configContentFingerprint('Codex', '/tmp/config.toml', cfgChanged))
})

test('catalog supports custom ttlMs and stat-based fingerprinting for sqlite .db files', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-catalog-ttl-'))
  try {
    const dbFile = path.join(dir, 'models.db')
    writeFileSync(dbFile, Buffer.from([1, 2, 3, 4]))
    const fp1 = configContentFingerprint('OhMyPi', dbFile)
    assert.equal(fp1?.[0], 'stat')
    writeFileSync(dbFile, Buffer.from([1, 2, 3, 4, 5, 6]))
    const fp2 = configContentFingerprint('OhMyPi', dbFile)
    assert.notDeepEqual(fp1, fp2)

    let calls = 0
    const catalog = createCatalog(dir, async () => {
      calls++
      return [model]
    }, () => 'same')
    await catalog.get('OhMyPi', { ttlMs: 60_000 })
    await catalog.get('OhMyPi', { ttlMs: 60_000 })
    assert.equal(calls, 1)

    await new Promise(r => setTimeout(r, 25))
    await catalog.get('OhMyPi', { ttlMs: 10 })
    assert.equal(calls, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
