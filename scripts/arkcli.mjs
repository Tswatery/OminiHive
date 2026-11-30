import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const cacheRoot = fileURLToPath(new URL('../node_modules/.cache/ominihive/', import.meta.url))
const version = '1.0.49'
const targets = {
  darwin: {
    osName: 'darwin',
    exeName: 'arkcli',
    archMap: {
      arm64: ['arm64', '0e27e58df9fecc7f479391d40f9a964e182b8a4472e43c78f3c7dbb22fd147b7'],
      x64: ['amd64', '99ee991b96dae9cdf48062a15c5de6ab562d0433fabc201048bc2ade02b3261e']
    }
  },
  win32: {
    osName: 'windows',
    exeName: 'arkcli.exe',
    archMap: {
      x64: ['amd64', '5ba49e8e35270a5d1358be4485a5fbf3cf26baf4f40678c8b5f49d6582d63e31'],
      arm64: ['arm64', '1a4c0d103405535485dc62a12f620d5bbacf011b09e048baa9ba231384320c29']
    }
  }
}

const LICENSE_DIGEST = 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4'

function matchesDigest(target, digest) {
  return createHash('sha256').update(readFileSync(target)).digest('hex') === digest
}

function ensureFile(dir, name, url, digest) {
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  try {
    if (matchesDigest(file, digest)) return file
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const temp = file + '.' + randomUUID()
  const curlCmd = process.platform === 'win32' ? 'curl.exe' : 'curl'
  const curlArgs = [
    ...(process.platform === 'win32' ? ['--ssl-no-revoke'] : []),
    '--fail', '--location', '--silent', '--show-error', '--retry', '2', '--max-time', '180', '--output', temp, url
  ]
  try {
    execFileSync(curlCmd, curlArgs, { windowsHide: true })
    if (!matchesDigest(temp, digest)) throw Error('火山官方组件校验失败')
    renameSync(temp, file)
    return file
  } finally {
    rmSync(temp, { force: true })
  }
}

export function prepareArkCli({ platform = process.platform, arch = process.arch } = {}) {
  const target = targets[platform]
  const entry = target?.archMap?.[arch]
  if (!target || !entry) {
    throw Error(`暂不支持 ${platform}-${arch} 架构的火山额度组件`)
  }
  const [arkArch, digest] = entry
  const ext = platform === 'win32' ? '.exe' : ''
  const url = `https://github.com/volcengine/ark-cli/releases/download/v${version}/arkcli-${version}-${target.osName}-${arkArch}${ext}`
  const targetCacheDir = path.join(cacheRoot, `${platform}-${arch}`)
  const legacyCached = path.join(cacheRoot, target.exeName)
  const preseeded = path.join(targetCacheDir, target.exeName)
  try {
    if (!matchesDigest(preseeded, digest) && matchesDigest(legacyCached, digest)) {
      mkdirSync(targetCacheDir, { recursive: true })
      copyFileSync(legacyCached, preseeded)
    }
  } catch {
    try {
      if (matchesDigest(legacyCached, digest)) {
        mkdirSync(targetCacheDir, { recursive: true })
        copyFileSync(legacyCached, preseeded)
      }
    } catch {}
  }
  const binary = ensureFile(targetCacheDir, target.exeName, url, digest)
  if (platform !== 'win32') {
    chmodSync(binary, 0o755)
  }
  // Mirror into top-level cache when preparing for current host so `npm start` finds it directly.
  if (platform === process.platform && arch === process.arch) {
    const devBinary = path.join(cacheRoot, target.exeName)
    try {
      if (!matchesDigest(devBinary, digest)) {
        copyFileSync(binary, devBinary)
        if (platform !== 'win32') chmodSync(devBinary, 0o755)
      }
    } catch {
      copyFileSync(binary, devBinary)
      if (platform !== 'win32') chmodSync(devBinary, 0o755)
    }
  }
  const license = ensureFile(cacheRoot, 'ARK-CLI-LICENSE', `https://raw.githubusercontent.com/volcengine/ark-cli/v${version}/LICENSE`, LICENSE_DIGEST)
  return [binary, license]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) prepareArkCli()
