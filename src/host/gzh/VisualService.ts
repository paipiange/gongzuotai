import { readFileSync } from 'node:fs'
import type { ImageGenService } from '../imagegen/ImageGenService'
import type { GeneratedImage, ImageGenRequest } from '../imagegen/types'
import type { Backend } from '../imagegen/types'
import { SerialGate } from '../queue/SerialGate'
import type { AssetRecord, AssetRepository } from '../storage/assetRepository'
import type { SettingsRepository } from '../storage/SettingsRepository'
import { resolvePrivatePath, type StoragePaths } from '../storage/paths'
import { compressImageFileForWechatJpeg, WECHAT_SAFE_IMAGE_BYTES } from '../publish/wechatImageCompress'
import { GzhError } from './types'

export { WECHAT_SAFE_IMAGE_BYTES }

/**
 * 公众号配图生成：复用工作台生图引擎（多后端列表 / 模型组），
 * ComfyUI 类后端走本地串行闸防显存并发；结果统一落素材库并打 gzh 标签。
 */

export interface GzhVisualServiceDeps {
  settings: SettingsRepository
  assets: AssetRepository
  buildImageGen: () => ImageGenService
  paths: StoragePaths
}

export interface GzhFigureInput {
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  seed?: number
  /** 后端 id（留空自动选择首个可用生图后端）。 */
  backendId?: string
  model?: string
  name: string
  signal?: AbortSignal
}

/** 微信首图封面标准尺寸（2.35:1）。 */
export const GZH_COVER_WIDTH = 900
export const GZH_COVER_HEIGHT = 383

export class GzhVisualService {
  /** ComfyUI 类本地后端单卡串行（与漫画工作台同策略）。 */
  private readonly localGate = new SerialGate()

  constructor(private readonly deps: GzhVisualServiceDeps) {}

  listImageBackends(): Array<{ id: string; name: string; kind: string }> {
    const list = this.deps.settings.listBackends().filter(
      (b) => b.kind === 'llm-image' || b.kind === 'comfyui' || (b.kind === 'muse2api' && b.muse?.capabilities.image !== false),
    )
    const entries = list.map((b) => ({ id: b.id, name: b.name, kind: b.kind }))
    if (this.deps.settings.getLlmImageConfig()) {
      entries.unshift({ id: '', name: '默认 LLM 生图', kind: 'llm-image' })
    }
    if (this.deps.settings.getComfyUiConfig()) {
      entries.push({ id: '', name: '默认 ComfyUI 生图', kind: 'comfyui' })
    }
    return entries
  }

  resolveBackend(backendId?: string): { mode: 'backend' | 'llm' | 'comfyui'; id: string; kind: string } | null {
    if (backendId) {
      const backend = this.deps.settings.listBackends().find((b) => b.id === backendId)
      const validKind = backend && (backend.kind === 'llm-image' || backend.kind === 'comfyui' || (backend.kind === 'muse2api' && backend.muse?.capabilities.image !== false))
      if (!validKind) {
        throw new GzhError('IMAGE_BACKEND_UNKNOWN', `生图后端不存在或类型不符: ${backendId}`, 400)
      }
      return { mode: 'backend', id: backend.id, kind: backend.kind }
    }
    const backends = this.deps.settings.listBackends()
    const online = backends.find((b) => b.kind === 'llm-image')
    if (online) return { mode: 'backend', id: online.id, kind: 'llm-image' }
    if (this.deps.settings.getLlmImageConfig()) return { mode: 'llm', id: 'llm', kind: 'llm-image' }
    const comfy = backends.find((b) => b.kind === 'comfyui')
    if (comfy) return { mode: 'backend', id: comfy.id, kind: 'comfyui' }
    if (this.deps.settings.getComfyUiConfig()) return { mode: 'comfyui', id: 'comfyui', kind: 'comfyui' }
    return null
  }

