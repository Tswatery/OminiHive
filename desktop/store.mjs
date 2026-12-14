import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { syncRoomArchive, syncRoomBoardFile, removeRoomArchive, roomArchiveRelDir } from './context-archive.mjs'
import { collectWorkspaceFacts, collectWorkspaceFactsAsync, formatWorkspaceFactsBlock } from './context-facts.mjs'
import { normalizeBoardCategory } from './board-distill.mjs'
import { isFilesystemRoot } from './platform.mjs'

const BOARD_PROMPT_LABELS = {
  constraint: '硬约束',
  decision: '已定决策',
  open: '分歧与待办',
  artifact: '关键产出'
}

// Hand-written items are stored as typed (no length cap); only AI-distilled items are
// squeezed to one short line so the injected board stays compact.
export const BOARD_DISTILLED_MAX = 240

export function cleanBoardContent(text) {
  return String(text || '').replace(/\r\n?/g, '\n').trim()
}

function formatBoardPromptBlock(board) {
  if (!board || board.enabled === false) return ''
  const active = (board.items || []).filter(it => it && it.status !== 'resolved' && String(it.content || '').trim())
  if (!active.length) return ''
  const roomItems = active.filter(it => it.scope === 'room')
  const projectItems = active.filter(it => it.scope !== 'room')
  const lines = []
  const pushSection = (header, list) => {
    if (!list.length) return
    if (lines.length) lines.push('')
    lines.push(header)
    for (const cat of ['constraint', 'decision', 'open', 'artifact']) {
      for (const it of list) {
        if (it.category !== cat) continue
        const src = it.source_agent ? `（来源：${it.source_agent}）` : ''
        const pin = it.pinned ? '📌 ' : ''
        lines.push(`- [${BOARD_PROMPT_LABELS[cat]}] ${pin}${String(it.content).replace(/\n/g, '\n  ')}${src}`)
      }
    }
  }
  pushSection('[本讨论共识黑板（高优先级背景，仅适用于当前讨论）]', roomItems)
  pushSection('[项目共享共识黑板（高优先级背景，请严格遵守硬约束与已定决策）]', projectItems)
  return lines.join('\n')
}

function buildContextMetaLog(contextMeta) {
  if (!contextMeta) return ''
  if (contextMeta.mode === 'isolated') {
    return '::step::' + JSON.stringify({
      id: 'meta-context',
      kind: 'info',
      title: '上下文 · 盲测独立模式（未带入其他 Agent 与黑板）',
      status: 'done',
      detail: contextMeta.detail || '当前为独立模式：仅发送本轮任务，不注入其他 Agent 历史、工作区事实或共识黑板。'
    }) + '\n'
  }
  const parts = []
  if (contextMeta.count > 0) {
    const who = contextMeta.inlinedAuthor && contextMeta.inlinedAuthor !== '我' ? `（${contextMeta.inlinedAuthor}）` : ''
    parts.push(`带入最新 ${contextMeta.count} 条${who}`)
  }
  if (contextMeta.userPromptCount > 0) {
    parts.push(`用户指令 ${contextMeta.userPromptCount} 条`)
  }
  if (contextMeta.boardCount > 0) {
    parts.push(`共识黑板 ${contextMeta.boardCount} 条`)
  }
  if (contextMeta.hasFacts) {
    parts.push('事实快照')
  }
  if (contextMeta.archivedTotal > 1 && contextMeta.count > 0) {
    parts.push(`归档 ${contextMeta.archivedTotal} 条`)
  }
  if (!parts.length) return ''
  return '::step::' + JSON.stringify({
    id: 'meta-context',
    kind: 'info',
    title: `上下文 · ${parts.join(' · ')}`,
    status: 'done',
    detail: contextMeta.detail
  }) + '\n'
}

const KNOWN_AGENTS = ['Codex', 'Claude', 'Antigravity', 'Gemini', 'OpenCode', 'Kimi', 'Qwen', 'OpenClaw', 'Grok', 'Hermes', 'Pi', 'MiniMax', 'DeepSeek', 'OhMyPi', 'WorkBuddy']
const AGENT_PATTERN = KNOWN_AGENTS.join('|')
const LEADING_MENTION_RE = new RegExp(`^@(${AGENT_PATTERN}|all)(?:\\s+([\\s\\S]*))?$`, 'i')
const ANY_MENTION_RE = new RegExp(`(?:^|\\s)@(${AGENT_PATTERN}|all)(?=\\s|$|[，。,.!?！？])`, 'gi')
export const PROMPT_CONTEXT_HEADER = '以下是同一项目群聊中各成员的最新回复上下文及只读历史归档索引（仅供参考，请仅执行 <user_task> 中的本轮要求）：'
export const PROMPT_CONTEXT_OPEN = '<group_context>'
export const PROMPT_CONTEXT_CLOSE = '</group_context>'
export const PROMPT_TASK_OPEN = '<user_task>'
export const PROMPT_TASK_CLOSE = '</user_task>'
export const PROMPT_TASK_MARKER = '本轮用户请求：'
export const SILENT_RESUME_PROMPT = '请继续完成刚才中断或未完成的任务，并给出完整结果。'

function extractTaskFromUserBody(raw) {
  let s = String(raw || '').trim()
  const openIdx = s.lastIndexOf(PROMPT_TASK_OPEN)
  if (openIdx !== -1) {
    let inner = s.slice(openIdx + PROMPT_TASK_OPEN.length)
    const closeIdx = inner.indexOf(PROMPT_TASK_CLOSE)
    if (closeIdx !== -1) inner = inner.slice(0, closeIdx)
    s = inner.trim()
  }
  return s.replace(new RegExp(`^(?:@(?:${AGENT_PATTERN}|all)\\s+)+`, 'i'), '').trim()
}

// Inlined context must stay bounded: several CLIs receive the prompt through argv
// (macOS ARG_MAX is 1MB) and huge prompts also waste the target model's context.
export const INLINE_MESSAGE_CHARS = 30000
export const INLINE_TOTAL_CHARS = 60000
const INLINE_MIN_CHARS = 2000

/** Drop inline base64 previews for attachments whose file still exists; the UI loads them on demand. */
export function slimAttachments(raw) {
  if (!raw) return raw || ''
  try {
    const list = JSON.parse(raw)
    if (!Array.isArray(list)) return raw
    return JSON.stringify(list.map(a => (a && a.dataUrl && a.path && existsSync(a.path) ? { ...a, dataUrl: '' } : a)))
  } catch {
    return raw
  }
}

export function capInlineBody(body, limit, archivePath) {
  if (body.length <= limit) return body
  return body.slice(0, limit) + `\n\n…（该回复共 ${body.length} 字，此处仅保留前 ${limit} 字；完整内容见只读归档 ${archivePath}）`
}

function normalizeAgent(name) {
  return KNOWN_AGENTS.find(a => a.toLowerCase() === String(name || '').toLowerCase()) || null
}

export function canonical(dir) {
  const resolved = realpathSync(dir)
  if (!statSync(resolved).isDirectory() || isFilesystemRoot(resolved) || resolved === homedir()) throw Error('请选择具体的项目文件夹')
  return resolved
}

export function route(text) {
  const match = typeof text === 'string' && text.trim().match(/^@(Codex|Claude|Antigravity)\s+([\s\S]+)$/i)
  if (!match || !match[2].trim() || text.length > 32000) throw Error('请以 @Agent 开头，并输入 32000 字符以内的任务')
  return { agent: normalizeAgent(match[1]), task: match[2].trim() }
}

export function routeTargets(text, fallbackAgents) {
  if (typeof text !== 'string' || !text.trim() || text.length > 32000) {
    throw Error('请输入 32000 字符以内的任务')
  }
  let rest = text.trim()
  const agents = []
  let isAll = false
  const addAgent = name => {
    if (name.toLowerCase() === 'all') {
      isAll = true
      for (const k of KNOWN_AGENTS) if (!agents.includes(k)) agents.push(k)
      return
    }
    const a = normalizeAgent(name)
    if (a && !agents.includes(a)) agents.push(a)
  }

  while (true) {
    const m = rest.match(LEADING_MENTION_RE)
    if (!m) break
    addAgent(m[1])
    rest = (m[2] || '').trimStart()
  }

  if (!agents.length) {
    for (const m of rest.replace(/^>.*$/gm, '').matchAll(ANY_MENTION_RE)) {
      addAgent(m[1])
    }
  }

  if (!rest.trim()) throw Error('请输入任务内容')

  if (!agents.length) {
    const list = Array.isArray(fallbackAgents) ? fallbackAgents : [fallbackAgents]
    for (const item of list) {
      if (String(item || '').toLowerCase() === 'all') {
        isAll = true
        for (const k of KNOWN_AGENTS) if (!agents.includes(k)) agents.push(k)
      } else {
        const fb = normalizeAgent(item)
        if (fb && !agents.includes(fb)) agents.push(fb)
      }
    }
    if (!agents.length) throw Error('请选择或 @ 一个 Agent')
  }

  return { agents, task: rest.trim(), isAll }
}

