import {
  ArrowClockwise,
  ArrowLeft,
  CaretRight,
  CheckCircle,
  CircleNotch,
  Copy,
  DownloadSimple,
  FileZip,
  ImageSquare,
  MagicWand,
  PaperPlaneTilt,
  Pause,
  Play,
  Prohibit,
  SealCheck,
  Sparkle,
  UploadSimple,
  Warning,
  WarningCircle,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  GZH_STEPS,
  GZH_STEP_LABELS,
  GZH_THEME_NAMES,
  type GzhProjectDetail,
  type GzhQualityIssue,
  type GzhStep,
  type GzhStylePublicInfo,
  type GzhThemeId,
} from '../../../shared/gzh/types'
import {
  GzhConflictError,
  approveGzhOutline,
  assetUrl,
  cancelGzhProject,
  deleteGzhProject,
  exportGzhBundle,
  fixGzhArticleByQuality,
  generateGzhCover,
  getGzhCopyableHtml,
  getGzhProject,
  getGzhStyles,
  getGzhThemes,
  getWechatChannelConfig,
  patchGzhArticle,
  pauseGzhProject,
  regenerateGzhInlineImage,
  replaceGzhInlineImage,
  resumeGzhProject,
  retryGzhStep,
  setGzhCoverAsset,
  startGzhProject,
  syncGzhWechatDraft,
  uploadGzhCover,
  uploadGzhInlineImage,
  validateGzhProject,
  type WechatChannelSummary,
} from '../hostClient'
import type { GzhThemeInfo } from '../hostClient/gzh'
import { formatLocalTime, type ToastState } from '../primitives'
import { GZH_STATUS_LABELS } from './GzhStudioPage'
import { GzhStickerPanel } from './GzhStickerPanel'
import { GzhRewritePanel } from './GzhRewritePanel'
import { GzhStylePreview } from './GzhStylePreview'
import { GzhRevisionHistory } from './GzhRevisionHistory'

type GzhTab = 'plan' | 'article' | 'preview' | 'sticker' | 'rewrite' | 'deliver'

const TABS: Array<{ id: GzhTab; label: string }> = [
  { id: 'plan', label: '选题与大纲' },
  { id: 'article', label: '正文编辑' },
  { id: 'preview', label: '预览与质检' },
  { id: 'sticker', label: '小绿书' },
  { id: 'rewrite', label: '多平台改写' },
  { id: 'deliver', label: '交付' },
]

function countCjk(value: string): number {
  const matches = value.match(/[\u3400-\u9fff\uf900-\ufaff]/g)
  return matches ? matches.length : 0
}

/** 在本地 Canvas 绘制一张 900×383 (2.35:1) 公众号标题文字封面 JPEG，免生图后端立即可同步草稿。 */
async function renderTitleCoverJpeg(input: {
  title: string
  subtitle?: string
  bg?: string
  heading?: string
  accent?: string
  text?: string
}): Promise<Blob> {
  const width = 900
  const height = 383
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器 Canvas 不可用')

  const bg = input.bg || '#faf6ee'
  const heading = input.heading || '#8c5a2b'
  const accent = input.accent || '#b97e47'
  const text = input.text || '#4a3a28'

  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  // 暖金细框与装饰色条
  ctx.strokeStyle = accent
  ctx.lineWidth = 3
  ctx.strokeRect(20, 20, width - 40, height - 40)
  ctx.fillStyle = accent
  ctx.fillRect(44, 52, 72, 6)

  // 标题自动换行（最多 2 行）
  const rawTitle = (input.title || '公众号文章').trim()
  ctx.fillStyle = heading
  ctx.font = 'bold 42px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textBaseline = 'top'
  const maxW = width - 104
  const lines: string[] = []
  let line = ''
  for (const ch of rawTitle) {
    const test = line + ch
    if (ctx.measureText(test).width > maxW && line) {
      lines.push(line)
      line = ch
      if (lines.length >= 2) break
    } else {
      line = test
    }
  }
  if (line && lines.length < 2) lines.push(line)
  lines.forEach((l, idx) => ctx.fillText(l, 44, 82 + idx * 58))

  // 摘要/副标题（单行截断）
  const sub = (input.subtitle || '').trim()
  if (sub) {
    ctx.fillStyle = text
    ctx.font = '22px "PingFang SC", "Microsoft YaHei", sans-serif'
    let trimmed = sub
    while (trimmed.length > 4 && ctx.measureText(trimmed).width > maxW) {
      trimmed = `${trimmed.slice(0, -2)}…`
    }
    ctx.fillText(trimmed, 44, 218)
  }

  ctx.fillStyle = accent
  ctx.font = '18px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText('拍片哥工作台 · 公众号创作工坊', 44, height - 66)

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('封面 JPEG 编码失败'))
    }, 'image/jpeg', 0.92)
  })
}

