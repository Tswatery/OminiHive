import React, { useEffect, useRef, useState } from 'react'
import { Quote } from 'lucide-react'

const DOUBLE_CLICK_SETTLE_MS = 450

type PopoverState = {
  text: string
  x: number
  y: number
}

/**
 * Shows a compact floating "引用到输入框" action next to a settled text selection
 * inside `containerRef`, matching Orca's SelectionAddToChatPopover ergonomics
 * (including double-click settle delay so triple-click selection is never intercepted).
 */
export function SelectionQuotePopover({
  containerRef,
  enabled = true,
  label = '引用到输入框',
  onQuote
}: {
  containerRef: React.RefObject<HTMLElement | null>
  enabled?: boolean
  label?: string
  onQuote: (selectedText: string) => void
}) {
  const [pop, setPop] = useState<PopoverState | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const onQuoteRef = useRef(onQuote)
  onQuoteRef.current = onQuote

  useEffect(() => {
    const root = containerRef.current
    if (!enabled || !root) {
      setPop(null)
      return
    }
    let timer: number | undefined
    let selectionDirty = false

    const clear = () => {
      window.clearTimeout(timer)
      setPop(null)
    }

    const readSelection = (): PopoverState | null => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
      const text = sel.toString().trim()
      if (text.length < 2) return null
      const range = sel.getRangeAt(0)
      const anchorNode = range.commonAncestorContainer
      const anchorEl = anchorNode.nodeType === Node.ELEMENT_NODE
        ? (anchorNode as Element)
        : anchorNode.parentElement
      if (!anchorEl || !root.contains(anchorEl)) return null
      // Never pop over interactive inputs/textareas inside the container (e.g. inline note editors).
      if (anchorEl.closest('input, textarea, [contenteditable="true"], button')) return null
      const rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return null
      const cx = Math.max(76, Math.min(window.innerWidth - 76, rect.left + rect.width / 2))
      const top = rect.top > 48 ? rect.top - 8 : rect.bottom + 36
      return { text, x: cx, y: top }
    }

    const scheduleRead = (delay = 0) => {
      if (!selectionDirty) return
      selectionDirty = false
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        setPop(readSelection())
      }, delay)
    }

    const onSelectionChange = () => {
      selectionDirty = true
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && btnRef.current?.contains(e.target)) return
      clear()
      selectionDirty = false
    }

    const onPointerUp = (e: PointerEvent) => {
      if (e.target instanceof Node && btnRef.current?.contains(e.target)) return
      if (!root.contains(e.target as Node)) return
      const delay = e.detail === 2 ? DOUBLE_CLICK_SETTLE_MS : 20
      scheduleRead(delay)
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { clear(); return }
      if (e.shiftKey || e.key.startsWith('Arrow')) scheduleRead(40)
    }

    const onScroll = () => clear()

    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('keyup', onKeyUp, true)
    root.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('keyup', onKeyUp, true)
      root.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [containerRef, enabled])

  if (!pop) return null

  return (
    <button
      ref={btnRef}
      type="button"
      className="selection-quote-pop"
      style={{ left: pop.x, top: pop.y }}
      onMouseDown={e => e.preventDefault()}
      onClick={() => {
        const picked = pop.text
        setPop(null)
        window.getSelection()?.removeAllRanges()
        onQuoteRef.current(picked)
      }}
    >
      <Quote size={12} />
      <span>{label}</span>
    </button>
  )
}
