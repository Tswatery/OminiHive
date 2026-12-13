import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, realpathSync, openSync, readSync, closeSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const IGNORE_NAMES = new Set(['node_modules', '.git', '.DS_Store', '.ominihive', 'dist', '.next', '__pycache__', '.turbo', '.cache'])
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico'])
const OFFICE_EXTS = new Set(['.pptx', '.ppt', '.docx', '.doc', '.xlsx', '.xls', '.odp', '.odt', '.ods'])
const QUICKLOOK_EXTS = new Set(['.key', '.pages', '.numbers', '.heic', '.tiff', '.tif', '.psd'])
const TEXT_EXTS = new Set([
  '.md', '.mdx', '.txt', '.json', '.jsonl', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.css', '.scss', '.html', '.xml', '.yml', '.yaml', '.toml', '.ini', '.env', '.sh', '.zsh',
  '.py', '.go', '.rs', '.java', '.c', '.cpp', '.h', '.sql', '.csv', '.log', '.gitignore'
])

function findSoffice() {
  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LibreOffice', 'program', 'soffice.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'LibreOffice', 'program', 'soffice.exe')
      ]
    : [
        '/Applications/LibreOffice.app/Contents/MacOS/soffice',
        path.join(homedir(), '.local', 'bin', 'soffice'),
        '/opt/homebrew/bin/soffice',
        '/usr/local/bin/soffice'
      ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return ''
}

function safeResolve(rootDir, targetPath = '') {
  const root = realpathSync(rootDir)
  const resolved = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(root, targetPath)
  const rel = path.relative(root, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw Error('无权访问项目目录之外的文件')
  return { root, resolved, rel }
}

const LINE_SUFFIX = /(?:#L?(\d+)(?:-L?(\d+))?|:(\d+)(?::\d+)?)$/i

function parseLineRange(match) {
  if (!match) return undefined
  const startLine = Number(match[1] || match[3])
  const endLine = Number(match[2] || startLine)
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(endLine)) return undefined
  return { startLine, endLine: Math.max(startLine, endLine) }
}

function resolveLocalTarget(rootDir, rawPath = '') {
  let target = String(rawPath || '').trim()
  if (!target) return { resolved: '', range: undefined }
  let urlHash = ''
  const isFileUrl = /^file:\/\//i.test(target)
  if (isFileUrl) {
    try {
      const u = new URL(target)
      urlHash = u.hash || ''
      target = fileURLToPath(u)
    } catch {
      target = target.replace(/^file:\/\//i, '')
      try { target = decodeURIComponent(target) } catch { /* literal percent sign */ }
    }
  }
  const normalizeTarget = p => {
    let out = p
    if (process.platform === 'win32') out = out.replace(/^[/\\]([a-z]:[/\\])/i, '$1')
    if (out === '~' || out.startsWith('~/')) out = path.join(homedir(), out.slice(2))
    return out
  }
  const resolveBase = p => (path.isAbsolute(p) ? path.resolve(p) : (rootDir ? path.resolve(rootDir, p) : path.resolve(p)))
  target = normalizeTarget(target)
  // Renderer absolute paths and fileURLToPath results are already decoded.
  if (!isFileUrl && !path.isAbsolute(target) && /%[0-9A-Fa-f]{2}/.test(target) && !existsSync(resolveBase(target))) {
    try {
      target = normalizeTarget(decodeURIComponent(target))
    } catch {}
  }
  const resolved = resolveBase(target)
  if (existsSync(resolved)) {
    return { resolved, range: urlHash ? parseLineRange(urlHash.match(LINE_SUFFIX)) : undefined }
  }
  // Strip optional `#L10-L20` or `:10:5` line suffixes when the raw path itself does not exist
  const match = target.match(LINE_SUFFIX)
  const stripped = match ? target.slice(0, -match[0].length) : ''
  const range = parseLineRange(match)
  if (stripped) {
    const candidate = resolveBase(stripped)
    if (existsSync(candidate)) return { resolved: candidate, range }
  }
  if (rootDir) {
    // Agents often `cd` into a sub-workspace and then print paths relative to it
    // (e.g. `交付/报告.pptx` living under `<project>/1218工作区/交付/`). Look one or two
    // levels below the project root before giving up.
    const foundLiteral = findInSubdirs(rootDir, resolved)
    if (foundLiteral) return { resolved: foundLiteral, range: urlHash ? parseLineRange(urlHash.match(LINE_SUFFIX)) : undefined }
    if (stripped) {
      const foundStripped = findInSubdirs(rootDir, resolveBase(stripped))
      if (foundStripped) return { resolved: foundStripped, range }
    }
  }
  return { resolved, range: undefined }
}

export function resolveLocalFilePath(rootDir, rawPath = '') {
  return resolveLocalTarget(rootDir, rawPath).resolved
}

const SUBDIR_SEARCH_DEPTH = 2
const SUBDIR_SEARCH_LIMIT = 300

/** `missingAbs` lies inside `rootDir` but does not exist; find `<rootDir>/<sub…>/<same relative path>`. */
function findInSubdirs(rootDir, missingAbs) {
  const root = path.resolve(rootDir)
  const rel = path.relative(root, missingAbs)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return ''
  let level = [root]
  let visited = 0
  for (let depth = 0; depth < SUBDIR_SEARCH_DEPTH && level.length; depth++) {
    const next = []
    for (const dir of level) {
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || IGNORE_NAMES.has(ent.name)) continue
        if (++visited > SUBDIR_SEARCH_LIMIT) return ''
        const sub = path.join(dir, ent.name)
        const candidate = path.join(sub, rel)
        if (existsSync(candidate)) return candidate
        next.push(sub)
      }
    }
    level = next
  }
  return ''
}

