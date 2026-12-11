import { ArrowsLeftRight, GitDiff, Sparkle } from '@phosphor-icons/react'
import { useState } from 'react'
import type {
  GzhEvidenceMode,
  GzhLengthMode,
  GzhProjectDetail,
  GzhProjectRecord,
  GzhStyleId,
  GzhStylePublicInfo,
} from '../../../shared/gzh/types'
import { compareGzhStyles, restyleGzhProject } from '../hostClient'
import type { ToastState } from '../primitives'

const LENGTH_LABELS: Record<GzhLengthMode, string> = {
  quick: '快速档',
  standard: '标准档',
  deep: '深度档',
  custom: '自定义字数',
}

/**
 * 工作区顶部风格信息条：
 * - 展示当前风格、规则版本、篇幅档位、证据模式与合规署名（明确说明仅参考写作方法，不冒充作者）
 * - 支持「切换风格重写（新建版本）」：保留旧版本正文、封面与排版主题
 * - 支持 P1「同素材多风格对比」：显式提示模型调用成本，创建独立对比项目不覆盖原稿
 */
export function GzhStylePreview({
  detail,
  presets,
  busy,
  onRestyled,
  onOpenProject,
  onToast,
}: {
  detail: GzhProjectDetail
  presets: GzhStylePublicInfo[]
  busy: boolean
  onRestyled: () => Promise<void>
  onOpenProject?: (projectId: string) => void
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [panel, setPanel] = useState<'none' | 'restyle' | 'compare'>('none')
  const [targetStyleId, setTargetStyleId] = useState<GzhStyleId>(
    detail.config.styleId === 'khazix' ? 'khazix-paipiange' : 'khazix',
  )
  const [targetLengthMode, setTargetLengthMode] = useState<GzhLengthMode>(detail.config.lengthMode ?? 'standard')
  const [targetEvidenceMode, setTargetEvidenceMode] = useState<GzhEvidenceMode>(detail.config.evidenceMode ?? 'source-based')
  const [reuseImages, setReuseImages] = useState(true)
  const [submitting, setSubmitting] = useState(false)

  // P1 多风格对比状态
  const [compareIds, setCompareIds] = useState<GzhStyleId[]>(['khazix', 'khazix-paipiange'])
  const [comparedProjects, setComparedProjects] = useState<GzhProjectRecord[]>([])

  const activePreset = presets.find((p) => p.id === detail.config.styleId)
  const styleName = activePreset?.name ?? detail.config.styleId
  const styleVersion = detail.article?.styleVersion ?? detail.config.styleVersion
  const lengthLabel = LENGTH_LABELS[detail.config.lengthMode ?? 'standard']
  const evidenceLabel = detail.config.evidenceMode === 'hands-on' ? '已有真实实测素材' : '公开资料解读'

  const handleRestyle = async () => {
    if (submitting || busy) return
    setSubmitting(true)
    try {
      const clientRequestId = `restyle-${detail.id}-r${detail.currentRevision}-${targetStyleId}-${Date.now()}`
      await restyleGzhProject(detail.id, {
        styleId: targetStyleId,
        expectedRevision: detail.currentRevision,
        lengthMode: targetLengthMode,
        evidenceMode: targetEvidenceMode,
        reuseImages,
        clientRequestId,
      })
      setPanel('none')
      onToast(`已新建第 ${detail.currentRevision + 1} 版，开始按新风格重写（旧版本已保留）`, 'success')
      await onRestyled()
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '切换风格失败', 'warning')
    } finally {
      setSubmitting(false)
    }
  }

  const toggleCompareStyle = (id: GzhStyleId) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id)
      if (prev.length >= 3) return [...prev.slice(1), id]
      return [...prev, id]
    })
  }

  const handleCompare = async () => {
    if (submitting || busy || compareIds.length < 2) return
    setSubmitting(true)
    try {
      const res = await compareGzhStyles(detail.id, {
        styleIds: compareIds,
        lengthMode: targetLengthMode,
        evidenceMode: targetEvidenceMode,
        generateImages: false,
      })
      setComparedProjects(res.projects)
      onToast(`已为 ${res.projects.length} 种风格创建独立对比项目（预计约 ${res.estimatedModelCalls} 次模型调用），原稿未受影响`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '发起多风格对比失败', 'warning')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="pa-gzh__style-bar" aria-label="当前写作风格与版本策略">
      <div className="pa-gzh__style-bar-main">
        <div className="pa-gzh__style-bar-info">
          <span className="pa-gzh__style-bar-pill" title={activePreset?.attribution ? `${activePreset.attribution}（仅借鉴方法，非原作者撰写）` : undefined}>
            <Sparkle aria-hidden="true" size={13} weight="duotone" />
            {styleName}
            {styleVersion ? ` v${styleVersion}` : ''}
          </span>
          <span className="pa-gzh__style-bar-tag">r{detail.currentRevision}</span>
          <span className="pa-gzh__style-bar-tag">{lengthLabel}</span>
          <span className="pa-gzh__style-bar-tag">{evidenceLabel}</span>
          {activePreset?.attribution && (
            <span className="pa-gzh__style-bar-attr" title={`${activePreset.attribution}（仅借鉴方法，非原作者撰写）`}>
              {activePreset.attribution}
            </span>
          )}
        </div>
        <div className="pa-gzh__style-bar-actions">
          <button
            type="button"
            className="pa-gzh__btn pa-gzh__btn--sm"
            disabled={busy || detail.status === 'generating'}
            onClick={() => setPanel((p) => (p === 'restyle' ? 'none' : 'restyle'))}
          >
            <ArrowsLeftRight aria-hidden="true" size={14} />切换风格重写
          </button>
          <button
            type="button"
            className="pa-gzh__btn pa-gzh__btn--sm"
            disabled={busy}
            onClick={() => setPanel((p) => (p === 'compare' ? 'none' : 'compare'))}
          >
            <GitDiff aria-hidden="true" size={14} />多风格对比
          </button>
        </div>
      </div>

      {panel === 'restyle' && (
        <div className="pa-gzh__style-drawer">
          <p className="pa-gzh__style-drawer-note">
            切换写作风格将<strong>新建文章版本（r{detail.currentRevision + 1}）</strong>并重新质检，绝不覆盖旧版本正文、封面、排版主题或已同步草稿。
          </p>
          <div className="pa-gzh__grid">
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">目标风格</span>
              <select
                className="pa-gzh__select"
                value={targetStyleId}
                onChange={(event) => setTargetStyleId(event.target.value as GzhStyleId)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}（默认 {p.minCjk}~{p.maxCjk} 字）</option>
                ))}
              </select>
            </label>
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">篇幅档位</span>
              <select
                className="pa-gzh__select"
                value={targetLengthMode}
                onChange={(event) => setTargetLengthMode(event.target.value as GzhLengthMode)}
              >
                <option value="quick">快速档</option>
                <option value="standard">标准档（推荐）</option>
                <option value="deep">深度档</option>
              </select>
            </label>
          </div>
          <div className="pa-gzh__style-drawer-foot">
            <label className="pa-gzh__check">
              <input type="checkbox" checked={reuseImages} onChange={(event) => setReuseImages(event.target.checked)} />
              复用既有配图（不重新生图）
            </label>
            <div className="pa-gzh__style-bar-actions">
              <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => setPanel('none')} disabled={submitting}>取消</button>
              <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary" onClick={() => void handleRestyle()} disabled={submitting}>
                {submitting ? '正在创建新版本…' : `新建 r${detail.currentRevision + 1} 并重写`}
              </button>
            </div>
          </div>
        </div>
      )}

      {panel === 'compare' && (
        <div className="pa-gzh__style-drawer">
          <p className="pa-gzh__style-drawer-note">
            从当前同一份素材派生 2~3 个独立对比项目（<strong>不覆盖原稿，默认关闭生图以节省开销</strong>）。
            已选 {compareIds.length} 种风格，预计触发 <strong>{compareIds.length * 4} 次文字模型调用</strong>。
          </p>
          <div className="pa-gzh__compare-pills">
            {presets.slice(0, 5).map((p) => {
              const active = compareIds.includes(p.id)
              return (
                <button
                  key={p.id}
                  type="button"
                  className="pa-gzh__btn pa-gzh__btn--sm"
                  data-active={active ? 'true' : undefined}
                  onClick={() => toggleCompareStyle(p.id)}
                >
                  {active ? '✓ ' : ''}{p.name}
                </button>
              )
            })}
          </div>
          <div className="pa-gzh__style-drawer-foot">
            <div className="pa-gzh__segmented" aria-label="对比证据模式">
              <button type="button" data-active={targetEvidenceMode === 'source-based'} onClick={() => setTargetEvidenceMode('source-based')}>公开资料解读</button>
              <button type="button" data-active={targetEvidenceMode === 'hands-on'} onClick={() => setTargetEvidenceMode('hands-on')}>已有实测素材</button>
            </div>
            <div className="pa-gzh__style-bar-actions">
              <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => setPanel('none')} disabled={submitting}>收起</button>
              <button
                type="button"
                className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary"
                disabled={submitting || compareIds.length < 2}
                onClick={() => void handleCompare()}
              >
                {submitting ? '正在创建对比项目…' : `确认启动对比（约 ${compareIds.length * 4} 次调用）`}
              </button>
            </div>
          </div>
          {comparedProjects.length > 0 && (
            <div className="pa-gzh__compare-results">
              <strong>已创建的对比项目：</strong>
              <div className="pa-gzh__compare-links">
                {comparedProjects.map((proj) => (
                  <button
                    key={proj.id}
                    type="button"
                    className="pa-gzh__btn pa-gzh__btn--sm"
                    onClick={() => onOpenProject?.(proj.id)}
                  >
                    打开：{proj.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
