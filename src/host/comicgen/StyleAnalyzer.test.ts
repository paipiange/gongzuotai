import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PaipiangeDatabase } from '../storage/database'
import { SettingsRepository } from '../storage/SettingsRepository'
import { AssetRepository } from '../storage/assetRepository'
import { ComicError } from './types'
import { analyzeComicStyle } from './StyleAnalyzer'

const tempDirs: string[] = []
const servers: ReturnType<typeof createServer>[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})

const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000001049444154789c63f8cfc0f01f04180000040001c69c5b220000000049454e44ae426082',
  'hex',
)

describe('analyzeComicStyle with Muse2API text backend', () => {
  it('纯文字风格描述走 Muse2API 聊天后端（/v1/chat/completions + Bearer key + chatModel）', async () => {
    const hits: Array<{ path: string; auth: string | null; body: Record<string, unknown> }> = []
    const server = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        hits.push({ path: req.url ?? '', auth: req.headers.authorization ?? null, body: JSON.parse(raw || '{}') })
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({
            name: '水墨手绘风',
            colors: '青绿主色',
            lines: '细描边',
            prompts: { positive: 'ink wash style' },
          }) } }],
        }))
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    const dir = mkdtempSync(join(tmpdir(), 'paipiange-style-muse-'))
    tempDirs.push(dir)
    const storage = await PaipiangeDatabase.open({ dataRoot: dir })
    const settings = new SettingsRepository(storage.db)
    const assets = new AssetRepository(storage.db, storage.paths)
    const muse = settings.createBackend({
      name: '本机 Muse2API',
      kind: 'muse2api',
      muse: {
        baseUrl: base,
        apiKey: 'm2a-key',
        imageModel: 'muse-image',
        videoModel: 'muse-video',
        chatModel: 'muse-spark',
        capabilities: { image: true, video: true, chat: true },
        concurrency: 1,
        requestTimeoutMs: 30_000,
        imageDeadlineMs: 600_000,
        videoDeadlineMs: 1_200_000,
      },
    })

    const result = await analyzeComicStyle(
      { settings, assets },
      { description: '青绿山水水墨风', textBackendId: muse.id },
    )
    expect(result.name).toBe('水墨手绘风')
    expect(result.usedVision).toBe(false)
    expect(result.notice).toBeUndefined()
    expect(hits).toHaveLength(1)
    expect(hits[0].path).toBe('/v1/chat/completions')
    expect(hits[0].auth).toBe('Bearer m2a-key')
    expect(hits[0].body.model).toBe('muse-spark')
    storage.close()
  })

  it('有参考图且无多模态后端时拒绝把图发给 Muse2API（无视觉能力）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paipiange-style-muse-novision-'))
    tempDirs.push(dir)
    const storage = await PaipiangeDatabase.open({ dataRoot: dir })
    const settings = new SettingsRepository(storage.db)
    const assets = new AssetRepository(storage.db, storage.paths)
    const asset = assets.save({ kind: 'image', name: 'ref.png', mimeType: 'image/png', data: VALID_PNG })
    settings.createBackend({
      name: '本机 Muse2API',
      kind: 'muse2api',
      muse: {
        baseUrl: 'http://127.0.0.1:18610',
        apiKey: 'm2a-key',
        imageModel: 'muse-image',
        videoModel: 'muse-video',
        chatModel: 'muse-spark',
        capabilities: { image: true, video: true, chat: true },
        concurrency: 1,
        requestTimeoutMs: 30_000,
        imageDeadlineMs: 600_000,
        videoDeadlineMs: 1_200_000,
      },
    })

    await expect(analyzeComicStyle(
      { settings, assets },
      { referenceAssetIds: [asset.id] },
    )).rejects.toMatchObject({ code: 'VISION_UNSUPPORTED' })
    storage.close()
  })
})