export function listFiles(rootDir, relDir = '') {
  const { resolved } = safeResolve(rootDir, relDir)
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) return []
  const entries = readdirSync(resolved, { withFileTypes: true })
  const out = []
  for (const ent of entries) {
    if (IGNORE_NAMES.has(ent.name)) continue
    const full = path.join(resolved, ent.name)
    let isDir = ent.isDirectory()
    let size = 0
    try {
      const st = statSync(full)
      isDir = st.isDirectory()
      size = st.size
    } catch { continue }
    out.push({
      name: ent.name,
      path: full,
      relPath: path.relative(rootDir, full),
      isDir,
      size,
      ext: isDir ? '' : path.extname(ent.name).toLowerCase()
    })
  }
  return out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'zh-CN') : a.isDir ? -1 : 1))
}

/** Lists subdirectories under `rootDir` (up to `maxDepth` levels) as POSIX-style relative paths. */
export function listSubdirs(rootDir, maxDepth = 2, maxCount = 200) {
  if (!rootDir) return []
  let root
  try { root = realpathSync(rootDir) } catch { return [] }
  if (!existsSync(root) || !statSync(root).isDirectory()) return []
  const out = []
  const walk = (dir, depth) => {
    if (depth > maxDepth || out.length >= maxCount) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    const dirs = []
    for (const ent of entries) {
      if (ent.name.startsWith('.') || IGNORE_NAMES.has(ent.name)) continue
      const full = path.join(dir, ent.name)
      let isDir = ent.isDirectory()
      if (!isDir && ent.isSymbolicLink?.()) {
        try { isDir = statSync(full).isDirectory() } catch { isDir = false }
      }
      if (isDir) dirs.push({ name: ent.name, full })
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    for (const item of dirs) {
      if (out.length >= maxCount) break
      const rel = path.relative(root, item.full).split(path.sep).join('/')
      if (!rel || rel.startsWith('..')) continue
      out.push(rel)
      if (depth < maxDepth) walk(item.full, depth + 1)
    }
  }
  walk(root, 1)
  return out
}

async function convertOfficeToPdf(resolved, st) {
  const soffice = findSoffice()
  if (!soffice) return ''
  const key = createHash('sha1').update(`${resolved}:${st.mtimeMs}:${st.size}`).digest('hex').slice(0, 16)
  const cacheDir = path.join(tmpdir(), 'ominihive-preview-cache', key)
  mkdirSync(cacheDir, { recursive: true })
  const baseName = path.basename(resolved, path.extname(resolved))
  const expectedPdf = path.join(cacheDir, baseName + '.pdf')
  if (existsSync(expectedPdf)) return expectedPdf
  const profileDir = path.join(tmpdir(), 'ominihive-lo-profile')
  mkdirSync(profileDir, { recursive: true })
  try {
    await execFileAsync(
      soffice,
      [
        `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
        '--headless',
        '--nologo',
        '--nofirststartwizard',
        '--convert-to', 'pdf',
        '--outdir', cacheDir,
        resolved
      ],
      { timeout: 45000, windowsHide: true }
    )
    if (existsSync(expectedPdf)) return expectedPdf
    const found = readdirSync(cacheDir).find(f => f.toLowerCase().endsWith('.pdf'))
    return found ? path.join(cacheDir, found) : ''
  } catch {
    return ''
  }
}

async function renderQuickLookPng(resolved, st) {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/qlmanage')) return ''
  const key = createHash('sha1').update(`ql:${resolved}:${st.mtimeMs}:${st.size}`).digest('hex').slice(0, 16)
  const cacheDir = path.join(tmpdir(), 'ominihive-preview-cache', key)
  mkdirSync(cacheDir, { recursive: true })
  const existing = readdirSync(cacheDir).find(f => f.toLowerCase().endsWith('.png'))
  if (existing) return path.join(cacheDir, existing)
  try {
    await execFileAsync('/usr/bin/qlmanage', ['-t', '-s', '1600', '-o', cacheDir, resolved], { timeout: 15000 })
    const found = readdirSync(cacheDir).find(f => f.toLowerCase().endsWith('.png'))
    return found ? path.join(cacheDir, found) : ''
  } catch {
    return ''
  }
}

const TEXT_PREVIEW_BYTES = 262144
// Credential stores that a link in agent output must never surface in the preview pane.
const SENSITIVE_DIRS = [
  '.ssh', '.gnupg', '.aws', '.kube', '.docker', '.config/gcloud',
  'Library/Keychains', 'Library/Cookies',
  'AppData/Roaming/Microsoft/Credentials', 'AppData/Local/Microsoft/Credentials'
]
// Opening these with the default app runs code; reveal them in Finder / Explorer instead.
const EXECUTABLE_EXTS = new Set([
  '.app', '.command', '.tool', '.sh', '.zsh', '.bash', '.csh', '.fish', '.terminal', '.workflow',
  '.scpt', '.scptd', '.applescript', '.jar', '.pkg', '.mpkg', '.action', '.prefpane', '.webloc', '.inetloc', '.fileloc',
  '.exe', '.bat', '.cmd', '.ps1', '.vbs', '.wsf', '.wsh', '.msi', '.msp', '.scr', '.com', '.pif', '.lnk', '.reg', '.hta'
])

export function isSensitivePath(resolved) {
  let real = resolved
  try { real = realpathSync(resolved) } catch {}
  if (real === '/dev' || real.startsWith('/dev/')) return true
  const home = homedir()
  return SENSITIVE_DIRS.some(d => {
    const dir = path.join(home, d)
    return real === dir || real.startsWith(dir + path.sep)
  })
}

/** True when handing this path to the OS "open" action would execute something. */
export function opensAsProgram(resolved) {
  const ext = path.extname(resolved).toLowerCase()
  if (EXECUTABLE_EXTS.has(ext)) return true
  try {
    const st = statSync(resolved)
    if (st.isDirectory()) return false
    // A plain file with an exec bit and no document extension on Unix is a script or binary.
    return process.platform !== 'win32' && st.isFile() && (st.mode & 0o111) !== 0 && !ext
  } catch {
    return false
  }
}

function readHead(file, maxBytes) {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    const n = readSync(fd, buf, 0, maxBytes, 0)
    return buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

export async function previewFile(rootDir, filePath, opts = {}) {
  const { resolved, range } = resolveLocalTarget(rootDir, filePath)
  if (!resolved || !existsSync(resolved)) throw Error('文件不存在：' + (resolved || filePath))
  const st = statSync(resolved)
  if (st.isDirectory()) return { kind: 'directory', path: resolved }
  // FIFOs, sockets and device files would block the main process on read.
  if (!st.isFile()) throw Error('不是普通文件，无法预览')
  if (isSensitivePath(resolved)) throw Error('出于安全考虑，不预览凭据或系统目录中的文件')
  const name = path.basename(resolved)
  const ext = path.extname(name).toLowerCase()

  if (IMAGE_EXTS.has(ext)) {
    if (st.size > 15 * 1024 * 1024) return { kind: 'binary', name, path: resolved, size: st.size, note: '图片超过 15MB，请用系统应用打开' }
    if (opts?.preferStreamUrl) {
      return { kind: 'image', name, path: resolved, size: st.size, imageFilePath: resolved }
    }
    const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg'
    const base64 = (await readFile(resolved)).toString('base64')
    return { kind: 'image', name, path: resolved, size: st.size, dataUrl: `data:${mime};base64,${base64}` }
  }

  if (ext === '.pdf') {
    return { kind: 'pdf', name, path: resolved, size: st.size, pdfFilePath: resolved }
  }

  if (OFFICE_EXTS.has(ext)) {
    // Fast path: reuse an up-to-date sibling .pdf with the same basename if present
    const siblingPdf = resolved.slice(0, -ext.length) + '.pdf'
    if (existsSync(siblingPdf)) {
      try {
        const sibSt = statSync(siblingPdf)
        if (sibSt.isFile() && sibSt.mtimeMs >= st.mtimeMs - 5000) {
          return { kind: 'pdf', name, path: resolved, size: st.size, pdfFilePath: siblingPdf }
        }
      } catch {}
    }
    if (st.size <= 120 * 1024 * 1024) {
      const pdfPath = await convertOfficeToPdf(resolved, st)
      if (pdfPath && existsSync(pdfPath)) {
        return { kind: 'pdf', name, path: resolved, size: st.size, pdfFilePath: pdfPath }
      }
      const pngPath = await renderQuickLookPng(resolved, st)
      if (pngPath && existsSync(pngPath)) {
        const base64 = (await readFile(pngPath)).toString('base64')
        return { kind: 'image', name, path: resolved, size: st.size, dataUrl: `data:image/png;base64,${base64}` }
      }
    }
    return { kind: 'binary', name, path: resolved, size: st.size, note: '转换预览失败或文件过大，可点击右上角用系统应用打开。' }
  }

  if (QUICKLOOK_EXTS.has(ext)) {
    const pngPath = await renderQuickLookPng(resolved, st)
    if (pngPath && existsSync(pngPath)) {
      const base64 = (await readFile(pngPath)).toString('base64')
      return { kind: 'image', name, path: resolved, size: st.size, dataUrl: `data:image/png;base64,${base64}` }
    }
  }

  if (TEXT_EXTS.has(ext) || st.size < TEXT_PREVIEW_BYTES) {
    // Only the head is shown, so never pull a multi-GB log into memory.
    const slice = readHead(resolved, TEXT_PREVIEW_BYTES)
    if (!slice.includes(0)) {
      return {
        kind: !range && (ext === '.md' || ext === '.mdx') ? 'markdown' : 'text',
        ...(range && { range }),
        name,
        path: resolved,
        ext,
        size: st.size,
        truncated: st.size > TEXT_PREVIEW_BYTES,
        content: slice.toString('utf8')
      }
    }
  }

  return { kind: 'binary', name, path: resolved, size: st.size }
}

export async function getGitStatus(rootDir) {
  if (!rootDir || !existsSync(rootDir)) return { isRepo: false, branch: '', files: {}, dirs: {}, changes: [] }
  try {
    const [{ stdout: statusOut }, branchRes] = await Promise.all([
      execFileAsync('git', ['-C', rootDir, '-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'], { timeout: 2500, maxBuffer: 4 * 1024 * 1024, windowsHide: true }),
      execFileAsync('git', ['-C', rootDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 1500, windowsHide: true }).catch(() => ({ stdout: '' }))
    ])
    const files = {}
    const dirs = {}
    const changes = []
    for (const rawLine of statusOut.split(/\r?\n/)) {
      if (!rawLine || rawLine.length < 4) continue
      const xy = rawLine.slice(0, 2)
      let rel = rawLine.slice(3).trim()
      if (rel.includes(' -> ')) rel = rel.split(' -> ').pop().trim()
      if ((rel.startsWith('"') && rel.endsWith('"'))) rel = rel.slice(1, -1)
      rel = rel.replace(/\\/g, '/')
      let code = 'M'
      if (xy === '??') code = 'U'
      else if (xy.includes('D')) code = 'D'
      else if (xy.includes('A')) code = 'A'
      else if (xy.includes('R')) code = 'R'
      files[rel] = code
      const fullPath = path.resolve(rootDir, rel)
      const name = path.basename(rel)
      changes.push({
        name,
        path: fullPath,
        relPath: rel,
        isDir: false,
        size: 0,
        ext: path.extname(name).toLowerCase(),
        gitStatus: code
      })
      const parts = rel.split('/')
      for (let i = 1; i < parts.length; i++) {
        const dirRel = parts.slice(0, i).join('/')
        dirs[dirRel] = true
      }
    }
    return {
      isRepo: true,
      branch: (branchRes.stdout || '').trim(),
      files,
      dirs,
      changes
    }
  } catch {
    return { isRepo: false, branch: '', files: {}, dirs: {}, changes: [] }
  }
}

const MAX_DIFF_BYTES = 256 * 1024

/** Returns git unified diff for a file inside `rootDir` (including synthetic add-diff for untracked text files). */
export async function getFileDiff(rootDir, filePath) {
  if (!rootDir || !filePath || !existsSync(rootDir)) {
    return { hasDiff: false, isUntracked: false, rawDiff: '' }
  }
  const resolved = resolveLocalFilePath(rootDir, filePath)
  if (!resolved || isSensitivePath(resolved)) {
    return { hasDiff: false, isUntracked: false, rawDiff: '' }
  }
  let rootReal = rootDir
  let targetReal = resolved
  try { rootReal = realpathSync(rootDir) } catch {}
  try { targetReal = realpathSync(resolved) } catch {}
  const rel = path.relative(rootReal, targetReal).replace(/\\/g, '/')
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { hasDiff: false, isUntracked: false, rawDiff: '' }
  }
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', rootReal, '-c', 'core.quotepath=false', 'diff', 'HEAD', '--unified=3', '--', rel],
      { timeout: 3000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
    )
    if (stdout && stdout.trim()) {
      const capped = stdout.length > MAX_DIFF_BYTES ? stdout.slice(0, MAX_DIFF_BYTES) : stdout
      return { hasDiff: true, isUntracked: false, rawDiff: capped }
    }
    // Check if the file is untracked; if so, render its lines as a clean all-added diff.
    const { stdout: stOut } = await execFileAsync(
      'git',
      ['-C', rootReal, 'status', '--porcelain', '--', rel],
      { timeout: 1500, windowsHide: true }
    )
    if (stOut.startsWith('??') && existsSync(targetReal)) {
      const st = statSync(targetReal)
      if (st.isFile() && st.size > 0 && st.size <= MAX_DIFF_BYTES) {
        const buf = readHead(targetReal, MAX_DIFF_BYTES)
        if (!buf.includes(0)) {
          const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n')
          const body = lines.map(l => '+' + l).join('\n')
          return {
            hasDiff: true,
            isUntracked: true,
            rawDiff: `@@ -0,0 +1,${lines.length} @@ (新文件)\n${body}`
          }
        }
      }
    }
  } catch {}
  return { hasDiff: false, isUntracked: false, rawDiff: '' }
}

function parseSkillMeta(skillMdPath, fallbackName) {
  try {
    const raw = readFileSync(skillMdPath, 'utf8').slice(0, 4096)
    const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || ''
    const nameMatch = fm.match(/^name:\s*['"]?(.+?)['"]?\s*$/m)
    let description = ''
    const descMatch = fm.match(/^description:\s*(.*)$/m)
    if (descMatch) {
      const first = descMatch[1].trim()
      if (/^[>|][+-]?$/.test(first)) {
        const rest = fm.slice((descMatch.index ?? 0) + descMatch[0].length)
        const lines = []
        for (const line of rest.split(/\r?\n/).slice(1)) {
          if (!line.trim()) { if (lines.length) break; continue }
          if (!/^[ \t]+/.test(line)) break
          lines.push(line.trim())
        }
        description = lines.join(' ').trim()
      } else {
        description = first.replace(/^['"]|['"]$/g, '').trim()
      }
    }
    return {
      name: (nameMatch?.[1] || fallbackName).trim(),
      description
    }
  } catch {
    return { name: fallbackName, description: '' }
  }
}

function scanSkillsDir(dir, source) {
  if (!dir || !existsSync(dir)) return []
  const items = []
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.') || ent.name === '_shared') continue
      const full = path.join(dir, ent.name)
      let isDir = false
      try { isDir = statSync(full).isDirectory() } catch { continue }
      if (isDir) {
        const md = path.join(full, 'SKILL.md')
        if (existsSync(md)) {
          const meta = parseSkillMeta(md, ent.name)
          items.push({ id: `${source}:${meta.name}`, name: meta.name, description: meta.description, source, path: md })
        }
      } else if (ent.name.endsWith('.md') && ent.name !== 'README.md') {
        const base = ent.name.replace(/\.md$/i, '')
        const meta = parseSkillMeta(full, base)
        items.push({ id: `${source}:${meta.name}`, name: meta.name, description: meta.description, source, path: full })
      }
    }
  } catch {}
  return items
}

function scanAntigravityPlugins(home = homedir()) {
  const pluginsRoot = path.join(home, '.gemini', 'config', 'plugins')
  const items = []
  if (!existsSync(pluginsRoot)) return items
  try {
    for (const p of readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (p.name.startsWith('.')) continue
      const pluginDir = path.join(pluginsRoot, p.name)
      let isDir = false
      try { isDir = statSync(pluginDir).isDirectory() } catch { continue }
      if (!isDir) continue
      items.push(...scanSkillsDir(path.join(pluginDir, 'skills'), '插件/' + p.name))
    }
  } catch {}
  return items
}

const ANTIGRAVITY_BUILTIN_SLASH_COMMANDS = [
  { id: 'slash:compact', name: 'compact', kind: 'slash', source: '内置命令', description: '立即压缩并总结当前会话历史，释放上下文窗口 (Compact conversation)', path: '' },
  { id: 'slash:plan', name: 'plan', kind: 'slash', source: '内置命令', description: '执行前先深度调研并制定实施方案供确认', path: '' },
  { id: 'slash:boost', name: 'boost', kind: 'slash', source: '内置命令', description: '启用 Boost 多子代理深度协同编排复杂任务', path: '' },
  { id: 'slash:goal', name: 'goal', kind: 'slash', source: '内置命令', description: '长时自主持续执行，直到目标彻底达成', path: '' },
  { id: 'slash:grill-me', name: 'grill-me', kind: 'slash', source: '内置命令', description: '通过逐项提问对齐需求细节与设计决策', path: '' },
  { id: 'slash:teamwork', name: 'teamwork', kind: 'slash', source: '内置命令', description: '拉起多 Agent 自治团队协作处理大型项目', path: '' },
  { id: 'slash:browser', name: 'browser', kind: 'slash', source: '内置命令', description: '调用内置浏览器子代理完成网页浏览与交互', path: '' },
  { id: 'slash:learn', name: 'learn', kind: 'slash', source: '内置命令', description: '复盘近期对话与纠偏经验，沉淀为可复用 Skill 或 Rule', path: '' },
  { id: 'slash:schedule', name: 'schedule', kind: 'slash', source: '内置命令', description: '创建定时或周期性执行的任务计划', path: '' }
]

function dedupSkills(lists) {
  const seen = new Map()
  for (const item of lists.flat()) {
    if (!seen.has(item.name)) seen.set(item.name, item)
  }
  return [...seen.values()].sort((a, b) => {
    const aSlash = a.kind === 'slash' ? 0 : 1
    const bSlash = b.kind === 'slash' ? 0 : 1
    if (aSlash !== bSlash) return aSlash - bSlash
    if (aSlash === 0) return 0
    return a.name.localeCompare(b.name)
  })
}

export function listAgentSkills(projectDir = '', opts = {}) {
  const home = opts?.homeDir || homedir()
  const proj = projectDir && existsSync(projectDir) ? projectDir : ''
  const sharedProjSkills = proj ? scanSkillsDir(path.join(proj, '.agents', 'skills'), '项目') : []
  const sharedHomeSkills = scanSkillsDir(path.join(home, '.agents', 'skills'), 'Agents')

  return {
    Codex: dedupSkills([
      proj ? scanSkillsDir(path.join(proj, '.codex', 'skills'), '项目') : [],
      sharedProjSkills,
      scanSkillsDir(path.join(home, '.codex', 'skills'), 'Codex'),
      sharedHomeSkills
    ]),
    Claude: dedupSkills([
      proj ? scanSkillsDir(path.join(proj, '.claude', 'skills'), '项目') : [],
      proj ? scanSkillsDir(path.join(proj, '.claude', 'commands'), '项目命令') : [],
      sharedProjSkills,
      scanSkillsDir(path.join(home, '.claude', 'skills'), 'Claude'),
      scanSkillsDir(path.join(home, '.claude', 'commands'), 'Claude命令'),
      sharedHomeSkills
    ]),
    Antigravity: dedupSkills([
      ANTIGRAVITY_BUILTIN_SLASH_COMMANDS,
      proj ? scanSkillsDir(path.join(proj, '.agent', 'skills'), '项目') : [],
      sharedProjSkills,
      // Antigravity's desktop/IDE reads the shared Gemini config skills (the paper skills live here)
      // as well as the cross-agent ~/.agents/skills directory.
      scanSkillsDir(path.join(home, '.gemini', 'config', 'skills'), 'Antigravity 配置'),
      scanSkillsDir(path.join(home, '.gemini', 'skills'), 'Gemini 配置'),
      scanSkillsDir(path.join(home, '.gemini', 'antigravity', 'skills'), 'Antigravity'),
      scanSkillsDir(path.join(home, '.gemini', 'antigravity', 'builtin', 'skills'), '内置'),
      scanSkillsDir(path.join(home, '.gemini', 'antigravity-cli', 'skills'), 'Antigravity CLI'),
      scanSkillsDir(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), '内置'),
      sharedHomeSkills,
      scanAntigravityPlugins(home)
    ]),
    Gemini: dedupSkills([
      proj ? scanSkillsDir(path.join(proj, '.gemini', 'skills'), '项目') : [],
      sharedProjSkills,
      scanSkillsDir(path.join(home, '.gemini', 'skills'), 'Gemini'),
      scanSkillsDir(path.join(home, '.gemini', 'config', 'skills'), 'Gemini 配置'),
      sharedHomeSkills
    ]),
    OpenCode: dedupSkills([
      proj ? scanSkillsDir(path.join(proj, '.opencode', 'skills'), '项目') : [],
      sharedProjSkills,
      scanSkillsDir(path.join(home, '.config', 'opencode', 'skills'), 'OpenCode'),
      sharedHomeSkills
    ]),
    Kimi: dedupSkills([
      proj ? scanSkillsDir(path.join(proj, '.kimi', 'skills'), '项目') : [],
      sharedProjSkills,
      scanSkillsDir(path.join(home, '.kimi', 'skills'), 'Kimi'),
      sharedHomeSkills
    ]),
    Qwen: dedupSkills([
      proj ? scanSkillsDir(path.join(proj, '.qwen', 'skills'), '项目') : [],
      sharedProjSkills,
      scanSkillsDir(path.join(home, '.qwen', 'skills'), 'Qwen'),
      sharedHomeSkills
    ]),
    OpenClaw: dedupSkills([
      scanSkillsDir(path.join(home, '.openclaw', 'skills'), 'OpenClaw'),
      sharedHomeSkills
    ]),
    Grok: dedupSkills([
      scanSkillsDir(path.join(home, '.grok', 'skills'), 'Grok'),
      sharedHomeSkills
    ])
  }
}
