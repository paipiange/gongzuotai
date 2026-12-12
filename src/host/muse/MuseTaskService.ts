/**
 * MuseTaskService: queue-aware orchestration for Muse2API remote jobs.
 *
 * Owns the `muse_remote_jobs` checkpoint state machine so Host restarts and
 * queue retries resume the ORIGINAL remote task id instead of re-submitting:
 *
 *   prepared → submitting → submitted(remoteTaskId) → polling → downloading → saved(assetIds)
 *     ├─ image POST with Idempotency-Key: any failure may re-POST with the same key
 *     └─ video POST (no upstream idempotency): refused → back to prepared (safe);
 *        unknown/timeout → 'unknown' → never auto re-submit
 *
 * A per-backend gate enforces the configured shared concurrency budget
 * (default 1) across image and video items.
 */

import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { AssetRepository } from '../storage/assetRepository'
import type { SettingsRepository } from '../storage/SettingsRepository'
import { QueueTaskError } from '../queue/GenerationQueue'
import { MuseApiClient } from './MuseApiClient'
import { MuseMediaService, probeMp4, validateMuseImageBuffer, validateMuseVideoBuffer } from './MuseMediaService'
import { MuseRemoteTaskRepository, type MuseRemoteJobRow } from './MuseRemoteTaskRepository'
import { pollRemoteTask } from './polling'
import { MuseApiError, resolveMuseConfig, type MusePhase, type ResolvedMuseConfig } from './types'

export interface MuseImageItemInput {
  localTaskId: string
  /** Stable sub-task index inside the local queue task (item_key = `image:{index}`). */
  index: number
  backendId: string
  prompt: string
  /** Aspect ratio string, e.g. "16:9". */
  size?: string
  model?: string
  /** Reference images as data URLs, in order. */
  referenceDataUrls: string[]
  sourceCreationId: string | null
  signal: AbortSignal
  onPhase?: (phase: MusePhase, remoteStatus?: string | null, elapsedMs?: number) => void
}

export interface MuseImageItemResult {
  assets: Array<{ id: string; mimeType: string; sizeBytes: number }>
  remoteTaskId: string | null
}

export interface MuseVideoItemInput {
  localTaskId: string
  backendId: string
  prompt: string
  durationSec?: number
  /** Aspect ratio string, e.g. "16:9". */
  size?: string
  model?: string
  referenceDataUrls: string[]
  sourceCreationId: string | null
  signal: AbortSignal
  onPhase?: (phase: MusePhase, remoteStatus?: string | null, elapsedMs?: number) => void
}

export interface MuseVideoItemResult {
  assetId: string
  width?: number
  height?: number
  durationSec?: number
  fps?: number
  remoteTaskId: string | null
}

export class MuseTaskService {
  private readonly jobs: MuseRemoteTaskRepository
  private readonly gates = new Map<string, number>()
  private readonly waiters = new Map<string, Array<() => void>>()

  constructor(
    db: Database.Database,
    private readonly settings: SettingsRepository,
    private readonly assets: AssetRepository,
  ) {
    this.jobs = new MuseRemoteTaskRepository(db)
  }

  async runImageItem(input: MuseImageItemInput): Promise<MuseImageItemResult> {
    const config = this.requireBackend(input.backendId, 'image')
    const release = await this.enterGate(config.backendId, config.concurrency, input.signal)
    try {
      return await this.executeImageItem(input, config)
    } catch (cause) {
      throw toQueueError(cause)
    } finally {
      release()
    }
  }

  async runVideoItem(input: MuseVideoItemInput): Promise<MuseVideoItemResult> {
    const config = this.requireBackend(input.backendId, 'video')
    const release = await this.enterGate(config.backendId, config.concurrency, input.signal)
    try {
      return await this.executeVideoItem(input, config)
    } catch (cause) {
      throw toQueueError(cause)
    } finally {
      release()
    }
  }

  // ---- image item ----

