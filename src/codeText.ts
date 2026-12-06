/** CJK ideographs, kana and full-width punctuation used to spot prose inside fenced blocks. */
const CJK_RE = /[\u2e80-\u2eff\u3000-\u303f\u3040-\u30ff\u3100-\u312f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g

/** A fenced block that is really Chinese prose, not code: it should share the body font and skip syntax colors. */
export function looksLikeProseBlock(lang: string, code: string): boolean {
  const language = String(lang || '').trim().toLowerCase()
  if (language && !['text', 'txt', 'plaintext', 'plain'].includes(language)) return false
  const text = String(code || '')
  const cjk = (text.match(CJK_RE) || []).length
  if (cjk < 4) return false
  const visible = text.replace(/\s+/g, '').length
  return visible > 0 && cjk / visible >= 0.18
}
