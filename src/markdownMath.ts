// Normalize LaTeX \(...\) and \[...\] math delimiters (and inline-fenced multiline $$...$$)
// into remark-math-compatible $...$ and $$\n...\n$$ while leaving code blocks/spans untouched.

const CODE_SEGMENT_RE = /(^ {0,3}(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:\n|$)|$)|`+[^`\n]+`+)/gm

function replaceLatexDelimiters(text: string): string {
  // Display math: \[ ... \]
  let out = text.replace(/\\\[([\s\S]+?)\\\]/g, (full, inner: string, offset: number, src: string) => {
    const trimmed = inner.trim()
    if (!trimmed) return full
    if (!trimmed.includes('\n')) return `$$${trimmed}$$`
    const before = offset === 0 || src[offset - 1] === '\n'
    const afterIdx = offset + full.length
    const after = afterIdx >= src.length || src[afterIdx] === '\n'
    return `${before ? '' : '\n'}$$\n${trimmed}\n$$${after ? '' : '\n'}`
  })
  // Multiline $$...$$ must place opening/closing $$ on their own lines for remark-math mathFlow;
  // otherwise text after opening $$ is parsed as an info string and the block never closes.
  out = out.replace(/\$\$([\s\S]+?)\$\$/g, (full, inner: string, offset: number, src: string) => {
    if (!inner.includes('\n')) return full
    const trimmed = inner.trim()
    if (!trimmed) return full
    const before = offset === 0 || src[offset - 1] === '\n'
    const afterIdx = offset + full.length
    const after = afterIdx >= src.length || src[afterIdx] === '\n'
    return `${before ? '' : '\n'}$$\n${trimmed}\n$$${after ? '' : '\n'}`
  })
  // Inline math: \( ... \)
  out = out.replace(/\\\(([^\n]+?)\\\)/g, (full, inner: string) => {
    const trimmed = inner.trim()
    if (!trimmed) return full
    return `$${trimmed}$`
  })
  return out
}

export function preprocessMathDelimiters(md: string): string {
  if (!md || (!md.includes('\\(') && !md.includes('\\[') && !md.includes('$$'))) return md
  let out = ''
  let last = 0
  for (const m of md.matchAll(CODE_SEGMENT_RE)) {
    const idx = m.index ?? 0
    if (idx > last) out += replaceLatexDelimiters(md.slice(last, idx))
    out += m[0]
    last = idx + m[0].length
  }
  if (last < md.length) out += replaceLatexDelimiters(md.slice(last))
  return out
}
