import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Folder, MessageSquare, Search } from 'lucide-react'
import { agentColor } from './agentMeta'
import {
  filterQuickJumpItems,
  type QuickJumpProject,
  type QuickJumpRoom,
  type QuickJumpRunning
} from './searchTools'

/** Cmd+K global quick-jump palette across all projects and rooms. */
export function QuickJumpModal({
  open,
  projects,
  rooms,
  running,
  currentRoomId,
  onSelectRoom,
  onClose
}: {
  open: boolean
  projects: QuickJumpProject[]
  rooms: QuickJumpRoom[]
  running: QuickJumpRunning[]
  currentRoomId: string
  onSelectRoom: (roomId: string, projectId: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const items = useMemo(
    () => filterQuickJumpItems(projects, rooms, running, currentRoomId, query),
    [projects, rooms, running, currentRoomId, query]
  )

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIdx(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>('.quick-jump-item.active')
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIdx, open])

  if (!open) return null

  function pick(idx: number) {
    const item = items[idx]
    if (!item) return
    onSelectRoom(item.roomId, item.projectId)
    onClose()
  }

  return (
    <div
      className="quick-jump-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="快速跳转讨论"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="quick-jump-panel">
        <div className="quick-jump-head">
          <Search size={15} className="quick-jump-ico" />
          <input
            ref={inputRef}
            type="text"
            className="quick-jump-input"
            placeholder="快速跳转到项目或讨论…（输入关键词，↑↓ 选择，Enter 切换）"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onClose()
                return
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                if (items.length) setActiveIdx(i => (i + 1) % items.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                if (items.length) setActiveIdx(i => (i - 1 + items.length) % items.length)
                return
              }
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                pick(activeIdx)
              }
            }}
          />
          <kbd className="quick-jump-kbd">Esc</kbd>
        </div>

        <div className="quick-jump-list" ref={listRef}>
          {items.length === 0 ? (
            <div className="quick-jump-empty">没有匹配的项目或讨论</div>
          ) : (
            items.slice(0, 40).map((item, idx) => (
              <button
                key={item.roomId}
                type="button"
                className={'quick-jump-item' + (idx === activeIdx ? ' active' : '') + (item.isCurrent ? ' current' : '')}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => pick(idx)}
              >
                <MessageSquare size={14} className="quick-jump-item-ico" />
                <div className="quick-jump-item-main">
                  <strong>{item.roomTitle}</strong>
                  <span className="quick-jump-item-proj">
                    <Folder size={11} />
                    <span>{item.projectName}</span>
                  </span>
                </div>
                <div className="quick-jump-item-right">
                  {item.runningAgents.length > 0 && (
                    <span className="quick-jump-running" title={'执行中：' + item.runningAgents.join('、')}>
                      {item.runningAgents.map(a => (
                        <i key={a} className="dot" style={{ '--agent-dot': agentColor(a) } as React.CSSProperties} />
                      ))}
                      <span>执行中</span>
                    </span>
                  )}
                  {item.isCurrent && <span className="quick-jump-tag">当前</span>}
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
