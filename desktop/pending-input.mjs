// Tracks waiting agent interactions in the main process so the renderer can light up a room
// the user is not currently looking at. The step log is the same `::step::` stream the UI parses.

export function parseStepLog(value) {
  if (typeof value !== 'string' || !value.startsWith('::step::')) return null
  try {
    const step = JSON.parse(value.slice('::step::'.length))
    return step && typeof step === 'object' && step.id ? step : null
  } catch {
    return null
  }
}

export function createPendingInputTracker() {
  const pending = new Map()

  function track(room, item, value) {
    const step = parseStepLog(value)
    if (!step) return false
    const key = item.id + ':' + step.id
    const prev = pending.get(key)
    if (step.status === 'waiting' && step.interaction) {
      const index = Number(step.interaction.stepIndex)
      const next = {
        room,
        msgId: item.id,
        agent: item.agent,
        title: String(step.interaction.title || step.title || ''),
        cascadeId: String(step.interaction.cascadeId || ''),
        stepIndex: Number.isFinite(index) ? index : null
      }
      if (prev && prev.room === next.room && prev.agent === next.agent && prev.title === next.title &&
          prev.cascadeId === next.cascadeId && prev.stepIndex === next.stepIndex) {
        return false
      }
      pending.set(key, next)
      return true
    }
    if (prev) {
      pending.delete(key)
      return true
    }
    return false
  }

  function clearForMessage(msgId) {
    let removed = false
    for (const [key, item] of pending) {
      if (item.msgId === msgId) {
        pending.delete(key)
        removed = true
      }
    }
    return removed
  }

  function acknowledge(req) {
    const cascadeId = String(req?.cascadeId || req?.interactionId || '')
    const stepIndex = Number(req?.stepIndex)
    const hasIndex = Number.isFinite(stepIndex)
    let removed = false
    for (const [key, item] of pending) {
      if (!cascadeId || item.cascadeId !== cascadeId) continue
      if (hasIndex && item.stepIndex !== stepIndex) continue
      pending.delete(key)
      removed = true
    }
    return removed
  }

  function hasForMessage(msgId) {
    if (!msgId) return false
    for (const item of pending.values()) {
      if (item.msgId === msgId) return true
    }
    return false
  }

  function tree() {
    const byRoom = new Map()
    for (const item of pending.values()) {
      if (!byRoom.has(item.room)) byRoom.set(item.room, { room: item.room, agent: item.agent, title: item.title })
    }
    return [...byRoom.values()]
  }

  return { track, clearForMessage, acknowledge, hasForMessage, tree }
}
