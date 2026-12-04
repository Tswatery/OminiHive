import React, { useEffect, useMemo, useState } from 'react'
import { Popover } from '@radix-ui/themes'
import { BookMarked, Check, ChevronDown, ChevronRight, Download, ExternalLink, Folder, FolderOpen, FolderTree, PanelLeft, RefreshCw, Search, SquarePen } from 'lucide-react'
import { TypewriterTitle, isAutoTitle } from './TypewriterTitle'
import { Tip } from './Tip'

export type ChatHeaderProps = {
  collapsed: boolean
  onExpandSidebar: () => void
  /** Shown only while the sidebar is collapsed, since the sidebar owns the "new room" entry otherwise. */
  onNewRoom: () => void
  project: { id: string; name: string; dir: string } | null
  currentRoom: { id: string; project: string; title: string; subdir?: string; title_locked?: number; title_auto?: number } | null
  onOpenProjectDir: (dir: string) => void
  onListSubdirs?: (projectId: string) => Promise<string[]>
  onSelectSubdir?: (subdir: string) => Promise<void> | void
  /** Slot for the room-members picker (kept outside so the header doesn't forward its props). */
  members?: React.ReactNode
  syncing: boolean
  onSyncRoom: () => void
  showBoard: boolean
  boardCount: number
  boardActive: boolean
  onToggleBoard: () => void
  showFiles: boolean
  onToggleFiles: () => void
  onOpenImport: () => void
}

function joinDir(root: string, sub: string): string {
  if (!sub) return root
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return root.replace(/[\\/]+$/, '') + sep + sub.split('/').join(sep)
}

function SubdirPicker({
  project,
  subdir,
  onListSubdirs,
  onSelectSubdir,
  onOpenDir
}: {
  project: { id: string; name: string; dir: string }
  subdir: string
  onListSubdirs: (projectId: string) => Promise<string[]>
  onSelectSubdir: (subdir: string) => Promise<void> | void
  onOpenDir: (dir: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [subdirs, setSubdirs] = useState<string[]>([])
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true)
    setQuery('')
    void onListSubdirs(project.id)
      .then(list => { if (alive) setSubdirs(Array.isArray(list) ? list : []) })
      .catch(() => { if (alive) setSubdirs([]) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [open, project.id, onListSubdirs])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return subdirs
    return subdirs.filter(d => d.toLowerCase().includes(q))
  }, [subdirs, query])

  const effectiveDir = joinDir(project.dir, subdir)
  const displayLabel = subdir ? (subdir.split('/').pop() || subdir) : '根目录'

  async function pick(next: string) {
    setOpen(false)
    if (next === subdir) return
    await onSelectSubdir(next)
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip
        side="bottom"
        content={subdir ? `当前对话工作目录：${effectiveDir}（点击切换子文件夹）` : `当前对话工作在项目根目录（点击选择子文件夹）`}
      >
        <Popover.Trigger>
          <button
            type="button"
            className={'head-subdir-btn' + (subdir ? ' active' : '')}
            aria-label="选择当前对话的工作子文件夹"
          >
            <span>{displayLabel}</span>
            <ChevronDown size={11} className="head-subdir-caret" />
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Content side="bottom" align="start" sideOffset={6} className="subdir-popover">
        <div className="subdir-popover-head">
          <span className="subdir-popover-title">对话工作目录</span>
          <button
            type="button"
            className="subdir-open-btn"
            title={`在文件管理器打开 ${effectiveDir}`}
            onClick={() => { setOpen(false); onOpenDir(effectiveDir) }}
          >
            <ExternalLink size={12} />
            <span>打开</span>
          </button>
        </div>
        {subdirs.length > 5 && (
          <div className="subdir-search">
            <Search size={12} />
            <input
              type="text"
              spellCheck={false}
              placeholder="筛选子文件夹…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
        )}
        <div className="subdir-list">
          {!query.trim() && (
            <button
              type="button"
              className={'subdir-item' + (!subdir ? ' active' : '')}
              onClick={() => void pick('')}
            >
              <Folder size={13} className="subdir-item-ico" />
              <span className="subdir-item-name">
                <strong>项目根目录</strong>
                <em>{project.name}</em>
              </span>
              {!subdir && <Check size={13} className="subdir-check" />}
            </button>
          )}
          {loading ? (
            <div className="subdir-empty">正在读取子文件夹…</div>
          ) : filtered.length ? (
            filtered.map(rel => {
              const parts = rel.split('/')
              const leaf = parts.pop() || rel
              const parent = parts.join(' / ')
              const isSelected = subdir === rel
              return (
                <button
                  key={rel}
                  type="button"
                  className={'subdir-item' + (isSelected ? ' active' : '') + (parts.length > 0 ? ' nested' : '')}
                  title={joinDir(project.dir, rel)}
                  onClick={() => void pick(rel)}
                >
                  {isSelected ? <FolderOpen size={13} className="subdir-item-ico" /> : <Folder size={13} className="subdir-item-ico" />}
                  <span className="subdir-item-name">
                    {parent && <em className="subdir-parent">{parent} / </em>}
                    <strong>{leaf}</strong>
                  </span>
                  {isSelected && <Check size={13} className="subdir-check" />}
                </button>
              )
            })
          ) : (
            <div className="subdir-empty">
              {query.trim() ? '没有匹配的子文件夹' : '当前项目下暂无子文件夹'}
            </div>
          )}
        </div>
      </Popover.Content>
    </Popover.Root>
  )
}

