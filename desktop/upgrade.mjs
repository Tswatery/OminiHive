import { spawn } from 'node:child_process'
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import {
  IS_WIN, candidateExecutablePaths, resolveSpawnSpec, extractNodeScriptFromCmdShim,
  joinPathEnv, userAppDataDir, execFileResolved
} from './platform.mjs'

export const privateDir = path.join(userAppDataDir(), 'cli')
// npm may inherit a global cache/prefix/logs-dir under Program Files (unwritable for a normal user)
// via ~/.npmrc, global npmrc, or uppercase Windows env vars like NPM_CONFIG_CACHE.
// Isolate all npm child processes into OminiHive's own user-writable cache and logs directory.
export const managedNpmCache = path.join(userAppDataDir(), 'npm-cache')
export const managedNpmLogs = path.join(managedNpmCache, '_logs')

const CONFLICTING_NPM_ENV_RE = /^npm_config_(?:cache|logs[_-]dir|prefix|global|userconfig|globalconfig|init[_-]module)$/i
const SAFE_NPMRC_KEY_RE = /^(?:proxy|https-proxy|noproxy|no-proxy|strict-ssl|cafile|ca|fetch-retry-[a-z-]+|fetch-timeout)$/i

/** Keep only safe network/proxy settings from a user's .npmrc so Program Files cache/prefix never leak in. */
export function buildIsolatedNpmrcContent(raw = '') {
  const kept = []
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    if (SAFE_NPMRC_KEY_RE.test(key)) kept.push(trimmed)
  }
  return kept.length ? kept.join('\n') + '\n' : ''
}

/** All npm child processes use OminiHive's own cache/logs/prefix, never a Program Files npmrc. */
export function npmInstallEnv(baseEnv = {}, extraEnv = {}, cacheOrOpts = managedNpmCache) {
  const opts = typeof cacheOrOpts === 'string'
    ? { cacheDir: cacheOrOpts }
    : (cacheOrOpts || {})
  const cacheDir = opts.cacheDir || managedNpmCache
  const logsDir = opts.logsDir || path.join(cacheDir, '_logs')
  const merged = { ...baseEnv, ...(extraEnv || {}) }
  // Windows env blocks are case-insensitive; remove any NPM_CONFIG_* uppercase variants first.
  for (const key of Object.keys(merged)) {
    if (CONFLICTING_NPM_ENV_RE.test(key)) delete merged[key]
  }
  const env = {
    ...merged,
    npm_config_cache: cacheDir,
    npm_config_logs_dir: logsDir,
    npm_config_global: 'false',
    npm_config_color: 'false',
    npm_config_progress: 'false',
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false'
  }
  if (opts.prefix) env.npm_config_prefix = opts.prefix
  if (opts.userconfig) env.npm_config_userconfig = opts.userconfig
  if (opts.globalconfig) env.npm_config_globalconfig = opts.globalconfig
  return env
}
const binSuffix = IS_WIN ? '.cmd' : ''
export const managedCodex = path.join(privateDir, 'codex' + binSuffix)
export const managedGemini = path.join(privateDir, 'gemini' + binSuffix)
export const managedOpenCode = path.join(privateDir, 'opencode' + binSuffix)
export const managedQwen = path.join(privateDir, 'qwen' + binSuffix)
export const managedOpenClaw = path.join(privateDir, 'openclaw' + binSuffix)
export const managedPi = path.join(privateDir, 'pi' + binSuffix)
export const managedDeepSeek = path.join(privateDir, 'dsh' + binSuffix)
export const managedMiniMax = path.join(privateDir, 'mcode' + binSuffix)
export const managedOhMyPi = path.join(privateDir, 'omp' + binSuffix)
export const userOmp = path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'omp', 'omp.exe')

export const version = s => String(s || '').match(/\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0]

export function compareVersion(a, b) {
  const [core, pre] = a.split('-'), [other, suffix] = b.split('-')
  for (let i = 0; i < 3; i++) {
    const diff = Number(core.split('.')[i]) - Number(other.split('.')[i])
    if (diff) return diff
  }
  if (!pre || !suffix) return Number(!pre) - Number(!suffix)
  return pre.localeCompare(suffix, 'en', { numeric: true })
}

