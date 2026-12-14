import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Folder, FolderPlus, FolderOpen, MessageSquare, Plus, Square, Search, Pin,
  PanelLeft, Compass, Copy, Check, CornerDownRight, CornerUpLeft, ArrowDown,
  RotateCcw, Sparkles, ChevronRight, ChevronDown, ChevronUp, X, Hash, Users, FileText, UserPlus, ExternalLink, Sun, Moon, Pencil, Eye, FolderSearch, Image as ImageIcon, Terminal, MessageCircleQuestion
} from 'lucide-react'
import { Theme, Button } from '@radix-ui/themes'
import '@radix-ui/themes/styles.css'
import '@fontsource-variable/google-sans-code'
import '@fontsource-variable/google-sans-code/wght-italic.css'
import '@fontsource/ma-shan-zheng'
import { DeleteButton } from './Controls'
import { ModelEffortPicker, Settings, type ModelOption, type ClientInfo, type CCSwitchSummary } from './Preferences'
import { AgentIcon } from './AgentIcon'
import { RoomMembersPicker, TargetSelector } from './RoomMembers'
import { ALL_AGENTS, CORE_AGENTS, AGENT_CLASS, agentColor, finishedAgentsByRoom, runKey, agentShort, agentMatchesQuery, type Agent } from './agentMeta'
import { MarkdownView, CodeBlock } from './MarkdownView'
import { buildMentionTools } from './mentions'
import type { QuotaResult } from './VolcQuota'
import { FileDrawer, type FileEntry, type GitStatusResult, type PreviewResult } from './FileDrawer'
import { FilePreviewPanel } from './FilePreviewPanel'
import { ImageLightbox, copyImageToClipboard, loadLocalImage, type LightboxImageItem } from './ImageLightbox'
import { ImportSessionModal, type ExternalSessionItem } from './ImportSessionModal'
import { OverlayScrollbar, ScrollArea } from './OverlayScrollbar'
import { ExecutionTimeline, InlineStepGroup, PlanChecklistCard, TurnChangedFilesBar, ProjectDirContext, buildTimelineSegments, formatDuration, parseStepsWithMeta, stripCodexDirectives } from './ExecutionTimeline'
import { DiscussionTabs } from './DiscussionTabs'
import { ChatHeader } from './ChatHeader'
import { Tip } from './Tip'
import { AgentQuota } from './AgentQuota'
import { ContextInline } from './ContextMeter'
import {
  parseHiddenQuotaProviders,
  QUOTA_HIDDEN_STORAGE_KEY,
  setQuotaProviderVisible,
  type ClaudeQuotaConfigStatus,
  type ContextUsage,
  type ProviderQuota,
  type QuotaProvider
} from './usageFormat'
import { ComposerToolbar, type AccessMode } from './ComposerToolbar'
import { findResumableTargets, resolveComposerButtonMode, shouldStopOnEscape } from './composerAction'
import { collectPendingInteractions } from './steps'
import { isRunQuiet, resolveRunStatus, type RunProgress } from './runStatus'
import { ApprovalDock } from './ApprovalDock'
import { SelectionQuotePopover } from './SelectionQuotePopover'
import {
  appendQuotedToDraft,
  composeMessageWithQuotes,
  groupUserBubbleBlocks,
  normalizeQuoteText,
  parseStandaloneQuoteBlock,
  parseUserBubbleBlocks,
  quotePreviewLine,
  type ComposerQuoteItem,
  type UserInlinePart
} from './quoteNotes'
import { findRoomMessageMatches } from './searchTools'
import { RoomFindBar } from './RoomFindBar'
import { SidebarRoomList } from './SidebarRoomList'
import { QuickJumpModal } from './QuickJumpModal'
import { RoomBoardPanel, type BoardCategory, type BoardItem, type DistillEngineOption, type DistillPref, type RoomBoard, type RoomFacts } from './RoomBoardPanel'
import { formatCompactTimeAgo } from './diffTools'
import { cleanError } from './errors'
import { loadJson } from './storage'
import { useAgentPrefs, resolveConfiguredModel, type AgentPrefs } from './useAgentPrefs'
import { useSendQueue, type QueuedMessage } from './useSendQueue'
import { SendQueueBar } from './SendQueueBar'
import { TypewriterTitle, isAutoTitle } from './TypewriterTitle'
import { UpdateModal, type AppUpdateInfo, type AppUpdateProgress, type UpdatePhase } from './UpdateModal'
import { NewRoomConsensusDialog } from './NewRoomConsensusDialog'
import { applyTypography, loadTypography, saveTypography, type TypographyPrefs } from './typography'
import { detectPromotedBottomReply, findDetachedReplyTarget, type ReplyTargetInfo } from './messageOrder'
import './tokens.css'
import './style.css'
import { writeClipboardText } from './clipboard'

type Project = { id: string; name: string; dir: string; sort_order?: number }
type Room = { parent_room?: string | null; dm_agent?: Agent | null; id: string; project: string; title: string; subdir?: string; title_locked?: number; title_auto?: number; last_time?: number; last_agent?: string }
type Msg = { id: string; author: string; body: string; log: string; status: string; time: number; duration?: number; attachments?: string; session?: string; reply_to?: string }
type ImageDraft = { id: string; name: string; dataUrl: string; isImage: boolean }
type RunningJob = { room: string; agent: Agent; startedAt?: number; lastActivityAt?: number; progress?: RunProgress }
const FACTS_MIN_INTERVAL_MS = 1500
const isJobQuiet = (j: RunningJob, now: number) => isRunQuiet(j.lastActivityAt, j.startedAt, now)
type BgTask = { id: string; title: string }
type SessionBinding = { room: string; agent: string; native?: string }
type Tree = { projects: Project[]; rooms: Room[]; agents: Record<Agent, boolean>; running?: RunningJob[]; sessions?: SessionBinding[]; bgTasks?: Record<string, BgTask[]>; needsInput?: { room: string; agent: Agent; title?: string }[] }
type SkillEntry = { id: string; name: string; description: string; source: string; path: string; kind?: 'slash' | 'skill' }
declare global {
  interface Window {
    hive: {
      tree(): Promise<Tree>
      messages(id: string): Promise<Msg[]>
      messagesDelta(id: string, known: Record<string, string>): Promise<{ ids: string[]; rows: (Msg & { sig: string })[] }>
      syncRoom(id: string): Promise<number>
      add(): Promise<string | null>
      room(id: string, boardScope?: 'shared' | 'own'): Promise<string>
      directRoom(parent: string, agent: Agent, withExchange: boolean): Promise<{ id: string; exchange: string }>
      refreshDirectBackground(id: string): Promise<RoomBoard>
      renameProject(id: string, name: string): Promise<void>
      reorderProjects(ids: string[]): Promise<void>
      listSubdirs(projectId: string): Promise<string[]>
      setRoomSubdir(roomId: string, subdir: string): Promise<string>
      renameRoom(id: string, title: string): Promise<void>
      externalSessions(projectId: string): Promise<ExternalSessionItem[]>
      searchCodexSessions(projectId: string, query: string): Promise<ExternalSessionItem[]>
      importSharedChat(projectId: string, url: string): Promise<string>
      importSession(projectId: string, item: ExternalSessionItem): Promise<string>
      volcQuota(): Promise<QuotaResult>
      volcLogin(): Promise<QuotaResult>
      agentQuota(force: boolean, provider: ProviderQuota['provider']): Promise<ProviderQuota>
      agentQuotaCached(): Promise<ProviderQuota[]>
      getClaudeQuotaConfig(): Promise<ClaudeQuotaConfigStatus>
      setClaudeQuotaConfig(cfg: { baseUrl: string; username: string; password?: string }): Promise<{ config: ClaudeQuotaConfigStatus; quota: ProviderQuota }>
      clearClaudeQuotaConfig(): Promise<{ config: ClaudeQuotaConfigStatus; quota: ProviderQuota }>
      contextUsage(roomId: string): Promise<Record<string, ContextUsage>>
      clients(): Promise<ClientInfo[]>
      ccSwitch(): Promise<CCSwitchSummary>
      files(roomId: string, relDir?: string): Promise<FileEntry[]>
      gitStatus(roomId: string): Promise<GitStatusResult>
      fileDiff(roomId: string, filePath: string): Promise<{ hasDiff: boolean; isUntracked: boolean; rawDiff: string }>
      boardGet(roomId: string): Promise<RoomBoard>
      boardSetScope(roomId: string, scope: 'shared' | 'own'): Promise<RoomBoard>
      boardImportProject(roomId: string, itemIds?: string[]): Promise<{ board: RoomBoard; addedCount: number }>
      boardSetEnabled(roomId: string, enabled: boolean): Promise<RoomBoard>
      boardAddItem(roomId: string, item: { category: BoardCategory; content: string; source_agent?: string; source_msg_id?: string; pinned?: boolean; scope?: 'room' | 'project' }): Promise<{ item: BoardItem | null; board: RoomBoard }>
      boardUpdateItem(roomId: string, itemId: string, patch: Partial<Pick<BoardItem, 'content' | 'category' | 'status' | 'pinned' | 'scope'>>): Promise<{ item: BoardItem | null; board: RoomBoard }>
      boardRemoveItem(roomId: string, itemId: string): Promise<RoomBoard>
      boardDistill(roomId: string, opts?: { agent?: string; model?: string; modelLabel?: string }): Promise<{ board: RoomBoard; engine: string; model?: string; distilledBy?: string; addedCount: number }>
      roomFacts(roomId: string): Promise<RoomFacts>
      previewFile(roomId: string, filePath: string): Promise<PreviewResult | { kind: 'directory'; path: string }>
      agentSkills(roomId?: string): Promise<Record<Agent, SkillEntry[]>>
      updates(): Promise<ClientInfo[]>
      upgrade(agent: string): Promise<void>
      appVersion(): Promise<string>
      checkAppUpdate(): Promise<AppUpdateInfo>
      downloadAppUpdate(): Promise<{ version: string; ready: boolean }>
      installAppUpdate(): Promise<{ version: string; installing: boolean }>
      appUpdateState(): Promise<{ phase: UpdatePhase; ready: boolean; version: string; supported: boolean }>
      onAppUpdateProgress(fn: (progress: AppUpdateProgress) => void): () => void
      onUpgrade(fn: (row: ClientInfo) => void): () => void
      cachedModels(agent: Agent): Promise<{ list: ModelOption[]; reference: boolean }>
      models(agent: Agent): Promise<ModelOption[]>
      remove(kind: string, id: string): Promise<Pick<Tree, 'rooms' | 'projects'>>
      send(id: string, text: string, write: boolean, modelOrPrefs: string | AgentPrefs, effort: string, targetAgents?: Agent | Agent[] | 'all', images?: { name: string; dataUrl: string }[], options?: { directAccess?: AccessMode; contextMode?: 'shared' | 'isolated' }): Promise<void>
      resume(id: string, write: boolean, modelOrPrefs: string | AgentPrefs, effort: string, targetAgents: Agent | Agent[], options?: { directAccess?: AccessMode; contextMode?: 'shared' | 'isolated' }): Promise<void>
      stop(id: string, agent?: Agent): Promise<void>
      openExternal(url: string): Promise<void>
      openPath(filePath: string, roomId?: string): Promise<boolean>
      copyImage(pngDataUrl: string): Promise<boolean>
      copyText(text: string): Promise<boolean>
      revealPath(filePath: string, roomId?: string): Promise<boolean>
      resolvePath(filePath: string, roomId?: string): Promise<string>
      respondInteraction(req: { cascadeId: string; trajectoryId?: string; stepIndex: number; payload: Record<string, unknown> }): Promise<boolean>
      focusAntigravity(): Promise<boolean>
      setTheme(mode: 'light' | 'dark' | 'system'): Promise<boolean>
      getProxyConfig(): Promise<{ mode: 'system' | 'custom' | 'off'; url: string; effectiveProxy: string; systemProxy: string }>
      setProxyConfig(cfg: { mode: 'system' | 'custom' | 'off'; url?: string }): Promise<{ mode: 'system' | 'custom' | 'off'; url: string; effectiveProxy: string; systemProxy: string }>
      listen(fn: (scope?: { tree?: boolean; allMessages?: boolean; messageRooms?: string[]; allContext?: boolean; contextRooms?: string[]; board?: boolean }) => void): () => void
      platform?: string
    }
  }
}

const api = window.hive
const hostPlatform = api.platform || 'darwin'
const isWin = hostPlatform === 'win32'
const isMac = hostPlatform === 'darwin'
const modKeyLabel = isMac ? '⌘' : 'Ctrl+'
document.documentElement.dataset.platform = hostPlatform
const allAgents: Agent[] = ALL_AGENTS
const coreAgents: Agent[] = CORE_AGENTS
const agentClass: Record<Agent, string> = AGENT_CLASS
/** Each agent's own accent (non-core agents used to borrow one of three core colors). */
const agentTint = (a: string) => ({ '--agent-color': agentColor(a) } as React.CSSProperties)
const { MENTION_SPLIT_RE, LEADING_MENTIONS_RE, parseMentionedAgents, replaceDraftRecipients } = buildMentionTools<Agent>(ALL_AGENTS)

const STARTER_PROMPTS = [
  { title: '梳理项目结构', desc: '快速理解目录职责与核心模块', text: '帮我梳理这个项目的目录结构、核心入口和主要模块职责。' },
  { title: '排查潜在问题', desc: '检查边界条件与异常处理漏洞', text: '检查核心代码中的异常处理和边界条件，列出最值得改进的 3 个问题。' },
  { title: '生成或完善测试', desc: '为关键路径补充单元测试', text: '看一下当前的测试覆盖情况，为最关键的逻辑设计或补充单元测试。' },
  { title: '多 Agent 联合评审', desc: '让 Codex 与 Claude 同时给建议', text: '@Codex @Claude 从架构与代码细节两个角度，评估这个项目当前最需要重构的地方。' }
]



/** Sidebar status: breathing dots for running agents, amber dots when a harness goes quiet, solid dots for finished ones. */
function AgentStatusDots({ running, stalled = [], done, justDone, scope = '' }: { running: string[]; stalled?: string[]; done: string[]; justDone: string[]; scope?: string }) {
  const runningSet = new Set(running)
  const stalledSet = new Set(stalled)
  const finished = done.filter(a => !runningSet.has(a))
  if (!running.length && !finished.length) return null
  const title = [
    ...running.map(a => `${agentShort(a)} ${stalledSet.has(a) ? '等待新进展（长时间无新事件）' : '执行中'}`),
    ...finished.map(a => `${agentShort(a)} 已完成`)
  ].join('、')
  return (
    <span className="room-dots" title={scope ? `${scope}：${title}` : title}>
      {running.map(a => <i key={'r-' + a} className={'dot' + (stalledSet.has(a) ? ' stalled' : '')} style={{ '--agent-dot': agentColor(a) } as React.CSSProperties} />)}
      {finished.map(a => (
        <span
          key={'d-' + a}
          className={'done-dot' + (justDone.includes(a) ? ' pulse' : '')}
          style={{ '--agent-dot': agentColor(a) } as React.CSSProperties}
        />
      ))}
    </span>
  )
}


function scoreSlashOption(searchTitle: string, searchDesc: string, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return 1
  const qCompact = q.replace(/[-_.\s/]+/g, '')
  const title = searchTitle.toLowerCase()
  const titleCompact = title.replace(/[-_.\s/]+/g, '')
  const words = title.split(/[-_.\s/]+/).filter(Boolean)
  const acronym = words.map(w => w[0]).join('')
  const desc = searchDesc.toLowerCase()

  if (title === q || (qCompact && titleCompact === qCompact)) return 1000
  if (title.startsWith(q) || (qCompact && titleCompact.startsWith(qCompact))) {
    return 860 - Math.min(title.length, 60)
  }
  if (words.some(w => w.startsWith(q) || (qCompact && w.startsWith(qCompact)))) {
    return 760 - Math.min(title.length, 60)
  }
  const titleIdx = title.indexOf(q)
  if (titleIdx >= 0) return 680 - Math.min(titleIdx * 4, 80) - Math.min(title.length, 40)
  if (qCompact) {
    const compactIdx = titleCompact.indexOf(qCompact)
    if (compactIdx >= 0) return 640 - Math.min(compactIdx * 4, 80)
  }

  const qTokens = q.split(/[-_.\s/]+/).filter(Boolean)
  if (qTokens.length > 1) {
    if (qTokens.every(t => title.includes(t))) return 600 - Math.min(title.length, 40)
    if (qTokens.every(t => title.includes(t) || desc.includes(t))) {
      const titleHits = qTokens.filter(t => title.includes(t)).length
      return 300 + titleHits * 70
    }
  }

  if (qCompact.length >= 2 && acronym.includes(qCompact)) {
    return acronym.startsWith(qCompact) ? 580 : 520
  }

  if (qCompact.length >= 2) {
    let qi = 0
    let first = -1
    let last = -1
    let prev = -2
    let bonus = 0
    for (let i = 0; i < title.length && qi < qCompact.length; i++) {
      if (title[i] === qCompact[qi]) {
        if (first < 0) first = i
        if (i === prev + 1) bonus += 18
        if (i === 0 || /[-_.\s/]/.test(title[i - 1])) bonus += 22
        prev = i
        last = i
        qi++
      }
    }
    if (qi === qCompact.length) {
      const span = last - first + 1
      if (span <= Math.max(qCompact.length * 4, 16)) {
        return Math.max(320, 360 + bonus - span * 2)
      }
    }
  }

  const descIdx = desc.indexOf(q)
  if (descIdx >= 0) return 240 - Math.min(descIdx, 80)
  if (qCompact.length >= 2) {
    const descCompact = desc.replace(/[-_.\s/]+/g, '')
    if (descCompact.includes(qCompact)) return 190
  }

  return 0
}

function inferLastTargets(messages: Msg[], pool: Agent[]): Agent[] {
  if (!messages.length || !pool.length) return []
  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].author === '我') { lastUserIdx = i; break }
  }
  if (lastUserIdx >= 0) {
    const replied: Agent[] = []
    for (let i = lastUserIdx + 1; i < messages.length; i++) {
      const a = messages[i].author as Agent
      if (pool.includes(a) && !replied.includes(a)) replied.push(a)
    }
    if (replied.length) return replied
    const mentioned = parseMentionedAgents(messages[lastUserIdx].body, pool).agents.filter(a => pool.includes(a))
    if (mentioned.length) return mentioned
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const a = messages[i].author as Agent
    if (pool.includes(a)) return [a]
  }
  return []
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <AgentIcon name={name} size={size} />
}

const ASSEMBLED_CTX_PREFIX = '同一项目讨论的近期记录（引用资料，请仅执行本轮用户请求）：'
const USER_TASK_MARKERS = ['本轮用户请求：', '当前任务：', '请接着处理用户的最新要求：']

function parseUserBody(raw: string): { display: string; assembledContext: string | null } {
  const text = String(raw || '')
  const leadMatch = text.match(/^((?:@[a-z0-9_-]+\s+)+)/i)
  const lead = leadMatch ? leadMatch[1] : ''
  const rest = lead ? text.slice(lead.length) : text

  const taskOpenIdx = rest.lastIndexOf('<user_task>')
  if (taskOpenIdx !== -1) {
    let task = rest.slice(taskOpenIdx + '<user_task>'.length)
    const taskCloseIdx = task.indexOf('</user_task>')
    if (taskCloseIdx !== -1) task = task.slice(0, taskCloseIdx)
    const ctxOpenIdx = rest.indexOf('<group_context>')
    const ctxCloseIdx = rest.indexOf('</group_context>')
    const ctx = ctxOpenIdx !== -1 && ctxCloseIdx > ctxOpenIdx
      ? rest.slice(ctxOpenIdx + '<group_context>'.length, ctxCloseIdx).trim()
      : null
    return { display: (lead + task.trim()).trim(), assembledContext: ctx }
  }

  if (rest.startsWith(ASSEMBLED_CTX_PREFIX)) {
    for (const marker of USER_TASK_MARKERS) {
      const idx = rest.lastIndexOf(marker)
      if (idx !== -1) {
        const task = rest.slice(idx + marker.length).trim()
        const ctx = rest.slice(0, idx).trim()
        return { display: (lead + (task || '(未提取到任务正文)')).trim(), assembledContext: ctx }
      }
    }
    return { display: (lead + '（已折叠系统组装的上下文记录）').trim(), assembledContext: rest }
  }

  for (const marker of USER_TASK_MARKERS) {
    if (rest.startsWith(marker)) {
      return { display: (lead + rest.slice(marker.length).trim()).trim(), assembledContext: null }
    }
  }

  return { display: text, assembledContext: null }
}

const IMAGE_PATH_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i

