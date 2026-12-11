import { describe, expect, it } from 'vitest'
import type { ArticleBlock } from '../../shared/gzh/types'
import { renderArticleHtml } from './ThemeRenderer'
import { countCjk, runQualityValidation, scoreTitle4Dim, blocksToParagraphs } from './QualityValidator'

const h2 = (id: string, text: string): ArticleBlock => ({ id, kind: 'h2', text })
const p = (id: string, text: string): ArticleBlock => ({ id, kind: 'p', text })

/** paipiange 窗口（300-500 字）内的一篇合格正文：段落短、含数字动作、无八股与红线词。 */
function passingArticle(): { title: string; blocks: ArticleBlock[] } {
  const blocks: ArticleBlock[] = [
    h2('b1', '先别急着拍视频'),
    p('b2', '很多新手第一周就把片子发出去，结果播放量只有个位数，坚持一个月也没有起色。'),
    p('b3', '问题往往不在剪辑水平，而在选题这一步就埋了坑，很多人到现在都没意识到。'),
    h2('b4', '第一个坑是追热点'),
    p('b5', '热点生命周期很短，你追完热点，别人已经发了三十条同款视频。'),
    p('b6', '没有辨识度的内容，观众刷过去就忘了，不会记得你。'),
    h2('b7', '第二个坑是自嗨'),
    p('b8', '自己觉得有趣的内容，陌生人未必买账。'),
    p('b9', '发布前先问一句：别人为什么要看完这一条？'),
    h2('b10', '第三个坑是标题党'),
    p('b11', '封面文案夸大，观众点进来发现货不对板，直接划走。'),
    p('b12', '一次两次之后，还会顺手取关，账号权重也受影响。'),
    h2('b13', '一张清单避开所有坑'),
    p('b14', '先定受众再定选题，把力气花在选题上比花在剪辑上更值。'),
    p('b15', '每周花十分钟复盘数据，用真实反馈替换拍脑袋的直觉和运气。'),
    { id: 'b16', kind: 'list', items: ['选题前先写下目标受众的三个特征', '每周固定时间看一次后台数据', '一条视频只讲清一个点', '把选题当成最值得花时间的一步'] },
  ]
  return { title: '新手做短视频容易踩的三个选题坑', blocks }
}

function validated(partial: { title?: string; blocks?: ArticleBlock[]; themeHtml?: string; imageCount?: number; styleId?: 'paipiange' }) {
  const article = passingArticle()
  const blocks = partial.blocks ?? article.blocks
  const themeHtml = partial.themeHtml === undefined
    ? renderArticleHtml({ themeId: 'paipiange', blocks })
    : partial.themeHtml
  return runQualityValidation({
    title: partial.title ?? article.title,
    blocks,
    styleId: partial.styleId ?? 'paipiange',
    themeHtml,
    imageCount: partial.imageCount,
    ruleVersion: 'test-1',
  })
}

describe('scoreTitle4Dim', () => {
  it('极客黑话标题的受众维度扣至 0 分', () => {
    const scored = scoreTitle4Dim('Docker 软路由内网穿透固件编译指南')
    expect(scored.dimensions.audience_match_15).toBe(0)
    expect(scored.notes.join('')).toContain('黑话')
  })

  it('大众受众词 + 免费利益点的标题得分更高', () => {
    const good = scoreTitle4Dim('微信里这个免费功能能帮你省下会员费')
    const jargon = scoreTitle4Dim('Docker 软路由内网穿透固件编译指南')
    expect(good.dimensions.audience_match_15).toBeGreaterThan(0)
    expect(good.score).toBeGreaterThan(jargon.score)
  })

  it('空洞标题党词显著拉低传播维度并给出提示', () => {
    const scored = scoreTitle4Dim('震惊！这个工具逆天了！')
    expect(scored.dimensions.viral_potential_35).toBeLessThan(35)
    expect(scored.notes.join('')).toContain('空洞标题党')
  })

  it('总分与等级对应', () => {
    expect(scoreTitle4Dim('微信里这个免费功能能帮你省下会员费').score).toBeGreaterThanOrEqual(0)
    expect(['S', 'A', 'B', 'C']).toContain(scoreTitle4Dim('任意标题').grade)
  })
})

