import { describe, expect, it } from 'vitest'
import type { ArticleBlock } from '../../shared/gzh/types'
import { GZH_STICKER_HEIGHT, GZH_STICKER_WIDTH, renderStickerCardSvg } from '../../shared/gzh/stickerCard'
import { buildStickerCaptionText, buildStickerCardsFromArticle, validateStickerCards } from './StickerPackService'

const SAMPLE_BLOCKS: ArticleBlock[] = [
  { id: 'b1', kind: 'h2', text: '先定受众再定选题' },
  { id: 'b2', kind: 'p', text: '把目标读者写下来，内容才有明确方向。' },
  { id: 'b3', kind: 'h2', text: '别盲目追热点' },
  { id: 'b4', kind: 'p', text: '热点周期短，缺乏辨识度很难沉淀粉丝。' },
  { id: 'b5', kind: 'h2', text: '标题和正文要匹配' },
  { id: 'b6', kind: 'p', text: '货不对板会直接拉低完播率与关注转化。' },
]

describe('StickerPackService 纯逻辑（P1.4 小绿书）', () => {
  it('抽取 1 张封面 + 4~8 张要点卡并严格钳位数量边界', () => {
    const minCards = buildStickerCardsFromArticle({ title: '测试标题', digest: '摘要内容', blocks: SAMPLE_BLOCKS }, 1)
    expect(minCards).toHaveLength(5) // 1 封面 + 4 要点
    expect(minCards[0].kind).toBe('cover')
    expect(minCards.slice(1).every((c) => c.kind === 'point')).toBe(true)

    const maxCards = buildStickerCardsFromArticle({ title: '测试标题', digest: '摘要内容', blocks: SAMPLE_BLOCKS }, 99)
    expect(maxCards).toHaveLength(9) // 1 封面 + 8 要点
  })

  it('renderStickerCardSvg 输出 3:4 (768x1024) 且转义危险字符，支持排版与字号', () => {
    const cards = buildStickerCardsFromArticle({ title: '测试 <script> 标题 & 要点', digest: '摘要', blocks: SAMPLE_BLOCKS }, 4)
    cards[0].layout = 'quote'
    cards[0].fontSize = 'lg'
    const svg = renderStickerCardSvg(cards[0], { headingColor: '#772211', accent: '#aa5522' })
    expect(svg).toContain(`width="${GZH_STICKER_WIDTH}" height="${GZH_STICKER_HEIGHT}"`)
    expect(svg).toContain('&lt;script&gt;')
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('#772211')
    expect(svg).toContain('#aa5522')
  })

  it('validateStickerCards 拒绝不足 5 张或超过 9 张以及空标题', () => {
    const valid = buildStickerCardsFromArticle({ title: '标题', digest: '摘要', blocks: SAMPLE_BLOCKS }, 4)
    expect(validateStickerCards(valid)).toHaveLength(5)
    expect(() => validateStickerCards(valid.slice(0, 3))).toThrow(/4~8/)
    const emptyTitle = valid.map((c, idx) => (idx === 1 ? { ...c, title: '   ' } : c))
    expect(() => validateStickerCards(emptyTitle)).toThrow(/标题不能为空/)
  })

  it('buildStickerCaptionText 汇总标题与各要点卡', () => {
    const cards = buildStickerCardsFromArticle({ title: '小绿书主标题', digest: '一句话导语', blocks: SAMPLE_BLOCKS }, 4)
    const text = buildStickerCaptionText({
      id: 'p1', projectId: 'proj1', sourceRevision: 1, revision: 1,
      title: '小绿书主标题', aspectRatio: '3:4', themeId: 'paipiange',
      cards, wechatMediaId: null, createdAt: '', updatedAt: '',
    })
    expect(text).toContain('小绿书主标题')
    expect(text).toContain('1. 先定受众再定选题')
  })
})
