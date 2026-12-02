import { describe, expect, it } from 'vitest'
import { isPoolBackend, isPoolBaseUrl, POOL_BASE_URL } from './backendMeta'
import type { Backend } from './hostClient'

describe('isPoolBaseUrl', () => {
  it('识别号池默认地址', () => {
    expect(isPoolBaseUrl(POOL_BASE_URL)).toBe(true)
  })

  it('兼容 localhost 与缺少 /v1 路径、尾部斜杠的写法', () => {
    expect(isPoolBaseUrl('http://localhost:38650/v1')).toBe(true)
    expect(isPoolBaseUrl('http://127.0.0.1:38650')).toBe(true)
    expect(isPoolBaseUrl('http://127.0.0.1:38650/v1/')).toBe(true)
    expect(isPoolBaseUrl('https://127.0.0.1:38650/v1')).toBe(true)
  })

  it('拒绝其他端口、远程主机与非 http 协议', () => {
    expect(isPoolBaseUrl('http://127.0.0.1:8188/v1')).toBe(false)
    expect(isPoolBaseUrl('http://api.example.com:38650/v1')).toBe(false)
    expect(isPoolBaseUrl('http://192.168.1.5:38650/v1')).toBe(false)
    expect(isPoolBaseUrl('ftp://127.0.0.1:38650/v1')).toBe(false)
  })

  it('拒绝空串与非法 URL', () => {
    expect(isPoolBaseUrl('')).toBe(false)
    expect(isPoolBaseUrl('not a url')).toBe(false)
  })
})

describe('isPoolBackend', () => {
  const backend = (kind: Backend['kind'], baseUrl?: string): Backend => ({
    id: 'b1',
    name: 'test',
    kind,
    ...(baseUrl ? { llm: { baseUrl, apiKey: 'k', model: 'm' } } : {}),
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  })

  it('llm-image 且地址为号池时命中', () => {
    expect(isPoolBackend(backend('llm-image', POOL_BASE_URL))).toBe(true)
  })

  it('llm-image 但地址非号池、或其他类型时不命中', () => {
    expect(isPoolBackend(backend('llm-image', 'https://dashscope.aliyuncs.com/api/v1'))).toBe(false)
    expect(isPoolBackend(backend('comfyui'))).toBe(false)
    expect(isPoolBackend(backend('llm-text'))).toBe(false)
  })
})
