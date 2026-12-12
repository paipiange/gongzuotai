/**
 * MuseApiClient: the single Host-side HTTP surface for a user-authorized
 * Muse2API service. Handles auth headers, per-request timeouts, AbortSignal,
 * error normalization and retry policy. Never treats HTTP 202 as an error.
 */

import { MuseApiError, MuseProtocolError, normalizeRemoteStatus, type MuseModelInfo, type MuseSubmitOutcome } from './types'

const DEFAULT_TIMEOUT_MS = 30_000

export interface MuseClientOptions {
  /** Normalized base URL ending in /v1. */
  baseUrl: string
  apiKey?: string
  requestTimeoutMs?: number
}

export interface MuseImageSubmitInput {
  model: string
  prompt: string
  /** Aspect ratio string, e.g. "16:9". */
  size?: string
  /** Ordered reference images as data URLs. */
  images?: string[]
  responseFormat?: 'url' | 'b64_json'
  idempotencyKey?: string
}

export interface MuseVideoSubmitInput {
  prompt: string
  durationSec?: number
  size?: string
  /** Ordered reference media: data URLs (P0) or object references (P1+). */
  images?: Array<string | { url: string }>
  model?: string
}

export interface MuseRemoteTaskView {
  id: string
  status: 'running' | 'success' | 'failed'
  /** Raw upstream status string (for display/audit only). */
  rawStatus: string
  /** Upstream-reported progress 0-1, only when the service provides it. */
  progress?: number
  /** Failure detail, if the service exposes one. */
  error?: string
}

export interface MuseImageTaskView extends MuseRemoteTaskView {
  /** Result image entries on success: upstream media URLs and/or base64. */
  data?: Array<{ url?: string; b64_json?: string }>
}

/**
 * Central HTTP client. All calls go through `json()` so status mapping,
 * timeout and abort handling stay consistent across endpoints.
 */
