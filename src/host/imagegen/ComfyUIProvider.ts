import { COMFYUI_DEFAULT_MODELS, type ComfyUiConfig, type GeneratedImage, type ImageGenProvider, type ImageGenRequest } from './types'
import { composeSideBySide } from './pngCompose'
import { imageReferenceCapability } from './referenceCapability'

/**
 * Local ComfyUI provider. Builds a minimal txt2img workflow, submits it to
 * `/prompt`, polls `/history/{id}` until completion, then fetches the result
 * image via `/view`.
 *
 * The workflow uses a configurable checkpoint; when the user has not set one,
 * the request fails fast with a clear message rather than guessing.
 */
export class ComfyUIProvider implements ImageGenProvider {
  readonly id = 'comfyui'

  constructor(private readonly config: ComfyUiConfig) {}

  private get base() {
    return this.config.server.replace(/\/+$/, '')
  }

  async generate(request: ImageGenRequest, signal?: AbortSignal): Promise<GeneratedImage[]> {
    const timeoutSignal = this.withTimeout(signal)
    const seed = request.seed ?? Math.floor(Math.random() * 0xffffffff)

    // Reference image(s): Qwen-Image-Edit is a single-image editor. When a single
    // `image` is supplied it is used directly; when two+ `images` are supplied
    // (e.g. the couple-comic female + male anchors), they are stitched side by
    // side into one reference so both characters stay locked in a single pass.
    const rawImages = request.images?.length ? request.images : (request.image ? [request.image] : [])
    if (rawImages.length) {
      const capability = imageReferenceCapability({ kind: 'comfyui', comfyui: this.config })
      if (!capability.supported) throw new Error(capability.reason)
    }
    if (rawImages.length > 2) throw new Error('ComfyUI 当前最多支持两张可拼接的 PNG 参考图，不会忽略多余参考图')
    let referenceDataUrl: string | undefined
    if (rawImages.length === 2) {
      try {
        referenceDataUrl = composeSideBySide(rawImages[0], rawImages[1])
      } catch {
        throw new Error('ComfyUI 无法拼接这些参考图；请使用一张参考图或两张兼容的 PNG')
      }
    } else if (rawImages.length === 1) {
      referenceDataUrl = rawImages[0]
    }
    const uploadedName = referenceDataUrl ? await this.uploadImage(referenceDataUrl, timeoutSignal) : undefined
    const workflow = buildWorkflow(this.config, request, seed, uploadedName)

    const promptId = await this.submit(workflow, timeoutSignal)
    const outputs = await this.poll(promptId, timeoutSignal)
    const images = await this.fetchOutputs(outputs, timeoutSignal)

    if (images.length === 0) throw new Error('ComfyUI 未产出图片')
    return images.map((data) => ({ data, mimeType: 'image/png', meta: { seed, promptId } }))
  }

  /** Combine the caller's abort signal with a hard upper bound (10 min, matches the poll deadline). */
  private withTimeout(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(600_000)
    return signal ? AbortSignal.any([signal, timeout]) : timeout
  }

