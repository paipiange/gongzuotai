import { createRequire } from 'node:module'
import { StorybookError } from '../../shared/storybook/types'

const MAX_BYTES = 10 * 1024 * 1024
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
interface DecodedImage {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toPNG(): Buffer
}
export type ImageDecoder = (data: Buffer) => DecodedImage

function dimensions(bytes: Buffer, mime: string): { width: number; height: number } {
  if (mime === 'image/png' && bytes.length >= 33 && bytes.subarray(0, 8).equals(PNG) && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (mime === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2
    while (pos + 4 <= bytes.length) {
      if (bytes[pos++] !== 0xff) break
      while (bytes[pos] === 0xff) pos++
      const marker = bytes[pos++]
      if (marker === 0xda || marker === 0xd9) break
      const length = bytes.readUInt16BE(pos)
      if (length < 2 || pos + length > bytes.length) break
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) return { width: bytes.readUInt16BE(pos + 5), height: bytes.readUInt16BE(pos + 3) }
      pos += length
    }
  }
  if (mime === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const type = bytes.toString('ascii', 12, 16)
    if (type === 'VP8X' && !(bytes[20] & 2)) return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
    if (type === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([0x9d, 1, 0x2a]))) return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    if (type === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
  }
  throw new StorybookError('图片签名或格式无效，请使用静态 PNG、JPEG 或 WebP')
}

export function sanitizeStorybookImage(dataUrl: unknown, decode?: ImageDecoder) {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_BYTES * 4 / 3) + 100) throw new StorybookError('图片不得超过 10MB', 413)
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
  if (!match) throw new StorybookError('只接受 PNG、JPEG 或 WebP 图片，不接受链接或 SVG')
  const bytes = Buffer.from(match[2], 'base64')
  if (!bytes.length || bytes.length > MAX_BYTES) throw new StorybookError('图片不得超过 10MB', 413)
  const size = dimensions(bytes, match[1])
  if (!size.width || !size.height || Math.max(size.width, size.height) > 4096 || size.width * size.height > 16_777_216) throw new StorybookError('图片长边不得超过 4096 像素', 413)
  let decoder = decode
  if (!decoder) {
    try {
      const electron = createRequire(import.meta.url)('electron') as { nativeImage?: { createFromBuffer: ImageDecoder } }
      decoder = electron.nativeImage?.createFromBuffer
    } catch { /* Non-Electron runtimes cannot safely decode uploaded photos. */ }
  }
  if (!decoder) throw new StorybookError('图片净化需要 Harness Electron 运行时，请在插件中上传', 422)
  const image = decoder(bytes)
  const decodedSize = image.getSize()
  if (image.isEmpty() || decodedSize.width !== size.width || decodedSize.height !== size.height) throw new StorybookError('图片解码失败或尺寸不一致')
  const data = image.toPNG()
  if (!data.subarray(0, 8).equals(PNG) || data.length > 64 * 1024 * 1024) throw new StorybookError('图片转换失败或解码数据过大', 413)
  return { data, mimeType: 'image/png', ...size }
}
