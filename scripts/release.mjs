import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkgPath = path.join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))

function bumpPatch(ver) {
  const parts = String(ver || '0.1.0').trim().replace(/^v/, '').split('.').map(Number)
  if (parts.length !== 3 || parts.some(n => !Number.isInteger(n) || n < 0)) {
    throw Error(`无法解析当前版本号: ${ver}`)
  }
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`
}

const argVer = (process.argv[2] || '').trim().replace(/^v/, '')
const nextVersion = argVer || bumpPatch(pkg.version)
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  throw Error(`无效的目标版本号: ${nextVersion}（示例: npm run release 或 npm run release -- 0.3.4）`)
}

const tag = `v${nextVersion}`
const existingTags = execFileSync('git', ['tag', '-l', tag], { cwd: root, encoding: 'utf8' }).trim()
if (existingTags) {
  throw Error(`Git tag ${tag} 已存在，请指定新版本号`)
}

pkg.version = nextVersion
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

execFileSync('git', ['add', 'package.json'], { cwd: root, stdio: 'inherit' })
execFileSync('git', ['commit', '-m', `chore(release): ${tag}`], { cwd: root, stdio: 'inherit' })
execFileSync('git', ['tag', '-a', tag, '-m', `Release ${tag}`], { cwd: root, stdio: 'inherit' })
execFileSync('git', ['push', 'origin', 'HEAD'], { cwd: root, stdio: 'inherit' })
execFileSync('git', ['push', 'origin', tag], { cwd: root, stdio: 'inherit' })

console.log(`\n✓ 已推送 ${tag}，GitHub Actions 正在自动打包 macOS 与 Windows 并发布到 Releases！`)
