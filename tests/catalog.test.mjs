import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createCatalog, configContentFingerprint } from '../desktop/catalog.mjs'

const model = { id: 'gpt-x', label: 'GPT X', isDefault: true, efforts: ['low', 'high'] }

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