export class MuseApiClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly requestTimeoutMs: number

  constructor(options: MuseClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey?.trim() ?? ''
    this.requestTimeoutMs = Math.max(1000, Math.trunc(options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS))
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
      ...extra,
    }
  }

  private signal(caller?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs)
    return caller ? AbortSignal.any([caller, timeout]) : timeout
  }

  private async json<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<{ status: number; body: T }> {
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          'content-type': 'application/json',
          ...this.headers(init.headers),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: this.signal(init.signal),
      })
    } catch (cause) {
      throw normalizeNetworkError(cause, init.method === 'POST', init.signal)
    }
    if (response.status === 401 || response.status === 403) {
      throw new MuseApiError('Muse 服务认证失败（HTTP ' + response.status + '），请检查 API Key 与账号授权', response.status, false, 0, 'muse_auth')
    }
    if (response.status === 400 || response.status === 422) {
      const detail = await readErrorDetail(response)
      throw new MuseApiError(detail ? `Muse 服务拒绝了请求参数：${detail}` : 'Muse 服务拒绝了请求参数（HTTP ' + response.status + '）', response.status, false, 0, 'muse_param')
    }
    if (response.status === 404) {
      throw new MuseApiError('Muse 服务端点或任务不存在（HTTP 404）', response.status, false, 0, 'muse_not_found')
    }
    if (response.status === 409) {
      throw new MuseApiError('Muse 服务返回幂等冲突（HTTP 409），请人工核对后再操作', response.status, false, 0, 'muse_conflict')
    }
    if (response.status === 429) {
      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
      throw new MuseApiError('Muse 服务请求过于频繁（HTTP 429），请稍后再试', response.status, true, retryAfterMs, 'muse_rate_limited')
    }
    if (response.status === 503) {
      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
      throw new MuseApiError('Muse 服务暂时不可用（HTTP 503）', response.status, true, retryAfterMs, 'muse_unavailable')
    }
    if (response.status >= 500) {
      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
      throw new MuseApiError(`Muse 服务内部错误（HTTP ${response.status}）`, response.status, true, retryAfterMs, 'muse_server')
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = await readErrorDetail(response)
      throw new MuseApiError(detail ? `Muse 服务返回异常（HTTP ${response.status}）：${detail}` : `Muse 服务返回异常状态（HTTP ${response.status}）`, response.status, false, 0, 'muse_http')
    }
    const body = await readJsonSafe<T>(response)
    if (body === undefined) throw new MuseProtocolError('Muse 服务返回了非 JSON 响应')
    return { status: response.status, body }
  }

  /** GET /models — capability discovery. Never billed. */
  async listModels(signal?: AbortSignal): Promise<MuseModelInfo[]> {
    const { body } = await this.json<unknown>(`/models`, { signal })
    const list = extractModelList(body)
    return list.map((item) => ({
      id: String(item.id ?? '').trim(),
      ...(item && typeof item === 'object' ? { meta: item as Record<string, unknown> } : {}),
    })).filter((item) => item.id.length > 0)
  }

  /** POST /images/tasks — asynchronous image submission (HTTP 202 expected). */
  async submitImage(input: MuseImageSubmitInput, signal?: AbortSignal): Promise<{ id: string }> {
    const payload: Record<string, unknown> = {
      model: input.model,
      prompt: input.prompt,
      ...(input.size ? { size: input.size } : {}),
      ...(input.responseFormat ? { response_format: input.responseFormat } : {}),
    }
    if (input.images && input.images.length > 0) payload.images = input.images
    const headers: Record<string, string> = input.idempotencyKey ? { 'Idempotency-Key': input.idempotencyKey } : {}
    let result: { status: number; body: unknown }
    try {
      result = await this.json<unknown>(`/images/tasks`, { method: 'POST', body: payload, signal, headers })
    } catch (cause) {
      if (cause instanceof MuseApiError) {
        // Image submissions carry an Idempotency-Key, so even a timed-out POST
        // may be retried with the same key without double billing.
        if (cause.code === 'muse_submit_timeout') {
          throw new MuseApiError('Muse 图片任务提交超时，可使用同一幂等键安全重试', undefined, true, 0, 'muse_submit_retry')
        }
        throw cause
      }
      throw normalizeNetworkError(cause, false)
    }
    if (result.status !== 202 && result.status !== 200 && result.status !== 201) {
      throw new MuseProtocolError(`Muse 图片任务接口返回了意外的状态码 ${result.status}`)
    }
    const id = extractTaskId(result.body)
    if (!id) throw new MuseProtocolError('Muse 图片任务响应缺少任务 id')
    return { id }
  }

  /** GET /images/tasks/{id} — poll an asynchronous image task. */
  async getImageTask(id: string, signal?: AbortSignal): Promise<MuseImageTaskView> {
    const { body } = await this.json<unknown>(`/images/tasks/${encodeURIComponent(id)}`, { signal })
    return mapTaskView(body, 'image') as MuseImageTaskView
  }

  /** POST /videos — create a video task. Upstream has no idempotency header at P0. */
  async submitVideo(input: MuseVideoSubmitInput, signal?: AbortSignal): Promise<{ id: string; outcome: MuseSubmitOutcome }> {
    const payload: Record<string, unknown> = { prompt: input.prompt }
    if (input.durationSec) payload.duration = Math.trunc(input.durationSec)
    if (input.size) payload.size = input.size
    if (input.model) payload.model = input.model
    if (input.images && input.images.length > 0) payload.images = input.images
    let result: { status: number; body: unknown }
    try {
      result = await this.json<unknown>(`/videos`, { method: 'POST', body: payload, signal })
    } catch (cause) {
      if (cause instanceof MuseApiError) {
        // A timed-out POST may or may not have been accepted upstream. Video
        // has no idempotency header, so this is the unknown-outcome case.
        if (cause.code === 'muse_submit_timeout') {
          throw new MuseApiError(
            '视频提交结果未知：无法确认 Muse 服务是否已受理该任务，为避免重复扣费不会自动重试。请到 Muse 服务侧核对任务后手动重新生成。',
            undefined,
            false,
            0,
            'muse_video_unknown',
          )
        }
        throw cause
      }
      // Provably never reached the server (DNS/refused/unreachable): safe to re-POST.
      if (safeToResubmit(cause)) {
        throw new MuseApiError('Muse 服务不可达，视频任务未提交，可稍后自动重试', undefined, true, 0, 'muse_submit_refused')
      }
      // Anything else (timeout, connection lost mid-flight): the remote outcome
      // is unknown and the upstream has no idempotency header — never auto re-POST.
      throw new MuseApiError(
        '视频提交结果未知：无法确认 Muse 服务是否已受理该任务，为避免重复扣费不会自动重试。请到 Muse 服务侧核对任务后手动重新生成。',
        undefined,
        false,
        0,
        'muse_video_unknown',
      )
    }
    const id = extractTaskId(result.body)
    if (!id) throw new MuseProtocolError('Muse 视频任务响应缺少任务 id')
    return { id, outcome: 'submitted' }
  }

  /** GET /videos/{id} — poll an asynchronous video task. */
  async getVideoTask(id: string, signal?: AbortSignal): Promise<MuseRemoteTaskView> {
    const { body } = await this.json<unknown>(`/videos/${encodeURIComponent(id)}`, { signal })
    return mapTaskView(body, 'video')
  }

  /** GET /videos/{id}/content — stream the finished MP4 (bounded, content-validated by caller). */
  async downloadVideoContent(id: string, signal?: AbortSignal, maxBytes = 200 * 1024 * 1024): Promise<{ data: Buffer; contentType: string | null }> {
    return this.downloadRaw(`/videos/${encodeURIComponent(id)}/content`, signal, maxBytes)
  }

  /** GET /media/{filename} — fetch a media file published by the configured service. */
  async downloadMedia(filename: string, signal?: AbortSignal, maxBytes = 40 * 1024 * 1024): Promise<{ data: Buffer; contentType: string | null }> {
    return this.downloadRaw(`/media/${encodeURIComponent(filename)}`, signal, maxBytes)
  }

  private async downloadRaw(path: string, signal?: AbortSignal, maxBytes = 40 * 1024 * 1024): Promise<{ data: Buffer; contentType: string | null }> {
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        headers: this.headers(),
        signal: this.signal(signal),
      })
    } catch (cause) {
      throw normalizeNetworkError(cause, false, signal)
    }
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => {})
      throw new MuseApiError('Muse 媒体下载认证失败，请检查 API Key', response.status, false, 0, 'muse_auth')
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      throw new MuseApiError(`Muse 媒体下载失败（HTTP ${response.status}）`, response.status, response.status === 429 || response.status >= 500, parseRetryAfter(response.headers.get('retry-after')), response.status === 404 ? 'muse_not_found' : 'muse_http')
    }
    const contentType = response.headers.get('content-type')
    if (Number(response.headers.get('content-length')) > maxBytes) {
      void response.body?.cancel().catch(() => {})
      throw new MuseApiError('Muse 媒体文件超过大小限制', undefined, false, 0, 'muse_too_large')
    }
    if (!response.body) throw new MuseApiError('Muse 媒体下载响应为空', undefined, false, 0, 'muse_http')
    const chunks: Buffer[] = []
    let length = 0
    try {
      const reader = response.body.getReader()
      while (true) {
        signal?.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) break
        length += value.byteLength
        if (length > maxBytes) throw new MuseApiError('Muse 媒体文件超过大小限制', undefined, false, 0, 'muse_too_large')
        chunks.push(Buffer.from(value))
      }
    } finally {
      await response.body.cancel().catch(() => {})
    }
    if (chunks.length === 0) throw new MuseApiError('Muse 媒体下载为空', undefined, false, 0, 'muse_http')
    return { data: Buffer.concat(chunks), contentType }
  }

  /** POST /chat/completions — optional plain-text chat (no tool calling). */
  async chat(messages: Array<{ role: 'user' | 'assistant'; content: string }>, model: string, signal?: AbortSignal): Promise<string> {
    const { body } = await this.json<{ choices?: Array<{ message?: { content?: unknown } }> }>(`/chat/completions`, {
      method: 'POST',
      body: { model, messages, stream: false },
      signal,
    })
    const content = body?.choices?.[0]?.message?.content
    if (typeof content !== 'string') throw new MuseProtocolError('Muse 对话响应缺少文本内容')
    return content
  }
}

