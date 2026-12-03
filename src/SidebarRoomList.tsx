import { useLayoutEffect, useRef, type ReactNode } from 'react'

export function SidebarRoomList({ orderKey, children }: { orderKey: string; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  const previous = useRef(new Map<HTMLElement, number>())
  const animations = useRef(new WeakMap<HTMLElement, Animation>())

  useLayoutEffect(() => {
    if (!list.current) return
    const next = new Map(Array.from(list.current.children, child => {
      const row = child as HTMLElement
      return [row, row.offsetTop] as const
    }))
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const [row, top] of next) {
      const oldTop = previous.current.get(row)
      if (oldTop === undefined || oldTop === top) continue
      const animation = animations.current.get(row)
      const shift = animation?.playState === 'running'
        ? new DOMMatrixReadOnly(getComputedStyle(row).transform).m42 : 0
      animation?.cancel()
      if (!reduceMotion) {
        animations.current.set(row, row.animate([
          { transform: `translateY(${oldTop - top + shift}px)` },
          { transform: 'translateY(0)' }
        ], { duration: 220, easing: 'ease-out' }))
      }
    }
    previous.current = next
  }, [orderKey])

  return <div ref={list} className="rooms">{children}</div>
}
