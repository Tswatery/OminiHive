import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  buildIsolatedNpmrcContent, decodeWindowsProcessChunk, managedNpmCache, managedNpmLogs,
  npmInstallEnv, resolveNpmInvocation
} from '../desktop/upgrade.mjs'
import { buildSearchDirs, readNpmrcPrefix } from '../desktop/platform.mjs'

test('Windows GBK console output is decoded instead of shown as mojibake', () => {
  // "'D:\Program' 不是内部或外部命令，也不是可运行的程序或批处理文件。" in GBK.
  const gbk = Buffer.from([
    0x27, 0x44, 0x3a, 0x5c, 0x50, 0x72, 0x6f, 0x67, 0x72, 0x61, 0x6d, 0x27, 0x20,
    0xb2, 0xbb, 0xca, 0xc7, 0xc4, 0xda, 0xb2, 0xbf, 0xbb, 0xf2, 0xcd, 0xe2, 0xb2, 0xbf,
    0xc3, 0xfc, 0xc1, 0xee, 0xa3, 0xac, 0xd2, 0xb2, 0xb2, 0xbb, 0xca, 0xc7, 0xbf, 0xc9,
    0xd4, 0xcb, 0xd0, 0xd0, 0xb5, 0xc4, 0xb3, 0xcc, 0xd0, 0xf2, 0xbb, 0xf2, 0xc5, 0xfa,
    0xb4, 0xa6, 0xc0, 0xed, 0xce, 0xc4, 0xbc, 0xfe, 0xa1, 0xa3
  ])
  assert.equal(
    decodeWindowsProcessChunk(gbk, 'win32'),
    "'D:\\Program' 不是内部或外部命令，也不是可运行的程序或批处理文件。"
  )

  // Real UTF-8 output (npm/node) is left untouched.
  assert.equal(decodeWindowsProcessChunk(Buffer.from('中文安装日志', 'utf8'), 'win32'), '中文安装日志')
  assert.equal(decodeWindowsProcessChunk(Buffer.from('plain ASCII', 'utf8'), 'win32'), 'plain ASCII')
})

test('Windows npm install prefers node.exe and npm-cli.js over the npm.cmd shim', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'omini-npm-runner-'))
  try {
    const jsDir = path.join(root, 'node_modules', 'npm', 'bin')
    mkdirSync(jsDir, { recursive: true })
    const js = path.join(jsDir, 'npm-cli.js')
    const node = path.join(root, 'node.exe')
    const npmCmd = path.join(root, 'npm.cmd')
    writeFileSync(js, '')
    writeFileSync(node, '')
    writeFileSync(npmCmd, [
      '@ECHO off',
      'SETLOCAL',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & "%_prog%"  "%dp0%\\node_modules\\npm\\bin\\npm-cli.js" %*'
    ].join('\r\n'))

    const runner = await resolveNpmInvocation(root, 'win32')
    assert.equal(runner.cmd, node)
    assert.deepEqual(runner.args, [js])
    assert.equal(runner.env, undefined)

    // If node.exe is missing, Electron itself runs the CLI with ELECTRON_RUN_AS_NODE.
    rmSync(node)
    const electronRunner = await resolveNpmInvocation(root, 'win32')
    assert.equal(electronRunner.cmd, process.execPath)
    assert.deepEqual(electronRunner.args, [js])
    assert.equal(electronRunner.env.ELECTRON_RUN_AS_NODE, '1')

    // A non-Node shim still falls back to the .cmd path; resolveSpawnSpec handles its quoting.
    rmSync(js)
    const shimRunner = await resolveNpmInvocation(root, 'win32')
    assert.equal(shimRunner.cmd, npmCmd)
    assert.deepEqual(shimRunner.args, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('npm installs strip uppercase NPM_CONFIG_* vars and isolate cache, logs-dir, prefix and npmrc', () => {
  const env = npmInstallEnv(
    {
      PATH: 'D:\\Program Files\\nodejs',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      NPM_CONFIG_CACHE: 'D:\\Program Files\\nodejs\\node_cache',
      NPM_CONFIG_LOGS_DIR: 'D:\\Program Files\\nodejs\\node_cache\\_logs',
      NPM_CONFIG_PREFIX: 'D:\\Program Files\\nodejs\\node_global',
      NPM_CONFIG_GLOBAL: 'true',
      NPM_CONFIG_USERCONFIG: 'C:\\Users\\demo\\.npmrc',
      NPM_CONFIG_GLOBALCONFIG: 'D:\\Program Files\\nodejs\\etc\\npmrc'
    },
    { ELECTRON_RUN_AS_NODE: '1' },
    {
      cacheDir: managedNpmCache,
      logsDir: managedNpmLogs,
      prefix: 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage',
      userconfig: 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-npmrc',
      globalconfig: 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-npmrc'
    }
  )
  assert.equal(env.NPM_CONFIG_CACHE, undefined)
  assert.equal(env.NPM_CONFIG_LOGS_DIR, undefined)
  assert.equal(env.NPM_CONFIG_PREFIX, undefined)
  assert.equal(env.NPM_CONFIG_GLOBAL, undefined)
  assert.equal(env.NPM_CONFIG_USERCONFIG, undefined)
  assert.equal(env.NPM_CONFIG_GLOBALCONFIG, undefined)
  assert.equal(env.npm_config_cache, managedNpmCache)
  assert.equal(env.npm_config_logs_dir, managedNpmLogs)
  assert.ok(env.npm_config_cache.endsWith('npm-cache'))
  assert.ok(env.npm_config_logs_dir.endsWith('_logs'))
  assert.equal(env.npm_config_prefix, 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage')
  assert.equal(env.npm_config_userconfig, 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-npmrc')
  assert.equal(env.npm_config_globalconfig, 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-npmrc')
  assert.equal(env.PATH, 'D:\\Program Files\\nodejs')
  assert.equal(env.ComSpec, 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(env.npm_config_global, 'false')
  assert.equal(env.npm_config_color, 'false')
  assert.equal(env.npm_config_progress, 'false')
})

test('isolated npmrc drops Program Files cache/prefix/logs-dir while keeping proxy settings', () => {
  const filtered = buildIsolatedNpmrcContent([
    '# user npmrc',
    'prefix=D:\\Program Files\\nodejs\\node_global',
    'cache=D:\\Program Files\\nodejs\\node_cache',
    'logs-dir=D:\\Program Files\\nodejs\\node_cache\\_logs',
    'global=true',
    'proxy=http://127.0.0.1:7897',
    'https-proxy=http://127.0.0.1:7897',
    'strict-ssl=false'
  ].join('\r\n'))
  assert.equal(filtered, 'proxy=http://127.0.0.1:7897\nhttps-proxy=http://127.0.0.1:7897\nstrict-ssl=false\n')
})

test('Windows search dirs include custom npmrc prefix so globally installed CLIs like omp are discovered', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'omini-npmrc-prefix-'))
  try {
    const npmrc = path.join(dir, '.npmrc')
    writeFileSync(npmrc, 'cache=D:\\Program Files\\nodejs\\node_cache\r\nprefix="D:\\Program Files\\nodejs\\node_global"\r\n')
    assert.equal(readNpmrcPrefix(npmrc), 'D:\\Program Files\\nodejs\\node_global')
    const dirs = buildSearchDirs('win32', { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming', PATH: '' }, npmrc)
    assert.ok(dirs.includes('D:\\Program Files\\nodejs\\node_global'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
