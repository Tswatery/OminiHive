import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  managedCodex, managedGemini, managedOpenCode, managedQwen, managedOpenClaw,
  managedPi, managedDeepSeek, managedMiniMax, managedOhMyPi, userOmp, installClient, compareVersion, version
} from './upgrade.mjs'
import {
  IS_MAC, IS_WIN, buildSearchDirs, candidateExecutablePaths,
  checkExecutableAccess, execFileResolved, joinPathEnv
} from './platform.mjs'
export const names = {
  Codex: 'codex',
  Claude: 'claude',
  Antigravity: 'agy',
  Gemini: 'gemini',
  OpenCode: 'opencode',
  Kimi: 'kimi',
  Qwen: 'qwen',
  OpenClaw: 'openclaw',
  Grok: 'grok',
  Hermes: 'hermes',
  Pi: 'pi',
  MiniMax: 'mcode',
  DeepSeek: 'dsh',
  OhMyPi: 'omp',
  WorkBuddy: 'codebuddy'
}

export const installHints = {
  Codex: '通过 npm (@openai/codex) 安装',
  Claude: '通过官方安装脚本 / claude install 安装',
  Antigravity: '通过 agy CLI 更新',
  Gemini: '通过 npm (@google/gemini-cli) 安装',
  OpenCode: '通过 npm (opencode-ai) 安装',
  Kimi: '通过官方脚本 (code.kimi.com) 安装',
  Qwen: '通过 npm (@qwen-code/qwen-code) 安装',
  OpenClaw: '通过 npm 安装',
  Grok: '本机 Grok Build CLI',
  Hermes: '安装时运行官方安装脚本',
  Pi: '通过 npm 安装',
  MiniMax: IS_WIN ? '通过 npm (@minimax-ai/code / mcode) 安装' : '安装时运行官方安装脚本，失败时改用 npm',
  DeepSeek: '通过 npm (@deepseek-ai/dsh) 安装',
  OhMyPi: IS_WIN ? '通过官方脚本 (omp.sh) 安装' : '安装时运行 omp 官方安装脚本，失败时改用 npm',
  WorkBuddy: '自动复用本机 WorkBuddy.app 内置 CLI 或独立 codebuddy CLI'
}

export const dirs = buildSearchDirs()

const bundled = 'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
const bundledWorkBuddy = 'WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs'
const agyPlatformKey = IS_WIN
  ? ('windows_' + (process.arch === 'arm64' ? 'arm64' : 'amd64'))
  : IS_MAC
    ? ('darwin_' + (process.arch === 'arm64' ? 'arm64' : 'amd64'))
    : ('linux_' + (process.arch === 'arm64' ? 'arm64' : 'amd64'))
const releases = {
  Codex: 'https://api.github.com/repos/openai/codex/releases/latest',
  Claude: 'https://downloads.claude.ai/claude-code-releases/latest',
  Antigravity: 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/' + agyPlatformKey + '.json',
  Gemini: 'https://registry.npmjs.org/@google/gemini-cli/latest',
  OpenCode: 'https://registry.npmjs.org/opencode-ai/latest',
  Qwen: 'https://registry.npmjs.org/@qwen-code/qwen-code/latest',
  OpenClaw: 'https://registry.npmjs.org/openclaw/latest',
  Pi: 'https://registry.npmjs.org/@mariozechner/pi-coding-agent/latest',
  DeepSeek: 'https://registry.npmjs.org/@deepseek-ai/dsh/latest',
  OhMyPi: IS_WIN
    ? 'https://build.stencil.so/api/products/omp/latest/' + (process.arch === 'arm64' ? 'windows-arm64' : 'windows-x86_64') + '?channel=stable'
    : 'https://registry.npmjs.org/@oh-my-pi/pi-coding-agent/latest'
}

let installed = {}, initial, checking, last = []

const compare = compareVersion

