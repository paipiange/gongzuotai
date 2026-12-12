/**
 * MuseMediaService: downloads media published by a user-configured Muse2API
 * service, strictly bound to the configured origin and path prefix. Never
 * follows arbitrary upstream URLs — result URLs are reduced to a bare media
 * filename and rebuilt against the trusted origin, so SSRF, redirect abuse,
 * path traversal and HTML-for-image substitution are all rejected.
 */

import { MuseApiClient } from './MuseApiClient'
import { MuseApiError, museOrigin } from './types'

const MAX_IMAGE_BYTES = 40 * 1024 * 1024
const MAX_VIDEO_BYTES = 200 * 1024 * 1024
const MEDIA_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,190}$/

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff])
const WEBP_MAGIC = Buffer.from('RIFF', 'ascii')
const MP4_MAGIC = Buffer.from('ftyp', 'ascii')

export class MuseMediaService {
  constructor(private readonly client: MuseApiClient) {}

  /**
   * Reduce an upstream result URL to a media filename and download it through
   * the configured service. Absolute URLs must live on the configured origin;
   * relative paths must sit under the configured prefix; anything else fails.
   */
  async downloadImageResult(resultUrl: unknown, signal?: AbortSignal): Promise<{ data: Buffer; mimeType: string }> {
    if (typeof resultUrl !== 'string' || !resultUrl.trim()) {
      throw new MuseApiError('Muse 图片任务返回了空的图片地址', undefined, false, 0, 'muse_media_invalid')
    }
    const filename = this.extractMediaFilename(resultUrl)
    const { data, contentType } = await this.client.downloadMedia(filename, signal, MAX_IMAGE_BYTES)
    return { data, mimeType: validateImageBytes(data, contentType) }
  }

  /** Download a finished video via the fixed /videos/{id}/content path. */
  async downloadVideoResult(taskId: string, signal?: AbortSignal): Promise<{ data: Buffer; mimeType: string }> {
    const { data, contentType } = await this.client.downloadVideoContent(taskId, signal, MAX_VIDEO_BYTES)
    return { data, mimeType: validateVideoBytes(data, contentType) }
  }

  /**
   * Extract a bare media filename from an upstream URL.
   * Accepted forms (relative to the configured trust boundary):
   *   - {origin}{prefix}/media/{filename}
   *   - {origin}/media/{filename}
   *   - /v1/media/{filename} or /media/{filename}
   *   - a bare filename
   */
  private extractMediaFilename(value: string): string {
    const raw = value.trim()
    let candidate = raw
    if (/^https?:\/\//i.test(raw)) {
      const url = safeParseUrl(raw)
      const { origin } = museOrigin(this.client.baseUrl)
      if (url.origin !== origin) {
        throw new MuseApiError('Muse 图片地址指向了配置服务以外的站点，已拒绝下载', undefined, false, 0, 'muse_media_origin')
      }
      candidate = url.pathname
    }
    // Path part: allow up to /v1/media/ prefix, then the bare filename.
    const decoded = decodePath(candidate.replace(/^\/+/, ''))
    const segments = decoded.split('/').filter((segment) => segment.length > 0)
    const mediaIndex = segments.findIndex((segment) => segment.toLowerCase() === 'media')
    const tail = mediaIndex >= 0 ? segments.slice(mediaIndex + 1) : segments.length === 1 ? segments : []
    if (tail.length !== 1 || !MEDIA_FILENAME.test(tail[0])) {
      throw new MuseApiError('Muse 图片地址格式无效（只接受服务发布的 /media/{filename}）', undefined, false, 0, 'muse_media_invalid')
    }
    return tail[0]
  }
}

function safeParseUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new MuseApiError('Muse 图片地址不是合法 URL', undefined, false, 0, 'muse_media_invalid')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MuseApiError('Muse 图片地址协议不受支持', undefined, false, 0, 'muse_media_invalid')
  }
  if (url.username || url.password) {
    throw new MuseApiError('Muse 图片地址包含用户信息，已拒绝', undefined, false, 0, 'muse_media_invalid')
  }
  if (url.search || url.hash) {
    throw new MuseApiError('Muse 图片地址包含查询参数或锚点，已拒绝', undefined, false, 0, 'muse_media_invalid')
  }
  return url
}

/** Decode percent-encoding once and reject double-encoding / traversal tricks. */
function decodePath(value: string): string {
  if (/%25(?:2e|2f|5c)/i.test(value)) throw new MuseApiError('Muse 图片地址包含可疑编码', undefined, false, 0, 'muse_media_invalid')
  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    throw new MuseApiError('Muse 图片地址编码无效', undefined, false, 0, 'muse_media_invalid')
  }
  if (decoded.includes('..') || decoded.includes('\\')) {
    throw new MuseApiError('Muse 图片地址包含路径穿越，已拒绝', undefined, false, 0, 'muse_media_invalid')
  }
  return decoded
}

/** Validate a raw image buffer (e.g. b64_json results) without downloading. */
export function validateMuseImageBuffer(data: Buffer, contentType?: string | null): string {
  return validateImageBytes(data, contentType ?? null)
}

/** Validate a raw video buffer (MP4 container check). */
export function validateMuseVideoBuffer(data: Buffer, contentType?: string | null): string {
  return validateVideoBytes(data, contentType ?? null)
}

