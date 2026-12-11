import {
  Archive,
  ArrowClockwise,
  CaretRight,
  Newspaper,
  Plus,
  Trash,
  TrendUp,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { GZH_STEP_LABELS, type GzhCapabilities, type GzhCreateInput, type GzhCustomStyle, type GzhHotTopicResult, type GzhProjectRecord, type GzhStep } from '../../../shared/gzh/types'
import {
  archiveGzhProject,
  createGzhProject,
  deleteGzhCustomStyle,
  deleteGzhProject,
  downloadGzhCustomStyle,
  getGzhCapabilities,
  getGzhCustomStyles,
  getGzhHotTopics,
  importGzhCustomStyle,
  listBackends,
  listGzhProjects,
  type Backend,
} from '../hostClient'
import { fetchTophubNodes } from '../hostClient/library'
import type { TophubNode } from '../hostClient/types'
import { formatLocalTime, type ToastState } from '../primitives'
import { GzhWorkspace } from './GzhWorkspace'
import gzhStudioStyles from './gzhStudio.css?raw'

export const GZH_STATUS_LABELS: Record<GzhProjectRecord['status'], string> = {
  draft: '草稿',
  generating: '生成中',
  awaiting_review: '待审核',
  paused: '已暂停',
  needs_attention: '需处理',
  ready: '可交付',
  cancelled: '已取消',
  failed: '失败',
}

const STATUS_FILTERS: Array<{ id: string; label: string }> = [
  { id: 'active', label: '全部进行中' },
  { id: 'draft', label: '草稿' },
  { id: 'generating', label: '生成中' },
  { id: 'awaiting_review', label: '待审核' },
  { id: 'needs_attention', label: '需处理' },
  { id: 'ready', label: '可交付' },
]

export function GzhStudioPage({
  targetProjectId,
  onOpenSettings,
  onToast,
}: {
  targetProjectId?: string | null
  onOpenSettings: () => void
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [capabilities, setCapabilities] = useState<GzhCapabilities | null>(null)
  const [backends, setBackends] = useState<Backend[]>([])
  const [projects, setProjects] = useState<GzhProjectRecord[]>([])
  const [statusFilter, setStatusFilter] = useState('active')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [hostConnected, setHostConnected] = useState(true)
  const [hostError, setHostError] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [openProjectId, setOpenProjectId] = useState<string | null>(targetProjectId ?? null)

  // 创建表单状态
  const [form, setForm] = useState({
    topic: '',
    sourceUrls: '',
    mode: 'simple' as GzhCreateInput['mode'],
    styleId: 'paipiange' as GzhCreateInput['styleId'],
    generateImages: true,
    imageCount: 4,
    coverMode: 'generate' as GzhCreateInput['coverMode'],
    reviewMode: 'auto' as GzhCreateInput['reviewMode'],
    textBackendId: '',
    imageBackendId: '',
    extraRequirement: '',
  })
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submitLockRef = useRef(false)

  // 热点选题面板状态
  const [hotOpen, setHotOpen] = useState(false)
  const [hotWindow, setHotWindow] = useState<'2h' | '24h' | '7d'>('24h')
  const [hotCategory, setHotCategory] = useState('')
  const [hotNodes, setHotNodes] = useState<TophubNode[]>([])
  const [hotNodesLoaded, setHotNodesLoaded] = useState(false)
  const [hotResult, setHotResult] = useState<GzhHotTopicResult | null>(null)
  const [hotLoading, setHotLoading] = useState(false)
  const [hotError, setHotError] = useState('')

  const ensureHotNodes = async () => {
    if (hotNodesLoaded) return
    setHotNodesLoaded(true)
    try {
      setHotNodes(await fetchTophubNodes())
    } catch {
      // 榜单节点列表加载失败不阻塞 aihot 通道
    }
  }

  const queryHotTopics = async () => {
    setHotLoading(true)
    setHotError('')
    try {
      setHotResult(await getGzhHotTopics({ window: hotWindow, category: hotCategory || undefined, limit: 8 }))
    } catch (cause) {
      setHotError(cause instanceof Error ? cause.message : '拉取热点失败')
      setHotResult(null)
    } finally {
      setHotLoading(false)
    }
  }

  const pickHotTopic = (item: GzhHotTopicResult['items'][number]) => {
    setForm((f) => ({
      ...f,
      topic: item.title,
      sourceUrls: item.source === 'aihot' && item.url ? item.url : f.sourceUrls,
    }))
    onToast('已填入热点选题，可在主题框内继续修改', 'success')
  }

  // 自定义风格面板状态（P1.2）
  const [customOpen, setCustomOpen] = useState(false)
  const [customStyles, setCustomStyles] = useState<GzhCustomStyle[]>([])
  const [customLoaded, setCustomLoaded] = useState(false)
  const [styleArticle, setStyleArticle] = useState('')
  const [styleBusy, setStyleBusy] = useState(false)
  const [styleMsg, setStyleMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const ensureCustomStyles = async () => {
    if (customLoaded) return
    setCustomLoaded(true)
    try {
      setCustomStyles(await getGzhCustomStyles())
    } catch (cause) {
      setStyleMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '加载自定义风格失败' })
    }
  }

  const importStyle = async () => {
    if (styleBusy || !styleArticle.trim()) return
    setStyleBusy(true)
    setStyleMsg(null)
    try {
      const style = await importGzhCustomStyle(styleArticle, form.textBackendId || undefined)
      setCustomStyles((list) => [style, ...list])
      setCapabilities((caps) => caps ? {
        ...caps,
        styles: [...caps.styles, { id: style.id, name: `${style.name}（自定义）`, description: style.description, minCjk: style.minCjk, maxCjk: style.maxCjk }],
      } : caps)
      setForm((f) => ({ ...f, styleId: style.id }))
      setStyleArticle('')
      setStyleMsg({ kind: 'ok', text: `已保存风格「${style.name}」，仅保留风格摘要。已自动选用，可直接创建文章。` })
    } catch (cause) {
      setStyleMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '风格抽取失败' })
    } finally {
      setStyleBusy(false)
    }
  }

  const removeCustomStyle = async (style: GzhCustomStyle) => {
    if (!window.confirm(`确定删除自定义风格「${style.name}」吗？已按此风格创建的项目会提示重新选择风格。`)) return
    setStyleBusy(true)
    try {
      const ok = await deleteGzhCustomStyle(style.id)
      setCustomStyles((list) => list.filter((s) => s.id !== style.id))
      setCapabilities((caps) => caps ? { ...caps, styles: caps.styles.filter((s) => s.id !== style.id) } : caps)
      setForm((f) => (f.styleId === style.id ? { ...f, styleId: 'paipiange' as GzhCreateInput['styleId'] } : f))
      if (!ok) setStyleMsg({ kind: 'error', text: '风格不存在或已删除' })
    } catch (cause) {
      setStyleMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '删除失败' })
    } finally {
      setStyleBusy(false)
    }
  }

  const exportCustomStyle = async (style: GzhCustomStyle) => {
    try {
      await downloadGzhCustomStyle(style.id, style.name)
      onToast(`已导出风格「${style.name}」`, 'success')
    } catch (cause) {
      setStyleMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '导出失败' })
    }
  }

  const loadAll = useCallback(async () => {
    try {
      const [caps, bks, list] = await Promise.all([
        getGzhCapabilities(),
        listBackends(),
        listGzhProjects({ status: statusFilter === 'active' ? undefined : statusFilter, limit: 60 }),
      ])
      setCapabilities(caps)
      setBackends(bks)
      setProjects(list)
      setHostConnected(true)
      setHostError('')
      // 用最近一次项目的配置回填创建表单（含模型选择）
      if (caps.prefs) {
        setForm((current) => ({
          ...current,
          mode: caps.prefs?.mode ?? current.mode,
          styleId: caps.prefs?.styleId ?? current.styleId,
          generateImages: caps.prefs?.generateImages ?? current.generateImages,
          imageCount: caps.prefs?.imageCount ?? current.imageCount,
          coverMode: caps.prefs?.coverMode ?? current.coverMode,
          reviewMode: caps.prefs?.reviewMode ?? current.reviewMode,
          textBackendId: caps.prefs?.textBackendId ?? '',
          imageBackendId: caps.prefs?.imageBackendId ?? '',
          extraRequirement: caps.prefs?.extraRequirement ?? '',
        }))
      }
    } catch (cause) {
      setHostConnected(false)
      setHostError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [statusFilter])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (cancelled) return
      await loadAll()
    })()
    return () => { cancelled = true }
  }, [loadAll])

  // 轮询项目列表（进行中的项目状态会变化）
  useEffect(() => {
    if (!hostConnected) return
    const timer = window.setInterval(() => {
      void listGzhProjects({ status: statusFilter === 'active' ? undefined : statusFilter, limit: 60 })
        .then(setProjects)
        .catch(() => {})
    }, 4000)
    return () => window.clearInterval(timer)
  }, [hostConnected, statusFilter])

  const textBackends = backends.filter((b) => b.kind === 'llm-text')
  const filtered = projects.filter((p) => {
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return `${p.title} ${p.config.topic}`.toLowerCase().includes(q)
  })

  const submitCreate = async () => {
    if (submitLockRef.current) return
    const sourceUrls = form.sourceUrls.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 5)
    if (!form.topic.trim() && sourceUrls.length === 0) {
      setFormError('请填写主题，或至少提供一个参考链接')
      return
    }
    setFormError('')
    submitLockRef.current = true
    setSubmitting(true)
    try {
      const project = await createGzhProject({
        topic: form.topic.trim(),
        sourceUrls,
        mode: form.mode,
        styleId: form.styleId,
        generateImages: form.generateImages,
        imageCount: form.imageCount,
        coverMode: form.coverMode,
        reviewMode: form.reviewMode,
        textBackendId: form.textBackendId || undefined,
        imageBackendId: form.imageBackendId || undefined,
        extraRequirement: form.extraRequirement.trim(),
      })
      setShowCreate(false)
      setOpenProjectId(project.id)
      onToast('项目已创建，进入工作区', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '创建失败', 'warning')
    } finally {
      submitLockRef.current = false
      setSubmitting(false)
    }
  }

  const removeProject = async (item: GzhProjectRecord) => {
    if (!window.confirm(`确定删除项目「${item.title}」吗？项目内已生成的配图素材也会一并清理。`)) return
    try {
      await deleteGzhProject(item.id)
      setProjects((current) => current.filter((p) => p.id !== item.id))
      if (openProjectId === item.id) setOpenProjectId(null)
      onToast('项目已删除', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '删除失败', 'warning')
    }
  }

  const toggleArchive = async (item: GzhProjectRecord) => {
    try {
      await archiveGzhProject(item.id, !item.archivedAt)
      setProjects((current) => current.map((p) => (p.id === item.id ? { ...p, archivedAt: item.archivedAt ? null : new Date().toISOString() } : p)))
      onToast(item.archivedAt ? '已取消归档' : '项目已归档', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '操作失败', 'warning')
    }
  }

  if (openProjectId) {
    return (
      <div className="pa-root">
        <style>{gzhStudioStyles}</style>
        <GzhWorkspace
          projectId={openProjectId}
          onBack={() => { setOpenProjectId(null); void loadAll() }}
          onToast={onToast}
          onProjectDeleted={() => { setOpenProjectId(null); void loadAll() }}
        />
      </div>
    )
  }

  return (
    <div className="pa-gzh">
      <style>{gzhStudioStyles}</style>

      <header className="pa-gzh__header">
        <div className="pa-gzh__title-group">
          <h1><Newspaper aria-hidden="true" size={22} weight="duotone" />公众号创作工坊</h1>
          <p>选题研究 → 大纲 → 正文 → 配图 → 排版 → 质检，一条流水线直达可发布的长文草稿</p>
        </div>
        <div className="pa-gzh__header-actions">
          <button type="button" className="pa-gzh__btn" onClick={() => void loadAll()} disabled={!hostConnected}>
            <ArrowClockwise aria-hidden="true" size={15} />刷新
          </button>
          <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => setShowCreate(true)} disabled={!hostConnected}>
            <Plus aria-hidden="true" size={16} />新建创作
          </button>
        </div>
      </header>

      {!hostConnected && (
        <section className="pa-gzh__banner" data-tone="warning" role="alert">
          <WarningCircle aria-hidden="true" size={18} />
          <div>
            <strong>未连接到本地服务</strong>
            <p>{hostError || '无法访问拍片哥工作台 Host API。请确认插件已启用。'}</p>
          </div>
          <button type="button" className="pa-gzh__btn" onClick={() => void loadAll()}>重试连接</button>
        </section>
      )}

      {hostConnected && !capabilities?.textOk && (
        <section className="pa-gzh__banner" data-tone="warning" role="alert">
          <WarningCircle aria-hidden="true" size={18} />
          <div>
            <strong>尚未配置文字模型</strong>
            <p>生成前请先到「设置中心 → 模型与后端」添加可用的大模型，或确认 Harness 模型服务已开启。</p>
          </div>
          <button type="button" className="pa-gzh__btn" onClick={onOpenSettings}>去设置</button>
        </section>
      )}

      <section className="pa-gzh__toolbar">
        <div className="pa-gzh__search">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索项目标题或主题…" aria-label="搜索项目" />
        </div>
        <div className="pa-gzh__segmented" aria-label="状态筛选">
          {STATUS_FILTERS.map((item) => (
            <button key={item.id} type="button" data-active={statusFilter === item.id} onClick={() => setStatusFilter(item.id)}>{item.label}</button>
          ))}
        </div>
      </section>

      {loading ? (
        <section className="pa-gzh__panel pa-gzh__empty">
          <p>正在加载项目列表…</p>
        </section>
      ) : filtered.length === 0 ? (
        <section className="pa-gzh__panel pa-gzh__empty">
          <Newspaper aria-hidden="true" size={28} weight="duotone" />
          <h2>{query ? '没有匹配的项目' : '还没有公众号创作项目'}</h2>
          <p>从一个主题或几篇参考链接开始，工坊会为你完成研究、成稿与排版。</p>
          {!query && hostConnected && (
            <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => setShowCreate(true)}><Plus aria-hidden="true" size={16} />新建创作</button>
          )}
        </section>
      ) : (
        <ul className="pa-gzh__list">
          {filtered.map((item) => {
            const style = capabilities?.styles.find((s) => s.id === item.config.styleId)
            return (
              <li key={item.id} className="pa-gzh__row" data-archived={item.archivedAt ? 'true' : undefined}>
                <button type="button" className="pa-gzh__row-main" onClick={() => setOpenProjectId(item.id)}>
                  <span className="pa-gzh__row-icon"><Newspaper aria-hidden="true" size={20} weight="duotone" /></span>
                  <span className="pa-gzh__row-body">
                    <span className="pa-gzh__row-title">
                      <span className="pa-gzh__badge" data-status={item.status}>{GZH_STATUS_LABELS[item.status]}</span>
                      <strong>{item.title || '未命名选题'}</strong>
                      {item.archivedAt && <span className="pa-gzh__badge" data-status="archived">已归档</span>}
                    </span>
                    <span className="pa-gzh__row-meta">
                      {style?.name ?? item.config.styleId} · {item.config.mode === 'professional' ? '专业模式' : '简洁模式'}
                      {item.wordCount ? ` · ${item.wordCount} 字` : ''}
                      {item.currentStep && item.status === 'generating' ? ` · 正在${GZH_STEP_LABELS[item.currentStep as GzhStep]}` : ''}
                      {' · '}{formatLocalTime(item.updatedAt)}
                    </span>
                    {item.status === 'needs_attention' && item.errorMessage && (
                      <span className="pa-gzh__row-error">{item.errorMessage}</span>
                    )}
                  </span>
                  <CaretRight aria-hidden="true" size={18} className="pa-gzh__row-caret" />
                </button>
                <span className="pa-gzh__row-actions">
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void toggleArchive(item)}>
                    <Archive aria-hidden="true" size={14} />{item.archivedAt ? '取消归档' : '归档'}
                  </button>
                  <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--danger" aria-label={`删除项目 ${item.title}`} onClick={() => void removeProject(item)}>
                    <Trash aria-hidden="true" size={14} />
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      )}

      {showCreate && (
        <div className="pa-gzh__modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget && !submitting) setShowCreate(false) }}>
          <div className="pa-gzh__modal" role="dialog" aria-modal="true" aria-labelledby="pa-gzh-create-title">
            <div className="pa-gzh__modal-head">
              <h3 id="pa-gzh-create-title">新建公众号创作</h3>
              <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" aria-label="关闭" onClick={() => setShowCreate(false)} disabled={submitting}>
                <X aria-hidden="true" size={16} />
              </button>
            </div>
            <div className="pa-gzh__modal-body">
              <label className="pa-gzh__field">
                <span className="pa-gzh__field-label">主题 / 素材 <em>（与参考链接至少填一项）</em></span>
                <textarea
                  className="pa-gzh__input"
                  rows={5}
                  value={form.topic}
                  onChange={(event) => setForm((f) => ({ ...f, topic: event.target.value }))}
                  placeholder="想写的主题或已有素材：例如「拍片哥工作台 v0.3 新版本发布了哪些功能」…"
                />
              </label>

              <label className="pa-gzh__field">
                <span className="pa-gzh__field-label">参考链接 <em>（每行一个，最多 5 个，会抓取正文作为事实依据）</em></span>
                <textarea
                  className="pa-gzh__input"
                  rows={3}
                  value={form.sourceUrls}
                  onChange={(event) => setForm((f) => ({ ...f, sourceUrls: event.target.value }))}
                  placeholder={'https://example.com/article\nhttps://mp.weixin.qq.com/s/xxx'}
                />
              </label>

              <div className="pa-gzh__hot">
                <button
                  type="button"
                  className="pa-gzh__btn pa-gzh__btn--sm"
                  aria-expanded={hotOpen}
                  onClick={() => { setHotOpen((v) => !v); void ensureHotNodes() }}
                >
                  <TrendUp aria-hidden="true" size={14} />热点选题{hotOpen ? '收起' : '展开'}
                </button>
                {hotOpen && (
                  <div className="pa-gzh__hot-panel">
                    <div className="pa-gzh__hot-controls">
                      <div className="pa-gzh__segmented" aria-label="热点时间范围">
                        {([['2h', '2小时'], ['24h', '24小时'], ['7d', '7天']] as const).map(([value, label]) => (
                          <button key={value} type="button" data-active={hotWindow === value} onClick={() => setHotWindow(value)}>{label}</button>
                        ))}
                      </div>
                      <select
                        className="pa-gzh__select"
                        aria-label="热点范围"
                        value={hotCategory}
                        onChange={(event) => setHotCategory(event.target.value)}
                      >
                        <option value="">AI 资讯（aihot）</option>
                        {hotNodes.map((node) => (
                          <option key={node.id} value={node.name}>{`${node.name}${node.board ? ` · ${node.board}` : ''}（tophub）`}</option>
                        ))}
                      </select>
                      <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary" onClick={() => void queryHotTopics()} disabled={hotLoading}>
                        {hotLoading ? '查询中…' : '查热点'}
                      </button>
                    </div>
                    {hotError && <p className="pa-gzh__hot-error" role="alert">{hotError}</p>}
                    {hotResult && !hotError && (
                      <>
                        <p className="pa-gzh__hot-note">
                          来源：{hotResult.sourcesUsed.join('、') || '无'}；候选热度仅供选题参考，不预测流量结果。
                          {hotResult.degraded && hotResult.sourceErrors.length > 0 && (
                            <em>（部分来源不可用：{hotResult.sourceErrors.map((e) => e.source).join('、')}，已自动降级为单源）</em>
                          )}
                        </p>
                        {hotResult.items.length === 0 ? (
                          <p className="pa-gzh__hot-note">当前条件下没有可用热点，换个时间范围试试。</p>
                        ) : (
                          <ul className="pa-gzh__hot-list">
                            {hotResult.items.map((item) => (
                              <li key={item.id}>
                                <button type="button" className="pa-gzh__hot-item" onClick={() => pickHotTopic(item)}>
                                  <span className="pa-gzh__hot-item-title">
                                    {item.title}
                                    {item.recentlyWritten && <span className="pa-gzh__badge" data-status="draft">近期写过类似主题</span>}
                                  </span>
                                  <span className="pa-gzh__hot-item-meta">
                                    {item.platform} · {item.window}{item.rank ? ` · 第${item.rank}名` : ''}{item.heat ? ` · 热度${item.heat}` : ''}
                                  </span>
                                  {item.explanation && <span className="pa-gzh__hot-item-reason">{item.explanation}</span>}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="pa-gzh__custom">
                <button
                  type="button"
                  className="pa-gzh__btn pa-gzh__btn--sm"
                  aria-expanded={customOpen}
                  onClick={() => { setCustomOpen((v) => !v); void ensureCustomStyles() }}
                >
                  自定义风格{customOpen ? '收起' : '展开'}{customStyles.length > 0 ? `（${customStyles.length}）` : ''}
                </button>
                {customOpen && (
                  <div className="pa-gzh__custom-panel">
                    <p className="pa-gzh__custom-note">
                      粘贴一篇你本人创作或已获作者授权的文章，AI 会抽取可复用的风格摘要（目标长度、句式、禁用词、受众、配图与结尾习惯），使用的文字模型与下方「文字模型」选择一致。
                      仅保存风格摘要，<strong>不保存文章原文</strong>；可随时删除或导出。
                    </p>
                    <textarea
                      className="pa-gzh__input"
                      rows={5}
                      value={styleArticle}
                      onChange={(event) => setStyleArticle(event.target.value)}
                      placeholder="把文章全文粘贴到这里（至少 120 个汉字，越长抽取越准）…"
                    />
                    <div className="pa-gzh__custom-actions">
                      <button
                        type="button"
                        className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary"
                        onClick={() => void importStyle()}
                        disabled={styleBusy || !styleArticle.trim()}
                      >
                        {styleBusy ? '抽取中（约 10~30 秒）…' : '提取并保存风格'}
                      </button>
                      {styleMsg && (
                        <span className={styleMsg.kind === 'ok' ? 'pa-gzh__custom-msg pa-gzh__custom-msg--ok' : 'pa-gzh__custom-msg pa-gzh__custom-msg--err'} role={styleMsg.kind === 'error' ? 'alert' : 'status'}>
                          {styleMsg.text}
                        </span>
                      )}
                    </div>
                    {customStyles.length > 0 && (
                      <ul className="pa-gzh__custom-list">
                        {customStyles.map((style) => (
                          <li key={style.id} className="pa-gzh__custom-item">
                            <button
                              type="button"
                              className="pa-gzh__custom-pick"
                              onClick={() => { setForm((f) => ({ ...f, styleId: style.id })); onToast(`已选用风格「${style.name}」`, 'success') }}
                            >
                              <span className="pa-gzh__custom-name">{style.name} <em>约 {style.minCjk}~{style.maxCjk} 字</em></span>
                              <span className="pa-gzh__custom-desc">
                                {[style.description, style.audience ? `受众：${style.audience}` : '', style.bannedWords.length > 0 ? `禁用词：${style.bannedWords.join('、')}` : ''].filter(Boolean).join('；')}
                              </span>
                            </button>
                            <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void exportCustomStyle(style)} disabled={styleBusy}>导出</button>
                            <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void removeCustomStyle(style)} disabled={styleBusy}>删除</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <div className="pa-gzh__grid">
                <div className="pa-gzh__field">
                  <span className="pa-gzh__field-label">创作模式</span>
                  <div className="pa-gzh__segmented">
                    <button type="button" data-active={form.mode === 'simple'} onClick={() => setForm((f) => ({ ...f, mode: 'simple' }))}>简洁模式</button>
                    <button type="button" data-active={form.mode === 'professional'} onClick={() => setForm((f) => ({ ...f, mode: 'professional' }))}>专业模式</button>
                  </div>
                </div>
                <label className="pa-gzh__field">
                  <span className="pa-gzh__field-label">文章风格</span>
                  <select className="pa-gzh__select" value={form.styleId} onChange={(event) => setForm((f) => ({ ...f, styleId: event.target.value as GzhCreateInput['styleId'] }))}>
                    {(capabilities?.styles ?? []).map((style) => (
                      <option key={style.id} value={style.id}>{style.name}（约 {style.minCjk}~{style.maxCjk} 字）</option>
                    ))}
                  </select>
                  {capabilities && (
                    <span className="pa-gzh__field-hint">
                      {(capabilities.styles.find((s) => s.id === form.styleId)?.description) ?? ''}
                    </span>
                  )}
                </label>
              </div>

              <div className="pa-gzh__grid">
                <label className="pa-gzh__field">
                  <span className="pa-gzh__field-label">审核方式</span>
                  <div className="pa-gzh__segmented">
                    <button type="button" data-active={form.reviewMode === 'auto'} onClick={() => setForm((f) => ({ ...f, reviewMode: 'auto' }))}>全自动</button>
                    <button type="button" data-active={form.reviewMode === 'manual'} onClick={() => setForm((f) => ({ ...f, reviewMode: 'manual' }))}>大纲后人工确认</button>
                  </div>
                  {form.reviewMode === 'manual' && <span className="pa-gzh__field-hint">大纲完成后会暂停，等你确认标题与大纲再继续写正文。</span>}
                </label>
                <label className="pa-gzh__field">
                  <span className="pa-gzh__field-label">封面模式</span>
                  <select className="pa-gzh__select" value={form.coverMode} onChange={(event) => setForm((f) => ({ ...f, coverMode: event.target.value as GzhCreateInput['coverMode'] }))}>
                    <option value="generate">AI 生成封面</option>
                    <option value="first-image">用第一张配图当封面</option>
                    <option value="none">不生成封面</option>
                  </select>
                </label>
              </div>

              <div className="pa-gzh__grid">
                <div className="pa-gzh__field">
                  <span className="pa-gzh__field-label">配图</span>
                  <label className="pa-gzh__check">
                    <input type="checkbox" checked={form.generateImages} onChange={(event) => setForm((f) => ({ ...f, generateImages: event.target.checked }))} />
                    正文生成配图
                  </label>
                  {form.generateImages && (
                    <label className="pa-gzh__field">
                      <span className="pa-gzh__field-label">配图数量</span>
                      <input
                        className="pa-gzh__input"
                        type="number"
                        min={1}
                        max={8}
                        value={form.imageCount}
                        onChange={(event) => setForm((f) => ({ ...f, imageCount: Math.max(1, Math.min(8, Math.round(Number(event.target.value) || 4))) }))}
                      />
                    </label>
                  )}
                </div>
                <label className="pa-gzh__field">
                  <span className="pa-gzh__field-label">生图后端 <em>（可选，留空用默认）</em></span>
                  <select className="pa-gzh__select" value={form.imageBackendId} onChange={(event) => setForm((f) => ({ ...f, imageBackendId: event.target.value }))}>
                    <option value="">默认生图后端</option>
                    {(capabilities?.imageBackends ?? []).map((backend) => (
                      <option key={`${backend.id}-${backend.kind}`} value={backend.id}>{backend.name}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="pa-gzh__grid">
                <label className="pa-gzh__field">
                  <span className="pa-gzh__field-label">文字模型 <em>（可选，留空用默认）</em></span>
                  <select className="pa-gzh__select" value={form.textBackendId} onChange={(event) => setForm((f) => ({ ...f, textBackendId: event.target.value }))}>
                    <option value="">默认（{capabilities?.textModel || 'Harness 模型'}）</option>
                    {textBackends.map((backend) => (
                      <option key={backend.id} value={backend.id}>{backend.name}</option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="pa-gzh__field">
                <span className="pa-gzh__field-label">补充要求 <em>（可选）</em></span>
                <textarea
                  className="pa-gzh__input"
                  rows={2}
                  value={form.extraRequirement}
                  onChange={(event) => setForm((f) => ({ ...f, extraRequirement: event.target.value }))}
                  placeholder="例如：面向新手用户、语气轻松、结尾引导关注"
                />
              </label>

              {formError && <p className="pa-gzh__form-error" role="alert">{formError}</p>}
            </div>
            <div className="pa-gzh__modal-foot">
              <button type="button" className="pa-gzh__btn" onClick={() => setShowCreate(false)} disabled={submitting}>取消</button>
              <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void submitCreate()} disabled={submitting}>
                {submitting ? '正在创建…' : '创建项目'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
