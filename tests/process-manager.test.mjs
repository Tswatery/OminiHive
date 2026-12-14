import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnResolved, execFileResolved, killProcessTree } from '../desktop/platform.mjs'
import { processSnapshot } from '../desktop/process-manager.mjs'

const posix = { skip: process.platform === 'win32' }

test('helper timeouts leave the active agent group alone', posix, async () => {
  const agent = spawnResolved(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], { role: 'agent' })
  try {
    await assert.rejects(execFileResolved(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], { timeout: 150 }), { timedOut: true })
    const entry = (await processSnapshot()).find(row => row.pid === agent.pid)
    assert.equal(entry.role, 'agent')
    assert.ok(entry.rssKiB > 0 && entry.elapsedMs > 0 && entry.count === 1)
  } finally {
    killProcessTree(agent)
    await once(agent, 'close')
  }
})

test('the guard reaps an owned process after desktop SIGKILL', posix, async () => {
  const code = `
    import { startProcessGuard } from '${new URL('../desktop/process-manager.mjs', import.meta.url)}'
    import { spawnResolved } from '${new URL('../desktop/platform.mjs', import.meta.url)}'
    startProcessGuard()
    const child = spawnResolved(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); console.log(process.pid); setTimeout(()=>{},10000)"])
    child.stdout.pipe(process.stdout)
  `
  const owner = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  let pid
  try {
    const [data] = await once(owner.stdout, 'data', { signal: AbortSignal.timeout(5000) })
    pid = Number(data.toString())
    assert.ok(Number.isInteger(pid) && pid > 1)
    owner.kill('SIGKILL')
    await once(owner, 'close')
    for (let i = 0; i < 60; i++) {
      try { process.kill(pid, 0) } catch (err) {
        assert.equal(err.code, 'ESRCH')
        return
      }
      await delay(50)
    }
    assert.fail('owned process survived owner crash')
  } finally {
    owner.kill('SIGKILL')
    if (pid > 1) try { process.kill(pid, 'SIGKILL') } catch {}
  }
})