async function discover(agent) {
  const candidates = dirs.flatMap(dir => candidateExecutablePaths(dir, names[agent]))
  if (agent === 'Codex') {
    candidates.unshift(managedCodex)
    if (IS_MAC) candidates.push('/Applications/' + bundled, path.join(homedir(), 'Applications', bundled))
  }
  if (agent === 'WorkBuddy') {
    if (IS_MAC) candidates.push('/Applications/' + bundledWorkBuddy, path.join(homedir(), 'Applications', bundledWorkBuddy))
    if (IS_WIN) {
      const localAppData = process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local')
      candidates.push(path.join(localAppData, 'Programs', 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'))
    }
  }
  if (agent === 'Gemini') candidates.unshift(managedGemini)
  if (agent === 'OpenCode') candidates.unshift(managedOpenCode)
  if (agent === 'Qwen') candidates.unshift(managedQwen)
  if (agent === 'OpenClaw') candidates.unshift(managedOpenClaw)
  if (agent === 'Pi') candidates.unshift(managedPi)
  if (agent === 'DeepSeek') candidates.unshift(managedDeepSeek)
  if (agent === 'MiniMax') candidates.unshift(managedMiniMax)
  if (agent === 'OhMyPi') candidates.unshift(managedOhMyPi)
  if (agent === 'OhMyPi' && IS_WIN) {
    // Also discover the standalone executable installed by earlier Windows builds.
    candidates.unshift(userOmp, path.join(path.dirname(managedOhMyPi), 'omp.exe'))
  }

  const seen = new Set()
  const rows = await Promise.all(candidates.map(async file => {
    try {
      checkExecutableAccess(file)
      const real = realpathSync(file)
      const seenKey = IS_WIN ? real.toLowerCase() : real
      if (seen.has(seenKey)) return
      seen.add(seenKey)
      try {
        const execEnv = { ...process.env, PATH: joinPathEnv(dirs) }
        const { stdout, stderr } = await execFileResolved(file, ['--version'], { timeout: 4000, env: execEnv })
        const current = version(stdout || stderr || '')
        return { path: file, version: current || '0.0.0' }
      } catch {
        return { path: file, version: '0.0.0' }
      }
    } catch {}
  }))
  return rows.filter(Boolean).sort((a, b) => compare(b.version, a.version))
}

const upgrading = new Set()
const outcomes = new Map()
const installProgress = new Map()
const scans = new Map()
export const isUpgrading = agent => upgrading.has(agent)

function clientRow(agent) {
  const candidates = installed[agent] || []
  const check = last.find(r => r.agent === agent)?.check
  const current = candidates[0]?.version
  const status = check?.latest
    ? (current ? (compare(check.latest, current) > 0 ? '有新版' : '已是最新或更高') : '未安装')
    : (current ? check?.status : '未安装')
  return {
    agent,
    hint: installHints[agent],
    canInstall: agent !== 'Antigravity' && agent !== 'Grok' && agent !== 'WorkBuddy',
    candidates,
    ...check,
    status,
    installing: isUpgrading(agent),
    installProgress: installProgress.get(agent),
    outcome: outcomes.get(agent)
  }
}

async function scan(agent) {
  const token = Symbol()
  scans.set(agent, token)
  const found = await discover(agent)
  if (scans.get(agent) === token) installed[agent] = found
  return found
}

export async function inventory() {
  await Promise.all(Object.keys(names).map(scan))
  return Object.keys(names).map(clientRow)
}

export function initClients() { return initial ??= inventory() }
export function binary(agent) { return installed[agent]?.[0]?.path }
export const availability = () => Object.fromEntries(Object.keys(names).map(a => [a, Boolean(binary(a))]))

export async function updates() {
  if (checking) return checking
  checking = (async () => {
    const rows = await inventory()
    last = await Promise.all(rows.map(async row => {
      if (!releases[row.agent]) {
        return { agent: row.agent, check: { status: row.candidates.length ? '本地已安装' : '未安装', checked: new Date().toISOString() } }
      }
      let check
      try {
        const res = await fetch(releases[row.agent], {
          headers: { 'User-Agent': 'OminiHive' },
          signal: AbortSignal.timeout(10000)
        })
        if (!res.ok) throw Error(`HTTP ${res.status}`)
        const stdout = await res.text()
        const data = row.agent === 'Claude' ? null : JSON.parse(stdout)
        const raw = row.agent === 'Claude' ? stdout : row.agent === 'Codex' ? data.tag_name
          : row.agent === 'OhMyPi' && IS_WIN ? data?.build?.version : data.version
        const latest = version(raw)
        if (!latest) throw Error()
        const current = row.candidates[0]?.version
        check = { latest, status: current ? (compare(latest, current) > 0 ? '有新版' : '已是最新或更高') : '未安装' }
      } catch {
        check = { status: '查询失败，可重试' }
      }
      return { agent: row.agent, check: { ...check, checked: new Date().toISOString() } }
    }))
    return Object.keys(names).map(clientRow)
  })()
  try { return await checking } finally { checking = null }
}

export async function upgrade(agent, notify) {
  if (!Object.hasOwn(names, agent)) throw Error('未知的 CLI')
  if (isUpgrading(agent)) throw Error(agent + ' 正在安装或更新')
  upgrading.add(agent)
  outcomes.delete(agent)
  const startedAt = Date.now()
  installProgress.set(agent, { stage: '正在准备安装…', line: '', percent: null, startedAt })
  try {
    notify(clientRow(agent))
    const candidates = await scan(agent)
    const row = clientRow(agent)
    const target = row.latest || ''
    await installClient(agent, candidates[0]?.path, target, dirs, prog => {
      installProgress.set(agent, {
        stage: prog?.stage || '正在安装…',
        line: prog?.line || '',
        percent: typeof prog?.percent === 'number' ? prog.percent : null,
        startedAt
      })
      notify(clientRow(agent))
    })
    installProgress.set(agent, { stage: '正在检测已安装版本…', line: '', percent: 96, startedAt })
    notify(clientRow(agent))
    const current = (await scan(agent))[0]?.version
    if (!current) throw Error('安装完成但未能检测到可执行版本，请检查环境')
    outcomes.set(agent, { message: (candidates.length ? '已更新至 ' : '已安装 ') + current })
  } catch (e) {
    const detail = String(e.stderr || e.stdout || e.message).trim().slice(-480)
    outcomes.set(agent, { error: true, message: '操作失败：' + detail })
    throw Error(detail)
  } finally {
    upgrading.delete(agent)
    installProgress.delete(agent)
    notify(clientRow(agent))
  }
}
