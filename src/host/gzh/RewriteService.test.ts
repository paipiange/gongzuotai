import { describe, expect, it } from 'vitest'
import { buildRewritePrompt, computeMechanicalSimilarity, parseRewriteOutput } from './RewriteService'

describe('RewriteService 纯逻辑（P2 多平台改写）', () => {
  const sources = [{
    id: 's1', url: 'https://example.com/report', title: '公开报告', siteName: 'example',
    status: 'retrieved' as const, excerpt: '摘要', publishedAt: '2026-12-01', license: null, error: null, retrievedAt: '2026-12-10',
  }]
  const facts = [{ id: 'f1', claim: '2026 年实测数据保持公开透明。', sourceIds: ['s1'], status: 'verified' as const }]

  it('构建各平台提示词保留事实与来源，并安全解析 JSON 输出', () => {
    const promptXhs = buildRewritePrompt({ platform: 'xiaohongshu', title: '原稿标题', markdown: '原稿正文', sources, facts })
    expect(promptXhs).toContain('多平台改写：小红书图文')
    expect(promptXhs).toContain('2026 年实测数据保持公开透明')
    expect(promptXhs).toContain('https://example.com/report')

    const parsedXhs = parseRewriteOutput(
      'xiaohongshu',
      JSON.stringify({ title: '三步避开选题坑', body: '正文分段内容', slides: ['封面图', '对比图'], tags: ['#选题', '#创作'] }),
      '原稿标题',
      sources,
    )
    expect(parsedXhs.title).toBe('三步避开选题坑')
    expect(parsedXhs.content).toContain('配图建议')
    expect(parsedXhs.content).toContain('#选题')
    expect(parsedXhs.content).toContain('https://example.com/report')

    const parsedDy = parseRewriteOutput(
      'douyin',
      JSON.stringify({ title: '口播主题', hook: '前3秒钩子', durationSec: 45, segments: [{ cue: '0-15s', speech: '第一段', visual: '大字字幕' }], cta: '点赞收藏' }),
      '原稿标题',
      sources,
    )
    expect(parsedDy.content).toContain('前 3 秒钩子')
    expect(parsedDy.content).toContain('预计时长：约 45 秒')

    const parsedX = parseRewriteOutput(
      'x',
      JSON.stringify({ title: 'X 主题', thread: ['1/ 观点开场', '2/ 核心拆解'] }),
      '原稿标题',
      sources,
    )
    expect(parsedX.content).toContain('1/ 观点开场')
    expect(parsedX.content).toContain('参考来源')
  })

  it('相似度算法区分完全照搬与改写，且始终声明不作为原创证明', () => {
    const src = '新手做短视频最容易踩的三个选题坑，第一是盲目追热点，第二是自嗨，第三是标题党。'
    const same = computeMechanicalSimilarity(src, src)
    expect(same.score).toBe(1)
    expect(same.note).toContain('不作为原创证明')

    const rewritten = computeMechanicalSimilarity(src, '想让新号跑出来，先定位人群需求，再用真实案例验证，最后保持标题和内容一致。')
    expect(rewritten.score).toBeLessThan(0.3)
    expect(rewritten.note).toContain('不作为原创证明')
  })
})
