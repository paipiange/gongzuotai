/**
 * Muse2API Host API routes and shared helpers. Only the backend id is accepted
 * here — never a raw remote URL or API key (backend create/edit is the sole
 * place credentials enter). Responses are redacted capability views.
 */

import type { MuseBackendConfig } from '../../imagegen/types'
import { MuseApiClient } from '../../muse/MuseApiClient'
import { probeMuseCapabilities, type MuseCapabilityView } from '../../muse/MuseCapabilities'
import { MuseApiError, normalizeMuseBaseUrl, resolveMuseConfig } from '../../muse/types'
import { error, json as rawJson, type ApiDeps, type RegisterRoute } from './shared'

export interface MuseBackendInput {
  baseUrl?: string
  apiKey?: string
  imageModel?: string
  videoModel?: string
  chatModel?: string
  capabilities?: { image?: boolean; video?: boolean; chat?: boolean }
  concurrency?: number
  requestTimeoutMs?: number
  imageDeadlineMs?: number
  videoDeadlineMs?: number
}

/** Validate and normalize a muse backend block from a CRUD request body. Throws with a user-facing message. */
export function museBackendFromInput(input: MuseBackendInput): MuseBackendConfig {
  const baseUrl = normalizeMuseBaseUrl(input.baseUrl ?? '')
  const capabilities = {
    image: input.capabilities?.image !== false,
    video: input.capabilities?.video === true,
    chat: input.capabilities?.chat === true,
  }
  if (!capabilities.image && !capabilities.video && !capabilities.chat) {
    throw new Error('Muse2API 后端至少需要启用一种能力（图片/视频/对话）')
  }
  const config: MuseBackendConfig = {
    baseUrl,
    ...(input.apiKey?.trim() ? { apiKey: input.apiKey.trim() } : {}),
    ...(input.imageModel?.trim() ? { imageModel: input.imageModel.trim() } : {}),
    ...(input.videoModel?.trim() ? { videoModel: input.videoModel.trim() } : {}),
    ...(input.chatModel?.trim() ? { chatModel: input.chatModel.trim() } : {}),
    capabilities,
    concurrency: input.concurrency ?? 1,
    requestTimeoutMs: input.requestTimeoutMs ?? 30_000,
    imageDeadlineMs: input.imageDeadlineMs ?? 10 * 60_000,
    videoDeadlineMs: input.videoDeadlineMs ?? 20 * 60_000,
  }
  // 有界正整数校验：表单输入必须显式合法，不静默回退默认值。
  if (!Number.isInteger(config.concurrency) || config.concurrency < 1 || config.concurrency > 8) {
    throw new Error('Muse2API 并发数须为 1-8 的整数')
  }
  if (!Number.isInteger(config.requestTimeoutMs) || config.requestTimeoutMs < 1_000 || config.requestTimeoutMs > 300_000) {
    throw new Error('Muse2API 单请求超时须为 1-300 秒（毫秒整数）')
  }
  if (!Number.isInteger(config.imageDeadlineMs) || config.imageDeadlineMs < 60_000 || config.imageDeadlineMs > 24 * 60 * 60_000) {
    throw new Error('Muse2API 图片任务时限须为 1 分钟-24 小时（毫秒整数）')
  }
  if (!Number.isInteger(config.videoDeadlineMs) || config.videoDeadlineMs < 60_000 || config.videoDeadlineMs > 24 * 60 * 60_000) {
    throw new Error('Muse2API 视频任务时限须为 1 分钟-24 小时（毫秒整数）')
  }
  resolveMuseConfig('probe', config)
  return config
}

/** Run the connection probe (GET /models only — never submits a generation). */
export async function probeMuseConnection(
  backendId: string,
  config: MuseBackendConfig,
  signal?: AbortSignal,
): Promise<MuseCapabilityView> {
  const resolved = resolveMuseConfig(backendId, config)
  const client = new MuseApiClient({
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    requestTimeoutMs: resolved.requestTimeoutMs,
  })
  return probeMuseCapabilities(client, signal)
}

function json(value: unknown, status = 200) {
  return rawJson(value, status)
}

export function registerMuseRoutes(deps: ApiDeps, register: RegisterRoute) {
  const { settings } = deps

  // Redacted capability view for a saved backend (models + limits, no secrets).
  register('/api/paipiange.muse.capabilities', ['POST'], async (request) => {
    const body = await request.json().catch(() => null) as { backendId?: string } | null
    if (!body?.backendId) return error('缺少 backendId')
    const saved = settings.listBackendsWithSecrets().find((b) => b.id === body.backendId && b.kind === 'muse2api')
    if (!saved?.muse) return error('Muse 后端不存在', 404)
    try {
      const view = await probeMuseConnection(saved.id, saved.muse, request.signal)
      return json(view)
    } catch (cause) {
      return error(cause instanceof Error ? cause.message : String(cause), 502)
    }
  })

  // Optional plain-text chat. Never a tool-calling agent; text in, text out.
  register('/api/paipiange.muse.chat', ['POST'], async (request) => {
    const body = await request.json().catch(() => null) as {
      backendId?: string
      model?: string
      messages?: Array<{ role?: string; content?: string }>
    } | null
    if (!body?.backendId) return error('缺少 backendId')
    const saved = settings.listBackendsWithSecrets().find((b) => b.id === body.backendId && b.kind === 'muse2api')
    if (!saved?.muse) return error('Muse 后端不存在', 404)
    const resolved = resolveMuseConfig(saved.id, saved.muse)
    if (!resolved.capabilities.chat) return error('该 Muse 后端未启用对话能力')
    const model = (body.model?.trim() || resolved.chatModel || '').trim()
    if (!model) return error('未配置对话模型，请先在 Muse 后端设置中填写聊天模型')
    const messages = (body.messages ?? []).map((m) => ({ role: m.role ?? '', content: m.content ?? '' }))
    if (messages.length === 0 || messages.length > 20) return error('对话消息数量须为 1-20 条')
    if (messages.some((m) => !['user', 'assistant'].includes(m.role) || !m.content.trim())) {
      return error('对话消息角色仅支持 user/assistant，且内容不能为空')
    }
    if (messages.some((m) => m.content.length > 4000)) return error('单条消息不能超过 4000 字')
    try {
      const client = new MuseApiClient({
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        // 同步对话生成较慢，单请求时限取配置值与 60s 的较大者。
        requestTimeoutMs: Math.max(resolved.requestTimeoutMs, 60_000),
      })
      const content = await client.chat(messages as Array<{ role: 'user' | 'assistant'; content: string }>, model, request.signal)
      return json({ content })
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      const status = cause instanceof MuseApiError ? (cause.retryable ? 502 : 400) : 502
      return error(message, status)
    }
  })
}
