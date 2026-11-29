import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Pencil,
  Pin,
  PinOff,
  Sparkles,
  Terminal,
  Trash2,
  User,
  X
} from 'lucide-react'
import { ScrollArea } from './OverlayScrollbar'
import { Tip } from './Tip'
import { AgentIcon } from './AgentIcon'
import { ALL_AGENTS } from './agentMeta'

export type BoardCategory = 'constraint' | 'decision' | 'open' | 'artifact'

export type BoardItem = {
  id: string
  room: string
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
  room: string
  enabled: boolean
  updatedAt: number
  distilledBy?: string
  distilledAt?: number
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
  onDistill,
  onAddItem,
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
  onDistill: () => void
  onAddItem: (category: BoardCategory, content: string) => Promise<void>
  onUpdateItem: (id: string, patch: Partial<Pick<BoardItem, 'content' | 'category' | 'status' | 'pinned'>>) => Promise<void>
  onRemoveItem: (id: string) => Promise<void>
  onPreviewFile: (path: string) => void
}) {
  const [activeTab, setActiveTab] = useState<'all' | BoardCategory>('all')
  const [draftCat, setDraftCat] = useState<BoardCategory>('constraint')
  const [draftText, setDraftText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [editingId, setEditingId] = useState('')
  const [editValue, setEditValue] = useState('')
  const [showResolved, setShowResolved] = useState(false)
  const [factsExpanded, setFactsExpanded] = useState(false)
  const [distillPopOpen, setDistillPopOpen] = useState(false)
  const [popEngineTab, setPopEngineTab] = useState<'Codex' | 'Claude' | 'Kimi'>('Codex')

  const composerInputRef = useRef<HTMLTextAreaElement>(null)
  const editInputRef = useRef<HTMLTextAreaElement>(null)
  const distillPopRef = useRef<HTMLDivElement>(null)

  const availableEngines = useMemo(
    () => distillEngines.filter(e => e.available),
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

  const activeItems = useMemo(
    () => (board.items || []).filter(it => it.status !== 'resolved'),
    [board.items]
  )
  const resolvedItems = useMemo(
    () => (board.items || []).filter(it => it.status === 'resolved'),
    [board.items]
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
      await onAddItem(draftCat, text)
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
  const isEmpty = activeItems.length === 0 && resolvedItems.length === 0
  const visibleSections = activeTab === 'all'
    ? CATEGORIES.filter(c => grouped[c.key].length > 0)
    : CATEGORIES.filter(c => c.key === activeTab)
  const activeEngineObj = availableEngines.find(e => e.agent === popEngineTab) || availableEngines[0]

  const renderItem = (item: BoardItem) => {
    const isEditing = editingId === item.id
    const sources = parseSourceBadges(item.source_agent)
    const sourceTitle = sources.map(s => s.name).join('、')
    return (
      <li key={item.id} className={'board-row' + (item.pinned ? ' is-pinned' : '')}>
        {item.category === 'open' ? (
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
            <p
              className="board-row-text"
              title="双击直接编辑"
              onDoubleClick={() => { setEditingId(item.id); setEditValue(item.content) }}
            >
              {item.content}
            </p>
          )}
          {!isEditing && (item.pinned || sources.length > 0) && (
            <div className="board-row-sub">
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
          <div className="board-row-actions">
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
        )}
      </li>
    )
  }

  return (
    <aside className="board-panel" aria-label="房间共享共识黑板">
      {/* 1. Quiet 46px Header — pixel-aligned with ChatHeader */}
      <header className="board-head">
        <div className="board-head-left">
          <strong className="board-title">共识</strong>
          <Tip
            side="bottom"
            content={
              board.enabled
                ? '同步已开启：共享模式下自动注入给所有 Agent（点击暂停）'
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
            <Tip side="bottom" allowDisabled content={`由 ${effectiveTargetLabel} 提炼对话共识（绝不覆盖人工钉选）`}>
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
                  <button
                    type="button"
                    className={'bdp-model-row' + (
                      ((!distillPref.agent && activeEngineObj.agent === availableEngines[0]?.agent) ||
                        (distillPref.agent === activeEngineObj.agent && !distillPref.model))
                        ? ' selected' : ''
                    )}
                    onClick={() => {
                      onChangeDistillPref({ agent: activeEngineObj.agent, model: '', modelLabel: '' })
                      setDistillPopOpen(false)
                    }}
                  >
                    <span>{activeEngineObj.agent} 默认配置</span>
                    {((!distillPref.agent && activeEngineObj.agent === availableEngines[0]?.agent) ||
                      (distillPref.agent === activeEngineObj.agent && !distillPref.model)) && <Check size={13} />}
                  </button>
                  {activeEngineObj.models.map(m => {
                    const isSel = distillPref.agent === activeEngineObj.agent && distillPref.model === m.id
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
              <strong>房间共识黑板</strong>
              <p>沉淀硬约束、架构决策与待办。所有 Agent 在共享模式下自动对齐，零重复叮嘱。</p>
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
              {visibleSections.length === 0 ? (
                <div className="board-tab-empty">
                  <span>暂无{activeTab !== 'all' ? CAT_LABEL_MAP[activeTab] : ''}记录，可在下方直接输入钉选</span>
                </div>
              ) : (
                <div className="board-groups">
                  {visibleSections.map(cat => (
                    <section key={cat.key} className="board-group">
                      {activeTab === 'all' && (
                        <div className="board-group-label">{cat.label}</div>
                      )}
                      <ul className="board-rows">
                        {grouped[cat.key].map(renderItem)}
                      </ul>
                    </section>
                  ))}
                </div>
              )}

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
          <textarea
            ref={composerInputRef}
            rows={draftText.includes('\n') ? 2 : 1}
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
          <div className="board-dock-bar">
            <div className="board-dock-cats" role="radiogroup" aria-label="记录分类">
              {CATEGORIES.map(c => (
                <button
                  key={c.key}
                  type="button"
                  className={'board-dock-cat' + (draftCat === c.key ? ' active' : '')}
                  onClick={() => {
                    setDraftCat(c.key)
                    composerInputRef.current?.focus()
                  }}
                >
                  <i className={'board-row-dot cat-' + c.key} aria-hidden="true" />
                  <span>{c.short}</span>
                </button>
              ))}
            </div>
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
