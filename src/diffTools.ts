import type { StepBlock } from './steps'

export type DiffRow = {
  type: 'hunk' | 'add' | 'del' | 'ctx'
  oldLine: number | null
  newLine: number | null
  text: string
}

export type ParsedDiff = {
  rows: DiffRow[]
  added: number
  removed: number
}

/** Parse standard git unified diff output into renderable rows with old/new line numbers. */
export function parseUnifiedDiff(raw: string): ParsedDiff {
  if (!raw || !raw.trim()) return { rows: [], added: 0, removed: 0 }
  const rows: DiffRow[] = []
  let added = 0
  let removed = 0
  let oldLine = 0
  let newLine = 0
  let inHunk = false

  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('@@')) {
      const m = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/)
      if (m) {
        oldLine = Number(m[1]) || 1
        newLine = Number(m[2]) || 1
        inHunk = true
        rows.push({ type: 'hunk', oldLine: null, newLine: null, text: line })
      }
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('diff --git ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      inHunk = false
      continue
    }
    if (line.startsWith('\\ No newline at end of file')) continue
    if (line.startsWith('+')) {
      added++
      rows.push({ type: 'add', oldLine: null, newLine: newLine++, text: line.slice(1) })
    } else if (line.startsWith('-')) {
      removed++
      rows.push({ type: 'del', oldLine: oldLine++, newLine: null, text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      rows.push({ type: 'ctx', oldLine: oldLine++, newLine: newLine++, text: line.slice(1) })
    }
  }
  return { rows, added, removed }
}

export type EditedFileEntry = {
  path: string
  name: string
  dir: string
  edits: number
}

const EDIT_TITLE_RE = /^(?:\[子代理\]\s*)?(?:Edit|Write|NotebookEdit|MultiEdit|edit_file|write_to_file|replace_file_content|multi_replace_file_content|apply_patch|编辑|写入|修改文件)\s*[·:]\s*(.+)$/i

function cleanCandidatePath(raw: string, projectDir?: string): string {
  let s = String(raw || '').trim().replace(/^["'`]|["'`]$/g, '')
  if (!s || /^\d+\s*个$/.test(s)) return ''
  // Ignore obvious non-file summaries
  if (/\s{2,}/.test(s) || s.length > 260) return ''
  const root = String(projectDir || '').replace(/\/+$/, '')
  if (root && s.startsWith(root + '/')) {
    s = s.slice(root.length + 1)
  }
  return s
}

/**
 * Extracts unique edited/created files from a completed turn's steps so we can render
 * an Orca-style compact "changed files" rollup under the assistant reply.
 */
export function extractTurnEditedFiles(
  steps: readonly StepBlock[],
  projectDir?: string
): EditedFileEntry[] {
  const map = new Map<string, EditedFileEntry>()

  const record = (rawPath: string) => {
    const norm = cleanCandidatePath(rawPath, projectDir)
    if (!norm) return
    const existing = map.get(norm)
    if (existing) {
      existing.edits += 1
      return
    }
    const parts = norm.split('/')
    const name = parts.pop() || norm
    const dir = parts.join('/')
    map.set(norm, { path: norm, name, dir, edits: 1 })
  }

  for (const s of steps) {
    if (s.status === 'error') continue
    if (s.kind === 'file' && /修改文件/.test(s.title) && s.detail) {
      for (const line of s.detail.split('\n')) {
        const trimmed = line.trim()
        if (trimmed && !trimmed.startsWith('输入') && !trimmed.startsWith('返回')) {
          record(trimmed)
        }
      }
      continue
    }
    const m = s.title.match(EDIT_TITLE_RE)
    if (m && m[1]) {
      record(m[1])
      continue
    }
    if (s.kind === 'file' && s.detail && !/查看图像/.test(s.title)) {
      const jsonPath = s.detail.match(/"(?:file_path|TargetFile|AbsolutePath|path)"\s*:\s*"([^"]+)"/)
      if (jsonPath?.[1]) record(jsonPath[1])
    }
  }

  return [...map.values()]
}

/** Compact relative time for sidebar room rows (e.g. "刚刚", "12m", "3h", "2d"). */
export function formatCompactTimeAgo(ts?: number, now = Date.now()): string {
  if (!ts || ts <= 0) return ''
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay}d`
  const diffMon = Math.floor(diffDay / 30)
  return `${diffMon}mo`
}
