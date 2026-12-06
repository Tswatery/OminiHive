import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  GitBranch,
  Globe,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Sparkles,
  Terminal,
  Trash2,
  User,
  X
} from 'lucide-react'
import { OverlayScrollbar, ScrollArea } from './OverlayScrollbar'
import { Tip } from './Tip'
import { AgentIcon } from './AgentIcon'
import { ALL_AGENTS } from './agentMeta'

export type BoardCategory = 'constraint' | 'decision' | 'open' | 'artifact'

export type BoardItem = {
  id: string
  room: string
  scope?: 'room' | 'project'
  category: BoardCategory
  content: string
  source_agent: string
  source_msg_id: string
  status: 'active' | 'resolved'
  pinned: boolean
  created_at: number
  updated_at: number
}

export type RoomBoard = {
  project: string
  room: string
  scope: 'shared' | 'own'
  enabled: boolean
  updatedAt: number
  distilledBy?: string
  distilledAt?: number
  /** Active items in the project-wide board, shown muted when room ignores project consensus so user can import per item. */
  projectItemCount?: number
  projectItems?: BoardItem[]
  items: BoardItem[]
}

export type DistillPref = {
  agent: '' | 'Codex' | 'Claude' | 'Kimi'
  model: string
  modelLabel: string
}

export type DistillEngineOption = {
  agent: 'Codex' | 'Claude' | 'Kimi'
  available: boolean
  models: Array<{ id: string; label: string; isDefault?: boolean }>
}

export type RoomFacts = {
  git: {
    isRepo: boolean
    branch: string
    totalChanged: number
    files: Array<{ path: string; status: string; added: number; deleted: number }>
  }
  agentActivity: Array<{
    agent: string
    files: string[]
    commands: Array<{ cmd: string; status: string }>
  }>
}

type CategoryMeta = {
  key: BoardCategory
  label: string
  short: string
  placeholder: string
}

const CATEGORIES: CategoryMeta[] = [
  { key: 'constraint', label: '硬约束', short: '约束', placeholder: '记录不可违背的红线、边界或禁用项…' },
  { key: 'decision', label: '已定决策', short: '决策', placeholder: '记录已敲定的方案或共识结论…' },
  { key: 'open', label: '待办与分歧', short: '待办', placeholder: '记录待验证问题、分歧或下一步…' },
  { key: 'artifact', label: '关键产出', short: '产出', placeholder: '记录核心文件入口、契约或改动…' }
]

const CAT_LABEL_MAP: Record<BoardCategory, string> = {
  constraint: '硬约束',
  decision: '已定决策',
  open: '待办与分歧',
  artifact: '关键产出'
}

type SourceBadge =
  | { kind: 'agent'; name: string }
  | { kind: 'user'; name: string }
  | { kind: 'text'; name: string }

/** Parse source provenance ("Codex、Claude、Antigravity、Kimi" or "我") into individual icons so every contributor is visible at a glance. */
function parseSourceBadges(raw: string): SourceBadge[] {
  const full = String(raw || '').trim()
  if (!full) return []
  const parts = full.split(/[、,，/&+]+/).map(s => s.trim()).filter(Boolean)
  const seen = new Set<string>()
  const out: SourceBadge[] = []
  for (const part of parts) {
    const lower = part.toLowerCase()
    if (part === '我' || lower === 'user' || lower === 'me' || part === '用户') {
      if (!seen.has('__user__')) {
        seen.add('__user__')
        out.push({ kind: 'user', name: '我' })
      }
      continue
    }
    const known = ALL_AGENTS.find(a => a.toLowerCase() === lower)
    if (known) {
      if (!seen.has(known)) {
        seen.add(known)
        out.push({ kind: 'agent', name: known })
      }
      continue
    }
    if (!seen.has(lower)) {
      seen.add(lower)
      out.push({ kind: 'text', name: part })
    }
  }
  return out
}

