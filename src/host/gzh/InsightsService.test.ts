import { describe, expect, it } from 'vitest'
import {
  computeBreakoutMetrics,
  defaultBrowserReadonlyAuth,
  deriveInsightNotes,
  normalizeBrowserReadonlyAuth,
} from './InsightsService'

describe('InsightsService 纯逻辑（P2 数据复盘与只读浏览器授权）', () => {
  it('爆发倍率基线正常计算，缺失字段写入 missingFields 绝不伪造 0', () => {
    const out = computeBreakoutMetrics([
      { title: '文章A', reads: 1000, shares: 20 },
      { title: '文章B', reads: 1200, shares: 30 },
      { title: '文章C', reads: 3600, shares: 150 },
    ])
    expect(out.baselineReads).toBe(1200)
    expect(out.articles[2].breakoutStatus).toBe('computed')
    expect(out.articles[2].breakoutMultiplier).toBe(3)
    expect(out.articles[0].completionRate).toBeNull()
    expect(out.articles[0].ecpm).toBeNull()
    expect(out.missingFields).toContain('完读率(completionRate)')
    expect(out.missingFields).toContain('eCPM(ecpm)')
    expect(out.missingFields).not.toContain('阅读量(reads)')

    const notes = deriveInsightNotes({ ...out, source: 'official_api' })
    expect(notes.some((n) => n.includes('3 倍'))).toBe(true)
    expect(notes.some((n) => n.includes('不会自动修改或覆盖'))).toBe(true)
  })

  it('缺少阅读数据或分母为零时爆发倍率显示 not_computable', () => {
    const zeroReads = computeBreakoutMetrics([
      { title: '零阅读', reads: 0 },
      { title: '无阅读', reads: null },
    ])
    expect(zeroReads.baselineReads).toBeNull()
    expect(zeroReads.articles.every((a) => a.breakoutStatus === 'not_computable' && a.breakoutMultiplier === null)).toBe(true)
  })

  it('本地浏览器只读授权默认关闭且严格限定域名与操作白名单', () => {
    const def = defaultBrowserReadonlyAuth()
    expect(def.enabled).toBe(false)
    expect(def.allowedDomains).toEqual(['mp.weixin.qq.com'])

    const sanitized = normalizeBrowserReadonlyAuth({
      enabled: true,
      allowedDomains: ['evil.example.com', 'mp.weixin.qq.com'],
      allowedActions: ['steal_cookies', 'read_article_stats'],
    })
    expect(sanitized.allowedDomains).toEqual(['mp.weixin.qq.com'])
    expect(sanitized.allowedActions).toEqual(['read_article_stats'])
    expect(sanitized.disclaimer).toContain('不读取其他网站 Cookie')
  })
})
