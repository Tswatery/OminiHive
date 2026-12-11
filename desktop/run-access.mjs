// Resolve once, before reserving the job. The harness must receive this same mode.
export function runAccess(direct, directAccess, pref, allowWrite) {
  const mode = direct ? directAccess : pref?.access
  if (mode === 'workspace' || mode === 'full' || mode === 'read-only') return mode
  if (direct) return 'read-only'
  return (pref?.write ?? allowWrite) === true ? 'workspace' : 'read-only'
}