  /** Upload a data-URL reference image to ComfyUI's input directory. */
  private async uploadImage(dataUrl: string, signal?: AbortSignal): Promise<string> {
    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/)
    if (!match) throw new Error('参考图必须是 base64 编码的 PNG/JPEG/WebP')
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1]
    const bytes = Buffer.from(match[2], 'base64')
    const name = `paipiange-ref-${Date.now()}.${ext}`
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(bytes)], { type: `image/${ext}` }), name)
    form.append('overwrite', 'true')

    const response = await fetch(`${this.base}/upload/image`, {
      method: 'POST',
      body: form,
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      throw new Error(`ComfyUI /upload/image error ${response.status}`)
    }
    const json = (await response.json()) as { name?: string }
    if (!json.name) throw new Error('ComfyUI /upload/image 未返回文件名')
    return json.name
  }

  private async submit(workflow: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const response = await fetch(`${this.base}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      throw new Error(`ComfyUI /prompt error ${response.status}；请检查模型和节点兼容性`)
    }
    const json = (await response.json()) as { prompt_id?: string; error?: unknown }
    if (json.error) throw new Error('ComfyUI rejected workflow；请检查模型和节点兼容性')
    if (!json.prompt_id) throw new Error('ComfyUI /prompt 未返回 prompt_id')
    return json.prompt_id
  }

  private async poll(promptId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const deadline = Date.now() + 600_000
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('生成已取消')
      const response = await fetch(`${this.base}/history/${promptId}`, { ...(signal ? { signal } : {}) })
      if (!response.ok) throw new Error(`ComfyUI /history error ${response.status}`)
      const history = (await response.json()) as Record<string, unknown>
      const entry = history[promptId] as Record<string, unknown> | undefined
      if (entry) {
        const status = (entry.status ?? {}) as { status_str?: string; completed?: boolean; messages?: Array<[string, Record<string, unknown>]> }
        if (status.completed) return entry
        if (status.status_str === 'error') {
          const execErr = status.messages?.find((m) => Array.isArray(m) && m[0] === 'execution_error')?.[1]
          const errText = `${String(execErr?.exception_type ?? '')} ${String(execErr?.exception_message ?? '')}`
          if (/hostbuf_file_reader_read|out of memory|allocation on device|cuda out of memory/i.test(errText)) {
            throw new Error('ComfyUI 显存或系统虚拟内存不足（模型加载失败），请先释放 ComfyUI 缓存、关闭部分占内存程序或扩大虚拟内存后重试')
          }
          throw new Error('ComfyUI 生成失败；请在本地服务器检查模型和节点兼容性（供应商详情已隐藏）')
        }
      }
      await sleep(2000)
    }
    throw new Error('ComfyUI 生成超时')
  }

  private async fetchOutputs(entry: Record<string, unknown>, signal?: AbortSignal): Promise<Buffer[]> {
    const outputs = (entry as { outputs?: Record<string, { images?: Array<{ filename: string; type: string; subfolder: string }> }> }).outputs ?? {}
    const images: Buffer[] = []
    for (const node of Object.values(outputs)) {
      for (const image of node.images ?? []) {
        const query = new URLSearchParams({
          filename: image.filename,
          subfolder: image.subfolder ?? '',
          type: image.type ?? 'output',
        })
        const response = await fetch(`${this.base}/view?${query}`, { ...(signal ? { signal } : {}) })
        if (!response.ok) throw new Error(`ComfyUI /view error ${response.status}`)
        images.push(Buffer.from(await response.arrayBuffer()))
      }
    }
    return images
  }
}

function buildWorkflow(
  config: ComfyUiConfig,
  request: ImageGenRequest,
  seed: number,
  referenceImageName?: string,
): Record<string, unknown> {
  const steps = request.steps ?? 20
  const cfg = request.cfg ?? 4.0
  const width = request.width ?? request.size ?? 1024
  const height = request.height ?? request.size ?? 1024
  const positive = request.prompt
  const negative = request.negativePrompt ?? 'blurry, low quality, distorted, deformed, ugly'
  const count = request.count ?? 1
  const denoise = request.denoise ?? 0.7

  // Resolve the split-model files, falling back to the recommended defaults
  // when the user left a field blank (the settings form mirrors these as
  // placeholders, so "blank = use the recommended model").
  const unet = (config.unet?.trim() || COMFYUI_DEFAULT_MODELS.unet)
  const clip = (config.clip?.trim() || COMFYUI_DEFAULT_MODELS.clip)
  const vae = (config.vae?.trim() || COMFYUI_DEFAULT_MODELS.vae)

  // Split-model path (UNet + CLIP + VAE), e.g. Qwen-Image-Edit.
  if (!config.checkpoint?.trim()) {
    // img2img (repaint): encode the uploaded reference into latent space and
    // sample with the requested denoise strength.
    if (referenceImageName) {
      return {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'qwen_image', device: 'default' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
        '4': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: positive, image: ['5', 0], vae: ['3', 0] } },
        '4n': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: negative, image: ['5', 0], vae: ['3', 0] } },
        '5': { class_type: 'LoadImage', inputs: { image: referenceImageName } },
        '6': { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
        '7': {
          class_type: 'KSampler',
          inputs: {
            model: ['1', 0],
            positive: ['4', 0],
            negative: ['4n', 0],
            latent_image: ['6', 0],
            seed,
            steps,
            cfg,
            sampler_name: 'euler',
            scheduler: 'simple',
            denoise,
          },
        },
        '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
        '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'paipiange' } },
      }
    }

    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'qwen_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
      '4': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: positive } },
      '4n': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: negative } },
      '5': {
        class_type: 'EmptyQwenImageLayeredLatentImage',
        // layers=0 yields a single-image latent; layers>0 produces a multi-frame
        // output (layers+1 images) which is intended for video/editing, not t2i.
        inputs: { width, height, layers: 0, batch_size: count },
      },
      '6': {
        class_type: 'KSampler',
        inputs: {
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['4n', 0],
          latent_image: ['5', 0],
          seed,
          steps,
          cfg,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: 1,
        },
      },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'paipiange' } },
    }
  }

  // Legacy single-checkpoint path (SD1.5/SDXL).
  const checkpoint = config.checkpoint?.trim()
  if (!checkpoint) {
    throw new Error('ComfyUI 未配置模型：请填写 UNet/CLIP/VAE（分离式）或 checkpoint（单文件）')
  }
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: positive, clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['1', 1] } },
    ...(referenceImageName ? {
      '4image': { class_type: 'LoadImage', inputs: { image: referenceImageName } },
      '4': { class_type: 'VAEEncode', inputs: { pixels: ['4image', 0], vae: ['1', 2] } },
    } : {
      '4': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: count } },
    }),
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps,
        cfg,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: referenceImageName ? denoise : 1,
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0],
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'paipiange', images: ['6', 0] } },
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
