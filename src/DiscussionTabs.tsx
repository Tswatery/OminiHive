import { useEffect, useRef } from 'react'
import { Popover } from '@radix-ui/themes'
import { MessageSquare, Plus, X } from 'lucide-react'
import { AgentIcon } from './AgentIcon'
import type { Agent } from './agentMeta'

type Tab = { id: string; dm_agent?: Agent | null }
export type ClosedDirect = { id: string; agent: Agent; unread: boolean; running: boolean }
type Props = {
  tabs: Tab[]; selected: string; agents: Agent[]; picker: boolean; closedDirects: ClosedDirect[]
  status: (id: string) => string; onPicker: (open: boolean) => void
  onSelect: (id: string) => void; onClose: (id: string) => void; onOpen: (agent: Agent) => void; onReopen: (id: string) => void
}

export function DiscussionTabs({ tabs, selected, agents, picker, closedDirects, status, onPicker, onSelect, onClose, onOpen, onReopen }: Props) {
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  const unreadCount = closedDirects.filter(d => d.unread).length
  const runningCount = closedDirects.filter(d => d.running).length
  const closedAgents = new Set(closedDirects.map(d => d.agent))
  const openAgents = new Set(tabs.map(t => t.dm_agent).filter(Boolean))
  const otherAgents = agents.filter(a => !closedAgents.has(a))
  const addLabel = unreadCount
    ? `打开或恢复私聊，${unreadCount} 个有新回复`
    : runningCount
      ? `打开或恢复私聊（${runningCount} 个执行中）`
      : closedDirects.length
        ? `打开或恢复私聊（${closedDirects.length} 个已收起）`
        : '打开私聊'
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
        {t.dm_agent && <button aria-label={'收起与 ' + t.dm_agent + ' 的私聊'} title="收起标签页（保留聊天记录，可从右侧 + 恢复）" onClick={() => onClose(t.id)}><X size={12} /></button>}
      </div>)}
    </div>
    <Popover.Root open={picker} onOpenChange={onPicker}>
      <Popover.Trigger><button className="discussion-add" aria-label={addLabel} title={addLabel}><Plus size={15} />
        {unreadCount > 0
          ? <span className="discussion-unread-count" aria-label={unreadCount + ' 个私聊有新回复'}>{unreadCount}</span>
          : runningCount > 0 && <span className="discussion-running-dot" aria-label={runningCount + ' 个已收起私聊执行中'} />}
      </button></Popover.Trigger>
      <Popover.Content className="discussion-picker" align="start">
        {closedDirects.length > 0 && <>
          <div className="discussion-picker-label">已收起的私聊</div>
          {closedDirects.map(d => (
            <button key={d.id} onClick={() => { onPicker(false); onReopen(d.id) }}>
              <AgentIcon name={d.agent} size={17} />
              私聊 · {d.agent}
              <small className={d.unread || d.running ? '' : 'muted'}>{d.running ? '执行中' : d.unread ? '有新回复' : '恢复记录'}</small>
            </button>
          ))}
          {otherAgents.length > 0 && <div className="discussion-picker-sep" />}
        </>}
        {closedDirects.length > 0 && otherAgents.length > 0 && <div className="discussion-picker-label">发起私聊</div>}
        {otherAgents.map(a => (
          <button key={a} onClick={() => onOpen(a)}>
            <AgentIcon name={a} size={17} />
            与 {a} 私聊
            {openAgents.has(a) && <small className="muted">已打开</small>}
          </button>
        ))}
      </Popover.Content>
    </Popover.Root>
  </div>
}
