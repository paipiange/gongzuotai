/**
 * Shared polling loop for Muse remote tasks. Transient network failures keep
 * polling with exponential backoff (3s → 15s cap, honoring Retry-After) inside
 * a single attempt; only hard failures throw. Deadlines are enforced here so
 * callers never poll forever.
 */

import { setTimeout as delay } from 'node:timers/promises'
import { MuseApiClient, type MuseImageTaskView, type MuseRemoteTaskView } from './MuseApiClient'
import { MuseApiError } from './types'

const POLL_BASE_MS = 3_000
const POLL_MAX_MS = 15_000

export interface PollRemoteTaskOptions {
  client: MuseApiClient
  kind: 'image' | 'video'
  taskId: string
  deadlineMs: number
  signal?: AbortSignal
  onTick?: (status: string, elapsedMs: number) => void
}

export async function pollRemoteTask(options: PollRemoteTaskOptions): Promise<MuseImageTaskView> {
  const startedAt = Date.now()
  let nextDelayMs = POLL_BASE_MS
  while (true) {
    options.signal?.throwIfAborted()
    if (Date.now() - startedAt >= options.deadlineMs) {
      // Retryable: a queue retry resumes polling the SAME remote task id
      // (never re-submits), so another deadline window is safe.
      throw new MuseApiError(
        `Muse ${options.kind === 'image' ? '图片' : '视频'}任务超过 ${Math.round(options.deadlineMs / 60000)} 分钟时限，仍可在 Muse 服务侧查看或稍后重试`,
        undefined,
        true,
        0,
        'muse_deadline',
      )
    }
    let view: MuseImageTaskView
    try {
      view = options.kind === 'image'
        ? await options.client.getImageTask(options.taskId, options.signal)
        : await options.client.getVideoTask(options.taskId, options.signal) as MuseImageTaskView
    } catch (cause) {
      if (options.signal?.aborted) throw new MuseApiError('已取消', undefined, false, 0, 'muse_cancelled')
      if (cause instanceof MuseApiError && cause.retryable) {
        // 404 on a task we just created is suspicious but may be eventual consistency;
        // keep polling only for server-side retryables (429/5xx), not 404.
        const keepPolling = cause.code !== 'muse_not_found'
        if (keepPolling) {
          nextDelayMs = Math.min(POLL_MAX_MS, Math.max(cause.retryAfterMs, nextDelayMs * 2))
          await delay(nextDelayMs, undefined, { signal: options.signal }).catch(() => {
            throw new MuseApiError('已取消', undefined, false, 0, 'muse_cancelled')
          })
          continue
        }
      }
      throw cause
    }
    options.onTick?.(view.rawStatus || view.status, Date.now() - startedAt)
    if (view.status === 'success') {
      if (options.kind === 'image' && (!view.data || view.data.length === 0)) {
        throw new MuseApiError('Muse 图片任务已完成但没有返回图片数据', undefined, false, 0, 'muse_result_missing')
      }
      return view
    }
    if (view.status === 'failed') {
      throw new MuseApiError(
        view.error ? `Muse ${options.kind === 'image' ? '图片' : '视频'}生成失败：${view.error}` : `Muse ${options.kind === 'image' ? '图片' : '视频'}生成失败（远端未给出原因）`,
        undefined,
        false,
        0,
        'muse_remote_failed',
      )
    }
    // Still running: sleep the base interval, then poll again.
    nextDelayMs = POLL_BASE_MS
    await delay(nextDelayMs, undefined, { signal: options.signal }).catch(() => {
      throw new MuseApiError('已取消', undefined, false, 0, 'muse_cancelled')
    })
  }
}

export type { MuseRemoteTaskView }