describe('runQualityValidation（9 项检测）', () => {
  it('合格正文全部通过硬性检测（hardFails = 0）', () => {
    const report = validated({})
    expect(report.checks).toHaveLength(9)
    expect(report.passed).toBe(true)
    expect(report.hardFails).toBe(0)
    const names = report.checks.map((check) => check.name)
    expect(names).toEqual([
      'title_quality', 'word_count', 'mobile_paragraph_lines', 'ai_buzzwords',
      'compliance_redlines', 'image_cadence', 'info_density', 'opening_and_structure', 'leaf_integrity',
    ])
    expect(report.checks.find((c) => c.name === 'word_count')?.status).toBe('pass')
  })

  it('纯汉字字数处于风格窗口内', () => {
    const { blocks } = passingArticle()
    const total = countCjk(blocks.map((b) => (b.kind === 'list' ? (b.items ?? []).join(' ') : b.text ?? '')).join(' '))
    expect(total).toBeGreaterThanOrEqual(300)
    expect(total).toBeLessThanOrEqual(500)
  })

  it('标题超过 26 字是硬性失败', () => {
    const report = validated({ title: '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十' })
    expect(report.passed).toBe(false)
    expect(report.checks.find((c) => c.name === 'title_quality')?.status).toBe('fail')
    expect(report.issues.some((i) => i.code === 'title_quality:error')).toBe(true)
  })

  it('绝对死刑词触发合规硬性失败', () => {
    const blocks = [p('b1', '这个游戏逼氪太狠了，很多人都在吐槽。'), p('b2', '不过也有免费的活动可以参加。')]
    const report = validated({ blocks })
    expect(report.passed).toBe(false)
    expect(report.checks.find((c) => c.name === 'compliance_redlines')?.status).toBe('fail')
  })

  it('后台回复暗号引流话术触发合规警告', () => {
    const blocks = [p('b1', '想要完整清单，后台回复关键词领取。')]
    const report = validated({ blocks })
    const compliance = report.checks.find((c) => c.name === 'compliance_redlines')
    expect(compliance?.status).toBe('warning')
    expect(report.issues.some((i) => i.code === 'compliance_redlines:warning')).toBe(true)
  })

  it('AI 八股词触发警告', () => {
    const blocks = [p('b1', '这个方案赋能了我们的业务流程。'), p('b2', '整体打法已经形成闭环。')]
    const report = validated({ blocks })
    expect(report.checks.find((c) => c.name === 'ai_buzzwords')?.status).toBe('warning')
  })

  it('裸文本节点（未包裹 leaf）触发硬性失败', () => {
    const report = validated({ themeHtml: '<p>没有包裹 span 的裸文本节点</p>' })
    const leaf = report.checks.find((c) => c.name === 'leaf_integrity')
    expect(leaf?.status).toBe('fail')
    expect(report.passed).toBe(false)
  })

  it('正文过短给出字数警告但不阻断', () => {
    const blocks = [p('b1', '这篇文章很短，只有一句话。')]
    const report = validated({ blocks })
    expect(report.checks.find((c) => c.name === 'word_count')?.status).toBe('warning')
    expect(report.passed).toBe(true)
  })

  it('配图不足给出图文节奏警告但不阻断', () => {
    const report = validated({ imageCount: 0 })
    expect(report.checks.find((c) => c.name === 'image_cadence')?.status).toBe('warning')
  })
})

describe('blocksToParagraphs', () => {
  it('抽取段落、列表项与引用，忽略代码与表格', () => {
    const blocks: ArticleBlock[] = [
      p('b1', '第一段'),
      { id: 'b2', kind: 'list', items: ['甲', '乙'] },
      { id: 'b3', kind: 'quote', text: '引用' },
      { id: 'b4', kind: 'code', text: 'console.log(1)' },
      { id: 'b5', kind: 'table', items: ['a', 'b'] },
    ]
    expect(blocksToParagraphs(blocks)).toEqual(['第一段', '甲', '乙', '引用'])
  })
})
