export type InlineFileNote = {
  id: string
  startLine: number
  endLine: number
  codeSnippet: string
  comment: string
}

export type ComposerQuoteItem = {
  id: string
  text: string
  sourceLabel?: string
  comment?: string
}

export type UserDisplayBlock =
  | { kind: 'quote'; text: string; sourceLabel?: string }
  | { kind: 'text'; text: string }

/** A single inline run inside a sent user bubble: plain text or a `backtick` code span. */
export type UserInlinePart =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }

/** Top-level content of a sent user bubble, mirroring how assistant markdown is rendered. */
export type UserBubbleBlock =
  | { kind: 'quote'; text: string; sourceLabel?: string }
  | { kind: 'text'; text: string; parts: UserInlinePart[] }
  | { kind: 'code'; text: string; lang: string }
  | { kind: 'divider' }

export type UserBubbleRenderItem =
  | { kind: 'quotePair'; index: number; totalQuotes: number; quote: { text: string; sourceLabel?: string }; reply?: { text: string; parts: UserInlinePart[] } }
  | { kind: 'quote'; text: string; sourceLabel?: string }
  | { kind: 'text'; text: string; parts: UserInlinePart[] }
  | { kind: 'code'; text: string; lang: string }
  | { kind: 'divider' }

const MAX_QUOTE_CHARS = 1800
const MAX_SNIPPET_LINES = 8

export function normalizeQuoteText(rawText: string): string {
  const trimmed = String(rawText || '').replace(/\r\n/g, '\n').trim()
  if (!trimmed) return ''
  return trimmed.length > MAX_QUOTE_CHARS
    ? trimmed.slice(0, MAX_QUOTE_CHARS).trimEnd() + '…'
    : trimmed
}

/** Single-line collapsed preview for the compact `❝ ...` composer quote strip. */
export function quotePreviewLine(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim()
}

/** Normalize a selected text snippet into a clean Markdown blockquote ready for the composer. */
export function formatQuotedSnippet(rawText: string, sourceLabel?: string): string {
  const clipped = normalizeQuoteText(rawText)
  if (!clipped) return ''
  const header = sourceLabel ? `> [${sourceLabel}]\n` : ''
  const quoted = clipped
    .split('\n')
    .map(line => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
  return `${header}${quoted}\n\n`
}

/** Detect if an inserted snippet is a standalone `> ...` blockquote and unpack its text & sourceLabel. */
export function parseStandaloneQuoteBlock(snippet: string): { text: string; sourceLabel?: string } | null {
  const trimmed = String(snippet || '').replace(/\r\n/g, '\n').trim()
  if (!trimmed) return null
  const lines = trimmed.split('\n')
  if (!lines.every(l => /^\s*>/.test(l))) return null
  const stripped = lines.map(l => l.replace(/^\s*> ?/, ''))
  let sourceLabel: string | undefined
  let bodyLines = stripped
  const firstMatch = stripped[0]?.match(/^\[([^\]]+)\]$/)
  if (firstMatch && stripped.length > 1) {
    sourceLabel = firstMatch[1].trim()
    bodyLines = stripped.slice(1)
  }
  const text = bodyLines.join('\n').trim()
  if (!text) return null
  return { text, ...(sourceLabel ? { sourceLabel } : {}) }
}

/**
 * Combine structured composer quotes + user draft text into the wire prompt while preserving
 * any leading `@Agent` routing mentions at the very start of the message.
 */
