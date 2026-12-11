import { describe, expect, it } from 'vitest'
import {
  STYLE_ARTICLE_MIN,
  STYLE_CJK_MAX,
  STYLE_CJK_MIN,
  STYLE_NAME_MAX,
  buildStyleExtractionPrompt,
  parseStyleProfile,
  validateStyleArticle,
  wordTargetRange,
} from './StyleProfiler'

const SAMPLE_ARTICLE = `本地 TTS 工具越来越多人用了。今天实测三个免费方案，先说结论。第一，配音质量接近真人。第二，不用装 Python。第三，导出直接进剪辑软件。

先说第一个方案。安装包只有 20MB，打开就能用。网页版更省事，浏览器里直接生成。有人担心隐私，其实本地模型根本不上传。

最后一句收尾：把脚本写好，一遍过。`.repeat(6)

describe('validateStyleArticle', () => {
  it('拒绝空文本与过短文章', () => {
    expect(validateStyleArticle('').ok).toBe(false)
    expect(validateStyleArticle('   ').ok).toBe(false)
    const short = '太短。'.repeat(10)
    expect(countCjkOf(short)).toBeLessThan(STYLE_ARTICLE_MIN)
    expect(validateStyleArticle(short).ok).toBe(false)
  })
  it('接受合法文章并截断到最大长度', () => {
    const long = '内容测试。'.repeat(2000)
    const result = validateStyleArticle(long)
    expect(result.ok).toBe(true)
    expect(result.articleText!.length).toBeLessThanOrEqual(20000)
  })
})

function countCjkOf(text: string): number {
  return (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length
}

describe('wordTargetRange', () => {
  it('按文章长度 0.6~1.4 推导', () => {
    expect(wordTargetRange(1000)).toEqual({ minCjk: 600, maxCjk: 1400 })
  })
  it('钳制到 300~3000，且窗口始终至少 200 字', () => {
    expect(wordTargetRange(100).minCjk).toBe(STYLE_CJK_MIN)
    expect(wordTargetRange(100).maxCjk).toBeGreaterThan(wordTargetRange(100).minCjk)
    expect(wordTargetRange(10000).maxCjk).toBe(STYLE_CJK_MAX)
  })
})

describe('buildStyleExtractionPrompt', () => {
  it('包含文章正文且截断超长输入', () => {
    const prompt = buildStyleExtractionPrompt(SAMPLE_ARTICLE + '超'.repeat(40000))
    expect(prompt).toContain('风格名')
    expect(prompt.length).toBeLessThan(50000)
    expect(prompt).not.toContain('纯汉字约 NaN')
  })
})

describe('parseStyleProfile', () => {
  const validRaw = JSON.stringify({
    name: '极简快评',
    description: '短句口语、直接给结论',
    sentenceStyle: '短句口语，每段 2~3 句',
    bannedWords: ['赋能', '抓手', '', '  '],
    audience: '创作者',
    visual: '每 300 字一张示意图',
    endingHabit: '一句轻收加行动建议',
  })

  it('解析合法输出并净化字段', () => {
    const profile = parseStyleProfile(validRaw, SAMPLE_ARTICLE)
    expect(profile).not.toBeNull()
    expect(profile!.name).toBe('极简快评')
    expect(profile!.bannedWords).toEqual(['赋能', '抓手'])
    expect(profile!.minCjk).toBeGreaterThan(0)
    expect(profile!.maxCjk).toBeGreaterThanOrEqual(profile!.minCjk)
  })

  it('超长字段被截断，超量禁用词被裁剪', () => {
    const longWords = Array.from({ length: 50 }, (_, i) => `禁用词${i}`)
    const raw = JSON.stringify({
      name: '很'.repeat(STYLE_NAME_MAX + 10),
      description: '描述',
      sentenceStyle: '句'.repeat(300),
      bannedWords: longWords,
      audience: '',
      visual: '',
      endingHabit: '',
    })
    const profile = parseStyleProfile(raw, SAMPLE_ARTICLE)
    expect(profile!.name.length).toBeLessThanOrEqual(STYLE_NAME_MAX)
    expect(profile!.sentenceStyle.length).toBeLessThanOrEqual(100)
    expect(profile!.bannedWords.length).toBeLessThanOrEqual(20)
  })

  it('缺少关键字段或非 JSON 时返回 null', () => {
    expect(parseStyleProfile('模型回复了但没有 JSON', SAMPLE_ARTICLE)).toBeNull()
    expect(parseStyleProfile(JSON.stringify({ name: '只有名字' }), SAMPLE_ARTICLE)).toBeNull()
    expect(parseStyleProfile('{"name":"","description":"","sentenceStyle":""}', SAMPLE_ARTICLE)).toBeNull()
  })

  it('目标字数来自文章实际长度而非模型声称值', () => {
    const raw = JSON.stringify({
      name: '任意', description: '任意', sentenceStyle: '任意',
      bannedWords: [], audience: '', visual: '', endingHabit: '',
    })
    const shortArticle = '字'.repeat(200)
    const base = parseStyleProfile(raw, shortArticle)!.minCjk
    const baseLong = parseStyleProfile(raw, '字'.repeat(2000))!.minCjk
    expect(baseLong).not.toBe(base)
    expect(base).toBe(STYLE_CJK_MIN)
  })
})