import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { AihotItem } from '../textgen/aihot'
import type { TophubItem } from '../textgen/tophub'

const fetchAihotItems = vi.fn<(q: unknown) => Promise<AihotItem[]>>()
const fetchTophubItems = vi.fn<(nodeId: string) => Promise<TophubItem[]>>()
const listTophubNodes = vi.fn<() => Array<{ id: string; name: string; board?: string }>>()

vi.mock('../textgen/aihot', () => ({ fetchAihotItems: (q: unknown) => fetchAihotItems(q) }))
vi.mock('../textgen/tophub', () => ({
  fetchTophubItems: (nodeId: string) => fetchTophubItems(nodeId),
  listTophubNodes: () => listTophubNodes(),
}))

import { assembleHotTopics, fetchHotTopics, isValidTimestamp, titleSimilarity } from './HotTopicProvider'

function aihotItem(over: Partial<AihotItem> = {}): AihotItem {
  return {
    id: 'a1',
    title: '本地 TTS 工具在短视频配音中的应用',
    summary: '摘要',
    source: '示例',
    category: 'AI 应用',
    score: 88,
    publishedAt: '2026-12-10T10:00:00.000Z',
    link: 'https://example.com/tts',
    reason: '热度上升',
    ...over,
  }
}

function topItem(over: Partial<TophubItem> = {}): TophubItem {
  return { id: 't1', title: '微博热榜条目', rank: 3, heat: '188万', link: 'https://s.weibo.com/1', node: '微博', ...over }
}

beforeEach(() => {
  fetchAihotItems.mockReset()
  fetchTophubItems.mockReset()
  listTophubNodes.mockReset()
  listTophubNodes.mockReturnValue([{ id: 'wb', name: '微博', board: '热搜榜' }])
})

describe('isValidTimestamp', () => {
  it('接受合法时间戳，拒绝未来超 1 天、过期与不可解析值', () => {
    const now = Date.parse('2026-12-10T10:00:00.000Z')
    expect(isValidTimestamp('2026-12-10T09:00:00.000Z', now)).toBe(true)
    expect(isValidTimestamp('2026-11-15T00:00:00.000Z', now)).toBe(true)
    expect(isValidTimestamp('2026-12-12T10:00:00.000Z', now)).toBe(false)
    expect(isValidTimestamp('2026-09-01T00:00:00.000Z', now)).toBe(false)
    expect(isValidTimestamp('not-a-date', now)).toBe(false)
    expect(isValidTimestamp(undefined, now)).toBe(false)
  })
})

describe('titleSimilarity', () => {
  it('相同标题为 1，无重叠为 0', () => {
    expect(titleSimilarity('本地 TTS 工具', '本地 TTS 工具')).toBeCloseTo(1, 5)
    expect(titleSimilarity('本地 TTS 工具', '量子计算突破')).toBe(0)
  })
  it('忽略大小写、标点与空白', () => {
    expect(titleSimilarity('OpenAI o3 发布', 'openai，o3发布！')).toBeCloseTo(1, 5)
  })
})

describe('assembleHotTopics', () => {
  it('按窗口再按分数排序，去重并裁剪数量', () => {
    const now = Date.parse('2026-12-10T10:00:00.000Z')
    const raw = [
      { id: '1', title: 'B两小时热点', url: '', source: 'aihot', platform: 'AI', score: 50, window: '2h' as const },
      { id: '2', title: 'A二十四小时热点', url: '', source: 'aihot', platform: 'AI', score: 40, window: '24h' as const },
      { id: '3', title: 'A二十四小时热点', url: '', source: 'tophub:微博', platform: '微博', score: 99, window: '24h' as const },
      { id: '4', title: 'C七天内热点', url: '', source: 'aihot', platform: 'AI', score: 30, window: '7d' as const },
    ]
    const out = assembleHotTopics(raw as never, { limit: 8, recentTitles: [] })
    expect(out.map((x) => x.id)).toEqual(['1', '3', '4'])
    expect(out[1].score).toBe(99)
  })
  it('近期同类标题会打 recentlyWritten 标记', () => {
    const raw = [{ id: '1', title: '本地 TTS 工具做短视频配音', url: '', source: 'aihot', platform: 'AI', score: 10, window: '24h' as const }]
    const out = assembleHotTopics(raw as never, { limit: 8, recentTitles: ['越来越多人用本地文字转语音工具做短视频配音'] })
    expect(out[0].recentlyWritten).toBe(true)
    const out2 = assembleHotTopics(raw as never, { limit: 8, recentTitles: ['量子计算新突破'] })
    expect(out2[0].recentlyWritten).toBeUndefined()
  })
})

