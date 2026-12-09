import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildNsisScript, findMakensis, numericVersion } from '../scripts/windows-installer.mjs'

test('installer numeric version can satisfy NSIS VIProductVersion', () => {
  assert.equal(numericVersion('0.4.0-beta'), '0.4.0.0')
  assert.equal(numericVersion('v1.2.3'), '1.2.3.0')
  assert.equal(numericVersion('1.2.3.4'), '1.2.3.4')
  assert.equal(numericVersion('bad'), '0.0.0.0')
})

test('NSIS installer installs per user, quotes the app path, and creates shortcuts', () => {
  const script = buildNsisScript({
    appDir: 'D:\\Program Files\\OminiHive\\win32-x64',
    outFile: 'D:\\Program Files\\OminiHive\\Setup.exe',
    version: '0.4.0-beta',
    icon: ''
  })
  assert.match(script, /Unicode true/)
  assert.match(script, /RequestExecutionLevel user/)
  assert.match(script, /InstallDir "\$LOCALAPPDATA\\Programs\\OminiHive"/)
  assert.doesNotMatch(script, /MUI_PAGE_DIRECTORY/)
  assert.match(script, /SetShellVarContext current/)
  assert.ok(script.includes('File /r "${APP_SOURCE}\\*"'))
  assert.match(script, /tasklist \/FI "IMAGENAME eq OminiHive\.exe"/)
  assert.match(script, /CreateShortCut "\$SMPROGRAMS\\OminiHive\\OminiHive\.lnk"/)
  assert.match(script, /WriteUninstaller "\$INSTDIR\\Uninstall\.exe"/)
  assert.match(script, /MUI_FINISHPAGE_RUN "\$INSTDIR\\OminiHive\.exe"/)
  assert.match(script, /VIProductVersion "\$\{APP_VERSION_NUMERIC\}"/)
  assert.match(script, /DisplayVersion" "\$\{APP_VERSION\}"/)
  assert.match(script, /RMDir \/r "\$INSTDIR"/)
})

test('findMakensis prefers an explicit path and falls back to PATH', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'omini-nsis-'))
  try {
    const bin = path.join(root, 'makensis')
    writeFileSync(bin, '')
    assert.equal(findMakensis({ env: { MAKENSIS: bin }, platform: 'darwin' }), bin)
    assert.equal(findMakensis({ env: {}, platform: 'darwin' }), 'makensis')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
