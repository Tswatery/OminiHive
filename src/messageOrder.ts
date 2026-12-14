export type MsgOrderItem = {
  id: string
  author: string
  body: string
  status: string
  time: number
  reply_to?: string
}

export type ReplyTargetInfo = {
  id: string
  preview: string
  time: number
}

const LEADING_MENTION_RE = /^(?:@[A-Za-z0-9_-]+(?:\s+|$))+/

/** Compact single-line preview of a triggering user message for a promoted reply header. */
export function formatReplyPreview(body: string, maxLen = 72): string {
  const raw = String(body || '').trim()
  if (!raw) return '原消息'
  const withoutMentions = raw.replace(LEADING_MENTION_RE, '').trim()
  const base = (withoutMentions || raw).replace(/\s+/g, ' ').trim()
  if (base.length <= maxLen) return base
  return base.slice(0, maxLen).trimEnd() + '…'
}

/**
 * Returns the original user message when an Agent reply is separated from its trigger by
 * at least one unrelated intervening message (excluding sibling replies from the same @batch).
 */
export function findDetachedReplyTarget(
  messages: readonly MsgOrderItem[],
  index: number
): ReplyTargetInfo | null {
  const m = messages[index]
  if (!m || m.author === '我' || !m.reply_to) return null
  const targetIdx = messages.findIndex(x => x.id === m.reply_to)
  if (targetIdx < 0 || targetIdx >= index) return null
  let hasIntervening = false
  for (let i = targetIdx + 1; i < index; i++) {
    if (messages[i].reply_to !== m.reply_to) {
      hasIntervening = true
      break
    }
  }
  if (!hasIntervening) return null
  const target = messages[targetIdx]
  return {
    id: target.id,
    preview: formatReplyPreview(target.body),
    time: target.time
  }
}

/**
 * Detects when an existing non-bottom agent message has been promoted to the bottom of the room.
 */
export function detectPromotedBottomReply(
  prevIds: readonly string[],
  nextMessages: readonly MsgOrderItem[]
): { id: string; author: string; status: string } | null {
  if (prevIds.length < 2 || nextMessages.length < 2) return null
  const last = nextMessages[nextMessages.length - 1]
  if (!last || last.author === '我') return null
  const prevLastId = prevIds[prevIds.length - 1]
  if (last.id === prevLastId) return null
  const prevIdx = prevIds.indexOf(last.id)
  if (prevIdx < 0 || prevIdx >= prevIds.length - 1) return null
  return { id: last.id, author: last.author, status: last.status }
}
