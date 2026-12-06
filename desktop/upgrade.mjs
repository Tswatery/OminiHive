import { access, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import {
  IS_WIN, candidateExecutablePaths, execFileResolved,
  joinPathEnv, userAppDataDir
} from './platform.mjs'

export const privateDir = path.join(userAppDataDir(), 'cli')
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

async function findNpm(envPath) {
  const dirs = String(envPath || '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const file of candidateExecutablePaths(dir, 'npm')) {
      try {
        await access(file, IS_WIN ? constants.R_OK : constants.X_OK)
        return file
      } catch {}
    }
  }
  throw Error('安装或更新需要本机的 npm，请先安装 Node.js。')
}

async function installNpmPackage(agent, target, options) {
  const spec = NPM_SPECS[agent]
  const npm = await findNpm(options.env.PATH)
  await mkdir(privateDir, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(path.join(privateDir, agent.toLowerCase() + '-install-'))
  try {
    const pkgRef = target ? `${spec.pkg}@${target}` : `${spec.pkg}@latest`
    await execFileResolved(npm, ['install', '--prefix', stage, '--no-save', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', pkgRef], { ...options, cwd: stage })
    if (IS_WIN) {
      // On Windows, file symlinks require Developer Mode / elevation; write a clean .cmd shim pointing to the installed bin.
      const binCmd = path.join(stage, 'node_modules', '.bin', spec.bin + '.cmd')
      await access(binCmd, constants.R_OK)
      const wrapper = `@ECHO OFF\r\nCALL "${binCmd}" %*\r\n`
      await writeFile(spec.dest, wrapper, 'utf8')
    } else {
      const binary = path.join(stage, 'node_modules', '.bin', spec.bin)
      await access(binary, constants.X_OK)
      const link = path.join(stage, 'activate')
      await symlink(binary, link)
      await rename(link, spec.dest)
    }
  } catch (e) {
    await rm(stage, { recursive: true, force: true })
    throw e
  }
}

export async function installClient(agent, executable, target, dirs) {
  if (target && !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(target)) throw Error('无效的发布版本')
  const options = {
    timeout: 300000,
    maxBuffer: 4 * 1024 * 1024,
    cwd: homedir(),
    env: { ...process.env, PATH: joinPathEnv(dirs), CI: '1', NO_COLOR: '1' }
  }
  if (IS_WIN) {
    if (NPM_SPECS[agent]) return installNpmPackage(agent, target, options)
    if (agent === 'Claude') {
      if (executable) return execFileResolved(executable, ['install', target || 'latest'], options)
      return execFileResolved('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], options)
    }
    if (agent === 'Kimi') {
      return execFileResolved('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://code.kimi.com/install.ps1 | iex'], options)
    }
    if (agent === 'Antigravity') {
      if (!executable) throw Error('请先安装 Antigravity 应用或 agy CLI')
      return execFileResolved(executable, ['update'], options)
    }
    throw Error(`Windows 下请先在终端手动安装 ${agent} CLI`)
  }
  if (agent === 'Hermes') {
    return execFileResolved('/bin/bash', ['-c', 'curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash'], options)
  }
  if (agent === 'OhMyPi') {
    try {
      return await execFileResolved('/bin/bash', ['-c', 'curl -fsSL https://omp.sh/install | sh'], options)
    } catch {
      return installNpmPackage(agent, target, options)
    }
  }
  if (agent === 'MiniMax') {
    try {
      return await execFileResolved('/bin/bash', ['-c', 'set -o pipefail; curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash'], options)
    } catch {
      return installNpmPackage(agent, target, options)
    }
  }
  if (NPM_SPECS[agent]) return installNpmPackage(agent, target, options)
  if (agent === 'Claude') {
    if (executable) return execFileResolved(executable, ['install', target || 'latest'], options)
    return execFileResolved('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'], options)
  }
  if (agent === 'Kimi') {
    return execFileResolved('/bin/bash', ['-c', 'curl -LsSf https://code.kimi.com/install.sh | bash'], options)
  }
  if (agent === 'Antigravity') {
    if (!executable) throw Error('请先安装 Antigravity 应用或 agy CLI')
    return execFileResolved(executable, ['update'], options)
  }
  throw Error('不支持的 CLI')
}
