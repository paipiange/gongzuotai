/**
 * MuseVideoProvider: submits a video task to the configured Muse2API service,
 * polls it to completion and downloads/validates the finished MP4. Thin
 * conversion layer — MuseTaskService owns checkpoints and orchestration, and
 * calls these steps so restart recovery never re-submits a remote task.
 */

import { MuseApiClient } from './MuseApiClient'
import { MuseMediaService, probeMp4, validateMuseVideoBuffer } from './MuseMediaService'
import { pollRemoteTask } from './polling'
import { MuseApiError, type MuseVideoTaskResult, type ResolvedMuseConfig } from './types'

export interface MuseVideoSubmitOptions {
  prompt: string
  durationSec?: number
  /** Aspect ratio string, e.g. "16:9". */
  size?: string
  /** Ordered reference media (data URLs). */
  images?: Array<string | { url: string }>
  model?: string
}

export class MuseVideoProvider {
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

  /** POST /videos. Throws typed MuseApiError (muse_submit_refused vs muse_video_unknown). */
  async submit(options: MuseVideoSubmitOptions, signal?: AbortSignal): Promise<{ id: string }> {
    if (!this.config.capabilities.video) {
      throw new MuseApiError('该 Muse 后端未启用视频生成能力', undefined, false, 0, 'muse_capability')
    }
    const model = options.model?.trim() || this.config.videoModel
    return this.client.submitVideo(
      {
        prompt: options.prompt,
        ...(options.durationSec ? { durationSec: options.durationSec } : {}),
        ...(options.size ? { size: options.size } : {}),
        ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
        ...(model ? { model } : {}),
      },
      signal,
    )
  }

  /** Poll GET /videos/{id} until success/failed within the configured deadline. */
  async poll(taskId: string, signal?: AbortSignal, onTick?: (status: string, elapsedMs: number) => void) {
    return pollRemoteTask({
      client: this.client,
      kind: 'video',
      taskId,
      deadlineMs: this.config.videoDeadlineMs,
      signal,
      onTick,
    })
  }

  /** Download the finished MP4 via /videos/{id}/content, validate and probe it. */
  async download(taskId: string, signal?: AbortSignal): Promise<MuseVideoTaskResult> {
    const { data, contentType } = await this.client.downloadVideoContent(taskId, signal)
    const mimeType = validateMuseVideoBuffer(data, contentType)
    const meta = probeMp4(data)
    return {
      data,
      mimeType,
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
      ...(meta.fps !== undefined ? { fps: meta.fps } : {}),
      meta: { remoteTaskId: taskId },
    }
  }
}
