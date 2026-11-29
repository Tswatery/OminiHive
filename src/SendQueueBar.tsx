import React, { useEffect, useRef, useState } from 'react'
import { Check, Clock, Pencil, X, Zap } from 'lucide-react'
import type { QueuedMessage } from './sendQueue'

/** Pending messages of the current room, shown above the composer, with inline editing. */
export function SendQueueBar<A extends string>({
  items,
  onSendNow,
  onWithdraw,
  onEdit
}: {
  items: QueuedMessage<A>[]
  /** interrupt the running agent(s) and send this item next */
  onSendNow: (item: QueuedMessage<A>) => void
  /** drop from the queue and restore its text to the composer */
  onWithdraw: (item: QueuedMessage<A>) => void
  /** save edited text for a queued item in place */
  onEdit?: (item: QueuedMessage<A>, nextRaw: string) => void
}) {
  const [editingId, setEditingId] = useState('')
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editingId && !items.some(i => i.id === editingId)) {
      setEditingId('')
      setDraft('')
    }
  }, [items, editingId])

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus()
      const len = inputRef.current?.value.length ?? 0
      inputRef.current?.setSelectionRange(len, len)
    }
  }, [editingId])

  if (!items.length) return null

  function beginEdit(q: QueuedMessage<A>) {
    if (!onEdit) return
    setEditingId(q.id)
    setDraft(q.raw)
  }

  function commitEdit(q: QueuedMessage<A>) {
    const clean = draft.trim()
    if (clean && clean !== q.raw) onEdit?.(q, clean)
    setEditingId('')
    setDraft('')
  }

  function cancelEdit() {
    setEditingId('')
    setDraft('')
  }

  return (
    <div className="queue-bar">
      <div className="queue-bar-head">
        <Clock size={12} />
        <span>待发队列 · {items.length} 条（当前任务完成后自动发送）</span>
      </div>
      <div className="queue-bar-list">
        {items.map(q => {
          const isEditing = editingId === q.id
          return (
            <div key={q.id} className={'queue-item' + (isEditing ? ' editing' : '')}>
              <span className="queue-item-target">{q.targets === 'all' ? '@all' : q.targetList.join('、')}</span>
              {isEditing ? (
                <input
                  ref={inputRef}
                  type="text"
                  className="queue-item-input"
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      e.stopPropagation()
                      commitEdit(q)
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      cancelEdit()
                    }
                  }}
                />
              ) : (
                <span
                  className="queue-item-text"
                  title={q.error ? q.error : `${q.raw}${onEdit ? '（双击编辑）' : ''}`}
                  onDoubleClick={() => beginEdit(q)}
                >
                  {q.error && <span className="queue-item-error">发送失败</span>}
                  {q.raw}
                </span>
              )}
              <div className="queue-item-actions">
                {isEditing ? (
                  <>
                    <button
                      type="button"
                      className="queue-item-save"
                      title="保存修改 (Enter)"
                      aria-label="保存修改"
                      disabled={!draft.trim()}
                      onClick={() => commitEdit(q)}
                    >
                      <Check size={12} />
                    </button>
                    <button
                      type="button"
                      className="queue-item-del"
                      title="取消编辑 (Esc)"
                      aria-label="取消编辑"
                      onClick={cancelEdit}
                    >
                      <X size={12} />
                    </button>
                  </>
                ) : (
                  <>
                    {onEdit && (
                      <button
                        type="button"
                        className="queue-item-edit"
                        title="原地编辑待发内容"
                        aria-label="编辑排队消息"
                        onClick={() => beginEdit(q)}
                      >
                        <Pencil size={11} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="queue-item-now"
                      title={q.error ? '重新发送：' + q.error : '立即打断当前运行并发送此消息'}
                      onClick={() => onSendNow(q)}
                    >
                      <Zap size={11} />
                      <span>{q.error ? '重试' : '打断发'}</span>
                    </button>
                    <button
                      type="button"
                      className="queue-item-del"
                      title="撤回排队（恢复到输入框）"
                      aria-label="撤回排队"
                      onClick={() => onWithdraw(q)}
                    >
                      <X size={12} />
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