export function composeMessageWithQuotes(
  draftText: string,
  quotes: readonly ComposerQuoteItem[],
  leadingMentionsRe?: RegExp
): string {
  if (!quotes.length) return draftText
  const hasPerQuoteComments = quotes.some(q => Boolean(q.comment?.trim()))
  const quoteBlocks = quotes
    .map(q => {
      const quoted = formatQuotedSnippet(q.text, q.sourceLabel).trimEnd()
      if (!quoted) return ''
      const note = q.comment?.trim()
      return note ? `${quoted}\n\n${note}` : quoted
    })
    .filter(Boolean)
    .join('\n\n')
  if (!quoteBlocks) return draftText

  const trimmedDraft = draftText.trim()
  if (!trimmedDraft) return quoteBlocks

  const joinBody = (rest: string) =>
    hasPerQuoteComments ? `${quoteBlocks}\n\n---\n\n${rest}` : `${quoteBlocks}\n\n${rest}`

  if (leadingMentionsRe) {
    const m = draftText.trimStart().match(leadingMentionsRe)
    if (m && m[0]) {
      const mentions = m[0].trim()
      const rest = draftText.trimStart().slice(m[0].length).trim()
      return rest ? `${mentions}\n${joinBody(rest)}` : `${mentions}\n${quoteBlocks}`
    }
  }
  return joinBody(draftText.trimStart())
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

function parseFenceOpen(line: string): { ch: string; len: number; lang: string } | null {
  const m = line.match(FENCE_OPEN_RE)
  if (!m) return null
  const seq = m[1]
  const info = m[2] || ''
  // CommonMark: a backtick fence's info string may not contain backticks.
  if (seq[0] === '`' && info.includes('`')) return null
  return { ch: seq[0], len: seq.length, lang: info.trim().split(/\s+/)[0] || '' }
}

function isFenceClose(line: string, ch: string, len: number): boolean {
  const m = line.match(FENCE_CLOSE_RE)
  return Boolean(m) && m![1][0] === ch && m![1].length >= len
}

function findClosingBacktickRun(text: string, from: number, run: number): number {
  let i = from
  while (i < text.length) {
    if (text[i] !== '`') { i++; continue }
    let n = 1
    while (text[i + n] === '`') n++
    if (n === run) return i
    i += n
  }
  return -1
}

/** Split plain bubble text into literal runs and `backtick` code spans (unclosed runs stay literal). */
export function parseUserInlineParts(text: string): UserInlinePart[] {
  const src = String(text || '').replace(/\r\n/g, '\n')
  if (!src) return []
  const out: UserInlinePart[] = []
  let buf = ''
  let i = 0
  while (i < src.length) {
    if (src[i] !== '`') {
      buf += src[i]
      i++
      continue
    }
    let run = 1
    while (src[i + run] === '`') run++
    const close = findClosingBacktickRun(src, i + run, run)
    if (close < 0) {
      buf += src.slice(i, i + run)
      i += run
      continue
    }
    let code = src.slice(i + run, close).replace(/\n/g, ' ')
    // CommonMark strips one surrounding space when both ends have one and content isn't all spaces.
    if (code.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
      code = code.slice(1, -1)
    }
    if (buf) {
      out.push({ kind: 'text', text: buf })
      buf = ''
    }
    out.push({ kind: 'code', text: code })
    i = close + run
  }
  if (buf) out.push({ kind: 'text', text: buf })
  return out
}

/**
 * Split a user bubble into structured quote cards (`> ...`), fenced code blocks and
 * plain text runs (with inline `code` spans) so a sent message reads like the
 * agent-side markdown instead of raw source syntax.
 */
export function parseUserBubbleBlocks(display: string): UserBubbleBlock[] {
  const normalized = String(display || '').replace(/\r\n/g, '\n')
  if (!normalized) return []
  const lines = normalized.split('\n')
  const out: UserBubbleBlock[] = []
  let quoteBuf: string[] = []
  let textBuf: string[] = []
  let fence: { ch: string; len: number; lang: string; lines: string[] } | null = null

  const flushText = () => {
    if (!textBuf.length) return
    const raw = textBuf.join('\n').replace(/^\n+|\n+$/g, '')
    textBuf = []
    if (raw) out.push({ kind: 'text', text: raw, parts: parseUserInlineParts(raw) })
  }

  const flushQuote = () => {
    if (!quoteBuf.length) return
    let sourceLabel: string | undefined
    let bodyLines = quoteBuf
    const firstMatch = quoteBuf[0]?.match(/^\[([^\]]+)\]$/)
    if (firstMatch && quoteBuf.length > 1) {
      sourceLabel = firstMatch[1].trim()
      bodyLines = quoteBuf.slice(1)
    }
    quoteBuf = []
    const text = bodyLines.join('\n').trim()
    if (text) {
      out.push({ kind: 'quote', text, ...(sourceLabel ? { sourceLabel } : {}) })
    } else if (sourceLabel) {
      out.push({ kind: 'quote', text: `[${sourceLabel}]` })
    }
  }

  for (const line of lines) {
    if (fence) {
      if (isFenceClose(line, fence.ch, fence.len)) {
        out.push({ kind: 'code', text: fence.lines.join('\n'), lang: fence.lang })
        fence = null
      } else {
        fence.lines.push(line)
      }
      continue
    }
    const open = parseFenceOpen(line)
    if (open) {
      flushText()
      flushQuote()
      fence = { ...open, lines: [] }
      continue
    }
    // Leading `@Agent > quoted first line` (added when OminiHive prefixes mentions onto a quote):
    // split the mention prefix above the quote card so the first quoted line stays inside the card.
    if (!quoteBuf.length && !textBuf.length && out.length === 0) {
      const mentionQuote = line.match(/^((?:@[A-Za-z0-9_-]+\s+)+)>\s?(.*)$/)
      if (mentionQuote) {
        textBuf.push(mentionQuote[1].trim())
        flushText()
        quoteBuf.push(mentionQuote[2])
        continue
      }
    }
    if (/^\s*>(?: |$)/.test(line)) {
      flushText()
      quoteBuf.push(line.replace(/^\s*> ?/, ''))
    } else if (/^\s*---+\s*$/.test(line) && (out.length > 0 || quoteBuf.length > 0 || textBuf.some(l => l.trim()))) {
      flushQuote()
      flushText()
      out.push({ kind: 'divider' })
    } else {
      if (quoteBuf.length) flushQuote()
      textBuf.push(line)
    }
  }
  if (fence) out.push({ kind: 'code', text: fence.lines.join('\n'), lang: fence.lang })
  flushQuote()
  flushText()
  return out
}

