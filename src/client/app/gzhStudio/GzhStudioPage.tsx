import {
  Archive,
  ArrowClockwise,
  ArrowSquareOut,
  CaretRight,
  ChartBar,
  Clock,
  GithubLogo,
  Newspaper,
  Plus,
  Trash,
  TrendUp,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  GZH_KHAZIX_UPSTREAM_NOTICE,
  GZH_STEP_LABELS,
  GZH_UPSTREAM_NOTICE,
  type GzhArchetype,
  type GzhCapabilities,
  type GzhCreateInput,
  type GzhCustomStyle,
  type GzhEvidenceMode,
  type GzhExperienceInput,
  type GzhHotTopicResult,
  type GzhLengthMode,
  type GzhProjectRecord,
  type GzhStep,
  type GzhStyleWeightConfig,
  type GzhThemeId,
  type GzhThemeInfo,
  type GzhThemeTokens,
} from '../../../shared/gzh/types'
import {
  archiveGzhProject,
  createGzhProject,
  deleteGzhCustomStyle,
  deleteGzhProject,
  deleteGzhTheme,
  downloadGzhCustomStyle,
  getGzhCapabilities,
  getGzhCustomStyles,
  getGzhHotTopics,
  getGzhThemes,
  importGzhCustomStyle,
  importGzhThemeJson,
  learnGzhThemeFromPage,
  listBackends,
  listGzhProjects,
  previewGzhTheme,
  type Backend,
} from '../hostClient'
import { fetchTophubNodes } from '../hostClient/library'
import type { TophubNode } from '../hostClient/types'
import { formatLocalTime, type ToastState } from '../primitives'
import { GzhWorkspace } from './GzhWorkspace'
import { GzhInsightsPanel } from './GzhInsightsPanel'
import { GzhSchedulesPanel } from './GzhSchedulesPanel'
import { GzhStylePicker, isDualStyle } from './GzhStylePicker'
import { GzhExperienceForm } from './GzhExperienceForm'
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

const AUTO_SYNC_WECHAT_KEY = 'paipiange.gzh.defaultAutoSyncWechatDraft'

function readDefaultAutoSyncWechat(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTO_SYNC_WECHAT_KEY)
    if (raw === '0' || raw === 'false') return false
    return true
  } catch {
    return true
  }
}

