import { describe, expect, it } from 'vitest'
import type { Backend } from './hostClient'
import { backendToGroup, decodePick, encodePick } from './GroupedModelPicker'

/** 测试夹具：补齐 Host 投影的必填字段，只覆盖被测分支关心的部分。 */
function backend(partial: Pick<Backend, 'id' | 'name' | 'kind'> & Partial<Backend>): Backend {
  return { createdAt: '', updatedAt: '', ...partial }
}

describe('encodePick / decodePick', () => {
  it('编码并解码选中值', () => {
    expect(encodePick('backend-1', 'gpt-4o')).toBe('backend-1::gpt-4o')
    expect(decodePick('backend-1::gpt-4o')).toEqual({ groupId: 'backend-1', model: 'gpt-4o' })
  })

  it('模型名本身含 :: 时按首个分隔符切分', () => {
    expect(decodePick('b::model::with::colons')).toEqual({ groupId: 'b', model: 'model::with::colons' })
  })

  it('非法值返回 null', () => {
    expect(decodePick('')).toBeNull()
    expect(decodePick('no-separator')).toBeNull()
    expect(decodePick('::model')).toBeNull()
    expect(decodePick('b::')).toBeNull()
  })
})

describe('backendToGroup', () => {
  it('llm-image 后端：默认模型 + models 分组去重', () => {
    const group = backendToGroup(backend({
      id: 'img-1',
      name: '通义万相',
      kind: 'llm-image',
      llm: { baseUrl: '', model: 'wanx2.1', models: ['wanx2.1', 'wanx-t2i'] },
    }))
    expect(group.id).toBe('img-1')
    expect(group.label).toBe('通义万相')
    expect(group.hint).toBe('图片 API')
    expect(group.models).toEqual(['wanx2.1', 'wanx-t2i'])
  })

  it('llm-text 后端：默认模型 + models 去重', () => {
    const group = backendToGroup(backend({
      id: 'txt-1',
      name: 'DeepSeek',
      kind: 'llm-text',
      text: { model: 'deepseek-chat', models: ['deepseek-chat', 'deepseek-reasoner'] },
    }))
    expect(group.models).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    expect(group.hint).toBe('文字 API')
  })

  it('comfyui 后端：用 checkpoint 作为唯一模型标识，缺省回退 server', () => {
    const withCheckpoint = backendToGroup(backend({
      id: 'c1',
      name: '本机',
      kind: 'comfyui',
      comfyui: { server: 'http://127.0.0.1:8188', checkpoint: 'qwen_edit.safetensors' },
    }))
    expect(withCheckpoint.models).toEqual(['qwen_edit.safetensors'])
    expect(withCheckpoint.hint).toBe('本机 ComfyUI')

    const noCheckpoint = backendToGroup(backend({
      id: 'c2',
      name: '本机2',
      kind: 'comfyui',
      comfyui: { server: 'http://127.0.0.1:8188' },
    }))
    expect(noCheckpoint.models).toEqual(['http://127.0.0.1:8188'])

    const empty = backendToGroup(backend({ id: 'c3', name: '本机3', kind: 'comfyui' }))
    expect(empty.models).toEqual(['默认工作流'])
  })

  it('无默认模型且无 models 时返回空模型列表', () => {
    const group = backendToGroup(backend({ id: 'x', name: '空', kind: 'llm-image' }))
    expect(group.models).toEqual([])
  })

  it('muse2api 后端：图片/视频/对话模型合一，空模型回退默认', () => {
    const group = backendToGroup(backend({
      id: 'm1',
      name: 'Muse 云',
      kind: 'muse2api',
      muse: {
        baseUrl: 'https://muse.example.com/v1',
        imageModel: 'sdxl-turbo',
        videoModel: 'kling-v1',
        chatModel: 'gpt-chat',
        capabilities: { image: true, video: true, chat: true },
        concurrency: 1,
        requestTimeoutMs: 30_000,
        imageDeadlineMs: 600_000,
        videoDeadlineMs: 1_200_000,
      },
    }))
    expect(group.models).toEqual(['sdxl-turbo', 'kling-v1', 'gpt-chat'])
    expect(group.hint).toBe('Muse2API')

    const bare = backendToGroup(backend({ id: 'm2', name: 'Muse 空', kind: 'muse2api' }))
    expect(bare.models).toEqual(['默认模型'])
  })

  it('muse2api 后端按用途只列对应模型', () => {
    const b = backend({
      id: 'm3',
      name: 'Muse 云',
      kind: 'muse2api',
      muse: {
        baseUrl: 'https://muse.example.com/v1',
        imageModel: 'sdxl-turbo',
        videoModel: 'kling-v1',
        chatModel: 'gpt-chat',
        capabilities: { image: true, video: true, chat: true },
        concurrency: 1,
        requestTimeoutMs: 30_000,
        imageDeadlineMs: 600_000,
        videoDeadlineMs: 1_200_000,
      },
    })
    expect(backendToGroup(b, 'text').models).toEqual(['gpt-chat'])
    expect(backendToGroup(b, 'image').models).toEqual(['sdxl-turbo'])
    expect(backendToGroup(b, 'video').models).toEqual(['kling-v1'])

    const noChat = backend({
      id: 'm4',
      name: 'Muse 无聊天',
      kind: 'muse2api',
      muse: {
        baseUrl: 'https://muse.example.com/v1',
        imageModel: 'sdxl-turbo',
        capabilities: { image: true, video: false, chat: false },
        concurrency: 1,
        requestTimeoutMs: 30_000,
        imageDeadlineMs: 600_000,
        videoDeadlineMs: 1_200_000,
      },
    })
    // 按用途过滤时缺失对应模型 → 空分组（选择器显示「该分组暂无模型」，不可选中假选项）
    expect(backendToGroup(noChat, 'text').models).toEqual([])
  })
})
