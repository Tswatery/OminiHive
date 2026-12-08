import { useEffect, useRef } from 'react'
import { Popover } from '@radix-ui/themes'
import { MessageSquare, Plus, X } from 'lucide-react'
import { AgentIcon } from './AgentIcon'
import type { Agent } from './agentMeta'

type Tab = { id: string; dm_agent?: Agent | null }
type Props = {
  tabs: Tab[]; selected: string; agents: Agent[]; picker: boolean; hiddenUnread: Agent[]
  status: (id: string) => string; onPicker: (open: boolean) => void
  onSelect: (id: string) => void; onClose: (id: string) => void; onOpen: (agent: Agent) => void
}

export function DiscussionTabs({ tabs, selected, agents, picker, hiddenUnread, status, onPicker, onSelect, onClose, onOpen }: Props) {
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  return <div className="discussion-nav">
    <div ref={strip} className="discussion-tabs" role="tablist" aria-label="当前讨论" onKeyDown={e => {
      if ((e.target as HTMLElement).getAttribute('role') !== 'tab') return
      const index = tabs.findIndex(t => t.id === selected)
      const next = e.key === 'ArrowRight' ? (index + 1) % tabs.length : e.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
        : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1
      if (next < 0) return
      e.preventDefault()
      onSelect(tabs[next].id)
      document.getElementById('discussion-' + tabs[next].id)?.focus()
    }}>
      {tabs.map(t => <div className="discussion-tab" key={t.id}>
        <button role="tab" id={'discussion-' + t.id} aria-selected={selected === t.id} tabIndex={selected === t.id ? 0 : -1}
          onClick={() => onSelect(t.id)}>
          {t.dm_agent ? <AgentIcon name={t.dm_agent} size={14} /> : <MessageSquare size={14} />}
          {t.dm_agent ? '私聊 · ' + t.dm_agent : '主讨论'}
          {status(t.id) && <small>{status(t.id)}</small>}
        </button>
        {t.dm_agent && <button aria-label={'收起与 ' + t.dm_agent + ' 的私聊'} onClick={() => onClose(t.id)}><X size={12} /></button>}
      </div>)}
    </div>
    <Popover.Root open={picker} onOpenChange={onPicker}>
      <Popover.Trigger><button className="discussion-add" aria-label={hiddenUnread.length ? '打开私聊，' + hiddenUnread.length + ' 个有新回复' : '打开私聊'} title={hiddenUnread.length ? '收起的私聊有新回复' : '打开私聊'}><Plus size={15} />
        {hiddenUnread.length > 0 && <span className="discussion-unread-count" aria-label={hiddenUnread.length + ' 个私聊有新回复'}>{hiddenUnread.length}</span>}
      </button></Popover.Trigger>
      <Popover.Content className="discussion-picker" align="start">
        {[...new Set([...hiddenUnread, ...agents])].map(a => <button key={a} onClick={() => onOpen(a)}><AgentIcon name={a} size={17} />与 {a} 私聊{hiddenUnread.includes(a) && <small>有新回复</small>}</button>)}
      </Popover.Content>
    </Popover.Root>
  </div>
}
