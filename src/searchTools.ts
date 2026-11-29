export type SearchableMessage = {
  id: string
  author: string
  body: string
}

export type QuickJumpProject = {
  id: string
  name: string
  dir: string
}

export type QuickJumpRoom = {
  id: string
  project: string
  title: string
}

export type QuickJumpRunning = {
  room: string
  agent: string
}

export type QuickJumpEntry = {
  roomId: string
  projectId: string
  projectName: string
  roomTitle: string
  runningAgents: string[]
  isCurrent: boolean
  score: number
}

/** Case-insensitive match across room messages (returns matching message IDs in chronological order). */
export function findRoomMessageMatches(
  messages: readonly SearchableMessage[],
  rawQuery: string
): string[] {
  const q = String(rawQuery || '').trim().toLowerCase()
  if (!q) return []
  const tokens = q.split(/\s+/).filter(Boolean)
  const matched: string[] = []
  for (const m of messages) {
    const body = String(m.body || '').toLowerCase()
    if (!body) continue
    if (tokens.every(tok => body.includes(tok))) {
      matched.push(m.id)
    }
  }
  return matched
}

function scoreTextMatch(haystack: string, tokens: string[]): number {
  if (!tokens.length) return 1
  const lower = haystack.toLowerCase()
  let score = 0
  for (const tok of tokens) {
    const idx = lower.indexOf(tok)
    if (idx !== -1) {
      score += idx === 0 ? 40 : 20
      continue
    }
    // Lightweight subsequence fallback (e.g. "oh" -> "OminiHive")
    let pos = 0
    for (let i = 0; i < lower.length && pos < tok.length; i++) {
      if (lower[i] === tok[pos]) pos++
    }
    if (pos === tok.length) {
      score += 8
    } else {
      return 0
    }
  }
  return score
}

/** Filter and rank rooms across all projects for the Cmd+K quick-jump palette. */
export function filterQuickJumpItems(
  projects: readonly QuickJumpProject[],
  rooms: readonly QuickJumpRoom[],
  running: readonly QuickJumpRunning[],
  currentRoomId: string,
  rawQuery: string
): QuickJumpEntry[] {
  const projById = new Map(projects.map(p => [p.id, p]))
  const runningByRoom = new Map<string, string[]>()
  for (const j of running) {
    const list = runningByRoom.get(j.room) || []
    if (!list.includes(j.agent)) list.push(j.agent)
    runningByRoom.set(j.room, list)
  }
  const tokens = String(rawQuery || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const items: QuickJumpEntry[] = []

  for (let idx = 0; idx < rooms.length; idx++) {
    const r = rooms[idx]
    const proj = projById.get(r.project)
    if (!proj) continue
    const combined = `${r.title} ${proj.name}`
    const titleScore = scoreTextMatch(r.title, tokens)
    const combinedScore = titleScore > 0 ? titleScore + 15 : scoreTextMatch(combined, tokens)
    if (tokens.length > 0 && combinedScore === 0) continue

    const runningAgents = runningByRoom.get(r.id) || []
    const isCurrent = r.id === currentRoomId
    // Prefer running rooms and title matches when browsing; keep natural recency order as tiebreaker.
    const boost = (runningAgents.length ? 30 : 0) + (isCurrent && !tokens.length ? -5 : 0)
    items.push({
      roomId: r.id,
      projectId: proj.id,
      projectName: proj.name,
      roomTitle: r.title,
      runningAgents,
      isCurrent,
      score: combinedScore + boost - idx * 0.01
    })
  }

  return items.sort((a, b) => b.score - a.score)
}
