import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  buildIsolatedNpmrcContent, decodeWindowsProcessChunk, managedNpmCache, managedNpmLogs,
  npmInstallEnv, probeCli, resolveNpmInvocation
} from '../desktop/upgrade.mjs'
import { buildSearchDirs, readNpmrcPrefix, resolveSpawnSpec } from '../desktop/platform.mjs'

test('Windows OMP runs official binary installer for the current user and restores a failed upgrade',
  { skip: process.platform !== 'win32' }, async t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'omp user-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const previous = process.env.LOCALAPPDATA
    let installer
    try {
      process.env.LOCALAPPDATA = dir
      installer = await import('../desktop/upgrade.mjs?user-omp')
    } finally {
      if (previous === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = previous
    }
    const { userOmp, installWindowsOmp } = installer
    assert.equal(userOmp, path.join(dir, 'omp', 'omp.exe'))
    const options = { env: { ...process.env, TEST_NODE: process.execPath } }
    // First-time install failure must not leave a broken omp.exe behind.
    await assert.rejects(installWindowsOmp(options, null, '', () => {
      mkdirSync(path.dirname(userOmp), { recursive: true })
      writeFileSync(userOmp, 'broken')
    }))
    assert.equal(existsSync(userOmp), false)
    // Stub the web response only. Exercise PowerShell binding, without network or PATH writes.
    const run = (cmd, args, { env }) => {
      assert.equal(path.basename(cmd), 'powershell.exe')
      assert.equal(env.PI_INSTALL_DIR, path.dirname(userOmp))
      if (!options.env.EXPECTED_REF) assert.equal(env.OMINIHIVE_OMP_REF, undefined)
      assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command'])
      const stub = `function Invoke-RestMethod([switch]$UseBasicParsing, $Uri, $TimeoutSec) {
        if ($Uri -ne 'https://omp.sh/install.ps1') { throw 'unexpected URL' }
        'param([switch]$Binary, $Ref)
         if (!$Binary -or $Ref -ne $env:EXPECTED_REF) { throw "bad arguments" }
         New-Item -ItemType Directory -Force -Path $env:PI_INSTALL_DIR | Out-Null
         Copy-Item -LiteralPath $env:TEST_NODE -Destination (Join-Path $env:PI_INSTALL_DIR "omp.exe") -Force'
      }; `
      execFileSync(cmd, [...args.slice(0, 3), stub + args[3]], { env, windowsHide: true })
    }
    await installWindowsOmp(options, null, '', run)
    options.env.EXPECTED_REF = process.version
    await installWindowsOmp(options, null, process.versions.node, run)
    await assert.rejects(installWindowsOmp(options, null, '999.0.0', () => {
      writeFileSync(userOmp, 'broken')
    }))
    assert.equal(await probeCli(userOmp, process.env), process.versions.node)
  })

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
      userconfig: 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-user.npmrc',
      globalconfig: 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-global.npmrc'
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
  assert.equal(env.npm_config_userconfig, 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-user.npmrc')
  assert.equal(env.npm_config_globalconfig, 'C:\\Users\\demo\\AppData\\Roaming\\OminiHive\\cli\\stage\\.ominihive-global.npmrc')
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
    const dirs = buildSearchDirs('win32', {
      APPDATA: 'C:\\Users\\demo\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
      PATH: ''
    }, npmrc)
    assert.ok(dirs.includes('D:\\Program Files\\nodejs\\node_global'))
    assert.ok(dirs.includes('C:\\Users\\demo\\AppData\\Local\\omp'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('failed execution, invalid output and outdated versions fail CLI probe; Bun shim resolves to bun.exe', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'probe-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'cli.cjs')
  writeFileSync(file, 'console.log("1.2.3");process.exit(1)')
  await assert.rejects(probeCli(file, process.env))
  writeFileSync(file, 'console.log("unknown")')
  await assert.rejects(probeCli(file, process.env), /无法识别/)
  writeFileSync(file, 'console.log("omp/19.6.0")')
  await assert.rejects(probeCli(file, process.env, '19.7.0'), /19.7.0/)
  assert.equal(await probeCli(file, process.env, '19.5.0'), '19.6.0')
  assert.equal(await probeCli(file, process.env), '19.6.0')
  const shim = path.join(dir, 'omp.cmd')
  writeFileSync(shim, 'SET "_prog=bun"\r\n"%_prog%" "%dp0%\\cli.cjs" %*')
  assert.equal(resolveSpawnSpec(shim, [], {}, 'win32').cmd, 'bun.exe')
})

test('Windows npm staging separates userconfig and globalconfig and activates launcher',
  { skip: process.platform !== 'win32' }, async t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'npm staging-'))
    const previous = process.env.APPDATA
    process.env.APPDATA = dir
    t.after(() => {
      if (previous === undefined) delete process.env.APPDATA
      else process.env.APPDATA = previous
      rmSync(dir, { recursive: true, force: true })
    })
    const { installClient, managedCodex } = await import('../desktop/upgrade.mjs?isolated')
    writeFileSync(path.join(dir, 'npm.cmd'), '"%dp0%\\fake.cjs"')
    writeFileSync(path.join(dir, 'fake.cjs'), [
      "const fs = require('fs'), assert = require('assert/strict')",
      "const arg = k => process.argv[process.argv.indexOf('--' + k) + 1]",
      "assert.notEqual(arg('userconfig'), arg('globalconfig'))",
      "for (const k of ['userconfig', 'globalconfig']) {",
      "  assert.equal(process.env['npm_config_' + k], arg(k)); fs.accessSync(arg(k))",
      "}",
      "fs.mkdirSync('node_modules/.bin', { recursive: true })",
      "fs.writeFileSync('node_modules/.bin/codex.cmd', '@echo codex 1.2.3')"
    ].join('\n'))
    const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
    const dirs = [dir, path.join(systemRoot, 'System32')]
    await installClient('Codex', '', '1.2.3', dirs)
    assert.equal(await probeCli(managedCodex, process.env), '1.2.3')

    // A separate process keeps the clients module's cached install paths inside this fixture.
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict'
      import { copyFileSync, unlinkSync, writeFileSync } from 'node:fs'
      import path from 'node:path'
      import { dirs, inventory, upgrade } from './desktop/clients.mjs'
      import { managedCodex, privateDir } from './desktop/upgrade.mjs'
      assert.equal(privateDir, path.join(process.env.APPDATA, 'OminiHive', 'cli'))
      dirs.splice(0, dirs.length, process.env.APPDATA, path.join(process.env.SystemRoot, 'System32'))
      const oldOmp = path.join(privateDir, 'omp.exe')
      copyFileSync(process.execPath, oldOmp)
      writeFileSync(managedCodex, '@exit /b 1')
      const rows = await inventory()
      assert.equal(rows.find(r => r.agent === 'OhMyPi').candidates[0].path, oldOmp)
      assert.deepEqual(rows.find(r => r.agent === 'Codex').candidates, [{ path: managedCodex, version: '0.0.0' }])
      let last
      await assert.rejects(upgrade('Codex', row => {
        last = row
        if (row.installProgress?.percent === 96) unlinkSync(managedCodex)
      }), /未能检测到可执行版本/)
      assert.equal(last.outcome.error, true)
    `], { env: { ...process.env, LOCALAPPDATA: dir, SystemRoot: systemRoot }, windowsHide: true })
  })
