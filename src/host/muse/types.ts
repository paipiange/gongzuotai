/**
 * Muse2API domain types: normalized remote statuses, local checkpoint phases,
 * error classification and response shapes. Pure definitions, no IO.
 */

import { createHash } from 'node:crypto'
import type { MuseBackendConfig } from '../imagegen/types'

/** Remote statuses accepted from the Muse2API gateway, normalized into one of three buckets. */
export type NormalizedRemoteStatus = 'running' | 'success' | 'failed'

export const MUSE_RUNNING_STATUSES = ['queued', 'processing', 'running', 'in_progress'] as const
export const MUSE_SUCCESS_STATUSES = ['completed', 'succeeded', 'success', 'done'] as const
export const MUSE_FAILED_STATUSES = ['failed', 'error', 'cancelled'] as const

/** Local checkpoint phase persisted in `muse_remote_jobs`. */
export type MusePhase =
  | 'prepared'
  | 'submitting'
  | 'submitted'
  | 'polling'
  | 'downloading'
  | 'saved'
  | 'unknown'
  | 'failed'
  | 'cancelled_local'

/** Failure classification for POST submissions where the outcome is unclear. */
export type MuseSubmitOutcome = 'submitted' | 'refused' | 'unknown'

/**
 * Safe-to-persist Muse error: message text only, plus HTTP status and retry
 * policy. Never contains request bodies, credentials or upstream payloads.
 */
export class MuseApiError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean,
    readonly retryAfterMs = 0,
    readonly code: string = 'muse_api',
  ) {
    super(message)
    this.name = 'MuseApiError'
  }
}

/** Upstream returned a status we do not recognize: protocol error, not faked progress. */
export class MuseProtocolError extends MuseApiError {
  constructor(message: string) {
    super(message, undefined, false, 0, 'muse_protocol')
    this.name = 'MuseProtocolError'
  }
}

/** Resolved backend config with normalized URL, ready for the HTTP client. */
export interface ResolvedMuseConfig {
  backendId: string
  baseUrl: string
  apiKey: string
  imageModel?: string
  videoModel?: string
  chatModel?: string
  capabilities: { image: boolean; video: boolean; chat: boolean }
  concurrency: number
  requestTimeoutMs: number
  imageDeadlineMs: number
  videoDeadlineMs: number
  /** Stable fingerprint of the normalized base URL (no secrets). */
  endpointFingerprint: string
}

export interface MuseModelInfo {
  id: string
  /** Raw upstream metadata, if any. */
  meta?: Record<string, unknown>
}

export interface MuseImageTaskResult {
  /** Either a validated binary or an upstream media URL handled by the media service. */
  data: Buffer
  mimeType: string
  meta?: Record<string, unknown>
}

export interface MuseVideoTaskResult {
  data: Buffer
  mimeType: string
  width?: number
  height?: number
  durationSec?: number
  fps?: number
  meta?: Record<string, unknown>
}

export function resolveMuseConfig(backendId: string, raw: MuseBackendConfig): ResolvedMuseConfig {
  const baseUrl = normalizeMuseBaseUrl(raw.baseUrl)
  return {
    backendId,
    baseUrl,
    apiKey: raw.apiKey ?? '',
    imageModel: raw.imageModel?.trim() || undefined,
    videoModel: raw.videoModel?.trim() || undefined,
    chatModel: raw.chatModel?.trim() || undefined,
    capabilities: {
      image: raw.capabilities?.image !== false,
      video: raw.capabilities?.video === true,
      chat: raw.capabilities?.chat === true,
    },
    concurrency: positiveInt(raw.concurrency, 1),
    requestTimeoutMs: positiveInt(raw.requestTimeoutMs, 30_000),
    imageDeadlineMs: positiveInt(raw.imageDeadlineMs, 10 * 60_000),
    videoDeadlineMs: positiveInt(raw.videoDeadlineMs, 20 * 60_000),
    endpointFingerprint: fingerprint(baseUrl),
  }
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(n, 24 * 60 * 60 * 1000)
}

function fingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Normalize a user-entered Muse2API base URL to `http(s)://host[:port][/prefix]/v1`.
 * Only HTTP(S) is allowed; userinfo, query and fragment are rejected; a trailing
 * `/v1` is appended when missing and never duplicated.
 */
export function normalizeMuseBaseUrl(input: string): string {
  const raw = input.trim()
  if (!raw) throw new MuseApiError('Muse2API Base URL 未填写', undefined, false, 0, 'muse_bad_url')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new MuseApiError('Muse2API Base URL 格式无效', undefined, false, 0, 'muse_bad_url')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MuseApiError('Muse2API Base URL 仅支持 http/https', undefined, false, 0, 'muse_bad_url')
  }
  if (url.username || url.password) {
    throw new MuseApiError('Muse2API Base URL 不能包含用户名或密码', undefined, false, 0, 'muse_bad_url')
  }
  if (url.search || url.hash) {
    throw new MuseApiError('Muse2API Base URL 不能包含查询参数或锚点', undefined, false, 0, 'muse_bad_url')
  }
  let path = url.pathname.replace(/\/+$/, '')
  if (!path) {
    path = '/v1'
  } else if (!/\/v1$/i.test(path)) {
    path = `${path}/v1`
  }
  return `${url.protocol}//${url.host}${path}`
}

/** Origin (scheme://host[:port]) of a normalized Muse base URL — the trust boundary for media downloads. */
export function museOrigin(baseUrl: string): { origin: string; pathPrefix: string } {
  const url = new URL(baseUrl)
  return { origin: url.origin, pathPrefix: url.pathname.replace(/\/+$/, '') }
}

/** Map a raw upstream status to a normalized bucket; unknown values throw a protocol error. */
export function normalizeRemoteStatus(status: unknown): NormalizedRemoteStatus {
  const value = String(status ?? '').trim().toLowerCase()
  if (!value) throw new MuseProtocolError('Muse 服务返回了空的任务状态')
  if ((MUSE_RUNNING_STATUSES as readonly string[]).includes(value)) return 'running'
  if ((MUSE_SUCCESS_STATUSES as readonly string[]).includes(value)) return 'success'
  if ((MUSE_FAILED_STATUSES as readonly string[]).includes(value)) return 'failed'
  throw new MuseProtocolError(`Muse 服务返回了未知的任务状态「${value}」`)
}