/**
 * Group multi-quote or divider-separated user bubble blocks into paired quote+reply cards
 * so each quoted passage stays visually bonded to its own targeted comment.
 */
export function groupUserBubbleBlocks(blocks: readonly UserBubbleBlock[]): UserBubbleRenderItem[] {
  const totalQuotes = blocks.filter(b => b.kind === 'quote').length
  const hasDivider = blocks.some(b => b.kind === 'divider')
  const shouldPair = totalQuotes > 1 || (totalQuotes === 1 && hasDivider)
  if (!shouldPair) return blocks.map(b => ({ ...b }))

  const out: UserBubbleRenderItem[] = []
  let quoteIdx = 0
  for (let i = 0; i < blocks.length; i++) {
    const cur = blocks[i]
    if (cur.kind === 'quote') {
      quoteIdx++
      const next = blocks[i + 1]
      // Only attach the immediately following text block as this quote's targeted reply when
      // either another quote/divider follows it, or this is a paired multi-quote reply block.
      const hasTargetedReply = next?.kind === 'text' && (blocks[i + 2]?.kind === 'quote' || blocks[i + 2]?.kind === 'divider' || !hasDivider && quoteIdx === totalQuotes)
      if (hasTargetedReply && next.kind === 'text') {
        // When there is NO divider and multiple quotes were all stacked together at the top (legacy format),
        // don't falsely claim the shared bottom comment belongs only to the last quote.
        const prevWasUnpairedQuote = out.length > 0 && out[out.length - 1].kind === 'quotePair' && !(out[out.length - 1] as Extract<UserBubbleRenderItem, { kind: 'quotePair' }>).reply
        if (!hasDivider && quoteIdx === totalQuotes && prevWasUnpairedQuote && !out.some(x => x.kind === 'quotePair' && x.reply)) {
          out.push({ kind: 'quotePair', index: quoteIdx, totalQuotes, quote: { text: cur.text, sourceLabel: cur.sourceLabel } })
        } else {
          out.push({
            kind: 'quotePair',
            index: quoteIdx,
            totalQuotes,
            quote: { text: cur.text, sourceLabel: cur.sourceLabel },
            reply: { text: next.text, parts: next.parts }
          })
          i++
        }
      } else {
        out.push({ kind: 'quotePair', index: quoteIdx, totalQuotes, quote: { text: cur.text, sourceLabel: cur.sourceLabel } })
      }
      continue
    }
    out.push({ ...cur })
  }
  return out
}

/**
 * Split a user bubble's display text into alternating structured quote cards (`> ...`)
 * and plain text segments so sent quotes render cleanly instead of raw `> ` syntax.
 */
export function parseUserDisplayBlocks(display: string): UserDisplayBlock[] {
  const out: UserDisplayBlock[] = []
  for (const block of parseUserBubbleBlocks(display)) {
    if (block.kind === 'quote') out.push({ ...block })
    else if (block.kind === 'text') out.push({ kind: 'text', text: block.text })
  }
  return out
}

/** Merge a newly quoted block into existing composer draft text cleanly. */
export function appendQuotedToDraft(existingDraft: string, quoteBlock: string): string {
  if (!quoteBlock) return existingDraft
  const base = existingDraft.trimEnd()
  if (!base) return quoteBlock
  return `${base}\n\n${quoteBlock}`
}

/** Shorten an absolute file path relative to the active project root when possible. */
export function toPromptFilePath(filePath: string, projectDir?: string): string {
  const clean = String(filePath || '').trim()
  if (!clean) return ''
  const root = String(projectDir || '').replace(/\/+$/, '')
  if (root && clean.startsWith(root + '/')) {
    return clean.slice(root.length + 1)
  }
  return clean
}

/** Format one or more inline code notes on a file into a concise, actionable agent prompt. */
export function formatInlineNotesPrompt(
  filePath: string,
  notes: readonly InlineFileNote[],
  projectDir?: string
): string {
  const valid = notes.filter(n => n.comment.trim())
  if (!valid.length) return ''
  const displayPath = toPromptFilePath(filePath, projectDir) || '当前文件'
  const sorted = [...valid].sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine)
  const sections = sorted.map((note, idx) => {
    const lineTag = note.startLine === note.endLine
      ? `L${note.startLine}`
      : `L${note.startLine}-L${note.endLine}`
    const snippetLines = note.codeSnippet.replace(/\r\n/g, '\n').split('\n')
    const capped = snippetLines.length > MAX_SNIPPET_LINES
      ? [...snippetLines.slice(0, MAX_SNIPPET_LINES), '…']
      : snippetLines
    const snippet = capped.join('\n').trimEnd()
    const prefix = sorted.length > 1 ? `${idx + 1}. ` : ''
    const codeBlock = snippet ? `\n\`\`\`\n${snippet}\n\`\`\`` : ''
    return `${prefix}\`${displayPath}:${lineTag}\`${codeBlock}\n批注：${note.comment.trim()}`
  })
  return `请根据以下文件批注修改 \`${displayPath}\`：\n\n${sections.join('\n\n')}`
}
