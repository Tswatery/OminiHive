import React from 'react'
import { Button, Dialog, Flex, IconButton } from '@radix-ui/themes'
import { Check, Download, ExternalLink, RefreshCw, Sparkles, X } from 'lucide-react'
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
  assetDigest: string
}

export type UpdatePhase = 'idle' | 'downloading' | 'verifying' | 'extracting' | 'ready' | 'installing' | 'error'

export type AppUpdateProgress = {
  phase: Exclude<UpdatePhase, 'idle'>
  received?: number
  total?: number
  version?: string
  message?: string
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
  phase = 'idle',
  progress,
  error,
  canAutoUpdate,
  onClose,
  onSkip,
  onDownload,
  onInstall,
  onManualDownload,
  onOpenRelease
}: {
  open: boolean
  info: AppUpdateInfo | null
  phase?: UpdatePhase
  progress?: AppUpdateProgress | null
  error?: string
  canAutoUpdate: boolean
  onClose: () => void
  onSkip: (version: string) => void
  onDownload: () => void
  onInstall: () => void
  onManualDownload: () => void
  onOpenRelease: (url: string) => void
}) {
  if (!info) return null
  const sizeText = formatAssetSize(info.assetSize)
  const dateText = formatDate(info.publishedAt)
  const busy = phase === 'downloading' || phase === 'verifying' || phase === 'extracting' || phase === 'installing'
  const received = Number(progress?.received) || 0
  const total = Number(progress?.total) || info.assetSize || 0
  const percent = total > 0 ? Math.max(0, Math.min(100, Math.round(received / total * 100))) : null
  const receivedText = received > 0 ? formatAssetSize(received) : ''
  const totalText = total > 0 ? formatAssetSize(total) : ''
  const transferText = receivedText && totalText ? ` · ${receivedText} / ${totalText}` : receivedText ? ` · ${receivedText}` : ''

  const statusText = phase === 'downloading'
    ? (percent !== null ? `正在下载 ${percent}%${transferText}` : '正在下载安装包…')
    : phase === 'verifying'
      ? '正在校验安装包完整性…'
      : phase === 'extracting'
        ? '正在解压更新…'
        : phase === 'ready'
          ? '更新包已就绪，重启 OminiHive 后自动替换并启动新版本。'
          : phase === 'installing'
            ? '正在退出并安装，应用会自动重启…'
            : ''

  const primary = !canAutoUpdate ? (
    <Button size="2" onClick={onManualDownload}>
      <Download size={14} />
      <span>手动下载</span>
    </Button>
  ) : phase === 'error' ? (
    <Button size="2" onClick={onDownload}>
      <RefreshCw size={14} />
      <span>重试下载</span>
    </Button>
  ) : phase === 'ready' ? (
    <Button size="2" onClick={onInstall}>
      <RefreshCw size={14} />
      <span>重启并更新</span>
    </Button>
  ) : phase === 'installing' ? (
    <Button size="2" loading>
      <span>正在安装…</span>
    </Button>
  ) : busy ? (
    <Button size="2" disabled>
      <span>{phase === 'downloading' ? '下载中…' : '准备中…'}</span>
    </Button>
  ) : (
    <Button size="2" onClick={onDownload}>
      <Download size={14} />
      <span>立即更新</span>
    </Button>
  )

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

        {statusText && (
          <div className={'update-progress' + (phase === 'error' ? ' error' : '')}>
            {phase === 'ready' ? (
              <div className="update-progress-line ready">
                <Check size={13} />
                <span>{statusText}</span>
              </div>
            ) : (
              <>
                {phase !== 'error' && (
                  <div className="update-progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
                    <div
                      className={'update-progress-fill' + (percent === null ? ' indeterminate' : '')}
                      style={percent !== null ? { width: `${percent}%` } : undefined}
                    />
                  </div>
                )}
                <div className="update-progress-line">
                  <span>{statusText}</span>
                  {phase === 'downloading' && percent !== null && <span>{percent}%</span>}
                </div>
              </>
            )}
          </div>
        )}
        {phase === 'error' && error && (
          <p className="update-error" role="alert">{error}</p>
        )}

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
            disabled={busy}
            onClick={() => onSkip(info.latestVersion)}
          >
            跳过此版本
          </button>
          <div className="update-actions-right">
            {(phase === 'idle' || phase === 'error') && canAutoUpdate && (
              <button type="button" className="update-link-btn" onClick={onManualDownload}>
                手动下载
              </button>
            )}
            <Button variant="soft" color="gray" size="2" onClick={onClose}>
              稍后再说
            </Button>
            {primary}
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  )
}