export async function probeCli(file, env, expected = '') {
  const { stdout, stderr } = await execFileResolved(file, ['--version'], { timeout: 10000, windowsHide: true, env })
  const current = version(stdout) || version(stderr)
  if (!current) throw Error('无法识别 CLI 版本')
  if (expected && compareVersion(current, expected) < 0) throw Error('需要版本至少为 ' + expected + '，实际检测到 ' + current)
  return current
}

// The official installer owns architecture selection, signature verification and user PATH.
// Keep a backup since it replaces the shared executable before our version check.
export async function installWindowsOmp(options, onProgress, target, run = runInstallProcess) {
  const stage = '正在运行 OhMyPi 官方安装脚本…'
  onProgress?.({ stage, line: '', percent: null })
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "$PSDefaultParameterValues['Invoke-WebRequest:UseBasicParsing'] = $true",
    "$installer = Invoke-RestMethod -UseBasicParsing -Uri 'https://omp.sh/install.ps1' -TimeoutSec 60",
    '& ([scriptblock]::Create($installer)) -Binary' + (target ? ' -Ref $env:OMINIHIVE_OMP_REF' : '')
  ].join('; ')
  const env = {
    ...options.env,
    PI_INSTALL_DIR: path.dirname(userOmp),
    ...(target ? { OMINIHIVE_OMP_REF: 'v' + target } : {})
  }
  const backup = userOmp + '.' + randomUUID() + '.bak'
  let saved = false
  try {
    await copyFile(userOmp, backup, constants.COPYFILE_EXCL)
    saved = true
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  try {
    const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
    const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', script],
      { ...options, env, timeout: 1200000 }, onProgress, stage)
    await probeCli(userOmp, env, target)
  } catch (err) {
    if (saved) {
      try { await rename(backup, userOmp) }
      catch { throw Error('OMP 更新失败，旧版备份保留在 ' + backup + '。' + err.message) }
    } else {
      await rm(userOmp, { force: true, maxRetries: 4 }).catch(() => {})
    }
    throw err
  }
  if (saved) await rm(backup, { force: true, maxRetries: 4 }).catch(() => {})
}

const NPM_SPECS = {
  Codex: { pkg: '@openai/codex', bin: 'codex', dest: managedCodex },
  Gemini: { pkg: '@google/gemini-cli', bin: 'gemini', dest: managedGemini },
  OpenCode: { pkg: 'opencode-ai', bin: 'opencode', dest: managedOpenCode },
  Qwen: { pkg: '@qwen-code/qwen-code', bin: 'qwen', dest: managedQwen },
  OpenClaw: { pkg: 'openclaw', bin: 'openclaw', dest: managedOpenClaw },
  Pi: { pkg: '@mariozechner/pi-coding-agent', bin: 'pi', dest: managedPi },
  DeepSeek: { pkg: '@deepseek-ai/dsh', bin: 'dsh', dest: managedDeepSeek },
  MiniMax: { pkg: '@minimax-ai/code', bin: 'mcode', dest: managedMiniMax },
  OhMyPi: { pkg: '@oh-my-pi/pi-coding-agent', bin: 'omp', dest: managedOhMyPi }
}

async function findNpm(envPath, platform = process.platform) {
  const dirs = String(envPath || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)
  for (const dir of dirs) {
    for (const file of candidateExecutablePaths(dir, 'npm', platform)) {
      try {
        await access(file, platform === 'win32' ? constants.R_OK : constants.X_OK)
        return file
      } catch {}
    }
  }
  throw Error('安装或更新需要本机的 npm，请先安装 Node.js。')
}

async function findNodeExe(envPath, platform = process.platform) {
  for (const dir of String(envPath || '').split(platform === 'win32' ? ';' : ':')) {
    for (const file of candidateExecutablePaths(dir, 'node', platform)) {
      try { await access(file, platform === 'win32' ? constants.R_OK : constants.X_OK); return file } catch {}
    }
  }
  return ''
}