function sniffImage(data: Buffer): string | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(PNG_MAGIC) && data.toString('ascii', 12, 16) === 'IHDR') return 'image/png'
  if (data.length >= 3 && data.subarray(0, 3).equals(JPEG_MAGIC)) return 'image/jpeg'
  if (data.length >= 16 && data.subarray(0, 4).equals(WEBP_MAGIC) && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

function validateImageBytes(data: Buffer, contentType: string | null): string {
  if (data.length === 0 || data.length > MAX_IMAGE_BYTES) {
    throw new MuseApiError('Muse 图片为空或超过 40MB 限制', undefined, false, 0, 'muse_media_invalid')
  }
  const sniffed = sniffImage(data)
  if (!sniffed) {
    // HTML error pages and other substitutions fail the magic-byte check.
    throw new MuseApiError('Muse 图片内容校验失败（不是有效的 PNG/JPEG/WebP 文件）', undefined, false, 0, 'muse_media_invalid')
  }
  const declared = contentType?.split(';')[0].trim().toLowerCase() ?? ''
  if (declared && declared !== 'application/octet-stream' && declared !== sniffed) {
    throw new MuseApiError('Muse 图片 MIME 与实际文件内容不一致，已拒绝', undefined, false, 0, 'muse_media_invalid')
  }
  return sniffed
}

function validateVideoBytes(data: Buffer, contentType: string | null): string {
  if (data.length === 0 || data.length > MAX_VIDEO_BYTES) {
    throw new MuseApiError('Muse 视频为空或超过 200MB 限制', undefined, false, 0, 'muse_media_invalid')
  }
  if (data.length < 12 || !(data.subarray(4, 8).equals(MP4_MAGIC))) {
    throw new MuseApiError('Muse 视频内容校验失败（不是有效的 MP4 文件）', undefined, false, 0, 'muse_media_invalid')
  }
  const declared = contentType?.split(';')[0].trim().toLowerCase() ?? ''
  if (declared && declared !== 'application/octet-stream' && declared !== 'video/mp4') {
    throw new MuseApiError('Muse 视频 MIME 与实际文件内容不一致，已拒绝', undefined, false, 0, 'muse_media_invalid')
  }
  return 'video/mp4'
}

export interface Mp4Probe {
  width?: number
  height?: number
  durationSec?: number
  fps?: number
}

/**
 * Minimal MP4 probe: walks the top-level box tree for mvhd (duration/timescale)
 * and tkhd (track dimensions), and estimates fps from the first video track's
 * stts sample deltas. Unknown fields stay undefined — never fabricate metadata.
 */
export function probeMp4(data: Buffer): Mp4Probe {
  const probe: Mp4Probe = {}
  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    walkBoxes(view, 0, data.length, (type, start, size) => {
      if (type === 'moov') walkMoov(view, start + 8, start + size, probe)
    })
  } catch {
    // Best-effort probe; malformed boxes simply leave metadata empty.
  }
  return probe
}

function walkBoxes(view: DataView, start: number, end: number, visit: (type: string, start: number, size: number) => void) {
  let offset = start
  while (offset + 8 <= end) {
    let size = view.getUint32(offset)
    const type = ascii(view, offset + 4, 4)
    let header = 8
    if (size === 1) {
      if (offset + 16 > end) return
      const high = view.getUint32(offset + 8)
      const low = view.getUint32(offset + 12)
      size = high * 2 ** 32 + low
      header = 16
    } else if (size === 0) {
      size = end - offset
    }
    if (size < header || offset + size > end) return
    visit(type, offset, size)
    offset += size
  }
}

function walkMoov(view: DataView, start: number, end: number, probe: Mp4Probe) {
  walkBoxes(view, start, end, (type, boxStart, size) => {
    if (type === 'mvhd') {
      const version = view.getUint8(boxStart + 8)
      // mvhd: version+flags(4) 后，v0 为 4 字节时间字段、v1 为 8 字节。
      const timescaleOffset = version === 1 ? boxStart + 28 : boxStart + 20
      const durationOffset = timescaleOffset + 4
      const timescale = view.getUint32(timescaleOffset)
      const duration = version === 1 ? readUint64(view, durationOffset) : view.getUint32(durationOffset)
      if (timescale > 0 && duration > 0) probe.durationSec = Number((duration / timescale).toFixed(3))
    } else if (type === 'trak') {
      // tkhd 与 stts 都嵌在 trak 的嵌套子盒里（stts 位于 mdia/minf/stbl 下），需递归下钻。
      walkTrak(view, boxStart + 8, boxStart + size, probe)
    }
  })
}

function walkTrak(view: DataView, start: number, end: number, probe: Mp4Probe) {
  walkBoxes(view, start, end, (type, boxStart, size) => {
    if (type === 'tkhd') {
      const version = view.getUint8(boxStart + 8)
      // tkhd: version+flags(4) 后，v0 为 4 字节时间/track 字段、v1 为 8 字节；矩阵 36 字节后是宽高。
      const dimOffset = version === 1 ? boxStart + 96 : boxStart + 84
      const width = view.getUint32(dimOffset) / 65536
      const height = view.getUint32(dimOffset + 4) / 65536
      if (width > 0 && height > 0) {
        probe.width = Math.round(width)
        probe.height = Math.round(height)
      }
    } else if (type === 'stts') {
      if (probe.fps === undefined) {
        const count = view.getUint32(boxStart + 12)
        if (count > 0 && count < 10000) {
          const delta = view.getUint32(boxStart + 20)
          if (delta > 0) probe.fps = Number((1 / (delta / 1000)).toFixed(2))
        }
      }
    } else if (type === 'mdia' || type === 'minf' || type === 'stbl') {
      walkTrak(view, boxStart + 8, boxStart + size, probe)
    }
  })
}

function readUint64(view: DataView, offset: number): number {
  return view.getUint32(offset) * 2 ** 32 + view.getUint32(offset + 4)
}

function ascii(view: DataView, offset: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) out += String.fromCharCode(view.getUint8(offset + i))
  return out
}
