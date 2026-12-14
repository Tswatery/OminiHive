import { execFile, fork, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const children = new Map()
const windows = process.platform === 'win32'
const graceMs = 1200
let guard
let quitting = false

// The guard owns only the group IDs transmitted over this instance's private IPC
// channel. No persistent PID list to accidentally reuse after a reboot.
export function startProcessGuard() {
  if (windows || guard || quitting) return
  const child = fork(fileURLToPath(new URL('./process-guard.cjs', import.meta.url)), [], {
    detached: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  guard = child
  child.unref()
  child.channel?.unref()
  child.on('error', error => console.warn('进程守护通信失败', error.message))
  child.once('close', () => {
    if (guard !== child) return
    guard = null
    if (!quitting) {
      console.warn('进程守护意外退出，将重新连接')
      setTimeout(startProcessGuard, 10000).unref()
    }
  })
  for (const { pid } of children.keys()) child.send({ add: pid })
}

function release(child) {
  const record = children.get(child)
  if (!record) return
  clearTimeout(record.escalation)
  children.delete(child)
  if (guard?.connected) guard.send({ remove: child.pid })
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (err) {
    if (err.code !== 'ESRCH') console.warn('进程组清理失败', pid, err.code)
    return false
  }
}

export function stopProcess(child, signal = 'SIGTERM') {
  const record = children.get(child)
  if (!record) return
  if (windows) {
    if (child.exitCode === null && child.signalCode === null && !record.stopping) {
      record.stopping = true
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      killer.once('error', () => child.kill())
      killer.once('exit', code => { if (code) child.kill() })
      killer.unref()
    }
    return
  }
  if (record.escalation && signal !== 'SIGKILL') return
  // The leader's exit/close says nothing about grandchildren. Only process
  // groups created here are signalled, even after their leader has exited.
  if (!signalGroup(child.pid, signal) || signal === 'SIGKILL') {
    release(child)
    return
  }
  record.escalation = setTimeout(() => stopProcess(child, 'SIGKILL'), graceMs)
}

export function spawnManaged(command, args, options) {
  if (quitting) throw Error('OminiHive 正在退出')
  const { role = 'helper', timeout, onTimeout, ...spawnOptions } = options
  const child = spawn(command, args, spawnOptions)
  if (!child.pid) return child
  const record = { role, started: Date.now() }
  children.set(child, record)
  if (guard?.connected) guard.send({ add: child.pid })
  if (timeout > 0) {
    const deadline = setTimeout(() => {
      stopProcess(child)
      onTimeout?.()
    }, timeout)
    deadline.unref()
    child.once('close', () => clearTimeout(deadline))
  }
  // A descendant can keep stdout open indefinitely, preventing 'close'.
  child.once('exit', () => {
    if (windows || !signalGroup(child.pid, 0)) release(child)
    else stopProcess(child)
  })
  return child
}

export function shutdownProcesses() {
  quitting = true
  for (const child of children.keys()) stopProcess(child)
}

// Read RSS only on demand. Include descendants in the same group and never
// inspect command lines or the environment of other processes.
export async function processSnapshot() {
  const groups = new Map()
  for (const [child, record] of children) {
    groups.set(child.pid, { pid: child.pid, role: record.role, elapsedMs: Date.now() - record.started,
      count: windows ? 1 : 0, rssKiB: windows ? null : 0 })
  }
  if (!windows && groups.size) {
    const { stdout } = await promisify(execFile)('/bin/ps', ['-axo', 'pgid=,rss='])
    for (const line of stdout.trim().split('\n')) {
      const [pgid, rss] = line.trim().split(/\s+/).map(Number)
      const group = groups.get(pgid)
      if (group) {
        group.count++
        group.rssKiB += rss
      }
    }
  }
  return [...groups.values()].filter(group => group.count)
}
