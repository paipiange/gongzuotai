/**
 * MuseMediaService security tests: origin-bound downloads, filename reduction,
 * traversal/double-encoding rejection, magic-byte validation and the minimal
 * MP4 probe (mvhd/tkhd/stts offsets verified with hand-built boxes).
 */

import { once } from 'node:events'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { MuseApiClient } from './MuseApiClient'
import { MuseMediaService, probeMp4, validateMuseImageBuffer, validateMuseVideoBuffer } from './MuseMediaService'
import { MuseApiError } from './types'

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(4),
  Buffer.from('IHDR', 'ascii'),
  Buffer.alloc(8),
])
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(4)])
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4), Buffer.from('WEBP', 'ascii'), Buffer.alloc(4)])
const HTML_BYTES = Buffer.from('<!DOCTYPE html><html><body>error</body></html>')

const servers: Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.()
    server.close()
  }
})

async function startServer(handler: (url: string | undefined, res: ServerResponse) => void): Promise<{ baseUrl: string; media: MuseMediaService }> {
  const server = createServer((req, res) => handler(req.url, res))
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}/v1`
  return { baseUrl, media: new MuseMediaService(new MuseApiClient({ baseUrl })) }
}

describe('downloadImageResult 下载攻击面', () => {
  it('同源 /v1/media/{filename} 正常下载并校验图片字节', async () => {
    const { baseUrl, media } = await startServer((url, res) => {
      expect(url).toBe('/v1/media/pic.png')
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(PNG_BYTES)
    })
    const result = await media.downloadImageResult(`${baseUrl}/media/pic.png`)
    expect(result.mimeType).toBe('image/png')
    expect(Buffer.compare(result.data, PNG_BYTES)).toBe(0)
  })

  it('裸文件名与 /media/{filename} 相对路径均可接受', async () => {
    const { baseUrl, media } = await startServer((url, res) => {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(PNG_BYTES)
    })
    expect((await media.downloadImageResult('pic.png')).mimeType).toBe('image/png')
    expect((await media.downloadImageResult('/media/pic.png')).mimeType).toBe('image/png')
    expect(baseUrl).toContain('/v1')
  })

  it('拒绝跨源绝对 URL', async () => {
    const { media } = await startServer(() => {})
    await expect(media.downloadImageResult('https://evil.example.com/media/pic.png'))
      .rejects.toMatchObject({ code: 'muse_media_origin' })
  })

  it('拒绝 userinfo、查询参数与锚点', async () => {
    const { baseUrl, media } = await startServer(() => {})
    await expect(media.downloadImageResult('http://user:pass@127.0.0.1:1/media/a.png')).rejects.toThrow(MuseApiError)
    await expect(media.downloadImageResult(`${baseUrl}/media/a.png?token=x`)).rejects.toMatchObject({ code: 'muse_media_invalid' })
    await expect(media.downloadImageResult(`${baseUrl}/media/a.png#frag`)).rejects.toMatchObject({ code: 'muse_media_invalid' })
  })

  it('拒绝路径穿越与双重编码', async () => {
    const { baseUrl, media } = await startServer(() => {})
    await expect(media.downloadImageResult(`${baseUrl}/media/../secret.png`)).rejects.toThrow(MuseApiError)
    await expect(media.downloadImageResult(`${baseUrl}/media/%2e%2e/secret.png`)).rejects.toThrow(MuseApiError)
    await expect(media.downloadImageResult(`${baseUrl}/media/%252e%252e/secret.png`)).rejects.toMatchObject({ code: 'muse_media_invalid' })
    await expect(media.downloadImageResult(`${baseUrl}/v1/media/../../etc/passwd`)).rejects.toThrow(MuseApiError)
  })

  it('拒绝把 HTML 错误页当作图片（魔数校验）', async () => {
    const { baseUrl, media } = await startServer((_url, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(HTML_BYTES)
    })
    await expect(media.downloadImageResult(`${baseUrl}/media/fake.png`)).rejects.toMatchObject({ code: 'muse_media_invalid' })
  })

  it('拒绝 MIME 声明与实际内容不一致', async () => {
    const { baseUrl, media } = await startServer((_url, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(PNG_BYTES)
    })
    await expect(media.downloadImageResult(`${baseUrl}/media/lie.png`)).rejects.toMatchObject({ code: 'muse_media_invalid' })
  })
})

