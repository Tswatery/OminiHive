import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  samePathForPlatform,
  isFilesystemRoot,
  joinPathEnv,
  candidateExecutablePaths,
  extractNodeScriptFromCmdShim,
  resolveSpawnSpec,
  spawnChildOptions
} from '../desktop/platform.mjs'
import { parseWindowsSystemProxy, parseDarwinSystemProxy } from '../desktop/antigravity-env.mjs'
import { opensAsProgram } from '../desktop/workspace.mjs'

test('samePathForPlatform compares case-insensitively on darwin and win32', () => {
  assert.equal(samePathForPlatform('/Users/Lin/Code', '/users/lin/code', 'darwin'), true)
  assert.equal(samePathForPlatform('C:\\Users\\Lin\\Project', 'c:/users/lin/project', 'win32'), true)
  assert.equal(samePathForPlatform('/home/Lin/code', '/home/lin/code', 'linux'), false)
})

test('isFilesystemRoot blocks POSIX root, Windows drive roots, and UNC roots', () => {
  assert.equal(isFilesystemRoot('/', 'darwin'), true)
  assert.equal(isFilesystemRoot('/Users/lin', 'darwin'), false)
  assert.equal(isFilesystemRoot('C:\\', 'win32'), true)
  assert.equal(isFilesystemRoot('c:', 'win32'), true)
  assert.equal(isFilesystemRoot('D:/', 'win32'), true)
  assert.equal(isFilesystemRoot('\\\\server\\share\\', 'win32'), true)
  assert.equal(isFilesystemRoot('C:\\Users\\lin\\repo', 'win32'), false)
})

test('joinPathEnv uses platform PATH delimiter and deduplicates entries', () => {
  assert.equal(joinPathEnv(['/a', '/b', '/a', ''], 'darwin'), '/a:/b')
  assert.equal(joinPathEnv(['C:\\bin', 'D:\\tools', 'C:\\bin'], 'win32'), 'C:\\bin;D:\\tools')
})

test('candidateExecutablePaths expands .exe/.cmd/.bat on Windows only when extensionless', () => {
  const winList = candidateExecutablePaths('/dir', 'codex', 'win32')
  assert.deepEqual(winList, [
    path.join('/dir', 'codex.exe'),
    path.join('/dir', 'codex.cmd'),
    path.join('/dir', 'codex.bat'),
    path.join('/dir', 'codex')
  ])
  assert.deepEqual(candidateExecutablePaths('/dir', 'claude.exe', 'win32'), [path.join('/dir', 'claude.exe')])
  assert.deepEqual(candidateExecutablePaths('/dir', 'codex', 'darwin'), [path.join('/dir', 'codex')])
})

