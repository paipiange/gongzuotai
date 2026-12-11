import {
  ArrowLeft,
  ChartBar,
  CloudArrowDown,
  Lightbulb,
  ShieldCheck,
  Trash,
  UploadSimple,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useState } from 'react'
import type {
  GzhAccountInsightRecord,
  GzhBrowserReadonlyAuth,
  GzhInsightLesson,
} from '../../../shared/gzh/types'
import {
  deleteGzhInsight,
  dismissGzhLesson,
  fetchGzhOfficialInsights,
  getGzhBrowserAuth,
  importGzhInsights,
  listGzhInsights,
  listGzhLessons,
  revokeGzhBrowserAuth,
  saveGzhLesson,
  updateGzhBrowserAuth,
} from '../hostClient'
import { formatLocalTime, type ToastState } from '../primitives'

function todayIso(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000)
  return d.toISOString().slice(0, 10)
}

const SOURCE_LABELS: Record<GzhAccountInsightRecord['source'], string> = {
  official_api: '微信官方数据接口',
  browser_readonly: '本地浏览器只读授权',
  manual_import: '人工导出导入',
}

export function GzhInsightsPanel({
  onBack,
  onToast,
}: {
  onBack: () => void
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [insights, setInsights] = useState<GzhAccountInsightRecord[]>([])
  const [lessons, setLessons] = useState<GzhInsightLesson[]>([])
  const [browserAuth, setBrowserAuth] = useState<GzhBrowserReadonlyAuth | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  // 官方接口拉取表单
  const [officialDate, setOfficialDate] = useState(todayIso(-1))
  const [officialErr, setOfficialErr] = useState('')

  // 真实数据手动导入表单
  const [importAccount, setImportAccount] = useState('')
  const [importStart, setImportStart] = useState(todayIso(-7))
  const [importEnd, setImportEnd] = useState(todayIso(-1))
  const [importJson, setImportJson] = useState('')
  const [importErr, setImportErr] = useState('')

  // 经验库表单
  const [lessonTitle, setLessonTitle] = useState('')
  const [lessonSuggestion, setLessonSuggestion] = useState('')
  const [lessonBasis, setLessonBasis] = useState('')

  const loadAll = useCallback(async () => {
    try {
      const [ins, les, auth] = await Promise.all([
        listGzhInsights(),
        listGzhLessons(),
        getGzhBrowserAuth(),
      ])
      setInsights(ins)
      setLessons(les)
      setBrowserAuth(auth)
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '加载复盘数据失败', 'warning')
    } finally {
      setLoading(false)
    }
  }, [onToast])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const handleFetchOfficial = async () => {
    if (busy) return
    setBusy(true)
    setOfficialErr('')
    try {
      const created = await fetchGzhOfficialInsights({ beginDate: officialDate, endDate: officialDate })
      setInsights((prev) => [created, ...prev])
      onToast('已通过微信官方接口拉取统计数据', 'success')
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '拉取官方数据失败'
      setOfficialErr(msg)
    } finally {
      setBusy(false)
    }
  }

  const handleImport = async () => {
    if (busy) return
    setImportErr('')
    let articles: Array<{ title: string; publishedAt?: string | null; reads?: number | null; shares?: number | null; favorites?: number | null; completionRate?: number | null; ecpm?: number | null }>
    try {
      const parsed = JSON.parse(importJson.trim()) as unknown
      if (!Array.isArray(parsed)) {
        setImportErr('导入内容必须是 JSON 数组，例如 [{"title":"文章标题","reads":1200,"shares":35}]')
        return
      }
      articles = parsed
    } catch (cause) {
      setImportErr(`JSON 解析失败：${cause instanceof Error ? cause.message : String(cause)}`)
      return
    }
    setBusy(true)
    try {
      const created = await importGzhInsights({
        accountName: importAccount.trim() || '当前账号',
        periodStart: importStart,
        periodEnd: importEnd,
        source: 'manual_import',
        articles,
      })
      setInsights((prev) => [created, ...prev])
      setImportJson('')
      onToast('已记录真实统计数据并计算爆发倍率', 'success')
    } catch (cause) {
      setImportErr(cause instanceof Error ? cause.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }

  const handleToggleBrowserAuth = async (enabled: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      const next = enabled
        ? await updateGzhBrowserAuth({ enabled: true })
        : await revokeGzhBrowserAuth()
      setBrowserAuth(next)
      onToast(enabled ? '已开启本地浏览器只读授权（仅限 mp.weixin.qq.com 只读查询）' : '已撤销本地浏览器只读授权', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '更新授权状态失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const handleAddLesson = async () => {
    if (busy || !lessonTitle.trim() || !lessonSuggestion.trim()) return
    setBusy(true)
    try {
      const created = await saveGzhLesson({
        title: lessonTitle.trim(),
        suggestion: lessonSuggestion.trim(),
        basis: lessonBasis.trim() || undefined,
      })
      setLessons((prev) => [created, ...prev])
      setLessonTitle('')
      setLessonSuggestion('')
      setLessonBasis('')
      onToast('已保存到经验库（仅作参考建议，不会覆盖风格设置）', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存经验失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const handleDismissLesson = async (id: string) => {
    try {
      await dismissGzhLesson(id)
      setLessons((prev) => prev.map((l) => (l.id === id ? { ...l, status: 'dismissed' } : l)))
      onToast('已忽略该经验建议', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '操作失败', 'warning')
    }
  }

  const handleDeleteInsight = async (id: string) => {
    if (!window.confirm('确定删除这条复盘记录吗？')) return
    try {
      await deleteGzhInsight(id)
      setInsights((prev) => prev.filter((item) => item.id !== id))
      onToast('已删除复盘记录', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '删除失败', 'warning')
    }
  }

  return (
    <div className="pa-gzh">
      <div className="pa-gzh__workspace-head">
        <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" size={15} />返回工坊列表
        </button>
        <div className="pa-gzh__workspace-title">
          <h2><ChartBar aria-hidden="true" size={18} weight="duotone" /> 数据复盘与经验库（P2）</h2>
        </div>
      </div>

      <section className="pa-gzh__panel">
        <h3 className="pa-gzh__panel-title"><CloudArrowDown aria-hidden="true" size={16} /> 1. 优先：微信官方授权数据接口</h3>
        <p className="pa-gzh__summary">
          调用当前激活公众号的官方图文每日统计接口（datacube/getarticlesummary）。完读率、eCPM 等字段受账号类型与接口权限限制，未获取到的字段会明确标注为缺失，绝不以 0 冒充。
        </p>
        <div className="pa-gzh__insight-row">
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">统计日期（官方单日接口）</span>
            <input className="pa-gzh__input" type="date" value={officialDate} onChange={(e) => setOfficialDate(e.target.value)} />
          </label>
          <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void handleFetchOfficial()} disabled={busy}>
            拉取官方数据
          </button>
        </div>
        {officialErr && <p className="pa-gzh__custom-msg pa-gzh__custom-msg--err" role="alert">{officialErr}</p>}
      </section>

      <section className="pa-gzh__panel">
        <h3 className="pa-gzh__panel-title"><UploadSimple aria-hidden="true" size={16} /> 2. 导入后台真实统计记录</h3>
        <p className="pa-gzh__summary">
          粘贴从公众号后台导出的真实文章数据 JSON 数组（支持字段：title、publishedAt、reads、shares、favorites、completionRate、ecpm；留空字段自动标记缺失）。
        </p>
        <div className="pa-gzh__grid">
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">账号名称</span>
            <input className="pa-gzh__input" value={importAccount} onChange={(e) => setImportAccount(e.target.value)} placeholder="例如：主号（科技观察）" />
          </label>
          <div className="pa-gzh__insight-dates">
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">开始日期</span>
              <input className="pa-gzh__input" type="date" value={importStart} onChange={(e) => setImportStart(e.target.value)} />
            </label>
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">结束日期</span>
              <input className="pa-gzh__input" type="date" value={importEnd} onChange={(e) => setImportEnd(e.target.value)} />
            </label>
          </div>
        </div>
        <textarea
          className="pa-gzh__input pa-gzh__theme-textarea"
          rows={4}
          value={importJson}
          onChange={(e) => setImportJson(e.target.value)}
          placeholder={'[{"title":"示例文章A","publishedAt":"2026-12-09","reads":1200,"shares":48},{"title":"示例文章B","publishedAt":"2026-12-10","reads":3600,"shares":190}]'}
          aria-label="真实统计 JSON 数据"
        />
        <div className="pa-gzh__sticker-actions">
          <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void handleImport()} disabled={busy || !importJson.trim()}>
            记录数据并计算爆发倍率
          </button>
          {importErr && <span className="pa-gzh__custom-msg pa-gzh__custom-msg--err" role="alert">{importErr}</span>}
        </div>
      </section>

      {browserAuth && (
        <section className="pa-gzh__panel">
          <div className="pa-gzh__editor-toolbar">
            <div>
              <h3 className="pa-gzh__panel-title"><ShieldCheck aria-hidden="true" size={16} /> 可选：本地浏览器只读授权模块</h3>
              <p className="pa-gzh__summary">{browserAuth.disclaimer}</p>
              <p className="pa-gzh__editor-count">
                状态：{browserAuth.enabled ? '已开启（用户主动授权）' : '已关闭（默认）'} · 限定域名：{browserAuth.allowedDomains.join('、')} · 限定操作：{browserAuth.allowedActions.join('、')}
                {browserAuth.revokedAt ? ` · 上次撤销：${formatLocalTime(browserAuth.revokedAt)}` : ''}
              </p>
            </div>
            <div className="pa-gzh__sticker-card-actions">
              {!browserAuth.enabled ? (
                <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleToggleBrowserAuth(true)} disabled={busy}>
                  开启只读授权
                </button>
              ) : (
                <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--danger" onClick={() => void handleToggleBrowserAuth(false)} disabled={busy}>
                  一键撤销授权
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      <section className="pa-gzh__panel">
        <h3 className="pa-gzh__panel-title">已记录的数据复盘（{insights.length}）</h3>
        {loading ? (
          <p className="pa-gzh__summary">正在加载复盘记录…</p>
        ) : insights.length === 0 ? (
          <p className="pa-gzh__summary">暂无数据复盘记录。可通过上方微信官方接口拉取或导入真实后台数据。</p>
        ) : (
          <ul className="pa-gzh__rewrite-list">
            {insights.map((rec) => (
              <li key={rec.id} className="pa-gzh__insight-card">
                <div className="pa-gzh__editor-toolbar">
                  <div>
                    <strong>{rec.accountName}</strong> · <span className="pa-gzh__badge" data-status="draft">{SOURCE_LABELS[rec.source]}</span>
                    <p className="pa-gzh__editor-count">
                      统计周期：{rec.periodStart} ~ {rec.periodEnd} · 取数时间：{formatLocalTime(rec.fetchedAt)} · {rec.baselineMethod}
                    </p>
                  </div>
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--danger" onClick={() => void handleDeleteInsight(rec.id)}>
                    <Trash aria-hidden="true" size={14} />删除
                  </button>
                </div>
                {rec.missingFields.length > 0 && (
                  <p className="pa-gzh__custom-note">缺失字段（未获取到）：{rec.missingFields.join('、')}</p>
                )}
                {rec.articles.length > 0 && (
                  <div className="pa-gzh__insight-table-wrap">
                    <table className="pa-gzh__insight-table">
                      <thead>
                        <tr>
                          <th>文章标题</th>
                          <th>阅读</th>
                          <th>分享</th>
                          <th>收藏</th>
                          <th>完读率</th>
                          <th>eCPM</th>
                          <th>爆发倍率（可选基线）</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rec.articles.map((art, idx) => (
                          <tr key={`${rec.id}-${idx}`}>
                            <td>{art.title}</td>
                            <td>{art.reads ?? '缺失'}</td>
                            <td>{art.shares ?? '缺失'}</td>
                            <td>{art.favorites ?? '缺失'}</td>
                            <td>{art.completionRate !== null ? `${art.completionRate}%` : '缺失'}</td>
                            <td>{art.ecpm ?? '缺失'}</td>
                            <td title={art.breakoutExplanation}>
                              {art.breakoutStatus === 'computed' && art.breakoutMultiplier !== null
                                ? `${art.breakoutMultiplier}x`
                                : '不可计算'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {rec.notes.length > 0 && (
                  <ul className="pa-gzh__insight-notes">
                    {rec.notes.map((n, i) => <li key={i}>{n}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pa-gzh__panel">
        <h3 className="pa-gzh__panel-title"><Lightbulb aria-hidden="true" size={16} /> 经验库（仅提供建议，不自动覆盖风格）</h3>
        <div className="pa-gzh__grid">
          <input className="pa-gzh__input" value={lessonTitle} onChange={(e) => setLessonTitle(e.target.value)} placeholder="经验标题（如：反差数字标题打开率更高）" />
          <input className="pa-gzh__input" value={lessonBasis} onChange={(e) => setLessonBasis(e.target.value)} placeholder="数据依据（可选，如：12月第2周 2.4x 基线）" />
        </div>
        <textarea
          className="pa-gzh__input"
          rows={2}
          value={lessonSuggestion}
          onChange={(e) => setLessonSuggestion(e.target.value)}
          placeholder="记录具体可复用建议（仅作人工参考，不会改写你的自定义风格配置）…"
        />
        <div className="pa-gzh__sticker-actions">
          <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void handleAddLesson()} disabled={busy || !lessonTitle.trim() || !lessonSuggestion.trim()}>
            保存到经验库
          </button>
        </div>
        {lessons.filter((l) => l.status === 'active').length > 0 && (
          <ul className="pa-gzh__custom-list">
            {lessons.filter((l) => l.status === 'active').map((lesson) => (
              <li key={lesson.id} className="pa-gzh__custom-item">
                <div className="pa-gzh__theme-meta">
                  <span className="pa-gzh__custom-name">{lesson.title}</span>
                  <span className="pa-gzh__custom-desc">{lesson.suggestion}{lesson.basis ? `（依据：${lesson.basis}）` : ''}</span>
                </div>
                <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleDismissLesson(lesson.id)}>忽略</button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
