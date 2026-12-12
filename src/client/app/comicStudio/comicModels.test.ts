import { describe, expect, it } from 'vitest'
import type { Backend } from '../hostClient'
import {
  buildComicImageGroups,
  buildComicTextGroups,
  buildComicVisionGroups,
  getComicMissingKeyWarning,
  inferEngineFromImagePick,
  resolveComicDefaultPicks,
  STORYDIFFUSION_GROUP_ID,
} from './comicModels'

const SAMPLE_BACKENDS: Backend[] = [
  {
    id: 'b-text-nokey',
    name: '未填 Key 文字',
    kind: 'llm-text',
    text: { baseUrl: 'https://api.example.com/v1', model: 'gpt-4o', hasApiKey: false },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'b-text-ok',
    name: 'DeepSeek 文字',
    kind: 'llm-text',
    text: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', models: ['deepseek-reasoner'], hasApiKey: true },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'b-img-ok',
    name: '云端生图',
    kind: 'llm-image',
    llm: { baseUrl: 'https://img.example.com/v1', model: 'gpt-image-1', hasApiKey: true },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'b-comfy',
    name: '本机 ComfyUI',
    kind: 'comfyui',
    comfyui: { server: 'http://127.0.0.1:8188', checkpoint: 'sdxl.safetensors' },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
]

describe('Comic Studio unified model pickers (Storybook parity)', () => {
  it('groups text backends and combines llm-image, comfyui, and StoryDiffusion into one image picker', () => {
    const textGroups = buildComicTextGroups(SAMPLE_BACKENDS)
    expect(textGroups).toHaveLength(2)
    expect(textGroups[1].models).toEqual(['deepseek-chat', 'deepseek-reasoner'])

    const imageGroups = buildComicImageGroups(SAMPLE_BACKENDS, 'RealVisXL')
    expect(imageGroups.map((g) => g.id)).toEqual(['b-img-ok', 'b-comfy', STORYDIFFUSION_GROUP_ID])
  })

  it('skips keyless direct backends when resolving defaults and infers engine from image pick', () => {
    const defaults = resolveComicDefaultPicks(SAMPLE_BACKENDS)
    expect(defaults.textPick).toBe('b-text-ok::deepseek-chat')
    expect(defaults.imagePick).toBe('b-comfy::sdxl.safetensors')
    expect(defaults.engine).toBe('comfyui')

    expect(inferEngineFromImagePick('b-img-ok::gpt-image-1', SAMPLE_BACKENDS)).toBe('online')
    expect(inferEngineFromImagePick(`${STORYDIFFUSION_GROUP_ID}::RealVisXL`, SAMPLE_BACKENDS)).toBe('storydiffusion')
  })

  it('surfaces explicit 401 warning when a keyless direct backend is picked', () => {
    const warn = getComicMissingKeyWarning(SAMPLE_BACKENDS, 'b-text-nokey::gpt-4o', 'b-comfy::sdxl.safetensors')
    expect(warn).toContain('未填写 API Key')
    expect(warn).toContain('401')
    expect(getComicMissingKeyWarning(SAMPLE_BACKENDS, 'b-text-ok::deepseek-chat', 'b-img-ok::gpt-image-1')).toBe('')
  })

  it('offers an image-capable Muse2API backend as text and image options but not as a vision option', () => {
    const muse: Backend = {
      id: 'b-muse',
      name: '本机 Muse2API',
      kind: 'muse2api',
      muse: {
        baseUrl: 'http://127.0.0.1:18610',
        imageModel: 'muse-image',
        videoModel: 'muse-video',
        chatModel: 'muse-spark',
        capabilities: { image: true, video: true, chat: true },
        hasApiKey: true,
        concurrency: 1,
        requestTimeoutMs: 30_000,
        imageDeadlineMs: 600_000,
        videoDeadlineMs: 1_200_000,
      },
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }

    const textGroups = buildComicTextGroups([muse])
    expect(textGroups.map((g) => g.id)).toEqual(['b-muse'])
    // 文字选择器只列聊天模型，不混入图片/视频模型
    expect(textGroups[0].models).toEqual(['muse-spark'])
    // Muse 聊天模型无视觉能力，不出现在视觉选择器
    expect(buildComicVisionGroups([muse])).toHaveLength(0)

    const imageGroups = buildComicImageGroups([muse], 'RealVisXL')
    expect(imageGroups.map((g) => g.id)).toEqual(['b-muse', STORYDIFFUSION_GROUP_ID])
    // 图片选择器只列生图模型
    expect(imageGroups[0].models).toEqual(['muse-image'])

    const defaults = resolveComicDefaultPicks([muse])
    expect(defaults.textPick).toBe('b-muse::muse-spark')
    expect(defaults.imagePick).toBe('b-muse::muse-image')
    expect(defaults.engine).toBe('online')

    // 图片能力关闭的 Muse 后端不进入图片选择器
    const chatOnly: Backend = {
      ...muse,
      id: 'b-muse-chat',
      muse: { ...muse.muse!, capabilities: { image: false, video: false, chat: true } },
    }
    expect(buildComicImageGroups([chatOnly], 'RealVisXL').map((g) => g.id)).toEqual([STORYDIFFUSION_GROUP_ID])

    // 未填 Key 的 Muse 后端给出 401 预警
    const noKey: Backend = { ...muse, id: 'b-muse-nokey', muse: { ...muse.muse!, hasApiKey: false } }
    const warn = getComicMissingKeyWarning([noKey], 'b-muse-nokey::muse-spark', 'b-muse-nokey::muse-image')
    expect(warn).toContain('未填写 API Key')
    expect(warn).toContain('401')
  })
})