  private async executeImageItem(input: MuseImageItemInput, config: ResolvedMuseConfig): Promise<MuseImageItemResult> {
    input.signal.throwIfAborted()
    const startedAt = Date.now()
    const report = (phase: MusePhase, remoteStatus?: string | null) =>
      input.onPhase?.(phase, remoteStatus, Date.now() - startedAt)
    const model = input.model?.trim() || config.imageModel
    if (!model) throw new QueueTaskError('该 Muse 后端未配置图片模型', 'muse_model_missing', false)
    const itemKey = `image:${input.index}`
    const idempotencyKey = `paipiange:${input.localTaskId}:${itemKey}:v1`
    const requestHash = this.imageRequestHash(config, model, input)
    const client = new MuseApiClient({ baseUrl: config.baseUrl, apiKey: config.apiKey, requestTimeoutMs: config.requestTimeoutMs })
    const media = new MuseMediaService(client)

    const existing = this.jobs.get(input.localTaskId, itemKey)
    this.assertCheckpointCompatible(existing, config, requestHash)
    const reused = this.reusableSavedAssets(existing, 'image')
    if (reused.length > 0) return { assets: reused, remoteTaskId: existing?.remoteTaskId ?? null }

    let remoteTaskId = existing?.remoteTaskId ?? null
    if (!remoteTaskId) {
      this.assertResubmittable(existing, 'image')
      report('submitting')
      this.jobs.upsert({
        localTaskId: input.localTaskId,
        itemKey,
        backendId: config.backendId,
        endpointFingerprint: config.endpointFingerprint,
        requestHash,
        idempotencyKey,
        phase: 'submitting',
      })
      // Image submission is idempotent (same key + payload) — safe on every retry.
      const submitted = await client.submitImage(
        {
          model,
          prompt: input.prompt,
          ...(input.size ? { size: input.size } : {}),
          ...(input.referenceDataUrls.length > 0 ? { images: input.referenceDataUrls } : {}),
          responseFormat: 'url',
          idempotencyKey,
        },
        input.signal,
      )
      remoteTaskId = submitted.id
      report('submitted')
      this.jobs.upsert({
        localTaskId: input.localTaskId,
        itemKey,
        backendId: config.backendId,
        endpointFingerprint: config.endpointFingerprint,
        requestHash,
        idempotencyKey,
        phase: 'submitted',
        remoteTaskId,
      })
    }

    report('polling')
    this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'polling' })
    const view = await pollRemoteTask({
      client,
      kind: 'image',
      taskId: remoteTaskId,
      deadlineMs: config.imageDeadlineMs,
      signal: input.signal,
      onTick: (status) => {
        this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'polling', remoteStatus: status })
      },
    })

    report('downloading')
    this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'downloading' })
    const saved: Array<{ id: string; mimeType: string; sizeBytes: number }> = []
    for (const entry of view.data ?? []) {
      input.signal.throwIfAborted()
      let data: Buffer
      let mimeType: string
      if (entry.b64_json) {
        data = Buffer.from(entry.b64_json, 'base64')
        mimeType = validateMuseImageBuffer(data)
      } else if (entry.url) {
        const downloaded = await media.downloadImageResult(entry.url, input.signal)
        data = downloaded.data
        mimeType = downloaded.mimeType
      } else {
        continue
      }
      const asset = this.assets.save({
        kind: 'image',
        name: `muse-image-${input.localTaskId}-${input.index}-${saved.length}${extensionOf(mimeType)}`,
        mimeType,
        data,
        sourceCreationId: input.sourceCreationId,
      })
      saved.push({ id: asset.id, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes })
    }
    if (saved.length === 0) {
      throw new QueueTaskError('Muse 图片任务完成但没有返回可用图片', 'muse_result_missing', false)
    }
    report('saved')
    this.jobs.upsert({
      localTaskId: input.localTaskId,
      itemKey,
      backendId: config.backendId,
      endpointFingerprint: config.endpointFingerprint,
      requestHash,
      idempotencyKey,
      phase: 'saved',
      remoteTaskId,
      assetId: encodeAssetIds(saved.map((item) => item.id)),
    })
    return { assets: saved, remoteTaskId }
  }

  // ---- video item ----

  private async executeVideoItem(input: MuseVideoItemInput, config: ResolvedMuseConfig): Promise<MuseVideoItemResult> {
    input.signal.throwIfAborted()
    const startedAt = Date.now()
    const report = (phase: MusePhase, remoteStatus?: string | null) =>
      input.onPhase?.(phase, remoteStatus, Date.now() - startedAt)
    const model = input.model?.trim() || config.videoModel
    const itemKey = 'video:0'
    const requestHash = this.videoRequestHash(config, model, input)
    const client = new MuseApiClient({ baseUrl: config.baseUrl, apiKey: config.apiKey, requestTimeoutMs: config.requestTimeoutMs })

    const existing = this.jobs.get(input.localTaskId, itemKey)
    this.assertCheckpointCompatible(existing, config, requestHash)
    const reused = this.reusableSavedAssets(existing, 'file')
    if (reused.length > 0) {
      const asset = this.assets.getById(reused[0].id)
      return {
        assetId: reused[0].id,
        ...(asset?.width != null ? { width: asset.width } : {}),
        ...(asset?.height != null ? { height: asset.height } : {}),
        remoteTaskId: existing?.remoteTaskId ?? null,
      }
    }

    let remoteTaskId = existing?.remoteTaskId ?? null
    if (!remoteTaskId) {
      // Video has NO upstream idempotency header: only 'prepared' (never sent
      // or provably refused) may re-POST. A crash during 'submitting' means the
      // outcome is unknown — refuse to resubmit.
      if (existing?.phase === 'submitting' || existing?.phase === 'unknown') {
        throw new QueueTaskError(
          '该视频任务可能已提交到 Muse 服务（提交结果未知），为避免重复扣费不会自动重试。请到 Muse 服务侧核对任务后手动重新生成。',
          'muse_video_unknown',
          false,
        )
      }
      if (existing?.phase === 'failed') {
        throw new QueueTaskError(
          existing.lastErrorCode ? `Muse 视频任务此前失败（${existing.lastErrorCode}），请重新生成` : 'Muse 视频任务此前失败，请重新生成',
          'muse_failed_before',
          false,
        )
      }
      report('submitting')
      this.jobs.upsert({
        localTaskId: input.localTaskId,
        itemKey,
        backendId: config.backendId,
        endpointFingerprint: config.endpointFingerprint,
        requestHash,
        idempotencyKey: `paipiange:${input.localTaskId}:${itemKey}:v1`,
        phase: 'submitting',
      })
      try {
        const submitted = await client.submitVideo(
          {
            prompt: input.prompt,
            ...(input.durationSec ? { durationSec: input.durationSec } : {}),
            ...(input.size ? { size: input.size } : {}),
            ...(model ? { model } : {}),
            ...(input.referenceDataUrls.length > 0 ? { images: input.referenceDataUrls.map((url) => ({ url })) } : {}),
          },
          input.signal,
        )
        remoteTaskId = submitted.id
      } catch (cause) {
        if (cause instanceof MuseApiError && cause.code === 'muse_submit_refused') {
          // Provably never reached the server: reset to prepared so the queue
          // retry re-POSTs, then surface a retryable error.
          this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'prepared', lastErrorCode: cause.code })
          throw new QueueTaskError('Muse 服务不可达，视频任务未提交，稍后自动重试', 'muse_submit_refused', true, {}, cause.retryAfterMs)
        }
        if (cause instanceof MuseApiError && cause.code === 'muse_video_unknown') {
          this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'unknown', lastErrorCode: cause.code })
        } else if (cause instanceof MuseApiError && !cause.retryable) {
          // The server answered and rejected the task: permanent local failure.
          this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'failed', lastErrorCode: cause.code })
        } else if (cause instanceof MuseApiError) {
          // Retryable HTTP error (429/503): server answered, task not accepted.
          this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'prepared', lastErrorCode: cause.code })
        }
        throw cause
      }
      report('submitted')
      this.jobs.upsert({
        localTaskId: input.localTaskId,
        itemKey,
        backendId: config.backendId,
        endpointFingerprint: config.endpointFingerprint,
        requestHash,
        idempotencyKey: `paipiange:${input.localTaskId}:${itemKey}:v1`,
        phase: 'submitted',
        remoteTaskId,
      })
    }

    report('polling')
    this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'polling' })
    const view = await pollRemoteTask({
      client,
      kind: 'video',
      taskId: remoteTaskId,
      deadlineMs: config.videoDeadlineMs,
      signal: input.signal,
      onTick: (status) => {
        this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'polling', remoteStatus: status })
      },
    })

    report('downloading')
    this.jobs.updatePhase(input.localTaskId, itemKey, { phase: 'downloading' })
    const { data, contentType } = await client.downloadVideoContent(remoteTaskId, input.signal)
    const mimeType = validateMuseVideoBuffer(data, contentType)
    const meta = probeMp4(data)
    const asset = this.assets.save({
      kind: 'file',
      name: `muse-video-${input.localTaskId}.mp4`,
      mimeType,
      data,
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      sourceCreationId: input.sourceCreationId,
    })
    report('saved')
    this.jobs.upsert({
      localTaskId: input.localTaskId,
      itemKey,
      backendId: config.backendId,
      endpointFingerprint: config.endpointFingerprint,
      requestHash,
      idempotencyKey: `paipiange:${input.localTaskId}:${itemKey}:v1`,
      phase: 'saved',
      remoteTaskId,
      assetId: asset.id,
    })
    return {
      assetId: asset.id,
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
      ...(meta.fps !== undefined ? { fps: meta.fps } : {}),
      remoteTaskId,
    }
  }

  // ---- shared checkpoint helpers ----

  private requireBackend(backendId: string, capability: 'image' | 'video'): ResolvedMuseConfig {
    const backend = this.settings.listBackendsWithSecrets().find((item) => item.id === backendId)
    if (!backend || backend.kind !== 'muse2api' || !backend.muse) {
      throw new QueueTaskError('未找到已配置的 Muse 后端', 'muse_backend_missing', false)
    }
    let config: ResolvedMuseConfig
    try {
      config = resolveMuseConfig(backendId, backend.muse)
    } catch (cause) {
      throw new QueueTaskError(cause instanceof Error ? cause.message : String(cause), 'muse_config', false)
    }
    if (capability === 'image' && !config.capabilities.image) {
      throw new QueueTaskError('该 Muse 后端未启用图片生成能力', 'muse_capability', false)
    }
    if (capability === 'video' && !config.capabilities.video) {
      throw new QueueTaskError('该 Muse 后端未启用视频生成能力', 'muse_capability', false)
    }
    return config
  }

  private assertCheckpointCompatible(existing: MuseRemoteJobRow | null, config: ResolvedMuseConfig, requestHash: string): void {
    if (!existing) return
    if (existing.endpointFingerprint !== config.endpointFingerprint) {
      throw new QueueTaskError('Muse 后端地址已变更，为安全起见不会向新地址继续查询旧任务，请重新生成', 'muse_endpoint_changed', false)
    }
    if (existing.requestHash !== requestHash) {
      throw new QueueTaskError('Muse 任务参数与已提交的远程任务不一致，请重新生成', 'muse_request_changed', false)
    }
  }

  /** Image resubmission is always safe (Idempotency-Key); only refuse poisoned phases. */
  private assertResubmittable(existing: MuseRemoteJobRow | null, kind: string): void {
    if (!existing) return
    if (existing.phase === 'unknown') {
      throw new QueueTaskError(`Muse ${kind}任务提交结果未知，不会自动重新提交，请稍后查看或重新生成`, 'muse_unknown', false)
    }
    if (existing.phase === 'failed') {
      throw new QueueTaskError(
        existing.lastErrorCode ? `Muse ${kind}任务此前失败（${existing.lastErrorCode}），请重新生成` : `Muse ${kind}任务此前失败，请重新生成`,
        'muse_failed_before',
        false,
      )
    }
  }

  /** Reuse previously saved assets; missing/deleted assets are a user-visible error, never silent regeneration. */
  private reusableSavedAssets(existing: MuseRemoteJobRow | null, kind: 'image' | 'file'): Array<{ id: string; mimeType: string; sizeBytes: number }> {
    if (!existing || existing.phase !== 'saved' || !existing.assetId) return []
    const ids = decodeAssetIds(existing.assetId)
    const out: Array<{ id: string; mimeType: string; sizeBytes: number }> = []
    for (const id of ids) {
      const asset = this.assets.getById(id)
      if (!asset || asset.kind !== kind || asset.deletedAt) {
        throw new QueueTaskError('Muse 生成结果已被删除，请重新生成', 'muse_asset_missing', false)
      }
      out.push({ id: asset.id, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes })
    }
    return out
  }

  private imageRequestHash(config: ResolvedMuseConfig, model: string, input: MuseImageItemInput): string {
    const refHashes = input.referenceDataUrls.map((url) => createHash('sha256').update(url).digest('hex'))
    return createHash('sha256')
      .update(JSON.stringify([config.endpointFingerprint, model, input.prompt, input.size ?? null, refHashes]))
      .digest('hex')
  }

  private videoRequestHash(config: ResolvedMuseConfig, model: string | undefined, input: MuseVideoItemInput): string {
    const refHashes = input.referenceDataUrls.map((url) => createHash('sha256').update(url).digest('hex'))
    return createHash('sha256')
      .update(JSON.stringify([config.endpointFingerprint, model ?? null, input.prompt, input.durationSec ?? null, input.size ?? null, refHashes]))
      .digest('hex')
  }

  // ---- per-backend concurrency gate ----

  private async enterGate(backendId: string, limit: number, signal: AbortSignal): Promise<() => void> {
    const cap = Math.max(1, Math.trunc(limit))
    for (;;) {
      signal.throwIfAborted()
      const current = this.gates.get(backendId) ?? 0
      if (current < cap) {
        this.gates.set(backendId, current + 1)
        return () => this.releaseGate(backendId)
      }
      await new Promise<void>((resolve, reject) => {
        const list = this.waiters.get(backendId) ?? []
        const entry = () => {
          const index = list.indexOf(entry)
          if (index >= 0) list.splice(index, 1)
          resolve()
        }
        const onAbort = () => {
          const index = list.indexOf(entry)
          if (index >= 0) list.splice(index, 1)
          reject(new MuseApiError('已取消', undefined, false, 0, 'muse_cancelled'))
        }
        list.push(entry)
        this.waiters.set(backendId, list)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    }
  }

  private releaseGate(backendId: string): void {
    const current = (this.gates.get(backendId) ?? 1) - 1
    if (current <= 0) this.gates.delete(backendId)
    else this.gates.set(backendId, current)
    this.waiters.get(backendId)?.shift()?.()
  }
}

/** Map a MuseApiError (or any error) onto the queue's retry contract. */
export function toQueueError(cause: unknown): QueueTaskError {
  if (cause instanceof QueueTaskError) return cause
  if (cause instanceof MuseApiError) {
    return new QueueTaskError(cause.message, cause.code, cause.retryable, {}, cause.retryAfterMs)
  }
  if (cause instanceof Error && (cause.name === 'AbortError' || cause.name === 'TimeoutError')) {
    return new QueueTaskError('已取消', 'muse_cancelled', false)
  }
  const message = cause instanceof Error ? cause.message : String(cause)
  return new QueueTaskError(message, 'muse_generation', true)
}

function encodeAssetIds(ids: string[]): string {
  return ids.join(',')
}

function decodeAssetIds(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter(Boolean)
}

function extensionOf(mimeType: string): string {
  const sub = mimeType.split('/')[1]?.toLowerCase()
  if (sub === 'jpeg' || sub === 'jpg') return '.jpg'
  if (sub === 'webp') return '.webp'
  return '.png'
}
