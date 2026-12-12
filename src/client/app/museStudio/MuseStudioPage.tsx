/**
 * Muse 创作中心（P1）：Muse2API 远程生图/生视频 + 可选纯文本对话。
 * 四种模式（文生图/图生图/文生视频/图生视频）、参考素材上传与素材库选取、
 * 任务进度与历史、下载/复用提示词/重新生成；能力未启用时禁用并说明。
 */

import {
  ArrowDown,
  ArrowUp,
  ArrowsClockwise,
  CaretRight,
  ChatCircleText,
  CheckCircle,
  CloudArrowUp,
  DownloadSimple,
  FolderOpen,
  Gear,
  ImageSquare,
  PaperPlaneTilt,
  SpinnerGap,
  UploadSimple,
  VideoCamera,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  assetUrl,
  cancelTask,
  enqueueImages,
  enqueueVideoGeneration,
  fetchMuseCapabilities,
  getTask,
  listAssets,
  listBackends,
  listTasks,
  museChat,
  uploadAsset,
  waitForTask,
} from '../hostClient'
import type { AssetRecord, Backend, MuseCapabilityView, TaskRecord } from '../hostClient'
import { storedTaskOrigin } from '../taskResume'

type MuseMode = 'text2img' | 'img2img' | 'text2video' | 'img2video'
type Aspect = '16:9' | '9:16' | '1:1'
type Tone = 'info' | 'success' | 'warning'

interface ReferenceItem {
  assetId: string
  name: string
  mimeType: string
  sizeBytes: number
}

interface MuseFormState {
  mode: MuseMode
  prompt: string
  aspect: Aspect
  durationSec: number
  count: number
  model?: string
  backendId?: string
  referenceAssetIds: string[]
  referenceNames: string[]
}

const ACTIVE_TASK_KEY = 'paipiange.muse.activeTaskId'
const MAX_REFS = 10
const MAX_IMAGE_COUNT = 4
const MAX_HISTORY = 30

const MODE_META: Record<MuseMode, { label: string; hint: string; usesRefs: boolean; video: boolean }> = {
  text2img: { label: '文生图', hint: '用文字描述画面', usesRefs: false, video: false },
  img2img: { label: '图生图', hint: '参考图 + 文字修改', usesRefs: true, video: false },
  text2video: { label: '文生视频', hint: '用文字描述镜头', usesRefs: false, video: true },
  img2video: { label: '图生视频', hint: '让参考图动起来', usesRefs: true, video: true },
}

const ASPECT_OPTIONS: Array<{ value: Aspect; label: string }> = [
  { value: '16:9', label: '16:9 横屏' },
  { value: '9:16', label: '9:16 竖屏' },
  { value: '1:1', label: '1:1 方形' },
]

const ASPECT_DIMENSIONS: Record<Aspect, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '1:1': { width: 1024, height: 1024 },
}

const PHASE_LABELS: Record<string, string> = {
  prepared: '排队等待',
  submitting: '正在提交',
  submitted: '已提交远端',
  polling: '远端生成中',
  downloading: '下载成片',
  saved: '已入库',
  unknown: '提交结果未知',
  failed: '失败',
  cancelled_local: '已取消',
}

const TASK_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  running: '进行中',
  paused: '已暂停',
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
}

export interface MuseStudioPageProps {
  /** 从任务列表恢复时带入的任务（可继续轮询并回填表单）。 */
  resumeTask?: TaskRecord | null
  onResumeConsumed?: () => void
  onOpenSettings: () => void
  onOpenAssets: () => void
  onToast: (message: string, tone?: Tone) => void
}