function writeDefaultAutoSyncWechat(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_SYNC_WECHAT_KEY, enabled ? '1' : '0')
  } catch {
    // 忽略受限存储环境
  }
}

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
  const [subView, setSubView] = useState<'list' | 'insights' | 'schedules'>('list')
  const [openProjectId, setOpenProjectId] = useState<string | null>(targetProjectId ?? null)
  const [defaultAutoSyncWechat, setDefaultAutoSyncWechat] = useState<boolean>(() => readDefaultAutoSyncWechat())

  // 创建表单状态
  const [form, setForm] = useState(() => ({
    topic: '',
    sourceUrls: '',
    mode: 'simple' as GzhCreateInput['mode'],
    styleId: 'khazix-paipiange' as GzhCreateInput['styleId'],
    lengthMode: 'standard' as GzhLengthMode,
    customMinCjk: 600,
    customMaxCjk: 1000,
    evidenceMode: 'source-based' as GzhEvidenceMode,
    archetype: 'tool-share' as GzhArchetype,
    experience: {} as GzhExperienceInput,
    styleWeights: undefined as GzhStyleWeightConfig | undefined,
    themeId: '' as '' | GzhThemeId,
    generateImages: true,
    imageCount: 4,
    coverMode: 'generate' as GzhCreateInput['coverMode'],
    autoSyncWechatDraft: readDefaultAutoSyncWechat(),
    reviewMode: 'auto' as GzhCreateInput['reviewMode'],
    textBackendId: '',
    imageBackendId: '',
    extraRequirement: '',
  }))

  const toggleDefaultAutoSyncWechat = (enabled: boolean) => {
    setDefaultAutoSyncWechat(enabled)
    writeDefaultAutoSyncWechat(enabled)
    setForm((f) => ({ ...f, autoSyncWechatDraft: enabled }))
    onToast(
      enabled
        ? '已开启默认设置：文章定稿后自动推送到公众号草稿（未配置公众号时自动跳过）'
        : '已关闭默认设置：文章定稿后仅保存在本地，可在交付页手动同步',
      'success',
    )
  }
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

  // 自定义排版主题面板状态（P1.3）
  const [themeOpen, setThemeOpen] = useState(false)
  const [themeTab, setThemeTab] = useState<'json' | 'page'>('json')
  const [themeList, setThemeList] = useState<GzhThemeInfo[]>([])
  const [themeLoaded, setThemeLoaded] = useState(false)
  const [themeName, setThemeName] = useState('')
  const [themeJsonText, setThemeJsonText] = useState('')
  const [themePageUrl, setThemePageUrl] = useState('')
  const [themePageHtml, setThemePageHtml] = useState('')
  const [themeBusy, setThemeBusy] = useState(false)
  const [themeMsg, setThemeMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [themeNotes, setThemeNotes] = useState<string[]>([])
  const [themePreviewHtml, setThemePreviewHtml] = useState<string | null>(null)
  const [themePreviewLabel, setThemePreviewLabel] = useState('')

  const syncThemeCapabilities = (themes: GzhThemeInfo[]) => {
    setThemeList(themes)
    setCapabilities((caps) => caps ? {
      ...caps,
      themes: themes.map((t) => ({ id: t.id, name: t.isCustom ? `${t.name}（自定义）` : t.name, isCustom: t.isCustom, tokens: t.tokens })),
    } : caps)
  }

  const ensureThemes = async () => {
    if (themeLoaded) return
    setThemeLoaded(true)
    try {
      const themes = await getGzhThemes()
      syncThemeCapabilities(themes)
    } catch (cause) {
      setThemeMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '加载排版主题失败' })
    }
  }

  const parseDraftThemeJson = (): GzhThemeTokens | null => {
    const raw = themeJsonText.trim()
    if (!raw) {
      setThemeMsg({ kind: 'error', text: '请先粘贴 JSON token' })
      return null
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setThemeMsg({ kind: 'error', text: 'JSON 必须是键值对对象，例如 {"accent":"#b97e47","bodySize":"15px"}' })
        return null
      }
      return parsed as GzhThemeTokens
    } catch (cause) {
      setThemeMsg({ kind: 'error', text: `JSON 解析失败：${cause instanceof Error ? cause.message : String(cause)}` })
      return null
    }
  }

  const importThemeFromJson = async () => {
    if (themeBusy) return
    const tokens = parseDraftThemeJson()
    if (!tokens) return
    setThemeBusy(true)
    setThemeMsg(null)
    setThemeNotes([])
    try {
      const saved = await importGzhThemeJson(themeName.trim(), tokens)
      const latest = await getGzhThemes()
      syncThemeCapabilities(latest)
      setForm((f) => ({ ...f, themeId: saved.id }))
      setThemeName('')
      setThemeJsonText('')
      setThemeMsg({ kind: 'ok', text: `已保存主题「${saved.name}」并自动选用，可在下方查看实时预览。` })
      const html = await previewGzhTheme({ id: saved.id }).catch(() => null)
      if (html) {
        setThemePreviewHtml(html)
        setThemePreviewLabel(saved.name)
      }
    } catch (cause) {
      setThemeMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '主题导入失败' })
    } finally {
      setThemeBusy(false)
    }
  }

  const previewDraftThemeJson = async () => {
    if (themeBusy) return
    const tokens = parseDraftThemeJson()
    if (!tokens) return
    setThemeBusy(true)
    setThemeMsg(null)
    try {
      const html = await previewGzhTheme({ tokens })
      setThemePreviewHtml(html)
      setThemePreviewLabel(themeName.trim() || '草稿 token 预览')
    } catch (cause) {
      setThemeMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '预览失败' })
    } finally {
      setThemeBusy(false)
    }
  }

  const learnThemePage = async () => {
    if (themeBusy) return
    const url = themePageUrl.trim()
    const htmlInput = themePageHtml.trim()
    if (!url && !htmlInput) {
      setThemeMsg({ kind: 'error', text: '请填写参考页地址，或粘贴页面 HTML（二选一）' })
      return
    }
    if (url && htmlInput) {
      setThemeMsg({ kind: 'error', text: '参考页地址与粘贴 HTML 只能二选一，请清空其中一项' })
      return
    }
    setThemeBusy(true)
    setThemeMsg(null)
    setThemeNotes([])
    try {
      const { theme, notes } = await learnGzhThemeFromPage({
        name: themeName.trim() || undefined,
        url: url || undefined,
        html: htmlInput || undefined,
      })
      const latest = await getGzhThemes()
      syncThemeCapabilities(latest)
      setForm((f) => ({ ...f, themeId: theme.id }))
      setThemeNotes(notes)
      setThemeName('')
      setThemePageUrl('')
      setThemePageHtml('')
      setThemeMsg({ kind: 'ok', text: `已提取并保存主题「${theme.name}」，已自动选用。` })
      const html = await previewGzhTheme({ id: theme.id }).catch(() => null)
      if (html) {
        setThemePreviewHtml(html)
        setThemePreviewLabel(theme.name)
      }
    } catch (cause) {
      setThemeMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '参考页提取失败' })
    } finally {
      setThemeBusy(false)
    }
  }

  const previewThemeById = async (theme: GzhThemeInfo) => {
    if (themeBusy) return
    setThemeBusy(true)
    setThemeMsg(null)
    try {
      const html = await previewGzhTheme({ id: theme.id })
      setThemePreviewHtml(html)
      setThemePreviewLabel(theme.name)
    } catch (cause) {
      setThemeMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '加载预览失败' })
    } finally {
      setThemeBusy(false)
    }
  }

  const removeCustomTheme = async (theme: GzhThemeInfo) => {
    if (!window.confirm(`确定删除自定义排版主题「${theme.name}」吗？已按此主题排版的项目会提示重新选择主题。`)) return
    setThemeBusy(true)
    setThemeMsg(null)
    try {
      const ok = await deleteGzhTheme(theme.id)
      const latest = await getGzhThemes()
      syncThemeCapabilities(latest)
      setForm((f) => (f.themeId === theme.id ? { ...f, themeId: '' } : f))
      if (!ok) setThemeMsg({ kind: 'error', text: '主题不存在或已删除' })
      else onToast(`已删除主题「${theme.name}」`, 'success')
    } catch (cause) {
      setThemeMsg({ kind: 'error', text: cause instanceof Error ? cause.message : '删除主题失败' })
    } finally {
      setThemeBusy(false)
    }
  }

  const resetDefaultTheme = () => {
    setForm((f) => ({ ...f, themeId: '' }))
    onToast('已恢复默认排版主题（按文章风格自动选择）', 'success')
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
          lengthMode: caps.prefs?.lengthMode ?? current.lengthMode,
          customMinCjk: caps.prefs?.customMinCjk ?? current.customMinCjk,
          customMaxCjk: caps.prefs?.customMaxCjk ?? current.customMaxCjk,
          evidenceMode: caps.prefs?.evidenceMode ?? current.evidenceMode,
          archetype: caps.prefs?.archetype ?? current.archetype,
          themeId: caps.prefs?.themeId ?? '',
          generateImages: caps.prefs?.generateImages ?? current.generateImages,
          imageCount: caps.prefs?.imageCount ?? current.imageCount,
          // 新建创作始终默认「AI 生成封面」，不被历史项目的「暂不生成」覆盖
          coverMode: 'generate',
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

  const textBackends = backends.filter((b) => b.kind === 'llm-text' || (b.kind === 'muse2api' && b.muse?.capabilities.chat !== false))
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
      const dual = isDualStyle(form.styleId)
      const project = await createGzhProject({
        topic: form.topic.trim(),
        sourceUrls,
        mode: form.mode,
        styleId: form.styleId,
        themeId: form.themeId || undefined,
        generateImages: form.generateImages,
        imageCount: form.imageCount,
        coverMode: form.coverMode,
        autoSyncWechatDraft: form.autoSyncWechatDraft,
        reviewMode: form.reviewMode,
        textBackendId: form.textBackendId || undefined,
        imageBackendId: form.imageBackendId || undefined,
        extraRequirement: form.extraRequirement.trim(),
        ...(dual ? {
          lengthMode: form.lengthMode,
          ...(form.lengthMode === 'custom' ? { customMinCjk: form.customMinCjk, customMaxCjk: form.customMaxCjk } : {}),
          evidenceMode: form.evidenceMode,
          archetype: form.archetype,
          experience: form.evidenceMode === 'hands-on' ? form.experience : undefined,
          styleWeights: form.styleWeights,
        } : {}),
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
          onOpenProject={(pid) => setOpenProjectId(pid)}
          onOpenSettings={onOpenSettings}
        />
      </div>
    )
  }

  if (subView === 'insights') {
    return (
      <div className="pa-root">
        <style>{gzhStudioStyles}</style>
        <GzhInsightsPanel onBack={() => setSubView('list')} onToast={onToast} />
      </div>
    )
  }

  if (subView === 'schedules') {
    return (
      <div className="pa-root">
        <style>{gzhStudioStyles}</style>
        <GzhSchedulesPanel
          capabilities={capabilities}
          textBackends={textBackends}
          onBack={() => { setSubView('list'); void loadAll() }}
          onOpenProject={(pid) => { setSubView('list'); setOpenProjectId(pid) }}
          onToast={onToast}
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
          <button type="button" className="pa-gzh__btn" onClick={() => setSubView('schedules')} disabled={!hostConnected}>
            <Clock aria-hidden="true" size={15} />定时创作
          </button>
          <button type="button" className="pa-gzh__btn" onClick={() => setSubView('insights')} disabled={!hostConnected}>
            <ChartBar aria-hidden="true" size={15} />数据复盘
          </button>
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
        <label className="pa-gzh__auto-sync-toggle" title="勾选后，文章生成定稿自动推送到已配置的微信公众号草稿箱；若尚未配置公众号凭证则自动跳过，不影响本地成稿">
          <input
            type="checkbox"
            checked={defaultAutoSyncWechat}
            onChange={(event) => toggleDefaultAutoSyncWechat(event.target.checked)}
          />
          <span>默认生成后直推公众号草稿</span>
          <em data-configured={capabilities?.wechatConfigured ? 'true' : 'false'}>
            {capabilities?.wechatConfigured ? '已配公众号' : '未配将跳过'}
          </em>
        </label>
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

      <footer className="pa-gzh__attribution" aria-label="版权与开源致谢">
        <div className="pa-gzh__attribution-text">
          <GithubLogo aria-hidden="true" size={16} weight="duotone" />
          <span>
            <strong>版权与开源致谢：</strong>
            基础排版与质检参考{' '}
            <code>{GZH_UPSTREAM_NOTICE.author}/{GZH_UPSTREAM_NOTICE.name}</code>
            （{GZH_UPSTREAM_NOTICE.license} · {GZH_UPSTREAM_NOTICE.copyright}）；
            「卡神」与「拍片哥和卡神」写作方法参考{' '}
            <code>{GZH_KHAZIX_UPSTREAM_NOTICE.authorHandle}/{GZH_KHAZIX_UPSTREAM_NOTICE.name}</code>
            （{GZH_KHAZIX_UPSTREAM_NOTICE.license} · {GZH_KHAZIX_UPSTREAM_NOTICE.copyright}）。
          </span>
        </div>
        <div className="pa-gzh__attribution-links">
          <button
            type="button"
            className="pa-gzh__btn pa-gzh__btn--sm"
            onClick={() => window.open(GZH_UPSTREAM_NOTICE.repository, '_blank', 'noopener,noreferrer')}
          >
            <GithubLogo aria-hidden="true" size={14} />{GZH_UPSTREAM_NOTICE.author}/gzh-article-pipeline
          </button>
          <button
            type="button"
            className="pa-gzh__btn pa-gzh__btn--sm"
            onClick={() => window.open(GZH_KHAZIX_UPSTREAM_NOTICE.repository, '_blank', 'noopener,noreferrer')}
          >
            <ArrowSquareOut aria-hidden="true" size={14} />{GZH_KHAZIX_UPSTREAM_NOTICE.authorHandle}/khazix-skills
          </button>
        </div>
      </footer>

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

              <div className="pa-gzh__theme">
                <button
                  type="button"
                  className="pa-gzh__btn pa-gzh__btn--sm"
                  aria-expanded={themeOpen}
                  onClick={() => { setThemeOpen((v) => !v); void ensureThemes() }}
                >
                  排版主题管理{themeOpen ? '收起' : '展开'}{(() => {
                    const count = (themeLoaded ? themeList : (capabilities?.themes ?? [])).filter((t) => t.isCustom).length
                    return count > 0 ? `（${count}）` : ''
                  })()}
                </button>
                {themeOpen && (
                  <div className="pa-gzh__theme-panel">
                    <p className="pa-gzh__custom-note">
                      导入 JSON token 或从授权参考页提取样式；仅抽取颜色、字体、字号与行距等有限 token，<strong>不执行页面脚本、不复制整页样式</strong>。
                    </p>
                    <div className="pa-gzh__theme-tabs">
                      <div className="pa-gzh__segmented" aria-label="主题导入方式">
                        <button type="button" data-active={themeTab === 'json'} onClick={() => { setThemeTab('json'); setThemeMsg(null) }}>JSON 导入</button>
                        <button type="button" data-active={themeTab === 'page'} onClick={() => { setThemeTab('page'); setThemeMsg(null) }}>参考页提取</button>
                      </div>
                      <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={resetDefaultTheme}>恢复默认</button>
                    </div>

                    <input
                      className="pa-gzh__input"
                      value={themeName}
                      onChange={(event) => setThemeName(event.target.value)}
                      placeholder={themeTab === 'json' ? '主题名称（1~12 字，例如：暖金刊物）' : '主题名称（可选，留空按页面标题推导）'}
                      maxLength={24}
                      aria-label="排版主题名称"
                    />

                    {themeTab === 'json' ? (
                      <>
                        <textarea
                          className="pa-gzh__input pa-gzh__theme-textarea"
                          rows={4}
                          value={themeJsonText}
                          onChange={(event) => setThemeJsonText(event.target.value)}
                          placeholder={'{"textColor":"#2c3e50","headingColor":"#8c5a2b","accent":"#d35400","cardBg":"#faf6ee","bodySize":"15px","lineHeight":"1.85"}'}
                          aria-label="排版主题 JSON token"
                        />
                        <div className="pa-gzh__custom-actions">
                          <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary" onClick={() => void importThemeFromJson()} disabled={themeBusy}>
                            {themeBusy ? '处理中…' : '导入并保存主题'}
                          </button>
                          <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void previewDraftThemeJson()} disabled={themeBusy}>
                            预览草稿
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <input
                          className="pa-gzh__input"
                          value={themePageUrl}
                          onChange={(event) => setThemePageUrl(event.target.value)}
                          placeholder="授权参考页 URL（https://…，与下方粘贴 HTML 二选一）"
                          aria-label="参考页地址"
                        />
                        <textarea
                          className="pa-gzh__input pa-gzh__theme-textarea"
                          rows={3}
                          value={themePageHtml}
                          onChange={(event) => setThemePageHtml(event.target.value)}
                          placeholder="或直接粘贴已获授权的页面 HTML 片段（仅提取行内样式 token）…"
                          aria-label="参考页 HTML"
                        />
                        <div className="pa-gzh__custom-actions">
                          <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--primary" onClick={() => void learnThemePage()} disabled={themeBusy}>
                            {themeBusy ? '提取中…' : '提取并保存主题'}
                          </button>
                        </div>
                      </>
                    )}

                    {themeMsg && (
                      <p className={themeMsg.kind === 'ok' ? 'pa-gzh__custom-msg pa-gzh__custom-msg--ok' : 'pa-gzh__custom-msg pa-gzh__custom-msg--err'} role={themeMsg.kind === 'error' ? 'alert' : 'status'}>
                        {themeMsg.text}
                      </p>
                    )}

                    {themeNotes.length > 0 && (
                      <p className="pa-gzh__custom-note">本次提取到的 token：{themeNotes.join(' · ')}</p>
                    )}

                    {themePreviewHtml && (
                      <div className="pa-gzh__theme-preview-box">
                        <div className="pa-gzh__theme-preview-head">
                          <span>实时预览：{themePreviewLabel}</span>
                          <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => setThemePreviewHtml(null)}>关闭预览</button>
                        </div>
                        <iframe
                          className="pa-gzh__theme-preview"
                          title={`排版主题预览：${themePreviewLabel}`}
                          sandbox=""
                          srcDoc={themePreviewHtml}
                        />
                      </div>
                    )}

                    {(themeLoaded ? themeList : (capabilities?.themes ?? [])).length > 0 && (
                      <ul className="pa-gzh__custom-list">
                        {(themeLoaded ? themeList : (capabilities?.themes ?? [])).map((theme) => (
                          <li key={theme.id} className="pa-gzh__custom-item pa-gzh__theme-item" data-selected={form.themeId === theme.id ? 'true' : undefined}>
                            <div className="pa-gzh__theme-meta">
                              <span className="pa-gzh__custom-name">
                                {theme.name}
                                {theme.isCustom && <em>自定义</em>}
                                {form.themeId === theme.id && <em>当前已选</em>}
                              </span>
                              <span className="pa-gzh__theme-swatches">
                                {[
                                  { label: '标题色', color: theme.tokens?.headingColor },
                                  { label: '强调色', color: theme.tokens?.accent },
                                  { label: '正文色', color: theme.tokens?.textColor },
                                  { label: '底色', color: theme.tokens?.cardBg },
                                ].filter((s): s is { label: string; color: string } => Boolean(s.color)).map((swatch) => (
                                  <span
                                    key={swatch.label}
                                    className="pa-gzh__theme-swatch"
                                    style={{ backgroundColor: swatch.color }}
                                    title={`${swatch.label} ${swatch.color}`}
                                  />
                                ))}
                                {theme.tokens?.bodySize && <em>{theme.tokens.bodySize}</em>}
                                {theme.tokens?.lineHeight && <em>行高 {theme.tokens.lineHeight}</em>}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="pa-gzh__btn pa-gzh__btn--sm"
                              onClick={() => { setForm((f) => ({ ...f, themeId: theme.id })); onToast(`已选用排版主题「${theme.name}」`, 'success') }}
                              disabled={themeBusy}
                            >
                              选用
                            </button>
                            <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void previewThemeById(theme)} disabled={themeBusy}>
                              预览
                            </button>
                            {theme.isCustom && (
                              <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void removeCustomTheme(theme)} disabled={themeBusy}>
                                删除
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <GzhStylePicker
                presets={capabilities?.stylePresets ?? []}
                allStyles={capabilities?.styles ?? []}
                value={{
                  styleId: form.styleId,
                  lengthMode: form.lengthMode,
                  customMinCjk: form.customMinCjk,
                  customMaxCjk: form.customMaxCjk,
                  evidenceMode: form.evidenceMode,
                  archetype: form.archetype,
                  styleWeights: form.styleWeights,
                }}
                onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
                onRecommendImages={(count) => setForm((f) => ({ ...f, imageCount: count }))}
              />

              {isDualStyle(form.styleId) && form.evidenceMode === 'hands-on' && (
                <GzhExperienceForm
                  value={form.experience}
                  onChange={(experience) => setForm((f) => ({ ...f, experience }))}
                />
              )}

              <div className="pa-gzh__grid">
                <div className="pa-gzh__field">
                  <span className="pa-gzh__field-label">创作模式</span>
                  <div className="pa-gzh__segmented">
                    <button type="button" data-active={form.mode === 'simple'} onClick={() => setForm((f) => ({ ...f, mode: 'simple' }))}>简洁模式</button>
                    <button type="button" data-active={form.mode === 'professional'} onClick={() => setForm((f) => ({ ...f, mode: 'professional' }))}>专业模式</button>
                  </div>
                </div>
                <div className="pa-gzh__field">
                  <span className="pa-gzh__field-label">默认是否直接生成封面图 <em>（默认 AI 生成封面，交付时可直接一步同步）</em></span>
                  <div className="pa-gzh__segmented" role="group" aria-label="封面生成策略" data-testid="gzh-cover-mode-segmented">
                    <button type="button" data-active={form.coverMode === 'generate'} onClick={() => setForm((f) => ({ ...f, coverMode: 'generate' }))}>AI 生成封面</button>
                    <button type="button" data-active={form.coverMode === 'first-image'} onClick={() => setForm((f) => ({ ...f, coverMode: 'first-image' }))}>用正文首图</button>
                    <button type="button" data-active={form.coverMode === 'none'} onClick={() => setForm((f) => ({ ...f, coverMode: 'none' }))}>暂不生成</button>
                  </div>
                </div>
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
                <div className="pa-gzh__field">
                  <span className="pa-gzh__field-label">配图</span>
                  <label className="pa-gzh__check">
                    <input type="checkbox" checked={form.generateImages} onChange={(event) => setForm((f) => ({ ...f, generateImages: event.target.checked }))} />
                    正文生成配图
                  </label>
                  {form.generateImages && (
                    <label className="pa-gzh__field">
                      <span className="pa-gzh__field-label">配图数量 <em>（随风格与篇幅动态建议）</em></span>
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
              </div>

              <div className="pa-gzh__grid">
                <label className="pa-gzh__field">
                  <span className="pa-gzh__field-label">生图后端 <em>（可选，留空用默认）</em></span>
                  <select className="pa-gzh__select" value={form.imageBackendId} onChange={(event) => setForm((f) => ({ ...f, imageBackendId: event.target.value }))}>
                    <option value="">默认生图后端</option>
                    {(capabilities?.imageBackends ?? []).map((backend) => (
                      <option key={`${backend.id}-${backend.kind}`} value={backend.id}>{backend.name}</option>
                    ))}
                  </select>
                </label>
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

              <div className="pa-gzh__grid">
                <label className="pa-gzh__field">
                  <span className="pa-gzh__field-label">排版主题 <em>（可选，与写作风格相互独立）</em></span>
                  <select className="pa-gzh__select" value={form.themeId} onChange={(event) => setForm((f) => ({ ...f, themeId: event.target.value as '' | GzhThemeId }))}>
                    <option value="">跟随风格默认</option>
                    {(capabilities?.themes ?? []).map((theme) => (
                      <option key={theme.id} value={theme.id}>{theme.name}</option>
                    ))}
                  </select>
                </label>
                <div className="pa-gzh__field">
                  <span className="pa-gzh__field-label">自动推送到公众号草稿</span>
                  <label className="pa-gzh__check">
                    <input
                      type="checkbox"
                      checked={form.autoSyncWechatDraft}
                      onChange={(event) => {
                        const next = event.target.checked
                        setDefaultAutoSyncWechat(next)
                        writeDefaultAutoSyncWechat(next)
                        setForm((f) => ({ ...f, autoSyncWechatDraft: next }))
                      }}
                    />
                    生成完成后直接推送到公众号草稿（默认开启）
                  </label>
                  <span className="pa-gzh__field-hint">
                    {capabilities?.wechatConfigured
                      ? '已配置公众号凭证，定稿后自动推送到草稿箱（不会自动群发）。'
                      : (
                        <>
                          当前尚未配置公众号凭证，勾选后也不会阻塞生成（将自动跳过推送）。
                          <button type="button" className="pa-gzh__inline-link" onClick={() => { setShowCreate(false); onOpenSettings() }}>
                            去配置公众号
                          </button>
                        </>
                      )}
                  </span>
                </div>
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