export function GzhWorkspace({
  projectId,
  onBack,
  onToast,
  onProjectDeleted,
  onOpenProject,
  onOpenSettings,
}: {
  projectId: string
  onBack: () => void
  onToast: (message: string, tone?: ToastState['tone']) => void
  onProjectDeleted: () => void
  onOpenProject?: (projectId: string) => void
  onOpenSettings?: () => void
}) {
  const [detail, setDetail] = useState<GzhProjectDetail | null>(null)
  const [tab, setTab] = useState<GzhTab>('plan')
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [stylePresets, setStylePresets] = useState<GzhStylePublicInfo[]>([])
  const [wechatChannel, setWechatChannel] = useState<WechatChannelSummary | null>(null)
  const [selectedAccountId, setSelectedAccountId] = useState<string>('')
  const [draftSyncMode, setDraftSyncMode] = useState<'new' | 'update'>('new')
  const [copyingHtml, setCopyingHtml] = useState(false)
  const [uploadingInline, setUploadingInline] = useState(false)
  const [replacingAssetId, setReplacingAssetId] = useState<string | null>(null)
  const [stepsExpanded, setStepsExpanded] = useState(false)

  // 正文编辑表单
  const [title, setTitle] = useState('')
  const [digest, setDigest] = useState('')
  const [author, setAuthor] = useState('')
  const [themeId, setThemeId] = useState<GzhThemeId>('paipiange')
  const [themeOptions, setThemeOptions] = useState<GzhThemeInfo[]>([])
  const [markdown, setMarkdown] = useState('')
  const [saving, setSaving] = useState(false)

  // 选题审核
  const [selectedTitleId, setSelectedTitleId] = useState('')
  const loadedRevisionRef = useRef<number | null>(null)
  const coverInputRef = useRef<HTMLInputElement | null>(null)
  const inlineImageInputRef = useRef<HTMLInputElement | null>(null)
  const replaceImageInputRef = useRef<HTMLInputElement | null>(null)
  const markdownRef = useRef<HTMLTextAreaElement | null>(null)

  const refresh = useCallback(async (silent = true) => {
    try {
      const next = await getGzhProject(projectId)
      // 首次拿到正文或版本升级后回填编辑表单
      if (next.article && loadedRevisionRef.current !== next.article.revision) {
        loadedRevisionRef.current = next.article.revision
        setTitle(next.article.title)
        setDigest(next.article.digest)
        setAuthor(next.article.author)
        setThemeId(next.article.themeId)
        setMarkdown(next.article.markdown)
      }
      setDetail(next)
      setLoadError('')
    } catch (cause) {
      if (!silent) setLoadError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [projectId])

  useEffect(() => {
    loadedRevisionRef.current = null
    void refresh(false)
  }, [refresh])

  useEffect(() => {
    getGzhThemes().then(setThemeOptions).catch(() => undefined)
    getGzhStyles().then((res) => setStylePresets(res.styles)).catch(() => undefined)
    getWechatChannelConfig().then((cfg) => {
      setWechatChannel(cfg)
      if (cfg.activeId) setSelectedAccountId((prev) => prev || cfg.activeId || '')
    }).catch(() => undefined)
  }, [projectId])

  useEffect(() => {
    if (tab === 'deliver' || tab === 'sticker') {
      getWechatChannelConfig().then((cfg) => {
        setWechatChannel(cfg)
        if (cfg.activeId) setSelectedAccountId((prev) => prev || cfg.activeId || '')
      }).catch(() => undefined)
    }
  }, [tab])

  // 生成中轮询（1.5s），其余状态在操作后手动刷新
  useEffect(() => {
    if (!detail || detail.status !== 'generating') return
    const timer = window.setInterval(() => { void refresh() }, 1500)
    return () => window.clearInterval(timer)
  }, [detail?.id, detail?.status, refresh])

  const withBusy = async (action: () => Promise<unknown>, successMessage?: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await action()
      await refresh()
      if (successMessage) onToast(successMessage, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '操作失败', 'warning')
      await refresh()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  if (!detail) {
    return (
      <div className="pa-gzh">
        <div className="pa-gzh__workspace-head">
          <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={onBack}><ArrowLeft aria-hidden="true" size={15} />返回列表</button>
        </div>
        <section className="pa-gzh__panel pa-gzh__empty">
          {loadError ? (
            <>
              <WarningCircle aria-hidden="true" size={28} />
              <h2>无法打开项目</h2>
              <p>{loadError}</p>
            </>
          ) : (
            <>
              <CircleNotch aria-hidden="true" size={28} className="pa-gzh__spin" />
              <p>正在加载项目…</p>
            </>
          )}
        </section>
      </div>
    )
  }

  const status = detail.status
  const article = detail.article
  const outline = detail.outline
  const steps = detail.steps
  const quality = detail.quality

  const stepState = (step: GzhStep): 'succeeded' | 'running' | 'failed' | 'pending' => {
    const row = steps.find((s) => s.step === step)
    if (!row) return 'pending'
    if (row.status === 'succeeded' || row.status === 'skipped') return 'succeeded'
    if (row.status === 'running' || row.status === 'queued') return 'running'
    if (row.status === 'failed' || row.status === 'cancelled') return 'failed'
    return 'pending'
  }

  const saveArticle = async () => {
    if (!article) return
    setSaving(true)
    try {
      await patchGzhArticle(projectId, article.revision, { title: title.trim(), digest: digest.trim(), author: author.trim(), themeId, markdown })
      onToast('正文已保存，正在重新排版与质检', 'success')
      await refresh()
    } catch (cause) {
      if (cause instanceof GzhConflictError) {
        onToast(`保存冲突：文章已被修改（期望 r${cause.expectedRevision}，实际 r${cause.actualRevision}），已为你刷新为最新版本`, 'warning')
        await refresh()
        const latest = await getGzhProject(projectId)
        if (latest.article) {
          setTitle(latest.article.title)
          setDigest(latest.article.digest)
          setAuthor(latest.article.author)
          setThemeId(latest.article.themeId)
          setMarkdown(latest.article.markdown)
        }
      } else {
        onToast(cause instanceof Error ? cause.message : '保存失败', 'warning')
      }
    } finally {
      setSaving(false)
    }
  }

  const downloadBundle = async () => {
    try {
      const blob = await exportGzhBundle(projectId)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${(title || detail.title || '公众号文章').slice(0, 30)}-成稿.zip`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      onToast('成稿包已导出', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '导出失败', 'warning')
    }
  }

  const insertMarkdownAtCaret = (snippet: string) => {
    const el = markdownRef.current
    if (!el) {
      setMarkdown((prev) => `${prev.trimEnd()}\n\n${snippet}\n`)
      return
    }
    const start = el.selectionStart ?? markdown.length
    const end = el.selectionEnd ?? markdown.length
    const prefix = markdown.slice(0, start)
    const suffix = markdown.slice(end)
    const lead = prefix && !prefix.endsWith('\n\n') ? (prefix.endsWith('\n') ? '\n' : '\n\n') : ''
    const trail = suffix && !suffix.startsWith('\n') ? '\n\n' : '\n'
    const next = `${prefix}${lead}${snippet}${trail}${suffix}`
    setMarkdown(next)
    const caret = (prefix + lead + snippet + trail).length
    window.requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(caret, caret)
    })
  }

  const handleUploadInlineFile = async (file: Blob, fileName = 'screenshot.png') => {
    if (uploadingInline) return
    setUploadingInline(true)
    try {
      const uploaded = await uploadGzhInlineImage(projectId, file, fileName)
      insertMarkdownAtCaret(uploaded.markdown)
      onToast('截图已入库并插入正文，点击「保存正文」即可生效并参与预览与同步', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '截图上传失败', 'warning')
    } finally {
      setUploadingInline(false)
    }
  }

  const handleCopyRichHtml = async () => {
    if (copyingHtml) return
    setCopyingHtml(true)
    try {
      const { html, plainText } = await getGzhCopyableHtml(projectId)
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([plainText], { type: 'text/plain' }),
          }),
        ])
        onToast('已复制带样式的公众号富文本，可直接 Ctrl+V 粘贴到微信公众平台编辑器', 'success')
      } else {
        const container = document.createElement('div')
        container.innerHTML = html
        container.style.position = 'fixed'
        container.style.left = '-9999px'
        document.body.appendChild(container)
        const range = document.createRange()
        range.selectNodeContents(container)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
        document.execCommand('copy')
        sel?.removeAllRanges()
        container.remove()
        onToast('已复制带样式正文，可直接粘贴到公众号编辑器', 'success')
      }
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '复制富文本失败', 'warning')
    } finally {
      setCopyingHtml(false)
    }
  }

  const handleDirectDeliver = () => {
    if (!article) return
    if (wechatChannel && !wechatChannel.configured) {
      onToast('尚未配置微信公众号凭证，已为你跳转到「设置中心 → 微信公众号」', 'warning')
      onOpenSettings?.()
      return
    }
    const lastMediaId = draftSyncMode === 'update' ? detail.wechatSyncs[0]?.mediaId : undefined
    void withBusy(async () => {
      try {
        // 若项目尚未绑定封面且正文也没有本地配图，自动用当前主题生成 900×383 标题封面并绑定，保证一键直接交付不卡壳
        const hasInlineImg = article.blocks.some((b) => b.kind === 'img' && b.assetId)
        if (!detail.coverAssetId && !hasInlineImg) {
          const currentTheme = themeOptions.find((t) => t.id === (article.themeId ?? themeId))?.tokens
          const blob = await renderTitleCoverJpeg({
            title: article.title || detail.title || '公众号文章',
            subtitle: article.digest || '',
            bg: currentTheme?.cardBg,
            heading: currentTheme?.headingColor,
            accent: currentTheme?.accent,
            text: currentTheme?.textColor,
          })
          await uploadGzhCover(projectId, blob, 'auto-title-cover.jpg')
        }
        const draft = await syncGzhWechatDraft(projectId, {
          accountId: selectedAccountId || undefined,
          updateMediaId: lastMediaId,
        })
        onToast(
          `${draft.updated ? '已原地更新' : '已直接交付到'}公众号草稿箱${draft.accountName ? `（${draft.accountName}）` : ''}（media_id: ${draft.mediaId}，含 ${draft.imageCount} 张图）`,
          'success',
        )
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : '直接交付失败'
        if (/AppID|AppSecret|微信公众号/.test(msg) && onOpenSettings) {
          onToast(`${msg}，已为你跳转到设置中心`, 'warning')
          onOpenSettings()
          return
        }
        throw cause
      }
    }, undefined)
  }

  const issueTone = (issue: GzhQualityIssue): string => issue.severity === 'error' ? 'danger' : issue.severity === 'warning' ? 'warning' : 'info'
  const completedStepsCount = GZH_STEPS.filter((s) => stepState(s) === 'succeeded').length
  const showFullSteps = stepsExpanded || status === 'generating' || status === 'awaiting_review' || status === 'paused' || status === 'needs_attention' || status === 'failed'

  return (
    <div className="pa-gzh pa-gzh--workspace">
      <div className="pa-gzh__workspace-head">
        <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={onBack} disabled={busy}>
          <ArrowLeft aria-hidden="true" size={15} />返回列表
        </button>
        <div className="pa-gzh__workspace-title">
          <span className="pa-gzh__badge" data-status={status}>{GZH_STATUS_LABELS[status]}</span>
          <h2>{detail.title || '未命名选题'}</h2>
          {detail.currentDetail && status === 'generating' && <span className="pa-gzh__workspace-detail">{detail.currentDetail}</span>}
          {status === 'needs_attention' && detail.errorMessage && <span className="pa-gzh__workspace-error">{detail.errorMessage}</span>}
        </div>
        <div className="pa-gzh__workspace-actions">
          {status === 'draft' && (
            <button type="button" className="pa-gzh__btn pa-gzh__btn--primary pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => startGzhProject(projectId), '已开始生成，可随时在本页查看进度')}>
              <Play aria-hidden="true" size={14} />开始生成
            </button>
          )}
          {status === 'generating' && (
            <>
              <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => pauseGzhProject(projectId), '已暂停，当前步骤完成后停止')}>
                <Pause aria-hidden="true" size={14} />暂停
              </button>
              <button type="button" className="pa-gzh__btn pa-gzh__btn--danger pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => cancelGzhProject(projectId), '已取消生成')}>
                <Prohibit aria-hidden="true" size={14} />取消
              </button>
            </>
          )}
          {status === 'paused' && (
            <>
              <button type="button" className="pa-gzh__btn pa-gzh__btn--primary pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => resumeGzhProject(projectId), '已继续生成')}>
                <Play aria-hidden="true" size={14} />继续
              </button>
              <button type="button" className="pa-gzh__btn pa-gzh__btn--danger pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => cancelGzhProject(projectId), '已取消生成')}>
                <Prohibit aria-hidden="true" size={14} />取消
              </button>
            </>
          )}
          {(status === 'needs_attention' || status === 'failed') && (
            <button type="button" className="pa-gzh__btn pa-gzh__btn--primary pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => retryGzhStep(projectId), '已重新调度失败步骤')}>
              <ArrowClockwise aria-hidden="true" size={14} />重试失败步骤
            </button>
          )}
          {article && status !== 'generating' && (
            <button
              type="button"
              className="pa-gzh__btn pa-gzh__btn--primary pa-gzh__btn--sm"
              disabled={busy}
              data-testid="gzh-direct-deliver-top"
              onClick={handleDirectDeliver}
            >
              <PaperPlaneTilt aria-hidden="true" size={14} />直接交付
            </button>
          )}
          {status === 'ready' && (
            <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => validateGzhProject(projectId), '已重新质检')}>
              <SealCheck aria-hidden="true" size={14} />重新质检
            </button>
          )}
        </div>
      </div>

      {/* 主导航标签紧贴顶部标题栏，首屏直达核心内容 */}
      <div className="pa-gzh__tabs" role="tablist" aria-label="工作区">
        {TABS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} data-active={tab === item.id} onClick={() => setTab(item.id)}>
            {item.label}
          </button>
        ))}
        <button
          type="button"
          className="pa-gzh__tabs-steps-toggle"
          aria-expanded={showFullSteps}
          onClick={() => setStepsExpanded((v) => !v)}
          title="展开或收起九节点流水线进度"
        >
          <CheckCircle aria-hidden="true" size={13} weight="fill" />
          <span>流水线 {completedStepsCount}/{GZH_STEPS.length}</span>
        </button>
        <button type="button" className="pa-gzh__tabs-refresh" onClick={() => void refresh()} aria-label="刷新项目状态">
          <ArrowClockwise aria-hidden="true" size={15} />
        </button>
      </div>

      {/* 紧凑单行风格信息条 + 可折叠九节点进度条 */}
      <GzhStylePreview
        detail={detail}
        presets={stylePresets}
        busy={busy}
        onRestyled={async () => {
          loadedRevisionRef.current = null
          await refresh(false)
        }}
        onOpenProject={onOpenProject}
        onToast={onToast}
      />

      {showFullSteps && (
        <nav className="pa-gzh__steps" aria-label="流水线进度">
          {GZH_STEPS.map((step) => {
            const state = stepState(step)
            return (
              <div key={step} className="pa-gzh__step" data-state={state}>
                <span className="pa-gzh__step-dot">
                  {state === 'succeeded' ? <CheckCircle aria-hidden="true" size={13} weight="fill" /> : state === 'running' ? <CircleNotch aria-hidden="true" size={13} className="pa-gzh__spin" /> : <CaretRight aria-hidden="true" size={12} />}
                </span>
                <span className="pa-gzh__step-label">{GZH_STEP_LABELS[step]}</span>
              </div>
            )
          })}
        </nav>
      )}

      {/* 选题与大纲 */}
      {tab === 'plan' && (
        <div className="pa-gzh__tabpane">
          {status === 'awaiting_review' && (
            <section className="pa-gzh__panel pa-gzh__review" role="alert">
              <div>
                <strong>大纲已生成，等待你的确认</strong>
                <p>选择要采用的标题后继续；对大纲不满意可以整轮重新策划。</p>
              </div>
              <div className="pa-gzh__review-actions">
                <button type="button" className="pa-gzh__btn" disabled={busy} onClick={() => void withBusy(() => approveGzhOutline(projectId, { regenerate: true }), '已重新策划选题与大纲')}>
                  <ArrowClockwise aria-hidden="true" size={15} />重新策划
                </button>
                <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" disabled={busy} onClick={() => void withBusy(() => approveGzhOutline(projectId, { titleId: selectedTitleId || undefined }), '已确认，继续生成正文')}>
                  <CheckCircle aria-hidden="true" size={15} />确认并继续
                </button>
              </div>
            </section>
          )}

          {outline ? (
            <>
              <section className="pa-gzh__panel">
                <h3 className="pa-gzh__panel-title">选题角度</h3>
                <p className="pa-gzh__topic"><strong>{outline.topic}</strong>{outline.angle ? ` — ${outline.angle}` : ''}</p>
                {outline.summary && <p className="pa-gzh__summary">{outline.summary}</p>}
              </section>

              {detail.titleCandidates.length > 0 && (
                <section className="pa-gzh__panel">
                  <h3 className="pa-gzh__panel-title">候选标题</h3>
                  <div className="pa-gzh__titles" role="radiogroup" aria-label="候选标题">
                    {detail.titleCandidates.map((candidate) => (
                      <label key={candidate.id} className="pa-gzh__title-card" data-selected={selectedTitleId === candidate.id}>
                        <input type="radio" name="gzh-title" checked={selectedTitleId === candidate.id} onChange={() => setSelectedTitleId(candidate.id)} />
                        <span className="pa-gzh__title-card-text">{candidate.title}</span>
                        <span className="pa-gzh__title-card-meta">
                          {candidate.hook ? `钩子：${candidate.hook}` : ''}{candidate.reason ? ` · ${candidate.reason}` : ''}
                        </span>
                      </label>
                    ))}
                  </div>
                </section>
              )}

              <section className="pa-gzh__panel">
                <h3 className="pa-gzh__panel-title">核心大纲（{outline.sections.length} 节 · 目标约 {outline.wordTarget} 字）</h3>
                <ol className="pa-gzh__outline">
                  {outline.sections.map((section, index) => (
                    <li key={section.id} className="pa-gzh__outline-item">
                      <span className="pa-gzh__outline-index">{String(index + 1).padStart(2, '0')}</span>
                      <div className="pa-gzh__outline-body">
                        <strong>{section.title}</strong>
                        <ul>
                          {section.points.map((point, pi) => <li key={pi}>{point}</li>)}
                        </ul>
                        {section.figure && (
                          <p className="pa-gzh__figure-plan">配图：{section.figure.alt}</p>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>

              {outline.facts.length > 0 && (
                <section className="pa-gzh__panel">
                  <h3 className="pa-gzh__panel-title">事实清单（{outline.facts.length} 条）</h3>
                  <ul className="pa-gzh__facts">
                    {outline.facts.map((fact) => (
                      <li key={fact.id} className="pa-gzh__fact" data-status={fact.status}>
                        <span className="pa-gzh__fact-dot" aria-hidden="true" />
                        <span>{fact.claim}</span>
                        <span className="pa-gzh__fact-sources">{fact.sourceIds.join('、') || '未标注来源'}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {detail.sources.length > 0 && (
                <section className="pa-gzh__panel">
                  <h3 className="pa-gzh__panel-title">参考来源（{detail.sources.length}）</h3>
                  <ul className="pa-gzh__sources">
                    {detail.sources.map((source) => (
                      <li key={source.id} className="pa-gzh__source" data-status={source.status}>
                        <span className="pa-gzh__badge" data-status={source.status}>
                          {source.status === 'retrieved' ? '已抓取' : source.status === 'failed' ? '抓取失败' : source.status === 'unavailable' ? '不可用' : '待抓取'}
                        </span>
                        <a href={source.url} target="_blank" rel="noreferrer noopener">{source.title || source.url}</a>
                        {source.excerpt && <p>{source.excerpt.slice(0, 160)}</p>}
                        {source.error && <p className="pa-gzh__source-error">{source.error}</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          ) : (
            <section className="pa-gzh__panel pa-gzh__empty">
              <p>{status === 'draft' ? '还没有大纲。点击右上角「开始生成」，工坊会先研究素材再产出选题与大纲。' : '大纲尚未产出，请留意当前步骤进度。'}</p>
            </section>
          )}
        </div>
      )}

      {/* 正文编辑 */}
      {tab === 'article' && (
        <div className="pa-gzh__tabpane">
          {article ? (
            <div className="pa-gzh__editor">
              <section className="pa-gzh__panel pa-gzh__editor-meta">
                <div className="pa-gzh__grid">
                  <label className="pa-gzh__field">
                    <span className="pa-gzh__field-label">标题 <em>（≤ 64 字）</em></span>
                    <input className="pa-gzh__input" value={title} onChange={(event) => setTitle(event.target.value.slice(0, 64))} />
                  </label>
                  <label className="pa-gzh__field">
                    <span className="pa-gzh__field-label">作者 <em>（≤ 16 字）</em></span>
                    <input className="pa-gzh__input" value={author} onChange={(event) => setAuthor(event.target.value.slice(0, 16))} />
                  </label>
                </div>
                <div className="pa-gzh__grid">
                  <label className="pa-gzh__field">
                    <span className="pa-gzh__field-label">摘要 <em>（≤ 120 字）</em></span>
                    <input className="pa-gzh__input" value={digest} onChange={(event) => setDigest(event.target.value.slice(0, 120))} />
                  </label>
                  <label className="pa-gzh__field">
                    <span className="pa-gzh__field-label">排版主题</span>
                    <select className="pa-gzh__select" value={themeId} onChange={(event) => setThemeId(event.target.value as GzhThemeId)}>
                      {themeOptions.map((item) => (
                        <option key={item.id} value={item.id}>{item.name}{item.isCustom ? '（自定义）' : ''}</option>
                      ))}
                      {!themeOptions.some((item) => item.id === themeId) && (
                        <option value={themeId}>{GZH_THEME_NAMES[themeId] ?? '未知主题（可能已删除）'}</option>
                      )}
                    </select>
                    <span className="pa-gzh__field-hint">保存正文时一并生效；自定义主题在「新建创作」对话框的主题面板中管理。</span>
                  </label>
                </div>
              </section>
              <section className="pa-gzh__panel pa-gzh__editor-body">
                <div className="pa-gzh__editor-toolbar">
                  <h3 className="pa-gzh__panel-title">正文 Markdown（版本 r{article.revision}）</h3>
                  <div className="pa-gzh__style-bar-actions">
                    <input
                      ref={inlineImageInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      style={{ display: 'none' }}
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        event.target.value = ''
                        if (file) void handleUploadInlineFile(file, file.name)
                      }}
                    />
                    <button
                      type="button"
                      className="pa-gzh__btn pa-gzh__btn--sm"
                      disabled={uploadingInline || busy}
                      onClick={() => inlineImageInputRef.current?.click()}
                    >
                      <UploadSimple aria-hidden="true" size={14} />{uploadingInline ? '上传中…' : '上传截图插入正文'}
                    </button>
                    <span className="pa-gzh__editor-count">共 {markdown.length} 字符 · 纯汉字 {countCjk(markdown)} 字</span>
                  </div>
                </div>
                <textarea
                  ref={markdownRef}
                  className="pa-gzh__input pa-gzh__editor-textarea"
                  value={markdown}
                  onChange={(event) => setMarkdown(event.target.value)}
                  onPaste={(event) => {
                    const items = Array.from(event.clipboardData?.items ?? [])
                    const imgItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'))
                    if (!imgItem) return
                    const file = imgItem.getAsFile()
                    if (!file) return
                    event.preventDefault()
                    void handleUploadInlineFile(file, file.name || `pasted-${Date.now()}.png`)
                  }}
                  spellCheck={false}
                  aria-label="正文 Markdown 编辑器"
                />
                <p className="pa-gzh__editor-hint">支持 ## 小节标题、**加粗**、列表、引用块，以及直接 <strong>Ctrl+V 粘贴截图</strong>插入正文。保存后会自动重新排版并跑一遍质量质检。</p>
              </section>
              <div className="pa-gzh__editor-foot">
                <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" disabled={saving || busy} onClick={() => void saveArticle()}>
                  {saving ? '保存中…' : '保存正文'}
                </button>
              </div>

              {article.blocks.some((b) => b.kind === 'img' && b.assetId) && (
                <section className="pa-gzh__panel" data-testid="gzh-inline-images">
                  <h3 className="pa-gzh__panel-title"><ImageSquare aria-hidden="true" size={16} /> 正文配图管理（替换本地截图 / AI 单图重画）</h3>
                  <input
                    ref={replaceImageInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    style={{ display: 'none' }}
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      event.target.value = ''
                      const oldId = replacingAssetId
                      setReplacingAssetId(null)
                      if (!file || !oldId) return
                      void withBusy(async () => {
                        loadedRevisionRef.current = null
                        await replaceGzhInlineImage(projectId, oldId, file, file.name)
                      }, '已替换为本地实拍截图并生成新版本')
                    }}
                  />
                  <div className="pa-gzh__inline-imgs">
                    {article.blocks.filter((b): b is typeof b & { assetId: string } => b.kind === 'img' && Boolean(b.assetId)).map((img, idx) => (
                      <div key={`${img.id}-${img.assetId}`} className="pa-gzh__inline-img-card">
                        <img src={assetUrl(img.assetId)} alt={img.alt || `正文配图 ${idx + 1}`} />
                        <div className="pa-gzh__inline-img-info">
                          <strong>图 {idx + 1}：{img.alt || '未命名配图'}</strong>
                          <div className="pa-gzh__style-bar-actions">
                            <button
                              type="button"
                              className="pa-gzh__btn pa-gzh__btn--sm"
                              disabled={busy}
                              onClick={() => { setReplacingAssetId(img.assetId); replaceImageInputRef.current?.click() }}
                            >
                              <UploadSimple aria-hidden="true" size={13} />换成本地截图
                            </button>
                            <button
                              type="button"
                              className="pa-gzh__btn pa-gzh__btn--sm"
                              disabled={busy}
                              onClick={() => void withBusy(async () => {
                                loadedRevisionRef.current = null
                                await regenerateGzhInlineImage(projectId, { assetId: img.assetId, alt: img.alt })
                              }, `第 ${idx + 1} 张配图已 AI 重画并生成新版本`)}
                            >
                              <Sparkle aria-hidden="true" size={13} />AI 重画此图
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <GzhRevisionHistory
                projectId={projectId}
                currentRevision={article.revision}
                currentMarkdown={markdown}
                busy={busy}
                onRolledBack={async () => {
                  loadedRevisionRef.current = null
                  await refresh(false)
                }}
                onToast={onToast}
              />
            </div>
          ) : (
            <section className="pa-gzh__panel pa-gzh__empty">
              <p>正文还没有生成。完成大纲确认后，流水线会自动撰写正文；生成完成后在这里修改。</p>
            </section>
          )}
        </div>
      )}

      {/* 预览与质检 */}
      {tab === 'preview' && (
        <div className="pa-gzh__tabpane pa-gzh__preview-grid">
          <section className="pa-gzh__panel pa-gzh__preview-box">
            <div className="pa-gzh__editor-toolbar">
              <h3 className="pa-gzh__panel-title">排版预览</h3>
              <div className="pa-gzh__style-bar-actions">
                {article && <span className="pa-gzh__editor-count">主题：{GZH_THEME_NAMES[article.themeId] ?? '自定义主题'}</span>}
                {detail.renderedHtml && (
                  <button
                    type="button"
                    className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary"
                    disabled={copyingHtml}
                    onClick={() => void handleCopyRichHtml()}
                  >
                    <Copy aria-hidden="true" size={14} />{copyingHtml ? '复制中…' : '复制带样式正文'}
                  </button>
                )}
              </div>
            </div>
            {detail.renderedHtml ? (
              <iframe
                className="pa-gzh__preview-frame"
                title="文章排版预览"
                sandbox=""
                srcDoc={detail.renderedHtml}
              />
            ) : (
              <div className="pa-gzh__empty">
                <p>还没有排版结果。完成「排版渲染」步骤后这里会显示微信样式预览。</p>
              </div>
            )}
          </section>

          <section className="pa-gzh__panel pa-gzh__quality">
            <div className="pa-gzh__editor-toolbar">
              <h3 className="pa-gzh__panel-title">质量质检</h3>
              <div className="pa-gzh__style-bar-actions">
                <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" disabled={busy} onClick={() => void withBusy(() => validateGzhProject(projectId), '质检完成')}>
                  <SealCheck aria-hidden="true" size={14} />重新质检
                </button>
                {(detail.config.styleId === 'khazix' || detail.config.styleId === 'khazix-paipiange') && (
                  <button
                    type="button"
                    className="pa-gzh__btn pa-gzh__btn--sm"
                    disabled={busy || !article}
                    title="消耗 1 次文字模型调用，检查故事节奏、是否强行升维与活人感"
                    onClick={() => void withBusy(() => validateGzhProject(projectId, { deepReview: true }), '深度风格审校完成')}
                  >
                    <Sparkle aria-hidden="true" size={14} />深度风格审校（AI）
                  </button>
                )}
                {article && quality && (quality.hardFails > 0 || quality.warnings > 0) && (
                  <button
                    type="button"
                    className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary"
                    disabled={busy}
                    onClick={() => void withBusy(async () => {
                      loadedRevisionRef.current = null
                      const res = await fixGzhArticleByQuality(projectId, article.revision)
                      if (!res.fixed && res.note) onToast(res.note, 'info')
                    }, '已按质检建议一键修复并生成新版本')}
                  >
                    <MagicWand aria-hidden="true" size={14} />一键按质检修复
                  </button>
                )}
              </div>
            </div>
            {quality ? (
              <>
                <div className="pa-gzh__quality-head">
                  <span className="pa-gzh__badge" data-status={quality.passed ? 'success' : 'warning'}>
                    {quality.passed ? <CheckCircle aria-hidden="true" size={14} weight="fill" /> : <Warning aria-hidden="true" size={14} weight="fill" />}
                    {quality.passed ? '质检通过' : '有改进项'}
                  </span>
                  <span className="pa-gzh__editor-count">硬性不通过 {quality.hardFails} · 建议 {quality.warnings} · 规则 {quality.ruleVersion}</span>
                </div>
                <ul className="pa-gzh__quality-checks">
                  {quality.checks.map((check) => (
                    <li key={check.name} className="pa-gzh__quality-check" data-status={check.status}>
                      <span className="pa-gzh__quality-check-status">
                        {check.status === 'pass' ? <CheckCircle aria-hidden="true" size={15} weight="fill" /> : check.status === 'fail' ? <Prohibit aria-hidden="true" size={15} weight="fill" /> : <WarningCircle aria-hidden="true" size={15} weight="fill" />}
                      </span>
                      <span className="pa-gzh__quality-check-name">{check.name}</span>
                      <span className="pa-gzh__quality-check-note">
                        {typeof check.detail.note === 'string' ? check.detail.note : ''}
                      </span>
                    </li>
                  ))}
                </ul>
                {quality.degradedStatus === 'needs-review' && (
                  <p className="pa-gzh__form-error" role="status">
                    模型辅助审校已降级为待人工复核：{quality.degradedReason ?? '请人工复查第 2–4 层节奏与内容'}
                  </p>
                )}
                {quality.pendingConfirmations && quality.pendingConfirmations.length > 0 && (
                  <p className="pa-gzh__field-hint">
                    正文含待补充/未核实标记：{quality.pendingConfirmations.join('、')}
                  </p>
                )}
                {quality.issues.length > 0 && (
                  <ul className="pa-gzh__quality-issues">
                    {quality.issues.map((issue, index) => (
                      <li key={`${issue.code}-${index}`} className="pa-gzh__quality-issue" data-tone={issueTone(issue)}>
                        <span className="pa-gzh__quality-issue-code">
                          {issue.layer ? `L${issue.layer} · ` : ''}{issue.code}
                        </span>
                        <span>
                          {issue.message}
                          {issue.suggestion ? `（建议：${issue.suggestion}）` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="pa-gzh__editor-count">检查时间：{formatLocalTime(quality.checkedAt)}</p>
              </>
            ) : (
              <div className="pa-gzh__empty">
                <p>还没有质检报告。「质量质检」步骤完成后这里会显示九项检测结果。</p>
              </div>
            )}
          </section>
        </div>
      )}

      {/* 小绿书（P1.4） */}
      {tab === 'sticker' && (
        <GzhStickerPanel
          projectId={projectId}
          hasArticle={Boolean(article)}
          defaultThemeId={article?.themeId ?? 'paipiange'}
          themeOptions={themeOptions}
          wechatConfigured={wechatChannel?.configured}
          onOpenSettings={onOpenSettings}
          onToast={onToast}
        />
      )}

      {/* 多平台改写（P2） */}
      {tab === 'rewrite' && (
        <GzhRewritePanel
          projectId={projectId}
          hasArticle={Boolean(article)}
          defaultTextBackendId={detail.config.textBackendId}
          onToast={onToast}
        />
      )}

      {/* 交付 */}
      {tab === 'deliver' && (
        <div className="pa-gzh__tabpane">
          <section className="pa-gzh__panel">
            <h3 className="pa-gzh__panel-title"><ImageSquare aria-hidden="true" size={16} /> 公众号封面（2.35:1 · 同步草稿必需）</h3>
            <div className="pa-gzh__cover-row">
              <div className="pa-gzh__cover-preview">
                {detail.coverAssetId ? (
                  <img src={assetUrl(detail.coverAssetId)} alt="公众号封面预览" />
                ) : (
                  <span className="pa-gzh__cover-empty">尚未设置封面（同步到公众号草稿箱前需先设置封面）</span>
                )}
              </div>
              <div className="pa-gzh__cover-actions">
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (!file) return
                    void withBusy(() => uploadGzhCover(projectId, file, file.name), '公众号封面已上传并绑定')
                  }}
                />
                <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" disabled={busy} onClick={() => coverInputRef.current?.click()}>
                  <UploadSimple aria-hidden="true" size={14} />上传本地封面
                </button>
                <button
                  type="button"
                  className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary"
                  disabled={busy}
                  onClick={() => void withBusy(async () => {
                    const currentTheme = themeOptions.find((t) => t.id === (article?.themeId ?? themeId))?.tokens
                    const blob = await renderTitleCoverJpeg({
                      title: article?.title || detail.title || '公众号文章',
                      subtitle: article?.digest || '',
                      bg: currentTheme?.cardBg,
                      heading: currentTheme?.headingColor,
                      accent: currentTheme?.accent,
                      text: currentTheme?.textColor,
                    })
                    await uploadGzhCover(projectId, blob, 'title-cover.jpg')
                  }, '已生成 900×383 文字封面并绑定')}
                >
                  <Sparkle aria-hidden="true" size={14} />一键文字封面
                </button>
                <button
                  type="button"
                  className="pa-gzh__btn pa-gzh__btn--sm"
                  disabled={busy}
                  onClick={() => void withBusy(() => generateGzhCover(projectId), 'AI 封面已生成并绑定')}
                >
                  AI 生成封面
                </button>
                {article?.blocks.some((b) => b.kind === 'img' && b.assetId) && (
                  <button
                    type="button"
                    className="pa-gzh__btn pa-gzh__btn--sm"
                    disabled={busy}
                    onClick={() => void withBusy(() => setGzhCoverAsset(projectId), '已将正文第一张配图设为封面')}
                  >
                    用正文首图当封面
                  </button>
                )}
                <p className="pa-gzh__field-hint">
                  微信草稿箱要求必须上传封面图（建议 900×383 JPEG）。没有配置生图后端时，可直接点「一键文字封面」或「上传本地封面」。
                </p>
              </div>
            </div>
          </section>

          <section className="pa-gzh__panel">
            <h3 className="pa-gzh__panel-title">成稿交付</h3>
            {wechatChannel && !wechatChannel.configured && (
              <div className="pa-gzh__banner" data-tone="warning" role="status" data-testid="gzh-wechat-unconfigured">
                <WarningCircle aria-hidden="true" size={18} />
                <div>
                  <strong>尚未配置微信公众号凭证（AppID / AppSecret）</strong>
                  <p>本地写作与导出成稿 ZIP 不受影响；如需同步到公众号草稿箱，请先前往「设置中心 → 微信公众号」配置并测试连接。</p>
                </div>
                {onOpenSettings && (
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--primary pa-gzh__btn--sm" onClick={onOpenSettings}>
                    去配置公众号
                  </button>
                )}
              </div>
            )}
            {wechatChannel?.configured && (
              <div className="pa-gzh__wechat-status" data-testid="gzh-wechat-controls">
                <div className="pa-gzh__wechat-status-left">
                  {wechatChannel.accounts.length > 0 ? (
                    <label className="pa-gzh__wechat-account-pick">
                      <span>同步目标账号：</span>
                      <select
                        className="pa-gzh__select"
                        aria-label="同步目标公众号"
                        value={selectedAccountId || wechatChannel.activeId || ''}
                        onChange={(event) => setSelectedAccountId(event.target.value)}
                      >
                        {wechatChannel.accounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name}（{acc.appId}）{acc.id === wechatChannel.activeId ? ' · 默认' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <span>当前同步账号：<strong>{wechatChannel.appId}</strong></span>
                  )}
                  {detail.wechatSyncs.length > 0 && (
                    <div className="pa-gzh__segmented" role="group" aria-label="草稿同步模式">
                      <button type="button" data-active={draftSyncMode === 'update'} onClick={() => setDraftSyncMode('update')}>
                        更新上次草稿
                      </button>
                      <button type="button" data-active={draftSyncMode === 'new'} onClick={() => setDraftSyncMode('new')}>
                        新建一条草稿
                      </button>
                    </div>
                  )}
                </div>
                {onOpenSettings && (
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={onOpenSettings}>公众号设置</button>
                )}
              </div>
            )}
            <div className="pa-gzh__deliver-grid">
              <button type="button" className="pa-gzh__deliver-card" onClick={() => void downloadBundle()} disabled={!article}>
                <FileZip aria-hidden="true" size={26} weight="duotone" />
                <strong>导出成稿包</strong>
                <p>Markdown 正文、排版 HTML、配图与质检报告打包为 ZIP，可导入公众号编辑器。</p>
                <span className="pa-gzh__deliver-action"><DownloadSimple aria-hidden="true" size={14} />下载 ZIP</span>
              </button>
              <button
                type="button"
                className="pa-gzh__deliver-card"
                disabled={!article || busy}
                data-testid="gzh-direct-deliver-card"
                onClick={handleDirectDeliver}
              >
                <PaperPlaneTilt aria-hidden="true" size={26} weight="duotone" />
                <strong>{draftSyncMode === 'update' && detail.wechatSyncs.length > 0 ? '直接更新上次公众号草稿' : '直接交付（同步到公众号草稿箱）'}</strong>
                <p>
                  {wechatChannel && !wechatChannel.configured
                    ? '尚未配置公众号 AppID / AppSecret，点击将直接跳转至设置中心进行配置。'
                    : draftSyncMode === 'update' && detail.wechatSyncs.length > 0
                      ? `直接覆盖更新上次同步的草稿（${detail.wechatSyncs[0].mediaId.slice(0, 14)}…），避免草稿箱重复。`
                      : '一键同步标题、正文、配图与封面到公众号草稿箱（缺封面时自动兜底补封面，绝不自动群发）。'}
                </p>
                <span className="pa-gzh__deliver-action">
                  {wechatChannel && !wechatChannel.configured
                    ? '去配置公众号'
                    : draftSyncMode === 'update' && detail.wechatSyncs.length > 0
                      ? '直接更新草稿'
                      : '点击直接交付'}
                </span>
              </button>
            </div>
            {detail.wechatSyncs.length > 0 && (
              <ul className="pa-gzh__syncs">
                {detail.wechatSyncs.map((sync) => (
                  <li key={sync.id} className="pa-gzh__sync">
                    <span className="pa-gzh__badge" data-status="success"><CheckCircle aria-hidden="true" size={13} weight="fill" />已同步</span>
                    <span>{sync.title}</span>
                    <span className="pa-gzh__editor-count">r{sync.revision} · {formatLocalTime(sync.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="pa-gzh__panel">
            <h3 className="pa-gzh__panel-title">项目归档</h3>
            <p className="pa-gzh__summary">归档后项目会从进行中列表隐藏（可在列表中筛选查看）；删除会连同已生成的配图素材一并清理，且不可恢复。</p>
            <div className="pa-gzh__deliver-actions">
              <button type="button" className="pa-gzh__btn" disabled={busy} onClick={() => {
                if (!window.confirm(`确定删除项目「${detail.title}」吗？此操作不可恢复。`)) return
                void (async () => {
                  try {
                    await deleteGzhProject(projectId)
                    onToast('项目已删除', 'success')
                    onProjectDeleted()
                  } catch (cause) {
                    onToast(cause instanceof Error ? cause.message : '删除失败', 'warning')
                  }
                })()
              }}>
                删除项目
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