export function summarizeTitle(raw = '') {
  let s = String(raw || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  s = s.replace(/^(?:@[a-z0-9_-]+\s+)+/i, '').trim()
  const leadRe = /^(?:请帮我|帮我|帮忙|麻烦|请你|请|这个任务是要求我们|这个任务要求我们|现在需要你|你帮我|看一下|看看|审核一下|检查一下|分析一下)\s*/i
  while (leadRe.test(s)) {
    const next = s.replace(leadRe, '').trim()
    if (next === s || next.length < 4) break
    s = next
  }
  s = s.replace(/^[，。,:：；;、\-\s]+/, '').trim()
  const firstClause = s.split(/[。！？!?\n]/)[0]?.trim() || s
  const chosen = firstClause.length >= 6 ? firstClause : s
  return (chosen || '新讨论').slice(0, 28)
}

export class Store {
  constructor(file) {
    this.msgTrack = new Map()
    this.db = new DatabaseSync(file)
    this.stmts = new Map()
    // WAL + NORMAL stays crash-safe for the database while avoiding an fsync per streamed delta.
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,dir TEXT UNIQUE NOT NULL,name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,project TEXT REFERENCES projects(id),title TEXT NOT NULL,board_scope TEXT DEFAULT 'shared');
      CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,room TEXT REFERENCES rooms(id),author TEXT,body TEXT,log TEXT,status TEXT,time INTEGER,duration INTEGER DEFAULT 0,attachments TEXT DEFAULT '');
      CREATE INDEX IF NOT EXISTS by_room ON messages(room);
      CREATE TABLE IF NOT EXISTS sessions(room TEXT REFERENCES rooms(id),agent TEXT,native TEXT,PRIMARY KEY(room,agent));
      CREATE TABLE IF NOT EXISTS session_seen(room TEXT NOT NULL,agent TEXT NOT NULL,native TEXT NOT NULL,msg_id TEXT NOT NULL,PRIMARY KEY(room,agent,native,msg_id));
      CREATE TABLE IF NOT EXISTS project_boards(project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,enabled INTEGER DEFAULT 1,updated_at INTEGER DEFAULT 0,distilled_by TEXT DEFAULT '',distilled_at INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS project_board_items(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,room TEXT NOT NULL,category TEXT NOT NULL,content TEXT NOT NULL,source_agent TEXT DEFAULT '',source_msg_id TEXT DEFAULT '',status TEXT DEFAULT 'active',pinned INTEGER DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,scope_room TEXT DEFAULT '');
      CREATE INDEX IF NOT EXISTS by_board_project ON project_board_items(project);
      CREATE TABLE IF NOT EXISTS room_board_meta(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,enabled INTEGER DEFAULT 1,updated_at INTEGER DEFAULT 0,distilled_by TEXT DEFAULT '',distilled_at INTEGER DEFAULT 0);
      UPDATE messages SET status='中断' WHERE status='执行中';`)
    try { this.db.exec('ALTER TABLE messages ADD COLUMN duration INTEGER DEFAULT 0') } catch {}
    try { this.db.exec("ALTER TABLE messages ADD COLUMN attachments TEXT DEFAULT ''") } catch {}
    try { this.db.exec('ALTER TABLE messages ADD COLUMN rev INTEGER DEFAULT 0') } catch {}
    try { this.db.exec('CREATE INDEX IF NOT EXISTS by_room_time ON messages(room, time)') } catch {}
    try { this.db.exec('ALTER TABLE sessions ADD COLUMN last_seen_rowid INTEGER DEFAULT 0') } catch {}
    // Native client session (Codex thread / Claude session / Antigravity cascade) a reply belongs to.
    try { this.db.exec("ALTER TABLE messages ADD COLUMN session TEXT DEFAULT ''") } catch {}
    // Display ordering key (defaults to rowid; bumped when a concurrent reply finishes or needs input).
    try { this.db.exec('ALTER TABLE messages ADD COLUMN sort_key INTEGER') } catch {}
    // Backfill legacy NULL sort_keys and index (room, sort_key) — SQLite implicitly appends rowid —
    // so room reads ordered by (sort_key, rowid) never build temp B-trees on disk.
    this.db.exec(`
      UPDATE messages SET sort_key=rowid WHERE sort_key IS NULL;
      CREATE INDEX IF NOT EXISTS by_room_sort ON messages(room, sort_key);
      CREATE TRIGGER IF NOT EXISTS messages_fill_sort_key
        AFTER INSERT ON messages WHEN NEW.sort_key IS NULL
        BEGIN UPDATE messages SET sort_key = NEW.rowid WHERE rowid = NEW.rowid; END`)
    // Triggering user message id so promoted replies can show a jump-back quote header.
    try { this.db.exec("ALTER TABLE messages ADD COLUMN reply_to TEXT DEFAULT ''") } catch {}
    try { this.db.exec('ALTER TABLE rooms ADD COLUMN title_locked INTEGER DEFAULT 0') } catch {}
    // 0 = derived from the first message, 1 = synced from a native client, 2 = AI-generated summary.
    try { this.db.exec('ALTER TABLE rooms ADD COLUMN title_auto INTEGER DEFAULT 0') } catch {}
    try { this.db.exec("ALTER TABLE rooms ADD COLUMN subdir TEXT DEFAULT ''") } catch {}
    try { this.db.exec("ALTER TABLE rooms ADD COLUMN board_scope TEXT DEFAULT 'shared'") } catch {}
    const roomColumns = new Set(this.all('PRAGMA table_info(rooms)').map(row => row.name))
    if (!roomColumns.has('parent_room')) this.db.exec('ALTER TABLE rooms ADD COLUMN parent_room TEXT')
    if (!roomColumns.has('dm_agent')) this.db.exec('ALTER TABLE rooms ADD COLUMN dm_agent TEXT')
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS direct_room_by_agent ON rooms(parent_room, dm_agent);
      CREATE TABLE IF NOT EXISTS direct_room_background(
        room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, board TEXT NOT NULL)`)
    try { this.db.exec("ALTER TABLE project_board_items ADD COLUMN scope_room TEXT DEFAULT ''") } catch {}
    try { this.db.exec('CREATE INDEX IF NOT EXISTS by_board_scope ON project_board_items(project,scope_room)') } catch {}
    try { this.db.exec('ALTER TABLE projects ADD COLUMN sort_order INTEGER DEFAULT 0') } catch {}
    try { this.db.exec('UPDATE projects SET sort_order=rowid WHERE COALESCE(sort_order,0)=0') } catch {}
    if (this.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_boards'")) this._migrateRoomBoards()
  }

  _migrateRoomBoards() {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const columns = this.all('PRAGMA table_info(room_boards)').map(c => c.name)
      if (!columns.includes('distilled_by')) this.db.exec("ALTER TABLE room_boards ADD COLUMN distilled_by TEXT DEFAULT ''")
      if (!columns.includes('distilled_at')) this.db.exec('ALTER TABLE room_boards ADD COLUMN distilled_at INTEGER DEFAULT 0')
      this.db.exec(`
        INSERT INTO project_boards(project,enabled,updated_at,distilled_by,distilled_at)
        SELECT DISTINCT r.project,
          MIN(b.enabled) OVER (PARTITION BY r.project),
          MAX(b.updated_at) OVER (PARTITION BY r.project),
          FIRST_VALUE(b.distilled_by) OVER (PARTITION BY r.project ORDER BY b.distilled_at DESC,b.room),
          MAX(b.distilled_at) OVER (PARTITION BY r.project)
        FROM room_boards b JOIN rooms r ON r.id=b.room;
        INSERT INTO project_board_items(id,project,room,category,content,source_agent,source_msg_id,status,pinned,created_at,updated_at)
        SELECT i.id,r.project,i.room,i.category,i.content,i.source_agent,i.source_msg_id,i.status,i.pinned,i.created_at,i.updated_at
        FROM board_items i JOIN rooms r ON r.id=i.room;
        DROP TABLE board_items;
        DROP TABLE room_boards;`)
      // A resumed session should receive the newly merged board on its next turn.
      this.run('UPDATE project_boards SET updated_at=MAX(updated_at, ?)', Date.now())
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    for (const {room} of this.all('SELECT MIN(room) AS room FROM project_board_items GROUP BY project')) {
      this._syncBoardFiles(room)
    }
  }

  stmt(sql) {
    let st = this.stmts.get(sql)
    if (!st) {
      st = this.db.prepare(sql)
      if (this.stmts.size > 300) this.stmts.clear()
      this.stmts.set(sql, st)
    }
    return st
  }
  all(sql, ...a) { return this.stmt(sql).all(...a) }
  get(sql, ...a) { return this.stmt(sql).get(...a) }
  run(sql, ...a) { return this.stmt(sql).run(...a) }

  project(dir) {
    dir = canonical(dir)
    const old = this.get('SELECT id FROM projects WHERE dir=?', dir)
    if (old) return old.id
    const id = randomUUID()
    const nextOrder = (Number(this.get('SELECT COALESCE(MAX(sort_order), 0) AS m FROM projects')?.m) || 0) + 1
    this.run('INSERT INTO projects(id,dir,name,sort_order) VALUES(?,?,?,?)', id, dir, path.basename(dir), nextOrder)
    this.room(id)
    return id
  }

  reorderProjects(ids = []) {
    if (!Array.isArray(ids) || !ids.length) return
    const existing = this.all('SELECT id FROM projects ORDER BY COALESCE(sort_order,0) ASC, rowid ASC').map(r => r.id)
    const existingSet = new Set(existing)
    const ordered = []
    const seen = new Set()
    for (const raw of ids) {
      const id = String(raw || '')
      if (existingSet.has(id) && !seen.has(id)) {
        seen.add(id)
        ordered.push(id)
      }
    }
    for (const id of existing) {
      if (!seen.has(id)) ordered.push(id)
    }
    this.db.exec('BEGIN')
    try {
      const stmt = this.db.prepare('UPDATE projects SET sort_order=? WHERE id=?')
      ordered.forEach((id, idx) => stmt.run(idx + 1, id))
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  room(project, boardScope = 'shared') {
    const scope = boardScope === 'own' ? 'own' : 'shared'
    const empty = this.get(
      `SELECT r.id FROM rooms r WHERE r.project=? AND r.title='新讨论' AND COALESCE(r.board_scope,'shared')=?
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.room=r.id) ORDER BY r.rowid DESC LIMIT 1`,
      project, scope
    )
    if (empty) {
      if (scope === 'own') this._ensureRoomBoardMeta(empty.id)
      return empty.id
    }
    const id = randomUUID()
    this.run('INSERT INTO rooms(id,project,title,title_locked,board_scope) VALUES(?,?,?,0,?)', id, project, '新讨论', scope)
    if (scope === 'own') this._ensureRoomBoardMeta(id)
    return id
  }

  latestExchange(room) {
    this.flushRoom(room)
    const question = this.get("SELECT id, COALESCE(sort_key, rowid) AS sk, body FROM messages WHERE room=? AND author='我' ORDER BY sort_key DESC, rowid DESC LIMIT 1", room)
    if (!question) return ''
    const reply = this.get(`SELECT author,substr(body,1,1201) AS body,status FROM messages
      WHERE room=? AND (reply_to=? OR sort_key>?) AND author!='我' AND body!='' ORDER BY sort_key DESC, rowid DESC LIMIT 1`, room, question.id, question.sk)
    const clip = (s, max) => s.length > max ? s.slice(0, max) + '…' : s
    const parts = ['我：' + clip(extractTaskFromUserBody(question.body), 500)]
    if (reply) parts.push(reply.author + (reply.status === '执行中' ? '（执行中）' : '') + '：' + clip(reply.body, 1200))
    return parts.join('\n\n')
  }

  directRoom(parentId, name) {
    const agent = normalizeAgent(name)
    const parent = this.get('SELECT project FROM rooms WHERE id=? AND parent_room IS NULL', parentId)
    if (!parent || !agent) throw Error('请选择主讨论和有效 Agent')
    const existing = this.get('SELECT id FROM rooms WHERE parent_room=? AND dm_agent=?', parentId, agent)
    if (existing) return existing.id
    const id = randomUUID()
    this.db.exec('BEGIN')
    try {
      this.run(`INSERT INTO rooms(id,project,title,title_locked,parent_room,dm_agent,board_scope)
        VALUES(?,?,?,1,?,?,'own')`, id, parent.project, '私聊 · ' + agent, parentId, agent)
      this.refreshDirectBackground(id)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    return id
  }

  refreshDirectBackground(id) {
    const parent = this.get('SELECT parent_room FROM rooms WHERE id=?', id)?.parent_room
    if (!parent) throw Error('请选择私聊')
    const source = this.getBoard(parent)
    const board = { ...source, room: id, updatedAt: Date.now(), snapshotId: randomUUID(), projectItems: [],
      items: source.enabled ? source.items.filter(item => item.status === 'active') : [] }
    this.run('INSERT OR REPLACE INTO direct_room_background(room,board) VALUES(?,?)', id, JSON.stringify(board))
    return board
  }

  renameProject(id, name) {
    const clean = String(name || '').trim().slice(0, 60)
    if (!clean) throw Error('项目名称不能为空')
    this.run('UPDATE projects SET name=? WHERE id=?', clean, id)
  }

  renameRoom(id, title) {
    const clean = String(title || '').trim().slice(0, 60)
    if (!clean) throw Error('讨论标题不能为空')
    this.run('UPDATE rooms SET title=?, title_locked=1 WHERE id=?', clean, id)
  }

  setRoomSubdir(id, rawSubdir = '') {
    const row = this.get('SELECT p.dir FROM projects p JOIN rooms r ON p.id=r.project WHERE r.id=?', id)
    if (!row?.dir) throw Error('未找到对应讨论')
    const raw = String(rawSubdir || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!raw || raw === '.') {
      this.run("UPDATE rooms SET subdir='' WHERE id=?", id)
      return ''
    }
    const root = realpathSync(row.dir)
    const target = path.resolve(root, raw)
    if (!existsSync(target) || !statSync(target).isDirectory()) throw Error('所选子目录不存在')
    const realTarget = realpathSync(target)
    const rel = path.relative(root, realTarget)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw Error('只能选择当前项目下的子文件夹')
    const norm = rel ? rel.split(path.sep).join('/') : ''
    this.run('UPDATE rooms SET subdir=? WHERE id=?', norm, id)
    return norm
  }

  roomDir(id) {
    const row = this.get("SELECT p.dir, COALESCE((SELECT subdir FROM rooms WHERE id=r.parent_room),r.subdir,'') AS subdir FROM projects p JOIN rooms r ON p.id=r.project WHERE r.id=?", id)
    if (!row?.dir) return ''
    const sub = String(row.subdir || '').trim()
    if (!sub) return row.dir
    const target = path.resolve(row.dir, sub)
    try {
      const root = realpathSync(row.dir)
      const realTarget = realpathSync(target)
      const rel = path.relative(root, realTarget)
      if (!rel.startsWith('..') && !path.isAbsolute(rel) && statSync(realTarget).isDirectory()) {
        return realTarget
      }
    } catch {}
    return row.dir
  }

  autoTitleRoom(id, title, source = 1) {
    const clean = String(title || '').trim().slice(0, 60)
    if (!clean) return false
    const row = this.get('SELECT title, title_locked, COALESCE(title_auto,0) AS title_auto FROM rooms WHERE id=?', id)
    if (!row || row.title_locked) return false
    const level = Math.max(Number(row.title_auto) || 0, source)
    if (row.title === clean) {
      if (level !== row.title_auto) this.run('UPDATE rooms SET title_auto=? WHERE id=?', level, id)
      return false
    }
    this.run('UPDATE rooms SET title=?, title_auto=? WHERE id=?', clean, level, id)
    return true
  }

  roomTitleState(id) {
    return this.get('SELECT r.title, COALESCE(r.title_locked,0) AS title_locked, COALESCE(r.title_auto,0) AS title_auto, p.dir, p.name FROM rooms r JOIN projects p ON p.id=r.project WHERE r.id=?', id) || null
  }

  importRoom(projectId, { agent, nativeId, sessionKey = agent, title, shared = false, turns = [] }) {
    const proj = this.get('SELECT id, dir FROM projects WHERE id=?', projectId)
    if (!proj) throw Error('未找到对应项目')
    const roomId = randomUUID()
    const cleanTitle = String(title || '').trim().slice(0, 60) || `导入自 ${agent}`
    const now = Date.now()
    this.db.exec('BEGIN')
    try {
      // Imported sessions already carry the native client's title; don't regenerate it.
      this.run('INSERT INTO rooms(id,project,title,title_locked,title_auto) VALUES(?,?,?,0,?)', roomId, projectId, cleanTitle, String(title || '').trim() ? 1 : 0)
      const insertedIds = []
      let nextSortKey = this._nextSortKey(roomId)
      let lastUserId = ''
      for (let i = 0; i < turns.length; i++) {
        const t = turns[i]
        const text = String(t?.text || '').trim()
        if (!text) continue
        const msgId = randomUUID()
        const author = t.role === 'user' ? '我' : agent
        const body = t.role === 'user' && nativeId ? `@${agent} ${text}` : text
        const log = t.role === 'user' ? '' : shared ? '从分享链接导入' : `导入自 ${agent} 客户端\n`
        const ts = Number(t.time) || (now + i)
        const replyTo = t.role === 'user' ? '' : lastUserId
        if (t.role === 'user') lastUserId = msgId
        this.run(
          'INSERT INTO messages(id,room,author,body,log,status,time,duration,attachments,session,sort_key,reply_to) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          msgId, roomId, author, body, log, '完成', ts, 0, '', t.role === 'user' ? '' : String(nativeId || ''), nextSortKey++, replyTo
        )
        insertedIds.push(msgId)
      }
      if (nativeId) {
        this.run(
          `INSERT INTO sessions(room,agent,native,last_seen_rowid) VALUES(?,?,?,0)
           ON CONFLICT(room,agent) DO UPDATE SET native=excluded.native`,
          roomId, sessionKey, nativeId
        )
        const stmt = this.db.prepare('INSERT OR IGNORE INTO session_seen(room,agent,native,msg_id) VALUES(?,?,?,?)')
        for (const mid of insertedIds) stmt.run(roomId, sessionKey, nativeId, mid)
      }
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    this.syncArchive(roomId)
    return roomId
  }

  tree() {
    return {
      projects: this.all('SELECT * FROM projects ORDER BY COALESCE(sort_order, 0) ASC, rowid ASC'),
      rooms: this.all(`
        SELECT r.*,
               (SELECT MAX(m.time) FROM messages m WHERE m.room = r.id) AS last_time,
               (SELECT m.author FROM messages m WHERE m.room = r.id AND m.author != '我' ORDER BY m.sort_key DESC, m.rowid DESC LIMIT 1) AS last_agent
        FROM rooms r
        ORDER BY r.rowid DESC
      `),
      sessions: this.all('SELECT room, agent, native FROM sessions')
    }
  }

  _nextSortKey(room) {
    const roomMax = this.get('SELECT MAX(sort_key) AS m FROM messages WHERE room=?', room)
    const globalMax = this.get('SELECT MAX(rowid) AS m FROM messages')
    return Math.max(Number(roomMax?.m) || 0, Number(globalMax?.m) || 0) + 1
  }

  /**
   * Promote a message to the bottom of its room when an unrelated later message has intervened.
   * Sibling replies sharing the same `reply_to` do not trigger unnecessary reordering.
   */
  bumpMessageToBottom(id) {
    if (!id) return false
    const row = this.get("SELECT room, COALESCE(sort_key, rowid) AS sk, COALESCE(reply_to, '') AS reply_to FROM messages WHERE id=?", id)
    if (!row?.room) return false
    const hasLaterUnrelated = row.reply_to
      ? this.get(
          "SELECT 1 FROM messages WHERE room=? AND sort_key > ? AND COALESCE(reply_to, '') != ? LIMIT 1",
          row.room, row.sk, row.reply_to
        )
      : this.get(
          'SELECT 1 FROM messages WHERE room=? AND sort_key > ? LIMIT 1',
          row.room, row.sk
        )
    if (!hasLaterUnrelated) return false
    const nextKey = this._nextSortKey(row.room)
    this.run('UPDATE messages SET sort_key=?, rev=COALESCE(rev,0)+1 WHERE id=?', nextKey, id)
    return true
  }

  /**
   * Pick the message row to re-attach an in-flight desktop watcher to after restart.
   * Prefer the latest message from `agent` if its session matches `cascadeId` or is unset
   * (earlier turns did not stamp `messages.session` when reusing a cascade); only fall back
   * to an older `session = cascadeId` row when the latest message belongs to another cascade.
   */
  findLiveAttachMessage(roomId, agent, cascadeId) {
    const latest = this.get(
      "SELECT id, status, COALESCE(session, '') AS session FROM messages WHERE room=? AND author=? ORDER BY sort_key DESC, rowid DESC LIMIT 1",
      roomId, agent
    )
    if (latest && (!latest.session || latest.session === cascadeId)) {
      return latest.status === '已停止' ? null : latest
    }
    if (cascadeId) {
      const bySession = this.get(
        "SELECT id, status, COALESCE(session, '') AS session FROM messages WHERE room=? AND author=? AND session=? ORDER BY sort_key DESC, rowid DESC LIMIT 1",
        roomId, agent, cascadeId
      )
      if (bySession) return bySession.status === '已停止' ? null : bySession
    }
    return null
  }

  messages(room) {
    this.flushRoom(room)
    return this.all('SELECT * FROM messages WHERE room=? ORDER BY sort_key ASC, rowid ASC', room)
  }

  /** Lightweight projection for context archive / external sync without multi-MB attachment blobs. */
  messagesForArchive(room) {
    this.flushRoom(room)
    return this.all('SELECT id, room, author, body, log, status, time, duration, session, reply_to FROM messages WHERE room=? ORDER BY sort_key ASC, rowid ASC', room)
  }

  /**
   * Incremental read for the UI: `known` maps message id -> signature the renderer
   * already has. Only new/changed rows are returned (with attachment previews slimmed),
   * using the lightweight `rev` counter so SQLite never scans body/log/attachment overflow pages.
   */
  messagesDelta(room, known = {}) {
    this.flushRoom(room)
    const sigs = this.all(
      `SELECT id, status || ':' || COALESCE(duration,0) || ':' || COALESCE(rev,0) || ':' ||
              COALESCE(session,'') || ':' || COALESCE(sort_key, rowid) AS sig
       FROM messages WHERE room=? ORDER BY sort_key ASC, rowid ASC`,
      room
    )
    const changedIds = sigs.filter(r => known?.[r.id] !== r.sig).map(r => r.id)
    const sigById = new Map(sigs.map(r => [r.id, r.sig]))
    const rows = []
    for (const id of changedIds) {
      const row = this.get('SELECT * FROM messages WHERE id=?', id)
      if (row) rows.push({ ...row, attachments: slimAttachments(row.attachments), sig: sigById.get(id) })
    }
    return { ids: sigs.map(r => r.id), rows }
  }

  syncArchive(room) {
    const project = this.get('SELECT p.dir, r.dm_agent FROM projects p JOIN rooms r ON p.id=r.project WHERE r.id=?', room)
    if (!project || project.dm_agent) return new Map()
    const allMsgs = this.messagesForArchive(room)
    const board = this.getBoard(room)
    return syncRoomArchive(project.dir, room, allMsgs, board)
  }

  _ensureRoomBoardMeta(room) {
    if (!room) return
    this.run(
      `INSERT INTO room_board_meta(room,enabled,updated_at) VALUES(?,1,0)
       ON CONFLICT(room) DO NOTHING`,
      room
    )
  }

  _boardProject(room) {
    const row = this.get('SELECT project FROM rooms WHERE id=?', room)
    if (!row) throw Error('讨论不存在')
    return row.project
  }

  /** A room either follows the project-wide board or keeps its own new consensus. */
  _roomBoardScope(room) {
    const row = this.get('SELECT board_scope FROM rooms WHERE id=?', room)
    return row?.board_scope === 'own' ? 'own' : 'shared'
  }

  _syncBoardFiles(room, syncAllShared = false) {
    const board = this.getBoard(room)
    const project = this.get('SELECT dir FROM projects WHERE id=?', board.project)
    if (!project?.dir) return board
    if (syncAllShared || board.scope === 'shared') {
      const sharedRooms = this.all("SELECT id FROM rooms WHERE project=? AND COALESCE(board_scope,'shared')='shared'", board.project).map(r => r.id)
      const targetSet = new Set([room, ...sharedRooms])
      for (const id of targetSet) {
        syncRoomBoardFile(project.dir, id, id === room ? board : this.getBoard(id))
      }
    } else {
      syncRoomBoardFile(project.dir, room, board)
    }
    return board
  }

  getBoard(room) {
    const snapshot = this.get('SELECT board FROM direct_room_background WHERE room=?', room)
    if (snapshot) return JSON.parse(snapshot.board)
    const row = this.get('SELECT project, board_scope FROM rooms WHERE id=?', room)
    const project = row?.project || ''
    const scope = row?.board_scope === 'own' ? 'own' : 'shared'
    const roomMeta = this.get('SELECT enabled,updated_at,distilled_by,distilled_at FROM room_board_meta WHERE room=?', room)
    const projMeta = this.get('SELECT enabled,updated_at,distilled_by,distilled_at FROM project_boards WHERE project=?', project)
    const meta = scope === 'own' ? roomMeta : (projMeta || roomMeta)
    const mapRow = r => ({
      id: r.id,
      room: r.room,
      scope: r.scope_room ? 'room' : 'project',
      category: r.category,
      content: r.content,
      source_agent: r.source_agent,
      source_msg_id: r.source_msg_id,
      status: r.status,
      pinned: Boolean(r.pinned),
      created_at: Number(r.created_at) || 0,
      updated_at: Number(r.updated_at) || 0
    })
    const items = (scope === 'own'
      ? this.all(
          `SELECT id, room, scope_room, category, content, source_agent, source_msg_id, status, pinned, created_at, updated_at
           FROM project_board_items WHERE project=? AND scope_room=?
           ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, pinned DESC, created_at ASC, id ASC`,
          project, room
        )
      : this.all(
          `SELECT id, room, scope_room, category, content, source_agent, source_msg_id, status, pinned, created_at, updated_at
           FROM project_board_items WHERE project=? AND (scope_room='' OR scope_room=?)
           ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, CASE WHEN scope_room='' THEN 1 ELSE 0 END, pinned DESC, created_at ASC, id ASC`,
          project, room
        )
    ).map(mapRow)
    const projectItems = scope === 'own'
      ? this.all(
          `SELECT id, room, scope_room, category, content, source_agent, source_msg_id, status, pinned, created_at, updated_at
           FROM project_board_items WHERE project=? AND scope_room='' AND status!='resolved'
           ORDER BY pinned DESC, created_at ASC, id ASC`,
          project
        ).map(mapRow)
      : []
    const updatedAt = Math.max(Number(roomMeta?.updated_at) || 0, scope === 'shared' ? (Number(projMeta?.updated_at) || 0) : 0)
    const distilledAt = Math.max(Number(roomMeta?.distilled_at) || 0, scope === 'shared' ? (Number(projMeta?.distilled_at) || 0) : 0)
    const distilledBy = (Number(roomMeta?.distilled_at) || 0) >= (Number(projMeta?.distilled_at) || 0)
      ? String(roomMeta?.distilled_by || projMeta?.distilled_by || '')
      : String(projMeta?.distilled_by || roomMeta?.distilled_by || '')
    return {
      room, project, scope,
      enabled: meta ? Boolean(meta.enabled) : true,
      updatedAt,
      distilledBy,
      distilledAt,
      projectItemCount: projectItems.length,
      projectItems,
      items
    }
  }

  _touchBoard(project, enabled = null, room = '', scope = 'shared') {
    const now = Date.now()
    if (scope === 'own') {
      if (!room) throw Error('讨论 ID 不能为空')
      this._ensureRoomBoardMeta(room)
      if (enabled === null) {
        this.run('UPDATE room_board_meta SET updated_at=? WHERE room=?', now, room)
      } else {
        this.run('UPDATE room_board_meta SET enabled=?, updated_at=? WHERE room=?', enabled ? 1 : 0, now, room)
      }
      return now
    }
    if (enabled === null) {
      this.run(
        `INSERT INTO project_boards(project,enabled,updated_at) VALUES(?,1,?)
         ON CONFLICT(project) DO UPDATE SET updated_at=excluded.updated_at`,
        project, now
      )
    } else {
      this.run(
        `INSERT INTO project_boards(project,enabled,updated_at) VALUES(?,?,?)
         ON CONFLICT(project) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`,
        project, enabled ? 1 : 0, now
      )
    }
    return now
  }

  setBoardEnabled(room, enabled) {
    const project = this._boardProject(room)
    const scope = this._roomBoardScope(room)
    this._touchBoard(project, Boolean(enabled), room, scope)
    return this._syncBoardFiles(room)
  }

  /** Switch a room between the project-wide board and its own new-consensus board. */
  setBoardScope(room, scope) {
    const project = this._boardProject(room)
    const next = scope === 'own' ? 'own' : 'shared'
    this.run('UPDATE rooms SET board_scope=? WHERE id=?', next, room)
    this._touchBoard(project, null, room, next)
    return this._syncBoardFiles(room)
  }

  /** Copy active project consensus items (all or selected IDs) into a room's own consensus. */
  importProjectBoard(room, itemIds = null) {
    const project = this._boardProject(room)
    const idFilter = Array.isArray(itemIds) && itemIds.length ? new Set(itemIds.map(String)) : null
    if (!idFilter && this._roomBoardScope(room) !== 'own') throw Error('当前讨论使用的是项目共享共识，无需导入')
    const norm = value => String(value || '').toLowerCase().replace(/[\s，。,.!?！？:：\-]+/g, '')
    const existing = new Set(
      this.all(
        "SELECT category, content FROM project_board_items WHERE project=? AND scope_room=? AND status!='resolved'",
        project, room
      ).map(x => `${x.category}:${norm(x.content)}`)
    )
    const source = this.all(
      `SELECT id, room, category, content, source_agent, source_msg_id, pinned
       FROM project_board_items
       WHERE project=? AND scope_room='' AND status!='resolved'
       ORDER BY created_at ASC, id ASC`,
      project
    ).filter(row => !idFilter || idFilter.has(row.id))
    const now = Date.now()
    let addedCount = 0
    this.db.exec('BEGIN')
    try {
      for (const row of source) {
        const key = `${row.category}:${norm(row.content)}`
        if (existing.has(key)) continue
        existing.add(key)
        this.run(
          `INSERT INTO project_board_items(id,project,room,category,content,source_agent,source_msg_id,status,pinned,created_at,updated_at,scope_room)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          randomUUID(), project, row.room, row.category, row.content, String(row.source_agent || ''),
          String(row.source_msg_id || ''), 'active', row.pinned ? 1 : 0, now + addedCount, now + addedCount, room
        )
        addedCount++
      }
      this._touchBoard(project, null, room, 'own')
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return { board: this._syncBoardFiles(room), addedCount }
  }

  addBoardItem(room, { category = 'decision', content = '', source_agent = '', source_msg_id = '', pinned = true, scope = '' } = {}) {
    const project = this._boardProject(room)
    const roomScope = this._roomBoardScope(room)
    const itemScope = scope === 'room' ? 'room' : (scope === 'project' ? 'project' : (roomScope === 'own' ? 'room' : 'project'))
    const scopeRoom = itemScope === 'room' ? room : ''
    const clean = cleanBoardContent(content)
    if (!clean) throw Error('共识条目内容不能为空')
    const cat = normalizeBoardCategory(category)
    const id = randomUUID()
    const now = Date.now()
    this.run(
      `INSERT INTO project_board_items(id,project,room,category,content,source_agent,source_msg_id,status,pinned,created_at,updated_at,scope_room)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, project, room, cat, clean, String(source_agent || '').slice(0, 32), String(source_msg_id || '').slice(0, 64), 'active', pinned ? 1 : 0, now, now, scopeRoom
    )
    this._touchBoard(project, null, room, itemScope === 'room' ? 'own' : 'shared')
    const board = this._syncBoardFiles(room, itemScope === 'project')
    return { item: board.items.find(x => x.id === id) || board.projectItems?.find(x => x.id === id) || null, board }
  }

  updateBoardItem(room, itemId, patch = {}) {
    const project = this._boardProject(room)
    const cur = this.get(
      "SELECT * FROM project_board_items WHERE id=? AND project=? AND (scope_room='' OR scope_room=?)",
      itemId, project, room
    )
    if (!cur) throw Error('未找到该共识条目')
    const nextCategory = patch.category != null ? normalizeBoardCategory(patch.category) : cur.category
    const nextContent = patch.content != null
      ? cleanBoardContent(patch.content)
      : cur.content
    if (!nextContent) throw Error('共识条目内容不能为空')
    const nextStatus = patch.status === 'resolved' ? 'resolved' : (patch.status === 'active' ? 'active' : cur.status)
    const nextPinned = typeof patch.pinned === 'boolean' ? (patch.pinned ? 1 : 0) : cur.pinned
    const nextScopeRoom = patch.scope === 'room' ? room : (patch.scope === 'project' ? '' : cur.scope_room)
    const now = Date.now()
    this.run(
      'UPDATE project_board_items SET category=?, content=?, status=?, pinned=?, scope_room=?, updated_at=? WHERE id=? AND project=?',
      nextCategory, nextContent, nextStatus, nextPinned, nextScopeRoom, now, itemId, project
    )
    const touchedProject = cur.scope_room === '' || nextScopeRoom === ''
    this._touchBoard(project, null, room, nextScopeRoom ? 'own' : 'shared')
    if (touchedProject && nextScopeRoom) this._touchBoard(project, null, room, 'shared')
    const board = this._syncBoardFiles(room, touchedProject)
    return { item: board.items.find(x => x.id === itemId) || board.projectItems?.find(x => x.id === itemId) || null, board }
  }

  removeBoardItem(room, itemId) {
    const project = this._boardProject(room)
    const cur = this.get(
      "SELECT scope_room FROM project_board_items WHERE id=? AND project=? AND (scope_room='' OR scope_room=?)",
      itemId, project, room
    )
    if (!cur) return this.getBoard(room)
    this.run('DELETE FROM project_board_items WHERE id=? AND project=?', itemId, project)
    const wasProject = cur.scope_room === ''
    this._touchBoard(project, null, room, wasProject ? 'shared' : 'own')
    return this._syncBoardFiles(room, wasProject)
  }

  applyDistilledBoard(room, incoming = [], distilledBy = '') {
    const project = this._boardProject(room)
    const scope = this._roomBoardScope(room)
    const scopeClause = scope === 'own' ? 'scope_room=?' : "scope_room=''"
    const scopeParams = scope === 'own' ? [room] : []
    const now = Date.now()
    const retained = this.all(
      `SELECT category, content FROM project_board_items WHERE project=? AND ${scopeClause} AND (pinned=1 OR room<>?) AND status!='resolved'`,
      project, ...scopeParams, room
    )
    const norm = s => String(s || '').toLowerCase().replace(/[\s，。,.!?！？:：\-]+/g, '')
    const retainedKeys = new Set(retained.map(x => `${x.category}:${norm(x.content)}`))

    let addedCount = 0
    this.db.exec('BEGIN')
    try {
      // Preserve every human-pinned item and resolved archive; replace only prior AI-distilled active entries.
      this.run(`DELETE FROM project_board_items WHERE project=? AND ${scopeClause} AND room=? AND pinned=0 AND status='active'`, project, ...scopeParams, room)
      for (const row of incoming) {
        if (!row) continue
        const cat = normalizeBoardCategory(row.category)
        const content = String(row.content || '').replace(/\s+/g, ' ').trim().slice(0, BOARD_DISTILLED_MAX)
        if (!content) continue
        const key = `${cat}:${norm(content)}`
        if (retainedKeys.has(key)) continue
        retainedKeys.add(key)
        this.run(
          `INSERT INTO project_board_items(id,project,room,category,content,source_agent,source_msg_id,status,pinned,created_at,updated_at,scope_room)
           VALUES(?,?,?,?,?,?,?,?,0,?,?,?)`,
          randomUUID(), project, room, cat, content, String(row.source_agent || '').slice(0, 32), '', 'active', now + addedCount, now + addedCount, scope === 'own' ? room : ''
        )
        addedCount++
      }
      this._touchBoard(project, null, room, scope)
      if (scope === 'own') {
        this._ensureRoomBoardMeta(room)
        this.run('UPDATE room_board_meta SET distilled_by=?, distilled_at=? WHERE room=?', String(distilledBy || '').slice(0, 80), now, room)
      } else {
        this.run('UPDATE project_boards SET distilled_by=?, distilled_at=? WHERE project=?', String(distilledBy || '').slice(0, 80), now, project)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return { board: this._syncBoardFiles(room), addedCount }
  }

  _roomFactsInput(room) {
    const dir = this.roomDir(room)
    if (!dir) return null
    const recent = this.all(
      "SELECT id, author, log FROM messages WHERE room=? AND author!='我' AND status!='执行中' ORDER BY sort_key DESC, rowid DESC LIMIT 12",
      room
    ).reverse()
    return { dir, recent }
  }

  getRoomFacts(room) {
    const input = this._roomFactsInput(room)
    if (!input) return { git: { isRepo: false, branch: '', files: [], totalChanged: 0 }, agentActivity: [] }
    return collectWorkspaceFacts(input.dir, input.recent)
  }

  /** Non-blocking variant for IPC/UI: git runs in child processes and is cached/coalesced per project. */
  async getRoomFactsAsync(room) {
    const input = this._roomFactsInput(room)
    if (!input) return { git: { isRepo: false, branch: '', files: [], totalChanged: 0 }, agentActivity: [] }
    return collectWorkspaceFactsAsync(input.dir, input.recent)
  }

  remove(kind, id) {
    if (kind !== 'project' && kind !== 'room') throw Error('无效的删除目标')
    this.flushAll()
    const rooms = kind === 'project'
      ? this.all('SELECT r.id, r.project, p.dir FROM rooms r JOIN projects p ON p.id=r.project WHERE r.project=?', id)
      : this.all('SELECT r.id, r.project, p.dir FROM rooms r JOIN projects p ON p.id=r.project WHERE r.id=? OR r.parent_room=?', id, id)
    this.db.exec('BEGIN')
    try {
      for (const room of rooms) {
        if (this.get("SELECT 1 FROM messages WHERE room=? AND status='执行中'", room.id)) {
          throw Error('请先停止正在执行的任务')
        }
        this.run('DELETE FROM session_seen WHERE room=?', room.id)
        this.run('DELETE FROM sessions WHERE room=?', room.id)
        this.run('DELETE FROM messages WHERE room=?', room.id)
        this.run('DELETE FROM room_board_meta WHERE room=?', room.id)
        this.run('DELETE FROM project_board_items WHERE scope_room=?', room.id)
        this.run('DELETE FROM rooms WHERE id=?', room.id)
      }
      if (kind === 'project') this.run('DELETE FROM projects WHERE id=?', id)
      else if (rooms.length && !this.get('SELECT 1 FROM rooms WHERE project=?', rooms[0].project)) this.room(rooms[0].project)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    for (const room of rooms) {
      removeRoomArchive(room.dir, room.id)
    }
  }

  buildAgentPrompt(room, agent, task, session = '', sessionKey = agent, archiveMap = null, options = {}) {
    if (options.direct && !(agent === 'Antigravity' && /^\s*\/compact(?:\s|$)/i.test(task))) {
      const board = options.board
      // These CLI adapters start fresh on each invocation even if they emit a session ID.
      const resumable = !['Hermes', 'Pi', 'OhMyPi', 'MiniMax'].includes(agent)
      const resumed = resumable && Boolean(session)
      const receipt = 'direct-board:' + (board.snapshotId || board.updatedAt)
      const shared = options.contextMode !== 'isolated'
      const delivered = resumed && shared && this.get(
        'SELECT 1 FROM session_seen WHERE room=? AND agent=? AND native=? AND msg_id=?', room, sessionKey, session, receipt)
      const include = shared && !delivered
      const items = include && board.enabled ? board.items : []
      const background = items.length ? formatBoardPromptBlock({ ...board, items })
        : include && resumed ? '更新后的主讨论共识快照为空。' : ''
      const history = resumed ? [] : this.all(
        "SELECT author,body FROM messages WHERE room=? AND status!='执行中' AND body!='' ORDER BY sort_key DESC, rowid DESC LIMIT 16", room
      ).reverse()
      const transcript = history.map(m => m.author + '：' + m.body).join('\n\n').slice(-18000)
      const context = [background, transcript && '[本私聊最近记录]\n' + transcript].filter(Boolean).join('\n\n')
      const prompt = (context ? PROMPT_CONTEXT_OPEN + '\n' + context + '\n' + PROMPT_CONTEXT_CLOSE + '\n\n' : '') +
        PROMPT_TASK_OPEN + '\n' + task + '\n' + PROMPT_TASK_CLOSE
      return { prompt, sentMsgIds: include && resumable ? [receipt] : [], contextMeta: { count: history.length, authors: [], boardCount: items.length,
        mode: 'direct', detail: '独立私聊会话' } }
    }
    if (agent === 'Antigravity' && /^\s*\/compact(?:\s|$)/i.test(task)) {
      return {
        prompt: String(task || '').trim(),
        sentMsgIds: [],
        contextMeta: { count: 0, authors: [], omitted: 0, archivedTotal: archiveMap?.size || 0, mode: session ? 'smart' : 'cold', detail: '' }
      }
    }
    const contextMode = options?.contextMode === 'isolated' ? 'isolated' : 'shared'
    if (contextMode === 'isolated') {
      return {
        prompt: `${PROMPT_TASK_OPEN}\n${task}\n${PROMPT_TASK_CLOSE}`,
        sentMsgIds: [],
        contextMeta: {
          count: 0,
          unreadTotal: 0,
          authors: [],
          inlinedAuthors: [],
          inlinedAuthor: '',
          userPromptCount: 0,
          boardCount: 0,
          hasFacts: false,
          omitted: 0,
          archivedTotal: archiveMap?.size || 0,
          mode: 'isolated',
          detail: '独立盲测模式：本轮未向该 Agent 注入其他成员回复、共识黑板或工作区快照，避免思路串味。'
        }
      }
    }

    const seenIds = session
      ? new Set(
          this.all(
            'SELECT msg_id FROM session_seen WHERE room=? AND agent=? AND native=?',
            room, sessionKey, session
          ).map(r => r.msg_id)
        )
      : new Set()

    // Fetch all valid non-running, non-empty messages from other authors in display/completion order
    const rows = this.all(
      "SELECT rowid,id,author,body,log FROM messages WHERE room=? AND (author!=? OR log='从分享链接导入') AND status!='执行中' AND length(trim(body))>0 ORDER BY sort_key ASC, rowid ASC",
      room, agent
    )

    const unseen = rows.filter(m => !seenIds.has(m.id))
    const board = options?.board ?? this.getBoard(room)
    const activeBoardItems = board?.enabled !== false ? (board?.items || []).filter(it => it && it.status !== 'resolved') : []
    const lastSelfRow = session
      ? this.get("SELECT MAX(time) AS t FROM messages WHERE room=? AND author=? AND status!='执行中'", room, agent)
      : null
    const boardChangedSinceSelf = !session || (Number(board?.updatedAt) || 0) > (Number(lastSelfRow?.t) || 0)
    const shouldIncludeBoard = activeBoardItems.length > 0 && (unseen.length > 0 || boardChangedSinceSelf)
    const boardBlock = shouldIncludeBoard ? formatBoardPromptBlock(board) : ''

    if (!unseen.length && !boardBlock) {
      return {
        prompt: `${PROMPT_TASK_OPEN}\n${task}\n${PROMPT_TASK_CLOSE}`,
        sentMsgIds: [],
        contextMeta: {
          count: 0,
          authors: [],
          userPromptCount: 0,
          boardCount: 0,
          hasFacts: false,
          omitted: 0,
          archivedTotal: archiveMap?.size || 0,
          mode: session ? 'smart' : 'cold',
          detail: ''
        }
      }
    }

    const lastByAgent = new Map()
    for (const m of unseen) {
      if (m.author !== '我') lastByAgent.set(m.author, m)
    }
    const inlined = unseen.length === 0
      ? []
      : lastByAgent.size > 0
        ? unseen.filter(m => lastByAgent.get(m.author)?.id === m.id)
        : [unseen[unseen.length - 1]]
    const inlinedIds = new Set(inlined.map(m => m.id))

    // Preserve unread user instructions/constraints when other agents replied in between,
    // so downstream agents never see an answer without the user's question & constraints.
    const unseenUserPrompts = []
    if (lastByAgent.size > 0) {
      const seenUserTexts = new Set()
      let userBudget = 6000
      const rawUsers = unseen.filter(m => m.author === '我' && !inlinedIds.has(m.id)).slice(-6)
      for (const um of rawUsers) {
        const cleanTask = extractTaskFromUserBody(um.body)
        if (!cleanTask || cleanTask === SILENT_RESUME_PROMPT) continue
        const dedup = cleanTask.replace(/\s+/g, ' ')
        if (seenUserTexts.has(dedup)) continue
        seenUserTexts.add(dedup)
        const clipped = cleanTask.length > 1500 ? cleanTask.slice(0, 1500) + '…' : cleanTask
        if (clipped.length > userBudget && unseenUserPrompts.length > 0) break
        userBudget -= clipped.length
        unseenUserPrompts.push({ id: um.id, text: clipped })
      }
    }
    const includedUserIds = new Set(unseenUserPrompts.map(u => u.id))
    const earlierUnseen = unseen.filter(m => !inlinedIds.has(m.id) && !includedUserIds.has(m.id))
    const relDir = roomArchiveRelDir(room)
    const totalArchived = archiveMap?.size || 0

    const blocks = []
    if (boardBlock) blocks.push(boardBlock)

    // Objective workspace ground-truth facts (git working tree + unread agent file/cmd steps)
    let factsBlock = ''
    if (unseen.length > 0 || shouldIncludeBoard) {
      const projectDir = options?.projectDir || this.get('SELECT p.dir FROM projects p JOIN rooms r ON p.id=r.project WHERE r.id=?', room)?.dir || ''
      const facts = collectWorkspaceFacts(projectDir, unseen, options?.gitFacts || null)
      factsBlock = formatWorkspaceFactsBlock(facts)
      if (factsBlock) blocks.push(factsBlock)
    }

    if (unseenUserPrompts.length > 0) {
      blocks.push(
        '[期间用户的指令与约束（请务必一并遵循）]\n' +
        unseenUserPrompts.map((u, idx) => `${idx + 1}. ${u.text}`).join('\n')
      )
    }

    let inlineBudget = INLINE_TOTAL_CHARS
    for (const m of inlined) {
      const meta = archiveMap?.get(m.id)
      const body = capInlineBody(String(m.body || '').trim(), Math.min(INLINE_MESSAGE_CHARS, Math.max(INLINE_MIN_CHARS, inlineBudget)), meta?.relPath || `${relDir}/index.md`)
      inlineBudget -= body.length
      let block = `[${m.author}]:\n${body}`
      if (meta?.traceRelPath) {
        block += `\n\n（该回复的完整工具/命令执行轨迹：${meta.traceRelPath}）`
      }
      blocks.push(block)
    }

    if (totalArchived > 0 && unseen.length > 0) {
      const archiveLines = [
        `[只读历史归档（禁止修改）] 完整目录：${relDir}/index.md（共 ${totalArchived} 条记录）`,
        '如需查阅更早对话、其他成员完整回复或工具执行轨迹，请直接读取 index.md 或对应文件。'
      ]
      if (earlierUnseen.length > 0) {
        const listed = earlierUnseen.slice(-8)
        if (earlierUnseen.length > listed.length) {
          archiveLines.push(`- （另有更早 ${earlierUnseen.length - listed.length} 条未读记录见 index.md）`)
        }
        for (const m of listed) {
          const meta = archiveMap?.get(m.id)
          if (meta) {
            const traceSuffix = meta.traceRelPath ? ` | 轨迹: ${meta.traceRelPath}` : ''
            archiveLines.push(`- [未读] ${m.author} (${meta.bodyLen}字): ${meta.relPath}${traceSuffix}`)
          }
        }
      }
      blocks.push(archiveLines.join('\n'))
    }

    const prompt = `${PROMPT_CONTEXT_HEADER}\n${PROMPT_CONTEXT_OPEN}\n${blocks.join('\n\n---\n\n')}\n${PROMPT_CONTEXT_CLOSE}\n\n${PROMPT_TASK_OPEN}\n${task}\n${PROMPT_TASK_CLOSE}`
    const authors = [...new Set(unseen.map(m => m.author))]
    const inlinedAuthors = inlined.map(m => m.author)
    const detailLines = []
    if (boardBlock) {
      detailLines.push(`共识黑板：注入 ${activeBoardItems.length} 条活跃共识（硬约束 / 决策 / 待办 / 产出）`)
    }
    if (factsBlock) {
      detailLines.push('客观事实快照：已附带最新代码变更与命令执行结果')
    }
    if (unseenUserPrompts.length > 0) {
      detailLines.push(`用户指令：补全 ${unseenUserPrompts.length} 条未读用户要求，避免遗漏中途约束`)
    }
    for (const m of inlined) {
      const body = String(m.body || '').trim()
      const meta = archiveMap?.get(m.id)
      detailLines.push(`内联最新：[${m.author}] (${body.length} 字)：${body.replace(/\s+/g, ' ').slice(0, 120)}${body.length > 120 ? '…' : ''}`)
      if (meta?.traceRelPath) detailLines.push(`轨迹文件：[${m.author}] ${meta.traceRelPath}`)
    }
    if (earlierUnseen.length > 0) {
      detailLines.push(`其余 ${earlierUnseen.length} 条未读已提供只读文件路径索引`)
    }
    if (totalArchived > 0 && unseen.length > 0) {
      detailLines.push(`归档目录：${relDir}/index.md（共 ${totalArchived} 条，只读）`)
    }

    return {
      prompt,
      sentMsgIds: unseen.map(m => m.id),
      contextMeta: {
        count: inlined.length,
        unreadTotal: unseen.length,
        authors,
        inlinedAuthors,
        inlinedAuthor: inlinedAuthors.filter(a => a !== '我').join('、') || inlinedAuthors[0] || '',
        userPromptCount: unseenUserPrompts.length,
        boardCount: boardBlock ? activeBoardItems.length : 0,
        hasFacts: Boolean(factsBlock),
        omitted: earlierUnseen.length,
        archivedTotal: totalArchived,
        mode: session ? 'smart' : 'cold',
        detail: detailLines.join('\n')
      }
    }
  }

  startBatch(room, text, fallbackAgents, explicitAgents, savedImages = [], sessionKeys = {}, freshAgents = null, options = {}) {
    const project = this.get('SELECT p.dir, p.name, r.dm_agent FROM projects p JOIN rooms r ON p.id=r.project WHERE r.id=?', room)
    const directAgent = project?.dm_agent
    if (directAgent && (typeof text !== 'string' || !text.trim() || text.length > 32000)) throw Error('请输入 32000 字符以内的任务')
    const parsed = directAgent ? { agents: [directAgent], task: text.trim(), isAll: false } : routeTargets(text, fallbackAgents)
    const agents = Array.isArray(explicitAgents) && explicitAgents.length ? explicitAgents : parsed.agents
    if (directAgent && (agents.length !== 1 || agents[0] !== directAgent)) throw Error('私聊仅可发送给 ' + directAgent)
    const task = parsed.task
    if (!project || canonical(project.dir) !== project.dir) throw Error('项目目录已变化，请重新选择')
    const workDir = this.roomDir(room) || project.dir
    const hasMention = new RegExp(`(?:^|\\s)@(?:${AGENT_PATTERN}|all)(?=\\s|$|[，。,.!?！？])`, 'i').test(text)
    const prefix = parsed.isAll ? '@all' : '@' + agents.join(' @')
    const displayText = !directAgent && hasMention ? text.trim() : prefix + ' ' + task
    const attJson = savedImages.length
      ? JSON.stringify(savedImages.map(i => ({ path: i.path, name: i.name, dataUrl: i.path ? '' : (i.preview || ''), mimeType: i.mimeType || '', isImage: i.isImage !== false })))
      : ''
    const now = Date.now()
    const runs = []

    const board = this.getBoard(room)
    const archiveMap = project.dm_agent ? new Map() : syncRoomArchive(project.dir, room, this.messagesForArchive(room), board)
    const freshSet = freshAgents instanceof Set ? freshAgents : new Set(Array.isArray(freshAgents) ? freshAgents : [])
    const promptOpts = { direct: Boolean(project.dm_agent), contextMode: options?.contextMode || 'shared', projectDir: workDir, board, gitFacts: options?.gitFacts || null }

    const agentPrompts = new Map()
    for (const agent of agents) {
      const sKey = sessionKeys[agent] || agent
      const isFresh = freshSet.has(agent)
      const binding = isFresh ? null : this.get('SELECT native FROM sessions WHERE room=? AND agent=?', room, sKey)
      const session = binding?.native || ''
      const built = this.buildAgentPrompt(room, agent, task, session, sKey, archiveMap, promptOpts)
      const historyBuilt = agent === 'Antigravity' && session ? this.buildAgentPrompt(room, agent, task, '', sKey, archiveMap, promptOpts) : undefined
      agentPrompts.set(agent, {
        session: session || undefined,
        prompt: built.prompt,
        sentMsgIds: built.sentMsgIds,
        contextMeta: built.contextMeta,
        historyPrompt: historyBuilt?.prompt
      })
    }

    this.db.exec('BEGIN')
    try {
      const hasMessages = this.get('SELECT 1 FROM messages WHERE room=? LIMIT 1', room)
      if (!hasMessages) this.run('UPDATE rooms SET title=? WHERE id=? AND COALESCE(title_locked,0)=0', summarizeTitle(task), room)
      let nextSortKey = this._nextSortKey(room)
      const userMsgId = randomUUID()
      const userInsert = this.run('INSERT INTO messages(id,room,author,body,log,status,time,duration,attachments,sort_key,reply_to) VALUES(?,?,?,?,?,?,?,?,?,?,?)', userMsgId, room, '我', displayText, '', '完成', now, 0, attJson, nextSortKey++, '')
      const seenRowid = Number(userInsert.lastInsertRowid) || 0
      const roomMeta = this.get('SELECT title, COALESCE(title_locked, 0) AS title_locked FROM rooms WHERE id=?', room)
      const title = roomMeta?.title || ''
      const titleLocked = Boolean(roomMeta?.title_locked)
      for (let i = 0; i < agents.length; i++) {
        const agent = agents[i]
        const id = randomUUID()
        const { session, prompt, historyPrompt, contextMeta, sentMsgIds } = agentPrompts.get(agent)
        const initLog = buildContextMetaLog(contextMeta)
        this.run('INSERT INTO messages(id,room,author,body,log,status,time,duration,attachments,sort_key,reply_to) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, room, agent, '', initLog, '执行中', now + i + 1, 0, '', nextSortKey++, userMsgId)
        runs.push({
          id,
          agent,
          session,
          cwd: workDir,
          projectName: project.name,
          prompt,
          historyPrompt,
          title,
          titleLocked,
          sessionKey: sessionKeys[agent] || agent,
          seenRowid,
          deliveredIds: [...sentMsgIds, userMsgId]
        })
      }
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }

    return runs
  }

  /**
   * Starts a silent resume turn for stopped agents without inserting a "continue" user message bubble.
   * For Codex with an existing native session and no unread room messages, `resume: true` signals
   * an empty-input `turn/start` (`turnTrigger: 'resume_interrupted_task'`), matching Codex Desktop.
   * If an agent was stopped before receiving a native session ID, it replays the last user task instead.
   */
  startResume(room, explicitAgents, sessionKeys = {}, freshAgents = null, options = {}) {
    const agents = [...new Set((Array.isArray(explicitAgents) ? explicitAgents : [explicitAgents]).map(normalizeAgent).filter(Boolean))]
    if (!agents.length) throw Error('未指定可继续的 Agent')
    const project = this.get('SELECT p.dir, p.name, r.dm_agent FROM projects p JOIN rooms r ON p.id=r.project WHERE r.id=?', room)
    const direct = project?.dm_agent
    if (direct && (agents.length !== 1 || agents[0] !== direct)) throw Error('私聊仅可继续 ' + direct)
    if (!project || canonical(project.dir) !== project.dir) throw Error('项目目录已变化，请重新选择')
    const workDir = this.roomDir(room) || project.dir

    const now = Date.now()
    const runs = []
    const allMessages = this.messagesForArchive(room)
    const board = this.getBoard(room)
    const archiveMap = project.dm_agent ? new Map() : syncRoomArchive(project.dir, room, allMessages, board)
    const freshSet = freshAgents instanceof Set ? freshAgents : new Set(Array.isArray(freshAgents) ? freshAgents : [])
    const promptOpts = { direct: Boolean(project.dm_agent), contextMode: options?.contextMode || 'shared', projectDir: workDir, board, gitFacts: options?.gitFacts || null }

    const lastUserRow = this.get("SELECT id, rowid, body FROM messages WHERE room=? AND author='我' ORDER BY sort_key DESC, rowid DESC LIMIT 1", room)
    const fallbackTask = extractTaskFromUserBody(lastUserRow?.body || '') || SILENT_RESUME_PROMPT
    const seenRowid = Number(lastUserRow?.rowid) || 0

    const agentPrompts = new Map()
    for (const agent of agents) {
      const sKey = sessionKeys[agent] || agent
      const isFresh = freshSet.has(agent)
      const binding = isFresh ? null : this.get('SELECT native FROM sessions WHERE room=? AND agent=?', room, sKey)
      const session = binding?.native || ''
      const task = session ? SILENT_RESUME_PROMPT : fallbackTask
      const built = this.buildAgentPrompt(room, agent, task, session, sKey, archiveMap, promptOpts)
      const historyBuilt = agent === 'Antigravity' && session ? this.buildAgentPrompt(room, agent, task, '', sKey, archiveMap, promptOpts) : undefined
      agentPrompts.set(agent, {
        session: session || undefined,
        prompt: built.prompt,
        sentMsgIds: built.sentMsgIds,
        contextMeta: built.contextMeta,
        historyPrompt: historyBuilt?.prompt,
        resume: Boolean(session && built.sentMsgIds.length === 0 && !built.contextMeta?.boardCount)
      })
    }

    this.db.exec('BEGIN')
    try {
      const roomMeta = this.get('SELECT title, COALESCE(title_locked, 0) AS title_locked FROM rooms WHERE id=?', room)
      const title = roomMeta?.title || ''
      const titleLocked = Boolean(roomMeta?.title_locked)
      let nextSortKey = this._nextSortKey(room)
      const replyTo = lastUserRow?.id || ''
      for (let i = 0; i < agents.length; i++) {
        const agent = agents[i]
        const id = randomUUID()
        const { session, prompt, historyPrompt, contextMeta, sentMsgIds, resume } = agentPrompts.get(agent)
        const initLog = buildContextMetaLog(contextMeta)
        this.run('INSERT INTO messages(id,room,author,body,log,status,time,duration,attachments,sort_key,reply_to) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, room, agent, '', initLog, '执行中', now + i + 1, 0, '', nextSortKey++, replyTo)
        runs.push({
          id,
          agent,
          session,
          cwd: workDir,
          projectName: project.name,
          prompt,
          historyPrompt,
          resume,
          title,
          titleLocked,
          sessionKey: sessionKeys[agent] || agent,
          seenRowid,
          deliveredIds: [...sentMsgIds]
        })
      }
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }

    return runs
  }

  start(room, text) {
    const { agent } = route(text)
    return this.startBatch(room, text, agent)[0]
  }

  markDelivered(room, sessionKey, msgIds = []) {
    if (!msgIds?.length) return
    const binding = this.get('SELECT native FROM sessions WHERE room=? AND agent=?', room, sessionKey)
    if (!binding?.native) return
    const stmt = this.db.prepare('INSERT OR IGNORE INTO session_seen(room,agent,native,msg_id) VALUES(?,?,?,?)')
    for (const mid of msgIds) {
      if (mid) stmt.run(room, sessionKey, binding.native, mid)
    }
  }

  markSeen(room, sessionKey, maxRowid) {
    if (!maxRowid) return
    this.run(
      'UPDATE sessions SET last_seen_rowid = MAX(COALESCE(last_seen_rowid, 0), ?) WHERE room=? AND agent=?',
      maxRowid, room, sessionKey
    )
  }

  _getMsgTrack(id, room = '') {
    let track = this.msgTrack.get(id)
    if (!track) {
      const row = this.get('SELECT room, body, length(log) AS logLen FROM messages WHERE id=?', id)
      const body = row?.body || ''
      track = {
        room: room || row?.room || '',
        bodyLen: body.length,
        tail: body.slice(-2),
        logLen: Number(row?.logLen || 0),
        hadStepSinceText: false,
        seenStepIds: new Set(),
        pendingBody: '',
        pendingLog: '',
        flushTimer: null
      }
      this.msgTrack.set(id, track)
    } else if (room && !track.room) {
      track.room = room
    }
    return track
  }

  _scheduleFlush(id) {
    const track = this.msgTrack.get(id)
    if (!track || track.flushTimer) return
    track.flushTimer = setTimeout(() => {
      track.flushTimer = null
      try { this.flushMessage(id) } catch {}
    }, 150)
    track.flushTimer.unref?.()
  }

  flushMessage(id) {
    const track = this.msgTrack.get(id)
    if (!track) return
    if (track.flushTimer) {
      clearTimeout(track.flushTimer)
      track.flushTimer = null
    }
    const bodyChunk = track.pendingBody
    const logChunk = track.pendingLog
    if (!bodyChunk && !logChunk) return
    track.pendingBody = ''
    track.pendingLog = ''
    const META_PREFIXES = ['模型 · ', '请求思考强度 · ', '思考强度 · ', '上下文 · ', '提供商 · ', '渠道 · ']
    const LOG_MAX = 524288
    if (logChunk && track.logLen > LOG_MAX) {
      const cur = (this.get('SELECT log FROM messages WHERE id=?', id)?.log || '') + logChunk
      const isMetaLine = l => {
        if (META_PREFIXES.some(p => l.startsWith(p))) return true
        if (l.startsWith('::step::')) {
          try {
            const t = String(JSON.parse(l.slice(8))?.title || '')
            return META_PREFIXES.some(p => t.startsWith(p))
          } catch {}
        }
        return false
      }
      const allLines = cur.split('\n').filter(Boolean)
      const metaLines = []
      const bodyLines = []
      for (const l of allLines) (isMetaLine(l) ? metaLines : bodyLines).push(l)
      const metaBlock = metaLines.length ? metaLines.join('\n') + '\n' : ''
      // Trim well below the cap so the next lines do not trigger another full rewrite.
      const budget = Math.max(4096, Math.floor(LOG_MAX * 0.7) - metaBlock.length)
      const kept = []
      let used = 0
      for (let i = bodyLines.length - 1; i >= 0; i--) {
        const entry = bodyLines[i]
        if (used + entry.length + 1 > budget && kept.length > 0) break
        kept.push(entry)
        used += entry.length + 1
      }
      kept.reverse()
      const trimmed = metaBlock + (kept.length ? kept.join('\n') + '\n' : '')
      if (bodyChunk) {
        this.run('UPDATE messages SET body=body||?, log=?, rev=COALESCE(rev,0)+1 WHERE id=?', bodyChunk, trimmed, id)
      } else {
        this.run('UPDATE messages SET log=?, rev=COALESCE(rev,0)+1 WHERE id=?', trimmed, id)
      }
      track.logLen = trimmed.length
      return
    }
    if (bodyChunk && logChunk) {
      this.run('UPDATE messages SET body=body||?, log=log||?, rev=COALESCE(rev,0)+1 WHERE id=?', bodyChunk, logChunk, id)
    } else if (bodyChunk) {
      this.run('UPDATE messages SET body=body||?, rev=COALESCE(rev,0)+1 WHERE id=?', bodyChunk, id)
    } else {
      this.run('UPDATE messages SET log=log||?, rev=COALESCE(rev,0)+1 WHERE id=?', logChunk, id)
    }
  }

  flushRoom(room) {
    for (const [id, track] of this.msgTrack.entries()) {
      if ((!room || !track.room || track.room === room) && (track.pendingBody || track.pendingLog)) {
        this.flushMessage(id)
      }
    }
  }

  flushAll() {
    for (const id of [...this.msgTrack.keys()]) {
      this.flushMessage(id)
    }
  }

  record(id, room, agent, type, value) {
    if (type === 'session') {
      this.flushMessage(id)
      this.run(
        `INSERT INTO sessions(room,agent,native,last_seen_rowid) VALUES(?,?,?,0)
         ON CONFLICT(room,agent) DO UPDATE SET
           last_seen_rowid = CASE WHEN native = excluded.native THEN last_seen_rowid ELSE 0 END,
           native = excluded.native`,
        room, agent, value
      )
      if (id && value) this.run('UPDATE messages SET session=?, rev=COALESCE(rev,0)+1 WHERE id=?', String(value), id)
      return
    }
    if (!value) return
    const FLUSH_BYTES = 16384
    if (type === 'text') {
      const track = this._getMsgTrack(id, room)
      let chunk = String(value)
      if (track.hadStepSinceText && chunk.trim()) {
        if (track.bodyLen > 0 && !chunk.startsWith('\n')) {
          if (track.tail === '\n\n') {
            // already paragraph-separated
          } else if (track.tail.endsWith('\n')) {
            chunk = '\n' + chunk
          } else {
            chunk = '\n\n' + chunk
          }
        }
        track.hadStepSinceText = false
      }
      track.bodyLen += chunk.length
      track.tail = (track.tail + chunk).slice(-2)
      track.pendingBody += chunk
      if (track.pendingBody.length + track.pendingLog.length >= FLUSH_BYTES) this.flushMessage(id)
      else this._scheduleFlush(id)
      return
    }
    if (type === 'log') {
      const META_PREFIXES = ['模型 · ', '请求思考强度 · ', '思考强度 · ', '上下文 · ', '提供商 · ', '渠道 · ']
      const LOG_MAX = 524288
      const track = this._getMsgTrack(id, room)
      let logVal = String(value)
      if (logVal.startsWith('::step::')) {
        try {
          const step = JSON.parse(logVal.slice(8))
          const title = String(step?.title || '')
          const isMeta = step?.kind === 'plan' || META_PREFIXES.some(p => title.startsWith(p))
          if (step && !isMeta) {
            const stepId = typeof step.id === 'string' ? step.id : ''
            const isNewStep = !stepId || !track.seenStepIds.has(stepId)
            const isSubagent = Boolean(step.subagent) || title.startsWith('[子代理]')
            if (isNewStep) {
              if (stepId) track.seenStepIds.add(stepId)
              if (typeof step.offset !== 'number') step.offset = track.bodyLen
              // Concurrent subagent steps arrive asynchronously while the main agent is streaming text;
              // never force a paragraph break into the main agent's live token stream.
              if (track.bodyLen > 0 && !isSubagent) track.hadStepSinceText = true
              logVal = '::step::' + JSON.stringify(step)
            }
          }
        } catch {}
      }
      const line = logVal + '\n'
      track.pendingLog += line
      track.logLen += line.length
      if (track.logLen > LOG_MAX || track.pendingBody.length + track.pendingLog.length >= FLUSH_BYTES) {
        this.flushMessage(id)
      } else {
        this._scheduleFlush(id)
      }
    }
  }

  listSessions(room) {
    return this.all('SELECT agent, native FROM sessions WHERE room=?', room)
  }

  insertSyncedMessage(room, author, body, log = '', time = Date.now(), session = '') {
    const id = randomUUID()
    const nextSortKey = this._nextSortKey(room)
    this.run(
      'INSERT INTO messages(id,room,author,body,log,status,time,duration,attachments,session,sort_key,reply_to) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      id, room, author, body, log ? log + '\n' : '', '完成', time, 0, '', author === '我' ? '' : String(session || ''), nextSortKey, ''
    )
    this.syncArchive(room)
    return id
  }

  updateSyncedMessage(room, id, body, time) {
    if (!id || !body) return false
    this.flushMessage(id)
    if (Number.isFinite(time) && time > 0) {
      this.run('UPDATE messages SET body=?, time=MAX(COALESCE(time, 0), ?), rev=COALESCE(rev,0)+1 WHERE id=?', body, time, id)
    } else {
      this.run('UPDATE messages SET body=?, rev=COALESCE(rev,0)+1 WHERE id=?', body, id)
    }
    // The body grew (late callback / finished commentary): agents that already read the old text
    // must receive it again, otherwise the new part never reaches them.
    this.run('DELETE FROM session_seen WHERE msg_id=?', id)
    if (room) this.syncArchive(room)
    return true
  }

  setStatus(id, status) {
    this.flushMessage(id)
    this.run('UPDATE messages SET status=?, rev=COALESCE(rev,0)+1 WHERE id=?', status, id)
  }

  finish(id, status, { promote = true } = {}) {
    this.flushMessage(id)
    this.msgTrack.delete(id)
    const row = this.get('SELECT room, time FROM messages WHERE id=?', id)
    const duration = row?.time ? Math.max(0, Date.now() - row.time) : 0
    this.run('UPDATE messages SET status=?, duration=?, rev=COALESCE(rev,0)+1 WHERE id=?', status, duration, id)
    if (promote && (status === '完成' || status === '失败')) {
      this.bumpMessageToBottom(id)
    }
    if (row?.room) this.syncArchive(row.room)
  }
}
