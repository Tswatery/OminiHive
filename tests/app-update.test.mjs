import test from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions, pickPlatformAsset, extractReleaseNotes, checkAppUpdate } from '../desktop/app-update.mjs'

test('compareVersions handles semver prefixes and prereleases', () => {
  assert.ok(compareVersions('v0.3.8', '0.3.7') > 0)
  assert.ok(compareVersions('0.4.0', '0.3.99') > 0)
  assert.equal(compareVersions('v0.3.7', '0.3.7'), 0)
  assert.ok(compareVersions('0.3.7', '0.3.8') < 0)
  assert.ok(compareVersions('0.3.8', '0.3.8-beta.1') > 0)
})

test('pickPlatformAsset selects matching archive for macOS and Windows', () => {
  const assets = [
    { name: 'OminiHive-v0.3.8-darwin-arm64.zip', browser_download_url: 'https://example.com/mac.zip', size: 130000000, digest: 'sha256:abc' },
    { name: 'OminiHive-v0.3.8-win32-x64.zip', browser_download_url: 'https://example.com/win.zip', size: 150000000 }
  ]
  assert.equal(pickPlatformAsset(assets, 'darwin', 'arm64')?.name, 'OminiHive-v0.3.8-darwin-arm64.zip')
  assert.equal(pickPlatformAsset(assets, 'win32', 'x64')?.name, 'OminiHive-v0.3.8-win32-x64.zip')
  assert.equal(pickPlatformAsset(assets, 'win32', 'arm64')?.name, 'OminiHive-v0.3.8-win32-x64.zip')
})

test('extractReleaseNotes strips full-changelog footer and preserves readable notes', () => {
  assert.equal(extractReleaseNotes('**Full Changelog**: https://github.com/Tswatery/OminiHive/compare/v0.3.6...v0.3.7'), '')
  assert.equal(
    extractReleaseNotes('### 本次更新\n- 支持项目拖拽排序\n- 支持对话选择子文件夹\n\n**Full Changelog**: https://github.com/a/b'),
    '### 本次更新\n- 支持项目拖拽排序\n- 支持对话选择子文件夹'
  )
})

test('checkAppUpdate detects newer GitHub release and resolves platform download URL', async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      tag_name: 'v0.3.8',
      name: 'OminiHive v0.3.8',
      body: '### 本次更新\n- 新增应用更新检测\n\n**Full Changelog**: https://github.com/Tswatery/OminiHive/compare/v0.3.7...v0.3.8',
      published_at: '2026-12-04T02:00:00Z',
      html_url: 'https://github.com/Tswatery/OminiHive/releases/tag/v0.3.8',
      assets: [
        { name: 'OminiHive-v0.3.8-darwin-arm64.zip', browser_download_url: 'https://github.com/dl/mac.zip', size: 131000000, digest: 'sha256:deadbeef' }
      ]
    })
  })
  const info = await checkAppUpdate({
    currentVersion: '0.3.7',
    fetchImpl: mockFetch,
    platform: 'darwin',
    arch: 'arm64'
  })
  assert.equal(info.hasUpdate, true)
  assert.equal(info.latestVersion, '0.3.8')
  assert.equal(info.downloadUrl, 'https://github.com/dl/mac.zip')
  assert.equal(info.assetDigest, 'sha256:deadbeef')
  assert.equal(info.notes, '### 本次更新\n- 新增应用更新检测')

  const same = await checkAppUpdate({
    currentVersion: '0.3.8',
    fetchImpl: mockFetch,
    platform: 'darwin',
    arch: 'arm64'
  })
  assert.equal(same.hasUpdate, false)
})
