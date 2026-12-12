/**
 * MuseImageProvider: direct (non-queue) Muse2API image generation behind the
 * existing ImageGenProvider contract. The direct path has no persistent local
 * task id, so it uses a temporary request context with NO crash recovery —
 * queue work must go through MuseTaskService, which owns the checkpoints.
 */

import { createHash } from 'node:crypto'
import type { GeneratedImage, ImageGenProvider, ImageGenRequest } from '../imagegen/types'
import { MuseApiClient } from './MuseApiClient'
import { MuseMediaService, validateMuseImageBuffer } from './MuseMediaService'
import { pollRemoteTask } from './polling'
import { MuseApiError, type ResolvedMuseConfig } from './types'

const DIRECT_MAX_COUNT = 4

export class MuseImageProvider implements ImageGenProvider {
  readonly id: string
  private readonly config: ResolvedMuseConfig
  private readonly client: MuseApiClient
  private readonly media: MuseMediaService

  constructor(config: ResolvedMuseConfig) {
    this.config = config
    this.id = `muse2api:${config.backendId}`
    this.client = new MuseApiClient({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      requestTimeoutMs: config.requestTimeoutMs,
    })
    this.media = new MuseMediaService(this.client)
  }

  async generate(request: ImageGenRequest, signal?: AbortSignal): Promise<GeneratedImage[]> {
    if (!this.config.capabilities.image) {
      throw new MuseApiError('该 Muse 后端未启用图片生成能力', undefined, false, 0, 'muse_capability')
    }
    const model = request.model?.trim() || this.config.imageModel
    if (!model) throw new MuseApiError('该 Muse 后端未配置图片模型', undefined, false, 0, 'muse_model_missing')
    const size = aspectRatioFromRequest(request)
    // Multiple references keep their original order and content; never compose
    // or scale them (the generic dual-image composition does not apply to Muse).
    const references = request.images?.length ? request.images : request.image ? [request.image] : []
    const count = Math.max(1, Math.min(DIRECT_MAX_COUNT, Math.trunc(request.count ?? 1)))
    const results: GeneratedImage[] = []
    for (let index = 0; index < count; index++) {
      signal?.throwIfAborted()
      const idempotencyKey = directImageIdempotencyKey(this.config.backendId, model, request.prompt, size, references, index)
      const { id } = await this.client.submitImage(
        { model, prompt: request.prompt, size, images: references, responseFormat: 'url', idempotencyKey },
        signal,
      )
      const view = await pollRemoteTask({
        client: this.client,
        kind: 'image',
        taskId: id,
        deadlineMs: this.config.imageDeadlineMs,
        signal,
      })
      for (const entry of view.data ?? []) {
        const meta = { backendId: this.config.backendId, model, remoteTaskId: id }
        if (entry.b64_json) {
          const data = Buffer.from(entry.b64_json, 'base64')
          results.push({ data, mimeType: validateMuseImageBuffer(data), meta })
        } else if (entry.url) {
          const { data, mimeType } = await this.media.downloadImageResult(entry.url, signal)
          results.push({ data, mimeType, meta })
        }
      }
    }
    if (results.length === 0) {
      throw new MuseApiError('Muse 图片任务完成但没有返回可用图片', undefined, false, 0, 'muse_result_missing')
    }
    return results
  }
}

/** Reduce pixel dimensions to an aspect-ratio string ("16:9"); undefined when unknown or absurd. */
export function aspectRatioFromRequest(request: { width?: number; height?: number; size?: number }): string | undefined {
  const width = Math.trunc(request.width ?? (request.size ? request.size : 0))
  const height = Math.trunc(request.height ?? (request.size ? request.size : 0))
  if (width <= 0 || height <= 0) return undefined
  const divisor = gcd(width, height)
  const w = width / divisor
  const h = height / divisor
  if (w > 1000 || h > 1000) return undefined
  return `${w}:${h}`
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** Stable idempotency key for direct calls: same request → same key. */
export function directImageIdempotencyKey(
  backendId: string,
  model: string,
  prompt: string,
  size: string | undefined,
  references: string[],
  index: number,
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([backendId, model, prompt, size ?? null, references.map((ref) => createHash('sha256').update(ref).digest('hex'))]))
    .digest('hex')
    .slice(0, 16)
  return `paipiange:direct:image:${digest}:${index}:v1`
}