describe('fetchHotTopics', () => {
  it('aihot 正常：归一化、24h 分桶、explanation 透传', async () => {
    fetchAihotItems.mockResolvedValue([
      aihotItem(),
      aihotItem({ id: 'a2', title: '重复标题去重', link: 'https://example.com/tts' }),
      aihotItem({ id: 'a3', title: '未来时间戳应被丢弃', publishedAt: '2027-01-01T00:00:00.000Z' }),
    ])
    const result = await fetchHotTopics({ window: '24h', limit: 6 })
    expect(result.sourcesUsed).toEqual(['aihot'])
    expect(result.degraded).toBe(false)
    expect(result.items.length).toBeGreaterThanOrEqual(1)
    expect(result.items.every((x) => x.window === '24h' && x.source === 'aihot')).toBe(true)
    expect(result.items.some((x) => x.title.includes('未来'))).toBe(false)
  })

  it('tophub：按 category 命中内置节点，rank 映射分数与 24h 分桶', async () => {
    fetchAihotItems.mockResolvedValue([])
    fetchTophubItems.mockResolvedValue([topItem(), topItem({ id: 't2', title: '第2名', rank: 1, link: 'https://s.weibo.com/2', heat: '1.2亿' })])
    const result = await fetchHotTopics({ category: '微博', limit: 6 })
    expect(fetchTophubItems).toHaveBeenCalledWith('wb')
    expect(result.sourcesUsed).toEqual(['tophub:微博'])
    expect(result.items.length).toBe(2)
    expect(result.items[0].score).toBeGreaterThan(result.items[1].score)
    expect(result.items[0].explanation).toContain('第 1 名')
  })

  it('aihot 失败时如实报错（默认来源即 aihot）', async () => {
    fetchAihotItems.mockRejectedValue(new Error('HTTP 429'))
    const result = await fetchHotTopics({ limit: 6 })
    expect(result.items).toEqual([])
    expect(result.degraded).toBe(true)
    expect(result.sourceErrors[0].source).toBe('aihot')
    expect(result.sourceErrors[0].message).toContain('429')
  })

  it('选中 tophub 节点时只探测 tophub，不误报 aihot 降级', async () => {
    fetchTophubItems.mockResolvedValue([topItem(), topItem({ id: 't2', rank: 1, title: '另一条', link: 'https://s.weibo.com/2' })])
    const result = await fetchHotTopics({ category: '微博', limit: 6 })
    expect(fetchAihotItems).not.toHaveBeenCalled()
    expect(result.sourcesUsed).toEqual(['tophub:微博'])
    expect(result.degraded).toBe(false)
    expect(result.items[0].platform).toBe('微博')
    expect(result.items[0].explanation).not.toContain('KqndgxeLl9')
  })

  it('同 host+pathname 仅 query 不同（微博搜索链接）的条目不互相覆盖', async () => {
    fetchTophubItems.mockResolvedValue([
      topItem({ id: 't1', rank: 1, title: '话题甲', link: 'https://s.weibo.com/weibo?q=%E7%94%B2' }),
      topItem({ id: 't2', rank: 2, title: '话题乙', link: 'https://s.weibo.com/weibo?q=%E4%B9%99' }),
      topItem({ id: 't3', rank: 3, title: '话题丙', link: 'https://s.weibo.com/weibo?q=%E4%B8%99' }),
    ])
    const result = await fetchHotTopics({ category: '微博', limit: 6 })
    expect(result.items.length).toBe(3)
    expect(new Set(result.items.map((x) => x.id)).size).toBe(3)
    expect(result.items.map((x) => x.title)).toEqual(['话题甲', '话题乙', '话题丙'])
  })

  it('tophub 抓取失败时 items 为空并标注来源错误', async () => {
    fetchTophubItems.mockRejectedValue(new Error('tophub 返回 HTTP 502'))
    const result = await fetchHotTopics({ category: '微博', limit: 6 })
    expect(result.items).toEqual([])
    expect(result.degraded).toBe(true)
    expect(result.sourceErrors[0].source).toBe('tophub:微博')
  })

  it('limit 钳制到 6–8', async () => {
    fetchAihotItems.mockResolvedValue(Array.from({ length: 12 }, (_, i) => aihotItem({ id: `a${i}`, title: `标题${i}`, link: `https://e.com/${i}`, publishedAt: '2026-12-10T10:00:00.000Z' })))
    const small = await fetchHotTopics({ limit: 4 })
    const big = await fetchHotTopics({ limit: 99 })
    expect(small.items.length).toBe(6)
    expect(big.items.length).toBe(8)
  })
})