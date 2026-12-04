import React from 'react'
import { Button, Dialog, Flex, IconButton } from '@radix-ui/themes'
import { Download, ExternalLink, Sparkles, X } from 'lucide-react'
import { MarkdownView } from './MarkdownView'

export type AppUpdateInfo = {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  name: string
  notes: string
  publishedAt: string
  releaseUrl: string
  downloadUrl: string
  assetName: string
  assetSize: number
}

function formatAssetSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const mb = bytes / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(mb >= 100 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function formatDate(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function UpdateModal({
  open,
  info,
  onClose,
  onSkip,
  onDownload,
  onOpenRelease
}: {
  open: boolean
  info: AppUpdateInfo | null
  onClose: () => void
  onSkip: (version: string) => void
  onDownload: (url: string) => void
  onOpenRelease: (url: string) => void
}) {
  if (!info) return null
  const sizeText = formatAssetSize(info.assetSize)
  const dateText = formatDate(info.publishedAt)
  return (
    <Dialog.Root open={open} onOpenChange={v => { if (!v) onClose() }}>
      <Dialog.Content maxWidth="480px" className="update-dialog">
        <Flex align="start" justify="between" gap="3">
          <div className="update-head">
            <div className="update-title-row">
              <span className="update-badge-ico" aria-hidden="true">
                <Sparkles size={15} />
              </span>
              <Dialog.Title size="4" mb="0">
                发现新版本 v{info.latestVersion}
              </Dialog.Title>
            </div>
            <Dialog.Description size="2" color="gray" mt="1">
              当前版本 v{info.currentVersion} → 最新版本 v{info.latestVersion}
              {dateText ? ` · 发布于 ${dateText}` : ''}
            </Dialog.Description>
          </div>
          <Dialog.Close>
            <IconButton variant="ghost" color="gray" aria-label="关闭更新提示">
              <X size={16} />
            </IconButton>
          </Dialog.Close>
        </Flex>

        <div className="update-notes-box">
          {info.notes ? (
            <div className="update-notes-md">
              <MarkdownView content={info.notes} />
            </div>
          ) : (
            <p className="update-notes-fallback">
              新版本包含功能优化与问题修复，建议升级以获得最新体验。
            </p>
          )}
        </div>

        <div className="update-meta-row">
          {info.assetName ? (
            <span className="update-asset-name" title={info.assetName}>
              安装包：{info.assetName}{sizeText ? `（${sizeText}）` : ''}
            </span>
          ) : <span />}
          {info.releaseUrl && (
            <button
              type="button"
              className="update-link-btn"
              onClick={() => onOpenRelease(info.releaseUrl)}
            >
              <span>完整发布说明</span>
              <ExternalLink size={12} />
            </button>
          )}
        </div>

        <div className="update-actions">
          <button
            type="button"
            className="update-skip-btn"
            onClick={() => onSkip(info.latestVersion)}
          >
            跳过此版本
          </button>
          <div className="update-actions-right">
            <Button variant="soft" color="gray" size="2" onClick={onClose}>
              稍后再说
            </Button>
            <Button
              size="2"
              onClick={() => onDownload(info.downloadUrl || info.releaseUrl)}
            >
              <Download size={14} />
              <span>立即更新</span>
            </Button>
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  )
}