/** Attachment image: uses the inline preview when present, otherwise lazily loads it by path when near viewport. */
function BubbleImage({ path, dataUrl, alt, onClick, onContextMenu }: {
  path: string
  dataUrl?: string
  alt: string
  onClick: () => void
  onContextMenu: (e: React.MouseEvent) => void
}) {
  const [src, setSrc] = useState(dataUrl || '')
  const [failed, setFailed] = useState(false)
  const [inView, setInView] = useState(() => Boolean(dataUrl))
  const holderRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (inView || dataUrl) return
    const el = holderRef.current
    if (!el || typeof IntersectionObserver === 'undefined') { setInView(true); return }
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        setInView(true)
        io.disconnect()
      }
    }, { rootMargin: '400px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [inView, dataUrl, path])
  useEffect(() => {
    setFailed(false)
    if (dataUrl) { setSrc(dataUrl); return }
    if (!inView) return
    let alive = true
    void loadLocalImage(undefined, path).then(res => {
      if (!alive) return
      if (res) setSrc(res.dataUrl)
      else setFailed(true)
    })
    return () => { alive = false }
  }, [inView, path, dataUrl])
  // A deleted attachment must not pulse as "loading" forever.
  if (failed) return <span className="bubble-img-missing" title={path}><FileText size={13} />{alt || '图片'}已不存在</span>
  if (!src) return <span ref={holderRef} className="bubble-img-skeleton" title={alt} />
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      title={alt + '（点击查看大图，右键可复制）'}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } }}
      onContextMenu={onContextMenu}
    />
  )
}

/** Filled double opening quotation mark (`❝`) matching modern chat quote headers. */
function DoubleQuoteMark({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className="double-quote-ico" aria-hidden="true">
      <path
        d="M6.4 3.4C4.2 4.4 2.8 6.4 2.8 9.1C2.8 11.1 4 12.4 5.5 12.4C6.9 12.4 7.9 11.4 7.9 10C7.9 8.7 7 7.8 5.8 7.8C5.5 7.8 5.2 7.9 5 8C5.2 6.5 6.1 5.3 7.3 4.6L6.4 3.4ZM13.3 3.4C11.1 4.4 9.7 6.4 9.7 9.1C9.7 11.1 10.9 12.4 12.4 12.4C13.8 12.4 14.8 11.4 14.8 10C14.8 8.7 13.9 7.8 12.7 7.8C12.4 7.8 12.1 7.9 11.9 8C12.1 6.5 13 5.3 14.2 4.6L13.3 3.4Z"
        fill="currentColor"
      />
    </svg>
  )
}

function renderTextWithMentions(text: string, keyPrefix = '') {
  const parts = text.split(MENTION_SPLIT_RE)
  return parts.map((part, i) => {
    const k = `${keyPrefix}${i}`
    if (part.toLowerCase() === '@all') {
      return (
        <span key={k} className="mention-chip all">
          <Users size={12} />
          @all
        </span>
      )
    }
    const matched = allAgents.find(a => part.toLowerCase() === '@' + a.toLowerCase())
    if (matched) {
      return (
        <span key={k} className={'mention-chip agent-tinted ' + agentClass[matched]} style={agentTint(matched)}>
          <Icon name={matched} size={13} />
          @{matched}
        </span>
      )
    }
    return <React.Fragment key={k}>{part}</React.Fragment>
  })
}

/** Render a user bubble text run, styling `backtick` spans as inline code while keeping @mention chips. */
function renderUserInlineParts(parts: UserInlinePart[], keyPrefix: string) {
  return parts.map((part, i) =>
    part.kind === 'code' ? (
      <code key={`${keyPrefix}c${i}`} className="mine-inline-code">{part.text}</code>
    ) : (
      <React.Fragment key={`${keyPrefix}t${i}`}>
        {renderTextWithMentions(part.text, `${keyPrefix}t${i}-`)}
      </React.Fragment>
    )
  )
}

