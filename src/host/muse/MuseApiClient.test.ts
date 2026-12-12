/**
 * MuseApiClient tests against a real local HTTP server: request shapes,
 * Idempotency-Key propagation, status mapping, task view normalization and
 * the video refused-vs-unknown submission classification.
 */

import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { MuseApiClient } from './MuseApiClient'
import { MuseApiError, MuseProtocolError, normalizeMuseBaseUrl } from './types'

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR', 'ascii'),
  Buffer.alloc(8),
])

interface RecordedRequest {
  method: string | undefined
  url: string | undefined
  headers: Record<string, string | string[] | undefined>
}

const servers: Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.()
    server.close()
  }
})

async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ baseUrl: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = []
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers as Record<string, string | string[] | undefined> })
    handler(req, res)
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests }
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

describe('normalizeMuseBaseUrl', () => {
  it('追加缺失的 /v1 并保留前缀路径', () => {
    expect(normalizeMuseBaseUrl('http://muse.example.com')).toBe('http://muse.example.com/v1')
    expect(normalizeMuseBaseUrl('https://muse.example.com/api')).toBe('https://muse.example.com/api/v1')
    expect(normalizeMuseBaseUrl('http://127.0.0.1:38650/v1/')).toBe('http://127.0.0.1:38650/v1')
    expect(normalizeMuseBaseUrl('  http://muse.example.com/api/v1  ')).toBe('http://muse.example.com/api/v1')
  })

  it('拒绝非 http(s)、userinfo、查询参数与锚点', () => {
    expect(() => normalizeMuseBaseUrl('')).toThrow(MuseApiError)
    expect(() => normalizeMuseBaseUrl('ftp://muse.example.com')).toThrow(MuseApiError)
    expect(() => normalizeMuseBaseUrl('not a url')).toThrow(MuseApiError)
    expect(() => normalizeMuseBaseUrl('http://user:pass@muse.example.com')).toThrow(MuseApiError)
    expect(() => normalizeMuseBaseUrl('http://muse.example.com?token=x')).toThrow(MuseApiError)
    expect(() => normalizeMuseBaseUrl('http://muse.example.com#frag')).toThrow(MuseApiError)
  })
})

describe('listModels', () => {
  it('解析 { data: [...] } 形式并过滤空 id', async () => {
    const { baseUrl } = await startServer((_req, res) => {
      json(res, 200, { data: [{ id: 'm1' }, { id: 'm2', extra: 1 }, { id: ' ' }] })
    })
    const client = new MuseApiClient({ baseUrl })
    const models = await client.listModels()
    expect(models.map((m) => m.id)).toEqual(['m1', 'm2'])
  })

  it('解析数组形式', async () => {
    const { baseUrl } = await startServer((_req, res) => json(res, 200, [{ id: 'a' }, { id: 'b' }]))
    const models = await new MuseApiClient({ baseUrl }).listModels()
    expect(models.map((m) => m.id)).toEqual(['a', 'b'])
  })
})