async function findNpmCliJs(npmPath, envPath, platform = process.platform) {
  const base = path.dirname(npmPath)
  const candidates = [
    path.join(base, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(base, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(base, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ]
  for (const dir of String(envPath || '').split(platform === 'win32' ? ';' : ':')) {
    candidates.push(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  }
  for (const file of candidates) {
    try { await access(file, constants.R_OK); return file } catch {}
  }
  return ''
}

/**
 * Prefer the Node runtime + npm-cli.js directly on Windows. `npm.cmd` is only a shim, and
 * going through cmd.exe is exactly where paths like `D:\\Program Files\\nodejs` break apart.
 */
export async function resolveNpmInvocation(envPath, platform = process.platform) {
  const npm = await findNpm(envPath, platform)
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(npm)) return { cmd: npm, args: [] }
  let js = ''
  try {
    const fromShim = extractNodeScriptFromCmdShim(npm)
    if (fromShim) {
      await access(fromShim, constants.R_OK)
      js = fromShim
    }
  } catch {}
  if (!js) js = await findNpmCliJs(npm, envPath, platform)
  if (!js) return { cmd: npm, args: [] }
  const localNode = path.join(path.dirname(npm), 'node.exe')
  try {
    await access(localNode, constants.R_OK)
    return { cmd: localNode, args: [js] }
  } catch {}
  const pathNode = await findNodeExe(envPath, platform)
  if (pathNode) return { cmd: pathNode, args: [js] }
  return { cmd: process.execPath, args: [js], env: { ELECTRON_RUN_AS_NODE: '1' } }
}

const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g

/** Windows console programs (cmd/PowerShell) may write GBK while npm/node writes UTF-8. */
export function decodeWindowsProcessChunk(buffer, platform = process.platform) {
  const text = buffer.toString('utf8')
  if (platform !== 'win32' || !text.includes('\uFFFD')) return text
  try { return new TextDecoder('gbk').decode(buffer) } catch { return text }
}

function parseProgressLine(rawLine) {
  const clean = String(rawLine || '').replace(ANSI_RE, '').replace(/\s+/g, ' ').trim()
  if (!clean) return null
  const pctMatch = clean.match(/\b(\d{1,3}(?:\.\d+)?)%/)
  let percent = null
  if (pctMatch) {
    const n = Math.round(Number(pctMatch[1]))
    if (Number.isFinite(n) && n >= 0 && n <= 100) percent = n
  }
  return { line: clean.slice(0, 140), percent }
}

function runInstallProcess(file, args, options, onProgress, stage) {
  return new Promise((resolve, reject) => {
    const spec = resolveSpawnSpec(file, args, options.env || process.env)
    const childOpts = {
      cwd: options.cwd,
      env: spec.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
    if (spec.windowsVerbatimArguments) childOpts.windowsVerbatimArguments = true
    const child = spawn(spec.cmd, spec.args, childOpts)
    let stdoutBuf = Buffer.alloc(0)
    let stderrBuf = Buffer.alloc(0)
    let settled = false
    let lastEmit = 0
    const maxTail = 64 * 1024
    const timeoutMs = options.timeout || 300000
    const output = () => ({
      stdout: decodeWindowsProcessChunk(stdoutBuf),
      stderr: decodeWindowsProcessChunk(stderrBuf)
    })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGTERM') } catch {}
      reject(Object.assign(Error('安装超时，请检查网络连接后重试'), output()))
    }, timeoutMs)

    const appendTail = (prev, buf) => {
      const next = Buffer.concat([prev, buf])
      return next.length > maxTail ? next.subarray(next.length - maxTail) : next
    }
    const pushChunk = (buf, isErr) => {
      // Keep raw bytes so a multi-byte GBK/UTF-8 character split across chunks can still
      // be decoded correctly when the command fails.
      if (isErr) stderrBuf = appendTail(stderrBuf, buf)
      else stdoutBuf = appendTail(stdoutBuf, buf)
      if (!onProgress) return
      const now = Date.now()
      const text = decodeWindowsProcessChunk(isErr ? stderrBuf : stdoutBuf)
      const parts = text.split(/[\r\n]+/)
      let latest = null
      for (let i = parts.length - 1; i >= 0; i--) {
        const parsed = parseProgressLine(parts[i])
        if (parsed) { latest = parsed; break }
      }
      if (latest && now - lastEmit >= 120) {
        lastEmit = now
        onProgress({ stage, line: latest.line, percent: latest.percent })
      }
    }

    child.stdout?.on('data', d => pushChunk(d, false))
    child.stderr?.on('data', d => pushChunk(d, true))
    child.on('error', err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(Object.assign(err, output()))
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) resolve(output())
      else reject(Object.assign(Error(`退出码 ${code}`), { code, ...output() }))
    })
  })
}

