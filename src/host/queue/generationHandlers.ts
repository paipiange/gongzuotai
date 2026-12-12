import { readFileSync } from 'node:fs'
import type { ProviderId } from '../imagegen/ImageGenService'
import type { ImageGenRequest } from '../imagegen/types'
import type { AssetRepository } from '../storage/assetRepository'
import type { SettingsRepository } from '../storage/SettingsRepository'
import type { TaskRecord } from '../storage/taskRepository'
import { generateText, generateTextDirect, type TextGenRequest } from '../textgen/textGenService'
import { providerRouteOf, type LlmService } from '../textgen/types'
import { generateVideo, type VideoEngine, type VideoGenRequest } from '../videogen/videoGenService'
import { QueueTaskError, type GenerationQueue } from './GenerationQueue'
import { SerialGate } from './SerialGate'
import { isLocalHttpUrl } from '../storybook/StorybookNarrationService'
import { storybookQueueError, type StorybookService } from '../storybook/StorybookService'
import type { ComicGenService } from '../comicgen/ComicGenService'
import type { GzhPipelineService } from '../gzh/GzhPipelineService'
import type { MuseTaskService } from '../muse/MuseTaskService'
import { normalizeMuseBaseUrl } from '../muse/types'
import { aspectRatioFromRequest } from '../muse/MuseImageProvider'

export interface QueuedImageRequest extends Omit<ImageGenRequest, 'image' | 'images'> {
  referenceAssetIds?: string[]
}

export interface ImageQueuePayload {
  provider?: ProviderId
  backendId?: string
  requests: QueuedImageRequest[]
  sourceCreationId?: string | null
}

export interface TextQueuePayload {
  request: TextGenRequest
  backendId?: string
  /** 参考图 asset id 列表（由路由层把 dataURL 转存为 asset）。 */
  referenceImages?: string[]
}

export interface VideoQueuePayload {
  request: Omit<VideoGenRequest, 'provider' | 'model' | 'comfyui'> & {
    provider?: string
    model?: string
    engine?: VideoEngine
  }
  backendId?: string
  /** Muse 图生视频参考素材（asset id 列表，P0 仅图片）。 */
  referenceAssetIds?: string[]
  sourceCreationId?: string | null
}

export interface GenerationHandlerDeps {
  assets: AssetRepository
  settings: SettingsRepository
  buildImageGen: () => {
    generate: (provider: ProviderId, request: ImageGenRequest, signal?: AbortSignal) => Promise<Array<{ data: Buffer; mimeType: string }>>
    generateByBackend: (backendId: string, request: ImageGenRequest, signal?: AbortSignal) => Promise<Array<{ data: Buffer; mimeType: string }>>
  }
  llm?: LlmService
  storybooks?: StorybookService
  comics?: ComicGenService
  gzh?: GzhPipelineService
  /** Muse2API 远程任务编排（检查点/幂等/并发）。 */
  muse?: MuseTaskService
}

