import { describe, expect, it } from 'vitest'
import { validateGzhArticlePatch, validateGzhCreateInput, isHttpUrl } from './validation'

describe('validateGzhCreateInput', () => {
  it('拒绝非对象请求体', () => {
    expect(validateGzhCreateInput(null).ok).toBe(false)
    expect(validateGzhCreateInput('主题').ok).toBe(false)
    expect(validateGzhCreateInput([1]).ok).toBe(false)
    expect(validateGzhCreateInput(null).error).toBe('请求体无效')
  })

  it('主题与参考链接至少提供一项', () => {
    const result = validateGzhCreateInput({ topic: '  ', sourceUrls: [] })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('请填写主题或至少提供一个参考链接')
  })

  it('拒绝非法参考链接', () => {
    expect(validateGzhCreateInput({ topic: 'x', sourceUrls: ['ftp://a.com/b'] }).ok).toBe(false)
    expect(validateGzhCreateInput({ topic: 'x', sourceUrls: ['javascript:alert(1)'] }).ok).toBe(false)
    expect(validateGzhCreateInput({ topic: 'x', sourceUrls: ['不是链接'] }).ok).toBe(false)
    const error = validateGzhCreateInput({ topic: 'x', sourceUrls: ['ftp://a.com/b'] }).error
    expect(error).toBe('参考链接必须是有效的 http(s) 地址')
  })

  it('应用默认值并规范化字段', () => {
    const result = validateGzhCreateInput({ topic: '  新手选题  ', sourceUrls: ['  https://a.com/1 ', 'https://a.com/1'] })
    expect(result.ok).toBe(true)
    const value = result.value!
    expect(value.topic).toBe('新手选题')
    expect(value.sourceUrls).toEqual(['https://a.com/1'])
    expect(value.mode).toBe('simple')
    expect(value.styleId).toBe('paipiange')
    expect(value.reviewMode).toBe('auto')
    expect(value.coverMode).toBe('generate')
    expect(value.generateImages).toBe(true)
    expect(value.imageCount).toBe(4)
    expect(value.textBackendId).toBeUndefined()
  })

  it('保留专业模式与手动审核配置', () => {
    const result = validateGzhCreateInput({ topic: 'x', mode: 'professional', styleId: 'olive', reviewMode: 'manual' })
    expect(result.ok).toBe(true)
    expect(result.value).toMatchObject({ mode: 'professional', styleId: 'olive', reviewMode: 'manual' })
  })

  it('配图数量限制在 1~8 并忽略非法值', () => {
    expect(validateGzhCreateInput({ topic: 'x', imageCount: 0 }).value!.imageCount).toBe(1)
    expect(validateGzhCreateInput({ topic: 'x', imageCount: 99 }).value!.imageCount).toBe(8)
    expect(validateGzhCreateInput({ topic: 'x', imageCount: 'abc' }).value!.imageCount).toBe(4)
    expect(validateGzhCreateInput({ topic: 'x', imageCount: 5 }).value!.imageCount).toBe(5)
  })

  it('参考链接最多保留 5 条并去重', () => {
    const urls = ['https://a.com/1', 'https://a.com/2', 'https://a.com/3', 'https://a.com/4', 'https://a.com/5', 'https://a.com/6']
    expect(validateGzhCreateInput({ sourceUrls: urls }).value!.sourceUrls).toHaveLength(5)
  })

  it('透传后端与模型选择', () => {
    const result = validateGzhCreateInput({
      topic: 'x', generateImages: false, coverMode: 'none',
      textBackendId: 'tb-1', textModel: 'model-a', imageBackendId: 'ib-1', imageModel: 'model-b',
    })
    expect(result.value).toMatchObject({
      generateImages: false, coverMode: 'none',
      textBackendId: 'tb-1', textModel: 'model-a', imageBackendId: 'ib-1', imageModel: 'model-b',
    })
  })
})

describe('validateGzhArticlePatch', () => {
  it('拒绝空补丁与非对象', () => {
    expect(validateGzhArticlePatch(null).ok).toBe(false)
    expect(validateGzhArticlePatch({}).error).toBe('没有可更新的字段')
  })

  it('限制各字段长度', () => {
    const result = validateGzhArticlePatch({
      title: `标${'题'.repeat(100)}`,
      digest: `摘${'要'.repeat(200)}`,
      author: `作${'者'.repeat(30)}`,
    })
    expect(result.ok).toBe(true)
    expect(result.value!.title).toHaveLength(64)
    expect(result.value!.digest).toHaveLength(120)
    expect(result.value!.author).toHaveLength(16)
  })

  it('拒绝超长正文与非法主题', () => {
    expect(validateGzhArticlePatch({ markdown: 'x'.repeat(200_001) }).ok).toBe(false)
    expect(validateGzhArticlePatch({ themeId: 'neon' }).error).toBe('不支持的排版主题')
  })

  it('接受合法排版主题与正文', () => {
    const result = validateGzhArticlePatch({ markdown: '## 你好', themeId: 'olive' })
    expect(result.ok).toBe(true)
    expect(result.value).toEqual({ markdown: '## 你好', themeId: 'olive' })
  })
})

describe('isHttpUrl', () => {
  it('仅接受 http/https', () => {
    expect(isHttpUrl('https://example.com/a')).toBe(true)
    expect(isHttpUrl('http://example.com/a')).toBe(true)
    expect(isHttpUrl('ftp://example.com/a')).toBe(false)
    expect(isHttpUrl('file:///etc/passwd')).toBe(false)
    expect(isHttpUrl('example.com/a')).toBe(false)
  })
})
