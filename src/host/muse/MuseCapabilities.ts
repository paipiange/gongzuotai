/**
 * MuseCapabilities: probe the configured service via GET /v1/models and map the
 * returned model ids onto image/video/chat buckets. Discovery only — never
 * submits a generation, so testing a connection never costs generation quota.
 */

import { MuseApiClient } from './MuseApiClient'
import { MuseApiError } from './types'

export interface MuseCapabilityView {
  ok: boolean
  message: string
  latencyMs?: number
  models: string[]
  imageModels: string[]
  videoModels: string[]
  chatModels: string[]
  /** Recommended defaults derived from the live model list (or config fallback). */
  suggestedImageModel?: string
  suggestedVideoModel?: string
  suggestedChatModel?: string
}

const VIDEO_HINTS = ['video', 'sora', 'kling', 'veo', 'runway', 'muse-video', 'vidu', 'pika']
const CHAT_HINTS = ['chat', 'gpt', 'text', 'completions']
const IMAGE_HINTS = ['image', 'img', 'muse-image', 'flux', 'sd', 'dall', 'picture']

/**
 * List models and bucket them by id hints. The buckets are hints, not proof of
 * capability — callers must still respect the user's configured capability
 * switches before exposing any generation entry.
 */
export async function probeMuseCapabilities(
  client: MuseApiClient,
  signal?: AbortSignal,
): Promise<MuseCapabilityView> {
  const startedAt = Date.now()
  try {
    const models = await client.listModels(signal)
    const ids = models.map((m) => m.id)
    const imageModels = ids.filter((id) => IMAGE_HINTS.some((hint) => id.toLowerCase().includes(hint)))
    const videoModels = ids.filter((id) => VIDEO_HINTS.some((hint) => id.toLowerCase().includes(hint)))
    const chatModels = ids.filter((id) => CHAT_HINTS.some((hint) => id.toLowerCase().includes(hint)))
    return {
      ok: true,
      message: `Muse2API 服务连接正常，发现 ${ids.length} 个模型`,
      latencyMs: Date.now() - startedAt,
      models: ids,
      imageModels,
      videoModels,
      chatModels,
      suggestedImageModel: imageModels.find((id) => id === 'muse-image') ?? imageModels[0],
      suggestedVideoModel: videoModels[0],
      suggestedChatModel: chatModels[0],
    }
  } catch (cause) {
    const latencyMs = Date.now() - startedAt
    const message = cause instanceof MuseApiError
      ? cause.message
      : cause instanceof Error && cause.name === 'TimeoutError'
        ? 'Muse2API 连接超时'
        : `无法连接 Muse2API：${cause instanceof Error ? cause.message : String(cause)}`
    return {
      ok: false,
      message,
      latencyMs,
      models: [],
      imageModels: [],
      videoModels: [],
      chatModels: [],
    }
  }
}
