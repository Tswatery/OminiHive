import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'

const execFileAsync = promisify(execFile)
import { homedir } from 'node:os'
import path from 'node:path'

export const IS_WIN = process.platform === 'win32'
export const IS_MAC = process.platform === 'darwin'

/** Case-insensitive filesystem check (macOS APFS default & Windows NTFS). */
export function samePathForPlatform(a = '', b = '', platform = process.platform) {
  if (!a || !b) return false
  const na = platform === 'win32' ? path.win32.normalize(a) : path.normalize(a)
  const nb = platform === 'win32' ? path.win32.normalize(b) : path.normalize(b)
  if (na === nb) return true
  return (platform === 'darwin' || platform === 'win32') && na.toLowerCase() === nb.toLowerCase()
}

export function isFilesystemRoot(resolved = '', platform = process.platform) {
  if (!resolved) return true
  if (platform === 'win32') {
    return /^[A-Za-z]:[\\/]?$/.test(resolved) || /^\\\\[^\\]+\\[^\\]+[\\/]?$/.test(resolved)
  }
  return resolved === '/'
}

export function userAppDataDir(appName = 'OminiHive', platform = process.platform, env = process.env) {
  const h = homedir()
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(h, 'AppData', 'Roaming'), appName)
  }
  if (platform === 'darwin') {
    return path.join(h, 'Library', 'Application Support', appName)
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(h, '.config'), appName)
}

export function joinPathEnv(dirs = [], platform = process.platform) {
  const delim = platform === 'win32' ? ';' : ':'
  return [...new Set(dirs.filter(Boolean))].join(delim)
}

export function buildSearchDirs(platform = process.platform, env = process.env) {
  const h = homedir()
  const pathRaw = env.PATH || env.Path || ''
  const delim = platform === 'win32' ? ';' : ':'
  const fromEnv = pathRaw.split(delim).map(s => s.trim()).filter(p => p && path.isAbsolute(p))

  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(h, 'AppData', 'Roaming')
    const localAppData = env.LOCALAPPDATA || path.join(h, 'AppData', 'Local')
    return [
      ...new Set([
        path.join(appData, 'npm'),
        path.join(h, '.local', 'bin'),
        path.join(localAppData, 'Programs', 'claude'),
        path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
        path.join(h, '.kimi-code', 'bin'),
        path.join(h, '.opencode', 'bin'),
        path.join(h, '.hermes', 'bin'),
        path.join(h, '.omp', 'bin'),
        path.join(h, '.bun', 'bin'),
        path.join(h, '.cargo', 'bin'),
        path.join(h, 'scoop', 'shims'),
        ...fromEnv
      ])
    ]
  }

  return [
    ...new Set([
      path.join(h, '.local/bin'),
      path.join(h, '.kimi-code/bin'),
      path.join(h, '.opencode/bin'),
      path.join(h, '.hermes/bin'),
      path.join(h, '.omp/bin'),
      path.join(h, '.bun/bin'),
      path.join(h, '.cargo/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      ...fromEnv
    ])
  ]
}

export function candidateExecutablePaths(dir, baseName, platform = process.platform) {
  if (platform === 'win32') {
    if (/\.(?:exe|cmd|bat|mjs|cjs|js)$/i.test(baseName)) return [path.join(dir, baseName)]
    return ['.exe', '.cmd', '.bat', ''].map(ext => path.join(dir, baseName + ext))
  }
  return [path.join(dir, baseName)]
}

export function checkExecutableAccess(filePath, platform = process.platform) {
  const isScriptOrWin = platform === 'win32' || /\.(?:mjs|cjs|js)$/i.test(filePath)
  accessSync(filePath, isScriptOrWin ? constants.R_OK : constants.X_OK)
}

/**
 * Extract the underlying Node `.js`/`.mjs`/`.cjs` entrypoint from an npm-generated `.cmd` shim on Windows.
 * Spawning Node directly avoids `cmd.exe` (CVE-2024-27980 EINVAL, 8191-char limit, and `<`/`>`/`&` escaping bugs).
 */
