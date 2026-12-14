import { Worker, parentPort, workerData } from 'node:worker_threads'
import { searchCliHistory } from './sync.mjs'

if (workerData?.cliHistorySearch) {
  parentPort.on('message', async ({ dir, term }) => {
    try {
      parentPort.postMessage({ rows: await searchCliHistory(dir, term) })
    } catch (error) {
      parentPort.postMessage({ error: String(error.message || error) })
    }
  })
}

// One import dialog. Keep its transcript cache warm during typing, and skip
// intermediate requests if the search is slower than the debounce interval.
export function createHistorySearch() {
  let worker, active, queued, idle
  function start(job) {
    clearTimeout(idle)
    if (!worker) {
      const thread = new Worker(new URL(import.meta.url), { workerData: { cliHistorySearch: true } })
      worker = thread
      thread.on('message', ({ rows, error }) => {
        const current = active
        active = null
        if (current) {
          if (error) current.reject(new Error(error))
          else current.resolve(rows)
        }
        if (queued) {
          const next = queued
          queued = null
          start(next)
        } else {
          thread.unref()
          idle = setTimeout(() => {
            worker = null
            void thread.terminate()
          }, 30000)
          idle.unref()
        }
      })
      const fail = error => {
        if (worker !== thread) return
        clearTimeout(idle)
        active?.reject(error)
        queued?.reject(error)
        worker = active = queued = null
      }
      thread.on('error', fail)
      thread.on('exit', code => fail(new Error('历史搜索线程已退出 (' + code + ')')))
    }
    active = job
    worker.ref()
    worker.postMessage({ dir: job.dir, term: job.term })
  }
  return (dir, term) => new Promise((resolve, reject) => {
    const job = { dir, term, resolve, reject }
    if (!active) return start(job)
    queued?.resolve([])
    queued = job
  })
}
