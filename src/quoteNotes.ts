export type InlineFileNote = {
  id: string
  startLine: number
  endLine: number
  codeSnippet: string
  comment: string
}

const MAX_QUOTE_CHARS = 1800
const MAX_SNIPPET_LINES = 8

/** Normalize a selected text snippet into a clean Markdown blockquote ready for the composer. */
export function formatQuotedSnippet(rawText: string, sourceLabel?: string): string {
  const trimmed = String(rawText || '').replace(/\r\n/g, '\n').trim()
  if (!trimmed) return ''
  const clipped = trimmed.length > MAX_QUOTE_CHARS
    ? trimmed.slice(0, MAX_QUOTE_CHARS).trimEnd() + '…'
    : trimmed
  const header = sourceLabel ? `> [${sourceLabel}]\n` : ''
  const quoted = clipped
    .split('\n')
    .map(line => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
  return `${header}${quoted}\n\n`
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
