/**
 * MuseTaskService checkpoint/state-machine tests with a mock Muse HTTP server:
 * idempotent image submission, saved-asset reuse, request-hash mismatch,
 * reference order, crash recovery (abort then resume the SAME remote task),
 * batch partial failure, video refused/unknown classification, per-backend
 * concurrency gate and deleted-asset refusal.
 */

import { once } from 'node:events'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { QueueTaskError } from '../queue/GenerationQueue'
import { AssetRepository } from '../storage/assetRepository'
import { PaipiangeDatabase } from '../storage/database'
import { SettingsRepository } from '../storage/SettingsRepository'
import { MuseRemoteTaskRepository } from './MuseRemoteTaskRepository'
import { MuseTaskService } from './MuseTaskService'

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(4),
  Buffer.from('IHDR', 'ascii'),
  Buffer.alloc(8),
])

function mp4Bytes(): Buffer {
  const box = (type: string, payload: Buffer): Buffer => {
    const size = Buffer.alloc(4)
    size.writeUInt32BE(payload.length + 8)
    return Buffer.concat([size, Buffer.from(type, 'ascii'), payload])
  }
  const ftyp = box('ftyp', Buffer.from('isom', 'ascii'))
  const mvhdPayload = Buffer.alloc(20)
  mvhdPayload.writeUInt32BE(1000, 12)
  mvhdPayload.writeUInt32BE(3000, 16)
  const tkhdPayload = Buffer.alloc(84)
  tkhdPayload.writeUInt32BE(1920 << 16, 76)
  tkhdPayload.writeUInt32BE(1080 << 16, 80)
  const moov = box('moov', Buffer.concat([box('mvhd', mvhdPayload), box('trak', box('tkhd', tkhdPayload))]))
  return Buffer.concat([ftyp, moov])
}

interface MockMuse {
  baseUrl: string
  requests: Array<{ method: string | undefined; url: string | undefined; body: unknown }>
  postCount: number
}

const servers: Server[] = []
const temporaryRoots: string[] = []
const openStorages: Array<{ close: () => void }> = []

afterEach(() => {
  for (const storage of openStorages.splice(0)) {
    try { storage.close() } catch { /* already closed */ }
  }
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.()
    server.close()
  }
  for (const root of temporaryRoots.splice(0)) {
    if (root.startsWith(tmpdir())) rmSync(root, { recursive: true, force: true })
  }
})

async function startMockMuse(
  handler: (req: { method?: string; url?: string; body: unknown }, res: ServerResponse) => void,
): Promise<MockMuse> {
  const requests: MockMuse['requests'] = []
  const mock: MockMuse = { baseUrl: '', requests, postCount: 0 }
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      let body: unknown = null
      if (chunks.length > 0) {
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = null }
      }
      const record = { method: req.method, url: req.url, body }
      requests.push(record)
      if (req.method === 'POST') mock.postCount += 1
      handler(record, res)
    })
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  mock.baseUrl = `http://127.0.0.1:${port}/v1`
  return mock
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function setup(mock: MockMuse, overrides: Partial<Parameters<SettingsRepository['createBackend']>[0]['muse']> = {}) {
  const root = join(tmpdir(), `paipiange-muse-task-test-${crypto.randomUUID()}`)
  temporaryRoots.push(root)
  const storage = await PaipiangeDatabase.open({ dataRoot: root })
  openStorages.push(storage)
  const settings = new SettingsRepository(storage.db)
  const assets = new AssetRepository(storage.db, storage.paths)
  const backend = settings.createBackend({
    name: '测试 Muse',
    kind: 'muse2api',
    muse: {
      baseUrl: mock.baseUrl,
      apiKey: 'sk-test',
      imageModel: 'sdxl',
      videoModel: 'kling',
      capabilities: { image: true, video: true, chat: false },
      concurrency: 1,
      requestTimeoutMs: 5000,
      imageDeadlineMs: 60_000,
      videoDeadlineMs: 60_000,
      ...overrides,
    },
  })
  const jobs = new MuseRemoteTaskRepository(storage.db)
  const service = new MuseTaskService(storage.db, settings, assets)
  return { storage, settings, assets, backend, jobs, service }
}

function imageInput(backendId: string, index: number, prompt: string, refs: string[] = []): Parameters<MuseTaskService['runImageItem']>[0] {
  return {
    localTaskId: 'lt-1',
    index,
    backendId,
    prompt,
    referenceDataUrls: refs,
    sourceCreationId: null,
    signal: new AbortController().signal,
  }
}

function videoInput(backendId: string, prompt: string, signal = new AbortController().signal): Parameters<MuseTaskService['runVideoItem']>[0] {
  return { localTaskId: 'vt-1', backendId, prompt, durationSec: 5, referenceDataUrls: [], sourceCreationId: null, signal }
}