function normalizeNetworkError(cause: unknown, isSubmit: boolean, signal?: AbortSignal): MuseApiError {
  if (signal?.aborted) {
    return new MuseApiError('已取消', undefined, false, 0, 'muse_cancelled')
  }
  if (cause instanceof MuseApiError) return cause
  const name = cause instanceof Error ? cause.name : ''
  const code = (cause as NodeJS.ErrnoException | undefined)?.code ?? ((cause as { cause?: NodeJS.ErrnoException } | undefined)?.cause?.code ?? '')
  if (name === 'AbortError' || name === 'TimeoutError') {
    return new MuseApiError(
      isSubmit ? 'Muse 服务请求超时，提交结果未知，不会自动重试' : 'Muse 服务请求超时',
      undefined,
      !isSubmit,
      0,
      isSubmit ? 'muse_submit_timeout' : 'muse_timeout',
    )
  }
  if (name === 'MuseApiError') return cause as MuseApiError
  // Submission POSTs classify the failure here so callers can tell "provably
  // never reached the server" (safe to re-POST) from "outcome unknown".
  if (isSubmit) {
    if (safeToResubmit(cause)) {
      return new MuseApiError('Muse 服务不可达，任务未提交，可稍后自动重试', undefined, true, 0, 'muse_submit_refused')
    }
    return new MuseApiError('Muse 任务提交失败：无法确认服务是否已受理该请求，不会自动重试', undefined, false, 0, 'muse_submit_timeout')
  }
  return new MuseApiError(
    `无法连接 Muse 服务（${code || name || '网络错误'}）`,
    undefined,
    true,
    0,
    'muse_network',
  )
}