async function installNpmPackage(agent, target, options, onProgress) {
  const spec = NPM_SPECS[agent]
  const runner = await resolveNpmInvocation(options.env.PATH)
  await mkdir(privateDir, { recursive: true, mode: 0o700 })
  await mkdir(managedNpmCache, { recursive: true, mode: 0o700 })
  await mkdir(managedNpmLogs, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(path.join(privateDir, agent.toLowerCase() + '-install-'))
  try {
    // Isolate npm from broken ~/.npmrc or D:\Program Files\nodejs\etc\npmrc while preserving proxy rules.
    const isolatedNpmrc = path.join(stage, '.ominihive-user.npmrc')
    const globalNpmrc = path.join(stage, '.ominihive-global.npmrc')
    await writeFile(globalNpmrc, '', 'utf8')
    let userNpmrcRaw = ''
    try { userNpmrcRaw = await readFile(path.join(homedir(), '.npmrc'), 'utf8') } catch {}
    await writeFile(isolatedNpmrc, buildIsolatedNpmrcContent(userNpmrcRaw), 'utf8')
    await writeFile(path.join(stage, 'package.json'), '{"private":true}\n', 'utf8')

    const npmEnv = npmInstallEnv(options.env, runner.env, {
      cacheDir: managedNpmCache,
      logsDir: managedNpmLogs,
      prefix: stage,
      userconfig: isolatedNpmrc,
      globalconfig: globalNpmrc
    })
    const runOptions = { ...options, env: npmEnv }
    const pkgRef = target ? `${spec.pkg}@${target}` : `${spec.pkg}@latest`
    const stageLabel = `正在通过 npm 安装 ${spec.pkg}…`
    onProgress?.({ stage: stageLabel, line: '', percent: null })
    await runInstallProcess(runner.cmd, [
      ...runner.args, 'install',
      '--prefix', stage,
      '--cache', managedNpmCache,
      '--logs-dir', managedNpmLogs,
      '--userconfig', isolatedNpmrc,
      '--globalconfig', globalNpmrc,
      '--global=false',
      '--no-save', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', pkgRef
    ], { ...runOptions, cwd: stage }, onProgress, stageLabel)
    onProgress?.({ stage: '正在配置可执行文件链接…', line: '', percent: 90 })
    if (IS_WIN) {
      // On Windows, file symlinks require Developer Mode / elevation; write a clean .cmd shim pointing to the installed bin.
      const binCmd = path.join(stage, 'node_modules', '.bin', spec.bin + '.cmd')
      await access(binCmd, constants.R_OK)
      const wrapper = `@ECHO OFF\r\nCALL "${binCmd}" %*\r\n`
      const link = path.join(stage, spec.bin + '.cmd')
      await writeFile(link, wrapper, 'utf8')
      await rename(link, spec.dest)
    } else {
      const binary = path.join(stage, 'node_modules', '.bin', spec.bin)
      await access(binary, constants.X_OK)
      const link = path.join(stage, 'activate')
      await symlink(binary, link)
      await rename(link, spec.dest)
    }
  } catch (e) {
    // Windows may briefly hold npm's working directory after timeout. Preserve the real error.
    await rm(stage, { recursive: true, force: true, maxRetries: 4 }).catch(() => {})
    throw e
  }
}

export async function installClient(agent, executable, target, dirs, onProgress = null) {
  if (target && !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(target)) throw Error('无效的发布版本')
  const options = {
    timeout: 600000,
    maxBuffer: 4 * 1024 * 1024,
    cwd: homedir(),
    env: { ...process.env, PATH: joinPathEnv(dirs), CI: '1', NO_COLOR: '1' }
  }
  if (IS_WIN) {
    if (agent === 'OhMyPi') return installWindowsOmp(options, onProgress, target)
    if (NPM_SPECS[agent]) return installNpmPackage(agent, target, options, onProgress)
    if (agent === 'Claude') {
      if (executable) {
        const s = '正在更新 Claude CLI…'
        onProgress?.({ stage: s, line: '', percent: null })
        return runInstallProcess(executable, ['install', target || 'latest'], options, onProgress, s)
      }
      const s = '正在运行 Claude 官方安装脚本…'
      onProgress?.({ stage: s, line: '', percent: null })
      return runInstallProcess('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], options, onProgress, s)
    }
    if (agent === 'Kimi') {
      const s = '正在运行 Kimi 官方安装脚本…'
      onProgress?.({ stage: s, line: '', percent: null })
      return runInstallProcess('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://code.kimi.com/install.ps1 | iex'], options, onProgress, s)
    }
    if (agent === 'Antigravity') {
      if (!executable) throw Error('请先安装 Antigravity 应用或 agy CLI')
      const s = '正在更新 Antigravity CLI…'
      onProgress?.({ stage: s, line: '', percent: null })
      return runInstallProcess(executable, ['update'], options, onProgress, s)
    }
    throw Error(`Windows 下请先在终端手动安装 ${agent} CLI`)
  }
  if (agent === 'Hermes') {
    const s = '正在运行 Hermes 官方安装脚本…'
    onProgress?.({ stage: s, line: '', percent: null })
    return runInstallProcess('/bin/bash', ['-c', 'set -o pipefail; curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash'], options, onProgress, s)
  }
  if (agent === 'OhMyPi') {
    try {
      const s = '正在运行 OhMyPi 官方安装脚本…'
      onProgress?.({ stage: s, line: '', percent: null })
      return await runInstallProcess('/bin/bash', ['-c', 'set -o pipefail; curl -fsSL https://omp.sh/install | sh'], options, onProgress, s)
    } catch {
      onProgress?.({ stage: '官方脚本未成功，切换为 npm 安装…', line: '', percent: null })
      return installNpmPackage(agent, target, options, onProgress)
    }
  }
  if (agent === 'MiniMax') {
    try {
      const s = '正在运行 MiniMax Code 官方安装脚本…'
      onProgress?.({ stage: s, line: '', percent: null })
      return await runInstallProcess('/bin/bash', ['-c', 'set -o pipefail; curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash'], options, onProgress, s)
    } catch {
      onProgress?.({ stage: '官方脚本未成功，切换为 npm 安装…', line: '', percent: null })
      return installNpmPackage(agent, target, options, onProgress)
    }
  }
  if (NPM_SPECS[agent]) return installNpmPackage(agent, target, options, onProgress)
  if (agent === 'Claude') {
    if (executable) {
      const s = '正在更新 Claude CLI…'
      onProgress?.({ stage: s, line: '', percent: null })
      return runInstallProcess(executable, ['install', target || 'latest'], options, onProgress, s)
    }
    const s = '正在运行 Claude 官方安装脚本…'
    onProgress?.({ stage: s, line: '', percent: null })
    return runInstallProcess('/bin/bash', ['-c', 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash'], options, onProgress, s)
  }
  if (agent === 'Kimi') {
    const s = '正在运行 Kimi 官方安装脚本…'
    onProgress?.({ stage: s, line: '', percent: null })
    return runInstallProcess('/bin/bash', ['-c', 'set -o pipefail; curl -LsSf https://code.kimi.com/install.sh | bash'], options, onProgress, s)
  }
  if (agent === 'Antigravity') {
    if (!executable) throw Error('请先安装 Antigravity 应用或 agy CLI')
    const s = '正在更新 Antigravity CLI…'
    onProgress?.({ stage: s, line: '', percent: null })
    return runInstallProcess(executable, ['update'], options, onProgress, s)
  }
  throw Error('不支持的 CLI')
}
