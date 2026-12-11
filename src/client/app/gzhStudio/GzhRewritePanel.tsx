import {
  CopySimple,
  DownloadSimple,
  ShareNetwork,
  Sparkle,
  Trash,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useState } from 'react'
import type { GzhRewritePlatform, GzhRewriteRecord } from '../../../shared/gzh/types'
import {
  createGzhRewrite,
  deleteGzhRewrite,
  listGzhRewrites,
} from '../hostClient'
import { formatLocalTime, type ToastState } from '../primitives'

const PLATFORMS: Array<{ id: GzhRewritePlatform; label: string; desc: string }> = [
  { id: 'xiaohongshu', label: '小红书图文', desc: '短标题 + 分段要点 + 配图建议 + 话题标签' },
  { id: 'douyin', label: '抖音口播', desc: '前 3 秒钩子 + 分段口播词 + 画面/字幕提示' },
  { id: 'x', label: 'X 文章 / 串文', desc: '首条观点 Hook + 编号串文 Thread + 来源' },
]

const PLATFORM_LABEL: Record<GzhRewritePlatform, string> = {
  xiaohongshu: '小红书图文',
  douyin: '抖音口播',
  x: 'X 文章 / 串文',
}

export function GzhRewritePanel({
  projectId,
  hasArticle,
  defaultTextBackendId,
  onToast,
}: {
  projectId: string
  hasArticle: boolean
  defaultTextBackendId?: string
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [rewrites, setRewrites] = useState<GzhRewriteRecord[]>([])
  const [platform, setPlatform] = useState<GzhRewritePlatform>('xiaohongshu')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const loadRewrites = useCallback(async () => {
    try {
      setRewrites(await listGzhRewrites(projectId))
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '加载改写记录失败', 'warning')
    } finally {
      setLoading(false)
    }
  }, [projectId, onToast])

  useEffect(() => {
    void loadRewrites()
  }, [loadRewrites])

  const handleGenerate = async () => {
    if (busy) return
    setBusy(true)
    try {
      const created = await createGzhRewrite(projectId, platform, defaultTextBackendId)
      setRewrites((prev) => [created, ...prev])
      onToast(`已生成${PLATFORM_LABEL[platform]}改写并创建独立创作记录（未修改原稿）`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '改写生成失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const handleCopy = async (item: GzhRewriteRecord) => {
    try {
      await navigator.clipboard.writeText(`${item.title}\n\n${item.content}`)
      onToast('已复制到剪贴板', 'success')
    } catch {
      onToast('剪贴板不可用，请手动选中复制或导出文件', 'warning')
    }
  }

  const handleDownload = (item: GzhRewriteRecord) => {
    const blob = new Blob([`# ${item.title}\n\n${item.content}\n`], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `rewrite-${item.platform}-r${item.sourceRevision}.md`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const handleDelete = async (item: GzhRewriteRecord) => {
    if (!window.confirm(`确定删除这条${PLATFORM_LABEL[item.platform]}改写记录吗？不会影响公众号原稿。`)) return
    try {
      await deleteGzhRewrite(item.id)
      setRewrites((prev) => prev.filter((r) => r.id !== item.id))
      onToast('已删除改写记录', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '删除失败', 'warning')
    }
  }

  if (!hasArticle) {
    return (
      <section className="pa-gzh__panel pa-gzh__empty">
        <p>请先完成并确认公众号长文原稿，再派生小红书、抖音口播或 X 改写记录。</p>
      </section>
    )
  }

  return (
    <div className="pa-gzh__tabpane">
      <section className="pa-gzh__panel">
        <div className="pa-gzh__editor-toolbar">
          <div>
            <h3 className="pa-gzh__panel-title">多平台改写（独立创作记录）</h3>
            <p className="pa-gzh__summary">
              从已确认长文原稿创建独立创作记录，保留来源与事实、不覆盖原稿。默认支持复制与导出 Markdown，不承诺自动发布；相似度仅辅助发现机械改写，不作为原创证明。
            </p>
          </div>
        </div>

        <div className="pa-gzh__rewrite-picker">
          {PLATFORMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="pa-gzh__rewrite-option"
              data-active={platform === item.id}
              onClick={() => setPlatform(item.id)}
            >
              <strong>{item.label}</strong>
              <span>{item.desc}</span>
            </button>
          ))}
        </div>

        <div className="pa-gzh__sticker-actions">
          <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void handleGenerate()} disabled={busy}>
            <Sparkle aria-hidden="true" size={15} />
            {busy ? `正在改写为${PLATFORM_LABEL[platform]}…` : `改写为${PLATFORM_LABEL[platform]}`}
          </button>
        </div>
      </section>

      {loading ? (
        <section className="pa-gzh__panel pa-gzh__empty"><p>正在加载改写历史…</p></section>
      ) : rewrites.length === 0 ? (
        <section className="pa-gzh__panel pa-gzh__empty">
          <ShareNetwork aria-hidden="true" size={28} weight="duotone" />
          <p>还没有多平台改写记录。选择目标平台并点击上方按钮即可基于当前原稿派生。</p>
        </section>
      ) : (
        <ul className="pa-gzh__rewrite-list">
          {rewrites.map((item) => (
            <li key={item.id} className="pa-gzh__panel pa-gzh__rewrite-card">
              <div className="pa-gzh__editor-toolbar">
                <div>
                  <span className="pa-gzh__badge" data-status="ready">{PLATFORM_LABEL[item.platform]}</span>{' '}
                  <strong>{item.title}</strong>
                  <p className="pa-gzh__editor-count">
                    源自长文 r{item.sourceRevision} · 保留 {item.sourcesCount} 条来源 / {item.factsCount} 条事实
                    {item.creationId ? ' · 已写入创作库' : ''}
                    {' · '}{formatLocalTime(item.createdAt)}
                  </p>
                </div>
                <div className="pa-gzh__sticker-card-actions">
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleCopy(item)}>
                    <CopySimple aria-hidden="true" size={14} />复制
                  </button>
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => handleDownload(item)}>
                    <DownloadSimple aria-hidden="true" size={14} />导出 .md
                  </button>
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--danger" onClick={() => void handleDelete(item)}>
                    <Trash aria-hidden="true" size={14} />删除
                  </button>
                </div>
              </div>
              <p className="pa-gzh__custom-note">
                机械改写辅助提示（重合度 {Math.round(item.similarityScore * 100)}%）：{item.similarityNote}
              </p>
              <pre className="pa-gzh__rewrite-body">{item.content}</pre>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
