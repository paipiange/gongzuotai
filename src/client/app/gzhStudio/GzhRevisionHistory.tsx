import { ArrowCounterClockwise, ClockCounterClockwise, GitDiff } from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { GzhArticleVersion } from '../../../shared/gzh/types'
import { listGzhRevisions, rollbackGzhRevision } from '../hostClient'
import { formatLocalTime, type ToastState } from '../primitives'

interface DiffLine {
  kind: 'same' | 'add' | 'del'
  text: string
}

/** 轻量逐行差异对比（LCS，无需外部依赖，适合几百行以内的公众号正文）。 */
function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.replace(/\r\n?/g, '\n').split('\n').slice(0, 400)
  const b = newText.replace(/\r\n?/g, '\n').split('\n').slice(0, 400)
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: a[i] })
      i += 1
    } else {
      out.push({ kind: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < n) { out.push({ kind: 'del', text: a[i] }); i += 1 }
  while (j < m) { out.push({ kind: 'add', text: b[j] }); j += 1 }
  return out
}

export function GzhRevisionHistory({
  projectId,
  currentRevision,
  currentMarkdown,
  busy,
  onRolledBack,
  onToast,
}: {
  projectId: string
  currentRevision: number
  currentMarkdown: string
  busy: boolean
  onRolledBack: () => Promise<void>
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [open, setOpen] = useState(false)
  const [revisions, setRevisions] = useState<GzhArticleVersion[]>([])
  const [loading, setLoading] = useState(false)
  const [compareRev, setCompareRev] = useState<number | null>(null)
  const [rollingBack, setRollingBack] = useState<number | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRevisions(await listGzhRevisions(projectId))
    } catch {
      // 忽略临时读取失败
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load, currentRevision])

  const compared = useMemo(
    () => (compareRev !== null ? revisions.find((r) => r.revision === compareRev) ?? null : null),
    [compareRev, revisions],
  )

  const diffLines = useMemo(() => {
    if (!compared) return []
    return computeLineDiff(compared.markdown, currentMarkdown)
  }, [compared, currentMarkdown])

  const diffSummary = useMemo(() => {
    let added = 0
    let removed = 0
    for (const line of diffLines) {
      if (line.kind === 'add') added += 1
      else if (line.kind === 'del') removed += 1
    }
    return { added, removed }
  }, [diffLines])

  const handleRollback = async (target: GzhArticleVersion) => {
    if (rollingBack !== null || busy) return
    if (!window.confirm(`确定回滚到 r${target.revision}（《${target.title}》，${target.wordCount} 字）吗？\n系统会生成新版本 r${currentRevision + 1}，当前版本仍会保留在历史记录中。`)) {
      return
    }
    setRollingBack(target.revision)
    try {
      await rollbackGzhRevision(projectId, target.revision, currentRevision)
      onToast(`已从 r${target.revision} 回滚并生成 r${currentRevision + 1}`, 'success')
      setCompareRev(null)
      await onRolledBack()
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '回滚失败', 'warning')
    } finally {
      setRollingBack(null)
    }
  }

  return (
    <section className="pa-gzh__panel" data-testid="gzh-revision-history">
      <div className="pa-gzh__editor-toolbar">
        <h3 className="pa-gzh__panel-title">
          <ClockCounterClockwise aria-hidden="true" size={16} /> 历史版本（共 {revisions.length} 版）
        </h3>
        <button
          type="button"
          className="pa-gzh__btn pa-gzh__btn--sm"
          aria-expanded={open}
          onClick={() => { setOpen((v) => !v); if (!open) void load() }}
        >
          {open ? '收起历史' : '展开对比 / 回滚'}
        </button>
      </div>

      {open && (
        <div className="pa-gzh__revisions">
          {loading && revisions.length === 0 ? (
            <p className="pa-gzh__field-hint">正在加载历史版本…</p>
          ) : revisions.length === 0 ? (
            <p className="pa-gzh__field-hint">暂无历史版本。</p>
          ) : (
            <ul className="pa-gzh__revision-list">
              {revisions.map((rev) => {
                const isCurrent = rev.revision === currentRevision
                const isComparing = compareRev === rev.revision
                return (
                  <li key={rev.revision} className="pa-gzh__revision-item" data-current={isCurrent ? 'true' : undefined}>
                    <div className="pa-gzh__revision-meta">
                      <strong>
                        r{rev.revision}
                        {isCurrent && <span className="pa-gzh__badge" data-status="ready">当前版</span>}
                        {rev.styleId && <span className="pa-gzh__style-bar-tag">{rev.styleId}</span>}
                      </strong>
                      <span className="pa-gzh__editor-count">
                        {rev.title} · {rev.wordCount} 字 · {formatLocalTime(rev.updatedAt)}
                      </span>
                    </div>
                    {!isCurrent && (
                      <div className="pa-gzh__style-bar-actions">
                        <button
                          type="button"
                          className="pa-gzh__btn pa-gzh__btn--sm"
                          data-active={isComparing ? 'true' : undefined}
                          onClick={() => setCompareRev(isComparing ? null : rev.revision)}
                        >
                          <GitDiff aria-hidden="true" size={14} />{isComparing ? '收起对比' : '对比当前'}
                        </button>
                        <button
                          type="button"
                          className="pa-gzh__btn pa-gzh__btn--sm"
                          disabled={busy || rollingBack !== null}
                          onClick={() => void handleRollback(rev)}
                        >
                          <ArrowCounterClockwise aria-hidden="true" size={14} />
                          {rollingBack === rev.revision ? '回滚中…' : '回滚到此版'}
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {compared && (
            <div className="pa-gzh__diff-box" data-testid="gzh-revision-diff">
              <div className="pa-gzh__diff-head">
                <strong>差异对比：r{compared.revision} → 当前 r{currentRevision}</strong>
                <span className="pa-gzh__editor-count">
                  新增 {diffSummary.added} 行 · 删改 {diffSummary.removed} 行 · 字数差 {compared.wordCount} → {revisions.find((r) => r.revision === currentRevision)?.wordCount ?? ''}
                </span>
              </div>
              <pre className="pa-gzh__diff-pre">
                {diffLines.map((line, idx) => (
                  <div key={idx} className={`pa-gzh__diff-line pa-gzh__diff-line--${line.kind}`}>
                    <span className="pa-gzh__diff-sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</span>
                    <span>{line.text || ' '}</span>
                  </div>
                ))}
              </pre>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
