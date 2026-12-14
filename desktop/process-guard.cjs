// Remain outside the desktop process group. IPC closes even on SIGKILL.
// Always bound cleanup to this app instance, including on normal app exit.
const groups = new Set()
process.on('message', ({ add, remove }) => {
  if (Number.isSafeInteger(add) && add > 1) groups.add(add)
  if (remove) groups.delete(remove)
})

function signalRemaining(signal) {
  for (const pid of groups) {
    try { process.kill(-pid, signal) } catch { groups.delete(pid) }
  }
}

process.once('disconnect', () => {
  signalRemaining('SIGTERM')
  if (groups.size) setTimeout(() => signalRemaining('SIGKILL'), 1200)
})