export function RoomBoardPanel({
  board,
  facts,
  contextMode,
  distilling,
  hasMessages,
  distillPref,
  distillEngines,
  onChangeDistillPref,
  onOpenDistillMenu,
  onClose,
  onToggleEnabled,
  onSwitchToShared,
  onSetBoardScope,
  onImportProject,
  onDistill,
  onAddItem,
  onCopyItem,
  onUpdateItem,
  onRemoveItem,
  onPreviewFile
}: {
  board: RoomBoard
  facts: RoomFacts | null
  contextMode: 'shared' | 'isolated'
  distilling: boolean
  hasMessages: boolean
  distillPref: DistillPref
  distillEngines: DistillEngineOption[]
  onChangeDistillPref: (pref: DistillPref) => void
  onOpenDistillMenu: () => void
  onClose: () => void
  onToggleEnabled: (enabled: boolean) => void
  onSwitchToShared: () => void
  onSetBoardScope: (scope: 'shared' | 'own') => void | Promise<void>
  onImportProject: (itemIds?: string[]) => void | Promise<void>
  onDistill: () => void
  onAddItem: (category: BoardCategory, content: string, scope: 'room' | 'project') => Promise<void>
  onCopyItem: (content: string) => Promise<void>
  onUpdateItem: (id: string, patch: Partial<Pick<BoardItem, 'content' | 'category' | 'status' | 'pinned' | 'scope'>>) => Promise<void>
  onRemoveItem: (id: string) => Promise<void>
  onPreviewFile: (path: string) => void
}) {
  const [activeTab, setActiveTab] = useState<'all' | BoardCategory>('all')
  const [draftCat, setDraftCat] = useState<BoardCategory>('constraint')
  const [draftScope, setDraftScope] = useState<'room' | 'project'>(() => (board.scope === 'own' ? 'room' : 'room'))
  const [draftText, setDraftText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [editingId, setEditingId] = useState('')
  const [editValue, setEditValue] = useState('')
  const [showResolved, setShowResolved] = useState(false)
  const [factsExpanded, setFactsExpanded] = useState(false)
  const [distillPopOpen, setDistillPopOpen] = useState(false)
  const [catMenuOpen, setCatMenuOpen] = useState(false)
  const [popEngineTab, setPopEngineTab] = useState<'Codex' | 'Claude' | 'Kimi'>('Codex')

  const composerInputRef = useRef<HTMLTextAreaElement>(null)
  const composerWrapRef = useRef<HTMLDivElement>(null)
  const editInputRef = useRef<HTMLTextAreaElement>(null)
  const distillPopRef = useRef<HTMLDivElement>(null)
  const catMenuRef = useRef<HTMLDivElement>(null)

  const availableEngines = useMemo(
    () => distillEngines.filter(e => e.available && e.models.some(m => Boolean(m.id))),
    [distillEngines]
  )

  useEffect(() => {
    if (activeTab !== 'all') setDraftCat(activeTab)
  }, [activeTab])

  useEffect(() => {
    if (editingId) {
      requestAnimationFrame(() => {
        const el = editInputRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      })
    }
  }, [editingId])

  useEffect(() => {
    if (!distillPopOpen) return
    onOpenDistillMenu()
    const initAgent = distillPref.agent && availableEngines.some(e => e.agent === distillPref.agent)
      ? distillPref.agent
      : (availableEngines[0]?.agent || 'Codex')
    setPopEngineTab(initAgent)

    const onMouseDown = (e: MouseEvent) => {
      if (distillPopRef.current && !distillPopRef.current.contains(e.target as Node)) {
        setDistillPopOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setDistillPopOpen(false) }
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [distillPopOpen])

  useEffect(() => {
    if (!catMenuOpen) return
    const onMouseDown = (e: MouseEvent) => {
      if (catMenuRef.current && !catMenuRef.current.contains(e.target as Node)) {
        setCatMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setCatMenuOpen(false) }
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [catMenuOpen])

  const activeItems = useMemo(
    () => (board.items || []).filter(it => it.status !== 'resolved'),
    [board.items]
  )
  const resolvedItems = useMemo(
    () => (board.items || []).filter(it => it.status === 'resolved'),
    [board.items]
  )
  const roomActiveItems = useMemo(
    () => activeItems.filter(it => it.scope === 'room'),
    [activeItems]
  )
  const projectActiveItems = useMemo(
    () => (board.scope === 'own'
      ? (board.projectItems || []).filter(it => it.status !== 'resolved')
      : activeItems.filter(it => it.scope !== 'room')),
    [activeItems, board.scope, board.projectItems]
  )

  const grouped = useMemo(() => {
    const map: Record<BoardCategory, BoardItem[]> = {
      constraint: [],
      decision: [],
      open: [],
      artifact: []
    }
    for (const it of activeItems) {
      if (map[it.category]) map[it.category].push(it)
      else map.decision.push(it)
    }
    return map
  }, [activeItems])

  const filterByTab = (list: BoardItem[]) =>
    activeTab === 'all' ? list : list.filter(it => it.category === activeTab)

  const visibleRoomItems = useMemo(() => filterByTab(roomActiveItems), [roomActiveItems, activeTab])
  const visibleProjectItems = useMemo(() => filterByTab(projectActiveItems), [projectActiveItems, activeTab])

  const effectiveTargetLabel = useMemo(() => {
    const chosen = distillPref.agent
      ? availableEngines.find(e => e.agent === distillPref.agent) || availableEngines[0]
      : availableEngines[0]
    if (!chosen) return '未检测到 CLI'
    if (distillPref.agent === chosen.agent && distillPref.modelLabel) {
      return `${chosen.agent} · ${distillPref.modelLabel}`
    }
    const def = chosen.models.find(m => m.isDefault) || chosen.models[0]
    return def ? `${chosen.agent} · ${def.label}` : `${chosen.agent} · 默认`
  }, [availableEngines, distillPref])

  async function submitDraft() {
    if (submitting) return
    const text = draftText.trim()
    if (!text) return
    setSubmitting(true)
    try {
      await onAddItem(draftCat, text, draftScope)
      setDraftText('')
    } finally {
      setSubmitting(false)
    }
  }

  async function commitEdit(item: BoardItem) {
    const next = editValue.trim()
    setEditingId('')
    if (!next || next === item.content) return
    await onUpdateItem(item.id, { content: next })
  }

  const totalGit = facts?.git?.totalChanged || 0
  const recentCommands = useMemo(
    () => (facts?.agentActivity || []).flatMap(a => a.commands.map(c => ({ agent: a.agent, ...c }))).slice(-4),
    [facts]
  )
  const hasFactsSummary = Boolean((facts?.git?.isRepo && totalGit > 0) || recentCommands.length > 0)
  const isEmpty = activeItems.length === 0 && projectActiveItems.length === 0 && resolvedItems.length === 0
  const activeEngineObj = availableEngines.find(e => e.agent === popEngineTab) || availableEngines[0]

  const copyButton = (item: BoardItem) => (
    <button type="button" className="board-copy" title="复制整条共识" onClick={() => void onCopyItem(item.content)}>
      <Copy size={12} aria-hidden="true" />复制
    </button>
  )

  const renderItem = (item: BoardItem, mutedProject = false) => {
    const isEditing = editingId === item.id
    const isRoomScoped = item.scope === 'room'
    const sources = parseSourceBadges(item.source_agent)
    const sourceTitle = sources.map(s => s.name).join('、')
    return (
      <li key={item.id} className={'board-row' + (item.pinned ? ' is-pinned' : '') + (mutedProject ? ' is-muted-project' : '')}>
        {item.category === 'open' && !mutedProject ? (
          <button
            type="button"
            className="board-row-check"
            title="标记为已解决"
            aria-label="标记为已解决"
            onClick={() => void onUpdateItem(item.id, { status: 'resolved' })}
          />
        ) : (
          <span className={'board-row-dot cat-' + item.category} aria-hidden="true" />
        )}

        <div className="board-row-body">
          {isEditing ? (
            <textarea
              ref={editInputRef}
              className="board-inline-edit"
              rows={2}
              value={editValue}
              onChange={e => setEditValue(e.target.value)}
              onBlur={() => void commitEdit(item)}
              onKeyDown={e => {
                if (e.key === 'Escape') { e.preventDefault(); setEditingId('') }
                else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void commitEdit(item)
                }
              }}
            />
          ) : (
            <p className="board-row-text">{item.content}</p>
          )}
          {!isEditing && (
            <div className="board-row-sub">
              <span className={'board-cat-chip cat-' + item.category}>{CAT_LABEL_MAP[item.category]}</span>
              {copyButton(item)}
              {item.pinned && (
                <span className="board-sub-pin" title="人工钉选，AI 提炼时永久保留">
                  <Pin size={10} />
                </span>
              )}
              {sources.length > 0 && (
                <span className="board-sub-icons" title={`来源：${sourceTitle}`}>
                  {sources.map(s =>
                    s.kind === 'agent' ? (
                      <span key={s.name} className="board-src-ico" title={s.name}>
                        <AgentIcon name={s.name} size={13} />
                      </span>
                    ) : s.kind === 'user' ? (
                      <span key="user" className="board-src-ico user" title="我">
                        <User size={10.5} />
                      </span>
                    ) : (
                      <span key={s.name} className="board-sub-src">{s.name}</span>
                    )
                  )}
                </span>
              )}
            </div>
          )}
        </div>

        {!isEditing && (
          mutedProject ? (
            <div className="board-row-actions always">
              <button
                type="button"
                className="board-row-import"
                title="复制这一条到本讨论共识"
                onClick={() => void onImportProject([item.id])}
              >
                <Download size={11} />
                <span>导入</span>
              </button>
            </div>
          ) : (
            <div className="board-row-actions">
              <button
                type="button"
                title={isRoomScoped ? '设为项目共享（同项目其他讨论也可使用）' : '改为仅本讨论（不再共享给其他讨论）'}
                aria-label={isRoomScoped ? '设为项目共享' : '改为仅本讨论'}
                onClick={() => void onUpdateItem(item.id, { scope: isRoomScoped ? 'project' : 'room' })}
              >
                {isRoomScoped ? <Globe size={12} /> : <MessageSquare size={12} />}
              </button>
              <button
                type="button"
                title={item.pinned ? '取消锁定（允许 AI 提炼时更新）' : '钉选锁定（AI 提炼时永久保留）'}
                aria-label={item.pinned ? '取消锁定' : '钉选锁定'}
                onClick={() => void onUpdateItem(item.id, { pinned: !item.pinned })}
              >
                {item.pinned ? <PinOff size={12} /> : <Pin size={12} />}
              </button>
              <button
                type="button"
                title="编辑"
                aria-label="编辑"
                onClick={() => { setEditingId(item.id); setEditValue(item.content) }}
              >
                <Pencil size={12} />
              </button>
              <button
                type="button"
                className="danger"
                title="删除"
                aria-label="删除"
                onClick={() => void onRemoveItem(item.id)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          )
        )}
      </li>
    )
  }

  return (
    <aside className="board-panel" aria-label="共识黑板">
      {/* 1. Quiet 46px Header — pixel-aligned with ChatHeader */}
      <header className="board-head">
        <div className="board-head-left">
          <strong className="board-title">共识黑板</strong>
          <Tip
            side="bottom"
            content={
              board.enabled
                ? (board.scope === 'own'
                    ? '同步已开启：仅注入本讨论的 Agent（点击暂停）'
                    : '同步已开启：共享模式下自动注入给所有 Agent（点击暂停）')
                : '同步已暂停：暂不注入给 Agent（点击开启）'
            }
          >
            <button
              type="button"
              className={'board-sync-toggle ' + (board.enabled ? 'on' : 'off')}
              onClick={() => onToggleEnabled(!board.enabled)}
              aria-label={board.enabled ? '同步中，点击暂停' : '已暂停，点击开启同步'}
            >
              <i className="board-sync-dot" aria-hidden="true" />
              <span>{board.enabled ? '同步中' : '已暂停'}</span>
            </button>
          </Tip>
        </div>

        <div className="board-head-right" ref={distillPopRef}>
          <div className="board-distill-group">
            <Tip side="bottom" allowDisabled content={`由 ${effectiveTargetLabel} 从当前讨论提炼${board.scope === 'own' ? '本讨论' : '项目'}共识`}>
              <button
                type="button"
                className={'board-distill-run' + (distilling ? ' busy' : '')}
                disabled={distilling || !hasMessages}
                onClick={onDistill}
              >
                <Sparkles size={12} />
                <span className={distilling ? 'shimmer-text' : ''}>{distilling ? '提炼中' : '提炼'}</span>
              </button>
            </Tip>
            <button
              type="button"
              className={'board-distill-caret' + (distillPopOpen ? ' open' : '')}
              disabled={distilling || availableEngines.length === 0}
              aria-label="切换提炼引擎与模型"
              title={`当前提炼模型：${effectiveTargetLabel}`}
              onClick={() => setDistillPopOpen(v => !v)}
            >
              <ChevronDown size={11} />
            </button>
          </div>

          <button type="button" className="head-icon-btn" aria-label="关闭共识黑板" onClick={onClose}>
            <X size={15} />
          </button>

          {distillPopOpen && (
            <div className="board-distill-popover" role="dialog" aria-label="选择提炼模型">
              <div className="bdp-head">
                <span>提炼模型</span>
                {board.distilledBy && (
                  <small title={`上次实际由 ${board.distilledBy} 提炼`}>
                    上次 · {board.distilledBy}
                  </small>
                )}
              </div>

              <div className="bdp-engines" role="tablist">
                {availableEngines.map(eng => (
                  <button
                    key={eng.agent}
                    type="button"
                    role="tab"
                    aria-selected={popEngineTab === eng.agent}
                    className={'bdp-eng-tab' + (popEngineTab === eng.agent ? ' active' : '')}
                    onClick={() => setPopEngineTab(eng.agent)}
                  >
                    <AgentIcon name={eng.agent} size={13} />
                    <span>{eng.agent}</span>
                  </button>
                ))}
              </div>

              {activeEngineObj && (
                <div className="bdp-models">
                  {activeEngineObj.models.filter(m => Boolean(m.id)).map(m => {
                    const activeDefault = activeEngineObj.models.find(x => x.isDefault) || activeEngineObj.models[0]
                    const isSel = distillPref.agent === activeEngineObj.agent
                      ? (distillPref.model ? distillPref.model === m.id : activeDefault?.id === m.id)
                      : (!distillPref.agent && activeEngineObj.agent === availableEngines[0]?.agent && activeDefault?.id === m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={'bdp-model-row' + (isSel ? ' selected' : '')}
                        onClick={() => {
                          onChangeDistillPref({ agent: activeEngineObj.agent, model: m.id, modelLabel: m.label })
                          setDistillPopOpen(false)
                        }}
                      >
                        <span className="bdp-model-name">{m.label}</span>
                        {isSel && <Check size={13} />}
                      </button>
                    )
                  })}
                </div>
              )}

              {hasMessages && (
                <div className="bdp-foot">
                  <button
                    type="button"
                    className="bdp-run-now"
                    onClick={() => { setDistillPopOpen(false); onDistill() }}
                  >
                    <Sparkles size={12} />
                    <span>用 {effectiveTargetLabel} 立即提炼</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* 2. Minimal Underline Filter Tabs */}
      <nav className="board-tabs" aria-label="共识分类筛选">
        <button
          type="button"
          className={'board-tab' + (activeTab === 'all' ? ' active' : '')}
          onClick={() => setActiveTab('all')}
        >
          <span>全部</span>
          {activeItems.length > 0 && <em>{activeItems.length}</em>}
        </button>
        {CATEGORIES.map(c => (
          <button
            key={c.key}
            type="button"
            className={'board-tab' + (activeTab === c.key ? ' active' : '')}
            onClick={() => setActiveTab(c.key)}
          >
            <span>{c.short}</span>
            {grouped[c.key].length > 0 && <em>{grouped[c.key].length}</em>}
          </button>
        ))}
      </nav>

      {contextMode === 'isolated' && (
        <div className="board-isolated-banner">
          <span>当前为盲测独立模式，暂不向 Agent 注入</span>
          <button type="button" onClick={onSwitchToShared}>切回共享</button>
        </div>
      )}

      {/* 3. Pure Reading Canvas */}
      <ScrollArea className="board-scroll" insetTop={6} insetBottom={10}>
        <div className="board-canvas">
          {isEmpty ? (
            <div className="board-empty">
              <div className="board-empty-mark" aria-hidden="true">
                <span className="board-row-dot cat-constraint" />
                <span className="board-row-dot cat-decision" />
                <span className="board-row-dot cat-open" />
                <span className="board-row-dot cat-artifact" />
              </div>
              <strong>共识黑板</strong>
              <p>
                可记录当前讨论专属共识，也可设为项目共享供同目录其他讨论共用。
              </p>
              {hasMessages && (
                <button
                  type="button"
                  className="board-empty-cta"
                  disabled={distilling}
                  onClick={onDistill}
                >
                  <Sparkles size={13} />
                  <span>{distilling ? '正在提炼…' : `由 ${effectiveTargetLabel} 提炼`}</span>
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="board-groups">
                {/* Section 1: Session-level (current room) consensus */}
                <section className="board-scope-section">
                  <div className="board-scope-sec-head">
                    <span className="board-scope-sec-title">
                      <MessageSquare size={12} />
                      <span>本讨论共识</span>
                      <em>{visibleRoomItems.length}</em>
                    </span>
                    <span className="board-scope-sec-hint">仅当前会话生效</span>
                  </div>
                  {visibleRoomItems.length > 0 ? (
                    <ul className="board-rows">
                      {visibleRoomItems.map(it => renderItem(it, false))}
                    </ul>
                  ) : (
                    <div className="board-sec-empty">
                      暂无{activeTab !== 'all' ? CAT_LABEL_MAP[activeTab] : ''}会话专属共识
                    </div>
                  )}
                </section>

                {/* Section 2: Project-level shared consensus */}
                {(projectActiveItems.length > 0 || board.scope === 'shared') && (
                  <section className={'board-scope-section' + (board.scope === 'own' ? ' is-ignored' : '')}>
                    <div className="board-scope-sec-head">
                      <span className="board-scope-sec-title">
                        <Globe size={12} />
                        <span>项目共享共识</span>
                        <em>{visibleProjectItems.length}</em>
                      </span>
                      <button
                        type="button"
                        className={'board-inherit-toggle ' + (board.scope === 'shared' ? 'on' : 'off')}
                        title={
                          board.scope === 'shared'
                            ? '当前讨论会继承项目共享共识（点击可忽略）'
                            : '当前讨论已忽略项目共享共识（点击可重新继承）'
                        }
                        onClick={() => void onSetBoardScope(board.scope === 'shared' ? 'own' : 'shared')}
                      >
                        {board.scope === 'shared' ? '已继承' : '已忽略 · 点击继承'}
                      </button>
                    </div>
                    {visibleProjectItems.length > 0 ? (
                      <ul className="board-rows">
                        {visibleProjectItems.map(it => renderItem(it, board.scope === 'own'))}
                      </ul>
                    ) : (
                      <div className="board-sec-empty">
                        暂无{activeTab !== 'all' ? CAT_LABEL_MAP[activeTab] : ''}项目共享共识，可将上方条目设为共享
                      </div>
                    )}
                  </section>
                )}
              </div>

              {resolvedItems.length > 0 && (activeTab === 'all' || activeTab === 'open') && (
                <section className="board-resolved">
                  <button
                    type="button"
                    className="board-resolved-toggle"
                    onClick={() => setShowResolved(v => !v)}
                  >
                    {showResolved ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span>已解决</span>
                    <em>{resolvedItems.length}</em>
                  </button>
                  {showResolved && (
                    <ul className="board-rows resolved">
                      {resolvedItems.map(item => (
                        <li key={item.id} className="board-row resolved">
                          <button
                            type="button"
                            className="board-row-check checked"
                            title="恢复为待办"
                            aria-label="恢复为待办"
                            onClick={() => void onUpdateItem(item.id, { status: 'active' })}
                          >
                            <Check size={9.5} />
                          </button>
                          <div className="board-row-body">
                            <p className="board-row-text">{item.content}</p>
                            <div className="board-row-sub">{copyButton(item)}</div>
                          </div>
                          <div className="board-row-actions">
                            <button
                              type="button"
                              className="danger"
                              title="删除"
                              aria-label="删除"
                              onClick={() => void onRemoveItem(item.id)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {board.distilledBy && (
                <div className="board-distill-footnote">
                  <span>上次由 {board.distilledBy} 提炼</span>
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>

      {/* 4. Bottom Porcelain Composer Dock — mirrors the main chat composer */}
      <div className="board-dock-wrap">
        <div className="board-dock">
          <div className="board-dock-input-wrap" ref={composerWrapRef}>
            <textarea
              ref={composerInputRef}
              rows={1}
              value={draftText}
              placeholder={`手写一条${CAT_LABEL_MAP[draftCat]}并钉选…`}
              onChange={e => setDraftText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  setDraftText('')
                  composerInputRef.current?.blur()
                } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submitDraft()
                }
              }}
            />
            <OverlayScrollbar targetRef={composerInputRef} hoverRef={composerWrapRef} variant="input" insetTop={2} insetBottom={4} />
          </div>
          <div className="board-dock-bar">
            <div className="board-dock-cat-picker" ref={catMenuRef}>
              <button
                type="button"
                className={'board-dock-cat-trigger' + (catMenuOpen ? ' open' : '')}
                aria-haspopup="listbox"
                aria-expanded={catMenuOpen}
                title="选择记录分类"
                onClick={() => setCatMenuOpen(v => !v)}
              >
                <i className={'board-row-dot cat-' + draftCat} aria-hidden="true" />
                <span>{CATEGORIES.find(c => c.key === draftCat)?.short || '约束'}</span>
                <ChevronDown size={11} className="board-dock-cat-caret" />
              </button>
              {catMenuOpen && (
                <div className="board-dock-cat-menu" role="listbox" aria-label="记录分类">
                  {CATEGORIES.map(c => (
                    <button
                      key={c.key}
                      type="button"
                      role="option"
                      aria-selected={draftCat === c.key}
                      className={'board-dock-cat-opt' + (draftCat === c.key ? ' active' : '')}
                      onClick={() => {
                        setDraftCat(c.key)
                        setCatMenuOpen(false)
                        composerInputRef.current?.focus()
                      }}
                    >
                      <i className={'board-row-dot cat-' + c.key} aria-hidden="true" />
                      <span>{c.label}</span>
                      {draftCat === c.key && <Check size={11} className="board-dock-cat-check" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="board-dock-right">
              <button
                type="button"
                className={'board-dock-scope ' + draftScope}
                title={draftScope === 'room' ? '新条目仅对当前讨论生效（点击切换为项目共享）' : '新条目将共享给同项目所有讨论（点击切换为仅本讨论）'}
                onClick={() => setDraftScope(s => (s === 'room' ? 'project' : 'room'))}
              >
                {draftScope === 'room' ? <MessageSquare size={11} /> : <Globe size={11} />}
                <span>{draftScope === 'room' ? '本讨论' : '项目共享'}</span>
              </button>
              <button
                type="button"
                className={'board-dock-send' + (draftText.trim() ? ' ready' : '')}
                disabled={submitting || !draftText.trim()}
                aria-label="钉入共识黑板"
                title="钉入共识黑板 (Enter)"
                onClick={() => void submitDraft()}
              >
                <ArrowUp size={14} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 5. Quiet Ground-Truth Footer */}
      {hasFactsSummary && (
        <footer className="board-facts-dock">
          <button
            type="button"
            className="board-facts-head"
            onClick={() => setFactsExpanded(v => !v)}
          >
            <span className="board-facts-title">
              <GitBranch size={11.5} />
              <span>{facts?.git?.branch || '工作区'}</span>
            </span>
            <span className="board-facts-right">
              {totalGit > 0 && <em className="board-facts-count">{totalGit} 处变更</em>}
              {factsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </span>
          </button>
          {factsExpanded && (
            <div className="board-facts-body">
              {facts?.git?.files?.length ? (
                <div className="board-facts-files">
                  {facts.git.files.slice(0, 8).map(f => (
                    <button
                      key={f.path}
                      type="button"
                      className="board-fact-file"
                      title={`查看 ${f.path} 变更`}
                      onClick={() => onPreviewFile(f.path)}
                    >
                      <span className={'board-git-badge st-' + f.status.toLowerCase()}>{f.status}</span>
                      <span className="board-fact-path">{f.path}</span>
                      {(f.added > 0 || f.deleted > 0) && (
                        <span className="board-fact-stat">
                          {f.added > 0 && <i className="add">+{f.added}</i>}
                          {f.deleted > 0 && <i className="del">-{f.deleted}</i>}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              ) : null}
              {recentCommands.length > 0 && (
                <div className="board-facts-cmds">
                  {recentCommands.map((c, idx) => (
                    <div key={idx} className={'board-fact-cmd ' + (c.status === '失败' ? 'err' : 'ok')}>
                      <Terminal size={11} />
                      <span className="board-fact-cmd-text">{c.cmd}</span>
                      <em>{c.status}</em>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </footer>
      )}
    </aside>
  )
}
