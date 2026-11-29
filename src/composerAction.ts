import type { Agent } from './agentMeta'

export type ComposerButtonMode = 'busy-send' | 'stop' | 'resume' | 'send'

export type MessageLike = {
  author: string
  status: string
}

export type QueuedLike = {
  targetList: Agent[]
}

/**
 * Finds selected target agents whose latest turn in the room was stopped and can be resumed
 * without typing a new prompt (matching Codex's Play/Resume button behavior).
 */
export function findResumableTargets(
  messages: readonly MessageLike[],
  activeTargets: readonly Agent[],
  busyAgents: ReadonlySet<Agent>,
  freshAgents: ReadonlySet<Agent>,
  roomQueue: readonly QueuedLike[] = []
): Agent[] {
  if (!activeTargets.length || !messages.length) return []
  const queued = new Set<Agent>()
  for (const item of roomQueue) {
    for (const a of item.targetList) queued.add(a)
  }
  const resumable: Agent[] = []
  for (const agent of activeTargets) {
    if (busyAgents.has(agent) || freshAgents.has(agent) || queued.has(agent)) continue
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].author !== agent) continue
      if (messages[i].status === '已停止' || messages[i].status === '中断') resumable.push(agent)
      break
    }
  }
  return resumable
}

export function resolveComposerButtonMode(input: {
  targetBusy: boolean
  hasDraft: boolean
  resumableCount: number
}): ComposerButtonMode {
  if (input.targetBusy && input.hasDraft) return 'busy-send'
  if (input.targetBusy) return 'stop'
  if (!input.hasDraft && input.resumableCount > 0) return 'resume'
  return 'send'
}

export function shouldStopOnEscape(input: {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  defaultPrevented?: boolean
  isComposing?: boolean
  keyCode?: number
  inChatView: boolean
  hasRoom: boolean
  canStop: boolean
  hasBlockingOverlay: boolean
}): boolean {
  if (input.key !== 'Escape') return false
  if (input.metaKey || input.ctrlKey || input.altKey || input.shiftKey) return false
  if (input.defaultPrevented || input.isComposing || input.keyCode === 229) return false
  if (!input.inChatView || !input.hasRoom || !input.canStop) return false
  if (input.hasBlockingOverlay) return false
  return true
}
