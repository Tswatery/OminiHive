// Resolve once, before reserving the job. The harness must receive this same mode.
export function runAccess(direct, directAccess, pref, allowWrite) {
  const mode = direct ? directAccess : pref?.access
  if (mode === 'workspace' || mode === 'full' || mode === 'read-only') return mode
  if (direct) return 'read-only'
  return (pref?.write ?? allowWrite) === true ? 'workspace' : 'read-only'
}

export function checkSiblingWrite(request, running) {
  if (request.access === 'read-only') return
  for (const job of running) {
    if (job.family === request.family && job.room !== request.room && job.agent === request.agent && job.access !== 'read-only') {
      throw Error(request.agent + ' 已在另一条讨论中执行可写任务。请改用只读模式，或等任务结束后再发送')
    }
  }
}