export function registerGenerationHandlers(queue: GenerationQueue, deps: GenerationHandlerDeps): GenerationQueue {
  const localImageGate = new SerialGate()

  const isLocalImageBackend = (backendId?: string, provider?: ProviderId): boolean => {
    if (backendId) {
      const b = deps.settings.listBackends().find((item) => item.id === backendId)
      if (!b) return false
      if (b.kind === 'comfyui') return true
      if (b.kind === 'llm-image' && b.llm?.baseUrl) return isLocalHttpUrl(b.llm.baseUrl)
      return false
    }
    return provider === 'comfyui'
  }

  queue.register('image', async (task, context) => {
    const isStorybook = task.queuePayload?.mode === 'storybook-image'
    try {
    const storybook = isStorybook ? deps.storybooks?.validateImageTask(task) : undefined
    if (isStorybook && !storybook) throw new QueueTaskError('童话书服务不可用', 'storybook_unavailable', false)
    const payload = task.queuePayload as unknown as ImageQueuePayload
    if (!payload || !Array.isArray(payload.requests) || payload.requests.length === 0) {
      throw new Error('图片队列任务缺少生成请求')
    }
    const startedAt = Date.now()
    const imageGen = deps.buildImageGen()
    const backend = payload.backendId ? deps.settings.listBackends().find((item) => item.id === payload.backendId) : undefined
    const saved: Array<{ id: string; mimeType: string; sizeBytes: number }> = []
    for (let index = 0; index < payload.requests.length; index++) {
      if (context.signal.aborted) throw new Error('已取消生成')
      const queuedRequest = payload.requests[index]
      const referenceDataUrls = (queuedRequest.referenceAssetIds ?? [])
        .map((id) => assetToDataUrl(deps.assets, id, storybook?.bookId))
        .filter((value): value is string => Boolean(value))
      if (storybook?.referenceRequired && referenceDataUrls.length !== 1) throw new QueueTaskError('必需参考图不可读，不会退化为纯文生图', 'storybook_reference_missing', false)
      if (backend?.kind === 'muse2api') {
        if (isStorybook && !storybook?.remoteConsent) throw new QueueTaskError('童话书私有素材发送到 Muse 远程服务需在作品中明确授权，请改用本地生图后端或先完成远程授权', 'storybook_remote_refused', false)
        if (!deps.muse) throw new QueueTaskError('Muse 任务服务不可用', 'muse_unavailable', false)
        const itemResult = await deps.muse.runImageItem({
          localTaskId: task.id,
          index,
          backendId: payload.backendId as string,
          prompt: queuedRequest.prompt,
          size: aspectRatioFromRequest(queuedRequest),
          model: queuedRequest.model,
          referenceDataUrls,
          sourceCreationId: payload.sourceCreationId ?? null,
          signal: context.signal,
          onPhase: (phase, remoteStatus, elapsedMs) => {
            context.updateProgress({
              muse: { itemKey: `image:${index}`, phase, remoteStatus, elapsedMs },
              progress: { completed: index, total: payload.requests.length, paused: false },
              elapsedMs: Date.now() - startedAt,
            })
          },
        })
        saved.push(...itemResult.assets)
        context.updateProgress({
          progress: { completed: index + 1, total: payload.requests.length, paused: false },
          count: saved.length,
          images: saved,
          elapsedMs: Date.now() - startedAt,
        })
        continue
      }
      const request: ImageGenRequest = {
        ...queuedRequest,
        ...(storybook ? { queueManagedRetry: true } : {}),
        referenceAssetIds: undefined,
        ...(referenceDataUrls.length === 1 ? { image: referenceDataUrls[0] } : {}),
        ...(referenceDataUrls.length > 0 ? { images: referenceDataUrls } : {}),
      } as ImageGenRequest
      const runImageCall = () => (payload.backendId
        ? imageGen.generateByBackend(payload.backendId, request, context.signal)
        : imageGen.generate(payload.provider ?? 'llm', request, context.signal))
      const generated = isLocalImageBackend(payload.backendId, payload.provider)
        ? await localImageGate.run(runImageCall, context.signal)
        : await runImageCall()
      context.signal.throwIfAborted()
      if (storybook && generated.length !== 1) throw new QueueTaskError('每页必须返回且仅返回一张真实插画', 'storybook_image_count', false)
      for (const image of generated) {
        const asset = deps.assets.save({
          kind: 'image',
          name: `generated-${payload.backendId ?? payload.provider ?? 'image'}.png`,
          mimeType: image.mimeType,
          data: image.data,
          sourceCreationId: payload.sourceCreationId ?? null,
          ...(storybook ? { privateBookId: storybook.bookId, privatePurpose: storybook.privatePurpose } : {}),
        })
        saved.push({ id: asset.id, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes })
      }
      context.updateProgress({
        progress: { completed: index + 1, total: payload.requests.length, paused: false },
        count: saved.length,
        images: saved,
        elapsedMs: Date.now() - startedAt,
      })
    }
    return {
      count: saved.length,
      requestedCount: payload.requests.length,
      images: saved,
      elapsedMs: Date.now() - startedAt,
      ...(storybook?.referenceRequired ? { referenceVerified: storybook.configKey } : {}),
    }
    } catch (error) {
      if (isStorybook) throw storybookQueueError(error)
      throw error
    }
  })

  queue.register('text', async (task, context) => {
    if (task.queuePayload?.mode === 'storybook-plan') {
      if (!deps.storybooks) throw new QueueTaskError('童话书服务不可用', 'storybook_unavailable', false)
      return deps.storybooks.executePlan(task, context)
    }
    if (task.queuePayload?.mode === 'storybook-translation') {
      if (!deps.storybooks) throw new QueueTaskError('童话书服务不可用', 'storybook_unavailable', false)
      return deps.storybooks.executeTranslation(task, context)
    }
    const payload = task.queuePayload as unknown as TextQueuePayload
    if (!payload?.request?.topic) throw new Error('文字队列任务缺少主题')
    const startedAt = Date.now()
    const request = { ...payload.request }
    let bufferedText = ''
    let lastProgressAt = 0
    const onDelta = (delta: string) => {
      bufferedText += delta
      const now = Date.now()
      if (now - lastProgressAt >= 200) {
        lastProgressAt = now
        context.updateProgress({ text: bufferedText, elapsedMs: now - startedAt })
      }
    }

    const backend = payload.backendId
      ? deps.settings.listBackendsWithSecrets().find((item) => item.id === payload.backendId && (item.kind === 'llm-text' || item.kind === 'muse2api'))
      : undefined
    const isMuse = backend?.kind === 'muse2api'
    let direct = backend?.text?.baseUrl?.trim() ?? ''
    if (isMuse) {
      try { direct = normalizeMuseBaseUrl(backend?.muse?.baseUrl ?? '') } catch { direct = '' }
    }
    const selectedModel = request.model?.trim() || (isMuse ? backend?.muse?.chatModel?.trim() : backend?.text?.model?.trim()) || ''
    // 参考图 asset id → data URL（仅直连多模态后端真正发送；Muse 聊天无视觉能力，直接丢弃）。
    const imageDataUrls = (payload.referenceImages ?? [])
      .map((id) => assetToDataUrl(deps.assets, id))
      .filter((value): value is string => Boolean(value))
    if (isMuse) request.images = undefined
    if (imageDataUrls.length && !isMuse) request.images = imageDataUrls
    if (direct) {
      if (!selectedModel) throw new Error('直连文字后端缺少模型名')
      const result = await generateTextDirect(
        { baseUrl: direct, apiKey: (isMuse ? backend?.muse?.apiKey : backend?.text?.apiKey) ?? '', model: selectedModel },
        { ...request, model: selectedModel },
        { signal: context.signal, onDelta },
      )
      return { ...result, elapsedMs: Date.now() - startedAt }
    }

    if (!deps.llm?.prepareCall) throw new Error('Harness 文本模型服务未就绪，请先在 Harness 中配置模型')
    const defaults = deps.settings.getTextGenConfig()
    let provider = request.provider?.trim() || backend?.text?.provider?.trim() || defaults.provider
    let model = selectedModel || defaults.model
    if (typeof deps.llm.listProviders === 'function') {
      const available = deps.llm.listProviders().map((item) => providerRouteOf(item)).filter(Boolean)
      if (!available.includes(provider)) {
        provider = available[0] ?? provider
        model = model || defaults.model
      }
    }
    if (!provider) throw new Error('Harness 尚未配置任何可用的文本模型 Provider')
    const result = await generateText(deps.llm, { ...request, provider, model }, { signal: context.signal, onDelta })
    return { ...result, elapsedMs: Date.now() - startedAt }
  })

  queue.register('video', async (task, context) => {
    const payload = task.queuePayload as unknown as VideoQueuePayload
    if (!payload?.request?.topic?.trim()) throw new Error('视频队列任务缺少主题')
    const startedAt = Date.now()
    const defaults = deps.settings.getTextGenConfig()
    // Explicit dispatch: absent engine keeps the historical default 'llm';
    // remotion/muse2api must never be misrouted through the LLM path.
    const engine: VideoEngine = payload.request.engine === 'comfyui'
      ? 'comfyui'
      : payload.request.engine === 'remotion'
        ? 'remotion'
        : payload.request.engine === 'muse2api'
          ? 'muse2api'
          : 'llm'
    if (engine === 'muse2api') {
      if (!payload.backendId) throw new QueueTaskError('Muse 视频缺少后端配置', 'muse_backend_missing', false)
      if (!deps.muse) throw new QueueTaskError('Muse 任务服务不可用', 'muse_unavailable', false)
      const referenceAssetIds = (payload.referenceAssetIds ?? []).slice(0, 10)
      const referenceDataUrls = referenceAssetIds
        .map((id) => assetToDataUrl(deps.assets, id))
        .filter((value): value is string => Boolean(value))
      if (referenceAssetIds.length > 0 && referenceDataUrls.length === 0) {
        throw new QueueTaskError('Muse 视频的参考图片不可读，请重新选择素材', 'muse_reference_missing', false)
      }
      const durationSec = Math.max(1, Math.min(120, Math.round(Number(payload.request.durationSec) || 5)))
      const result = await deps.muse.runVideoItem({
        localTaskId: task.id,
        backendId: payload.backendId,
        prompt: payload.request.topic,
        durationSec,
        size: payload.request.aspectRatio,
        model: payload.request.model || undefined,
        referenceDataUrls,
        sourceCreationId: payload.sourceCreationId ?? null,
        signal: context.signal,
        onPhase: (phase, remoteStatus, elapsedMs) => {
          context.updateProgress({
            muse: { itemKey: 'video:0', phase, remoteStatus, elapsedMs },
            elapsedMs: Date.now() - startedAt,
          })
        },
      })
      return {
        assetId: result.assetId,
        width: result.width,
        height: result.height,
        fps: result.fps,
        durationSec: result.durationSec,
        elapsedMs: Date.now() - startedAt,
      }
    }
    let provider = payload.request.provider?.trim() || defaults.provider
    let model = payload.request.model?.trim() || defaults.model
    if (engine === 'llm') {
      if (!deps.llm?.prepareCall) throw new Error('Harness 文本模型服务未就绪，请先在 Harness 中配置模型')
      if (typeof deps.llm.listProviders === 'function') {
        const available = deps.llm.listProviders().map((item) => providerRouteOf(item)).filter(Boolean)
        if (!available.includes(provider)) provider = available[0] ?? provider
      }
    }
    const comfyui = engine === 'comfyui'
      ? deps.settings.listBackendsWithSecrets().find((item) => item.kind === 'comfyui' && (!payload.backendId || item.id === payload.backendId))?.comfyui
        ?? deps.settings.getComfyUiConfig()
        ?? undefined
      : undefined
    if (engine === 'comfyui' && !comfyui?.server) throw new Error('未找到已配置的 ComfyUI 后端')

    const result = await generateVideo(
      deps.llm,
      { ...payload.request, provider, model, engine, comfyui },
      {
        signal: context.signal,
        onProgress: (progress) => context.updateProgress({ progress, elapsedMs: Date.now() - startedAt }),
      },
    )
    const asset = deps.assets.save({
      kind: 'file',
      name: `video-${Date.now()}.mp4`,
      mimeType: 'video/mp4',
      data: result.mp4,
      width: result.width,
      height: result.height,
      sourceCreationId: payload.sourceCreationId ?? null,
    })
    return {
      assetId: asset.id,
      width: result.width,
      height: result.height,
      fps: result.fps,
      totalFrames: result.totalFrames,
      usedFallback: result.usedFallback,
      rounds: result.rounds,
      elapsedMs: Date.now() - startedAt,
    }
  })

  queue.register('audio', async (task, context) => {
    if (task.queuePayload?.mode === 'storybook-narration') {
      if (!deps.storybooks) throw new QueueTaskError('童话书服务不可用', 'storybook_unavailable', false)
      return deps.storybooks.executeNarration(task, context)
    }
    throw new QueueTaskError('不支持的语音任务类型', 'audio_unsupported', false)
  })

  queue.register('comic', async (task, context) => {
    if (!deps.comics) throw new QueueTaskError('手绘漫画服务不可用', 'comic_unavailable', false)
    return deps.comics.executeTask(task, context)
  })

  queue.register('gzh', async (task, context) => {
    if (!deps.gzh) throw new QueueTaskError('公众号创作工坊服务不可用', 'gzh_unavailable', false)
    return deps.gzh.executeTask(task, context)
  })

  return queue
}

function assetToDataUrl(assets: AssetRepository, id: string, privateBookId?: string): string | null {
  const asset = assets.getById(id)
  if (!asset || asset.kind !== 'image' || asset.deletedAt || (asset.privateBookId && asset.privateBookId !== privateBookId)) return null
  try {
    return `data:${asset.mimeType};base64,${readFileSync(assets.resolveAbsolutePath(asset)).toString('base64')}`
  } catch {
    return null
  }
}
