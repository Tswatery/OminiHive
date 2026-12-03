/** Sanitize a `progress` event emitted by an agent adapter before exposing it on the running-job tree. */
export function normalizeRunProgress(value, now = Date.now()) {
  if (!value || typeof value !== 'object') return null
  const phase = String(value.phase || '').trim().slice(0, 40)
  const label = String(value.label || '').trim().slice(0, 120)
  if (!phase && !label) return null
  const detail = String(value.detail || '').trim().slice(0, 800)
  return {
    ...(phase ? { phase } : {}),
    ...(label ? { label } : {}),
    ...(detail ? { detail } : {}),
    ...(value.alert === true ? { alert: true } : {}),
    at: now
  }
}
