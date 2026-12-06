import React from 'react'
import { Dialog, IconButton } from '@radix-ui/themes'
import { FilePlus2, Share2, X } from 'lucide-react'

export function NewRoomConsensusDialog({
  open,
  projectName,
  count,
  onClose,
  onChoose
}: {
  open: boolean
  projectName: string
  count: number
  onClose: () => void
  onChoose: (scope: 'shared' | 'own') => void
}) {
  return (
    <Dialog.Root open={open} onOpenChange={v => { if (!v) onClose() }}>
      <Dialog.Content maxWidth="440px" className="new-room-dialog">
        <div className="nr-head">
          <div>
            <Dialog.Title size="4" mb="1">新讨论的共识</Dialog.Title>
            <Dialog.Description size="2" color="gray">
              {projectName ? `“${projectName}”` : '当前项目'}已有 {count} 条项目共识。新讨论要如何开始？
            </Dialog.Description>
          </div>
          <Dialog.Close>
            <IconButton variant="ghost" color="gray" aria-label="关闭">
              <X size={16} />
            </IconButton>
          </Dialog.Close>
        </div>

        <div className="nr-choices">
          <button type="button" className="nr-choice shared" onClick={() => onChoose('shared')}>
            <span className="nr-choice-icon"><Share2 size={18} /></span>
            <span className="nr-choice-copy">
              <strong>共享之前共识</strong>
              <small>沿用项目已积累的 {count} 条共识，与同一文件夹下的其它讨论保持同步。</small>
            </span>
          </button>
          <button type="button" className="nr-choice own" onClick={() => onChoose('own')}>
            <span className="nr-choice-icon"><FilePlus2 size={18} /></span>
            <span className="nr-choice-copy">
              <strong>开始新共识</strong>
              <small>从空白背景开始；之后可以随时在黑板里导入项目已有共识。</small>
            </span>
          </button>
        </div>

        <p className="nr-foot">共识只影响 Agent 的上下文注入；不改变已有对话和历史记录。</p>
      </Dialog.Content>
    </Dialog.Root>
  )
}
