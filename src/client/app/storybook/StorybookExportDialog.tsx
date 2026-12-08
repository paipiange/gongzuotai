import { DownloadSimple, Export, MagnifyingGlassPlus, Warning, X } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { computePageTypography, STORYBOOK_LAYOUTS } from '../../../shared/storybook/layout'
import type {
  StorybookDetail, StorybookExportFormat, StorybookExportRecord,
  StorybookExportVariant, StorybookLayoutId,
} from '../../../shared/storybook/types'
import * as api from '../hostClient/storybook'
import { formatLocalTime } from '../primitives'
import { StorybookLightbox, type StorybookLightboxItem } from './StorybookLightbox'
import { storybookError } from './storybookState'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function StorybookExportDialog({ detail, onClose, onExported }: {
  detail: StorybookDetail
  onClose: () => void
  onExported: () => Promise<void>
}) {
  const [format, setFormat] = useState<StorybookExportFormat>('pdf')
  const [variant, setVariant] = useState<StorybookExportVariant>('full')
  const [layout, setLayout] = useState<StorybookLayoutId>(detail.book.settings.pageLayout ?? 'portrait-4x5')
  const [bilingualMode, setBilingualMode] = useState<'source' | 'en-US' | 'bilingual'>('source')
  const [includeAudio, setIncludeAudio] = useState(true)
  const [allowDraft, setAllowDraft] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [latest, setLatest] = useState<StorybookExportRecord | null>(null)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)

  const ordered = useMemo(() => [...detail.pages].sort((a, b) => a.pageNo - b.pageNo), [detail.pages])
  const lightboxItems = useMemo<StorybookLightboxItem[]>(() => ordered
    .filter((p) => Boolean(p.imageAssetId))
    .map((p) => ({
      id: p.id,
      src: api.storybookAssetUrl(detail.book.id, p.imageAssetId!),
      label: p.pageNo === 0 ? `封面 · ${p.title}` : `第 ${p.pageNo} 页 · ${p.title}`,
      caption: p.text,
    })), [detail.book.id, ordered])
  const translations = detail.translations ?? []
  const missingPages = ordered.filter((p) => !p.imageAssetId || p.imageStatus !== 'success').map((p) => p.pageNo)
  const overflowChecks = ordered
    .map((page) => {
      const tr = translations.find((t) => t.pageId === page.id && t.language === 'en-US' && t.status === 'success' && t.sourceTextRevision === page.textRevision)
      const secondary = bilingualMode === 'bilingual' ? tr?.text : undefined
      return computePageTypography(page, detail.book.settings.ageBand, layout, secondary)
    })
    .filter((c) => c.overflowed)
  const exportsList = detail.exports ?? []

  const runExport = async () => {
    if (running) return
    setRunning(true)
    setError('')
    try {
      const record = await api.exportStorybook({
        bookId: detail.book.id,
        format,
        variant: format === 'zip' ? variant : 'full',
        layout,
        allowDraft,
        bilingualMode,
        includeAudio: format === 'zip' && variant === 'full' ? includeAudio : false,
      })
      setLatest(record)
      await onExported()
    } catch (cause) {
      setError(storybookError(cause))
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="pa-sb-modal-backdrop" role="dialog" aria-modal="true" aria-label="导出童话书">
      <div className="pa-sb-modal pa-panel">
        <header className="pa-sb-heading">
          <div>
            <h2>导出童话书</h2>
            <p className="pa-sb-hint">导出使用开始瞬间的固定版本快照；不包含原照、角色设定图、提示词或模型凭据。</p>
          </div>
          <button type="button" className="pa-secondary-button" onClick={onClose} aria-label="关闭导出窗口">
            <X size={18} aria-hidden="true" />关闭
          </button>
        </header>

        {lightboxItems.length > 0 && (
          <section className="pa-sb-export-gallery" aria-label="插画大图预览">
            <div className="pa-sb-heading">
              <span className="pa-sb-hint">已生成插画（{lightboxItems.length} 张，点击任意缩略图查看大图，支持 ← / → 切换）</span>
              <button type="button" className="pa-secondary-button" onClick={() => setLightboxIndex(0)}>
                <MagnifyingGlassPlus size={15} aria-hidden="true" />查看大图预览
              </button>
            </div>
            <div className="pa-sb-export-thumbs">
              {lightboxItems.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  className="pa-sb-export-thumb"
                  aria-label={`查看大图：${item.label}`}
                  onClick={() => setLightboxIndex(idx)}
                >
                  <img src={item.src} alt={item.label} loading="lazy" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="pa-sb-fields">
          <label>
            导出格式
            <select value={format} disabled={running} onChange={(e) => setFormat(e.target.value as StorybookExportFormat)}>
              <option value="pdf">PDF 绘本（逐页独立版面，文字可选可搜索）</option>
              <option value="html">离线静态 HTML（单文件可离线打开）</option>
              <option value="zip">ZIP 完整包 / 纯图片包（含 manifest）</option>
              <option value="markdown">Markdown 故事正文（story.md）</option>
            </select>
          </label>

          {format === 'zip' && (
            <label>
              ZIP 打包模式
              <select value={variant} disabled={running} onChange={(e) => setVariant(e.target.value as StorybookExportVariant)}>
                <option value="full">完整包（含 book.pdf + index.html + story.md + images/ + manifest.json）</option>
                <option value="images">纯图片包（images/ + manifest.json）</option>
              </select>
            </label>
          )}

          {(format === 'pdf' || format === 'html' || (format === 'zip' && variant === 'full')) && (
            <label>
              排版尺寸
              <select value={layout} disabled={running} onChange={(e) => setLayout(e.target.value as StorybookLayoutId)}>
                {Object.values(STORYBOOK_LAYOUTS).map((spec) => (
                  <option key={spec.id} value={spec.id}>{spec.label}</option>
                ))}
              </select>
            </label>
          )}

          {!(format === 'zip' && variant === 'images') && (
            <label>
              文本语言版本
              <select value={bilingualMode} disabled={running} onChange={(e) => setBilingualMode(e.target.value as 'source' | 'en-US' | 'bilingual')}>
                <option value="source">简体中文原文</option>
                <option value="bilingual">中英双语上下对照（自动检查双语溢出）</option>
                <option value="en-US">纯英文译本（需已生成译文）</option>
              </select>
            </label>
          )}

          {format === 'zip' && variant === 'full' && (
            <label className="pa-sb-inline-check">
              <input type="checkbox" checked={includeAudio} disabled={running} onChange={(e) => setIncludeAudio(e.target.checked)} />
              <span>打包已生成且未过期的有声朗读（生成零外网请求的离线有声阅读器）</span>
            </label>
          )}
        </div>

        {missingPages.length > 0 && (
          <div className="pa-sb-warning" role="status">
            <p><Warning size={16} aria-hidden="true" /> 当前有 {missingPages.length} 页缺少可用插画（页码：{missingPages.map((n) => n === 0 ? '封面' : `P${n}`).join('、')}）。</p>
            {format === 'zip' && variant === 'full' && (
              <label className="pa-sb-inline-check">
                <input type="checkbox" checked={allowDraft} disabled={running} onChange={(e) => setAllowDraft(e.target.checked)} />
                <span>允许导出草稿包（将在 manifest.json 中明确标明缺页，不冒充完本）</span>
              </label>
            )}
          </div>
        )}

        {overflowChecks.length > 0 && (
          <div className="pa-sb-warning" role="status">
            <strong>排版溢出提示（{overflowChecks.length} 页）：</strong>
            <ul>
              {overflowChecks.map((item) => (
                <li key={item.pageId}>{item.suggestion}</li>
              ))}
            </ul>
          </div>
        )}

        {error && <div className="pa-sb-error" role="alert">{error}</div>}
        {latest && latest.status === 'success' && (
          <div className="pa-sb-notice" role="status">
            <span>导出完成：{latest.fileName}（{formatBytes(latest.sizeBytes)}）</span>
            <a className="pa-primary-button" href={api.storybookExportDownloadUrl(latest.id)} download={latest.fileName}>
              <DownloadSimple size={16} aria-hidden="true" />立即下载
            </a>
          </div>
        )}

        <div className="pa-sb-actions">
          <button
            type="button"
            className="pa-primary-button"
            disabled={running || !ordered.length || (format === 'zip' && variant === 'full' && missingPages.length > 0 && !allowDraft)}
            onClick={() => void runExport()}
          >
            <Export size={16} aria-hidden="true" />{running ? '正在渲染并打包…' : '开始导出'}
          </button>
          <button type="button" className="pa-secondary-button" disabled={running} onClick={onClose}>取消</button>
        </div>

        <section className="pa-sb-section" aria-label="历史导出记录">
          <h3>最近导出记录（{exportsList.length}）</h3>
          {exportsList.length ? (
            <ul className="pa-sb-task-list">
              {exportsList.map((rec) => (
                <li key={rec.id}>
                  <strong>{rec.format.toUpperCase()}{rec.format === 'zip' ? ` · ${rec.variant === 'images' ? '纯图' : '完整'}` : ''}</strong>
                  <span>{rec.fileName} · {rec.status === 'success' ? formatBytes(rec.sizeBytes) : rec.status} · v{rec.bookRevision}</span>
                  <small>{formatLocalTime(rec.createdAt)}</small>
                  {rec.status === 'success' && (
                    <a className="pa-secondary-button" href={api.storybookExportDownloadUrl(rec.id)} download={rec.fileName}>
                      <DownloadSimple size={15} aria-hidden="true" />下载
                    </a>
                  )}
                  {rec.errorMessage && <p className="pa-sb-error">{rec.errorMessage}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="pa-sb-hint">还没有导出记录。</p>
          )}
        </section>
      </div>
      {lightboxIndex !== null && lightboxItems.length > 0 && (
        <StorybookLightbox
          items={lightboxItems}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  )
}