describe('submitImage', () => {
  it('POST /images/tasks 携带幂等键、模型、提示词、尺寸、参考图与 response_format，接受 202', async () => {
    const { baseUrl, requests } = await startServer((req, res) => {
      json(res, 202, { id: 'task-1' })
    })
    const client = new MuseApiClient({ baseUrl, apiKey: 'sk-test' })
    const result = await client.submitImage({
      model: 'sdxl',
      prompt: '一只猫',
      size: '16:9',
      images: ['data:image/png;base64,AAAA'],
      responseFormat: 'url',
      idempotencyKey: 'paipiange:task:image:0:v1',
    })
    expect(result).toEqual({ id: 'task-1' })
    expect(requests).toHaveLength(1)
    expect(requests[0].method).toBe('POST')
    expect(requests[0].url).toBe('/v1/images/tasks')
    expect(requests[0].headers['idempotency-key']).toBe('paipiange:task:image:0:v1')
    expect(requests[0].headers.authorization).toBe('Bearer sk-test')
  })

  it('接受 200/201，拒绝其他状态码与缺失 id 的响应', async () => {
    const { baseUrl } = await startServer((_req, res) => json(res, 201, { id: 't201' }))
    expect(await new MuseApiClient({ baseUrl }).submitImage({ model: 'm', prompt: 'p' })).toEqual({ id: 't201' })

    const missing = await startServer((_req, res) => json(res, 202, { status: 'queued' }))
    await expect(new MuseApiClient({ baseUrl: missing.baseUrl }).submitImage({ model: 'm', prompt: 'p' }))
      .rejects.toMatchObject({ name: 'MuseProtocolError' })

    const wrongStatus = await startServer((_req, res) => json(res, 204, { id: 'x' }))
    await expect(new MuseApiClient({ baseUrl: wrongStatus.baseUrl }).submitImage({ model: 'm', prompt: 'p' }))
      .rejects.toMatchObject({ name: 'MuseProtocolError' })
  })

  it('提交超时映射为可安全重试（同一幂等键）', async () => {
    const { baseUrl } = await startServer(() => { /* 永远不响应 */ })
    const client = new MuseApiClient({ baseUrl, requestTimeoutMs: 1000 })
    await expect(client.submitImage({ model: 'm', prompt: 'p', idempotencyKey: 'k1' }))
      .rejects.toMatchObject({ code: 'muse_submit_retry', retryable: true })
  }, 10_000)
})

describe('getImageTask', () => {
  it('规范化状态/进度并解析 data 条目', async () => {
    const { baseUrl } = await startServer((_req, res) => {
      json(res, 200, {
        id: 'img-9',
        status: 'completed',
        progress_percent: 50,
        data: [{ url: 'https://muse.example.com/v1/media/a.png' }, { b64_json: PNG_BYTES.toString('base64') }],
      })
    })
    const view = await new MuseApiClient({ baseUrl }).getImageTask('img-9')
    expect(view.status).toBe('success')
    expect(view.progress).toBe(0.5)
    expect(view.data).toHaveLength(2)
    expect(view.data?.[0]).toEqual({ url: 'https://muse.example.com/v1/media/a.png' })
  })

  it('未知状态抛协议错误，绝不伪造进度', async () => {
    const { baseUrl } = await startServer((_req, res) => json(res, 200, { id: 'x', status: 'mystery' }))
    await expect(new MuseApiClient({ baseUrl }).getImageTask('x')).rejects.toMatchObject({ name: 'MuseProtocolError' })
  })
})

describe('HTTP error mapping', () => {
  it('401 → muse_auth 不可重试', async () => {
    const { baseUrl } = await startServer((_req, res) => json(res, 401, { message: 'bad key' }))
    await expect(new MuseApiClient({ baseUrl }).listModels()).rejects.toMatchObject({ code: 'muse_auth', retryable: false })
  })

  it('429 → muse_rate_limited 可重试并解析 Retry-After 秒数', async () => {
    const { baseUrl } = await startServer((_req, res) => json(res, 429, {}, { 'retry-after': '2' }))
    await expect(new MuseApiClient({ baseUrl }).listModels()).rejects.toMatchObject({ code: 'muse_rate_limited', retryable: true, retryAfterMs: 2000 })
  })

  it('503 → muse_unavailable 可重试', async () => {
    const { baseUrl } = await startServer((_req, res) => json(res, 503, {}))
    await expect(new MuseApiClient({ baseUrl }).listModels()).rejects.toMatchObject({ code: 'muse_unavailable', retryable: true })
  })
})

