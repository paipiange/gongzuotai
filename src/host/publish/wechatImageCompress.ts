import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findFfmpeg } from '../videogen/encoder'

/** 微信单张图片上传安全阈值（微信接口上限 2MB，留出余量控在 1.85MB 以内）。 */
export const WECHAT_SAFE_IMAGE_BYTES = Math.floor(1.85 * 1024 * 1024)
/** 微信接口硬上限（2MB）。 */
export const WECHAT_HARD_IMAGE_BYTES = 2 * 1024 * 1024
/** 自动压缩前允许读取的最大单图体积（防止畸形大文件耗尽内存）。 */
export const WECHAT_PRECOMPRESS_MAX_BYTES = 32 * 1024 * 1024

export interface WechatCompressOptions {
  /** 是否按封面尺寸等比裁剪（如 900×383）。 */
  cropCover?: boolean
  coverWidth?: number
  coverHeight?: number
  /** 目标压缩上限，默认 1.85MB。 */
  maxBytes?: number
  /** 临时文件目录，默认使用系统临时目录。 */
  tempDir?: string
  signal?: AbortSignal
}

async function runFfmpegJpeg(
  ffmpegPath: string,
  inputPath: string,
  outPath: string,
  vf: string,
  quality: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  await new Promise<void>((resolve, reject) => {
    const args = ['-y', '-i', inputPath]
    if (vf) args.push('-vf', vf)
    args.push('-q:v', String(quality), outPath)
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + String(chunk)).slice(-4000)
    })
    const onAbort = () => proc.kill()
    signal?.addEventListener('abort', onAbort, { once: true })
    proc.on('error', (cause) => {
      signal?.removeEventListener('abort', onAbort)
      reject(cause)
    })
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) reject(new Error('已取消'))
      else if (code === 0) resolve()
      else reject(new Error(`ffmpeg 图片压缩失败：${stderr.slice(-300)}`))
    })
  })
  return readFileSync(outPath)
}

async function runWindowsJpegFallback(
  inputPath: string,
  outPath: string,
  maxWidth: number,
  quality: number,
  cropCover: boolean,
  coverWidth: number,
  coverHeight: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (process.platform !== 'win32') {
    throw new Error('图片超过微信 2MB 限制，且本机未找到 ffmpeg 进行自动压缩，请先压缩图片或安装 ffmpeg')
  }
  const script = [
    'Add-Type -AssemblyName System.Drawing;',
    '$img = [System.Drawing.Image]::FromFile($env:PA_IN);',
    'try {',
    cropCover
      ? `$tw = ${coverWidth}; $th = ${coverHeight}; $scale = [Math]::Max($tw / $img.Width, $th / $img.Height); $sw = [int][Math]::Round($img.Width * $scale); $sh = [int][Math]::Round($img.Height * $scale); $bmp = New-Object System.Drawing.Bitmap($tw, $th); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $ox = [int](($tw - $sw) / 2); $oy = [int](($th - $sh) / 2); $g.DrawImage($img, $ox, $oy, $sw, $sh); $g.Dispose();`
      : `$mw = ${maxWidth}; if ($img.Width -gt $mw) { $tw = $mw; $th = [int][Math]::Max(1, [Math]::Round($img.Height * ($mw / [double]$img.Width))) } else { $tw = $img.Width; $th = $img.Height }; $bmp = New-Object System.Drawing.Bitmap($tw, $th); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $g.DrawImage($img, 0, 0, $tw, $th); $g.Dispose();`,
    '  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1;',
    '  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1);',
    `  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${quality});`,
    '  $bmp.Save($env:PA_OUT, $codec, $ep);',
    '  $bmp.Dispose();',
    '} finally { $img.Dispose() }',
  ].join(' ')
  await new Promise<void>((resolve, reject) => {
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, PA_IN: inputPath, PA_OUT: outPath },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + String(chunk)).slice(-2000)
    })
    const onAbort = () => proc.kill()
    signal?.addEventListener('abort', onAbort, { once: true })
    proc.on('error', (cause) => {
      signal?.removeEventListener('abort', onAbort)
      reject(cause)
    })
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) reject(new Error('已取消'))
      else if (code === 0) resolve()
      else reject(new Error(`系统图片压缩失败：${stderr.slice(-240)}`))
    })
  })
  return readFileSync(outPath)
}