export function extractNodeScriptFromCmdShim(cmdFilePath, content = null) {
  try {
    const raw = content != null ? String(content) : readFileSync(cmdFilePath, 'utf8')
    const baseDir = path.dirname(cmdFilePath)
    // Match patterns like `"%~dp0\node_modules\@openai\codex\bin\codex.js"` or `"%dp0%\..\pkg\cli.mjs"`
    const re = /"(?:%~dp0|%dp0%)[\\/]?([^"\r\n]+?\.(?:c?js|mjs))"/gi
    let lastMatch = ''
    for (const m of raw.matchAll(re)) {
      if (m[1]) lastMatch = m[1]
    }
    if (!lastMatch) return ''
    const normalizedRel = lastMatch.replace(/\\/g, path.sep)
    const candidate = path.resolve(baseDir, normalizedRel)
    return existsSync(candidate) ? candidate : ''
  } catch {
    return ''
  }
}

function resolveDeepSeekDesktopLauncher(cmdFilePath) {
  if (path.basename(cmdFilePath).toLowerCase() !== 'dsh.cmd') return null
  try {
    const launcher = readFileSync(cmdFilePath, 'utf8')
    const command = /^[ \t]*@?"%~dp0([^"\r\n]*[\\/]DeepSeek Harness\.exe)"[ \t]+--expose-internals[ \t]+"%~dp0([^"\r\n]*[\\/]app\.asar)[\\/]dsh[\\/]node_modules[\\/]@deepseek-ai[\\/]dsh-desktop-host[\\/]lib[\\/]cli\.js"[ \t]+%\*[ \t]*\r?$/im
    const match = launcher.match(command)
    if (!match) return null
    const baseDir = path.dirname(cmdFilePath)
    const runtime = path.resolve(baseDir, match[1].replace(/\\/g, path.sep))
    const archive = path.resolve(baseDir, match[2].replace(/\\/g, path.sep))
    if (!existsSync(runtime) || !existsSync(archive)) return null
    const entry = path.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
    return { runtime, entry }
  } catch {
    return null
  }
}

/**
 * Resolve `(exe, args, env)` into a safe cross-platform spawn/execFile invocation without `shell: true` injection risks.
 */
export function resolveSpawnSpec(exe, args = [], env = process.env, platform = process.platform) {
  const cleanExe = String(exe || '')
  const nextEnv = { ...env }

  if (/\.(?:mjs|cjs|js)$/i.test(cleanExe)) {
    nextEnv.ELECTRON_RUN_AS_NODE = '1'
    return { cmd: process.execPath, args: [cleanExe, ...args], env: nextEnv }
  }

  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(cleanExe)) {
    const deepSeek = resolveDeepSeekDesktopLauncher(cleanExe)
    if (deepSeek) {
      // The ASAR and its native modules require DeepSeek's bundled Electron.
      nextEnv.ELECTRON_RUN_AS_NODE = '1'
      return { cmd: deepSeek.runtime, args: ['--expose-internals', deepSeek.entry, ...args], env: nextEnv }
    }
    const nodeEntry = extractNodeScriptFromCmdShim(cleanExe)
    if (nodeEntry) {
      nextEnv.ELECTRON_RUN_AS_NODE = '1'
      return { cmd: process.execPath, args: [nodeEntry, ...args], env: nextEnv }
    }
    // Non-Node batch wrapper: run through cmd.exe with /d /s /c and quoted tokens
    const comspec = nextEnv.ComSpec || nextEnv.COMSPEC || 'cmd.exe'
    return { cmd: comspec, args: ['/d', '/s', '/c', cleanExe, ...args], env: nextEnv }
  }

  return { cmd: cleanExe, args: [...args], env: nextEnv }
}

export function spawnChildOptions(extra = {}, platform = process.platform) {
  if (platform === 'win32') {
    return { ...extra, detached: false, windowsHide: true }
  }
  return { ...extra, detached: true }
}

export function spawnResolved(exe, args = [], options = {}, platform = process.platform) {
  const spec = resolveSpawnSpec(exe, args, options.env || process.env, platform)
  const opts = { ...options, env: spec.env, ...(platform === 'win32' ? { windowsHide: true } : {}) }
  return spawn(spec.cmd, spec.args, opts)
}

export function execFileResolved(exe, args = [], options = {}, platform = process.platform) {
  const spec = resolveSpawnSpec(exe, args, options.env || process.env, platform)
  const opts = { ...options, env: spec.env, ...(platform === 'win32' ? { windowsHide: true } : {}) }
  return execFileAsync(spec.cmd, spec.args, opts)
}

export function killProcessTree(child, signal = 'SIGTERM', platform = process.platform) {
  if (!child?.pid) return
  if (platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.unref?.()
    } catch {
      try { child.kill() } catch {}
    }
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch {
    try { child.kill(signal) } catch {}
  }
}