describe('MuseTaskService image items', () => {
  it('提交幂等键、轮询远端任务、下载并入库，checkpoint 落为 saved', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') json(res, 202, { id: 'remote-1' })
      else if (req.url?.includes('/media/')) {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(PNG_BYTES)
      } else json(res, 200, { id: 'remote-1', status: 'completed', data: [{ url: `${mock.baseUrl}/media/a.png` }] })
    })
    const { service, backend, jobs } = await setup(mock)
    const result = await service.runImageItem(imageInput(backend.id, 0, '一只猫'))

    expect(result.remoteTaskId).toBe('remote-1')
    expect(result.assets).toHaveLength(1)
    expect(result.assets[0].mimeType).toBe('image/png')
    const post = mock.requests.find((r) => r.method === 'POST')
    expect(post?.url).toBe('/v1/images/tasks')
    expect((post?.body as { model?: string }).model).toBe('sdxl')
    expect((post?.body as { prompt?: string }).prompt).toBe('一只猫')
    expect(jobs.get('lt-1', 'image:0')).toMatchObject({ phase: 'saved', remoteTaskId: 'remote-1' })
  })

  it('多参考图按序提交', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') json(res, 202, { id: 'r-ref' })
      else json(res, 200, { id: 'r-ref', status: 'completed', data: [{ b64_json: PNG_BYTES.toString('base64') }] })
    })
    const { service, backend } = await setup(mock)
    const refs = ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB']
    await service.runImageItem(imageInput(backend.id, 0, 'p', refs))
    const body = mock.requests.find((r) => r.method === 'POST')?.body as { images?: string[] }
    expect(body.images).toEqual(refs)
  })

  it('已保存的 checkpoint 直接复用资产，不再发任何请求', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') json(res, 202, { id: 'remote-2' })
      else json(res, 200, { id: 'remote-2', status: 'completed', data: [{ b64_json: PNG_BYTES.toString('base64') }] })
    })
    const { service, backend } = await setup(mock)
    const first = await service.runImageItem(imageInput(backend.id, 0, 'p'))
    const countAfterFirst = mock.requests.length
    const second = await service.runImageItem(imageInput(backend.id, 0, 'p'))
    expect(mock.requests).toHaveLength(countAfterFirst)
    expect(second.assets.map((a) => a.id)).toEqual(first.assets.map((a) => a.id))
    expect(second.remoteTaskId).toBe('remote-2')
  })

  it('请求参数变化 → muse_request_changed 不可重试', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') json(res, 202, { id: 'r-3' })
      else json(res, 200, { id: 'r-3', status: 'completed', data: [{ b64_json: PNG_BYTES.toString('base64') }] })
    })
    const { service, backend } = await setup(mock)
    await service.runImageItem(imageInput(backend.id, 0, '原提示词'))
    await expect(service.runImageItem(imageInput(backend.id, 0, '改过的提示词')))
      .rejects.toMatchObject({ code: 'muse_request_changed', retryable: false })
  })

  it('批次部分成功：单张远端失败不影响其他 item', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') {
        const body = req.body as { prompt?: string }
        json(res, 202, { id: body?.prompt?.includes('坏') ? 'bad-item' : 'good-item' })
      } else if (req.url?.includes('bad-item')) {
        json(res, 200, { id: 'bad-item', status: 'failed', error: 'prompt rejected' })
      } else {
        json(res, 200, { id: 'good-item', status: 'completed', data: [{ b64_json: PNG_BYTES.toString('base64') }] })
      }
    })
    const { service, backend } = await setup(mock)
    const good = await service.runImageItem(imageInput(backend.id, 0, '好的'))
    await expect(service.runImageItem(imageInput(backend.id, 1, '坏的')))
      .rejects.toMatchObject({ code: 'muse_remote_failed', retryable: false })
    expect(good.assets).toHaveLength(1)
  })

  it('Host 重启恢复：中断后重跑轮询同一个远端任务 id，绝不重复提交', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') {
        json(res, 202, { id: 'remote-9' })
        return
      }
      // 轮询延迟响应，保证第一次运行在轮询途中被 abort。
      setTimeout(() => json(res, 200, { id: 'remote-9', status: 'completed', data: [{ b64_json: PNG_BYTES.toString('base64') }] }), 200)
    })
    const { service, backend, jobs } = await setup(mock)

    // 第一次运行：POST 受理后立刻取消，模拟 Host 在提交成功、轮询前崩溃。
    const controller = new AbortController()
    const firstRun = service.runImageItem({ ...imageInput(backend.id, 0, 'p'), signal: controller.signal })
    while (mock.postCount === 0) await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await expect(firstRun).rejects.toMatchObject({ code: 'muse_cancelled' })
    expect(jobs.get('lt-1', 'image:0')?.remoteTaskId).toBe('remote-9')

    // 第二次运行：同一参数 → 跳过提交，直接轮询远端并完成。
    const resumed = await service.runImageItem(imageInput(backend.id, 0, 'p'))
    expect(mock.postCount).toBe(1)
    expect(resumed.remoteTaskId).toBe('remote-9')
    expect(resumed.assets).toHaveLength(1)
  })

  it('生成结果资产被删除后重跑 → muse_asset_missing，绝不静默重新生成', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') json(res, 202, { id: 'r-del' })
      else json(res, 200, { id: 'r-del', status: 'completed', data: [{ b64_json: PNG_BYTES.toString('base64') }] })
    })
    const { service, backend, assets } = await setup(mock)
    const first = await service.runImageItem(imageInput(backend.id, 0, 'p'))
    expect(assets.softDelete(first.assets[0].id)).toBe(true)
    await expect(service.runImageItem(imageInput(backend.id, 0, 'p')))
      .rejects.toMatchObject({ code: 'muse_asset_missing', retryable: false })
  })
})