/**
 * 将本地图片文件按阶梯渐进缩放并压缩为满足微信 <= 1.85MB 限制的 JPEG Buffer。
 * 不改动原图文件；优先使用 ffmpeg，本机无 ffmpeg 且在 Windows 下自动回退 .NET System.Drawing。
 */
export async function compressImageFileForWechatJpeg(
  inputPath: string,
  options: WechatCompressOptions = {},
): Promise<Buffer> {
  const cropCover = options.cropCover ?? false
  const coverWidth = options.coverWidth ?? 900
  const coverHeight = options.coverHeight ?? 383
  const maxBytes = options.maxBytes ?? WECHAT_SAFE_IMAGE_BYTES
  const tempRoot = options.tempDir ?? tmpdir()

  let ffmpegPath: string | null = null
  try {
    ffmpegPath = findFfmpeg().ffmpeg
  } catch {
    ffmpegPath = null
  }

  const outPath = join(tempRoot, `.pa-wx-out-${randomUUID()}.jpg`)
  const ladder = cropCover
    ? [
        { maxWidth: coverWidth, ffq: 2, winQ: 90 },
        { maxWidth: coverWidth, ffq: 5, winQ: 78 },
        { maxWidth: coverWidth, ffq: 9, winQ: 65 },
        { maxWidth: coverWidth, ffq: 15, winQ: 50 },
        { maxWidth: coverWidth, ffq: 22, winQ: 36 },
      ]
    : [
        { maxWidth: 1440, ffq: 3, winQ: 86 },
        { maxWidth: 1200, ffq: 6, winQ: 76 },
        { maxWidth: 1000, ffq: 10, winQ: 66 },
        { maxWidth: 800, ffq: 16, winQ: 54 },
        { maxWidth: 640, ffq: 22, winQ: 40 },
      ]

  try {
    let lastBytes: Buffer | null = null
    for (const step of ladder) {
      const vf = cropCover
        ? `scale=${coverWidth}:${coverHeight}:force_original_aspect_ratio=increase,crop=${coverWidth}:${coverHeight}`
        : `scale='min(${step.maxWidth},iw)':-2`
      const bytes = ffmpegPath
        ? await runFfmpegJpeg(ffmpegPath, inputPath, outPath, vf, step.ffq, options.signal)
        : await runWindowsJpegFallback(inputPath, outPath, step.maxWidth, step.winQ, cropCover, coverWidth, coverHeight, options.signal)
      lastBytes = bytes
      if (bytes.byteLength <= maxBytes) return bytes
    }
    if (lastBytes && lastBytes.byteLength <= WECHAT_HARD_IMAGE_BYTES) return lastBytes
    const mb = lastBytes ? (lastBytes.byteLength / (1024 * 1024)).toFixed(2) : '?'
    throw new Error(`图片自动压缩后仍为 ${mb}MB，超过微信 2MB 上限，请换用更小的图片后重试`)
  } finally {
    try { unlinkSync(outPath) } catch { /* 临时文件已不存在 */ }
  }
}

/**
 * 将内存中的图片二进制（PNG/JPEG/WebP）压缩转换为 <= 1.85MB 的 JPEG Buffer。
 */
export async function compressImageBufferForWechatJpeg(
  data: Uint8Array,
  extension = '.png',
  options: WechatCompressOptions = {},
): Promise<Buffer> {
  const safeExt = /^\.[a-z0-9]{2,5}$/i.test(extension) ? extension : '.img'
  const tempRoot = options.tempDir ?? tmpdir()
  const inPath = join(tempRoot, `.pa-wx-in-${randomUUID()}${safeExt}`)
  writeFileSync(inPath, data)
  try {
    return await compressImageFileForWechatJpeg(inPath, { ...options, tempDir: tempRoot })
  } finally {
    try { unlinkSync(inPath) } catch { /* 临时文件已不存在 */ }
  }
}
