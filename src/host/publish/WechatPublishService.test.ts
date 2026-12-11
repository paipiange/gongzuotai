import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { buildWechatComicHtml, decodeImageDataUrl, WechatPublishService } from './WechatPublishService'
import { WECHAT_SAFE_IMAGE_BYTES } from './wechatImageCompress'

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcInput = Buffer.concat([typeBuf, Buffer.from(data)])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, crcInput, crcBuf])
}

/** 生成一张合法且体积超过 2.5MB 的无压缩 PNG（用于测试 2MB 自动压缩链路）。 */
function makeOversizedPng(width = 1200, height = 720): Buffer {
  const rowBytes = 1 + width * 3
  const raw = Buffer.alloc(rowBytes * height)
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * rowBytes
    raw[rowOff] = 0
    for (let x = 0; x < width; x += 1) {
      const p = rowOff + 1 + x * 3
      raw[p] = (x * 255) / width
      raw[p + 1] = (y * 255) / height
      raw[p + 2] = ((x + y) * 3) & 0xff
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const idat = deflateSync(raw, { level: 0 })
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function jpegDataUrl(text: string): string {
  return ['data:', 'image/jpeg', ';base64,', Buffer.from(text).toString('base64')].join('')
}

describe('decodeImageDataUrl', () => {
  it('decodes supported images and preserves extension', () => {
    const decoded = decodeImageDataUrl(jpegDataUrl('hello'))
    expect(decoded.mimeType).toBe('image/jpeg')
    expect(decoded.extension).toBe('.jpg')
    expect(new TextDecoder().decode(decoded.data)).toBe('hello')
  })

  it('rejects unsupported and oversized data', () => {
    const unsupported = ['data:', 'text/plain', ';base64,', 'aA=='].join('')
    expect(() => decodeImageDataUrl(unsupported)).toThrow(/格式无效/)
    expect(() => decodeImageDataUrl(jpegDataUrl('hello'), 2)).toThrow(/不能超过/)
  })
})

describe('buildWechatComicHtml', () => {
  it('escapes user text and renders all images in order', () => {
    const html = buildWechatComicHtml({
      title: '<开心>',
      imageUrls: ['https://img/1', 'https://img/2'],
      captions: ['第一张 & 开心', '第二张'],
    })
    expect(html).toContain('&lt;开心&gt;')
    expect(html).toContain('第一张 &amp; 开心')
    expect(html.indexOf('https://img/1')).toBeLessThan(html.indexOf('https://img/2'))
    expect(html).not.toContain('<开心>')
  })
})

describe('WechatPublishService', () => {
  it('tests credentials through the official token endpoint', async () => {
    const calls: string[] = []
    const fakeFetch: typeof fetch = async (input) => {
      calls.push(String(input))
      return Response.json({ access_token: 'token-value', expires_in: 7200 })
    }
    const service = new WechatPublishService(() => ({ appId: 'wx-test', appSecret: 'private-secret' }), fakeFetch)
    await expect(service.testConnection()).resolves.toMatchObject({ ok: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('cgi-bin/token')
  })

  it('uploads images and cover before creating a draft', async () => {
    const calls: string[] = []
    let inlineIndex = 0
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      calls.push(url)
      if (url.includes('cgi-bin/token')) return Response.json({ access_token: 'token-value', expires_in: 7200 })
      if (url.includes('media/uploadimg')) {
        inlineIndex += 1
        return Response.json({ url: `https://mmbiz.qpic.cn/${inlineIndex}` })
      }
      if (url.includes('material/add_material')) return Response.json({ media_id: 'thumb-id' })
      if (url.includes('draft/add')) {
        const body = JSON.parse(String(init?.body)) as { articles: Array<{ content: string; thumb_media_id: string }> }
        expect(body.articles[0].content).toContain('https://mmbiz.qpic.cn/1')
        expect(body.articles[0].content).toContain('https://mmbiz.qpic.cn/2')
        expect(body.articles[0].thumb_media_id).toBe('thumb-id')
        return Response.json({ media_id: 'draft-id' })
      }
      throw new Error(`unexpected URL: ${url}`)
    }
    const service = new WechatPublishService(() => ({ appId: 'wx-test', appSecret: 'private-secret' }), fakeFetch)
    await expect(service.createDraft({
      title: '快乐漫画',
      images: [
        { dataUrl: jpegDataUrl('image-1'), caption: '第一张' },
        { dataUrl: jpegDataUrl('image-2'), caption: '第二张' },
      ],
      coverDataUrl: jpegDataUrl('cover'),
    })).resolves.toEqual({ mediaId: 'draft-id', imageCount: 2 })
    expect(calls.map((url) => url.match(/cgi-bin\/([^?]+)/)?.[1])).toEqual([
      'token',
      'media/uploadimg',
      'media/uploadimg',
      'material/add_material',
      'draft/add',
    ])
  })

  it('refreshes a persisted draft by media_id', async () => {
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('cgi-bin/token')) return Response.json({ access_token: 'token-value', expires_in: 7200 })
      if (url.includes('draft/get')) {
        expect(JSON.parse(String(init?.body))).toEqual({ media_id: 'draft-id' })
        return Response.json({ news_item: [{ title: '快乐漫画' }] })
      }
      throw new Error(`unexpected URL: ${url}`)
    }
    const service = new WechatPublishService(() => ({ appId: 'wx-test', appSecret: 'private-secret' }), fakeFetch)
    await expect(service.refreshDraft('draft-id')).resolves.toEqual({ exists: true, title: '快乐漫画', articleCount: 1 })
  })

  it('reuses cached image uploads on retry instead of re-uploading', async () => {
    let inlineUploads = 0
    let coverUploads = 0
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('cgi-bin/token')) return Response.json({ access_token: 'token-value', expires_in: 7200 })
      if (url.includes('media/uploadimg')) {
        inlineUploads += 1
        return Response.json({ url: `https://mmbiz.qpic.cn/${inlineUploads}` })
      }
      if (url.includes('material/add_material')) {
        coverUploads += 1
        return Response.json({ media_id: `thumb-${coverUploads}` })
      }
      if (url.includes('draft/add')) return Response.json({ media_id: 'draft-id' })
      throw new Error(`unexpected URL: ${url}`)
    }
    const service = new WechatPublishService(() => ({ appId: 'wx-test', appSecret: 'private-secret' }), fakeFetch)
    const input = {
      title: '快乐漫画',
      images: [{ dataUrl: jpegDataUrl('image-1'), caption: '第一张' }],
      coverDataUrl: jpegDataUrl('cover'),
    }
    await service.createDraft(input)
    // 第二次发布相同图片，应命中缓存，不再上传。
    await service.createDraft(input)
    expect(inlineUploads).toBe(1)
    expect(coverUploads).toBe(1)

    // 清空缓存后再次发布应重新上传。
    service.clearUploadCache()
    await service.createDraft(input)
    expect(inlineUploads).toBe(2)
    expect(coverUploads).toBe(2)
  })

  it('auto-compresses >2MB PNG inline images and non-JPEG covers to <= 1.85MB JPEG before upload', async () => {
    const bigPng = makeOversizedPng(1200, 720)
    expect(bigPng.byteLength).toBeGreaterThan(2 * 1024 * 1024)
    const bigPngDataUrl = `data:image/png;base64,${bigPng.toString('base64')}`

    const uploadedSizes: Array<{ endpoint: string; size: number; isJpeg: boolean }> = []
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('cgi-bin/token')) return Response.json({ access_token: 'token-value', expires_in: 7200 })
      if (url.includes('media/uploadimg') || url.includes('material/add_material')) {
        const form = init?.body as FormData
        const blob = form.get('media') as Blob
        const bytes = new Uint8Array(await blob.arrayBuffer())
        uploadedSizes.push({
          endpoint: url.includes('uploadimg') ? 'inline' : 'cover',
          size: bytes.byteLength,
          isJpeg: bytes[0] === 0xff && bytes[1] === 0xd8,
        })
        return url.includes('uploadimg')
          ? Response.json({ url: 'https://mmbiz.qpic.cn/compressed' })
          : Response.json({ media_id: 'thumb-compressed' })
      }
      if (url.includes('draft/add')) return Response.json({ media_id: 'draft-compressed' })
      throw new Error(`unexpected URL: ${url}`)
    }

    const service = new WechatPublishService(() => ({ appId: 'wx-test', appSecret: 'private-secret' }), fakeFetch)
    const res = await service.createArticleDraft({
      title: '大图压缩测试',
      contentHtml: '<p>图：<img src="__INLINE_0__" /></p>',
      inlineImages: [{ dataUrl: bigPngDataUrl }],
      coverDataUrl: bigPngDataUrl,
    })
    expect(res).toEqual({ mediaId: 'draft-compressed', imageCount: 1 })
    expect(uploadedSizes).toHaveLength(2)
    for (const item of uploadedSizes) {
      expect(item.isJpeg).toBe(true)
      expect(item.size).toBeGreaterThan(100)
      expect(item.size).toBeLessThanOrEqual(WECHAT_SAFE_IMAGE_BYTES)
    }
  }, 30_000)

  it('translates WeChat errcode 48001 and 40164 into actionable Chinese guidance while preserving rid', async () => {
    const fakeFetch48001: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('cgi-bin/token')) return Response.json({ access_token: 'token-value', expires_in: 7200 })
      if (url.includes('datacube/getarticlesummary')) {
        return Response.json({ errcode: 48001, errmsg: 'api unauthorized rid: 6b1be2d4-212e54a1-3f74356c' })
      }
      throw new Error(`unexpected URL: ${url}`)
    }
    const service48001 = new WechatPublishService(() => ({ appId: 'wx-test', appSecret: 'private-secret' }), fakeFetch48001)
    await expect(service48001.fetchArticleSummary('2026-12-10', '2026-12-10')).rejects.toThrow(
      /48001[\s\S]*个人订阅号[\s\S]*导入后台真实统计记录[\s\S]*api unauthorized rid: 6b1be2d4-212e54a1-3f74356c/,
    )

    const fakeFetch40164: typeof fetch = async () => Response.json({
      errcode: 40164,
      errmsg: 'invalid ip 1.2.3.4 not in whitelist rid: test-rid',
    })
    const service40164 = new WechatPublishService(() => ({ appId: 'wx-test', appSecret: 'private-secret' }), fakeFetch40164)
    await expect(service40164.testConnection()).rejects.toThrow(/40164[\s\S]*IP 白名单[\s\S]*1\.2\.3\.4/)
  })
})