describe('MuseTaskService video items', () => {
  it('提交 → 轮询 → 下载 content → 入库 MP4（含宽高探测）', async () => {
    const mock = await startMockMuse((req, res) => {
      if (req.method === 'POST') json(res, 202, { task_id: 'v-1' })
      else if (req.url?.endsWith('/content')) {
        res.writeHead(200, { 'content-type': 'video/mp4' })
        res.end(mp4Bytes())
      } else json(res, 200, { id: 'v-1', status: 'completed' })
    })
    const { service, backend, jobs, assets } = await setup(mock)
    const result = await service.runVideoItem(videoInput(backend.id, '海边日落'))
    expect(result.remoteTaskId).toBe('v-1')
    expect(result.width).toBe(1920)
    expect(result.height).toBe(1080)
    expect(assets.getById(result.assetId)).toMatchObject({ kind: 'file', mimeType: 'video/mp4' })
    expect(jobs.get('vt-1', 'video:0')).toMatchObject({ phase: 'saved', remoteTaskId: 'v-1' })
  })

  it('服务不可达 → muse_submit_refused 可重试，checkpoint 回 prepared', async () => {
    const dead = createServer(() => {})
    servers.push(dead)
    dead.listen(0, '127.0.0.1')
    await once(dead, 'listening')
    const { port } = dead.address() as AddressInfo
    dead.close()
    await once(dead, 'close')

    const mock: MockMuse = { baseUrl: `http://127.0.0.1:${port}/v1`, requests: [], postCount: 0 }
    const { service, backend, jobs } = await setup(mock)
    await expect(service.runVideoItem(videoInput(backend.id, 'p')))
      .rejects.toMatchObject({ code: 'muse_submit_refused', retryable: true })
    expect(jobs.get('vt-1', 'video:0')?.phase).toBe('prepared')
  })

  it('提交超时（结果未知）→ muse_video_unknown 不可重试，且重跑继续拒绝、绝不重新 POST', async () => {
    const mock = await startMockMuse(() => { /* 永远不响应 */ })
    const { service, backend, jobs } = await setup(mock, { requestTimeoutMs: 1000 })

    await expect(service.runVideoItem(videoInput(backend.id, 'p')))
      .rejects.toMatchObject({ code: 'muse_video_unknown', retryable: false })
    expect(jobs.get('vt-1', 'video:0')?.phase).toBe('unknown')

    await expect(service.runVideoItem(videoInput(backend.id, 'p')))
      .rejects.toMatchObject({ code: 'muse_video_unknown', retryable: false })
    expect(mock.postCount).toBe(1)
  }, 15_000)
})

describe('MuseTaskService 并发闸门', () => {
  it('同一后端并发上限为 1 时，第二个 item 排队等待', async () => {
    let active = 0
    let maxActive = 0
    const mock = await startMockMuse((req, res) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      const finish = () => {
        active -= 1
        if (req.method === 'POST') json(res, 202, { id: `r-${(req.body as { prompt?: string }).prompt}` })
        else json(res, 200, { id: 'x', status: 'completed', data: [{ b64_json: PNG_BYTES.toString('base64') }] })
      }
      setTimeout(finish, 120)
    })
    const { service, backend } = await setup(mock, { concurrency: 1 })
    const [a, b] = await Promise.all([
      service.runImageItem(imageInput(backend.id, 0, '甲')),
      service.runImageItem(imageInput(backend.id, 1, '乙')),
    ])
    expect(a.assets).toHaveLength(1)
    expect(b.assets).toHaveLength(1)
    expect(maxActive).toBe(1)
  })
})

describe('MuseTaskService 后端校验', () => {
  it('后端缺失 → muse_backend_missing；能力未启用 → muse_capability', async () => {
    const mock = await startMockMuse(() => {})
    const { service, backend } = await setup(mock, { capabilities: { image: false, video: true, chat: false } })
    await expect(service.runImageItem(imageInput(backend.id, 0, 'p')))
      .rejects.toMatchObject({ code: 'muse_capability', retryable: false })
    await expect(service.runImageItem(imageInput('不存在的后端', 0, 'p')))
      .rejects.toMatchObject({ code: 'muse_backend_missing', retryable: false })
  })
})
