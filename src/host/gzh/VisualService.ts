import { spawn } from 'node:child_process'
import { readFileSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { ImageGenService } from '../imagegen/ImageGenService'
import type { GeneratedImage, ImageGenRequest } from '../imagegen/types'
import type { Backend } from '../imagegen/types'
import { SerialGate } from '../queue/SerialGate'
import type { AssetRecord, AssetRepository } from '../storage/assetRepository'
import type { SettingsRepository } from '../storage/SettingsRepository'
import { findFfmpeg } from '../videogen/encoder'
import { resolvePrivatePath, type StoragePaths } from '../storage/paths'
import { GzhError } from './types'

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
    const list = this.deps.settings.listBackends().filter((b) => b.kind === 'llm-image' || b.kind === 'comfyui')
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
      if (!backend || (backend.kind !== 'llm-image' && backend.kind !== 'comfyui')) {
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
   * 把素材图转换为 JPEG dataURL（公众号 thumb 封面强制 JPEG）。
   * 复用本机 ffmpeg（工作台视频路线已有依赖），失败时给出可读错误。
   */
  async convertAssetToJpegDataUrl(asset: AssetRecord, signal?: AbortSignal): Promise<string> {
    if (asset.mimeType === 'image/jpeg') {
      const bytes = readFileSync(this.deps.assets.resolveAbsolutePath(asset))
      return `data:image/jpeg;base64,${bytes.toString('base64')}`
    }
    let ffmpegPath: string
    try {
      ffmpegPath = findFfmpeg().ffmpeg
    } catch {
      throw new GzhError('封面不是 JPEG，且本机未找到 ffmpeg 用于转换。请改用 JPEG 封面或安装 ffmpeg（工作台视频功能同依赖）', 'PUBLISH_UNCERTAIN', 400)
    }
    const outPath = resolvePrivatePath(this.deps.paths.root, `media/uploads/.gzh-cover-${randomUUID()}.jpg`)
    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(ffmpegPath, [
          '-y', '-i', this.deps.assets.resolveAbsolutePath(asset),
          '-vf', `scale=${GZH_COVER_WIDTH}:${GZH_COVER_HEIGHT}:force_original_aspect_ratio=increase,crop=${GZH_COVER_WIDTH}:${GZH_COVER_HEIGHT}`,
          '-q:v', '2',
          outPath,
        ], { stdio: ['ignore', 'ignore', 'pipe'] })
        let stderr = ''
        proc.stderr.on('data', (chunk: Buffer) => {
          stderr = (stderr + String(chunk)).slice(-4000)
        })
        const onAbort = () => proc.kill()
        signal?.addEventListener('abort', onAbort, { once: true })
        proc.on('error', (cause) => {
          signal?.removeEventListener('abort', onAbort)
          reject(cause)
        })
        proc.on('close', (code) => {
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted) reject(new Error('已取消'))
          else if (code === 0) resolve()
          else reject(new Error(`ffmpeg 封面转换失败：${stderr.slice(-300)}`))
        })
      })
      const bytes = readFileSync(outPath)
      return `data:image/jpeg;base64,${bytes.toString('base64')}`
    } finally {
      try { unlinkSync(outPath) } catch { /* 临时文件已不存在 */ }
    }
  }

  /** 后端列表投影（供 capabilities 使用，含默认条目）。 */
  static describeBackends(list: Backend[]): Array<{ id: string; name: string; kind: string }> {
    return list
      .filter((b) => b.kind === 'llm-image' || b.kind === 'comfyui')
      .map((b) => ({ id: b.id, name: b.name, kind: b.kind }))
  }
}
