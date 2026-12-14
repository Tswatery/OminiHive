import { spawnManaged, stopProcess } from './process-manager.mjs'
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'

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

/** Extract custom `prefix=...` from a user's `.npmrc` (common on Windows when set to `node_global`). */
export function readNpmrcPrefix(npmrcPath = path.join(homedir(), '.npmrc')) {
  try {
    const raw = readFileSync(npmrcPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
      const m = trimmed.match(/^prefix\s*=\s*(.+)$/i)
      if (m) {
        const val = m[1].trim().replace(/^["']|["']$/g, '').trim()
        if (val) return val
      }
    }
  } catch {}
  return ''
}

export function buildSearchDirs(platform = process.platform, env = process.env, npmrcPath = path.join(homedir(), '.npmrc')) {
  const h = homedir()
  const pathRaw = env.PATH || env.Path || ''
  const delim = platform === 'win32' ? ';' : ':'
  const paths = platform === 'win32' ? path.win32 : path
  const fromEnv = pathRaw.split(delim).map(s => s.trim()).filter(p => p && paths.isAbsolute(p))
  const npmPrefix = readNpmrcPrefix(npmrcPath)

  if (platform === 'win32') {
    const appData = env.APPDATA || paths.join(h, 'AppData', 'Roaming')
    const localAppData = env.LOCALAPPDATA || paths.join(h, 'AppData', 'Local')
    const extraPrefix = npmPrefix && (path.win32.isAbsolute(npmPrefix) || path.isAbsolute(npmPrefix)) ? [npmPrefix] : []
    return [
      ...new Set([
        paths.join(appData, 'npm'),
        ...extraPrefix,
        paths.join(h, '.local', 'bin'),
        paths.join(localAppData, 'Programs', 'claude'),
        paths.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
        paths.join(h, '.kimi-code', 'bin'),
        paths.join(h, '.minimax-code', 'bin'),
        paths.join(h, '.opencode', 'bin'),
        paths.join(h, '.hermes', 'bin'),
        paths.join(localAppData, 'omp'),
        paths.join(h, '.omp', 'bin'),
        paths.join(h, '.bun', 'bin'),
        paths.join(h, '.cargo', 'bin'),
        paths.join(h, 'scoop', 'shims'),
        ...fromEnv
      ])
    ]
  }

  const extraUnixPrefix = npmPrefix && path.isAbsolute(npmPrefix) ? [path.join(npmPrefix, 'bin')] : []
  return [
    ...new Set([
      path.join(h, '.local/bin'),
      ...extraUnixPrefix,
      path.join(h, '.kimi-code/bin'),
      path.join(h, '.minimax-code/bin'),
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
 * Also follows single-hop `CALL "<other.cmd>"` wrappers (such as OminiHive's managed CLI shims).
 * Spawning Node directly avoids `cmd.exe` (CVE-2024-27980 EINVAL, 8191-char limit, and `<`/`>`/`&` escaping bugs).
 */
export function extractNodeScriptFromCmdShim(cmdFilePath, content = null, depth = 0) {
  const entry = extractScriptFromCmdShim(cmdFilePath, content, depth)
  return entry?.bun ? '' : entry?.file || ''
}

function extractScriptFromCmdShim(cmdFilePath, content = null, depth = 0) {
  if (depth > 2) return ''
  try {
    const raw = content != null ? String(content) : readFileSync(cmdFilePath, 'utf8')
    const baseDir = path.dirname(cmdFilePath)
    // Match patterns like `"%~dp0\node_modules\@openai\codex\bin\codex.js"` or `"%dp0%\..\pkg\cli.mjs"`
    const re = /"(?:%~dp0|%dp0%)[\\/]?([^"\r\n]+?\.(?:c?js|mjs))"/gi
    let lastMatch = ''
    for (const m of raw.matchAll(re)) {
      if (m[1]) lastMatch = m[1]
    }
    if (lastMatch) {
      const normalizedRel = lastMatch.replace(/\\/g, path.sep)
      const candidate = path.resolve(baseDir, normalizedRel)
      if (existsSync(candidate)) {
        const bun = /set\s+"?_prog=bun"?\s*$/im.test(raw)
        return { file: candidate, bun, baseDir }
      }
    }
    // Follow single-hop `CALL "C:\...\bin\tool.cmd" %*` wrapper generated by installClient()
    const callMatch = raw.match(/^\s*CALL\s+"([^"\r\n]+?\.(?:cmd|bat))"/im)
    if (callMatch?.[1]) {
      const targetCmd = path.resolve(baseDir, callMatch[1])
      if (existsSync(targetCmd) && targetCmd !== path.resolve(cmdFilePath)) {
        return extractScriptFromCmdShim(targetCmd, null, depth + 1)
      }
    }
    return ''
  } catch {
    return ''
  }
}

/** Deduplicates Windows case-variant PATH/Path keys so the intended PATH always wins. */
export function normalizeWindowsEnv(env = {}, platform = process.platform) {
  const next = { ...env }
  if (platform !== 'win32') return next
  const pathKeys = Object.keys(next).filter(k => k.toLowerCase() === 'path')
  if (pathKeys.length > 1) {
    const preferred = next.PATH || next.Path || next[pathKeys[pathKeys.length - 1]] || ''
    for (const k of pathKeys) delete next[k]
    next.PATH = preferred
  }
  if (!next.PYTHONUTF8) next.PYTHONUTF8 = '1'
  if (!next.PYTHONIOENCODING) next.PYTHONIOENCODING = 'utf-8'
  return next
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

/** Quote one token for a `cmd.exe /c` command line (paths with spaces are the common case). */
export function quoteWindowsCmdArgument(value) {
  const text = String(value ?? '')
  if (!text) return '""'
  if (!/[ \t"&<>|^()]/.test(text)) return text
  return '"' + text.replace(/"/g, '""') + '"'
}

/**
 * Build the command string for `cmd.exe /c`. The caller must spawn with
 * `windowsVerbatimArguments: true` so Node does not re-quote the whole string.
 */
export function buildWindowsCmdCommand(exe, args = []) {
  return [exe, ...args].map(quoteWindowsCmdArgument).join(' ')
}

/**
 * Resolve `(exe, args, env)` into a safe cross-platform spawn/execFile invocation without `shell: true` injection risks.
 */
export function resolveSpawnSpec(exe, args = [], env = process.env, platform = process.platform) {
  const cleanExe = String(exe || '')
  const nextEnv = normalizeWindowsEnv(env, platform)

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
    const entry = extractScriptFromCmdShim(cleanExe)
    if (entry?.bun) {
      const local = path.join(entry.baseDir, 'bun.exe')
      return { cmd: existsSync(local) ? local : 'bun.exe', args: [entry.file, ...args], env: nextEnv }
    }
    if (entry) {
      nextEnv.ELECTRON_RUN_AS_NODE = '1'
      return { cmd: process.execPath, args: [entry.file, ...args], env: nextEnv }
    }
    // Non-Node batch wrapper: run through cmd.exe with /d /s /c and an explicitly quoted
    // command string. Passing the .cmd path as a separate spawn argument breaks on
    // "D:\\Program Files\\nodejs\\npm.cmd" because cmd only sees "D:\\Program".
    // chcp 65001 keeps cmd's own diagnostics UTF-8 instead of GBK mojibake.
    const comspec = nextEnv.ComSpec || nextEnv.COMSPEC || 'cmd.exe'
    return {
      cmd: comspec,
      args: ['/d', '/s', '/c', 'chcp 65001>nul & ' + buildWindowsCmdCommand(cleanExe, args)],
      env: nextEnv,
      windowsVerbatimArguments: true
    }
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
  if (spec.windowsVerbatimArguments) opts.windowsVerbatimArguments = true
  return spawnManaged(spec.cmd, spec.args, spawnChildOptions(opts, platform))
}

export { stopProcess as killProcessTree }

export function execFileResolved(exe, args = [], options = {}, platform = process.platform) {
  return new Promise((resolve, reject) => {
    const { maxBuffer = 1024 * 1024, ...opts } = options
    const output = { stdout: '', stderr: '' }
    let settled = false
    function finish(error) {
      if (settled) return
      settled = true
      if (error) reject(Object.assign(error, output))
      else resolve(output)
    }
    const child = spawnResolved(exe, args, {
      ...opts, stdio: ['ignore', 'pipe', 'pipe'],
      onTimeout: () => finish(Object.assign(Error('timeout'), { timedOut: true, killed: true }))
    }, platform)
    for (const name of ['stdout', 'stderr']) {
      let bytes = 0
      child[name].setEncoding('utf8')
      child[name].on('data', text => {
        if (settled) return
        bytes += Buffer.byteLength(text)
        if (bytes > maxBuffer) {
          stopProcess(child)
          finish(Object.assign(Error(name + ' maxBuffer exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }))
          return
        }
        output[name] += text
      })
    }
    child.once('error', finish)
    child.once('close', (code, signal) => {
      if (code === 0) finish()
      else finish(Object.assign(Error(output.stderr || 'CLI 已退出（' + (signal || code) + '）'), { code, signal }))
    })
  })
}