/** True when the failure provably happened before the request reached the server. */
function safeToResubmit(cause: unknown): boolean {
  if (cause instanceof MuseApiError) return false
  let current: unknown = cause
  const codes: string[] = []
  for (let depth = 0; depth < 3 && current; depth++) {
    if (current instanceof Error) {
      codes.push((current as NodeJS.ErrnoException).code ?? '')
      current = (current as Error & { cause?: unknown }).cause
    } else if (typeof current === 'object' && current !== null) {
      current = (current as { cause?: unknown }).cause
    } else {
      break
    }
  }
  const safe = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_INVALID_URL', 'ENETUNREACH', 'EHOSTUNREACH']
  return codes.some((code) => safe.includes(code))
}

function parseRetryAfter(value: string | null): number {
  if (!value) return 0
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    return Math.max(0, Math.min(Math.round(Number(value) * 1000), 300_000))
  }
  const date = Date.parse(value)
  if (!Number.isFinite(date)) return 0
  return Math.max(0, Math.min(date - Date.now(), 300_000))
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text()
    if (!text) return ''
    const parsed = JSON.parse(text) as { detail?: unknown; message?: unknown; error?: unknown }
    return String(parsed.detail ?? parsed.message ?? parsed.error ?? '').slice(0, 200)
  } catch {
    return ''
  }
}

async function readJsonSafe<T>(response: Response): Promise<T | undefined> {
  try {
    return await response.json() as T
  } catch {
    return undefined
  }
}

function extractModelList(body: unknown): Array<{ id?: unknown }> {
  if (Array.isArray(body)) return body as Array<{ id?: unknown }>
  if (body && typeof body === 'object') {
    const data = (body as { data?: unknown }).data
    if (Array.isArray(data)) return data as Array<{ id?: unknown }>
    const models = (body as { models?: unknown }).models
    if (Array.isArray(models)) return models as Array<{ id?: unknown }>
  }
  return []
}

function extractTaskId(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>
    for (const key of ['id', 'task_id', 'taskId']) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return null
}

function mapTaskView(body: unknown, kind: 'image' | 'video'): MuseRemoteTaskView {
  if (!body || typeof body !== 'object') throw new MuseProtocolError('Muse 任务查询响应格式无效')
  const record = body as Record<string, unknown>
  const rawStatus = String(record.status ?? record.state ?? '').trim()
  const status = normalizeRemoteStatus(rawStatus)
  const progressValue = Number(record.progress ?? record.progress_percent ?? record.percent ?? NaN)
  const progress = Number.isFinite(progressValue)
    ? Math.min(1, Math.max(0, progressValue > 1 ? progressValue / 100 : progressValue))
    : undefined
  const view: MuseRemoteTaskView = {
    id: String(record.id ?? record.task_id ?? '').trim() || 'unknown',
    status,
    rawStatus,
    ...(progress !== undefined ? { progress } : {}),
    ...(typeof record.error === 'string' && record.error ? { error: record.error.slice(0, 300) } : {}),
  }
  if (kind !== 'image') return view
  const dataValue = record.data ?? record.images ?? record.result
  if (Array.isArray(dataValue)) {
    ;(view as MuseImageTaskView).data = (dataValue as unknown[]).map((item) => {
      if (typeof item === 'string') return { url: item }
      if (item && typeof item === 'object') {
        const entry = item as Record<string, unknown>
        return {
          ...(typeof entry.url === 'string' && entry.url ? { url: entry.url } : {}),
          ...(typeof entry.b64_json === 'string' && entry.b64_json ? { b64_json: entry.b64_json } : {}),
        }
      }
      return {}
    }).filter((entry) => entry.url || entry.b64_json)
  }
  return view
}