const UserBubble = React.memo(function UserBubble({
  body, attachments, log, onPreviewFile, onOpenLightbox, onFileContextMenu
}: {
  body: string
  attachments?: string
  log?: string
  onPreviewFile?: (targetPath: string) => void
  onOpenLightbox?: (items: LightboxImageItem[], index: number) => void
  onFileContextMenu?: (e: React.MouseEvent, absPath: string, allowPreview?: boolean) => void
}) {
  const { display, assembledContext } = parseUserBody(body)
  const copyText = (display.replace(LEADING_MENTIONS_RE, '').trim() || display.trim())
  const isLong = display.length > 320 || display.split('\n').length > 6
  const [expanded, setExpanded] = useState(false)
  const [ctxOpen, setCtxOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const blocks = useMemo(() => parseUserBubbleBlocks(display), [display])
  const renderItems = useMemo(() => groupUserBubbleBlocks(blocks), [blocks])
  let atts: { path: string; name: string; dataUrl?: string; mimeType?: string; isImage?: boolean }[] = []
  try { if (attachments) atts = JSON.parse(attachments) } catch {}
  const syncLabel = log && /^同步自\s+.+\s+客户端$/.test(log.trim()) ? log.trim().replace(/\s*客户端$/, '') : ''
  // The message list ships attachments without inline base64 (see store.slimAttachments);
  // images are then loaded on demand from their saved path.
  const isImageAtt = (a: typeof atts[number]) => a.isImage !== false && (Boolean(a.dataUrl) || IMAGE_PATH_RE.test(a.path || ''))
  const imgAtts: LightboxImageItem[] = atts
    .filter(isImageAtt)
    .map(a => ({ path: a.path, name: a.name, dataUrl: a.dataUrl || undefined }))

  function copyBody() {
    if (!copyText) return
    void writeClipboardText(copyText)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="msg-user-row">
      <div className="msg-user-col">
        <div className="mine">
          {atts.length > 0 && (
            <div className="bubble-imgs">
              {atts.map((att, i) => {
                const isImg = isImageAtt(att)
                return isImg ? (
                  <BubbleImage
                    key={i}
                    path={att.path}
                    dataUrl={att.dataUrl}
                    alt={att.name}
                    onClick={() => {
                      if (onOpenLightbox && imgAtts.length) {
                        const imgIdx = Math.max(0, imgAtts.findIndex(x => x.path === att.path))
                        onOpenLightbox(imgAtts, imgIdx)
                      } else if (onPreviewFile && att.path) {
                        onPreviewFile(att.path)
                      } else {
                        void api.openPath(att.path)
                      }
                    }}
                    onContextMenu={e => { if (att.path) onFileContextMenu?.(e, att.path, true) }}
                  />
                ) : (
                  <button
                    key={i}
                    type="button"
                    className="bubble-file"
                    title={att.path || att.name}
                    onClick={() => (onPreviewFile && att.path ? onPreviewFile(att.path) : void api.openPath(att.path))}
                    onContextMenu={e => { if (att.path) onFileContextMenu?.(e, att.path, true) }}
                  >
                    <FileText size={13} />
                    <span>{att.name}</span>
                  </button>
                )
              })}
            </div>
          )}
          <div className={'mine-body' + (isLong && !expanded ? ' clamped' : '')}>
            {renderItems.map((item, bi) => {
              if (item.kind === 'quotePair') {
                return (
                  <div key={bi} className={'mine-quote-pair' + (item.reply ? ' has-reply' : '')}>
                    <div className="mine-quote-card" title={item.quote.text}>
                      {item.totalQuotes > 1
                        ? <span className="mine-quote-index">{item.index}</span>
                        : <DoubleQuoteMark size={13} />}
                      <div className="mine-quote-content">
                        {item.quote.sourceLabel && <span className="mine-quote-source">{item.quote.sourceLabel}</span>}
                        <span className="mine-quote-text">{item.quote.text}</span>
                      </div>
                    </div>
                    {item.reply && (
                      <div className="mine-quote-reply">
                        <CornerDownRight size={12} className="mine-quote-reply-ico" aria-hidden="true" />
                        <div className="mine-text-block">
                          {renderUserInlineParts(item.reply.parts, `${bi}-r-`)}
                        </div>
                      </div>
                    )}
                  </div>
                )
              }
              if (item.kind === 'quote') {
                return (
                  <div key={bi} className="mine-quote-card" title={item.text}>
                    <DoubleQuoteMark size={13} />
                    <div className="mine-quote-content">
                      {item.sourceLabel && <span className="mine-quote-source">{item.sourceLabel}</span>}
                      <span className="mine-quote-text">{item.text}</span>
                    </div>
                  </div>
                )
              }
              if (item.kind === 'divider') {
                return <div key={bi} className="mine-section-divider" aria-hidden="true" />
              }
              if (item.kind === 'code') {
                return <CodeBlock key={bi} lang={item.lang} code={item.text} />
              }
              return (
                <div key={bi} className="mine-text-block">
                  {renderUserInlineParts(item.parts, `${bi}-`)}
                </div>
              )
            })}
          </div>
          {(isLong || assembledContext || syncLabel) && (
            <div className="mine-meta">
              {isLong && (
                <button type="button" className="fold-link" onClick={() => setExpanded(e => !e)}>
                  {expanded ? <><ChevronUp size={12} /> 收起</> : <><ChevronDown size={12} /> 展开全部</>}
                </button>
              )}
              {assembledContext && (
                <button type="button" className="fold-link" onClick={() => setCtxOpen(o => !o)}>
                  {ctxOpen ? <><ChevronUp size={12} /> 收起附带上下文</> : <><ChevronDown size={12} /> 查看附带上下文</>}
                </button>
              )}
              {syncLabel && <span className="sync-tag">{syncLabel}</span>}
            </div>
          )}
          {ctxOpen && assembledContext && (
            <pre className="mine-ctx-pre">{assembledContext}</pre>
          )}
        </div>
        {copyText && (
          <div className={'mine-actions' + (copied ? ' copied' : '')}>
            <button type="button" className="mine-copy-btn" onClick={copyBody} title="复制文字" aria-label="复制文字">
              {copied ? <Check size={13} /> : <Copy size={13} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
})

function RunningStatusPill({ startTime, lastActivityAt, hasWaiting, progress }: {
  startTime: number
  lastActivityAt?: number
  hasWaiting: boolean
  progress?: RunProgress
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [])
  const status = resolveRunStatus({ startTime, lastActivityAt, hasWaiting, progress, now })
  return (
    <span className={'status-pill ' + status.kind} title={status.title}>
      <span className="pulse-dot" />
      {status.label}
    </span>
  )
}

const AgentMessage = React.memo(function AgentMessage({
  m, roomId, projectDir, isLatest, ctx, lastActivityAt, progress, bgTasks, fallbackSession, replyTarget, onJumpToMessage, onDirect, onReturn, onStop, onRetry, onPinToBoard, onPreviewFile, onOpenLightbox, onFileContextMenu
}: {
  m: Msg
  /** the room's current native session for this agent, for replies saved before messages carried one */
  fallbackSession?: string
  /** triggering user message when this reply floated below intervening messages */
  replyTarget?: ReplyTargetInfo | null
  onJumpToMessage?: (msgId: string) => void
  /** context window reading, passed only to the newest message of each agent */
  ctx?: ContextUsage
  /** last substantive event timestamp while this agent is running */
  lastActivityAt?: number
  /** last native phase reported by the harness while this agent is running */
  progress?: RunProgress
  /** active Antigravity background tasks running in this room */
  bgTasks?: BgTask[]
  roomId: string
  projectDir?: string
  isLatest?: boolean
  onDirect?: (agent: Agent) => void
  onReturn?: (text: string) => void
  onStop: (agent: Agent) => void
  onRetry: (agent: Agent, msgId: string) => void
  onPinToBoard: (content: string, sourceAgent: string, msgId: string) => void
  onPreviewFile: (targetPath: string) => void
  onOpenLightbox: (items: LightboxImageItem[], index: number) => void
  onFileContextMenu: (e: React.MouseEvent, absPath: string, allowPreview?: boolean) => void
}) {
  const [copied, setCopied] = useState(false)
  const [idCopied, setIdCopied] = useState(false)
  const [bgPopOpen, setBgPopOpen] = useState(false)
  const bgPopRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!bgPopOpen) return
    const onDown = (e: MouseEvent) => {
      if (bgPopRef.current && !bgPopRef.current.contains(e.target as Node)) setBgPopOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBgPopOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [bgPopOpen])
  const agent = allAgents.find(a => a === m.author)
  const sessionId = (m.session || fallbackSession || '').trim()
  const cls = agent ? agentClass[agent] : 'codex'
  const isRunning = m.status === '执行中'
  // 中断 = app quit mid-run (set on startup), 已停止 = user pressed stop; both are "incomplete".
  const isStopped = m.status === '中断' || m.status === '已停止'
  const isFailed = m.status === '失败' || isStopped
  const isIncomplete = isFailed || (!isRunning && !m.body.trim())
  // Background Antigravity tasks keep working through the plan after the turn itself has ended.
  const planLive = isRunning || (bgTasks?.length ?? 0) > 0
  const syncOnlyLabel = !isRunning && m.log && /^同步自\s+.+\s+客户端$/.test(m.log.trim())
    ? m.log.trim().replace(/\s*客户端$/, '')
    : ''
  const parsed = syncOnlyLabel ? { steps: [], metaTags: [], contextDetail: '', planSteps: [], planTitle: '' } : parseStepsWithMeta(m.log, !isRunning, m.status === '失败' ? 'error' : isStopped ? 'stopped' : 'done', !planLive)
  const steps = parsed.steps
  const metaTags = parsed.metaTags
  const contextDetail = parsed.contextDetail
  const planSteps = parsed.planSteps
  const planTitle = parsed.planTitle
  const cleanBody = stripCodexDirectives(m.body)
  const timelineSegments = syncOnlyLabel ? null : buildTimelineSegments(m.body, steps)
  const [ctxOpen, setCtxOpen] = useState(false)
  const hasWaiting = isRunning && steps.some(s => s.status === 'waiting')
  const isLongReply = !isRunning && Boolean(cleanBody) && (cleanBody.length > 1200 || cleanBody.split('\n').length > 20)
  const [replyExpanded, setReplyExpanded] = useState<boolean | null>(null)
  const isCollapsed = isLongReply && (replyExpanded === null ? !isLatest : !replyExpanded)

  function copyBody() {
    void writeClipboardText(cleanBody || m.log)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  function copySessionId() {
    if (!sessionId) return
    void writeClipboardText(sessionId)
    setIdCopied(true)
    setTimeout(() => setIdCopied(false), 1500)
  }

  const contextTag = metaTags.find(t => t.startsWith('上下文 ')) || ''
  const plainTags = metaTags.filter(t => t !== contextTag)
  const durationLabel = !isRunning && !!m.duration && m.duration > 0 ? formatDuration(m.duration) : ''

  return (
    <article className={'msg-agent agent-tinted ' + cls + (isRunning ? ' running' : '')} style={agent ? agentTint(agent) : undefined}>
      {agent && onDirect ? <button className="msg-avatar dm-avatar" title={'与 ' + agent + ' 私聊'} onClick={() => onDirect(agent)}>
        <Icon name={m.author} size={20} />
      </button> : <div className="msg-avatar"><Icon name={m.author} size={20} /></div>}
      <div className="msg-content">
        {replyTarget && (
          <button
            type="button"
            className="msg-reply-ref"
            onClick={() => onJumpToMessage?.(replyTarget.id)}
            title="点击定位到原始指令"
          >
            <CornerUpLeft size={11.5} aria-hidden="true" />
            <span className="msg-reply-ref-label">回复</span>
            <span className="msg-reply-ref-text">{replyTarget.preview}</span>
          </button>
        )}
        <div className="msg-head">
          <strong className="msg-author">{m.author}</strong>
          <time>{new Date(m.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
          {(durationLabel || plainTags.length > 0 || contextTag) && (
            <span className="msg-meta" title={[durationLabel, ...metaTags].filter(Boolean).join(' · ')}>
              {[
                ...(durationLabel ? [<span key="dur" className="msg-meta-tag duration">{durationLabel}</span>] : []),
                ...plainTags.map(t => <span key={t} className="msg-meta-tag">{t}</span>)
              ].flatMap((el, i) => i ? [<span key={'sep' + i} className="msg-meta-sep">·</span>, el] : [el])}
              {contextTag && (durationLabel || plainTags.length > 0) && <span className="msg-meta-sep">·</span>}
              {contextTag && (contextDetail ? (
                <button
                  type="button"
                  className={'msg-meta-tag ctx clickable' + (ctxOpen ? ' open' : '')}
                  title="点击查看本轮带入的上下文"
                  aria-expanded={ctxOpen}
                  onClick={() => setCtxOpen(v => !v)}
                >
                  {contextTag}
                  <ChevronDown size={11} className="msg-meta-caret" />
                </button>
              ) : (
                <span className="msg-meta-tag ctx">{contextTag}</span>
              ))}
            </span>
          )}
          {syncOnlyLabel && (
            <span className="sync-tag">{syncOnlyLabel}</span>
          )}
          {isRunning && (
            <RunningStatusPill startTime={m.time} lastActivityAt={lastActivityAt} hasWaiting={hasWaiting} progress={progress} />
          )}
          {isFailed && <span className={'status-pill ' + (m.status === '失败' ? 'failed' : 'stopped')}>{m.status}</span>}
          {ctx && agent && <ContextInline usage={ctx} agent={agent} />}
          <span className="msg-head-spacer" />
          {sessionId && (
            <button
              type="button"
              className={'msg-session-btn' + (idCopied ? ' done' : '')}
              onClick={copySessionId}
              title={`复制 ${m.author} 会话 ID，可在 ${m.author} 客户端中找到这段对话\n${sessionId}`}
              aria-label="复制会话 ID"
            >
              {idCopied ? <Check size={12} /> : <Hash size={12} />}
              <span>{idCopied ? '已复制' : '会话 ID'}</span>
            </button>
          )}
          {isRunning && agent && (
            <button type="button" className="msg-stop-btn" onClick={() => onStop(agent)}>
              <Square size={10} /> 停止
            </button>
          )}
        </div>

        {ctxOpen && contextDetail && (
          <pre className="msg-ctx-detail">{contextDetail}</pre>
        )}

        {timelineSegments ? (
          <>
            <div className={'msg-body-wrap msg-timeline-interleaved' + (isCollapsed ? ' collapsed' : '')}>
              {/* one clipping/fade container for all segments, so collapse cuts the message as a whole */}
              <div className="msg-interleaved-content">
              {timelineSegments.map((seg, idx) =>
                seg.type === 'text' ? (
                  <div key={seg.key} className="timeline-text-seg">
                    <MarkdownView
                      content={seg.content}
                      roomId={roomId}
                      projectDir={projectDir}
                      onPreviewFile={onPreviewFile}
                      onOpenLightbox={onOpenLightbox}
                      onFileContextMenu={onFileContextMenu}
                    />
                  </div>
                ) : (
                  <InlineStepGroup
                    key={seg.key}
                    steps={seg.steps}
                    isActiveGroup={isRunning && (idx === timelineSegments.length - 1 || seg.steps.some(s => s.status === 'running' || s.status === 'waiting'))}
                    defaultExpanded={seg.steps.some(s => s.status === 'error') || (!isRunning && !cleanBody.trim())}
                    roomId={roomId}
                    onRespondInteraction={payload => api.respondInteraction(payload)}
                    onFocusAntigravity={() => api.focusAntigravity()}
                    onOpenLightbox={onOpenLightbox}
                    onFileContextMenu={onFileContextMenu}
                  />
                )
              )}
              </div>
              {isLongReply && (
                <div className={'msg-fold-bar' + (isCollapsed ? ' overlaid' : '')}>
                  <button
                    type="button"
                    className="msg-fold-btn"
                    onClick={() => setReplyExpanded(isCollapsed)}
                  >
                    {isCollapsed ? <><ChevronDown size={13} /> 展开完整回复</> : <><ChevronUp size={13} /> 收起回复</>}
                  </button>
                </div>
              )}
            </div>
            {!cleanBody.trim() && !isRunning && agent && (
              <div className="incomplete-bar">
                <span>未返回正文内容</span>
                <button type="button" onClick={() => onRetry(agent, m.id)}><RotateCcw size={12} /> 重试</button>
              </div>
            )}
          </>
        ) : (
          <>
            <ExecutionTimeline
              steps={steps}
              isRunning={isRunning}
              connected={metaTags.some(t => !t.startsWith('上下文 '))}
              hasBody={Boolean(cleanBody.trim())}
              duration={m.duration}
              defaultExpanded={m.status === '失败' || !cleanBody.trim()}
              roomId={roomId}
              onRespondInteraction={payload => api.respondInteraction(payload)}
              onFocusAntigravity={() => api.focusAntigravity()}
              onOpenLightbox={onOpenLightbox}
              onFileContextMenu={onFileContextMenu}
            />

            {cleanBody.trim() ? (
              <div className={'msg-body-wrap' + (isCollapsed ? ' collapsed' : '')}>
                <MarkdownView
                  content={cleanBody}
                  roomId={roomId}
                  projectDir={projectDir}
                  onPreviewFile={onPreviewFile}
                  onOpenLightbox={onOpenLightbox}
                  onFileContextMenu={onFileContextMenu}
                />
                {isLongReply && (
                  <div className={'msg-fold-bar' + (isCollapsed ? ' overlaid' : '')}>
                    <button
                      type="button"
                      className="msg-fold-btn"
                      onClick={() => setReplyExpanded(isCollapsed)}
                    >
                      {isCollapsed ? <><ChevronDown size={13} /> 展开完整回复</> : <><ChevronUp size={13} /> 收起回复</>}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              isRunning ? (
                <div className="typing-live-line">
                  <span className="live-spinner" aria-hidden="true" />
                  <span className="shimmer-text">思考中…</span>
                </div>
              ) : agent && (
                <div className="incomplete-bar">
                  <span>未返回正文内容</span>
                  <button type="button" onClick={() => onRetry(agent, m.id)}><RotateCcw size={12} /> 重试</button>
                </div>
              )
            )}
          </>
        )}

        <PlanChecklistCard title={planTitle} steps={planSteps} isRunning={planLive} />

        {isRunning && cleanBody.trim() && (
          <div className="msg-running-foot" role="status" aria-live="polite">
            <span className="live-spinner" aria-hidden="true" />
            <span className="msg-running-label">{progress?.label || '后台任务运行中…'}</span>
            {agent && (
              <button type="button" className="msg-running-stop" onClick={() => onStop(agent)} title="停止当前运行中的任务">
                <Square size={9} />
                <span>停止</span>
              </button>
            )}
          </div>
        )}

        {!isRunning && bgTasks && bgTasks.length > 0 && (
          <div className="msg-bg-tasks-wrap" ref={bgPopRef}>
            <button
              type="button"
              className={'msg-bg-tasks-trigger' + (bgPopOpen ? ' open' : '')}
              onClick={() => setBgPopOpen(v => !v)}
              aria-expanded={bgPopOpen}
              title="查看 Antigravity 后台运行中的任务"
            >
              <Terminal size={12} className="bg-term-blink" />
              <span>{bgTasks.length === 1 ? '1 task running' : `${bgTasks.length} tasks running`}</span>
            </button>
            {bgPopOpen && (
              <div className="msg-bg-tasks-pop" role="region" aria-label="Background Tasks">
                <div className="msg-bg-tasks-head">Background Tasks</div>
                <div className="msg-bg-tasks-list">
                  {bgTasks.map(t => (
                    <div key={t.id} className="msg-bg-task-item" title={t.title}>
                      <ChevronRight size={12} className="msg-bg-task-arrow" />
                      <span>{t.title}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {!isRunning && steps.length > 0 && (
          <TurnChangedFilesBar
            steps={steps}
            projectDir={projectDir}
            onOpenFile={onPreviewFile}
          />
        )}

        {!isRunning && (m.body || (isIncomplete && agent)) && (
          <div className={'msg-foot' + (isLatest ? ' pinned' : '')}>
            {m.body && (
              <>
                {onReturn && <button onClick={() => onReturn(m.body)}><CornerDownRight size={13} />带回主讨论</button>}
                <button type="button" onClick={copyBody} title="复制回复">
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onPinToBoard(m.body, m.author, m.id)}
                  title="将核心结论钉入项目共识黑板"
                >
                  <Pin size={13} />
                  <span>钉到共识</span>
                </button>
              </>
            )}
            {isIncomplete && agent && (
              <button type="button" onClick={() => onRetry(agent, m.id)} title="重新执行该任务">
                <RotateCcw size={13} />
                <span>重试</span>
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}, (prev, next) =>
  prev.roomId === next.roomId &&
  prev.projectDir === next.projectDir &&
  prev.isLatest === next.isLatest &&
  prev.ctx === next.ctx &&
  prev.lastActivityAt === next.lastActivityAt &&
  prev.progress === next.progress &&
  prev.bgTasks === next.bgTasks &&
  prev.fallbackSession === next.fallbackSession &&
  prev.replyTarget?.id === next.replyTarget?.id &&
  prev.replyTarget?.preview === next.replyTarget?.preview &&
  prev.m.session === next.m.session &&
  prev.m.id === next.m.id &&
  prev.m.author === next.m.author &&
  prev.m.body === next.m.body &&
  prev.m.log === next.m.log &&
  prev.m.status === next.m.status &&
  prev.m.duration === next.m.duration &&
  prev.m.time === next.m.time &&
  prev.m.attachments === next.m.attachments
)

function App({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const [tree, setTree] = useState<Tree>()
  const [ctxUsage, setCtxUsage] = useState<Record<string, ContextUsage>>({})
  const [room, setRoom] = useState(localStorage.getItem('room') || '')
  const current = tree?.rooms.find(r => r.id === room)
  const directAgent = current?.dm_agent
  const parentId = current?.parent_room || room
  const parentRoom = tree?.rooms.find(r => r.id === parentId)
  const [closedTabs, setClosedTabs] = useState<string[]>(() => loadJson('ominihive:closed-tabs', []))
  const [directModes, setDirectModes] = useState<Record<string, AccessMode>>(() => loadJson('ominihive:direct-access', {}))
  const [dmPicker, setDmPicker] = useState(false)
  const pendingQuote = useRef('')
  const activeRoomRef = useRef(room)
  activeRoomRef.current = room
  useEffect(() => { setDmPicker(false); pendingQuote.current = '' }, [room])
  useEffect(() => { localStorage.setItem('ominihive:closed-tabs', JSON.stringify(closedTabs)) }, [closedTabs])
  useEffect(() => { localStorage.setItem('ominihive:direct-access', JSON.stringify(directModes)) }, [directModes])
  const tabs = parentRoom ? [parentRoom, ...(tree?.rooms || []).filter(r => r.parent_room === parentId &&
    (r.id === room || !closedTabs.includes(r.id))).reverse()] : []
  const sidebarRooms = useMemo(() => (tree?.rooms || []).filter(r => !r.parent_room)
    .sort((a, b) => (b.last_time || 0) - (a.last_time || 0)), [tree?.rooms])
  const [messages, setMessages] = useState<Msg[]>([])
  const [messagesRoom, setMessagesRoom] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>(() => loadJson('ominihive:drafts', {}))
  const [defaultTargets, setDefaultTargets] = useState<Agent[]>(() => {
    const saved = loadJson<Agent[]>('ominihive:targets', [])
    const valid = Array.isArray(saved) ? saved.filter(a => allAgents.includes(a)) : []
    if (valid.length) return valid
    const legacy = localStorage.getItem('ominihive:target') as Agent
    return allAgents.includes(legacy) ? [legacy] : ['Codex']
  })
  const [roomTargetsMap, setRoomTargetsMap] = useState<Record<string, Agent[]>>(() => loadJson('ominihive:room-targets', {}))
  const [projectTargetsMap, setProjectTargetsMap] = useState<Record<string, Agent[]>>(() => loadJson('ominihive:project-targets', {}))
  const {
    accessModes, setAccessModes, providers, setProviders,
    getSelectedModel, getSelectedEffort, setScopedModel, setScopedEffort,
    codexFast, setCodexFast, freshSessions, setFreshSessions, catalog, loadedModels, loadingModels, hints, loadModels,
    buildPrefs: buildPrefsFor
  } = useAgentPrefs()
  const [inspected, setInspected] = useState<Agent>(() => defaultTargets[0] || 'Codex')
  const [draftImages, setDraftImages] = useState<Record<string, ImageDraft[]>>({})
  const [draftQuotes, setDraftQuotes] = useState<Record<string, ComposerQuoteItem[]>>(() => loadJson('ominihive:draft-quotes', {}))
  const [activeQuoteId, setActiveQuoteId] = useState<string | null>(null)
  const quoteInputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  useEffect(() => { localStorage.setItem('ominihive:draft-quotes', JSON.stringify(draftQuotes)) }, [draftQuotes])
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const [slash, setSlash] = useState<{ start: number; end: number; query: string } | null>(null)
  const [slashIdx, setSlashIdx] = useState(0)
  const [ccSwitch, setCcSwitch] = useState<CCSwitchSummary>()
  const [agentSkills, setAgentSkills] = useState<Partial<Record<Agent, SkillEntry[]>>>({})
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({})
  const [showFiles, setShowFiles] = useState<boolean>(() => localStorage.getItem('ominihive:files') === '1')
  const [showBoard, setShowBoard] = useState<boolean>(() => localStorage.getItem('ominihive:board') === '1')
  const [boardsByRoom, setBoardsByRoom] = useState<Record<string, RoomBoard>>({})
  function setRoomBoard(board: RoomBoard) {
    if (!board.room) return
    setBoardsByRoom(prev => {
      const cur = prev[board.room]
      if (cur && cur.scope === board.scope && cur.enabled === board.enabled && cur.updatedAt > board.updatedAt) {
        return prev
      }
      return { ...prev, [board.room]: board }
    })
  }
  const [roomFacts, setRoomFacts] = useState<RoomFacts | null>(null)
  const showBoardRef = useRef(showBoard)
  showBoardRef.current = showBoard
  const factsSched = useRef<{ room: string; inflight: boolean; pending: boolean; last: number; timer: number | null }>({
    room: '', inflight: false, pending: false, last: 0, timer: null
  })
  const [boardDistilling, setBoardDistilling] = useState(false)
  const [distillPref, setDistillPref] = useState<DistillPref>(() => loadJson('ominihive:board-distill-pref', { agent: '', model: '', modelLabel: '' }))
  const [contextModeMap, setContextModeMap] = useState<Record<string, 'shared' | 'isolated'>>(() => loadJson('ominihive:context-mode', {}))
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewData, setPreviewData] = useState<PreviewResult | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewErr, setPreviewErr] = useState('')
  const [lightbox, setLightbox] = useState<{ items: LightboxImageItem[]; index: number } | null>(null)
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; path: string; allowPreview: boolean; isImage: boolean; dataUrl?: string } | null>(null)
  const [copyToast, setCopyToast] = useState<{ message: string; kind: 'ok' | 'error' } | null>(null)
  const [stallNow, setStallNow] = useState(() => Date.now())
  const showToast = (message: string, kind: 'ok' | 'error' = 'ok') => setCopyToast({ message, kind })
  const [enabledAgents, setEnabledAgents] = useState<Record<string, boolean>>(() => loadJson('ominihive:enabled', { Codex: true, Claude: true, Antigravity: true }))
  const [roomMembersMap, setRoomMembersMap] = useState<Record<string, Agent[]>>(() => loadJson('ominihive:room-members', {}))
  const [membersOpen, setMembersOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null)
  const [updateModalOpen, setUpdateModalOpen] = useState(false)
  const [updateSupported, setUpdateSupported] = useState(false)
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>('idle')
  const [updateProgress, setUpdateProgress] = useState<AppUpdateProgress | null>(null)
  const [updateError, setUpdateError] = useState('')
  const [newRoomChoice, setNewRoomChoice] = useState<{ projectId: string; projectName: string; count: number } | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [typography, setTypography] = useState<TypographyPrefs>(() => loadTypography())
  const [busySendMode, setBusySendMode] = useState<'queue' | 'interrupt'>(() => {
    try { return localStorage.getItem('ominihive:busy-send-mode') === 'interrupt' ? 'interrupt' : 'queue' } catch { return 'queue' }
  })
  useEffect(() => {
    try { localStorage.setItem('ominihive:busy-send-mode', busySendMode) } catch {}
  }, [busySendMode])
  const [hiddenQuotaProviders, setHiddenQuotaProviders] = useState<Partial<Record<QuotaProvider, boolean>>>(() => {
    try { return parseHiddenQuotaProviders(localStorage.getItem(QUOTA_HIDDEN_STORAGE_KEY)) } catch { return {} }
  })
  useEffect(() => {
    try { localStorage.setItem(QUOTA_HIDDEN_STORAGE_KEY, JSON.stringify(hiddenQuotaProviders)) } catch {}
  }, [hiddenQuotaProviders])
  const toggleQuotaProvider = useCallback((provider: QuotaProvider, visible: boolean) => {
    setHiddenQuotaProviders(prev => setQuotaProviderVisible(prev, provider, visible))
  }, [])
  const showAllQuotaProviders = useCallback(() => setHiddenQuotaProviders({}), [])
  const quotaEnabled: Partial<Record<QuotaProvider, boolean>> = {
    Codex: enabledAgents.Codex !== false && !!tree?.agents?.Codex,
    Claude: true,
    Antigravity: enabledAgents.Antigravity !== false && !!tree?.agents?.Antigravity,
    Volcengine: true
  }

  useEffect(() => {
    applyTypography(typography)
    saveTypography(typography)
  }, [typography])
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findIdx, setFindIdx] = useState(0)
  const [visibleMsgLimit, setVisibleMsgLimit] = useState(40)
  const [quickJumpOpen, setQuickJumpOpen] = useState(false)
  const [jumpFlashId, setJumpFlashId] = useState('')
  const jumpFlashTimerRef = useRef<number | null>(null)
  const [promotedNotice, setPromotedNotice] = useState<{ id: string; author: string; status: string } | null>(null)
  // auto-sends each room's head once its target agents are idle (dispatchPayload is hoisted)
  const sendQueue = useSendQueue<Agent>(tree?.running, item => dispatchPayload({ ...item, restoreOnFail: false }))
  const queuedByRoom = sendQueue.queuedByRoom

  // 统一已启用 Agent 判定（与设置页 Switch 默认值完全一致）
  const enabledPool = (() => {
    const list = allAgents.filter(a => {
      const installed = Boolean(tree?.agents[a])
      const enabled = enabledAgents[a] ?? installed
      return tree ? (installed && enabled) : enabled
    })
    return list.length ? list : coreAgents
  })()

  const defaultRoomMembers = (() => {
    const core = coreAgents.filter(a => enabledPool.includes(a))
    if (core.length) return core
    return enabledPool.slice(0, 3)
  })()

  const roomMessages = messagesRoom === room ? messages : []

  const agents = (() => {
    if (directAgent) return [directAgent]
    const saved = room ? roomMembersMap[room] : undefined
    if (saved?.length) {
      const valid = saved.filter(a => allAgents.includes(a) && (!tree || tree.agents[a]))
      if (valid.length) return valid
    }
    const fromHistory = Array.from(new Set(
      roomMessages
        .map(m => m.author as Agent)
        .filter(a => allAgents.includes(a) && (!tree || tree.agents[a]))
    ))
    const merged = [...defaultRoomMembers]
    for (const a of fromHistory) if (!merged.includes(a)) merged.push(a)
    return merged.length ? merged : coreAgents
  })()

  const targets: Agent[] = (() => {
    if (directAgent) return [directAgent]
    const saved = room ? roomTargetsMap[room] : undefined
    const validSaved = Array.isArray(saved) ? saved.filter(a => agents.includes(a)) : []
    if (validSaved.length || saved?.length === 0) return validSaved
    const inferred = inferLastTargets(roomMessages, agents)
    if (inferred.length) return inferred
    const currentRoomProjectId = room ? (tree?.rooms.find(r => r.id === room)?.project || '') : ''
    const projSaved = currentRoomProjectId ? projectTargetsMap[currentRoomProjectId] : undefined
    const validProj = Array.isArray(projSaved) ? projSaved.filter(a => agents.includes(a)) : []
    if (validProj.length) return validProj
    const fallback = defaultTargets.filter(a => agents.includes(a))
    return fallback.length ? fallback : [agents[0] || 'Codex']
  })()

  function updateTargets(next: Agent[], targetRoom = room) {
    if (tree?.rooms.find(r => r.id === targetRoom)?.dm_agent) return
    const clean = Array.from(new Set(next.filter(a => allAgents.includes(a))))
    if (clean.length) {
      setDefaultTargets(clean)
      localStorage.setItem('ominihive:targets', JSON.stringify(clean))
    }
    if (targetRoom) {
      setRoomTargetsMap(prev => {
        const updated = { ...prev, [targetRoom]: clean }
        localStorage.setItem('ominihive:room-targets', JSON.stringify(updated))
        return updated
      })
      const targetProjId = tree?.rooms.find(r => r.id === targetRoom)?.project || project?.id || ''
      if (targetProjId && clean.length) {
        setProjectTargetsMap(prev => {
          const updated = { ...prev, [targetProjId]: clean }
          localStorage.setItem('ominihive:project-targets', JSON.stringify(updated))
          return updated
        })
      }
    }
    if (clean.length) setInspected(prev => clean.includes(prev) ? prev : clean[0])
  }

  function updateRoomMembers(next: Agent[]) {
    if (!room || directAgent || !next.length) return
    setRoomMembersMap(prev => {
      const updated = { ...prev, [room]: next }
      localStorage.setItem('ominihive:room-members', JSON.stringify(updated))
      return updated
    })
    const kept = targets.filter(a => next.includes(a))
    updateTargets(targets.length && !kept.length ? [next[0]] : kept, room)
  }

  const [editingRoom, setEditingRoom] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editingProject, setEditingProject] = useState('')
  const [editProjectName, setEditProjectName] = useState('')
  const renameCancelRef = useRef(false)
  const hoveredPathRef = useRef('')
  const selectedFilePathRef = useRef('')
  const [draggingProject, setDraggingProject] = useState('')
  const [dropProject, setDropProject] = useState<{ id: string; pos: 'before' | 'after' } | null>(null)

  useEffect(() => {
    if (!editingProject && !editingRoom) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.rename-box')) return
      const active = document.activeElement as HTMLElement | null
      if (active?.classList.contains('rename-input')) active.blur()
      else {
        setEditingProject('')
        setEditingRoom('')
      }
    }
    document.addEventListener('mousedown', onPointerDown, true)
    return () => document.removeEventListener('mousedown', onPointerDown, true)
  }, [editingProject, editingRoom])
  const [importOpen, setImportOpen] = useState(false)
  const messagesLoadedRef = useRef(false)
  const previewSeqRef = useRef(0)
  // room id -> agents whose run finished there (unread / just finished)
  const [unreadDoneRooms, setUnreadDoneRooms] = useState<Record<string, string[]>>({})
  const [justDoneRooms, setJustDoneRooms] = useState<Record<string, string[]>>({})
  const prevRunningRef = useRef<Set<string>>(new Set())
  const doneTimersRef = useRef<Record<string, number>>({})


  const project = tree?.projects.find(p => p.id === current?.project)
  const effectiveSubdir = parentRoom?.subdir || ''
  const roomBoard = boardsByRoom[room]
  const contextMode: 'shared' | 'isolated' = (room && contextModeMap[room] === 'isolated') ? 'isolated' : 'shared'
  const activeBoardItems = useMemo(
    () => (roomBoard?.items || []).filter(it => it.status !== 'resolved'),
    [roomBoard]
  )
  const input = drafts[room] || ''
  const images = draftImages[room] || []
  const quotes = draftQuotes[room] || []

  function setQuotes(next: ComposerQuoteItem[] | ((prev: ComposerQuoteItem[]) => ComposerQuoteItem[]), targetRoom: string = room) {
    if (!targetRoom) return
    setDraftQuotes(prev => {
      const cur = prev[targetRoom] || []
      const resolved = typeof next === 'function' ? next(cur) : next
      if (resolved.length === 0) {
        if (!(targetRoom in prev)) return prev
        const copy = { ...prev }
        delete copy[targetRoom]
        return copy
      }
      return { ...prev, [targetRoom]: resolved }
    })
  }

  function setImages(next: ImageDraft[] | ((prev: ImageDraft[]) => ImageDraft[]), targetRoom: string = room) {
    if (!targetRoom) return
    setDraftImages(prev => {
      const cur = prev[targetRoom] || []
      const resolved = typeof next === 'function' ? next(cur) : next
      if (resolved.length === 0) {
        if (!(targetRoom in prev)) return prev
        const copy = { ...prev }
        delete copy[targetRoom]
        return copy
      }
      return { ...prev, [targetRoom]: resolved }
    })
  }

  const sentHistory = useMemo(() => {
    const out: string[] = []
    for (const m of roomMessages) {
      if (m.author !== '我') continue
      const { display } = parseUserBody(m.body)
      const cleaned = display.replace(LEADING_MENTIONS_RE, '').trim()
      const text = cleaned || display.trim()
      if (text) out.push(text)
    }
    return out
  }, [roomMessages])
  const historyIdxRef = useRef(-1)
  const historyDraftRef = useRef('')
  useEffect(() => {
    historyIdxRef.current = -1
    historyDraftRef.current = ''
  }, [room])

  const textarea = useRef<HTMLTextAreaElement>(null)
  const composerInputWrapRef = useRef<HTMLDivElement>(null)
  const slashMenuRef = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const timelineShellRef = useRef<HTMLDivElement>(null)
  // One-shot bottom scroll (room switch / user send); never fight user scrolling during streaming.
  const scrollToBottomPending = useRef(true)
  const prevMentionsRef = useRef<Agent[]>([])

  const readyAgents = tree ? agents.filter(a => tree.agents[a]) : agents
  const parsedMentions = parseMentionedAgents(input, readyAgents.length ? readyAgents : agents)
  const activeTargets = directAgent ? [directAgent] : parsedMentions.agents.length ? parsedMentions.agents : targets
  const isAllMode = !directAgent && (parsedMentions.isAll || (readyAgents.length > 1 && readyAgents.every(a => activeTargets.includes(a))))
  const target = activeTargets[0] || agents[0] || 'Codex'
  const agent = activeTargets.includes(inspected) ? inspected : target
  const mentionKey = parsedMentions.agents.join(',')
  useEffect(() => {
    const prev = prevMentionsRef.current
    const curr = parsedMentions.agents
    const added = curr.filter(a => !prev.includes(a))
    if (added.length) {
      setInspected(added[added.length - 1])
    } else if (curr.length && !curr.includes(inspected)) {
      setInspected(curr[curr.length - 1])
    }
    prevMentionsRef.current = curr
  }, [mentionKey])
  const agentAccess: AccessMode = (directAgent ? directModes[room] : accessModes[agent]) || 'read-only'
  const agentWrite = agentAccess !== 'read-only'
  const agentSessionKey = room + ':' + agent
  const hasExistingSession = Boolean(
    room && (tree?.sessions || []).some(s => s.room === room && (s.agent === agent || s.agent.startsWith(agent + ':')))
  )
  const agentFresh = Boolean(freshSessions[agentSessionKey])
  const anyWrite = directAgent ? agentWrite : activeTargets.some(a => (accessModes[a] || 'read-only') !== 'read-only')
  const composerAccess: AccessMode = directAgent ? agentAccess : activeTargets.some(a => (accessModes[a] || 'read-only') === 'full')
    ? 'full'
    : anyWrite ? 'workspace' : 'read-only'
  const runningInRoom = (tree?.running || []).filter(j => j.room === room)
  const busyAgents = new Set<Agent>([
    ...runningInRoom.map(j => j.agent),
    ...(roomMessages.filter(m => m.status === '执行中').map(m => m.author as Agent))
  ])
  const anyBusy = busyAgents.size > 0
  const targetBusy = activeTargets.some(a => busyAgents.has(a))
  const freshAgents = new Set<Agent>(
    activeTargets.filter(a => Boolean(freshSessions[room + ':' + a]))
  )
  const roomQueue = room ? (queuedByRoom[room] || []) : []
  const resumableTargets = findResumableTargets(roomMessages, activeTargets, busyAgents, freshAgents, roomQueue)
  const hasDraft = Boolean(input.trim() || images.length || quotes.length)
  const composerButtonMode = resolveComposerButtonMode({
    targetBusy,
    hasDraft,
    resumableCount: resumableTargets.length
  })
  const pendingInteractions = useMemo(() => collectPendingInteractions(roomMessages), [roomMessages])
  const needsInputByRoom = useMemo(
    () => new Map((tree?.needsInput || []).map(item => [item.room, item])),
    [tree?.needsInput]
  )
  const findMatches = useMemo(() => (findOpen ? findRoomMessageMatches(roomMessages, findQuery) : []), [findOpen, roomMessages, findQuery])
  const findMatchSet = useMemo(() => new Set(findMatches), [findMatches])
  const activeFindMsgId = findMatches.length > 0 ? findMatches[Math.min(findIdx, findMatches.length - 1)] : ''

  const mentionOptions: Array<{ id: 'all' | Agent; label: string; desc: string; invite?: boolean }> = (() => {
    const q = mention?.query || ''
    const inRoomList: Array<{ id: 'all' | Agent; label: string; desc: string; invite?: boolean }> = [
      ...(readyAgents.length > 1 ? [{ id: 'all' as const, label: '@all', desc: `全体 (${readyAgents.length})` }] : []),
      ...agents.map(a => ({
        id: a as 'all' | Agent,
        label: '@' + a,
        desc: tree?.agents[a] ? '' : '未安装'
      }))
    ].filter(o => !q || (o.id === 'all' ? 'all'.startsWith(q.toLowerCase()) : agentMatchesQuery(o.id, q)))

    const extraInvite = q
      ? enabledPool
          .filter(a => !agents.includes(a) && agentMatchesQuery(a, q))
          .map(a => ({ id: a as 'all' | Agent, label: '@' + a, desc: '拉入并 @', invite: true }))
      : []

    return [...inRoomList, ...extraInvite]
  })()

  function setInput(val: string) {
    if (!room) return
    setDrafts(prev => (prev[room] === val ? prev : { ...prev, [room]: val }))
  }

  useEffect(() => {
    const t = setTimeout(() => {
      try { localStorage.setItem('ominihive:drafts', JSON.stringify(drafts)) } catch {}
    }, 400)
    return () => clearTimeout(t)
  }, [drafts])

  useEffect(() => {
    localStorage.setItem('ominihive:enabled', JSON.stringify(enabledAgents))
  }, [enabledAgents])

  useEffect(() => {
    void api.ccSwitch().then(setCcSwitch).catch(() => {})
  }, [])

  useEffect(() => {
    let alive = true
    void api.appVersion?.().then(v => { if (alive && v) setAppVersion(v) }).catch(() => {})
    const timer = window.setTimeout(() => {
      if (!alive || !api.checkAppUpdate) return
      void api.checkAppUpdate().then(info => {
        if (!alive || !info) return
        if (info.currentVersion) setAppVersion(info.currentVersion)
        setAppUpdate(info)
        if (info.hasUpdate) {
          const skipped = localStorage.getItem('ominihive:skipped-version') || ''
          if (skipped !== info.latestVersion) setUpdateModalOpen(true)
        }
      }).catch(() => {})
    }, 2800)
    return () => { alive = false; clearTimeout(timer) }
  }, [])

  useEffect(() => {
    let alive = true
    void api.appUpdateState?.().then(state => {
      if (!alive || !state) return
      setUpdateSupported(Boolean(state.supported))
      if (state.phase && state.phase !== 'idle') {
        setUpdatePhase(state.phase)
        setUpdateProgress({ phase: state.phase as AppUpdateProgress['phase'], version: state.version })
      }
    }).catch(() => {})
    const off = api.onAppUpdateProgress?.(next => {
      if (!alive || !next) return
      setUpdateProgress(next)
      setUpdatePhase(next.phase)
      if (next.phase === 'error') setUpdateError(next.message || '更新失败')
      else setUpdateError('')
    })
    return () => { alive = false; off?.() }
  }, [])

  async function handleCheckAppUpdate(manual = true) {
    if (checkingUpdate || !api.checkAppUpdate) return
    setCheckingUpdate(true)
    try {
      const info = await api.checkAppUpdate()
      if (info.currentVersion) setAppVersion(info.currentVersion)
      setAppUpdate(info)
      if (info.hasUpdate) {
        setUpdateModalOpen(true)
      } else if (manual) {
        showToast(`当前已是最新版本（v${info.currentVersion}）`)
      }
    } catch (e) {
      if (manual) showToast(cleanError(e), 'error')
    } finally {
      setCheckingUpdate(false)
    }
  }

  function handleSkipUpdateVersion(ver: string) {
    if (ver) localStorage.setItem('ominihive:skipped-version', ver)
    setUpdateModalOpen(false)
    showToast(`已跳过 v${ver}，有更新版本时会再次提醒`)
  }

  async function handleStartAppUpdate() {
    setUpdateError('')
    setUpdateProgress({ phase: 'downloading' })
    setUpdatePhase('downloading')
    try {
      const result = await api.downloadAppUpdate()
      setUpdatePhase('ready')
      setUpdateProgress({ phase: 'ready', version: result?.version })
      setUpdateModalOpen(true)
      if (result?.version) {
        setAppUpdate(prev => prev ? { ...prev, latestVersion: result.version, hasUpdate: true } : prev)
      }
    } catch (e) {
      setUpdatePhase('error')
      setUpdateError(cleanError(e))
    }
  }

  async function handleInstallAppUpdate() {
    setUpdateError('')
    setUpdatePhase('installing')
    setUpdateProgress({ phase: 'installing' })
    try {
      await api.installAppUpdate()
    } catch (e) {
      // The package is still staged; let the user stop running tasks / retry the install.
      setUpdatePhase('ready')
      setUpdateError(cleanError(e))
    }
  }

  function handleManualAppUpdate() {
    setUpdateModalOpen(false)
    const url = appUpdate?.downloadUrl || appUpdate?.releaseUrl
    if (url) void api.openExternal(url)
  }

  useEffect(() => {
    let alive = true
    const refreshSkills = () => {
      void api.agentSkills(room).then(res => { if (alive) setAgentSkills(res) }).catch(() => {})
    }
    refreshSkills()
    window.addEventListener('focus', refreshSkills)
    return () => {
      alive = false
      window.removeEventListener('focus', refreshSkills)
    }
  }, [room, project?.id, effectiveSubdir])

  const slashOpen = Boolean(slash)
  useEffect(() => {
    if (!slashOpen) return
    let alive = true
    void api.agentSkills(room).then(res => { if (alive) setAgentSkills(res) }).catch(() => {})
    return () => { alive = false }
  }, [slashOpen, room])

  // A preview or lightbox belongs to the room it was opened in; relative links would
  // otherwise resolve against the next room's project.
  useEffect(() => {
    previewSeqRef.current++
    setPreviewOpen(false)
    setPreviewData(null)
    setPreviewErr('')
    setPreviewLoading(false)
    setLightbox(null)
  }, [room])

  const runningKey = (tree?.running || []).map(j => runKey(j.room, j.agent)).sort().join('|')
  useEffect(() => {
    const running = tree?.running || []
    const finished = finishedAgentsByRoom(prevRunningRef.current, running)
    prevRunningRef.current = new Set(running.map(j => runKey(j.room, j.agent)))
    const finishedRooms = Object.keys(finished)
    if (!finishedRooms.length) return
    const focused = document.hasFocus()
    const merge = (old: Record<string, string[]>, rId: string) => {
      const prevList = old[rId] || []
      const add = finished[rId].filter(a => !prevList.includes(a))
      return add.length ? [...prevList, ...add] : prevList
    }
    setUnreadDoneRooms(old => {
      let changed = false
      const next = { ...old }
      for (const rId of finishedRooms) {
        if (rId === room && focused) continue
        const merged = merge(old, rId)
        if (merged !== old[rId]) { next[rId] = merged; changed = true }
      }
      return changed ? next : old
    })
    setJustDoneRooms(old => {
      const next = { ...old }
      for (const rId of finishedRooms) next[rId] = merge(old, rId)
      return next
    })
    for (const rId of finishedRooms) {
      if (doneTimersRef.current[rId]) window.clearTimeout(doneTimersRef.current[rId])
      doneTimersRef.current[rId] = window.setTimeout(() => {
        delete doneTimersRef.current[rId]
        setJustDoneRooms(old => {
          if (!old[rId]) return old
          const next = { ...old }
          delete next[rId]
          return next
        })
      }, 2400)
    }
  }, [runningKey, room])

  useEffect(() => {
    if (!room) return
    setUnreadDoneRooms(old => {
      if (!old[room]) return old
      const next = { ...old }
      delete next[room]
      return next
    })
  }, [room])

  useEffect(() => {
    const onFocus = () => {
      if (!room) return
      setUnreadDoneRooms(old => {
        if (!old[room]) return old
        const next = { ...old }
        delete next[room]
        return next
      })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [room])

  useEffect(() => {
    if (!room) return
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void api.syncRoom(room).catch(() => {})
    }, 15000)
    return () => clearInterval(t)
  }, [room])

  useEffect(() => {
    if (project?.id) setExpandedProjects(prev => (prev[project.id] ? prev : { ...prev, [project.id]: true }))
  }, [project?.id])

  useEffect(() => {
    localStorage.setItem('ominihive:files', showFiles ? '1' : '0')
  }, [showFiles])

  // Room switches already fetch facts via refreshBoardAndFacts; this only covers opening the panel.
  useEffect(() => {
    if (showBoard && room) requestRoomFacts(room, true)
  }, [showBoard])

  useEffect(() => () => {
    const t = factsSched.current.timer
    if (t !== null) window.clearTimeout(t)
  }, [])

  useEffect(() => {
    if (!error) return
    const t = setTimeout(() => setError(''), 6000)
    return () => clearTimeout(t)
  }, [error])

  const roomAgentsKey = agents.join(',')
  useEffect(() => {
    if (!project) return
    for (const a of agents) {
      if (!loadedModels[a] && !loadingModels[a]) void loadModels(a)
    }
  }, [roomAgentsKey, Boolean(project)])
  useEffect(() => { if (project) void loadModels(agent) }, [agent, Boolean(project)])

  const providerModelsByAgent = useMemo(() => {
    const out: Partial<Record<Agent, ModelOption[]>> = {}
    for (const a of allAgents) {
      const pid = providers[a] || ''
      const prov = pid ? ccSwitch?.providers?.[a]?.find(p => p.id === pid) : undefined
      if (prov?.models?.length) {
        out[a] = prov.models
          .filter(m => Boolean(m.id))
          .map(m => ({ id: m.id, label: m.label, isDefault: m.isDefault, efforts: catalog[a]?.[0]?.efforts || [] }))
      }
    }
    return out
  }, [providers, ccSwitch, catalog])

  function effectiveModelsFor(a: Agent): ModelOption[] {
    const fromProvider = providerModelsByAgent[a]
    if (fromProvider?.length) return fromProvider
    return (catalog[a] || []).filter(m => Boolean(m.id))
  }

  const effectiveModels: ModelOption[] = effectiveModelsFor(agent)
  const scopedPicked = getSelectedModel(agent, room, project?.id || '')
  const activeModel = resolveConfiguredModel(effectiveModels, scopedPicked)
  const picked = activeModel?.id || ''
  const rawEffort = getSelectedEffort(agent, picked, room, project?.id || '')
  const effort = activeModel?.efforts?.includes(rawEffort) ? rawEffort : ''

  const ownSkills = agentSkills[agent] || []
  // CC Switch presets are per-app in the database. Showing every app's prompts/skills in the
  // current agent's menu (for example Codex imports under Antigravity) is noise, not a preset.
  const ccPrompts = (ccSwitch?.prompts || []).filter(p => !p.agent || p.agent === agent)
  const ccSkills = (ccSwitch?.skills || []).filter(s => s.agents.includes(agent))
  const slashQuery = slash?.query || ''
  const slashOptions = [
    ...ownSkills.map(s => ({
      id: 'ag:' + s.id,
      title: s.name,
      searchTitle: s.name,
      searchDesc: s.description || '',
      desc: s.source + (s.description ? ' · ' + s.description : ''),
      text: s.kind === 'slash' ? `/${s.name} ` : `$${s.name} `
    })),
    ...ccPrompts.map(p => ({
      id: 'p:' + p.id,
      title: p.name,
      searchTitle: p.name,
      searchDesc: p.description || '',
      desc: 'CC Switch · ' + p.appType + (p.description ? ' · ' + p.description : ''),
      text: p.content
    })),
    ...ccSkills.map(s => ({
      id: 's:' + s.id,
      title: 'Skill: ' + s.name,
      searchTitle: s.name,
      searchDesc: s.description || '',
      desc: 'CC Switch · ' + (s.agents.join('/') || '已启用') + (s.description ? ' · ' + s.description : ''),
      text: `$${s.name} `
    }))
  ]
    .map(o => ({ ...o, score: scoreSlashOption(o.searchTitle, o.searchDesc, slashQuery) }))
    .filter(o => o.score > 0)
    .sort((a, b) => (slashQuery ? b.score - a.score : 0) || a.searchTitle.localeCompare(b.searchTitle))

  useEffect(() => {
    if (!slash) return
    const el = slashMenuRef.current?.querySelector<HTMLElement>('button.focused')
    el?.scrollIntoView({ block: 'nearest' })
  }, [slashIdx, slashQuery, Boolean(slash)])

  useEffect(() => {
    // Change events arrive up to ~16/s while agents stream. Keep one request in flight,
    // coalesce pending scopes into a single trailing refresh, and fetch only what actually
    // changed (e.g. skip tree() & contextUsage() while a room is just streaming text).
    type RefreshFlags = { tree: boolean; messages: boolean; context: boolean }
    let alive = true, inflight = false
    let pending: RefreshFlags | null = null
    let byId = new Map<string, Msg>()
    let sigs: Record<string, string> = {}
    let prevIds: string[] = []
    let lastTreeJson = ''
    let lastCtxJson = ''
    setCtxUsage({})
    async function refresh(flags: RefreshFlags = { tree: true, messages: true, context: true }) {
      const wantTree = flags.tree
      const wantMessages = Boolean(room && flags.messages)
      const wantContext = Boolean(room && flags.context)
      if (!wantTree && !wantMessages && !wantContext) return
      if (inflight) {
        pending = {
          tree: Boolean(pending?.tree || wantTree),
          messages: Boolean(pending?.messages || wantMessages),
          context: Boolean(pending?.context || wantContext)
        }
        return
      }
      inflight = true
      try {
        const [t, delta, ctx] = await Promise.all([
          wantTree ? api.tree() : Promise.resolve(null),
          wantMessages ? api.messagesDelta(room, sigs) : Promise.resolve(null),
          wantContext ? api.contextUsage(room).catch(() => ({})) : Promise.resolve(null)
        ])
        if (!alive) return
        if (ctx !== null) {
          const ctxJson = JSON.stringify(ctx)
          if (ctxJson !== lastCtxJson) { lastCtxJson = ctxJson; setCtxUsage(ctx) }
        }
        if (t !== null) {
          const treeJson = JSON.stringify(t)
          if (treeJson !== lastTreeJson) { lastTreeJson = treeJson; setTree(t) }
        }
        if (delta !== null) {
          const nextById = new Map<string, Msg>()
          const nextSigs: Record<string, string> = {}
          for (const row of delta.rows) {
            const { sig, ...msg } = row
            nextById.set(msg.id, msg)
            nextSigs[msg.id] = sig
          }
          const orderChanged = delta.ids.length !== prevIds.length || delta.ids.some((id, i) => id !== prevIds[i])
          const changed = delta.rows.length > 0 || delta.ids.length !== byId.size || orderChanged
          const list: Msg[] = []
          for (const id of delta.ids) {
            const msg = nextById.get(id) || byId.get(id)
            if (!msg) continue
            if (!nextById.has(id)) { nextById.set(id, msg); nextSigs[id] = sigs[id] }
            list.push(msg)
          }
          const promoted = prevIds.length > 0 ? detectPromotedBottomReply(prevIds, list) : null
          prevIds = delta.ids
          byId = nextById
          sigs = nextSigs
          if (promoted && scroll.current) {
            const sc = scroll.current
            const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 140
            if (nearBottom) {
              scrollToBottomPending.current = true
              setPromotedNotice(null)
            } else {
              setPromotedNotice(promoted)
            }
          }
          if (changed || !messagesLoadedRef.current) { setMessages(list); messagesLoadedRef.current = true }
          setMessagesRoom(room)
        }
        if (t && !t.rooms.some(r => r.id === room) && t.rooms.length) setRoom(t.rooms.find(r => !r.parent_room)?.id || '')
      } catch (e) {
        if (alive) setError(cleanError(e))
      } finally {
        inflight = false
        if (alive && pending) {
          const next = pending
          pending = null
          void refresh(next)
        }
      }
    }
    messagesLoadedRef.current = false
    void refresh({ tree: true, messages: true, context: true })
    refreshBoardAndFacts(room, true)
    const off = api.listen(scope => {
      if (!scope) {
        void refresh({ tree: true, messages: true, context: true })
        refreshBoardAndFacts(room)
        return
      }
      const needTree = Boolean(scope.tree)
      const needMessages = Boolean(room && (scope.allMessages || scope.messageRooms?.includes(room)))
      const needContext = Boolean(room && (scope.allContext || scope.contextRooms?.includes(room)))
      if (needTree || needMessages || needContext) {
        void refresh({ tree: needTree, messages: needMessages, context: needContext })
      }
      if (scope.board) refreshBoardAndFacts(room)
    })
    return () => { alive = false; off() }
  }, [room])

  useEffect(() => {
    localStorage.setItem('room', room)
    setMention(null)
    setSlash(null)
    setFindOpen(false)
    setFindQuery('')
    setFindIdx(0)
    setVisibleMsgLimit(40)
    setError('')
    setPromotedNotice(null)
    setJumpFlashId('')
    scrollToBottomPending.current = true
  }, [room])

  useEffect(() => {
    setFindIdx(0)
  }, [findQuery])

  useEffect(() => {
    if (!findOpen || !activeFindMsgId || !scroll.current) return
    const targetEl = scroll.current.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(activeFindMsgId)}"]`)
    targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [findOpen, activeFindMsgId, findIdx])

  useEffect(() => {
    if (scrollToBottomPending.current && messagesRoom === room && scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
      scrollToBottomPending.current = false
    }
  }, [messages, messagesRoom, room])

  function stopActiveTargets() {
    if (!room) return
    const busySelected = activeTargets.filter(a => busyAgents.has(a))
    if (busySelected.length === 1) {
      void api.stop(room, busySelected[0])
    } else if (busySelected.length > 1) {
      for (const a of busySelected) void api.stop(room, a)
    } else if (anyBusy) {
      void api.stop(room)
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        const hasBlockingOverlay = Boolean(
          fileMenu ||
          lightbox ||
          membersOpen ||
          importOpen ||
          findOpen ||
          quickJumpOpen ||
          editingProject ||
          editingRoom ||
          mention ||
          slash ||
          document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]')
        )
        if (shouldStopOnEscape({
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          defaultPrevented: e.defaultPrevented,
          isComposing: e.isComposing,
          keyCode: e.keyCode,
          inChatView: Boolean(room),
          hasRoom: Boolean(room),
          canStop: anyBusy,
          hasBlockingOverlay
        })) {
          e.preventDefault()
          stopActiveTargets()
        }
        return
      }
      const primaryMod = isMac ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey)
      // macOS Finder: Option+Command+C (Windows/Linux: Ctrl+Alt+C) copies the absolute path.
      if (primaryMod && e.altKey && !e.shiftKey && e.code === 'KeyC') {
        const roomWorkDir = project?.dir
          ? (effectiveSubdir
              ? project.dir.replace(/[\\/]+$/, '') + (project.dir.includes('\\') && !project.dir.includes('/') ? '\\' : '/') + effectiveSubdir
              : project.dir)
          : ''
        const targetPath =
          hoveredPathRef.current ||
          selectedFilePathRef.current ||
          (previewOpen ? previewData?.path : '') ||
          roomWorkDir
        if (targetPath) {
          e.preventDefault()
          void copyAbsPath(targetPath)
        }
        return
      }
      if (!primaryMod || e.altKey) return
      if (tabs.length > 1 && /^[1-9]$/.test(e.key)) {
        const tab = tabs[Number(e.key) - 1]
        if (tab) { e.preventDefault(); setRoom(tab.id) }
        return
      }
      if (e.key === 'k' || e.key === 'K') { e.preventDefault(); setQuickJumpOpen(v => !v) }
      else if (e.key === 'f' || e.key === 'F') {
        if (room) { e.preventDefault(); setFindOpen(true) }
      }
      else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); void newRoom() }
      else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); void add() }
      else if (e.key === '/') { e.preventDefault(); setCollapsed(c => !c) }
      else if (e.key === '.') { e.preventDefault(); if (room && anyBusy) stopActiveTargets() }
      else if (e.key === '1') { e.preventDefault(); updateTargets(['Codex']) }
      else if (e.key === '2') { e.preventDefault(); updateTargets(['Claude']) }
      else if (e.key === '3') { e.preventDefault(); updateTargets(['Antigravity']) }
      else if (e.key === '4') { e.preventDefault(); toggleAll() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function add() {
    try {
      const id = await api.add()
      if (id) {
        const t = await api.tree()
        setTree(t)
        const targetRoom = t.rooms.find(r => !r.parent_room && r.project === id)
        if (targetRoom) setRoom(targetRoom.id)
      }
    } catch (e) { setError(cleanError(e)) }
  }

  async function createRoomWithConsensus(pid: string, scope: 'shared' | 'own') {
    try {
      setNewRoomChoice(null)
      setRoom(await api.room(pid, scope))
    } catch (e) { setError(cleanError(e)) }
  }

  async function newRoom(projectId?: string) {
    const pid = projectId || project?.id
    if (!pid) return
    const loaded = Object.values(boardsByRoom).find(b => b.project === pid)
    let count = loaded
      ? (loaded.scope === 'own'
          ? Number(loaded.projectItemCount) || 0
          : loaded.items.filter(i => i.scope === 'project' && i.status !== 'resolved').length)
      : 0
    if (!loaded) {
      const anyRoom = tree?.rooms.find(r => !r.parent_room && r.project === pid)?.id
      if (anyRoom) {
        try {
          const b = await api.boardGet(anyRoom)
          count = b.scope === 'own'
            ? Number(b.projectItemCount) || 0
            : b.items.filter(i => i.status !== 'resolved').length
        } catch {}
      }
    }
    if (count > 0) {
      const projectName = tree?.projects.find(p => p.id === pid)?.name || (project?.id === pid ? project?.name : '') || ''
      setNewRoomChoice({ projectId: pid, projectName, count })
      return
    }
    await createRoomWithConsensus(pid, 'shared')
  }

  async function commitRenameProject(id: string) {
    if (renameCancelRef.current) { renameCancelRef.current = false; return }
    const name = editProjectName.trim()
    setEditingProject('')
    if (!name) return
    try { await api.renameProject(id, name) }
    catch (e) { setError(cleanError(e)) }
  }

  function cancelRenameProject() {
    renameCancelRef.current = true
    setEditingProject('')
  }

  async function reorderProjectList(dragId: string, targetId: string, pos: 'before' | 'after') {
    if (!dragId || !targetId || dragId === targetId || !tree?.projects?.length) return
    const list = [...tree.projects]
    const fromIdx = list.findIndex(p => p.id === dragId)
    if (fromIdx < 0) return
    const [moved] = list.splice(fromIdx, 1)
    let toIdx = list.findIndex(p => p.id === targetId)
    if (toIdx < 0) return
    if (pos === 'after') toIdx += 1
    list.splice(toIdx, 0, moved)
    const nextIds = list.map(p => p.id)
    setTree(old => old ? { ...old, projects: list } : old)
    try { await api.reorderProjects(nextIds) }
    catch (e) { setError(cleanError(e)) }
  }

  async function selectRoomSubdir(nextSubdir: string) {
    if (!room) return
    try {
      const saved = await api.setRoomSubdir(room, nextSubdir)
      setTree(old => old ? {
        ...old,
        rooms: old.rooms.map(r => r.id === room ? { ...r, subdir: saved } : r)
      } : old)
      const hasSession = Boolean(tree?.sessions?.some(s => s.room === room))
      const label = saved ? `子文件夹 ${saved}` : '项目根目录'
      showToast(hasSession ? `工作目录已切换至${label}（若需切换已有会话上下文，请重置会话）` : `工作目录已切换至${label}`)
    } catch (e) {
      showToast(cleanError(e), 'error')
    }
  }

  async function renameRoom(id: string, rawTitle: string) {
    const title = rawTitle.trim()
    if (!title) return
    try { await api.renameRoom(id, title) }
    catch (e) { setError(cleanError(e)) }
  }

  /** Sidebar inline rename of a discussion. */
  async function commitRename(id: string) {
    if (renameCancelRef.current) { renameCancelRef.current = false; return }
    setEditingRoom('')
    await renameRoom(id, editTitle)
  }

  function cancelRenameRoom() {
    renameCancelRef.current = true
    setEditingRoom('')
  }

  async function remove(kind: 'project' | 'room', id: string) {
    try {
      const t = await api.remove(kind, id)
      setTree(old => old ? { ...old, ...t } : old)
      if (!t.rooms.some(r => r.id === room)) {
        setRoom(t.rooms.find(r => !r.parent_room && r.project === project?.id)?.id || t.rooms.find(r => !r.parent_room)?.id || '')
      }
    } catch (e) { setError(cleanError(e)) }
  }

  function detectTriggers(val: string, cursor: number | null) {
    const pos = cursor ?? val.length
    // Caret on (or right after) an @mention inspects that agent: its model, access and context follow.
    const tokenRe = /@([A-Za-z0-9_-]+)/g
    for (let mm = tokenRe.exec(val); mm; mm = tokenRe.exec(val)) {
      const start = mm.index, end = start + mm[0].length
      if (pos < start) break
      if (pos <= end) {
        const hit = agents.find(a => a.toLowerCase() === mm![1].toLowerCase())
        if (hit) setInspected(hit)
        break
      }
    }
    const before = val.slice(0, pos)
    const m = before.match(/(?:^|\s)@([a-z0-9_-]*)$/i)
    const exactKnown = m && (m[1].toLowerCase() === 'all' || allAgents.some(a => a.toLowerCase() === m[1].toLowerCase()))
    if (!directAgent && m && !exactKnown) {
      setMention({ start: pos - m[1].length - 1, end: pos, query: m[1] })
      setMentionIdx(0)
      setSlash(null)
      return
    }
    setMention(null)
    // Only trigger slash/skill menu at start of line or after whitespace, with ASCII command/skill slugs
    // so file paths (`~/.agents/...`, `/Users/lin/...`) and Chinese prose never hijack the popup.
    const s = before.match(/(?:^|\s)\/([a-zA-Z0-9_:-]{0,40})$/)
    if (s) {
      setSlash({ start: pos - s[1].length - 1, end: pos, query: s[1] })
      setSlashIdx(0)
      return
    }
    setSlash(null)
  }

  function insertSlash(text: string) {
    if (!slash) return
    const next = input.slice(0, slash.start) + text + input.slice(slash.end)
    setInput(next)
    const nextPos = slash.start + text.length
    setSlash(null)
    requestAnimationFrame(() => {
      textarea.current?.focus()
      textarea.current?.setSelectionRange(nextPos, nextPos)
    })
  }

  function insertMention(choice: 'all' | Agent) {
    if (choice !== 'all') {
      if (!agents.includes(choice)) updateRoomMembers([...agents, choice])
      setInspected(choice)
    }
    const tag = '@' + choice + ' '
    if (mention) {
      const next = input.slice(0, mention.start) + tag + input.slice(mention.end)
      setInput(next)
      const nextPos = mention.start + tag.length
      setMention(null)
      requestAnimationFrame(() => {
        textarea.current?.focus()
        textarea.current?.setSelectionRange(nextPos, nextPos)
      })
      return
    }
    setInput(tag + input)
    setMention(null)
    textarea.current?.focus()
  }

  function selectRecipients(next: Agent[]) {
    updateTargets(next)
    if (parsedMentions.agents.length) setInput(replaceDraftRecipients(input, next))
  }

  function toggleMember(a: Agent) {
    const selected = activeTargets.includes(a)
    selectRecipients(selected ? activeTargets.filter(member => member !== a) : [...activeTargets, a])
    if (!selected) setInspected(a)
  }

  function toggleAll(focusInput = true) {
    const pool = readyAgents.length ? readyAgents : agents
    selectRecipients(pool.every(a => activeTargets.includes(a)) ? [] : pool)
    if (focusInput) textarea.current?.focus()
  }

  function toggleContextMode(targetRoom = room) {
    if (!targetRoom) return
    setContextModeMap(prev => {
      const nextMode: 'shared' | 'isolated' = prev[targetRoom] === 'isolated' ? 'shared' : 'isolated'
      const updated = { ...prev, [targetRoom]: nextMode }
      localStorage.setItem('ominihive:context-mode', JSON.stringify(updated))
      showToast(nextMode === 'isolated' ? '已切为盲测独立模式（不带入其他 Agent 与黑板）' : '已切回上下文共享模式')
      return updated
    })
  }

  function setContextModeFor(mode: 'shared' | 'isolated', targetRoom = room) {
    if (!targetRoom) return
    setContextModeMap(prev => {
      if (prev[targetRoom] === mode) return prev
      const updated = { ...prev, [targetRoom]: mode }
      localStorage.setItem('ominihive:context-mode', JSON.stringify(updated))
      return updated
    })
  }

  function refreshBoardAndFacts(targetRoom = room, immediate = false) {
    if (!targetRoom) return
    api.boardGet(targetRoom).then(setRoomBoard).catch(() => {})
    requestRoomFacts(targetRoom, immediate)
  }

  // Workspace facts (git snapshot) only feed the board panel footer: skip them while the panel is closed,
  // keep at most one request in flight, and throttle bursts of `changed` events during agent streaming.
  function requestRoomFacts(targetRoom: string, immediate = false) {
    const s = factsSched.current
    if (!targetRoom || !showBoardRef.current) return
    s.room = targetRoom
    if (s.inflight) { s.pending = true; return }
    const wait = immediate ? 0 : s.last + FACTS_MIN_INTERVAL_MS - Date.now()
    if (wait > 0) {
      if (s.timer === null) s.timer = window.setTimeout(() => { s.timer = null; requestRoomFacts(s.room, true) }, wait)
      return
    }
    if (s.timer !== null) { window.clearTimeout(s.timer); s.timer = null }
    s.inflight = true
    s.last = Date.now()
    const requested = s.room
    api.roomFacts(requested)
      .then(f => { if (factsSched.current.room === requested) setRoomFacts(f) })
      .catch(() => {})
      .finally(() => {
        s.inflight = false
        if (s.pending) { s.pending = false; requestRoomFacts(s.room) }
      })
  }

  function extractPinSnippet(raw: string): string {
    const clean = String(raw || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .split(/\r?\n/)
      .map(l => l.replace(/^#+\s*/, '').replace(/^[-*•>\s]+/, '').replace(/\s+/g, ' ').trim())
      .find(l => l.length >= 6)
    const picked = clean || String(raw || '').replace(/\s+/g, ' ').trim()
    return picked.slice(0, 180)
  }

  async function handlePinToBoard(rawText: string, sourceAgent = '', msgId = '', category: BoardCategory = 'decision') {
    if (!room) return
    const content = extractPinSnippet(rawText)
    if (!content) return
    try {
      const res = await api.boardAddItem(parentId, {
        category,
        content,
        source_agent: sourceAgent,
        source_msg_id: msgId,
        pinned: true
      })
      setRoomBoard(res.board)
      showToast('已钉入项目共识黑板')
    } catch (e) {
      showToast(cleanError(e), 'error')
    }
  }

  const distillEngines: DistillEngineOption[] = useMemo(() => {
    const supported: Array<'Codex' | 'Claude' | 'Kimi'> = ['Codex', 'Claude', 'Kimi']
    return supported.map(ag => ({
      agent: ag,
      available: Boolean(tree?.agents?.[ag]),
      models: (catalog[ag] || []).map(m => ({ id: m.id, label: m.label, isDefault: m.isDefault }))
    }))
  }, [tree?.agents, catalog])

  function updateDistillPref(next: DistillPref) {
    setDistillPref(next)
    localStorage.setItem('ominihive:board-distill-pref', JSON.stringify(next))
  }

  async function handleDistillBoard() {
    if (!room || boardDistilling) return
    setBoardDistilling(true)
    try {
      const res = await api.boardDistill(room, {
        agent: distillPref.agent || '',
        model: distillPref.model || '',
        modelLabel: distillPref.modelLabel || ''
      })
      setRoomBoard(res.board)
      showToast(`已通过 ${res.distilledBy || res.engine || 'AI'} 提炼 ${res.addedCount} 条共识`)
    } catch (e) {
      showToast(cleanError(e), 'error')
    } finally {
      setBoardDistilling(false)
    }
  }

  function toggleBoardDrawer() {
    setShowBoard(prev => {
      const next = !prev
      localStorage.setItem('ominihive:board', next ? '1' : '0')
      if (next) setShowFiles(false)
      return next
    })
  }

  function buildPrefs(forRoom: string = room, extraAgents: Agent[] = []): AgentPrefs {
    const forProject = tree?.rooms.find(r => r.id === forRoom)?.project || project?.id || ''
    return buildPrefsFor(agents, forRoom, extraAgents, providerModelsByAgent, forProject)
  }

  function findUnconfiguredAgent(targetList: Agent[]): Agent | null {
    for (const a of targetList) {
      if (tree && !tree.agents[a]) return a
      if (loadedModels[a] && effectiveModelsFor(a).length === 0) return a
    }
    return null
  }

  function unconfiguredMessage(a: Agent): string {
    return tree && !tree.agents[a]
      ? `${a} 尚未安装 CLI，不可用`
      : a === 'OhMyPi'
        ? '未读取到 OhMyPi 模型，请在终端用 omp models 检查可用模型'
        : `${a} 尚未配置可用模型，请先完成配置后再使用`
  }

  async function addImageFiles(files: FileList | File[]) {
    const targetRoom = room
    if (!targetRoom) return
    const all = Array.from(files)
    const list = all.slice(0, Math.max(0, 8 - images.length))
    if (list.length < all.length) setError(`每条消息最多 8 个附件，已忽略 ${all.length - list.length} 个`)
    for (const file of list) {
      if (file.size > 25 * 1024 * 1024) {
        setError(`文件「${file.name}」超过 25MB 限制`)
        continue
      }
      const isImage = file.type.startsWith('image/')
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
      })
      if (dataUrl) {
        setImages(prev => prev.length >= 8 ? prev : [...prev, { id: Math.random().toString(36).slice(2), name: file.name || (isImage ? 'image.png' : 'file'), dataUrl, isImage }], targetRoom)
      }
    }
  }

  function resolveCurrentDraft() {
    const defaultAttText = images.length && images.every(i => i.isImage) ? '请查看附带的图片' : '请查看附带的文件'
    const baseInput = input || (images.length && !quotes.length ? defaultAttText : '')
    const raw = composeMessageWithQuotes(baseInput, quotes, LEADING_MENTIONS_RE)
    if (!raw.trim() || !room || !activeTargets.length) return null
    const pool = readyAgents.length ? readyAgents : agents
    const sendTargets: Agent[] | 'all' = directAgent ? [directAgent] : parsedMentions.isAll
      ? 'all'
      : (parsedMentions.agents.length ? parsedMentions.agents : activeTargets)
    const targetList: Agent[] = sendTargets === 'all' ? pool : sendTargets
    return {
      id: 'q-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      room,
      raw,
      targets: sendTargets,
      targetList,
      images: images.map(i => ({ name: i.name, dataUrl: i.dataUrl }))
    }
  }

  function restoreSentDraft(payload: { room: string; raw: string; images: { name: string; dataUrl: string }[] }) {
    // Never overwrite something the user typed while the request was in flight.
    setDrafts(prev => (prev[payload.room] ? prev : { ...prev, [payload.room]: payload.raw }))
    if (payload.images.length) {
      setImages(prev => prev.length ? prev : payload.images.map(img => ({
        id: Math.random().toString(36).slice(2),
        name: img.name,
        dataUrl: img.dataUrl,
        isImage: img.dataUrl.startsWith('data:image/')
      })), payload.room)
    }
  }

  async function dispatchPayload(payload: {
    room: string
    raw: string
    targets: Agent | Agent[] | 'all'
    targetList: Agent[]
    images: { name: string; dataUrl: string }[]
    restoreOnFail?: boolean
  }) {
    const unconfigured = findUnconfiguredAgent(payload.targetList)
    if (unconfigured) {
      const msg = unconfiguredMessage(unconfigured)
      setError(msg)
      // A direct send clears the composer before this check; put the text back instead of
      // making a long prompt disappear just because the model is not configured yet.
      if (payload.restoreOnFail) restoreSentDraft(payload)
      return msg
    }
    setError('')
    setMention(null)
    setSlash(null)
    if (payload.targetList.length) updateTargets(payload.targetList, payload.room)
    if (payload.room === room) scrollToBottomPending.current = true
    try {
      const mode: 'shared' | 'isolated' = contextModeMap[payload.room] === 'isolated' ? 'isolated' : 'shared'
      await api.send(payload.room, payload.raw, agentWrite, buildPrefs(payload.room, payload.targetList), effort, payload.targets, payload.images, { contextMode: mode, directAccess: directModes[payload.room] })
      setFreshSessions(prev => {
        let changed = false
        const next = { ...prev }
        for (const a of payload.targetList) {
          const k = payload.room + ':' + a
          if (next[k]) { delete next[k]; changed = true }
        }
        return changed ? next : prev
      })
      return true as const
    } catch (e) {
      const message = cleanError(e)
      setError(message)
      if (payload.restoreOnFail) restoreSentDraft(payload)
      return message || '发送失败'
    }
  }

  function enqueueCurrent() {
    const item = resolveCurrentDraft()
    if (!item) return
    const unconfigured = findUnconfiguredAgent(item.targetList)
    if (unconfigured) {
      setError(unconfiguredMessage(unconfigured))
      return
    }
    historyIdxRef.current = -1
    historyDraftRef.current = ''
    setInput('')
    setImages([])
    setQuotes([])
    setMention(null)
    setSlash(null)
    sendQueue.enqueue(item)
  }

  async function interruptAndSend(queuedItem?: QueuedMessage<Agent>) {
    const item = queuedItem || resolveCurrentDraft()
    if (!item) return
    const unconfigured = findUnconfiguredAgent(item.targetList)
    if (unconfigured) {
      setError(unconfiguredMessage(unconfigured))
      return
    }
    if (!queuedItem) {
      historyIdxRef.current = -1
      historyDraftRef.current = ''
      setInput('')
      setImages([])
      setQuotes([])
      setMention(null)
      setSlash(null)
    }
    // Put at the front of the room queue so it fires immediately once the interrupted agent stops.
    sendQueue.prioritize(item)
    const runningSet = new Set((tree?.running || []).filter(j => j.room === item.room).map(j => j.agent))
    const toStop = item.targetList.filter(a => runningSet.has(a))
    if (toStop.length) {
      await Promise.all(toStop.map(a => api.stop(item.room, a).catch(() => {})))
    }
  }

  /** Pull a queued message back into the main composer so the user can revise it and press Enter. */
  function restoreQueuedToComposer(roomId: string, itemId: string, opts?: { focus?: boolean; applyTargets?: boolean }) {
    const target = sendQueue.remove(roomId, itemId)
    if (!target) return
    // Merge into whatever is already being typed instead of silently discarding the queued text.
    setDrafts(prev => {
      const cur = prev[roomId] || ''
      return { ...prev, [roomId]: cur.trim() ? cur.trimEnd() + '\n' + target.raw : target.raw }
    })
    if (target.images?.length) {
      setImages(prev => [...prev, ...target.images.map(img => ({
        id: Math.random().toString(36).slice(2),
        name: img.name,
        dataUrl: img.dataUrl,
        isImage: img.dataUrl.startsWith('data:image/')
      }))].slice(0, 8), roomId)
    }
    if (opts?.applyTargets && target.targetList.length) updateTargets(target.targetList, roomId)
    historyIdxRef.current = -1
    historyDraftRef.current = ''
    setMention(null)
    setSlash(null)
    if (opts?.focus) {
      requestAnimationFrame(() => {
        const el = textarea.current
        if (!el) return
        el.focus()
        const end = el.value.length
        el.setSelectionRange(end, end)
      })
    }
  }

  function cancelQueued(roomId: string, itemId: string, restore = false) {
    if (restore) restoreQueuedToComposer(roomId, itemId)
    else sendQueue.remove(roomId, itemId)
  }

  function editQueuedInComposer(roomId: string, itemId: string) {
    restoreQueuedToComposer(roomId, itemId, { focus: true, applyTargets: true })
  }

  async function send(overrideText?: string, overrideTarget?: Agent | Agent[] | 'all') {
    const defaultAttText = images.length && images.every(i => i.isImage) ? '请查看附带的图片' : '请查看附带的文件'
    const baseInput = (overrideText ?? input) || (images.length && (!quotes.length || overrideText !== undefined) ? defaultAttText : '')
    const raw = overrideText !== undefined
      ? baseInput
      : composeMessageWithQuotes(baseInput, quotes, LEADING_MENTIONS_RE)
    if (!raw.trim() || !room) return
    const pool = readyAgents.length ? readyAgents : agents
    const parsedRaw = overrideText ? parseMentionedAgents(raw, pool) : parsedMentions
    const sendTargets = directAgent ? [directAgent] : overrideTarget ?? (parsedRaw.isAll ? pool : (parsedRaw.agents.length ? parsedRaw.agents : activeTargets))
    const sentList: Agent[] = sendTargets === 'all'
      ? pool
      : (Array.isArray(sendTargets) ? sendTargets : [sendTargets])
    if (!sentList.length) { showToast('请先选择发送对象'); return }
    // Validate before clearing the composer: an unconfigured model must not discard the draft.
    const unconfigured = findUnconfiguredAgent(sentList)
    if (unconfigured) { setError(unconfiguredMessage(unconfigured)); return }
    // If any target agent is currently busy and this is a normal user send, follow the user's busySendMode.
    if (!overrideText && sentList.some(a => busyAgents.has(a))) {
      if (busySendMode === 'interrupt') void interruptAndSend()
      else enqueueCurrent()
      return
    }
    const sendImages = overrideText ? [] : images.map(i => ({ name: i.name, dataUrl: i.dataUrl }))
    if (!overrideText) {
      historyIdxRef.current = -1
      historyDraftRef.current = ''
      setInput('')
      setImages([])
      setQuotes([])
    }
    await dispatchPayload({
      room,
      raw,
      targets: sendTargets,
      targetList: sentList,
      images: sendImages,
      restoreOnFail: !overrideText
    })
  }

  function handleRetry(a: Agent, msgId: string) {
    // Retry the user message that triggered this reply (the nearest one before it).
    const idx = roomMessages.findIndex(m => m.id === msgId)
    if (idx < 0) return
    const lastUser = [...roomMessages.slice(0, idx)].reverse().find(m => m.author === '我')
    if (!lastUser) return
    // Synced messages may carry the <group_context>/<user_task> envelope; resend only the task.
    const task = parseUserBody(lastUser.body).display.replace(LEADING_MENTIONS_RE, '').trim()
    if (task) void send('@' + a + ' ' + task, a)
  }

  function addComposerQuote(rawText: string, sourceLabel?: string, targetRoom = room, automatic = false) {
    if (!room) return
    const text = normalizeQuoteText(rawText)
    if (!text) return
    const newId = 'qt-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6)
    let focusQuoteId: string | null = null
    setQuotes(prev => {
      const existing = prev.find(q => q.text === text && q.sourceLabel === sourceLabel)
      if (existing) {
        if (prev.length >= 2 || existing.comment) focusQuoteId = existing.id
        return prev
      }
      if (automatic && prev.length >= 6) return prev
      const next = [
        ...prev.slice(-5),
        { id: newId, text, ...(sourceLabel ? { sourceLabel } : {}) }
      ]
      if (next.length >= 2) focusQuoteId = newId
      return next
    }, targetRoom)
    requestAnimationFrame(() => {
      if (focusQuoteId) {
        setActiveQuoteId(focusQuoteId)
        requestAnimationFrame(() => quoteInputRefs.current[focusQuoteId!]?.focus())
      } else {
        textarea.current?.focus()
      }
    })
  }

  async function openDirect(a: Agent, fromAvatar = false) {
    const origin = room
    const quote = pendingQuote.current
    pendingQuote.current = ''
    setDmPicker(false)
    try {
      const existing = tree?.rooms.some(r => r.parent_room === parentId && r.dm_agent === a)
      const withExchange = !quote && origin === parentId && (fromAvatar || !existing)
      const { id, exchange } = await api.directRoom(parentId, a, withExchange)
      const nextTree = await api.tree()
      if (activeRoomRef.current !== origin) return
      setTree(nextTree)
      setClosedTabs(prev => prev.filter(t => t !== id))
      if (quote || exchange) addComposerQuote(quote || exchange, '主讨论 · ' + (parentRoom?.title || ''), id, !quote)
      setRoom(id)
    } catch (error) { showToast(cleanError(error), 'error') }
  }

  function bringToParent(text: string) {
    if (!directAgent || !text.trim()) return
    const quote = '> [来自与 ' + directAgent + ' 的私聊]\n' + text.trim().split('\n').map(line => '> ' + line).join('\n')
    setDrafts(prev => ({ ...prev, [parentId]: [prev[parentId], quote].filter(Boolean).join('\n\n') }))
    setRoom(parentId)
    requestAnimationFrame(() => textarea.current?.focus())
  }

  function updateQuoteComment(quoteId: string, comment: string) {
    setQuotes(prev => prev.map(q => q.id === quoteId ? { ...q, comment } : q))
  }

  function insertIntoComposer(snippet: string) {
    if (!room || !snippet) return
    const parsedQuote = parseStandaloneQuoteBlock(snippet)
    if (parsedQuote) {
      addComposerQuote(parsedQuote.text, parsedQuote.sourceLabel)
      return
    }
    setDrafts(prev => ({
      ...prev,
      [room]: appendQuotedToDraft(prev[room] || '', snippet)
    }))
    requestAnimationFrame(() => {
      const el = textarea.current
      if (!el) return
      el.focus()
      const end = el.value.length
      el.setSelectionRange(end, end)
    })
  }

  async function handleResume(overrideTargets?: Agent[]) {
    if (!room) return
    const list = (overrideTargets && overrideTargets.length ? overrideTargets : resumableTargets)
      .filter(a => !busyAgents.has(a))
    if (!list.length) return
    const unconfigured = findUnconfiguredAgent(list)
    if (unconfigured) {
      setError(unconfiguredMessage(unconfigured))
      return
    }
    setError('')
    setMention(null)
    setSlash(null)
    scrollToBottomPending.current = true
    try {
      await api.resume(room, agentWrite, buildPrefs(room, list), effort, list, { contextMode, directAccess: directModes[room] })
    } catch (e) {
      setError(cleanError(e))
    }
  }

  const hasAnyRunning = Boolean(tree?.running?.length)
  useEffect(() => {
    setStallNow(Date.now())
    const id = setInterval(() => setStallNow(Date.now()), hasAnyRunning ? 15000 : 60000)
    return () => clearInterval(id)
  }, [hasAnyRunning])

  useEffect(() => {
    if (!copyToast) return
    const t = setTimeout(() => setCopyToast(null), copyToast.kind === 'error' ? 2600 : 1800)
    return () => clearTimeout(t)
  }, [copyToast])

  useEffect(() => {
    if (!fileMenu) return
    const close = () => setFileMenu(null)
    // Capture phase + stopPropagation: Esc closes only the menu, not a lightbox underneath it.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setFileMenu(null) } }
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [fileMenu])

  async function handlePreviewFile(targetPath: string) {
    if (!targetPath) return
    // Only the latest request may update the panel (a slow large file must not replace a newer one).
    const seq = ++previewSeqRef.current
    // Folder links should leave any existing preview (including scroll position) alone.
    const pending = window.setTimeout(() => {
      if (seq !== previewSeqRef.current) return
      setPreviewOpen(true)
      setPreviewLoading(true)
      setPreviewErr('')
    }, 180)
    try {
      const res = await api.previewFile(room, targetPath)
      if (seq !== previewSeqRef.current) return
      if (res.kind === 'directory') {
        if (!previewData) setPreviewOpen(false)
        void openFromMenu(res.path, false)
        return
      }
      setPreviewOpen(true)
      setPreviewErr('')
      setPreviewData(res)
    } catch (e) {
      if (seq !== previewSeqRef.current) return
      setPreviewOpen(true)
      setPreviewData(null)
      setPreviewErr(cleanError(e))
    } finally {
      window.clearTimeout(pending)
      if (seq === previewSeqRef.current) setPreviewLoading(false)
    }
  }

  /** `extra.dataUrl` lets in-memory images (composer drafts) offer "copy image" without a file path. */
  function handleFileContextMenu(e: React.MouseEvent, absPath: string, allowPreview = true, extra?: { dataUrl?: string }) {
    const dataUrl = extra?.dataUrl
    if (!absPath && !dataUrl) return
    e.preventDefault()
    e.stopPropagation()
    const isImage = Boolean(dataUrl) || IMAGE_PATH_RE.test(absPath)
    const itemCount = (isImage ? 1 : 0) + (absPath ? 3 + (allowPreview ? 1 : 0) : 0)
    const menuW = 180
    const menuH = itemCount * 34 + 6
    const x = Math.min(e.clientX, window.innerWidth - menuW - 8)
    const y = Math.min(e.clientY, window.innerHeight - menuH - 8)
    setFileMenu({ x: Math.max(8, x), y: Math.max(8, y), path: absPath, allowPreview: allowPreview && Boolean(absPath), isImage, dataUrl })
  }

  async function copyImageFromMenu(menu: { path: string; dataUrl?: string }) {
    setFileMenu(null)
    try {
      await copyImageToClipboard({ path: menu.path, dataUrl: menu.dataUrl }, room)
      showToast('已复制图片')
    } catch (err) {
      showToast(cleanError(err), 'error')
    }
  }

  async function copyAbsPath(absPath: string) {
    if (!absPath) return
    setFileMenu(null)
    // The main process may find the file under a sub-workspace the agent had cd'ed into.
    const real = await api.resolvePath(absPath, room).catch(() => '')
    await writeClipboardText(real || absPath)
    showToast(real ? '已复制绝对路径' : '已复制路径（文件不存在）')
  }

  async function openFromMenu(targetPath: string, reveal: boolean) {
    setFileMenu(null)
    const ok = await (reveal ? api.revealPath(targetPath, room) : api.openPath(targetPath, room)).catch(() => false)
    if (!ok) showToast('找不到文件：' + targetPath.split(/[/\\]/).slice(-2).join('/'), 'error')
  }

  function handleOpenLightbox(items: LightboxImageItem[], index: number) {
    if (!items.length) return
    setLightbox({ items, index: Math.max(0, Math.min(index, items.length - 1)) })
  }

  function handleJumpToMessage(targetId: string) {
    if (!targetId) return
    const idx = roomMessages.findIndex(x => x.id === targetId)
    if (idx < 0) return
    const needed = roomMessages.length - idx + 4
    const needsExpand = needed > visibleMsgLimit
    if (needsExpand) setVisibleMsgLimit(needed)
    const locate = () => {
      const targetEl = scroll.current?.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(targetId)}"]`)
      if (!targetEl) return
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setJumpFlashId(targetId)
      if (jumpFlashTimerRef.current !== null) window.clearTimeout(jumpFlashTimerRef.current)
      jumpFlashTimerRef.current = window.setTimeout(() => {
        setJumpFlashId(curr => (curr === targetId ? '' : curr))
        jumpFlashTimerRef.current = null
      }, 1500)
    }
    if (needsExpand) {
      requestAnimationFrame(() => requestAnimationFrame(locate))
    } else {
      requestAnimationFrame(locate)
    }
  }

  // AgentMessage is memoized and ignores callback identity, so hand it stable wrappers
  // that always call the latest handlers (otherwise retry on an old message
  // would send with stale access modes / models captured at that message's last render).
  const latestHandlers = useRef({ openDirect, bringToParent, room, handleRetry, handlePinToBoard, handlePreviewFile, handleOpenLightbox, handleFileContextMenu, handleJumpToMessage })
  latestHandlers.current = { openDirect, bringToParent, room, handleRetry, handlePinToBoard, handlePreviewFile, handleOpenLightbox, handleFileContextMenu, handleJumpToMessage }
  const messageHandlers = useMemo(() => ({
    onDirect: (a: Agent) => void latestHandlers.current.openDirect(a, true),
    onReturn: (text: string) => latestHandlers.current.bringToParent(text),
    onStop: (a: Agent) => { void api.stop(latestHandlers.current.room, a) },
    onRetry: (a: Agent, msgId: string) => latestHandlers.current.handleRetry(a, msgId),
    onPinToBoard: (content: string, sourceAgent: string, msgId: string) => { void latestHandlers.current.handlePinToBoard(content, sourceAgent, msgId) },
    onPreviewFile: (targetPath: string) => { void latestHandlers.current.handlePreviewFile(targetPath) },
    onOpenLightbox: (items: LightboxImageItem[], index: number) => latestHandlers.current.handleOpenLightbox(items, index),
    onFileContextMenu: (e: React.MouseEvent, absPath: string, allowPreview = true, extra?: { dataUrl?: string }) => latestHandlers.current.handleFileContextMenu(e, absPath, allowPreview, extra),
    onJumpToMessage: (targetId: string) => latestHandlers.current.handleJumpToMessage(targetId)
  }), [])

  const missingCount = tree ? agents.filter(a => !tree.agents[a]).length : 0

  return (
    <div className="app-frame">
    <div className="shell">
      {!collapsed && (
        <aside>
          <div className="sidebar-top">
            <div className="brand">
              <img className="brand-logo" src="./logo.png" width={24} height={24} alt="" />
              <span>OminiHive</span>
            </div>
            <div className="sidebar-top-actions">
              <Tip side="bottom" content={`打开本地项目 (${modKeyLabel}O)`}>
                <button type="button" className="icon-btn" aria-label="打开本地项目" onClick={add}>
                  <FolderPlus size={16} />
                </button>
              </Tip>
              <Tip side="bottom" content={`收起侧栏 (${modKeyLabel}/)`}>
                <button type="button" className="icon-btn" aria-label="收起项目栏" onClick={() => setCollapsed(true)}>
                  <PanelLeft size={16} />
                </button>
              </Tip>
            </div>
          </div>

          <div className="sidebar-search-wrap">
            <button
              type="button"
              className="sidebar-search-btn"
              onClick={() => setQuickJumpOpen(true)}
            >
              <Search size={13} />
              <span>搜索项目或讨论…</span>
              <kbd>{modKeyLabel}K</kbd>
            </button>
          </div>

          <ScrollArea className="sidebar-scroll" insetTop={4} insetBottom={4}>
          <nav aria-label="项目与讨论">
            {!tree?.projects.length && (
              <div className="sidebar-empty">
                <p>暂无项目</p>
                <button type="button" className="sidebar-open-btn" onClick={add}>
                  <FolderPlus size={15} /> 打开本地项目
                </button>
              </div>
            )}
            {tree?.projects.map(p => {
              const isOpen = Boolean(expandedProjects[p.id])
              const isCurrentProj = project?.id === p.id
              const projRooms = sidebarRooms.filter(r => r.project === p.id)
              const allProjRooms = tree.rooms.filter(r => r.project === p.id)
              const projRoomIds = new Set(allProjRooms.map(r => r.id))
              const projJobs = (tree.running || []).filter(j => projRoomIds.has(j.room))
              const projRunningAgents = [...new Set(projJobs.map(j => j.agent))]
              const projStalledAgents = [...new Set(projJobs.filter(j => isJobQuiet(j, stallNow)).map(j => j.agent))]
              const projDoneAgents = [...new Set(allProjRooms.flatMap(r => [...(unreadDoneRooms[r.id] || []), ...(justDoneRooms[r.id] || [])]))]
              const projInput = allProjRooms.map(r => needsInputByRoom.get(r.id)).find(Boolean)
              const projJustDone = [...new Set(allProjRooms.flatMap(r => justDoneRooms[r.id] || []))]
              const isDragging = draggingProject === p.id
              const dropPos = dropProject?.id === p.id && draggingProject && draggingProject !== p.id ? dropProject.pos : null
              return (
                <section
                  key={p.id}
                  className={
                    'project-group' +
                    (isDragging ? ' dragging' : '') +
                    (dropPos === 'before' ? ' drop-before' : dropPos === 'after' ? ' drop-after' : '')
                  }
                  onDragOver={e => {
                    if (!draggingProject || draggingProject === p.id) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    const rect = e.currentTarget.getBoundingClientRect()
                    const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                    setDropProject(prev => (prev?.id === p.id && prev.pos === pos ? prev : { id: p.id, pos }))
                  }}
                  onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDropProject(prev => (prev?.id === p.id ? null : prev))
                    }
                  }}
                  onDrop={e => {
                    if (!draggingProject) return
                    e.preventDefault()
                    const src = draggingProject
                    const pos = dropPos || 'before'
                    setDraggingProject('')
                    setDropProject(null)
                    void reorderProjectList(src, p.id, pos)
                  }}
                >
                  <div
                    className={'navrow projectrow ' + (isOpen ? 'open' : '') + (isCurrentProj ? ' current' : '') + (editingProject === p.id ? ' editing' : '')}
                    draggable={editingProject !== p.id}
                    onMouseEnter={() => { hoveredPathRef.current = p.dir }}
                    onMouseLeave={() => { if (hoveredPathRef.current === p.dir) hoveredPathRef.current = '' }}
                    onContextMenu={e => { if (editingProject !== p.id) messageHandlers.onFileContextMenu(e, p.dir, false) }}
                    onDragStart={e => {
                      if (editingProject === p.id) { e.preventDefault(); return }
                      setDraggingProject(p.id)
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', p.id)
                    }}
                    onDragEnd={() => {
                      setDraggingProject('')
                      setDropProject(null)
                    }}
                  >
                    {editingProject === p.id ? (
                      <div className="rename-box">
                        <span className="rename-ico" aria-hidden="true">
                          {isOpen ? <FolderOpen size={14} /> : <Folder size={14} />}
                        </span>
                        <input
                          className="rename-input"
                          autoFocus
                          spellCheck={false}
                          value={editProjectName}
                          onFocus={e => e.currentTarget.select()}
                          onChange={e => setEditProjectName(e.target.value)}
                          onBlur={() => void commitRenameProject(p.id)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void commitRenameProject(p.id) }
                            if (e.key === 'Escape') { e.preventDefault(); cancelRenameProject() }
                          }}
                        />
                        <div className="rename-actions">
                          <button
                            type="button"
                            className="rename-btn confirm"
                            title="保存 (Enter)"
                            aria-label="保存"
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => void commitRenameProject(p.id)}
                          >
                            <Check size={12} />
                          </button>
                          <button
                            type="button"
                            className="rename-btn cancel"
                            title="取消 (Esc)"
                            aria-label="取消"
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => cancelRenameProject()}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="project"
                          title={p.dir + ' · 点击展开或收起'}
                          onClick={() => setExpandedProjects(prev => ({ ...prev, [p.id]: !isOpen }))}
                        >
                          <ChevronRight size={13} className={'proj-caret ' + (isOpen ? 'open' : '')} />
                          {isOpen ? <FolderOpen size={15} /> : <Folder size={15} />}
                          <span>{p.name}</span>
                          <AgentStatusDots running={projRunningAgents} stalled={projStalledAgents} done={projDoneAgents} justDone={projJustDone} scope="项目中" />
                          {projInput && (
                            <span className="room-input-badge project" title={`${projInput.agent} 正在等待：${projInput.title || '需要你的输入'}`}>
                              <MessageCircleQuestion size={11} aria-hidden="true" />
                              <span>需要输入</span>
                            </span>
                          )}
                        </button>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="row-action"
                            title="修改项目名称"
                            aria-label="修改项目名称"
                            onClick={e => { e.stopPropagation(); setEditingProject(p.id); setEditProjectName(p.name) }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="row-action"
                            title="在此项目新建讨论"
                            aria-label="新建讨论"
                            onClick={e => { e.stopPropagation(); void newRoom(p.id) }}
                          >
                            <Plus size={14} />
                          </button>
                          <DeleteButton project name={p.name} onDelete={() => void remove('project', p.id)} />
                        </div>
                      </>
                    )}
                  </div>
                  {isOpen && (
                    <SidebarRoomList orderKey={projRooms.map(r => r.id).join(',')}>
                      {projRooms.map(r => {
                        const roomIds = new Set([r.id, ...allProjRooms.filter(child => child.parent_room === r.id).map(child => child.id)])
                        const roomJobs = (tree.running || []).filter(j => roomIds.has(j.room))
                        const roomJustDone = [...roomIds].flatMap(id => justDoneRooms[id] || [])
                        const roomDoneAgents = [...new Set([...roomIds].flatMap(id => unreadDoneRooms[id] || []).concat(roomJustDone))]
                        const roomInput = [...roomIds].map(id => needsInputByRoom.get(id)).find(Boolean)
                        const isEditing = editingRoom === r.id
                        return (
                          <div key={r.id} className={'navrow roomrow ' + (r.id === parentId ? 'active' : '') + (isEditing ? ' editing' : '') + (roomInput ? ' needs-input' : '')}>
                            {isEditing ? (
                              <div className="rename-box">
                                <span className="rename-ico" aria-hidden="true">
                                  <MessageSquare size={12} />
                                </span>
                                <input
                                  className="rename-input"
                                  autoFocus
                                  spellCheck={false}
                                  value={editTitle}
                                  onFocus={e => e.currentTarget.select()}
                                  onChange={e => setEditTitle(e.target.value)}
                                  onBlur={() => void commitRename(r.id)}
                                  onKeyDown={e => {
                                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void commitRename(r.id) }
                                    if (e.key === 'Escape') { e.preventDefault(); cancelRenameRoom() }
                                  }}
                                />
                                <div className="rename-actions">
                                  <button
                                    type="button"
                                    className="rename-btn confirm"
                                    title="保存 (Enter)"
                                    aria-label="保存"
                                    onMouseDown={e => e.preventDefault()}
                                    onClick={() => void commitRename(r.id)}
                                  >
                                    <Check size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    className="rename-btn cancel"
                                    title="取消 (Esc)"
                                    aria-label="取消"
                                    onMouseDown={e => e.preventDefault()}
                                    onClick={() => cancelRenameRoom()}
                                  >
                                    <X size={12} />
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className={'roomlink' + (r.subdir ? ' has-subdir' : '')}
                                  aria-current={r.id === parentId ? 'page' : undefined}
                                  title={r.subdir ? `${r.title} · 子目录：${r.subdir}` : undefined}
                                  onClick={() => setRoom(r.id)}
                                >
                                  {r.last_agent && allAgents.includes(r.last_agent as Agent)
                                    ? <Icon name={r.last_agent} size={13} />
                                    : <MessageSquare size={13} />}
                                  <span className="roomlink-body">
                                    <span className="roomlink-top">
                                      <TypewriterTitle text={r.title} animate={isAutoTitle(r)} />
                                      <AgentStatusDots
                                        running={roomJobs.map(j => j.agent)}
                                        stalled={roomJobs.filter(j => isJobQuiet(j, stallNow)).map(j => j.agent)}
                                        done={roomDoneAgents}
                                        justDone={roomJustDone}
                                      />
                                      {(tree?.bgTasks?.[r.id]?.length || 0) > 0 && (
                                        <span
                                          className="room-bg-term"
                                          title={`后台任务运行中 (${tree!.bgTasks![r.id].length})：\n${tree!.bgTasks![r.id].map(t => '• ' + t.title).join('\n')}`}
                                        >
                                          <Terminal size={12} className="bg-term-blink" />
                                        </span>
                                      )}
                                      {!roomJobs.length && !(tree?.bgTasks?.[r.id]?.length) && r.last_time ? (
                                        <span className="room-age">{formatCompactTimeAgo(r.last_time, stallNow)}</span>
                                      ) : null}
                                    </span>
                                    {roomInput && (
                                      <span className="room-input-badge" title={`${roomInput.agent} 正在等待：${roomInput.title || '需要你的输入'}`}>
                                        <MessageCircleQuestion size={11} aria-hidden="true" />
                                        <span>需要用户输入</span>
                                      </span>
                                    )}
                                    {r.subdir ? (
                                      <span className="room-subdir-line">
                                        <Folder size={10} />
                                        <span>{r.subdir}</span>
                                      </span>
                                    ) : null}
                                  </span>
                                </button>
                                <div className="row-actions">
                                  <button
                                    type="button"
                                    className="row-action"
                                    title="重命名讨论"
                                    aria-label="重命名讨论"
                                    onClick={e => { e.stopPropagation(); setEditingRoom(r.id); setEditTitle(r.title) }}
                                  >
                                    <Pencil size={12} />
                                  </button>
                                  <DeleteButton name={r.title} onDelete={() => void remove('room', r.id)} />
                                </div>
                              </>
                            )}
                          </div>
                        )
                      })}
                    </SidebarRoomList>
                  )}
                </section>
              )
            })}
          </nav>
          </ScrollArea>

          <div className="sidebar-foot">
            <Settings
              missingCount={missingCount}
              ccSwitch={ccSwitch}
              ompModels={catalog.OhMyPi || []}
              ompLoading={Boolean(loadingModels.OhMyPi)}
              onLoadOmp={() => void loadModels('OhMyPi')}
              enabledAgents={enabledAgents}
              onToggleAgent={(ag, enabled) => setEnabledAgents(prev => ({ ...prev, [ag]: enabled }))}
              providers={providers}
              onProviderChange={(ag, pid) => setProviders(prev => ({ ...prev, [ag]: pid }))}
              appVersion={appVersion}
              appUpdate={appUpdate}
              checkingUpdate={checkingUpdate}
              onCheckUpdate={() => void handleCheckAppUpdate(true)}
              onShowUpdate={() => setUpdateModalOpen(true)}
              typography={typography}
              onChangeTypography={setTypography}
              busySendMode={busySendMode}
              onChangeBusySendMode={setBusySendMode}
              quotaEnabled={quotaEnabled}
              hiddenQuotaProviders={hiddenQuotaProviders}
              onToggleQuotaProvider={toggleQuotaProvider}
            />
            <Tip side="top" content={dark ? '切换到浅色模式' : '切换到深色模式'}>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={onToggleTheme}
                aria-label={dark ? '切换到浅色模式' : '切换到深色模式'}
              >
                {dark ? <Sun size={15} /> : <Moon size={15} />}
              </button>
            </Tip>
          </div>
        </aside>
      )}

      <main>
        <ChatHeader
          collapsed={collapsed}
          onExpandSidebar={() => setCollapsed(false)}
          onNewRoom={() => void newRoom()}
          project={project || null}
          currentRoom={parentRoom || null}
          onOpenProjectDir={dir => void api.openPath(dir)}
          onListSubdirs={pid => api.listSubdirs(pid)}
          onSelectSubdir={directAgent ? undefined : selectRoomSubdir}
          members={directAgent ? null :
            <RoomMembersPicker
              open={membersOpen}
              onOpenChange={setMembersOpen}
              members={agents}
              availableMap={tree?.agents || {}}
              enabledAgents={enabledAgents}
              onChangeMembers={updateRoomMembers}
              onEnableAgent={a => setEnabledAgents(prev => ({ ...prev, [a]: true }))}
            />
          }
          syncing={syncing}
          onSyncRoom={async () => {
            if (!room || syncing) return
            setSyncing(true)
            try { await api.syncRoom(room) } finally { setSyncing(false) }
          }}
          showBoard={showBoard}
          boardCount={activeBoardItems.length}
          boardActive={roomBoard?.enabled !== false && contextMode === 'shared'}
          onToggleBoard={directAgent ? () => { setRoom(parentId); setShowBoard(true) } : toggleBoardDrawer}
          showFiles={showFiles}
          onToggleFiles={() => {
            setShowFiles(s => {
              const next = !s
              if (next) setShowBoard(false)
              return next
            })
          }}
          onOpenImport={() => setImportOpen(true)}
        />

        {parentRoom && <DiscussionTabs tabs={tabs} selected={room} agents={enabledPool}
          closedDirects={(tree?.rooms || [])
            .filter(r => r.parent_room === parentId && r.dm_agent && closedTabs.includes(r.id) && r.id !== room)
            .sort((a, b) => (b.last_time || 0) - (a.last_time || 0))
            .map(r => ({
              id: r.id,
              agent: r.dm_agent!,
              unread: Boolean(unreadDoneRooms[r.id]?.length || needsInputByRoom.has(r.id)),
              running: Boolean(tree?.running?.some(j => j.room === r.id))
            }))}
          picker={dmPicker} onPicker={open => { if (!open) pendingQuote.current = ''; setDmPicker(open) }}
          onSelect={setRoom} onOpen={a => void openDirect(a)}
          onReopen={id => { setClosedTabs(prev => prev.filter(t => t !== id)); setRoom(id) }}
          onClose={id => { setClosedTabs(prev => [...prev.filter(t => t !== id), id]); if (room === id) setRoom(parentId) }}
          status={id => needsInputByRoom.has(id) ? '需要输入' : tree?.running?.some(j => j.room === id) ? '执行中' : unreadDoneRooms[id]?.length ? '有新回复' : justDoneRooms[id]?.length ? '已完成' : ''}
        />}
        {directAgent && <div className="direct-background">
          <span>已带入共识 · {contextMode === 'isolated' ? 0 : activeBoardItems.length} 条</span>
          <button onClick={() => void api.refreshDirectBackground(room).then(board => { setRoomBoard(board); showToast('已更新私聊背景') }).catch(e => showToast(cleanError(e), 'error'))}>更新背景</button>
        </div>}
        <div className="timeline-shell" ref={timelineShellRef} role="tabpanel" aria-labelledby={'discussion-' + room}>
        <RoomFindBar
          open={findOpen}
          query={findQuery}
          matchCount={findMatches.length}
          activeIndex={findIdx}
          onQueryChange={setFindQuery}
          onNext={() => { if (findMatches.length) setFindIdx(i => (i + 1) % findMatches.length) }}
          onPrev={() => { if (findMatches.length) setFindIdx(i => (i - 1 + findMatches.length) % findMatches.length) }}
          onClose={() => { setFindOpen(false); setFindQuery(''); setFindIdx(0) }}
        />
        <div
          className="timeline"
          ref={scroll}
          onScroll={e => {
            if (!promotedNotice) return
            const sc = e.currentTarget
            if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < 100) setPromotedNotice(null)
          }}
        >
          {messagesRoom === room && !roomMessages.length ? (
            <div className="welcome">
              <div className="symbol">
                {project ? <Sparkles size={26} /> : <Compass size={28} />}
              </div>
              <h1>{directAgent ? '与 ' + directAgent + ' 私聊' : project ? '多 Agent 协作工作区' : '打开一个本地项目'}</h1>
              <p>
                {directAgent ? '只有你带回的内容才会出现在主讨论。' : project
                  ? `${project.name} · 选择一位助手或同时 @ 多个 Agent 开始讨论`
                  : '选择代码所在的文件夹，让 Codex、Claude 与 Antigravity 在同一上下文中协同工作。'}
              </p>

              {directAgent ? null : project ? (
                <>
                  <div className="quickagents">
                    {agents.map(a => {
                      const available = tree?.agents[a] !== false
                      return (
                        <button
                          key={a}
                          type="button"
                          className={'quick-agent-card agent-tinted ' + agentClass[a] + (activeTargets.includes(a) ? ' selected' : '')}
                          style={agentTint(a)}
                          onClick={e => {
                            if (parsedMentions.agents.length) {
                              setInspected(a)
                              if (!activeTargets.includes(a)) setInput('@' + a + ' ' + input.trimStart())
                            } else if (e.metaKey || e.shiftKey) toggleMember(a)
                            else selectRecipients([a])
                            textarea.current?.focus()
                          }}
                        >
                          <Icon name={a} size={20} />
                          <div>
                            <strong>{agentShort(a)}</strong>
                            <span>{available ? '已在群 · 已就绪' : '未检测到 CLI'}</span>
                          </div>
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      className="quick-agent-card invite-card"
                      onClick={() => setMembersOpen(true)}
                    >
                      <UserPlus size={18} />
                      <div>
                        <strong>拉人进群</strong>
                        <span>支持一次多选</span>
                      </div>
                    </button>
                  </div>

                  <div className="starter-grid">
                    {STARTER_PROMPTS.map(item => (
                      <button
                        key={item.title}
                        type="button"
                        className="starter-card"
                        onClick={() => { setInput(item.text); textarea.current?.focus() }}
                      >
                        <strong>{item.title}</strong>
                        <span>{item.desc}</span>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <Button size="3" onClick={add}>
                  <FolderPlus size={16} /> 选择文件夹
                </Button>
              )}
            </div>
          ) : (
            <ProjectDirContext.Provider value={project?.dir || ''}>
            <div className="transcript">
              {(() => {
                const lastAgentMsgId = [...roomMessages].reverse().find(x => x.author !== '我')?.id
                const lastByAgent = new Map<string, string>()
                for (const x of roomMessages) if (x.author !== '我') lastByAgent.set(x.author, x.id)
                // Fallback for replies saved before messages carried their own session id:
                // the room's binding for that agent (exact key wins over provider-scoped keys).
                const roomSessions = new Map<string, string>()
                for (const b of tree?.sessions || []) {
                  if (b.room !== room || !b.native) continue
                  const base = b.agent.split(':')[0]
                  if (b.agent === base || !roomSessions.has(base)) roomSessions.set(base, b.native)
                }
                const totalMsgs = roomMessages.length
                const activeFindIdx = activeFindMsgId ? roomMessages.findIndex(x => x.id === activeFindMsgId) : -1
                const requiredLimit = activeFindIdx >= 0 ? Math.max(visibleMsgLimit, totalMsgs - activeFindIdx + 4) : visibleMsgLimit
                const hiddenCount = Math.max(0, totalMsgs - requiredLimit)
                const visibleMessages = hiddenCount > 0 ? roomMessages.slice(hiddenCount) : roomMessages
                return (
                  <>
                    {hiddenCount > 0 && (
                      <div className="load-older-bar">
                        <button
                          type="button"
                          className="load-older-btn"
                          onClick={() => {
                            const sc = scroll.current
                            const prevHeight = sc?.scrollHeight || 0
                            const prevTop = sc?.scrollTop || 0
                            setVisibleMsgLimit(v => Math.max(v, requiredLimit) + 40)
                            requestAnimationFrame(() => {
                              if (sc) sc.scrollTop = prevTop + (sc.scrollHeight - prevHeight)
                            })
                          }}
                        >
                          <ChevronUp size={13} />
                          <span>加载更早的 {Math.min(40, hiddenCount)} 条消息（还有 {hiddenCount} 条）</span>
                        </button>
                      </div>
                    )}
                    {visibleMessages.map((m, visibleIdx) => {
                  const fullIdx = hiddenCount + visibleIdx
                  const replyTarget = findDetachedReplyTarget(roomMessages, fullIdx)
                  const matchCls =
                    (activeFindMsgId === m.id
                      ? 'msg-search-slot search-current'
                      : findMatchSet.has(m.id)
                        ? 'msg-search-slot search-match'
                        : 'msg-search-slot') +
                    (jumpFlashId === m.id ? ' jump-flash' : '')
                  return (
                    <div key={m.id} data-msg-id={m.id} className={matchCls}>
                      {m.author === '我' ? (
                        <UserBubble
                          body={m.body}
                          attachments={m.attachments}
                          log={m.log}
                          onPreviewFile={messageHandlers.onPreviewFile}
                          onOpenLightbox={messageHandlers.onOpenLightbox}
                          onFileContextMenu={messageHandlers.onFileContextMenu}
                        />
                      ) : (
                        <AgentMessage
                          m={m}
                          roomId={room}
                          projectDir={project?.dir}
                          isLatest={m.id === lastAgentMsgId}
                          ctx={lastByAgent.get(m.author) === m.id ? ctxUsage[m.author] : undefined}
                          lastActivityAt={m.status === '执行中' ? runningInRoom.find(j => j.agent === m.author)?.lastActivityAt : undefined}
                          progress={m.status === '执行中' ? runningInRoom.find(j => j.agent === m.author)?.progress : undefined}
                          bgTasks={m.author === 'Antigravity' && lastByAgent.get('Antigravity') === m.id ? tree?.bgTasks?.[room] : undefined}
                          replyTarget={replyTarget}
                          onJumpToMessage={messageHandlers.onJumpToMessage}
                          onDirect={directAgent ? undefined : messageHandlers.onDirect}
                          onReturn={directAgent ? messageHandlers.onReturn : undefined}
                          onStop={messageHandlers.onStop}
                          onRetry={messageHandlers.onRetry}
                          onPinToBoard={messageHandlers.onPinToBoard}
                          fallbackSession={roomSessions.get(m.author)}
                          onPreviewFile={messageHandlers.onPreviewFile}
                          onOpenLightbox={messageHandlers.onOpenLightbox}
                          onFileContextMenu={messageHandlers.onFileContextMenu}
                        />
                      )}
                    </div>
                  )
                })}
                  </>
                )
              })()}
            </div>
            </ProjectDirContext.Provider>
          )}
        </div>
        <SelectionQuotePopover key={room}
          transferLabel={directAgent ? '带回主讨论' : '单独讨论…'}
          onTransfer={directAgent ? bringToParent : text => { pendingQuote.current = text; setDmPicker(true) }}
          containerRef={scroll}
          enabled={Boolean(project && roomMessages.length > 0)}
          onQuote={selected => {
            addComposerQuote(selected)
          }}
          onPinToBoard={selected => {
            void handlePinToBoard(selected, '我', '', 'constraint')
          }}
        />
        {promotedNotice && (
          <button
            type="button"
            className="promoted-bottom-pill"
            onClick={() => {
              setPromotedNotice(null)
              if (scroll.current) {
                scroll.current.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' })
              }
            }}
          >
            <Icon name={promotedNotice.author} size={13} />
            <span>
              {promotedNotice.author}{' '}
              {promotedNotice.status === '失败'
                ? '执行失败'
                : promotedNotice.status === '执行中'
                  ? '需要确认'
                  : '已回复'}
            </span>
            <ArrowDown size={12} aria-hidden="true" />
          </button>
        )}
        <OverlayScrollbar targetRef={scroll} hoverRef={timelineShellRef} variant="timeline" insetTop={8} insetBottom={8} />
        </div>

        {error && (
          <div className="toast-error" role="alert">
            <span>{error}</span>
            <button type="button" aria-label="关闭错误提示" onClick={() => setError('')}><X size={14} /></button>
          </div>
        )}

        {project && (
          <div className="composer-wrap">
            <div
              className={
                'composer ' +
                (composerAccess === 'full' ? 'mode-full' : composerAccess === 'workspace' ? 'mode-workspace' : 'mode-readonly') +
                (anyWrite ? ' write-mode' : '') +
                (dragging ? ' dragging' : '')
              }
              onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
              onDragLeave={() => setDragging(false)}
              onDrop={e => {
                e.preventDefault()
                setDragging(false)
                if (e.dataTransfer.files?.length) void addImageFiles(e.dataTransfer.files)
              }}
            >
              <ApprovalDock
                items={pendingInteractions}
                onRespondInteraction={payload => api.respondInteraction(payload)}
                onFocusAntigravity={() => api.focusAntigravity()}
              />
              <SendQueueBar
                items={roomQueue}
                onSendNow={q => void interruptAndSend(q)}
                onWithdraw={q => cancelQueued(q.room, q.id, true)}
                onEdit={q => editQueuedInComposer(q.room, q.id)}
              />
              {images.length > 0 && (
                <div className="draft-imgs">
                  {images.map(img => (
                    img.isImage ? (
                      <div key={img.id} className="draft-img">
                        <button
                          type="button"
                          className="draft-img-open"
                          title={img.name + '（点击查看大图）'}
                          aria-label={'查看大图：' + img.name}
                          onClick={() => {
                            const drafts = images.filter(x => x.isImage)
                            handleOpenLightbox(drafts.map(x => ({ path: '', name: x.name, dataUrl: x.dataUrl })), drafts.findIndex(x => x.id === img.id))
                          }}
                          onContextMenu={e => handleFileContextMenu(e, '', false, { dataUrl: img.dataUrl })}
                        >
                          <img src={img.dataUrl} alt={img.name} draggable={false} />
                        </button>
                        <button type="button" className="draft-img-remove" aria-label="移除附件" onClick={() => setImages(prev => prev.filter(x => x.id !== img.id))}>
                          <X size={11} />
                        </button>
                      </div>
                    ) : (
                      <div key={img.id} className="draft-file" title={img.name}>
                        <FileText size={14} />
                        <span>{img.name}</span>
                        <button type="button" aria-label="移除文件" onClick={() => setImages(prev => prev.filter(x => x.id !== img.id))}>
                          <X size={11} />
                        </button>
                      </div>
                    )
                  ))}
                </div>
              )}
              {mention && mentionOptions.length > 0 && (
                <div className="mention-menu">
                  <div className="mention-menu-label">提及 Agent（可多选，↑↓ 选择）</div>
                  {mentionOptions.map((opt, idx) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={idx === mentionIdx ? 'focused' : ''}
                      onMouseEnter={() => setMentionIdx(idx)}
                      onClick={() => insertMention(opt.id)}
                    >
                      {opt.id === 'all' ? <Users size={15} className="all-icon" /> : <Icon name={opt.id} size={16} />}
                      <span>{opt.label}</span>
                      <small>{opt.desc}</small>
                    </button>
                  ))}
                </div>
              )}

              {slash && (
                <div ref={slashMenuRef} className="mention-menu slash-menu">
                  <div className="mention-menu-label">
                    {agent} 专属 Skills & 预设 ({slashOptions.length})
                  </div>
                  <ScrollArea className="slash-menu-list" variant="input" insetTop={4} insetBottom={4}>
                    {slashOptions.length > 0 ? slashOptions.map((opt, idx) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={idx === slashIdx ? 'focused' : ''}
                        onMouseEnter={() => setSlashIdx(idx)}
                        onClick={() => insertSlash(opt.text)}
                      >
                        <span>/{opt.title}</span>
                        <small>{opt.desc}</small>
                      </button>
                    )) : (
                      <div className="slash-empty">未找到与「{slash.query}」匹配的 Skill</div>
                    )}
                  </ScrollArea>
                </div>
              )}

              {quotes.length > 0 && (
                <div className={'composer-quotes' + (quotes.length > 1 ? ' is-multi' : '')} role="list" aria-label="已引用的内容">
                  {quotes.map((q, qi) => {
                    const showNote = quotes.length > 1 || Boolean(q.comment) || activeQuoteId === q.id
                    if (!showNote) {
                      return (
                        <div
                          key={q.id}
                          className="composer-quote-row"
                          role="listitem"
                          title={q.text}
                          onClick={() => {
                            setActiveQuoteId(q.id)
                            requestAnimationFrame(() => quoteInputRefs.current[q.id]?.focus())
                          }}
                        >
                          <DoubleQuoteMark size={13} />
                          {q.sourceLabel && <span className="composer-quote-source">{q.sourceLabel}</span>}
                          <span className="composer-quote-text">{quotePreviewLine(q.text)}</span>
                          <button
                            type="button"
                            className="composer-quote-annotate"
                            title="为这条引用添加针对性批注"
                            onClick={e => {
                              e.stopPropagation()
                              setActiveQuoteId(q.id)
                              requestAnimationFrame(() => quoteInputRefs.current[q.id]?.focus())
                            }}
                          >
                            <CornerDownRight size={11} />
                            <span>批注</span>
                          </button>
                          <button
                            type="button"
                            className="composer-quote-remove"
                            aria-label="移除引用"
                            title="移除此引用"
                            onClick={e => {
                              e.stopPropagation()
                              setQuotes(prev => prev.filter(x => x.id !== q.id))
                              if (activeQuoteId === q.id) setActiveQuoteId(null)
                            }}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      )
                    }
                    return (
                      <div key={q.id} className="composer-quote-card" role="listitem">
                        <div
                          className="composer-quote-head"
                          title={q.text}
                          onClick={() => quoteInputRefs.current[q.id]?.focus()}
                        >
                          {quotes.length > 1
                            ? <span className="composer-quote-index">{qi + 1}</span>
                            : <DoubleQuoteMark size={13} />}
                          {q.sourceLabel && <span className="composer-quote-source">{q.sourceLabel}</span>}
                          <span className="composer-quote-text">{quotePreviewLine(q.text)}</span>
                          <button
                            type="button"
                            className="composer-quote-remove"
                            aria-label="移除引用"
                            title="移除此引用"
                            onClick={e => {
                              e.stopPropagation()
                              setQuotes(prev => prev.filter(x => x.id !== q.id))
                              if (activeQuoteId === q.id) setActiveQuoteId(null)
                            }}
                          >
                            <X size={12} />
                          </button>
                        </div>
                        <div className="composer-quote-note-row">
                          <CornerDownRight size={12} className="composer-quote-note-ico" aria-hidden="true" />
                          <input
                            ref={el => { quoteInputRefs.current[q.id] = el }}
                            type="text"
                            className="composer-quote-note-input"
                            aria-label={`针对第 ${qi + 1} 条引用的批注`}
                            placeholder={quotes.length > 1 ? `针对第 ${qi + 1} 条引用写意见或提问…` : '针对这段补充意见或提问…'}
                            value={q.comment || ''}
                            onFocus={() => setActiveQuoteId(q.id)}
                            onBlur={() => {
                              if (!q.comment?.trim() && quotes.length === 1) setActiveQuoteId(null)
                            }}
                            onChange={e => updateQuoteComment(q.id, e.target.value)}
                            onKeyDown={e => {
                              if (e.nativeEvent.isComposing) return
                              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                e.preventDefault()
                                if (targetBusy) {
                                  if (busySendMode === 'interrupt') enqueueCurrent()
                                  else void interruptAndSend()
                                } else {
                                  void send()
                                }
                                return
                              }
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault()
                                const nextQuote = quotes[qi + 1]
                                if (nextQuote) {
                                  setActiveQuoteId(nextQuote.id)
                                  quoteInputRefs.current[nextQuote.id]?.focus()
                                } else {
                                  textarea.current?.focus()
                                }
                                return
                              }
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                if (!q.comment?.trim() && quotes.length === 1) setActiveQuoteId(null)
                                textarea.current?.focus()
                              }
                            }}
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              <div className="composer-input-wrap" ref={composerInputWrapRef}>
              <textarea
                ref={textarea}
                aria-label="任务"
                rows={1}
                placeholder={
                  !activeTargets.length
                    ? '请先选择发送对象…'
                    : quotes.length > 1
                      ? `补充整体说明，或直接发送以上 ${quotes.length} 条引用…`
                      : quotes.length === 1
                        ? `针对引用内容向 ${isAllMode ? '全部 Agent' : activeTargets.join('、')} 提问或补充说明…`
                        : `给 ${isAllMode ? '全部 Agent' : activeTargets.join('、')} 下达任务…`
                }
                value={input}
                onPaste={e => {
                  const files = Array.from(e.clipboardData.items)
                    .filter(it => it.kind === 'file')
                    .map(it => it.getAsFile())
                    .filter((f): f is File => Boolean(f))
                  if (files.length) {
                    e.preventDefault()
                    void addImageFiles(files)
                  }
                }}
                onChange={e => {
                  const v = e.target.value
                  historyIdxRef.current = -1
                  setInput(v)
                  detectTriggers(v, e.target.selectionStart)
                }}
                onClick={e => detectTriggers(e.currentTarget.value, e.currentTarget.selectionStart)}
                onKeyUp={e => {
                  if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) return
                  detectTriggers(e.currentTarget.value, e.currentTarget.selectionStart)
                }}
                onKeyDown={e => {
                  if (mention && mentionOptions.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setMentionIdx(i => (i + 1) % mentionOptions.length)
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setMentionIdx(i => (i - 1 + mentionOptions.length) % mentionOptions.length)
                      return
                    }
                    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)) {
                      e.preventDefault()
                      insertMention(mentionOptions[mentionIdx]?.id || mentionOptions[0].id)
                      return
                    }
                  }
                  if (slash && slashOptions.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setSlashIdx(i => (i + 1) % slashOptions.length)
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setSlashIdx(i => (i - 1 + slashOptions.length) % slashOptions.length)
                      return
                    }
                    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)) {
                      const chosen = slashOptions[slashIdx] || slashOptions[0]
                      const typedToken = input.slice(slash.start, slash.end).toLowerCase()
                      const isExactCompact = e.key === 'Enter' && chosen?.title === 'compact' && typedToken === '/compact' && !input.slice(slash.end).trim()
                      if (!isExactCompact) {
                        e.preventDefault()
                        if (chosen) insertSlash(chosen.text)
                        return
                      }
                      setSlash(null)
                    }
                  }
                  if (!e.nativeEvent.isComposing && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
                    const el = e.currentTarget
                    const selStart = el.selectionStart
                    const selEnd = el.selectionEnd
                    if (e.key === 'Backspace' && !input && quotes.length > 0) {
                      e.preventDefault()
                      setQuotes(prev => prev.slice(0, -1))
                      return
                    }
                    // With queued messages, ↑ pulls the newest one into the composer for editing,
                    // matching the queue pencil action. Fall back to sent-history recall otherwise.
                    if (e.key === 'ArrowUp' && !input && roomQueue.length > 0 && selStart === 0 && selEnd === 0) {
                      e.preventDefault()
                      const queued = roomQueue[roomQueue.length - 1]
                      if (queued) editQueuedInComposer(queued.room, queued.id)
                      return
                    }
                    if (e.key === 'ArrowUp' && sentHistory.length > 0 && selStart === 0 && selEnd === 0) {
                      e.preventDefault()
                      if (historyIdxRef.current === -1) {
                        historyDraftRef.current = input
                        historyIdxRef.current = sentHistory.length - 1
                      } else if (historyIdxRef.current > 0) {
                        historyIdxRef.current -= 1
                      }
                      const nextText = sentHistory[historyIdxRef.current]
                      setInput(nextText)
                      setMention(null)
                      setSlash(null)
                      requestAnimationFrame(() => {
                        textarea.current?.setSelectionRange(0, 0)
                      })
                      return
                    }
                    if (e.key === 'ArrowDown' && historyIdxRef.current !== -1 && selStart === selEnd && (selEnd === el.value.length || selStart === 0)) {
                      e.preventDefault()
                      let nextText: string
                      if (historyIdxRef.current < sentHistory.length - 1) {
                        historyIdxRef.current += 1
                        nextText = sentHistory[historyIdxRef.current]
                      } else {
                        historyIdxRef.current = -1
                        nextText = historyDraftRef.current
                      }
                      setInput(nextText)
                      setMention(null)
                      setSlash(null)
                      requestAnimationFrame(() => {
                        const pos = historyIdxRef.current === -1 ? nextText.length : 0
                        textarea.current?.setSelectionRange(pos, pos)
                      })
                      return
                    }
                  }
                  if (e.key === 'Escape') {
                    if (mention || slash) {
                      e.preventDefault()
                      e.stopPropagation()
                      setMention(null)
                      setSlash(null)
                    }
                    return
                  }
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (targetBusy) {
                      if (busySendMode === 'interrupt') enqueueCurrent()
                      else void interruptAndSend()
                    } else {
                      void send()
                    }
                    return
                  }
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <OverlayScrollbar targetRef={textarea} hoverRef={composerInputWrapRef} variant="input" insetTop={4} insetBottom={6} />
              </div>

              <ComposerToolbar
                inspectedAgent={agent}
                context={ctxUsage[agent]}
                targetPicker={directAgent ? <span className="direct-recipient"><Icon name={directAgent} size={15} />{directAgent}</span> :
                  <TargetSelector
                    members={agents}
                    activeTargets={activeTargets}
                    isAllMode={isAllMode}
                    busyAgents={busyAgents}
                    inspected={agent}
                    onToggleMember={toggleMember}
                    onToggleAll={() => toggleAll(false)}
                    onInspect={setInspected}
                    onOpenInvite={() => setMembersOpen(true)}
                  />
                }
                modelPicker={
                  <ModelEffortPicker
                    agent={agent}
                    models={effectiveModels}
                    model={picked}
                    onModel={id => setScopedModel(agent, id, room, project?.id || '')}
                    effort={effort}
                    onEffort={v => setScopedEffort(agent, picked, v, room, project?.id || '')}
                    fast={agent === 'Codex' ? codexFast : false}
                    onToggleFast={agent === 'Codex' ? () => setCodexFast(v => !v) : undefined}
                    onOpen={() => void loadModels(agent)}
                    hint={hints[agent]}
                    loading={Boolean(loadingModels[agent] && !effectiveModels.length)}
                    installed={tree ? Boolean(tree.agents[agent]) : true}
                  />
                }
                access={{ value: agentAccess, onChange: mode => directAgent ? setDirectModes(prev => ({ ...prev, [room]: mode })) : setAccessModes(prev => ({ ...prev, [agent]: mode })) }}
                contextMode={{
                  value: contextMode,
                  onToggle: () => toggleContextMode(),
                  boardCount: roomBoard?.enabled !== false ? activeBoardItems.length : 0
                }}
                session={{
                  hasExisting: hasExistingSession,
                  fresh: agentFresh,
                  onToggle: () => {
                    if (!hasExistingSession) return
                    setFreshSessions(prev => ({ ...prev, [agentSessionKey]: !prev[agentSessionKey] }))
                  }
                }}
                onPickFiles={() => fileInput.current?.click()}
                skills={{
                  count: ownSkills.length,
                  onToggle: () => {
                    if (slash) { setSlash(null); return }
                    const pos = textarea.current?.selectionStart ?? input.length
                    const needSpace = pos > 0 && !/\s/.test(input[pos - 1])
                    const prefix = needSpace ? ' /' : '/'
                    const slashPos = pos + (needSpace ? 1 : 0)
                    const next = input.slice(0, pos) + prefix + input.slice(pos)
                    setInput(next)
                    setSlash({ start: slashPos, end: slashPos + 1, query: '' })
                    setSlashIdx(0)
                    requestAnimationFrame(() => {
                      textarea.current?.focus()
                      textarea.current?.setSelectionRange(slashPos + 1, slashPos + 1)
                    })
                  }
                }}
                batch={{ targets: activeTargets, isAll: isAllMode }}
                send={{
                  showStop: composerButtonMode === 'stop',
                  showResume: composerButtonMode === 'resume',
                  targetBusy,
                  busyMode: busySendMode,
                  canSend: hasDraft && activeTargets.length > 0,
                  onStop: () => stopActiveTargets(),
                  onResume: () => void handleResume(),
                  onSend: () => void send(),
                  onQueue: () => enqueueCurrent(),
                  onInterrupt: () => void interruptAndSend()
                }}
              />
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={e => {
                  if (e.target.files?.length) void addImageFiles(e.target.files)
                  e.target.value = ''
                }}
              />
            </div>
          </div>
        )}
      </main>

      {previewOpen && (
        <FilePreviewPanel
          preview={previewData}
          loading={previewLoading}
          error={previewErr}
          roomId={room}
          projectDir={project?.dir}
          targetLabel={isAllMode ? '全部 Agent' : activeTargets.join('、')}
          onClose={() => { previewSeqRef.current++; setPreviewOpen(false); setPreviewLoading(false); setPreviewData(null); setPreviewErr('') }}
          onPreviewFile={messageHandlers.onPreviewFile}
          onOpenLightbox={messageHandlers.onOpenLightbox}
          onFileContextMenu={messageHandlers.onFileContextMenu}
          onInsertPrompt={text => insertIntoComposer(text)}
          onSendPrompt={text => { void send(text, isAllMode ? 'all' : activeTargets) }}
        />
      )}

      {lightbox && (
        <ImageLightbox
          items={lightbox.items}
          index={lightbox.index}
          roomId={room}
          projectDir={project?.dir}
          onIndexChange={next => setLightbox(prev => (prev ? { ...prev, index: next } : null))}
          onClose={() => setLightbox(null)}
          onOpenInSidePanel={p => void handlePreviewFile(p)}
          onFileContextMenu={messageHandlers.onFileContextMenu}
          onToast={(msg, kind) => showToast(msg, kind || 'ok')}
        />
      )}

      {showBoard && !directAgent && project && room && (
        <RoomBoardPanel
          key={room}
          board={roomBoard ?? { room, project: project.id, scope: 'shared', enabled: true, updatedAt: 0, distilledBy: '', distilledAt: 0, projectItemCount: 0, projectItems: [], items: [] }}
          facts={roomFacts}
          contextMode={contextMode}
          distilling={boardDistilling}
          hasMessages={roomMessages.length > 0}
          distillPref={distillPref}
          distillEngines={distillEngines}
          onChangeDistillPref={updateDistillPref}
          onOpenDistillMenu={() => {
            for (const ag of ['Codex', 'Claude', 'Kimi'] as const) {
              if (tree?.agents?.[ag]) void loadModels(ag)
            }
          }}
          onClose={() => { setShowBoard(false); localStorage.setItem('ominihive:board', '0') }}
          onToggleEnabled={async next => {
            try { setRoomBoard(await api.boardSetEnabled(room, next)) }
            catch (e) { showToast(cleanError(e), 'error') }
          }}
          onSwitchToShared={() => setContextModeFor('shared')}
          onSetBoardScope={async scope => {
            try {
              setRoomBoard(await api.boardSetScope(room, scope))
              showToast(scope === 'own' ? '本讨论已忽略项目共享共识' : '本讨论已开启继承项目共享共识')
            } catch (e) { showToast(cleanError(e), 'error') }
          }}
          onImportProject={async itemIds => {
            try {
              const res = await api.boardImportProject(room, itemIds)
              setRoomBoard(res.board)
              showToast(res.addedCount > 0 ? `已导入 ${res.addedCount} 条到本讨论共识` : '本讨论已存在该共识')
            } catch (e) { showToast(cleanError(e), 'error') }
          }}
          onDistill={() => void handleDistillBoard()}
          onCopyItem={async content => {
            try {
              await writeClipboardText(content)
              showToast('已复制整条共识')
            } catch (e) { showToast(cleanError(e), 'error') }
          }}
          onAddItem={async (category, content, scope) => {
            try {
              const res = await api.boardAddItem(room, { category, content, source_agent: '我', pinned: true, scope })
              setRoomBoard(res.board)
            } catch (e) { showToast(cleanError(e), 'error') }
          }}
          onUpdateItem={async (id, patch) => {
            try {
              const res = await api.boardUpdateItem(room, id, patch)
              setRoomBoard(res.board)
              if (patch.scope) {
                showToast(patch.scope === 'project' ? '已设为项目共享共识' : '已转为仅本讨论生效')
              }
            } catch (e) { showToast(cleanError(e), 'error') }
          }}
          onRemoveItem={async id => {
            try { setRoomBoard(await api.boardRemoveItem(room, id)) }
            catch (e) { showToast(cleanError(e), 'error') }
          }}
          onPreviewFile={messageHandlers.onPreviewFile}
        />
      )}

      {showFiles && project && (
        <FileDrawer
          key={room + ':' + (effectiveSubdir || '')}
          roomId={room}
          projectName={effectiveSubdir ? `${project.name}/${effectiveSubdir}` : project.name}
          activePreviewPath={previewOpen ? previewData?.path : undefined}
          onClose={() => { hoveredPathRef.current = ''; selectedFilePathRef.current = ''; setShowFiles(false) }}
          onInsertPath={relPath => {
            setInput((input ? input.trimEnd() + ' ' : '') + relPath + ' ')
            textarea.current?.focus()
          }}
          onPreviewFile={messageHandlers.onPreviewFile}
          onFileContextMenu={messageHandlers.onFileContextMenu}
          onHoverPath={p => { hoveredPathRef.current = p }}
          onSelectPath={p => { selectedFilePathRef.current = p }}
        />
      )}

      {fileMenu && (
        <div
          className="file-ctx-menu"
          style={{ left: fileMenu.x, top: fileMenu.y }}
          onMouseDown={e => e.stopPropagation()}
        >
          {fileMenu.isImage && (
            <button type="button" onClick={() => void copyImageFromMenu(fileMenu)}>
              <ImageIcon size={13} />
              <span>复制图片</span>
            </button>
          )}
          {fileMenu.path && (
            <>
              <button type="button" onClick={() => void copyAbsPath(fileMenu.path)}>
                <Copy size={13} />
                <span>复制绝对路径</span>
                <kbd className="ctx-kbd">{isMac ? '⌥⌘C' : 'Ctrl+Alt+C'}</kbd>
              </button>
              {fileMenu.allowPreview && (
                // The side panel sits under the lightbox, so leave the lightbox first.
                <button type="button" onClick={() => { const p = fileMenu.path; setFileMenu(null); setLightbox(null); void handlePreviewFile(p) }}>
                  <Eye size={13} />
                  <span>在右侧预览</span>
                </button>
              )}
              <button type="button" onClick={() => void openFromMenu(fileMenu.path, false)}>
                <ExternalLink size={13} />
                <span>用系统应用打开</span>
              </button>
              <button type="button" onClick={() => void openFromMenu(fileMenu.path, true)}>
                <FolderSearch size={13} />
                <span>{isWin ? '在资源管理器中显示' : isMac ? '在访达中显示' : '在文件夹中显示'}</span>
              </button>
            </>
          )}
        </div>
      )}

      {copyToast && (
        <div className={'copy-toast' + (copyToast.kind === 'error' ? ' error' : '')} role={copyToast.kind === 'error' ? 'alert' : 'status'}>
          {copyToast.kind === 'error' ? <X size={13} /> : <Check size={13} />}
          <span>{copyToast.message}</span>
        </div>
      )}

      <UpdateModal
        open={updateModalOpen}
        info={appUpdate}
        phase={updatePhase}
        progress={updateProgress}
        error={updateError}
        canAutoUpdate={updateSupported}
        onClose={() => setUpdateModalOpen(false)}
        onSkip={handleSkipUpdateVersion}
        onDownload={() => void handleStartAppUpdate()}
        onInstall={() => void handleInstallAppUpdate()}
        onManualDownload={handleManualAppUpdate}
        onOpenRelease={url => {
          if (url) void api.openExternal(url)
        }}
      />

      <NewRoomConsensusDialog
        open={Boolean(newRoomChoice)}
        projectName={newRoomChoice?.projectName || ''}
        count={newRoomChoice?.count || 0}
        onClose={() => setNewRoomChoice(null)}
        onChoose={scope => {
          if (newRoomChoice) void createRoomWithConsensus(newRoomChoice.projectId, scope)
        }}
      />

      <QuickJumpModal
        open={quickJumpOpen}
        projects={tree?.projects || []}
        rooms={sidebarRooms}
        running={tree?.running || []}
        currentRoomId={room}
        onSelectRoom={(nextRoomId, nextProjectId) => {
          setExpandedProjects(prev => ({ ...prev, [nextProjectId]: true }))
          setRoom(nextRoomId)
          requestAnimationFrame(() => textarea.current?.focus())
        }}
        onClose={() => setQuickJumpOpen(false)}
      />

      {project && (
        <ImportSessionModal
          open={importOpen}
          onOpenChange={setImportOpen}
          projectId={project.id}
          projectName={project.name}
          onImported={newRoomId => {
            setExpandedProjects(prev => ({ ...prev, [project.id]: true }))
            setRoom(newRoomId)
          }}
        />
      )}
    </div>
    <footer className="bottom-statusbar" aria-label="状态与额度栏">
      <div className="bottom-statusbar-left">
        <AgentQuota
          variant="statusbar"
          enabled={quotaEnabled}
          hidden={hiddenQuotaProviders}
          onToggleProvider={toggleQuotaProvider}
          onShowAllProviders={showAllQuotaProviders}
        />
      </div>
      <div className="bottom-statusbar-right">
        <button type="button" className="statusbar-hint-btn" onClick={() => setQuickJumpOpen(true)} title="快速切换项目或讨论">
          <kbd>{modKeyLabel}K</kbd> 快跳
        </button>
        {room && (
          <button type="button" className="statusbar-hint-btn" onClick={() => setFindOpen(true)} title="在当前讨论中搜索">
            <kbd>{modKeyLabel}F</kbd> 搜索
          </button>
        )}
      </div>
    </footer>
    </div>
  )
}

function Root() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('ominihive:theme')
    if (saved === 'dark') return true
    if (saved === 'light') return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })

  useEffect(() => {
    const mode = dark ? 'dark' : 'light'
    document.documentElement.dataset.theme = mode
    document.documentElement.classList.toggle('dark', dark)
    void api.setTheme?.(mode)
  }, [dark])

  function toggleTheme() {
    setDark(prev => {
      const next = !prev
      localStorage.setItem('ominihive:theme', next ? 'dark' : 'light')
      return next
    })
  }

  return (
    <Theme appearance={dark ? 'dark' : 'light'} accentColor="indigo" grayColor="slate" radius="medium" scaling="100%">
      <App dark={dark} onToggleTheme={toggleTheme} />
    </Theme>
  )
}

createRoot(document.getElementById('root')!).render(<Root />)