describe('validateMuseImageBuffer', () => {
  it('识别 PNG / JPEG / WebP 魔数', () => {
    expect(validateMuseImageBuffer(PNG_BYTES)).toBe('image/png')
    expect(validateMuseImageBuffer(JPEG_BYTES)).toBe('image/jpeg')
    expect(validateMuseImageBuffer(WEBP_BYTES)).toBe('image/webp')
  })

  it('拒绝垃圾字节与空缓冲', () => {
    expect(() => validateMuseImageBuffer(Buffer.from('not an image'))).toThrow(MuseApiError)
    expect(() => validateMuseImageBuffer(Buffer.alloc(0))).toThrow(MuseApiError)
  })
})

describe('validateMuseVideoBuffer', () => {
  it('接受 ftyp 开头的 MP4 字节', () => {
    const mp4 = Buffer.alloc(16)
    Buffer.from('ftyp', 'ascii').copy(mp4, 4)
    expect(validateMuseVideoBuffer(mp4, 'video/mp4')).toBe('video/mp4')
  })

  it('拒绝非 MP4 内容与 MIME 不一致', () => {
    expect(() => validateMuseVideoBuffer(Buffer.from('garbage'), 'video/mp4')).toThrow(MuseApiError)
    expect(() => validateMuseVideoBuffer(Buffer.alloc(16), 'text/html')).toThrow(MuseApiError)
  })
})

/** 手工构造一个最小 MP4：ftyp + moov(mvhd + trak(tkhd + mdia(minf(stbl(stts)))))。 */
function buildProbeMp4(): Buffer {
  const box = (type: string, payload: Buffer): Buffer => {
    const size = Buffer.alloc(4)
    size.writeUInt32BE(payload.length + 8)
    return Buffer.concat([size, Buffer.from(type, 'ascii'), payload])
  }

  // mvhd v0: version+flags(4) + creation(4) + modification(4) + timescale(4) + duration(4)
  const mvhdPayload = Buffer.alloc(20)
  mvhdPayload.writeUInt32BE(1000, 12) // timescale
  mvhdPayload.writeUInt32BE(3000, 16) // duration → 3s
  const mvhd = box('mvhd', mvhdPayload)

  // tkhd v0: version+flags(4) + 20 字节时间/track 字段 + reserved(8) + layer/alt/vol/reserved(8) + matrix(36) + width/height(8)
  const tkhdPayload = Buffer.alloc(84)
  tkhdPayload.writeUInt32BE(1920 << 16, 76) // width 16.16
  tkhdPayload.writeUInt32BE(1080 << 16, 80) // height 16.16
  const tkhd = box('tkhd', tkhdPayload)

  // stts: version+flags(4) + entry_count(4) + entries(count, delta)
  const sttsPayload = Buffer.alloc(16)
  sttsPayload.writeUInt32BE(1, 4) // entry count
  sttsPayload.writeUInt32BE(1, 8) // sample count
  sttsPayload.writeUInt32BE(40, 12) // delta 40/1000s → 25 fps
  const stts = box('stts', sttsPayload)

  const stbl = box('stbl', stts)
  const minf = box('minf', stbl)
  const mdia = box('mdia', minf)
  const trak = box('trak', Buffer.concat([tkhd, mdia]))
  const moov = box('moov', Buffer.concat([mvhd, trak]))
  const ftyp = box('ftyp', Buffer.from('isom', 'ascii'))
  return Buffer.concat([ftyp, moov])
}

describe('probeMp4', () => {
  it('从 mvhd/tkhd/stts 提取时长、宽高与帧率', () => {
    const probe = probeMp4(buildProbeMp4())
    expect(probe.durationSec).toBe(3)
    expect(probe.width).toBe(1920)
    expect(probe.height).toBe(1080)
    expect(probe.fps).toBe(25)
  })

  it('畸形盒子不抛错，元数据留空', () => {
    expect(probeMp4(Buffer.from('junk'))).toEqual({})
  })
})