test('extractNodeScriptFromCmdShim and resolveSpawnSpec bypass cmd.exe for npm .cmd shims on Windows', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ominihive-cmdshim-'))
  try {
    const jsDir = path.join(dir, 'node_modules', '@openai', 'codex', 'bin')
    mkdirSync(jsDir, { recursive: true })
    const jsFile = path.join(jsDir, 'codex.js')
    writeFileSync(jsFile, 'console.log("ok")\n')

    const cmdFile = path.join(dir, 'codex.cmd')
    const npmShim = [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*'
    ].join('\r\n')
    writeFileSync(cmdFile, npmShim)

    assert.equal(extractNodeScriptFromCmdShim(cmdFile), jsFile)

    const spec = resolveSpawnSpec(cmdFile, ['app-server', '--stdio'], { FOO: '1' }, 'win32')
    assert.equal(spec.cmd, process.execPath)
    assert.deepEqual(spec.args, [jsFile, 'app-server', '--stdio'])
    assert.equal(spec.env.ELECTRON_RUN_AS_NODE, '1')

    // Non-Node batch wrapper falls back to ComSpec /d /s /c without shell interpolation
    const plainBat = path.join(dir, 'tool.bat')
    writeFileSync(plainBat, '@echo off\r\nmy-native-tool.exe %*\r\n')
    const batSpec = resolveSpawnSpec(plainBat, ['-p', 'hello & world'], { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, 'win32')
    assert.equal(batSpec.cmd, 'C:\\Windows\\System32\\cmd.exe')
    assert.deepEqual(batSpec.args, ['/d', '/s', '/c', plainBat, '-p', 'hello & world'])

    // spawnChildOptions hides console windows and disables detached process groups on win32
    assert.deepEqual(spawnChildOptions({ stdio: 'pipe' }, 'win32'), { stdio: 'pipe', detached: false, windowsHide: true })
    assert.deepEqual(spawnChildOptions({ stdio: 'pipe' }, 'darwin'), { stdio: 'pipe', detached: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DeepSeek desktop dsh.cmd retains the bundled runtime and startup flag', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ominihive-deepseek-'))
  try {
    const binDir = path.join(root, 'resources', 'runtime', 'cli', 'bin')
    const launcher = path.join(binDir, 'dsh.cmd')
    const runtime = path.join(root, 'DeepSeek Harness.exe')
    const archive = path.join(root, 'resources', 'app.asar')
    const entry = path.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
    mkdirSync(binDir, { recursive: true })
    writeFileSync(runtime, '')
    writeFileSync(archive, '')
    writeFileSync(launcher, [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'set "ELECTRON_RUN_AS_NODE=1"',
      '"%~dp0..\\..\\..\\..\\DeepSeek Harness.exe" --expose-internals "%~dp0..\\..\\..\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" %*',
      'exit /b %errorlevel%'
    ].join('\r\n'))

    const args = ['headless', '--json', '--', '请只回复 OK & 确认']
    assert.deepEqual(resolveSpawnSpec(launcher, args, { EXAMPLE: 'preserved' }, 'win32'), {
      cmd: runtime,
      args: ['--expose-internals', entry, ...args],
      env: { EXAMPLE: 'preserved', ELECTRON_RUN_AS_NODE: '1' }
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('parseWindowsSystemProxy parses global and per-protocol registry proxy settings', () => {
  const disabled = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    '    ProxyEnable    REG_DWORD    0x0',
    '    ProxyServer    REG_SZ    127.0.0.1:7897'
  ].join('\r\n')
  assert.equal(parseWindowsSystemProxy(disabled), null)

  const globalReg = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    127.0.0.1:7897',
    '    ProxyOverride    REG_SZ    localhost;127.*;10.0.0.1;<local>'
  ].join('\r\n')
  assert.deepEqual(parseWindowsSystemProxy(globalReg), {
    http: 'http://127.0.0.1:7897',
    https: 'http://127.0.0.1:7897',
    socks: '',
    exceptions: ['localhost', '127.*', '10.0.0.1']
  })

  const multiSchemeReg = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891'
  ].join('\r\n')
  assert.deepEqual(parseWindowsSystemProxy(multiSchemeReg), {
    http: 'http://127.0.0.1:7890',
    https: 'http://127.0.0.1:7890',
    socks: 'socks5h://127.0.0.1:7891',
    exceptions: []
  })

  // Ensure Darwin parser remains intact
  const darwinText = [
    '<dictionary> {',
    '  HTTPEnable : 1',
    '  HTTPProxy : 127.0.0.1',
    '  HTTPPort : 7897',
    '  HTTPSEnable : 1',
    '  HTTPSProxy : 127.0.0.1',
    '  HTTPSPort : 7897',
    '}'
  ].join('\n')
  assert.equal(parseDarwinSystemProxy(darwinText)?.https, 'http://127.0.0.1:7897')
})

test('opensAsProgram blocks Windows executable and script extensions from auto-launching', () => {
  for (const ext of ['.exe', '.bat', '.cmd', '.ps1', '.msi', '.vbs', '.reg', '.lnk']) {
    assert.equal(opensAsProgram(`/tmp/demo${ext}`), true, `Expected ${ext} to be treated as executable`)
  }
})