export function MuseStudioPage({ resumeTask, onResumeConsumed, onOpenSettings, onOpenAssets, onToast }: MuseStudioPageProps) {
  const [backends, setBackends] = useState<Backend[]>([])
  const [backendId, setBackendId] = useState('')
  const [capability, setCapability] = useState<MuseCapabilityView | null>(null)
  const [probing, setProbing] = useState(false)
  const [mode, setMode] = useState<MuseMode>('text2img')
  const [prompt, setPrompt] = useState('')
  const [aspect, setAspect] = useState<Aspect>('16:9')
  const [durationSec, setDurationSec] = useState(5)
  const [count, setCount] = useState(1)
  const [modelOverride, setModelOverride] = useState('')
  const [refs, setRefs] = useState<ReferenceItem[]>([])
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerAssets, setPickerAssets] = useState<AssetRecord[]>([])
  const [pickerLoading, setPickerLoading] = useState(false)
  const [task, setTask] = useState<TaskRecord | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [history, setHistory] = useState<TaskRecord[]>([])
  const [chatMessages, setChatMessages] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([])
  const [chatInput, setChatInput] = useState('')
  const [chatBusy, setChatBusy] = useState(false)
  const [chatError, setChatError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pollAbortRef = useRef<AbortController | null>(null)

  const selectedBackend = backends.find((item) => item.id === backendId) ?? null

  const modeMeta = MODE_META[mode]
  const imageMode = !modeMeta.video
  const defaultModel = imageMode
    ? (selectedBackend?.muse?.imageModel ?? '')
    : (selectedBackend?.muse?.videoModel ?? '')
  const effectiveModel = modelOverride || defaultModel
  const modelOptions = imageMode ? (capability?.imageModels ?? []) : (capability?.videoModels ?? [])

  const refreshHistory = useCallback(async () => {
    try {
      const rows = await listTasks({ limit: 100 })
      setHistory(rows
        .filter((item) => (item.input.origin as { kind?: string } | undefined)?.kind === 'muse')
        .slice(0, MAX_HISTORY))
    } catch {
      // 历史加载失败不打断创作流程。
    }
  }, [])

  // 首次加载：后端列表 + 历史 + 上次未完成任务恢复。
  useEffect(() => {
    let cancelled = false
    listBackends().then((rows) => {
      if (cancelled) return
      const muse = rows.filter((item) => item.kind === 'muse2api')
      setBackends(rows)
      if (muse.length === 0) return
      const stored = window.localStorage.getItem('paipiange.muse.backendId')
      const preferred = muse.find((item) => item.id === stored) ?? muse[0]
      if (preferred) setBackendId(preferred.id)
    }).catch(() => {
      onToast('无法加载后端配置，请检查本地服务连接', 'warning')
    })
    void refreshHistory()
    const storedTaskId = window.localStorage.getItem(ACTIVE_TASK_KEY)
    if (storedTaskId) {
      getTask(storedTaskId)
        .then((stored) => {
          if (cancelled) return
          if (stored.status === 'queued' || stored.status === 'running') {
            applyFormFromOrigin(stored, { setMode, setPrompt, setAspect, setDurationSec, setCount, setModelOverride, setRefs, setBackendId })
            void attachTask(stored)
          } else {
            window.localStorage.removeItem(ACTIVE_TASK_KEY)
          }
        })
        .catch(() => window.localStorage.removeItem(ACTIVE_TASK_KEY))
    }
    return () => {
      cancelled = true
      pollAbortRef.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 从任务列表恢复（PaipiangeRoot 传入）。
  useEffect(() => {
    if (!resumeTask) return
    applyFormFromOrigin(resumeTask, { setMode, setPrompt, setAspect, setDurationSec, setCount, setModelOverride, setRefs, setBackendId })
    if (resumeTask.status === 'queued' || resumeTask.status === 'running') {
      void attachTask(resumeTask)
    } else {
      setTask(resumeTask)
    }
    onResumeConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeTask])

  // 后端切换：记住选择并探测能力与模型。
  useEffect(() => {
    if (!backendId) return
    try {
      window.localStorage.setItem('paipiange.muse.backendId', backendId)
    } catch {
      // ignore storage errors
    }
    setModelOverride('')
    setCapability(null)
    setProbing(true)
    let cancelled = false
    fetchMuseCapabilities(backendId)
      .then((view) => {
        if (cancelled) return
        setCapability(view)
        if (!view.ok) onToast(view.message, 'warning')
      })
      .catch(() => {
        if (cancelled) return
        onToast('Muse 能力探测失败，请检查服务连接', 'warning')
      })
      .finally(() => {
        if (!cancelled) setProbing(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendId])

  // 打开素材库选取面板时拉取图片素材。
  useEffect(() => {
    if (!pickerOpen) return
    setPickerLoading(true)
    let cancelled = false
    listAssets({ kind: 'image', limit: 60 })
      .then((rows) => {
        if (!cancelled) setPickerAssets(rows)
      })
      .catch(() => {
        if (!cancelled) onToast('素材库加载失败', 'warning')
      })
      .finally(() => {
        if (!cancelled) setPickerLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerOpen])

  const attachTask = async (initial: TaskRecord) => {
    setSubmitError(null)
    setTask(initial)
    setSubmitting(initial.status === 'queued' || initial.status === 'running')
    const controller = new AbortController()
    pollAbortRef.current?.abort()
    pollAbortRef.current = controller
    try {
      const final = await waitForTask(initial.id, (update) => {
        if (!controller.signal.aborted) setTask(update)
      }, controller.signal, 1000)
      setTask(final)
      window.localStorage.removeItem(ACTIVE_TASK_KEY)
      onToast(final.kind === 'video' ? 'Muse 视频已生成并入库' : 'Muse 图片已生成并入库', 'success')
      void refreshHistory()
    } catch (cause) {
      if (controller.signal.aborted) return
      const message = cause instanceof Error ? cause.message : '生成失败'
      if (/已取消|cancelled/i.test(message)) {
        onToast('已请求取消任务（远端可能仍在生成，请注意额度）', 'info')
      } else {
        setSubmitError(message)
        onToast(message, 'warning')
      }
      window.localStorage.removeItem(ACTIVE_TASK_KEY)
      void refreshHistory()
    } finally {
      setSubmitting(false)
      if (pollAbortRef.current === controller) pollAbortRef.current = null
    }
  }

  const submit = async () => {
    const backend = selectedBackend
    if (!backend) {
      setSubmitError('请先选择（或到设置中心新增）一个 Muse 后端')
      return
    }
    if (!prompt.trim()) {
      setSubmitError('请先填写提示词')
      return
    }
    if (prompt.length > 2000) {
      setSubmitError('提示词不能超过 2000 字')
      return
    }
    if (!imageMode && backend.muse?.capabilities.video === false) {
      setSubmitError('该 Muse 后端未启用视频生成能力')
      return
    }
    if (imageMode && backend.muse?.capabilities.image === false) {
      setSubmitError('该 Muse 后端未启用图片生成能力')
      return
    }
    if (modeMeta.usesRefs && refs.length === 0) {
      setSubmitError('该模式需要至少一张参考图（上传或从素材库选取）')
      return
    }
    if (!effectiveModel) {
      setSubmitError('未确定生成模型，请先在 Muse 后端设置中配置模型')
      return
    }
    setSubmitError(null)
    setSubmitting(true)
    const clientRequestId = `muse:${crypto.randomUUID()}`
    const state: MuseFormState = {
      mode,
      prompt: prompt.trim(),
      aspect,
      durationSec: Math.max(1, Math.min(120, Math.round(durationSec) || 5)),
      count: Math.max(1, Math.min(MAX_IMAGE_COUNT, Math.round(count) || 1)),
      model: effectiveModel,
      backendId: backend.id,
      referenceAssetIds: refs.map((item) => item.assetId),
      referenceNames: refs.map((item) => item.name),
    }
    const origin = { kind: 'muse' as const, id: backend.id, label: 'Muse 创作', state: state as unknown as Record<string, unknown> }
    try {
      let created: TaskRecord
      if (imageMode) {
        const dims = ASPECT_DIMENSIONS[aspect]
        const requests = Array.from({ length: state.count }, () => ({
          prompt: state.prompt,
          width: dims.width,
          height: dims.height,
          model: state.model,
        }))
        created = await enqueueImages({
          backendId: backend.id,
          requests,
          referenceAssetIds: modeMeta.usesRefs ? state.referenceAssetIds : undefined,
          origin,
          clientRequestId,
        })
      } else {
        created = await enqueueVideoGeneration({
          engine: 'muse2api',
          backendId: backend.id,
          topic: state.prompt,
          durationSec: state.durationSec,
          aspectRatio: aspect,
          model: state.model,
          referenceAssetIds: modeMeta.usesRefs ? state.referenceAssetIds : undefined,
          origin,
          clientRequestId,
        })
      }
      window.localStorage.setItem(ACTIVE_TASK_KEY, created.id)
      await attachTask(created)
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : '提交失败')
      setSubmitting(false)
    }
  }

  const cancel = async () => {
    if (!task) return
    pollAbortRef.current?.abort()
    try {
      const updated = await cancelTask({ id: task.id })
      setTask(updated)
      setSubmitting(false)
      window.localStorage.removeItem(ACTIVE_TASK_KEY)
      onToast('已取消任务（远端可能仍在生成，请注意额度）', 'info')
      void refreshHistory()
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '取消失败', 'warning')
    }
  }

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const room = MAX_REFS - refs.length
    if (room <= 0) {
      onToast(`参考素材最多 ${MAX_REFS} 张，请先移除部分素材`, 'warning')
      return
    }
    setUploading(true)
    const added: ReferenceItem[] = []
    try {
      for (const file of Array.from(files).slice(0, room)) {
        if (!file.type.startsWith('image/')) {
          onToast(`「${file.name}」不是图片文件，已跳过`, 'warning')
          continue
        }
        const asset = await uploadAsset(file)
        added.push({ assetId: asset.id, name: asset.name, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes })
      }
      if (added.length > 0) {
        setRefs((current) => [...current, ...added])
        onToast(`已上传 ${added.length} 张参考图到素材库`, 'success')
      }
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '上传失败', 'warning')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const addFromLibrary = (asset: AssetRecord) => {
    if (refs.length >= MAX_REFS) {
      onToast(`参考素材最多 ${MAX_REFS} 张`, 'warning')
      return
    }
    if (refs.some((item) => item.assetId === asset.id)) return
    setRefs((current) => [...current, { assetId: asset.id, name: asset.name, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes }])
  }

  const moveRef = (index: number, direction: -1 | 1) => {
    setRefs((current) => {
      const next = [...current]
      const target = index + direction
      if (target < 0 || target >= next.length) return current
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const reuseFromHistory = (item: TaskRecord) => {
    applyFormFromOrigin(item, { setMode, setPrompt, setAspect, setDurationSec, setCount, setModelOverride, setRefs, setBackendId })
    setTask(null)
    setSubmitError(null)
    onToast('已回填提示词与参数，可修改后重新生成', 'info')
  }

  const sendChat = async () => {
    const content = chatInput.trim()
    if (!content || chatBusy) return
    const backend = selectedBackend
    if (!backend) {
      setChatError('请先选择 Muse 后端')
      return
    }
    const next = [...chatMessages, { role: 'user' as const, content }]
    setChatMessages(next)
    setChatInput('')
    setChatError(null)
    setChatBusy(true)
    try {
      const reply = await museChat({ backendId: backend.id, messages: next })
      setChatMessages((current) => [...current, { role: 'assistant', content: reply.content }])
    } catch (cause) {
      setChatError(cause instanceof Error ? cause.message : '对话失败')
    } finally {
      setChatBusy(false)
    }
  }

  const videoResultId = !imageMode && task?.status === 'success' ? String(task.result.assetId ?? '') : ''
  const videoMeta = !imageMode && task?.status === 'success'
    ? task.result as { width?: number; height?: number; durationSec?: number; fps?: number }
    : null
  const requestedDurationSec = (() => {
    if (!task) return null
    const state = storedTaskOrigin(task)?.state as { durationSec?: number } | undefined
    const value = Number(state?.durationSec)
    return Number.isFinite(value) && value >= 1 ? Math.round(value) : null
  })()
  const imageResults = imageMode && task?.status === 'success'
    ? (Array.isArray(task.result.images) ? task.result.images as Array<{ id: string; mimeType: string; sizeBytes: number }> : [])
    : []
  const museProgress = task?.status === 'running' && task.result.muse && typeof task.result.muse === 'object'
    ? task.result.muse as { itemKey?: string; phase?: string; remoteStatus?: string | null; elapsedMs?: number }
    : null
  const countProgress = task?.status === 'running' && task.result.progress && typeof task.result.progress === 'object'
    ? task.result.progress as { completed?: number; total?: number; paused?: boolean }
    : null

  const chatEnabled = Boolean(selectedBackend?.muse?.capabilities.chat)
  const videoCapable = selectedBackend?.muse?.capabilities.video !== false
  const imageCapable = selectedBackend?.muse?.capabilities.image !== false

  return (
    <div className="pa-muse">
      <section className="pa-muse__top">
        <div className="pa-muse__heading">
          <CloudArrowUp aria-hidden="true" size={28} weight="duotone" />
          <div>
            <h1 className="pa-muse__title">Muse 创作中心</h1>
            <p className="pa-muse__subtitle">Muse2API 远程生图与生视频 · 素材与提示词会发送到你配置的 Muse 服务</p>
          </div>
        </div>
        <div className="pa-muse__backend">
          <label className="pa-muse__label" htmlFor="pa-muse-backend">Muse 服务</label>
          <div className="pa-muse__backend-row">
            <select
              id="pa-muse-backend"
              className="pa-select"
              value={backendId}
              onChange={(event) => setBackendId(event.target.value)}
              disabled={backends.filter((item) => item.kind === 'muse2api').length === 0}
            >
              {backends.filter((item) => item.kind === 'muse2api').length === 0 && <option value="">暂无 Muse 后端</option>}
              {backends.filter((item) => item.kind === 'muse2api').map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
            <button type="button" className="pa-muse__icon-btn" onClick={onOpenSettings} title="到设置中心管理 Muse 后端">
              <Gear aria-hidden="true" size={18} />
            </button>
          </div>
          {probing && <p className="pa-muse__hint"><SpinnerGap aria-hidden="true" size={14} className="pa-muse__spin" /> 正在探测服务能力…</p>}
          {!probing && capability && (
            <p className={`pa-muse__hint ${capability.ok ? 'pa-muse__hint--ok' : 'pa-muse__hint--warn'}`} role="status">
              {capability.ok ? capability.message : `探测失败：${capability.message}`}
            </p>
          )}
          {selectedBackend && (
            <p className="pa-muse__hint">
              已启用：{selectedBackend.muse?.capabilities.image ? '图片 ' : ''}{selectedBackend.muse?.capabilities.video ? '视频 ' : ''}{selectedBackend.muse?.capabilities.chat ? '对话' : ''}
            </p>
          )}
        </div>
      </section>

      {backends.filter((item) => item.kind === 'muse2api').length === 0 && (
        <section className="pa-muse__empty" role="status">
          <CloudArrowUp aria-hidden="true" size={36} weight="duotone" />
          <h2>还没有配置 Muse 后端</h2>
          <p>在设置中心新增一个 Muse2API 后端（Base URL、API Key 与能力开关），即可开始远程创作。</p>
          <button type="button" className="pa-btn pa-btn--primary" onClick={onOpenSettings}>去设置中心配置</button>
        </section>
      )}

      <div className="pa-muse__grid">
        <section className="pa-muse__panel" aria-label="创作模式与参考素材">
          <h2 className="pa-muse__panel-title">创作模式</h2>
          <div className="pa-muse__modes" role="radiogroup" aria-label="创作模式">
            {(Object.keys(MODE_META) as MuseMode[]).map((item) => {
              const meta = MODE_META[item]
              const disabled = meta.video ? !videoCapable : !imageCapable
              return (
                <button
                  key={item}
                  type="button"
                  role="radio"
                  aria-checked={mode === item}
                  className={`pa-muse__mode ${mode === item ? 'pa-muse__mode--active' : ''}`}
                  disabled={disabled}
                  onClick={() => { setMode(item); setTask(null); setSubmitError(null) }}
                >
                  {meta.video ? <VideoCamera aria-hidden="true" size={20} /> : <ImageSquare aria-hidden="true" size={20} />}
                  <span className="pa-muse__mode-label">{meta.label}</span>
                  <span className="pa-muse__mode-hint">{meta.hint}</span>
                </button>
              )
            })}
          </div>
          {!videoCapable && <p className="pa-muse__hint pa-muse__hint--warn">当前后端未启用视频能力，视频模式已禁用。</p>}
          {!imageCapable && <p className="pa-muse__hint pa-muse__hint--warn">当前后端未启用图片能力，图片模式已禁用。</p>}

          <h2 className="pa-muse__panel-title">参考素材 <span className="pa-muse__count">{refs.length}/{MAX_REFS}</span></h2>
          <div
            className={`pa-muse__ref-actions pa-muse__dropzone ${dragOver ? 'pa-muse__dropzone--over' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragOver(false)
              void handleFiles(event.dataTransfer.files)
            }}
          >
            <button type="button" className="pa-btn" onClick={() => fileInputRef.current?.click()} disabled={uploading || refs.length >= MAX_REFS}>
              <UploadSimple aria-hidden="true" size={16} /> {uploading ? '上传中…' : '上传图片'}
            </button>
            <button type="button" className="pa-btn" onClick={() => setPickerOpen((value) => !value)} aria-expanded={pickerOpen}>
              <FolderOpen aria-hidden="true" size={16} /> 从素材库选取
            </button>
            <span className="pa-muse__dropzone-hint">或拖拽图片到此处</span>
          </div>
          <input ref={fileInputRef} type="file" accept="image/*" multiple hidden onChange={(event) => void handleFiles(event.target.files)} />
          {pickerOpen && (
            <div className="pa-muse__picker" role="dialog" aria-label="从素材库选取参考图">
              <div className="pa-muse__picker-head">
                <span>{pickerLoading ? '加载中…' : `素材库图片（${pickerAssets.length}）`}</span>
                <button type="button" className="pa-muse__icon-btn" aria-label="关闭" onClick={() => setPickerOpen(false)}><X aria-hidden="true" size={16} /></button>
              </div>
              {pickerAssets.length === 0 && !pickerLoading && <p className="pa-muse__hint">素材库暂无图片，可先上传或去其他工作台生成。</p>}
              <div className="pa-muse__picker-grid">
                {pickerAssets.map((asset) => {
                  const added = refs.some((item) => item.assetId === asset.id)
                  return (
                    <button key={asset.id} type="button" className={`pa-muse__picker-item ${added ? 'pa-muse__picker-item--added' : ''}`} onClick={() => addFromLibrary(asset)} title={asset.name}>
                      <img src={assetUrl(asset.id)} alt={asset.name} loading="lazy" />
                      {added && <span className="pa-muse__picker-badge"><CheckCircle aria-hidden="true" size={14} weight="fill" /></span>}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          {refs.length === 0 && (
            <p className="pa-muse__hint">{modeMeta.usesRefs ? '当前模式需要参考图：上传或从素材库选取' : '可选：添加参考图约束风格或内容'}</p>
          )}
          <ul className="pa-muse__refs">
            {refs.map((item, index) => (
              <li key={item.assetId} className="pa-muse__ref">
                <img src={assetUrl(item.assetId)} alt={item.name} loading="lazy" />
                <div className="pa-muse__ref-meta">
                  <span className="pa-muse__ref-name" title={item.name}>{item.name}</span>
                  <span className="pa-muse__ref-size">{formatBytes(item.sizeBytes)}</span>
                </div>
                <button type="button" className="pa-muse__icon-btn" aria-label="上移" onClick={() => moveRef(index, -1)} disabled={index === 0}><ArrowUp aria-hidden="true" size={14} /></button>
                <button type="button" className="pa-muse__icon-btn" aria-label="下移" onClick={() => moveRef(index, 1)} disabled={index === refs.length - 1}><ArrowDown aria-hidden="true" size={14} /></button>
                <button type="button" className="pa-muse__icon-btn" aria-label={`移除 ${item.name}`} onClick={() => setRefs((current) => current.filter((_, i) => i !== index))}><X aria-hidden="true" size={14} /></button>
              </li>
            ))}
          </ul>
        </section>

        <section className="pa-muse__panel" aria-label="提示词与参数">
          <h2 className="pa-muse__panel-title">{modeMeta.label}</h2>
          <label className="pa-muse__label" htmlFor="pa-muse-prompt">提示词</label>
          <textarea
            id="pa-muse-prompt"
            className="pa-muse__prompt"
            rows={5}
            maxLength={2000}
            placeholder={modeMeta.video ? '描述镜头、主体与运动，例如：一只橘猫在窗台上打盹，阳光缓缓移动' : '描述画面内容与风格，例如：一只橘猫在窗台上打盹，暖色插画风'}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className="pa-muse__params">
            <div className="pa-muse__field">
              <label className="pa-muse__label" htmlFor="pa-muse-aspect">画面比例</label>
              <select id="pa-muse-aspect" className="pa-select" value={aspect} onChange={(event) => setAspect(event.target.value as Aspect)}>
                {ASPECT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </div>
            {!imageMode && (
              <div className="pa-muse__field">
                <label className="pa-muse__label" htmlFor="pa-muse-duration">时长（秒，1-120）</label>
                <input
                  id="pa-muse-duration"
                  className="pa-input"
                  type="number"
                  min={1}
                  max={120}
                  value={durationSec}
                  onChange={(event) => setDurationSec(Math.max(1, Math.min(120, Math.trunc(Number(event.target.value) || 5))))}
                />
              </div>
            )}
            {imageMode && (
              <div className="pa-muse__field">
                <label className="pa-muse__label" htmlFor="pa-muse-count">数量（1-{MAX_IMAGE_COUNT}）</label>
                <input
                  id="pa-muse-count"
                  className="pa-input"
                  type="number"
                  min={1}
                  max={MAX_IMAGE_COUNT}
                  value={count}
                  onChange={(event) => setCount(Math.max(1, Math.min(MAX_IMAGE_COUNT, Math.trunc(Number(event.target.value) || 1))))}
                />
              </div>
            )}
            <div className="pa-muse__field">
              <label className="pa-muse__label" htmlFor="pa-muse-model">模型</label>
              <select
                id="pa-muse-model"
                className="pa-select"
                value={effectiveModel}
                onChange={(event) => setModelOverride(event.target.value)}
                disabled={modelOptions.length === 0}
              >
                {effectiveModel && !modelOptions.includes(effectiveModel) && <option value={effectiveModel}>{effectiveModel}（已配置）</option>}
                {modelOptions.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </div>
          </div>
          {modeMeta.usesRefs && (
            <p className="pa-muse__hint">参考图会按当前顺序原样发送到 Muse 服务，请勿使用私密或未授权素材。</p>
          )}
          <div className="pa-muse__submit-row">
            <button type="button" className="pa-btn pa-btn--primary" onClick={() => void submit()} disabled={submitting || !selectedBackend}>
              {submitting ? <SpinnerGap aria-hidden="true" size={18} className="pa-muse__spin" /> : <PaperPlaneTilt aria-hidden="true" size={18} />}
              {submitting ? '任务进行中…' : '开始生成'}
            </button>
            {task && (task.status === 'queued' || task.status === 'running') && (
              <button type="button" className="pa-btn" onClick={() => void cancel()}>取消任务</button>
            )}
          </div>
          {submitError && (
            <p className="pa-muse__error" role="alert"><WarningCircle aria-hidden="true" size={16} /> {submitError}</p>
          )}
        </section>

        <section className="pa-muse__panel" aria-label="结果与任务状态">
          <h2 className="pa-muse__panel-title">结果与状态</h2>
          {!task && (
            <div className="pa-muse__idle">
              <CloudArrowUp aria-hidden="true" size={32} weight="duotone" />
              <p>提交后在这里查看进度与结果；任务在队列中异步执行，关闭页面也会继续。</p>
            </div>
          )}
          {task && (
            <div className="pa-muse__task">
              <div className="pa-muse__task-status" data-status={task.status}>
                <span className="pa-muse__task-dot" aria-hidden="true" />
                {TASK_STATUS_LABELS[task.status] ?? task.status}
                {task.status === 'queued' || task.status === 'running' ? <span className="pa-muse__task-eta">（轮询中）</span> : null}
              </div>
              {museProgress && (
                <p className="pa-muse__hint">
                  阶段：{PHASE_LABELS[String(museProgress.phase ?? '')] ?? '处理中'}
                  {typeof museProgress.elapsedMs === 'number' ? ` · 已耗时 ${formatDuration(museProgress.elapsedMs)}` : ''}
                </p>
              )}
              {task.status === 'running' && museProgress && typeof museProgress.elapsedMs === 'number' && museProgress.elapsedMs > 180_000 && (
                <p className="pa-muse__hint pa-muse__hint--warn" role="status">
                  已生成 {formatDuration(museProgress.elapsedMs)} 仍无结果。Muse 服务端兜底超时约 10 分钟，超时任务会判定失败；
                  超过 10 分钟未完成时建议取消，换个提示词或参数重试。
                </p>
              )}
              {countProgress && (
                <p className="pa-muse__hint">
                  完成 {String(countProgress.completed ?? 0)}/{String(countProgress.total ?? 1)}
                </p>
              )}
              {task.status === 'failed' && task.errorMessage && (
                <p className="pa-muse__error" role="alert"><WarningCircle aria-hidden="true" size={16} /> {task.errorMessage}</p>
              )}
              {task.status === 'cancelled' && (
                <p className="pa-muse__hint pa-muse__hint--warn">已取消本地等待。远端任务可能仍在生成，请注意额度；如已受理请到 Muse 服务侧核对。</p>
              )}
              {videoResultId && (
                <div className="pa-muse__result">
                  <video src={assetUrl(videoResultId)} controls preload="metadata" className="pa-muse__video" />
                  <div className="pa-muse__result-actions">
                    <a className="pa-btn" href={assetUrl(videoResultId)} download> <DownloadSimple aria-hidden="true" size={16} /> 下载视频</a>
                    <button type="button" className="pa-btn" onClick={() => { setTask(null); setSubmitError(null) }}><ArrowsClockwise aria-hidden="true" size={16} /> 重新生成</button>
                  </div>
                  <p className="pa-muse__hint">
                    成片已自动入库素材库
                    {videoMeta?.width ? ` · ${videoMeta.width}×${videoMeta.height}` : ''}
                    {videoMeta?.fps ? ` · ${videoMeta.fps} fps` : ''}
                    {typeof videoMeta?.durationSec === 'number' ? ` · 实际时长 ${Math.round(videoMeta.durationSec)} 秒` : ''}
                  </p>
                  {typeof videoMeta?.durationSec === 'number' && requestedDurationSec !== null && Math.round(videoMeta.durationSec) !== requestedDurationSec && (
                    <p className="pa-muse__hint pa-muse__hint--warn" role="status">
                      请求时长 {requestedDurationSec} 秒，实际成片 {Math.round(videoMeta.durationSec)} 秒。Muse 服务按其模型能力出片，时长参数仅供参考，以实际成片为准。
                    </p>
                  )}
                </div>
              )}
              {imageResults.length > 0 && (
                <div className="pa-muse__result">
                  <div className="pa-muse__result-grid">
                    {imageResults.map((image) => (
                      <figure key={image.id} className="pa-muse__result-item">
                        <img src={assetUrl(image.id)} alt={`生成结果 ${image.id}`} loading="lazy" />
                        <figcaption className="pa-muse__result-caption">
                          <span>{image.mimeType}</span>
                          <a className="pa-muse__icon-btn" href={assetUrl(image.id)} download aria-label="下载图片"><DownloadSimple aria-hidden="true" size={14} /></a>
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                  <div className="pa-muse__result-actions">
                    <button type="button" className="pa-btn" onClick={onOpenAssets}><FolderOpen aria-hidden="true" size={16} /> 去素材库</button>
                    <button type="button" className="pa-btn" onClick={() => { setTask(null); setSubmitError(null) }}><ArrowsClockwise aria-hidden="true" size={16} /> 重新生成</button>
                  </div>
                  <p className="pa-muse__hint">结果已自动入库素材库，可在其他工作台复用。</p>
                </div>
              )}
            </div>
          )}

          {chatEnabled && (
            <div className="pa-muse__chat">
              <h2 className="pa-muse__panel-title"><ChatCircleText aria-hidden="true" size={18} /> Muse 对话（纯文本）</h2>
              <div className="pa-muse__chat-log" aria-live="polite">
                {chatMessages.length === 0 && <p className="pa-muse__hint">与 Muse 助手纯文本对话，不会执行任何工具操作。</p>}
                {chatMessages.map((message, index) => (
                  <div key={index} className={`pa-muse__chat-msg pa-muse__chat-msg--${message.role}`}>
                    <span className="pa-muse__chat-role">{message.role === 'user' ? '我' : 'Muse'}</span>
                    <p>{message.content}</p>
                  </div>
                ))}
                {chatBusy && <p className="pa-muse__hint"><SpinnerGap aria-hidden="true" size={14} className="pa-muse__spin" /> Muse 正在回复…</p>}
              </div>
              {chatError && <p className="pa-muse__error" role="alert">{chatError}</p>}
              <div className="pa-muse__chat-input">
                <input
                  className="pa-input"
                  type="text"
                  placeholder="输入消息，回车发送"
                  value={chatInput}
                  maxLength={4000}
                  onChange={(event) => setChatInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) void sendChat()
                  }}
                />
                <button type="button" className="pa-btn pa-btn--primary" onClick={() => void sendChat()} disabled={chatBusy || !chatInput.trim()}>
                  <PaperPlaneTilt aria-hidden="true" size={16} />
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="pa-muse__panel pa-muse__history" aria-label="最近任务">
        <h2 className="pa-muse__panel-title">最近任务</h2>
        {history.length === 0 && <p className="pa-muse__hint">还没有 Muse 任务记录。提交一次生成后，这里会列出进度、结果与恢复入口。</p>}
        <ul className="pa-muse__history-list">
          {history.map((item) => {
            const itemImages = Array.isArray(item.result.images) ? (item.result.images as Array<{ id: string }>) : []
            const itemVideo = item.kind === 'video' && item.status === 'success' ? String(item.result.assetId ?? '') : ''
            return (
              <li key={item.id} className="pa-muse__history-item">
                <span className="pa-muse__task-status" data-status={item.status}>
                  <span className="pa-muse__task-dot" aria-hidden="true" />
                  {TASK_STATUS_LABELS[item.status] ?? item.status}
                </span>
                <span className="pa-muse__history-kind">{item.kind === 'video' ? '视频' : '图片'}</span>
                <span className="pa-muse__history-prompt" title={String(item.input.prompt ?? item.input.topic ?? '')}>{String(item.input.prompt ?? item.input.topic ?? '')}</span>
                {itemImages.length > 0 && (
                  <span className="pa-muse__history-thumbs">
                    {itemImages.slice(0, 4).map((image) => <img key={image.id} src={assetUrl(image.id)} alt="" loading="lazy" />)}
                  </span>
                )}
                {itemVideo && <span className="pa-muse__history-thumbs"><video src={assetUrl(itemVideo)} muted preload="metadata" /></span>}
                <span className="pa-muse__history-time">{formatTime(item.createdAt)}</span>
                <button type="button" className="pa-btn" onClick={() => reuseFromHistory(item)}><CaretRight aria-hidden="true" size={14} /> 复用</button>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

/** 从任务 origin.state 回填表单（恢复挂载用）。 */
function applyFormFromOrigin(
  task: TaskRecord,
  setters: {
    setMode: (value: MuseMode) => void
    setPrompt: (value: string) => void
    setAspect: (value: Aspect) => void
    setDurationSec: (value: number) => void
    setCount: (value: number) => void
    setModelOverride: (value: string) => void
    setRefs: (value: ReferenceItem[]) => void
    setBackendId: (value: string) => void
  },
) {
  const state = (storedTaskOrigin(task)?.state ?? {}) as Partial<MuseFormState>
  const validModes: MuseMode[] = ['text2img', 'img2img', 'text2video', 'img2video']
  if (validModes.includes(state.mode as MuseMode)) setters.setMode(state.mode as MuseMode)
  const prompt = String(state.prompt ?? task.input.prompt ?? task.input.topic ?? '')
  if (prompt) setters.setPrompt(prompt)
  if (state.aspect === '16:9' || state.aspect === '9:16' || state.aspect === '1:1') setters.setAspect(state.aspect)
  if (Number.isFinite(Number(state.durationSec)) && Number(state.durationSec) >= 1) setters.setDurationSec(Number(state.durationSec))
  if (Number.isFinite(Number(state.count)) && Number(state.count) >= 1) setters.setCount(Number(state.count))
  if (typeof state.model === 'string' && state.model) setters.setModelOverride(state.model)
  if (typeof state.backendId === 'string' && state.backendId) setters.setBackendId(state.backendId)
  const ids = Array.isArray(state.referenceAssetIds) ? state.referenceAssetIds.filter((item): item is string => typeof item === 'string') : []
  const names = Array.isArray(state.referenceNames) ? state.referenceNames.filter((item): item is string => typeof item === 'string') : []
  if (ids.length > 0) {
    setters.setRefs(ids.map((id, index) => ({
      assetId: id,
      name: names[index] ?? id,
      mimeType: 'image/png',
      sizeBytes: 0,
    })))
  }
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} 秒`
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return sameDay ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`
}
