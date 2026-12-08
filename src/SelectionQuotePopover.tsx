import React, { useEffect, useRef, useState } from 'react'
import { Pin, Quote } from 'lucide-react'

const DOUBLE_CLICK_SETTLE_MS = 450

type PopoverState = {
  text: string
  x: number
  y: number
}

/**
 * Shows a compact floating action bar ("引用" + optional "钉到共识") next to a
 * settled text selection inside `containerRef`, preserving double-click settle delay.
 */
export function SelectionQuotePopover({
  containerRef,
  enabled = true,
  label = '引用到输入框',
  onQuote,
  onTransfer, transferLabel,
  onPinToBoard
}: {
  containerRef: React.RefObject<HTMLElement | null>
  enabled?: boolean
  label?: string
  onQuote: (selectedText: string) => void
  onTransfer?: (text: string) => void
  transferLabel?: string
  onPinToBoard?: (selectedText: string) => void
}) {
  const [pop, setPop] = useState<PopoverState | null>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const onQuoteRef = useRef(onQuote)
  onQuoteRef.current = onQuote
  const onPinRef = useRef(onPinToBoard)
  onPinRef.current = onPinToBoard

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
      const halfW = 155
      const cx = Math.max(halfW, Math.min(window.innerWidth - halfW, rect.left + rect.width / 2))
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
      if (e.target instanceof Node && barRef.current?.contains(e.target)) return
      clear()
      selectionDirty = false
    }

    const onPointerUp = (e: PointerEvent) => {
      if (e.target instanceof Node && barRef.current?.contains(e.target)) return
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
    <div
      ref={barRef}
      className="selection-quote-popover"
      style={{ left: pop.x, top: pop.y }}
      onMouseDown={e => e.preventDefault()}
    >
      <button
        type="button"
        className="selection-quote-btn"
        onClick={() => {
          const text = pop.text
          window.getSelection()?.removeAllRanges()
          setPop(null)
          onQuoteRef.current(text)
        }}
      >
        <Quote size={12} />
        <span>{onPinToBoard ? '引用' : label}</span>
      </button>
      {onTransfer && <button type="button" className="selection-quote-btn" onClick={() => {
        onTransfer(pop.text)
        window.getSelection()?.removeAllRanges()
        setPop(null)
      }}>{transferLabel}</button>}
      {onPinToBoard && (
        <>
          <span className="selection-quote-sep" aria-hidden="true" />
          <button
            type="button"
            className="selection-quote-btn pin"
            onClick={() => {
              const text = pop.text
              window.getSelection()?.removeAllRanges()
              setPop(null)
              onPinRef.current?.(text)
            }}
          >
            <Pin size={12} />
            <span>钉到共识</span>
          </button>
        </>
      )}
    </div>
  )
}
