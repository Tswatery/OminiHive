import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check, Copy, ExternalLink, FolderSearch, Maximize2,
  MessageSquarePlus, Pencil, Send, Trash2, X
} from 'lucide-react'
import { MarkdownView } from './MarkdownView'
import { ScrollArea } from './OverlayScrollbar'
import { FileTypeIcon } from './FileTypeIcon'
import type { PreviewResult } from './FileDrawer'
import type { LightboxImageItem } from './ImageLightbox'
import { fileExtLabel, formatBytes, friendlyDir, friendlyFileName, imageMetaLine } from './filePresentation'
import { writeClipboardText } from './clipboard'
import { SelectionQuotePopover } from './SelectionQuotePopover'
import {
  formatInlineNotesPrompt,
  formatQuotedSnippet,
  toPromptFilePath,
  type InlineFileNote
} from './quoteNotes'
import { parseUnifiedDiff, type ParsedDiff } from './diffTools'

const DEFAULT_PREVIEW_WIDTH = 460
const PREVIEW_WIDTH_KEY = 'ominihive:preview-width'

function clampPreviewWidth(w: number) {
  const max = Math.max(320, Math.min(980, window.innerWidth - 420))
  return Math.max(260, Math.min(max, Math.round(w)))
}

export function FilePreviewPanel({
  preview,
  loading,
  error,
  roomId,
  projectDir,
  targetLabel,
  onClose,
  onPreviewFile,
  onOpenLightbox,
  onFileContextMenu,
  onInsertPrompt,
  onSendPrompt
}: {
  preview: PreviewResult | null
  loading: boolean
  error: string
  roomId?: string
  projectDir?: string
  /** Current composer target label (e.g. "Claude") for the one-click send button */
  targetLabel?: string
  onClose: () => void
  onPreviewFile?: (targetPath: string) => void
  onOpenLightbox?: (items: LightboxImageItem[], index: number) => void
  onFileContextMenu?: (e: React.MouseEvent, absPath: string, allowPreview?: boolean) => void
  onInsertPrompt?: (text: string) => void
  onSendPrompt?: (text: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const [imgDims, setImgDims] = useState<{ w: number; h: number } | null>(null)
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(PREVIEW_WIDTH_KEY))
    return Number.isFinite(saved) && saved >= 260 ? clampPreviewWidth(saved) : DEFAULT_PREVIEW_WIDTH
  })
  const [resizing, setResizing] = useState(false)
  const widthRef = useRef(width)
  widthRef.current = width

  // Per-file inline review notes (persisted across file switches within the preview panel)
  const [notesByFile, setNotesByFile] = useState<Record<string, InlineFileNote[]>>({})
  const [draftRange, setDraftRange] = useState<{ startLine: number; endLine: number } | null>(null)
  const [draftText, setDraftText] = useState('')
  const [editingNoteId, setEditingNoteId] = useState('')
  const [editingNoteText, setEditingNoteText] = useState('')
  const [anchorLine, setAnchorLine] = useState<number | null>(null)
  const draftInputRef = useRef<HTMLTextAreaElement>(null)
  const previewBodyRef = useRef<HTMLDivElement>(null)

  const linkedLineRef = useRef<HTMLDivElement>(null)
  const range = preview?.kind === 'text' ? preview.range : undefined
  const centerLinkedLine = () => linkedLineRef.current?.scrollIntoView({ block: 'center', inline: 'nearest' })

  // Git diff state for text/code previews
  const [viewMode, setViewMode] = useState<'source' | 'diff'>('source')
  const [diffData, setDiffData] = useState<{ hasDiff: boolean; isUntracked: boolean; parsed: ParsedDiff } | null>(null)

  const filePath = preview?.path || ''
  const fileNotes = filePath ? (notesByFile[filePath] || []) : []
  const textLines = useMemo(
    () => (preview?.kind === 'text' ? preview.content.replace(/\r\n/g, '\n').split('\n') : []),
    [preview?.kind, preview?.kind === 'text' ? preview.content : '']
  )

  // Each IPC response is a fresh object, including repeat clicks on the same link.
  React.useLayoutEffect(() => {
    if (range) setViewMode('source')
  }, [range])

  React.useLayoutEffect(() => {
    if (range && !loading && viewMode === 'source') centerLinkedLine()
  }, [range, loading, viewMode])

  useEffect(() => {
    setImgDims(null)
    setDraftRange(null)
    setDraftText('')
    setEditingNoteId('')
    setEditingNoteText('')
    setAnchorLine(null)
    setViewMode('source')
    setDiffData(null)
  }, [preview?.path, preview?.kind === 'image' ? preview.dataUrl : ''])

  useEffect(() => {
    if (!roomId || !filePath || (preview?.kind !== 'text' && preview?.kind !== 'markdown')) {
      setDiffData(null)
      return
    }
    let alive = true
    window.hive.fileDiff?.(roomId, filePath)
      .then(res => {
        if (!alive) return
        if (res?.hasDiff && res.rawDiff) {
          const parsed = parseUnifiedDiff(res.rawDiff)
          if (parsed.rows.length > 0) {
            setDiffData({ hasDiff: true, isUntracked: Boolean(res.isUntracked), parsed })
            return
          }
        }
        setDiffData(null)
      })
      .catch(() => { if (alive) setDiffData(null) })
    return () => { alive = false }
  }, [roomId, filePath, preview?.kind, preview?.kind === 'text' || preview?.kind === 'markdown' ? preview.content.length : 0])

  useEffect(() => {
    if (draftRange) {
      requestAnimationFrame(() => draftInputRef.current?.focus())
    }
  }, [draftRange?.startLine, draftRange?.endLine])

  useEffect(() => {
    const onWinResize = () => setWidth(w => clampPreviewWidth(w))
    window.addEventListener('resize', onWinResize)
    return () => window.removeEventListener('resize', onWinResize)
  }, [])

  function startResize(e: React.MouseEvent) {
    e.preventDefault()
    const startX = e.clientX
    const startW = widthRef.current
    setResizing(true)
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (ev: MouseEvent) => {
      const next = clampPreviewWidth(startW + (startX - ev.clientX))
      widthRef.current = next
      setWidth(next)
    }
    const onUp = () => {
      setResizing(false)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      try { localStorage.setItem(PREVIEW_WIDTH_KEY, String(widthRef.current)) } catch {}
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function resetWidth() {
    const next = clampPreviewWidth(DEFAULT_PREVIEW_WIDTH)
    setWidth(next)
    try { localStorage.setItem(PREVIEW_WIDTH_KEY, String(next)) } catch {}
  }

  function copyPath(p: string) {
    if (!p) return
    void writeClipboardText(p)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  function onClickLineNumber(lineNo: number, shiftKey: boolean) {
    if (!filePath || (preview?.kind !== 'text' && preview?.kind !== 'markdown')) return
    if (shiftKey && anchorLine !== null) {
      const startLine = Math.min(anchorLine, lineNo)
      const endLine = Math.max(anchorLine, lineNo)
      setDraftRange({ startLine, endLine })
    } else {
      setAnchorLine(lineNo)
      setDraftRange({ startLine: lineNo, endLine: lineNo })
    }
    setEditingNoteId('')
  }

  function saveDraftNote() {
    const comment = draftText.trim()
    if (!filePath || !draftRange || !comment) return
    const rawLines = preview?.kind === 'text' || preview?.kind === 'markdown'
      ? preview.content.replace(/\r\n/g, '\n').split('\n')
      : textLines
    const snippet = rawLines.slice(draftRange.startLine - 1, draftRange.endLine).join('\n')
    const note: InlineFileNote = {
      id: Math.random().toString(36).slice(2) + Date.now().toString(36),
      startLine: draftRange.startLine,
      endLine: draftRange.endLine,
      codeSnippet: snippet,
      comment
    }
    setNotesByFile(prev => ({
      ...prev,
      [filePath]: [...(prev[filePath] || []), note]
    }))
    setDraftRange(null)
    setDraftText('')
  }

  function saveEditedNote(noteId: string) {
    const comment = editingNoteText.trim()
    if (!filePath || !comment) return
    setNotesByFile(prev => ({
      ...prev,
      [filePath]: (prev[filePath] || []).map(n => (n.id === noteId ? { ...n, comment } : n))
    }))
    setEditingNoteId('')
    setEditingNoteText('')
  }

  function deleteNote(noteId: string) {
    if (!filePath) return
    setNotesByFile(prev => {
      const next = (prev[filePath] || []).filter(n => n.id !== noteId)
      if (next.length) return { ...prev, [filePath]: next }
      const copy = { ...prev }
      delete copy[filePath]
      return copy
    })
  }

  function clearFileNotes() {
    if (!filePath) return
    setNotesByFile(prev => {
      if (!(filePath in prev)) return prev
      const copy = { ...prev }
      delete copy[filePath]
      return copy
    })
  }

  function dispatchNotes(mode: 'insert' | 'send') {
    if (!filePath || !fileNotes.length) return
    const prompt = formatInlineNotesPrompt(filePath, fileNotes, projectDir)
    if (!prompt) return
    if (mode === 'send' && onSendPrompt) {
      onSendPrompt(prompt)
      clearFileNotes()
    } else if (onInsertPrompt) {
      onInsertPrompt(prompt)
      clearFileNotes()
    }
  }

  const displayName = preview ? friendlyFileName(preview.name, preview.path) : ''
  const dirLabel = preview?.path ? friendlyDir(preview.path, projectDir) : ''
  const metaLine = preview
    ? (preview.kind === 'image'
        ? imageMetaLine({ width: imgDims?.w, height: imgDims?.h, name: preview.name, size: preview.size })
        : [fileExtLabel(preview.name), formatBytes(preview.size)].filter(Boolean).join(' · '))
    : ''

  const notesByEndLine = useMemo(() => {
    const map = new Map<number, InlineFileNote[]>()
    for (const n of fileNotes) {
      const list = map.get(n.endLine) || []
      list.push(n)
      map.set(n.endLine, list)
    }
    return map
  }, [fileNotes])

  const annotatedLines = useMemo(() => {
    const set = new Set<number>()
    for (const n of fileNotes) {
      for (let l = n.startLine; l <= n.endLine; l++) set.add(l)
    }
    return set
  }, [fileNotes])

  return (
    <aside
      className={'preview-drawer' + (resizing ? ' resizing' : '')}
      style={{ width, flexBasis: width }}
      aria-label="文件预览"
    >
      <div
        className="drawer-resizer"
        onMouseDown={startResize}
        onDoubleClick={resetWidth}
        title="左右拖动调整预览宽度（双击重置）"
        role="separator"
        aria-orientation="vertical"
      />
      <div className="preview-drawer-head">
        <div className="preview-drawer-title" title={preview?.path || ''}>
          {preview && <FileTypeIcon name={preview.name} size={16} />}
          <div className="preview-drawer-titletext">
            <strong>{displayName || (loading ? '加载预览中…' : '文件预览')}</strong>
            {preview && (dirLabel || metaLine) && (
              <span
                className="preview-drawer-sub"
                onContextMenu={e => onFileContextMenu?.(e, preview.path, false)}
              >
                {dirLabel && <span className="preview-drawer-dir">{dirLabel}</span>}
                {dirLabel && metaLine && <span className="preview-drawer-sep">·</span>}
                {metaLine && <span className="preview-drawer-meta">{metaLine}</span>}
              </span>
            )}
          </div>
        </div>
        <div className="preview-drawer-actions">
          {preview?.path && (
            <>
              <button
                type="button"
                className={'icon-btn' + (copied ? ' done' : '')}
                onClick={() => copyPath(preview.path)}
                title={copied ? '已复制绝对路径' : '复制绝对路径'}
                aria-label="复制绝对路径"
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => void window.hive.revealPath(preview.path, roomId)}
                title="在访达中显示"
                aria-label="在访达中显示"
              >
                <FolderSearch size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => void window.hive.openPath(preview.path, roomId)}
                title="用系统默认应用打开"
                aria-label="用系统默认应用打开"
              >
                <ExternalLink size={14} />
              </button>
              <span className="preview-drawer-divider" />
            </>
          )}
          <button type="button" className="icon-btn" title="关闭预览" aria-label="关闭预览" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>

      {error && <div className="file-err">{error}</div>}

      {(preview?.kind === 'text' || (preview?.kind === 'markdown' && diffData?.hasDiff)) && (
        <div className="preview-subbar">
          {diffData?.hasDiff ? (
            <div className="preview-mode-seg" role="tablist" aria-label="视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'source'}
                className={viewMode === 'source' ? 'on' : ''}
                onClick={() => setViewMode('source')}
              >
                原文
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'diff'}
                className={viewMode === 'diff' ? 'on' : ''}
                onClick={() => setViewMode('diff')}
              >
                <span>Diff</span>
                {diffData.parsed.added > 0 && <em className="diff-stat-add">+{diffData.parsed.added}</em>}
                {diffData.parsed.removed > 0 && <em className="diff-stat-del">-{diffData.parsed.removed}</em>}
              </button>
            </div>
          ) : range ? null : (
            <span className="preview-note-hint">
              <MessageSquarePlus size={12} />
              <span>点行号加批注（Shift 选多行）</span>
            </span>
          )}
          {range && viewMode === 'source' ? (
            range.startLine > textLines.length ? (
              <span className="preview-note-hint">第 {range.startLine} 行超出预览范围</span>
            ) : (
              <button type="button" className="preview-range" onClick={centerLinkedLine} title="重新定位到引用行">
                第 {range.startLine}{range.endLine > range.startLine ? '–' + range.endLine : ''} 行
              </button>
            )
          ) : diffData?.hasDiff && (
            <span className="preview-note-hint">点行号加批注</span>
          )}
        </div>
      )}

      {loading ? (
        <div className="preview-drawer-loading">
          <span className="pulse-dot" />
          <span>正在准备预览…</span>
        </div>
      ) : preview?.kind === 'pdf' ? (
        <div className="preview-drawer-pdf-wrap">
          <iframe className="preview-drawer-pdf" src={preview.dataUrl} title={preview.name} />
        </div>
      ) : (
        <div className="preview-drawer-content-host" ref={previewBodyRef}>
          <ScrollArea className="preview-drawer-body" insetTop={6} insetBottom={6}>
            {preview?.kind === 'image' && (
              <div className="preview-drawer-img-wrap">
                <button
                  type="button"
                  className="preview-drawer-img"
                  title="点击放大查看"
                  onClick={() => onOpenLightbox?.([{ path: preview.path, name: preview.name, dataUrl: preview.dataUrl }], 0)}
                  onContextMenu={e => onFileContextMenu?.(e, preview.path, false)}
                >
                  <img
                    src={preview.dataUrl}
                    alt={displayName}
                    draggable={false}
                    onLoad={e => {
                      const el = e.currentTarget
                      if (el.naturalWidth && el.naturalHeight) setImgDims({ w: el.naturalWidth, h: el.naturalHeight })
                    }}
                  />
                  <span className="preview-drawer-zoom-hint" aria-hidden="true">
                    <Maximize2 size={13} />
                    <span>点击放大</span>
                  </span>
                </button>
              </div>
            )}
            {viewMode === 'diff' && diffData?.hasDiff ? (
              <div className="preview-diff-lines" role="region" aria-label="Git Diff 预览">
                {diffData.parsed.rows.map((row, idx) => {
                  if (row.type === 'hunk') {
                    return (
                      <div key={'h-' + idx} className="preview-diff-hunk">
                        {row.text}
                      </div>
                    )
                  }
                  const lineNo = row.newLine
                  const inDraft = Boolean(lineNo && draftRange && lineNo >= draftRange.startLine && lineNo <= draftRange.endLine)
                  const hasNote = Boolean(lineNo && annotatedLines.has(lineNo))
                  const lineNotes = lineNo ? (notesByEndLine.get(lineNo) || []) : []
                  const showDraftHere = Boolean(lineNo && draftRange && draftRange.endLine === lineNo)
                  return (
                    <React.Fragment key={'d-' + idx}>
                      <div className={`preview-diff-row ${row.type}` + (inDraft ? ' selected' : '') + (hasNote ? ' noted' : '')}>
                        <span className="preview-diff-old">{row.oldLine ?? ''}</span>
                        {lineNo ? (
                          <button
                            type="button"
                            className="preview-diff-new clickable"
                            title={`第 ${lineNo} 行 · 点击添加批注（Shift+点击选区间）`}
                            onClick={e => onClickLineNumber(lineNo, e.shiftKey)}
                          >
                            <span className="preview-line-num">{lineNo}</span>
                            <span className="preview-line-plus" aria-hidden="true">+</span>
                          </button>
                        ) : (
                          <span className="preview-diff-new" />
                        )}
                        <span className="preview-diff-sign">{row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '}</span>
                        <span className="preview-line-text">{row.text || ' '}</span>
                      </div>
                      {lineNotes.map(note => (
                        <div key={note.id} className="inline-note-card">
                          <div className="inline-note-head">
                            <span className="inline-note-range">
                              {note.startLine === note.endLine ? `L${note.startLine}` : `L${note.startLine}-L${note.endLine}`}
                            </span>
                            <div className="inline-note-actions">
                              {editingNoteId === note.id ? (
                                <>
                                  <button type="button" className="inline-note-btn primary" disabled={!editingNoteText.trim()} onClick={() => saveEditedNote(note.id)}>
                                    <Check size={11} /> 保存
                                  </button>
                                  <button type="button" className="inline-note-btn" onClick={() => { setEditingNoteId(''); setEditingNoteText('') }}>取消</button>
                                </>
                              ) : (
                                <>
                                  <button type="button" className="inline-note-btn" title="编辑批注" onClick={() => { setEditingNoteId(note.id); setEditingNoteText(note.comment); setDraftRange(null) }}>
                                    <Pencil size={11} />
                                  </button>
                                  <button type="button" className="inline-note-btn danger" title="删除批注" onClick={() => deleteNote(note.id)}>
                                    <Trash2 size={11} />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                          {editingNoteId === note.id ? (
                            <textarea
                              className="inline-note-textarea"
                              rows={2}
                              value={editingNoteText}
                              onChange={e => setEditingNoteText(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditingNoteId(''); setEditingNoteText('') }
                                else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); saveEditedNote(note.id) }
                              }}
                            />
                          ) : (
                            <div className="inline-note-body">{note.comment}</div>
                          )}
                        </div>
                      ))}
                      {showDraftHere && draftRange && (
                        <div className="inline-note-card draft">
                          <div className="inline-note-head">
                            <span className="inline-note-range">
                              批注 {draftRange.startLine === draftRange.endLine ? `L${draftRange.startLine}` : `L${draftRange.startLine}-L${draftRange.endLine}`}
                            </span>
                            <button type="button" className="inline-note-btn" aria-label="取消批注" onClick={() => { setDraftRange(null); setDraftText('') }}>
                              <X size={12} />
                            </button>
                          </div>
                          <textarea
                            ref={draftInputRef}
                            className="inline-note-textarea"
                            rows={2}
                            placeholder="写下修改意见或问题…（Enter 保存，Shift+Enter 换行）"
                            value={draftText}
                            onChange={e => setDraftText(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraftRange(null); setDraftText('') }
                              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); saveDraftNote() }
                            }}
                          />
                          <div className="inline-note-foot">
                            <button type="button" className="inline-note-btn" onClick={() => { setDraftRange(null); setDraftText('') }}>取消</button>
                            <button type="button" className="inline-note-btn primary" disabled={!draftText.trim()} onClick={saveDraftNote}>添加批注</button>
                          </div>
                        </div>
                      )}
                    </React.Fragment>
                  )
                })}
              </div>
            ) : preview?.kind === 'markdown' ? (
              <div className="preview-drawer-md">
                <MarkdownView
                  content={preview.content}
                  roomId={roomId}
                  projectDir={projectDir}
                  onPreviewFile={onPreviewFile}
                  onOpenLightbox={onOpenLightbox}
                  onFileContextMenu={onFileContextMenu}
                />
              </div>
            ) : preview?.kind === 'text' ? (
              <div className="preview-code-lines" role="region" aria-label="代码预览">
                {textLines.map((lineText, idx) => {
                  const lineNo = idx + 1
                  const inDraft = Boolean(draftRange && lineNo >= draftRange.startLine && lineNo <= draftRange.endLine)
                  const hasNote = annotatedLines.has(lineNo)
                  const lineNotes = notesByEndLine.get(lineNo) || []
                  const showDraftHere = Boolean(draftRange && draftRange.endLine === lineNo)
                  return (
                    <React.Fragment key={lineNo}>
                      <div
                        ref={range?.startLine === lineNo ? linkedLineRef : undefined}
                        className={'preview-code-row' + (inDraft ? ' selected' : '') + (hasNote ? ' noted' : '') +
                          (range && lineNo >= range.startLine && lineNo <= range.endLine ? ' linked' : '')}
                      >
                        <button
                          type="button"
                          className="preview-line-no"
                          title={`第 ${lineNo} 行 · 点击添加批注（Shift+点击选行区间）`}
                          onClick={e => onClickLineNumber(lineNo, e.shiftKey)}
                        >
                          <span className="preview-line-num">{lineNo}</span>
                          <span className="preview-line-plus" aria-hidden="true">+</span>
                        </button>
                        <span className="preview-line-text">{lineText || ' '}</span>
                      </div>

                      {lineNotes.map(note => (
                        <div key={note.id} className="inline-note-card">
                          <div className="inline-note-head">
                            <span className="inline-note-range">
                              {note.startLine === note.endLine ? `L${note.startLine}` : `L${note.startLine}-L${note.endLine}`}
                            </span>
                            <div className="inline-note-actions">
                              {editingNoteId === note.id ? (
                                <>
                                  <button
                                    type="button"
                                    className="inline-note-btn primary"
                                    disabled={!editingNoteText.trim()}
                                    onClick={() => saveEditedNote(note.id)}
                                  >
                                    <Check size={11} /> 保存
                                  </button>
                                  <button
                                    type="button"
                                    className="inline-note-btn"
                                    onClick={() => { setEditingNoteId(''); setEditingNoteText('') }}
                                  >
                                    取消
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="inline-note-btn"
                                    title="编辑批注"
                                    onClick={() => { setEditingNoteId(note.id); setEditingNoteText(note.comment); setDraftRange(null) }}
                                  >
                                    <Pencil size={11} />
                                  </button>
                                  <button
                                    type="button"
                                    className="inline-note-btn danger"
                                    title="删除批注"
                                    onClick={() => deleteNote(note.id)}
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                          {editingNoteId === note.id ? (
                            <textarea
                              className="inline-note-textarea"
                              rows={2}
                              value={editingNoteText}
                              onChange={e => setEditingNoteText(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Escape') {
                                  e.preventDefault(); e.stopPropagation()
                                  setEditingNoteId(''); setEditingNoteText('')
                                } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                  e.preventDefault(); saveEditedNote(note.id)
                                }
                              }}
                            />
                          ) : (
                            <div className="inline-note-body">{note.comment}</div>
                          )}
                        </div>
                      ))}

                      {showDraftHere && draftRange && (
                        <div className="inline-note-card draft">
                          <div className="inline-note-head">
                            <span className="inline-note-range">
                              批注 {draftRange.startLine === draftRange.endLine ? `L${draftRange.startLine}` : `L${draftRange.startLine}-L${draftRange.endLine}`}
                            </span>
                            <button
                              type="button"
                              className="inline-note-btn"
                              aria-label="取消批注"
                              onClick={() => { setDraftRange(null); setDraftText('') }}
                            >
                              <X size={12} />
                            </button>
                          </div>
                          <textarea
                            ref={draftInputRef}
                            className="inline-note-textarea"
                            rows={2}
                            placeholder="写下修改意见或问题…（Enter 保存，Shift+Enter 换行）"
                            value={draftText}
                            onChange={e => setDraftText(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Escape') {
                                e.preventDefault(); e.stopPropagation()
                                setDraftRange(null); setDraftText('')
                              } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault()
                                saveDraftNote()
                              }
                            }}
                          />
                          <div className="inline-note-foot">
                            <button
                              type="button"
                              className="inline-note-btn"
                              onClick={() => { setDraftRange(null); setDraftText('') }}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="inline-note-btn primary"
                              disabled={!draftText.trim()}
                              onClick={saveDraftNote}
                            >
                              添加批注
                            </button>
                          </div>
                        </div>
                      )}
                    </React.Fragment>
                  )
                })}
              </div>
            ) : null}
            {preview?.kind === 'binary' && (
              <div className="preview-binary">
                <p>{preview.note || '此文件格式暂不支持内置预览，可点击右上角用系统应用打开。'}</p>
              </div>
            )}
          </ScrollArea>
          {onInsertPrompt && (preview?.kind === 'text' || preview?.kind === 'markdown') && (
            <SelectionQuotePopover
              containerRef={previewBodyRef}
              enabled={Boolean(preview && !loading)}
              label="引用到输入框"
              onQuote={selected => {
                const label = toPromptFilePath(preview.path, projectDir) || preview.name
                const block = formatQuotedSnippet(selected, label)
                if (block) onInsertPrompt(block)
              }}
            />
          )}
        </div>
      )}

      {fileNotes.length > 0 && (onInsertPrompt || onSendPrompt) && (
        <div className="preview-notes-bar">
          <span className="preview-notes-count">
            <MessageSquarePlus size={13} />
            <span>已标 {fileNotes.length} 条批注</span>
          </span>
          <div className="preview-notes-btns">
            <button
              type="button"
              className="preview-notes-btn ghost"
              onClick={clearFileNotes}
              title="清空当前文件批注"
            >
              清空
            </button>
            {onInsertPrompt && (
              <button
                type="button"
                className="preview-notes-btn"
                onClick={() => dispatchNotes('insert')}
              >
                填入输入框
              </button>
            )}
            {onSendPrompt && (
              <button
                type="button"
                className="preview-notes-btn primary"
                onClick={() => dispatchNotes('send')}
              >
                <Send size={12} />
                <span>发给 {targetLabel || 'Agent'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </aside>
  )
}
