/**
 * Muse2API 客户端桥：能力探测与模型清单（全部脱敏，Host 侧解析密钥）。
 */

import { apiFetch } from './client'
import type { MuseCapabilityView, MuseBackendConfig } from './types'

/** 探测已保存 Muse 后端的能力与模型（仅传 backendId，绝不回传密钥）。 */
export async function fetchMuseCapabilities(backendId: string): Promise<MuseCapabilityView> {
  return apiFetch<MuseCapabilityView>('.muse.capabilities', {
    method: 'POST',
    body: JSON.stringify({ backendId }),
  })
}

/** 纯文本对话（Host 侧解析密钥与模型；无工具调用）。 */
export async function museChat(input: {
  backendId: string
  model?: string
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
}): Promise<{ content: string }> {
  return apiFetch<{ content: string }>('.muse.chat', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

/** 拉取 Muse 服务模型清单（保存过的后端复用 Host 侧密钥）。 */
export async function fetchMuseModels(input: {
  backendId?: string
  baseUrl?: string
  apiKey?: string
}): Promise<MuseCapabilityView> {
  return apiFetch<MuseCapabilityView>('.models.fetch', {
    method: 'POST',
    body: JSON.stringify({ kind: 'muse2api', ...input }),
  })
}

/** 提交前校验：把表单字段整理成 Host 期望的 muse 配置块。 */
export function musePayloadOf(form: {
  baseUrl: string
  apiKey?: string
  imageModel?: string
  videoModel?: string
  chatModel?: string
  capabilities: { image: boolean; video: boolean; chat: boolean }
  concurrency?: number
  requestTimeoutMs?: number
  imageDeadlineMs?: number
  videoDeadlineMs?: number
}): MuseBackendConfig {
  return {
    baseUrl: form.baseUrl.trim(),
    ...(form.apiKey?.trim() ? { apiKey: form.apiKey.trim() } : {}),
    ...(form.imageModel?.trim() ? { imageModel: form.imageModel.trim() } : {}),
    ...(form.videoModel?.trim() ? { videoModel: form.videoModel.trim() } : {}),
    ...(form.chatModel?.trim() ? { chatModel: form.chatModel.trim() } : {}),
    capabilities: form.capabilities,
    concurrency: form.concurrency ?? 1,
    requestTimeoutMs: form.requestTimeoutMs ?? 30_000,
    imageDeadlineMs: form.imageDeadlineMs ?? 10 * 60_000,
    videoDeadlineMs: form.videoDeadlineMs ?? 20 * 60_000,
  }
}
