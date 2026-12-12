/**
 * MuseRemoteTaskRepository: persists per-item remote job checkpoints in
 * `muse_remote_jobs`. This is a mapping table between local queue work and
 * remote Muse2API tasks — not a second task queue. It survives Host restarts
 * so recovery polls the original remote task id instead of re-submitting.
 */

import type Database from 'better-sqlite3'
import type { MusePhase } from './types'

export interface MuseRemoteJobRow {
  localTaskId: string
  itemKey: string
  backendId: string
  endpointFingerprint: string
  requestHash: string
  idempotencyKey: string
  remoteTaskId: string | null
  phase: MusePhase
  remoteStatus: string | null
  assetId: string | null
  lastErrorCode: string | null
  createdAt: string
  updatedAt: string
}

interface DbRow {
  local_task_id: string
  item_key: string
  backend_id: string
  endpoint_fingerprint: string
  request_hash: string
  idempotency_key: string
  remote_task_id: string | null
  phase: string
  remote_status: string | null
  asset_id: string | null
  last_error_code: string | null
  created_at: string
  updated_at: string
}

export class MuseRemoteTaskRepository {
  constructor(private readonly db: Database.Database) {}

  get(localTaskId: string, itemKey: string): MuseRemoteJobRow | null {
    const row = this.db.prepare(
      'SELECT * FROM muse_remote_jobs WHERE local_task_id = ? AND item_key = ?',
    ).get(localTaskId, itemKey) as DbRow | undefined
    return row ? mapRow(row) : null
  }

  listByLocalTask(localTaskId: string): MuseRemoteJobRow[] {
    const rows = this.db.prepare(
      'SELECT * FROM muse_remote_jobs WHERE local_task_id = ? ORDER BY item_key ASC',
    ).all(localTaskId) as DbRow[]
    return rows.map(mapRow)
  }

  /** Insert-or-update a checkpoint. Returns the stored row. */
  upsert(input: {
    localTaskId: string
    itemKey: string
    backendId: string
    endpointFingerprint: string
    requestHash: string
    idempotencyKey: string
    phase: MusePhase
    remoteTaskId?: string | null
    remoteStatus?: string | null
    assetId?: string | null
    lastErrorCode?: string | null
  }): MuseRemoteJobRow {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO muse_remote_jobs (
        local_task_id, item_key, backend_id, endpoint_fingerprint, request_hash,
        idempotency_key, remote_task_id, phase, remote_status, asset_id, last_error_code,
        created_at, updated_at
      ) VALUES (
        @localTaskId, @itemKey, @backendId, @endpointFingerprint, @requestHash,
        @idempotencyKey, @remoteTaskId, @phase, @remoteStatus, @assetId, @lastErrorCode,
        @now, @now
      )
      ON CONFLICT(local_task_id, item_key) DO UPDATE SET
        backend_id = excluded.backend_id,
        endpoint_fingerprint = excluded.endpoint_fingerprint,
        request_hash = excluded.request_hash,
        idempotency_key = excluded.idempotency_key,
        remote_task_id = COALESCE(excluded.remote_task_id, muse_remote_jobs.remote_task_id),
        phase = excluded.phase,
        remote_status = excluded.remote_status,
        asset_id = COALESCE(excluded.asset_id, muse_remote_jobs.asset_id),
        last_error_code = excluded.last_error_code,
        updated_at = excluded.updated_at
    `).run({
      ...input,
      remoteTaskId: input.remoteTaskId ?? null,
      remoteStatus: input.remoteStatus ?? null,
      assetId: input.assetId ?? null,
      lastErrorCode: input.lastErrorCode ?? null,
      now,
    })
    return this.get(input.localTaskId, input.itemKey) as MuseRemoteJobRow
  }

  updatePhase(localTaskId: string, itemKey: string, patch: { phase: MusePhase; remoteStatus?: string | null; assetId?: string | null; lastErrorCode?: string | null }): boolean {
    const now = new Date().toISOString()
    const run = this.db.prepare(`
      UPDATE muse_remote_jobs SET
        phase = @phase,
        remote_status = COALESCE(@remoteStatus, remote_status),
        asset_id = COALESCE(@assetId, asset_id),
        last_error_code = COALESCE(@lastErrorCode, last_error_code),
        updated_at = @now
      WHERE local_task_id = @localTaskId AND item_key = @itemKey
    `).run({
      localTaskId,
      itemKey,
      phase: patch.phase,
      remoteStatus: patch.remoteStatus ?? null,
      assetId: patch.assetId ?? null,
      lastErrorCode: patch.lastErrorCode ?? null,
      now,
    })
    return run.changes === 1
  }

  /** Remove every checkpoint of a local task (e.g. user explicitly regenerates). */
  deleteByLocalTask(localTaskId: string): number {
    return this.db.prepare('DELETE FROM muse_remote_jobs WHERE local_task_id = ?').run(localTaskId).changes
  }
}

function mapRow(row: DbRow): MuseRemoteJobRow {
  return {
    localTaskId: row.local_task_id,
    itemKey: row.item_key,
    backendId: row.backend_id,
    endpointFingerprint: row.endpoint_fingerprint,
    requestHash: row.request_hash,
    idempotencyKey: row.idempotency_key,
    remoteTaskId: row.remote_task_id,
    phase: row.phase as MusePhase,
    remoteStatus: row.remote_status,
    assetId: row.asset_id,
    lastErrorCode: row.last_error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}
