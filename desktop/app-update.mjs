export const DEFAULT_UPDATE_REPO = 'Tswatery/OminiHive'

function parseVersion(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '')
  const [core, pre = ''] = clean.split('-', 2)
  const nums = core.split('.').map(part => {
    const n = Number.parseInt(part, 10)
    return Number.isFinite(n) && n >= 0 ? n : 0
  })
  while (nums.length < 3) nums.push(0)
  return { nums: nums.slice(0, 3), pre }
}

/** Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal. */
export function compareVersions(a, b) {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    if (va.nums[i] !== vb.nums[i]) return va.nums[i] - vb.nums[i]
  }
  if (va.pre === vb.pre) return 0
  if (!va.pre) return 1
  if (!vb.pre) return -1
  return va.pre.localeCompare(vb.pre)
}

export function pickPlatformAsset(assets = [], platform = process.platform, arch = process.arch) {
  const list = Array.isArray(assets) ? assets.filter(a => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string') : []
  if (!list.length) return null
  const lower = a => a.name.toLowerCase()
  const match = pred => list.find(a => pred(lower(a))) || null

  if (platform === 'darwin') {
    return (
      match(n => n.includes(`darwin-${arch}`) && n.endsWith('.zip')) ||
      match(n => n.includes('darwin') && n.includes(arch) && (n.endsWith('.dmg') || n.endsWith('.zip'))) ||
      match(n => (n.includes('darwin') || n.includes('mac')) && n.endsWith('.zip')) ||
      match(n => n.endsWith('.dmg'))
    )
  }
  if (platform === 'win32') {
    return (
      match(n => n.includes(`win32-${arch}`) && n.endsWith('.zip')) ||
      match(n => n.includes('win32-x64') && n.endsWith('.zip')) ||
      match(n => (n.includes('win32') || n.includes('win')) && (n.endsWith('.zip') || n.endsWith('.exe')))
    )
  }
  return match(n => n.includes(platform) && n.includes(arch)) || null
}

/** Strips boilerplate compare-only footers while keeping human-readable release notes. */
export function extractReleaseNotes(rawBody = '') {
  const text = String(rawBody || '').replace(/\r\n?/g, '\n').trim()
  if (!text) return ''
  const lines = text.split('\n').filter(line => !/^\*\*Full Changelog\*\*:\s*https?:\/\//i.test(line.trim()))
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export async function checkAppUpdate({
  currentVersion,
  fetchImpl = globalThis.fetch,
  platform = process.platform,
  arch = process.arch,
  repo = DEFAULT_UPDATE_REPO,
  timeoutMs = 8000
} = {}) {
  const current = String(currentVersion || '0.0.0').trim().replace(/^v/i, '')
  if (typeof fetchImpl !== 'function') throw Error('当前环境不支持网络请求')
  const url = `https://api.github.com/repos/${repo}/releases/latest`
  const res = await fetchImpl(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `OminiHive/${current}`
    },
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!res.ok) throw Error(`检查更新失败（HTTP ${res.status}）`)
  const data = await res.json()
  if (!data || data.draft || data.prerelease) {
    return {
      currentVersion: current,
      latestVersion: current,
      hasUpdate: false,
      name: '',
      notes: '',
      publishedAt: '',
      releaseUrl: `https://github.com/${repo}/releases`,
      downloadUrl: '',
      assetName: '',
      assetSize: 0,
      assetDigest: ''
    }
  }
  const latest = String(data.tag_name || data.name || '').trim().replace(/^v/i, '')
  const asset = pickPlatformAsset(data.assets, platform, arch)
  const releaseUrl = String(data.html_url || `https://github.com/${repo}/releases`)
  return {
    currentVersion: current,
    latestVersion: latest || current,
    hasUpdate: Boolean(latest && compareVersions(latest, current) > 0),
    name: String(data.name || (latest ? `OminiHive v${latest}` : '')).trim(),
    notes: extractReleaseNotes(data.body || ''),
    publishedAt: String(data.published_at || ''),
    releaseUrl,
    downloadUrl: asset?.browser_download_url || releaseUrl,
    assetName: asset?.name || '',
    assetSize: Number(asset?.size) || 0,
    assetDigest: String(asset?.digest || '')
  }
}
