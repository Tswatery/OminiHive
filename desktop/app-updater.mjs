import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'

const execFileAsync = promisify(execFile)
const UPDATE_DIR = 'updates'
const PROGRESS_STEP_MS = 120

/** `/Applications/OminiHive.app/Contents/MacOS/OminiHive` -> `/Applications/OminiHive.app`. */
export function macBundleFromExec(execPath) {
  const normalized = String(execPath || '').replace(/\\/g, '/')
  const bundle = path.posix.dirname(path.posix.dirname(path.posix.dirname(normalized)))
  return bundle.endsWith('.app') ? bundle : ''
}

/** Where the new build should be placed for this running process. */
export function installTargetFromExec(execPath, platform = process.platform) {
  if (platform === 'darwin') return macBundleFromExec(execPath)
  if (platform === 'win32') return path.win32.dirname(path.win32.resolve(String(execPath || '')))
  return ''
}

/** Single-quoted POSIX shell argument; embedded quotes use the `'\''` idiom. */
export function posixQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

/** Single-quoted PowerShell literal; embedded quotes are doubled. */
export function powerShellQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'"
}

/**
 * The installer runs outside the app bundle (the bundle is replaced by it). It waits for the
 * Electron PID to exit, swaps the bundle, strips the browser quarantine bit from the verified
 * archive, relaunches, and rolls back when the copy fails.
 */
export function buildMacInstallScript({ pid, target, source }) {
  return `#!/bin/sh
set -u
PID=${Number(pid) || 0}
TARGET=${posixQuote(target)}
SOURCE=${posixQuote(source)}
while kill -0 "$PID" 2>/dev/null; do sleep 0.5; done
sleep 1
OLD="$TARGET.old"
rm -rf "$OLD"
if mv "$TARGET" "$OLD"; then
  if ditto "$SOURCE" "$TARGET"; then
    xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true
    open "$TARGET"
    rm -rf "$OLD"
    rm -rf "$SOURCE"
  else
    rm -rf "$TARGET"
    mv "$OLD" "$TARGET"
    open "$TARGET"
  fi
else
  open "$TARGET"
fi
rm -f "$0"
`
}

/**
 * Windows cannot replace a running executable, so a detached PowerShell helper waits for the
 * process, renames the old folder aside, moves the extracted build into place, and relaunches.
 */
export function buildWinInstallScript({ pid, target, source, exeName = 'OminiHive.exe' }) {
  return `$ErrorActionPreference = 'Continue'
$processId = ${Number(pid) || 0}
$target = ${powerShellQuote(target)}
$source = ${powerShellQuote(source)}
$exeName = ${powerShellQuote(exeName)}
Wait-Process -Id $processId -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
$old = $target + '.old'
$moved = $false
for ($i = 0; $i -lt 20; $i++) {
  try {
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
    Rename-Item -LiteralPath $target -NewName ((Split-Path -Leaf $target) + '.old') -ErrorAction Stop
    $moved = $true
    break
  } catch { Start-Sleep -Seconds 1 }
}
$installed = $false
if ($moved) {
  try {
    Move-Item -LiteralPath $source -Destination $target -ErrorAction Stop
    $installed = $true
  } catch {
    try {
      New-Item -ItemType Directory -Path $target -Force | Out-Null
      Copy-Item -Path (Join-Path $source '*') -Destination $target -Recurse -Force -ErrorAction Stop
      $installed = $true
    } catch {}
  }
}
if (-not $installed -and (Test-Path -LiteralPath $old)) {
  Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
  Move-Item -LiteralPath $old -Destination $target -ErrorAction SilentlyContinue
}
Start-Process -FilePath (Join-Path $target $exeName) -ErrorAction SilentlyContinue
if ($installed) {
  Remove-Item -LiteralPath $source -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`
}

export function validateDownloadUrl(raw) {
  const url = new URL(String(raw || ''))
  if (url.protocol !== 'https:') throw Error('更新包地址不是 HTTPS')
  if (url.hostname !== 'github.com' && !url.hostname.endsWith('.github.com') &&
      url.hostname !== 'githubusercontent.com' && !url.hostname.endsWith('.githubusercontent.com')) {
    throw Error('更新包地址不在 GitHub 域名下')
  }
  return url
}

function sameInstallPath(a, b) {
  const normalize = value => path.posix.normalize(String(value || '').replace(/\\/g, '/')).replace(/\/+$/, '')
  return Boolean(a && b) && normalize(a) === normalize(b)
}