export function ChatHeader({
  collapsed,
  onExpandSidebar,
  onNewRoom,
  project,
  currentRoom,
  onOpenProjectDir,
  onListSubdirs,
  onSelectSubdir,
  members,
  syncing,
  onSyncRoom,
  showBoard,
  boardCount,
  boardActive,
  onToggleBoard,
  showFiles,
  onToggleFiles,
  onOpenImport
}: ChatHeaderProps) {
  return (
    <header className={'chathead ' + (collapsed ? 'with-traffic-lights' : '')}>
      {collapsed && (
        <>
          <Tip side="bottom" content="展开项目栏 (⌘/)">
            <button type="button" className="icon-btn" aria-label="展开项目栏" onClick={onExpandSidebar}>
              <PanelLeft size={16} />
            </button>
          </Tip>
          {project && (
            <Tip side="bottom" content="新建讨论 (⌘N)">
              <button type="button" className="icon-btn" aria-label="新讨论" onClick={onNewRoom}>
                <SquarePen size={15} />
              </button>
            </Tip>
          )}
        </>
      )}
      <div className="head-title">
        {project ? (
          <>
            <Tip side="bottom" content={'在 Finder 打开 ' + project.dir}>
              <span className="head-proj" onClick={() => onOpenProjectDir(project.dir)}>
                {project.name}
              </span>
            </Tip>
            {currentRoom && onListSubdirs && onSelectSubdir && (
              <>
                <span className="head-slash" aria-hidden="true">/</span>
                <SubdirPicker
                  project={project}
                  subdir={currentRoom.subdir || ''}
                  onListSubdirs={onListSubdirs}
                  onSelectSubdir={onSelectSubdir}
                  onOpenDir={onOpenProjectDir}
                />
              </>
            )}
            <ChevronRight size={13} className="head-sep" />
            {currentRoom && (
              <strong><TypewriterTitle key={currentRoom.id} text={currentRoom.title} animate={isAutoTitle(currentRoom)} /></strong>
            )}
          </>
        ) : (
          <strong>OminiHive</strong>
        )}
      </div>

      <div className="head-actions">
        {project && (
          <>
            {members}
            <Tip
              side="bottom"
              content={
                showBoard
                  ? '收起项目共识黑板'
                  : `打开项目共识黑板${boardCount > 0 ? `（${boardCount} 条活跃共识）` : ''}`
              }
            >
              <button
                type="button"
                className={'head-board-btn' + (showBoard ? ' active' : '') + (boardActive && boardCount > 0 ? ' live' : '')}
                onClick={onToggleBoard}
                aria-label="项目共识黑板"
              >
                <BookMarked size={14} />
                <span>共识</span>
                {boardCount > 0 && <em className="head-board-count">{boardCount}</em>}
              </button>
            </Tip>
            <Tip side="bottom" allowDisabled content="从客户端同步外部最新对话">
              <button
                type="button"
                className="head-icon-btn"
                disabled={syncing}
                onClick={onSyncRoom}
                aria-label="同步外部对话"
              >
                <RefreshCw size={15} className={syncing ? 'spin' : ''} />
              </button>
            </Tip>
            <Tip side="bottom" content={showFiles ? '收起项目文件目录' : '展开项目文件目录'}>
              <button
                type="button"
                className={'head-icon-btn' + (showFiles ? ' active' : '')}
                onClick={onToggleFiles}
                aria-label="项目文件"
              >
                <FolderTree size={15} />
              </button>
            </Tip>
            <Tip side="bottom" content="从外部客户端导入已有会话">
              <button
                type="button"
                className="head-icon-btn"
                onClick={onOpenImport}
                aria-label="导入会话"
              >
                <Download size={15} />
              </button>
            </Tip>
          </>
        )}
      </div>
    </header>
  )
}
