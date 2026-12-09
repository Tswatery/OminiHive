import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  buildMacInstallScript, buildWinInstallScript, createAppUpdater, findStagedSource,
  installTargetFromExec, macBundleFromExec, posixQuote, powerShellQuote, validateDownloadUrl
} from '../desktop/app-updater.mjs'

test('updater resolves bundle and install targets per platform', () => {
  assert.equal(macBundleFromExec('/Applications/OminiHive.app/Contents/MacOS/OminiHive'), '/Applications/OminiHive.app')
  assert.equal(macBundleFromExec('/usr/local/bin/node'), '')
  assert.equal(
    installTargetFromExec('/Applications/OminiHive.app/Contents/MacOS/OminiHive', 'darwin'),
    '/Applications/OminiHive.app'
  )
  assert.equal(
    installTargetFromExec('C:\\Users\\lin\\AppData\\Local\\OminiHive-win32-x64\\OminiHive.exe', 'win32'),
    'C:\\Users\\lin\\AppData\\Local\\OminiHive-win32-x64'
  )
})

test('installer scripts quote paths and contain the swap steps', () => {
  assert.equal(posixQuote("a'b"), "'a'\\''b'")
  assert.equal(powerShellQuote("a'b"), "'a''b'")

  const mac = buildMacInstallScript({
    pid: 42,
    target: '/Applications/OminiHive.app',
    source: "/tmp/updates/OminiHive's build/OminiHive.app"
  })
  assert.match(mac, /PID=42/)
  assert.match(mac, /mv "\$TARGET" "\$OLD"/)
  assert.match(mac, /ditto "\$SOURCE" "\$TARGET"/)
  assert.match(mac, /xattr -dr com\.apple\.quarantine/)
  assert.match(mac, /open "\$TARGET"/)
  assert.match(mac, /OminiHive'\\''s build/)

  const win = buildWinInstallScript({
    pid: 7,
    target: 'C:\\Apps\\OminiHive-win32-x64',
    source: 'C:\\Users\\lin\\AppData\\Roaming\\OminiHive\\updates\\9.9.9\\extract\\OminiHive-win32-x64'
  })
  assert.match(win, /\$processId = 7/)
  assert.match(win, /Wait-Process/)
  assert.match(win, /Rename-Item -LiteralPath \$target/)
  assert.match(win, /Move-Item -LiteralPath \$source -Destination \$target/)
  assert.match(win, /Start-Process -FilePath/)
  assert.match(win, /OminiHive\.exe/)
})

test('update downloads are restricted to HTTPS GitHub hosts', () => {
  assert.equal(validateDownloadUrl('https://github.com/a/b.zip').hostname, 'github.com')
  assert.equal(validateDownloadUrl('https://objects.githubusercontent.com/a.zip').hostname, 'objects.githubusercontent.com')
  assert.throws(() => validateDownloadUrl('http://github.com/a.zip'), /HTTPS/)
  assert.throws(() => validateDownloadUrl('https://evil.example/a.zip'), /GitHub/)
  assert.throws(() => validateDownloadUrl('https://github.com.evil.example/a.zip'), /GitHub/)
})

test('findStagedSource locates the app dir in macOS and Windows archives', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'omini-staged-'))
  try {
    const macRoot = path.join(root, 'mac')
    const macApp = path.join(macRoot, 'OminiHive.app')
    mkdirSync(path.join(macApp, 'Contents'), { recursive: true })
    writeFileSync(path.join(macApp, 'Contents', 'Info.plist'), '')
    assert.equal(findStagedSource(macRoot, 'darwin'), macApp)

    const winRoot = path.join(root, 'win')
    const winApp = path.join(winRoot, 'OminiHive-win32-x64')
    mkdirSync(winApp, { recursive: true })
    writeFileSync(path.join(winApp, 'OminiHive.exe'), '')
    assert.equal(findStagedSource(winRoot, 'win32'), winApp)

    assert.equal(findStagedSource(path.join(root, 'empty'), 'darwin'), '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('updater rejects missing digests and mismatched archives before extraction', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'omini-updater-'))
  try {
    const target = path.join(root, 'OminiHive.app')
    mkdirSync(path.join(target, 'Contents', 'MacOS'), { recursive: true })
    const execPath = path.join(target, 'Contents', 'MacOS', 'OminiHive')
    writeFileSync(execPath, '')
    const updater = createAppUpdater({
      isPackaged: true,
      execPath,
      platform: 'darwin',
      userData: root,
      version: '0.3.12',
      fetchImpl: async () => new Response('hello')
    })

    await assert.rejects(
      updater.download({ version: '9.9.9', downloadUrl: 'https://github.com/a/b.zip', assetName: 'b.zip', assetDigest: '' }),
      /校验值/
    )
    assert.equal(updater.status().supported, true)

    await assert.rejects(
      updater.download({
        version: '9.9.9',
        downloadUrl: 'https://github.com/a/b.zip',
        assetName: 'b.zip',
        assetSize: 5,
        assetDigest: 'sha256:' + '0'.repeat(64)
      }),
      /校验失败/
    )
    assert.equal(updater.status().phase, 'error')
    assert.equal(updater.status().ready, false)
    assert.throws(() => updater.install(), /尚未下载完成/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


test('updater restores a staged update after a normal restart', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'omini-restore-'))
  try {
    const target = path.join(root, 'OminiHive.app')
    mkdirSync(path.join(target, 'Contents', 'MacOS'), { recursive: true })
    const execPath = path.join(target, 'Contents', 'MacOS', 'OminiHive')
    writeFileSync(execPath, '')
    const updateDir = path.join(root, 'updates', '9.9.9')
    const source = path.join(updateDir, 'extract', 'OminiHive.app')
    mkdirSync(path.join(source, 'Contents'), { recursive: true })
    writeFileSync(path.join(source, 'Contents', 'Info.plist'), '')
    mkdirSync(path.join(root, 'updates'), { recursive: true })
    writeFileSync(path.join(root, 'updates', 'manifest.json'), JSON.stringify({
      version: '9.9.9', dir: updateDir, source, target, archive: '', platform: 'darwin', createdAt: Date.now()
    }))
    const updater = createAppUpdater({
      isPackaged: true, execPath, platform: 'darwin', userData: root, version: '0.3.12'
    })
    updater.cleanup()
    assert.equal(updater.status().phase, 'ready')
    assert.equal(updater.status().ready, true)
    assert.equal(updater.status().version, '9.9.9')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('updater refuses in-place updates outside a packaged app', () => {
  const updater = createAppUpdater({ isPackaged: false, execPath: '/Applications/OminiHive.app/Contents/MacOS/OminiHive' })
  assert.equal(updater.status().supported, false)
  assert.throws(() => updater.install(), /尚未下载完成/)
})