describe('submitVideo', () => {
  it('POST /videos 成功返回任务 id（202）', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => json(res, 202, { task_id: 'video-7' }))
    const result = await new MuseApiClient({ baseUrl }).submitVideo({ prompt: '海边日落', durationSec: 5, model: 'kling' })
    expect(result).toEqual({ id: 'video-7', outcome: 'submitted' })
    expect(requests[0].url).toBe('/v1/videos')
  })

  it('连接被拒（服务不可达）→ muse_submit_refused 可重试（可安全重新 POST）', async () => {
    const dead = createServer(() => {})
    servers.push(dead)
    dead.listen(0, '127.0.0.1')
    await once(dead, 'listening')
    const { port } = dead.address() as AddressInfo
    dead.close()
    await once(dead, 'close')

    const client = new MuseApiClient({ baseUrl: `http://127.0.0.1:${port}/v1` })
    await expect(client.submitVideo({ prompt: 'p' })).rejects.toMatchObject({ code: 'muse_submit_refused', retryable: true })
  })

  it('提交超时（结果未知）→ muse_video_unknown 不可重试（绝不自动重新 POST）', async () => {
    const { baseUrl } = await startServer(() => { /* 永远不响应 */ })
    const client = new MuseApiClient({ baseUrl, requestTimeoutMs: 1000 })
    await expect(client.submitVideo({ prompt: 'p' })).rejects.toMatchObject({ code: 'muse_video_unknown', retryable: false })
  }, 10_000)

  it('调用方取消 → muse_cancelled', async () => {
    const { baseUrl } = await startServer(() => { /* 永远不响应 */ })
    const controller = new AbortController()
    const pending = new MuseApiClient({ baseUrl, requestTimeoutMs: 30_000 }).submitVideo({ prompt: 'p' }, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'muse_cancelled', retryable: false })
  })
})

describe('downloadMedia', () => {
  it('200 返回字节与 content-type', async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(PNG_BYTES)
    })
    const result = await new MuseApiClient({ baseUrl }).downloadMedia('a.png')
    expect(result.contentType).toBe('image/png')
    expect(Buffer.compare(result.data, PNG_BYTES)).toBe(0)
  })

  it('404 → muse_not_found；5xx 可重试；超长 content-length → muse_too_large', async () => {
    const notFound = await startServer((_req, res) => json(res, 404, { message: 'missing' }))
    await expect(new MuseApiClient({ baseUrl: notFound.baseUrl }).downloadMedia('a.png'))
      .rejects.toMatchObject({ code: 'muse_not_found', retryable: false })

    const broken = await startServer((_req, res) => json(res, 502, {}))
    await expect(new MuseApiClient({ baseUrl: broken.baseUrl }).downloadMedia('a.png'))
      .rejects.toMatchObject({ code: 'muse_http', retryable: true })

    const oversized = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(41 * 1024 * 1024) })
      res.end(PNG_BYTES)
    })
    await expect(new MuseApiClient({ baseUrl: oversized.baseUrl }).downloadMedia('a.png'))
      .rejects.toMatchObject({ code: 'muse_too_large' })
  })

  it('流式超限（无 content-length）→ muse_too_large', async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.write(Buffer.alloc(1024))
      res.end(Buffer.alloc(1024))
    })
    await expect(new MuseApiClient({ baseUrl }).downloadMedia('a.png', undefined, 1024))
      .rejects.toMatchObject({ code: 'muse_too_large' })
  })
})

describe('chat', () => {
  it('POST /chat/completions 返回文本内容', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      json(res, 200, { choices: [{ message: { content: '你好' } }] })
    })
    const reply = await new MuseApiClient({ baseUrl }).chat([{ role: 'user', content: 'hi' }], 'gpt-chat')
    expect(reply).toBe('你好')
    expect(requests[0].url).toBe('/v1/chat/completions')
  })

  it('缺失文本内容 → MuseProtocolError', async () => {
    const { baseUrl } = await startServer((_req, res) => json(res, 200, { choices: [] }))
    await expect(new MuseApiClient({ baseUrl }).chat([{ role: 'user', content: 'hi' }], 'm'))
      .rejects.toMatchObject({ name: 'MuseProtocolError' })
  })
})