function safeRm(target) {
  try { rmSync(target, { recursive: true, force: true }) } catch {}
}

function canWriteDir(dir) {
  try {
    const probe = path.join(dir, '.ominihive-write-' + randomUUID())
    writeFileSync(probe, '')
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}

function findWindowsAppDir(root) {
  const seen = new Set()
  const walk = (dir, depth) => {
    if (depth > 3 || seen.has(dir)) return ''
    seen.add(dir)
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return '' }
    if (entries.some(entry => entry.isFile() && /^OminiHive\.exe$/i.test(entry.name))) return dir
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const hit = walk(path.join(dir, entry.name), depth + 1)
      if (hit) return hit
    }
    return ''
  }
  return walk(root, 0)
}

export function findStagedSource(extractDir, platform = process.platform) {
  if (!existsSync(extractDir)) return ''
  if (platform === 'darwin') {
    const app = path.join(extractDir, 'OminiHive.app')
    if (existsSync(path.join(app, 'Contents', 'Info.plist'))) return app
    for (const entry of readdirSync(extractDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.app')) return path.join(extractDir, entry.name)
    }
    return ''
  }
  if (platform === 'win32') return findWindowsAppDir(extractDir)
  return ''
}

/**
 * Downloads, verifies and extracts an update. No Electron imports: the caller passes platform
 * facts and fetch so this can be unit-tested and reused from a headless process.
 */
export function createAppUpdater({
  isPackaged = false,
  execPath = process.execPath,
  platform = process.platform,
  userData,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
  quit = () => {},
  version = '0.0.0'
} = {}) {
  const root = path.join(String(userData || ''), UPDATE_DIR)
  const target = installTargetFromExec(execPath, platform)
  const manifestFile = path.join(root, 'manifest.json')
  let staged = null
  let pending = null
  let installing = false
  let phase = 'idle'
  let lastProgressAt = 0

  function emit(nextPhase, extra = {}) {
    phase = nextPhase
    onProgress({ phase, ...extra })
  }

  function checkTarget() {
    if (!isPackaged) throw Error('开发模式不支持原地更新，请使用安装包更新')
    if (!target) throw Error('当前平台不支持原地更新')
    if (!existsSync(target)) throw Error('找不到当前安装位置，请手动下载安装包')
    if (platform === 'darwin' && target.includes('/AppTranslocation/')) {
      throw Error('应用正在从临时位置运行，请把它拖进「应用程序」后再更新')
    }
    if (!canWriteDir(path.dirname(target))) {
      throw Error('没有写入安装目录的权限，请把 OminiHive 放进「应用程序」或使用手动下载')
    }
  }

  async function fetchUpdate(info) {
    const url = validateDownloadUrl(info.downloadUrl)
    const assetName = path.basename(String(info.assetName || url.pathname))
    if (!assetName.toLowerCase().endsWith('.zip')) throw Error('更新包格式不受支持')
    if (!info.assetDigest) throw Error('该版本没有提供安装包校验值，请手动下载')
    checkTarget()

    const dir = path.join(root, String(info.version || 'update').replace(/[^0-9A-Za-z._-]/g, '_'))
    safeRm(dir)
    lastProgressAt = 0
    mkdirSync(path.join(dir, 'extract'), { recursive: true })
    const archive = path.join(dir, assetName)
    const partial = archive + '.part'

    const response = await fetchImpl(url.href, {
      headers: { 'User-Agent': `OminiHive/${version}`, Accept: 'application/octet-stream' },
      signal: AbortSignal.timeout(30 * 60 * 1000)
    })
    if (!response?.ok || !response.body) throw Error(`下载更新包失败（HTTP ${response?.status || '?'}）`)
    const total = Number(info.assetSize) || Number(response.headers?.get?.('content-length')) || 0
    let received = 0
    const hash = createHash('sha256')
    const meter = new Transform({
      transform(chunk, _encoding, callback) {
        const buffer = Buffer.from(chunk)
        received += buffer.length
        hash.update(buffer)
        const now = Date.now()
        if (now - lastProgressAt >= PROGRESS_STEP_MS) {
          lastProgressAt = now
          emit('downloading', { received, total })
        }
        callback(null, buffer)
      }
    })
    try {
      await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(partial))
    } catch (error) {
      safeRm(dir)
      throw error
    }
    emit('downloading', { received, total })

    emit('verifying', { received, total })
    const digest = hash.digest('hex')
    const expected = String(info.assetDigest || '').replace(/^sha256:/i, '').toLowerCase()
    if (digest !== expected) {
      safeRm(dir)
      throw Error('更新包校验失败，请重新下载')
    }
    if (total && received !== total) {
      safeRm(dir)
      throw Error('更新包下载不完整，请重试')
    }
    try { rmSync(archive, { force: true }) } catch {}
    try { renameSync(partial, archive) } catch { throw Error('无法保存更新包') }

    emit('extracting', {})
    const extractDir = path.join(dir, 'extract')
    try {
      if (platform === 'darwin') {
        await execFileAsync('ditto', ['-x', '-k', archive, extractDir], { timeout: 120000 })
      } else {
        try {
          await execFileAsync('tar', ['-xf', archive, '-C', extractDir], { timeout: 180000, windowsHide: true })
        } catch {
          await execFileAsync('powershell.exe', ['-NoProfile', '-Command',
            `Expand-Archive -LiteralPath ${powerShellQuote(archive)} -DestinationPath ${powerShellQuote(extractDir)} -Force`,
          ], { timeout: 180000, windowsHide: true })
        }
      }
    } catch (error) {
      safeRm(dir)
      throw Error('解压更新包失败：' + (error?.message || '未知错误'))
    }
    const source = findStagedSource(extractDir, platform)
    if (!source) {
      safeRm(dir)
      throw Error('更新包内没有找到 OminiHive 应用')
    }
    if (platform === 'win32' && !existsSync(path.join(source, 'OminiHive.exe'))) {
      safeRm(dir)
      throw Error('更新包内没有找到 OminiHive.exe')
    }
    staged = { version: String(info.version || ''), dir, source, target, archive, platform, createdAt: Date.now() }
    try { writeFileSync(manifestFile, JSON.stringify(staged), { mode: 0o600 }) } catch {}
    emit('ready', { version: staged.version })
    return { version: staged.version, ready: true }
  }

  function download(info) {
    if (staged?.version === String(info?.version || '')) return Promise.resolve({ version: staged.version, ready: true })
    if (pending) return pending
    pending = fetchUpdate(info).catch(error => {
      emit('error', { message: error?.message || String(error) })
      throw error
    }).finally(() => { pending = null })
    return pending
  }

  function install() {
    if (!staged) throw Error('更新包尚未下载完成')
    if (installing) return { version: staged.version, installing: true }
    const script = path.join(staged.dir, platform === 'win32' ? 'install.ps1' : 'install.sh')
    let child
    if (platform === 'darwin') {
      writeFileSync(script, buildMacInstallScript({ pid: process.pid, target: staged.target, source: staged.source }))
      chmodSync(script, 0o755)
      child = spawn('/bin/sh', [script], { cwd: staged.dir, detached: true, stdio: 'ignore' })
      child.unref()
    } else if (platform === 'win32') {
      writeFileSync(script, buildWinInstallScript({ pid: process.pid, target: staged.target, source: staged.source }))
      child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
        cwd: staged.dir, detached: true, windowsHide: true, stdio: 'ignore'
      })
      child.unref()
    } else {
      throw Error('当前平台不支持原地更新')
    }
    if (!child.pid) throw Error('无法启动更新安装程序')
    installing = true
    emit('installing', { version: staged.version })
    setTimeout(() => quit(), 250)
    return { version: staged.version, installing: true }
  }

  function cleanup() {
    if (pending) return
    // A failed helper can leave the previous bundle next to the installed one; drop it only
    // when the current target still exists, otherwise that backup is the app itself.
    if (target && existsSync(target) && existsSync(target + '.old')) safeRm(target + '.old')
    let manifest = null
    try {
      manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
    } catch {}
    if (manifest && manifest.platform === platform && sameInstallPath(manifest.target, target) &&
        manifest.version !== version && existsSync(manifest.source)) {
      staged = manifest
      phase = 'ready'
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || path.join(root, entry.name) !== staged.dir) safeRm(path.join(root, entry.name))
      }
      return
    }
    safeRm(root)
    staged = null
    phase = 'idle'
  }

  function status() {
    return {
      phase,
      ready: Boolean(staged),
      version: staged?.version || '',
      supported: Boolean(isPackaged && target)
    }
  }

  return { download, install, cleanup, status, target }
}