  async generateFigure(input: GzhFigureInput): Promise<AssetRecord> {
    const resolved = this.resolveBackend(input.backendId)
    if (!resolved) throw new GzhError('IMAGE_NOT_CONFIGURED', '尚未配置任何生图后端，请先在设置中添加', 400)
    const isLocal = resolved.kind === 'comfyui'

    const request: ImageGenRequest = {
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      count: 1,
      width: input.width,
      height: input.height,
      seed: input.seed,
      model: input.model,
      queueManagedRetry: true,
    }
    const runOne = async (): Promise<GeneratedImage[]> => {
      if (resolved.mode === 'backend') {
        return this.deps.buildImageGen().generateByBackend(resolved.id, request, input.signal)
      }
      return this.deps.buildImageGen().generate(resolved.mode === 'llm' ? 'llm' : 'comfyui', request, input.signal)
    }
    const results = isLocal ? await this.localGate.run(runOne, input.signal) : await runOne()
    const image = results[0]
    if (!image) throw new GzhError('IMAGE_FAILED', '生图后端未返回图片', 502)
    return this.saveAsset(input.name, image)
  }

  /** 微信首图封面（900×383，2.35:1）。 */
  async generateCover(input: { prompt: string; negativePrompt?: string; backendId?: string; model?: string; signal?: AbortSignal }): Promise<AssetRecord> {
    return this.generateFigure({
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      width: GZH_COVER_WIDTH,
      height: GZH_COVER_HEIGHT,
      backendId: input.backendId,
      model: input.model,
      name: '公众号封面',
      signal: input.signal,
    })
  }

  private saveAsset(name: string, image: GeneratedImage): AssetRecord {
    return this.deps.assets.save({
      kind: 'image',
      name,
      mimeType: image.mimeType,
      data: image.data,
      tags: ['gzh', 'illustration'],
    })
  }

  /**
   * 把素材图转换为 <= 1.85MB 的 JPEG dataURL（公众号 thumb 封面强制 JPEG 且 <= 2MB）。
   */
  async convertAssetToJpegDataUrl(asset: AssetRecord, signal?: AbortSignal): Promise<string> {
    const absPath = this.deps.assets.resolveAbsolutePath(asset)
    const raw = readFileSync(absPath)
    if (asset.mimeType === 'image/jpeg' && raw.byteLength <= WECHAT_SAFE_IMAGE_BYTES) {
      return `data:image/jpeg;base64,${raw.toString('base64')}`
    }
    try {
      const compressed = await compressImageFileForWechatJpeg(absPath, {
        cropCover: true,
        coverWidth: GZH_COVER_WIDTH,
        coverHeight: GZH_COVER_HEIGHT,
        tempDir: resolvePrivatePath(this.deps.paths.root, 'media/uploads'),
        signal,
      })
      return `data:image/jpeg;base64,${compressed.toString('base64')}`
    } catch (cause) {
      throw new GzhError(cause instanceof Error ? cause.message : '封面自动压缩失败', 'PUBLISH_UNCERTAIN', 400)
    }
  }

  /**
   * 准备正文配图 / 小绿书卡片的微信上传 dataURL：
   * - <= 1.85MB 且为 JPEG/PNG 时原样返回，零额外损耗；
   * - 超过 1.85MB（或 WebP 等非常规格式）时自动渐进压缩缩放为 <= 1.85MB JPEG，避免触发微信 2MB 限制。
   */
  async prepareImageForWechatDataUrl(asset: AssetRecord, signal?: AbortSignal): Promise<string> {
    const absPath = this.deps.assets.resolveAbsolutePath(asset)
    const raw = readFileSync(absPath)
    if (raw.byteLength <= WECHAT_SAFE_IMAGE_BYTES && /^image\/(?:jpeg|png)$/i.test(asset.mimeType)) {
      return `data:${asset.mimeType};base64,${raw.toString('base64')}`
    }
    try {
      const compressed = await compressImageFileForWechatJpeg(absPath, {
        cropCover: false,
        tempDir: resolvePrivatePath(this.deps.paths.root, 'media/uploads'),
        signal,
      })
      return `data:image/jpeg;base64,${compressed.toString('base64')}`
    } catch (cause) {
      throw new GzhError(cause instanceof Error ? cause.message : '配图自动压缩失败', 'PUBLISH_UNCERTAIN', 400)
    }
  }

  /** 后端列表投影（供 capabilities 使用，含默认条目）。 */
  static describeBackends(list: Backend[]): Array<{ id: string; name: string; kind: string }> {
    return list
      .filter((b) => b.kind === 'llm-image' || b.kind === 'comfyui' || (b.kind === 'muse2api' && b.muse?.capabilities.image !== false))
      .map((b) => ({ id: b.id, name: b.name, kind: b.kind }))
  }
}
