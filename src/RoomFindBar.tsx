import React, { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'

/** Floating in-room search bar toggled by Cmd+F. */
export function RoomFindBar({
  open,
  query,
  matchCount,
  activeIndex,
  onQueryChange,
  onNext,
  onPrev,
  onClose
}: {
  open: boolean
  query: string
  matchCount: number
  activeIndex: number
  onQueryChange: (val: string) => void
  onNext: () => void
  onPrev: () => void
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    }
  }, [open])

  if (!open) return null

  return (
    <div className="room-find-bar" role="search" aria-label="在当前讨论中搜索">
      <Search size={13} className="room-find-ico" />
      <input
        ref={inputRef}
        type="text"
        className="room-find-input"
        placeholder="搜索当前讨论内容…"
        value={query}
        onChange={e => onQueryChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
            return
          }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (e.shiftKey) onPrev()
            else onNext()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            onNext()
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            onPrev()
          }
        }}
      />
      <span className="room-find-count">
        {query.trim()
          ? (matchCount > 0 ? `${activeIndex + 1} / ${matchCount}` : '无匹配')
          : ''}
      </span>
      <button
        type="button"
        className="room-find-btn"
        disabled={matchCount === 0}
        title="上一条 (Shift+Enter)"
        aria-label="上一条匹配"
        onClick={onPrev}
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        className="room-find-btn"
        disabled={matchCount === 0}
        title="下一条 (Enter)"
        aria-label="下一条匹配"
        onClick={onNext}
      >
        <ChevronDown size={14} />
      </button>
      <button
        type="button"
        className="room-find-btn"
        title="关闭搜索 (Esc)"
        aria-label="关闭搜索"
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  )
}
