import { describe, expect, it } from 'vitest'
import type { ArticleBlock } from '../../shared/gzh/types'
import {
  BASE_THEME_TOKENS,
  convertLinksToFootnotes,
  fixCjkBoldPunctuation,
  fixCjkSpacingText,
  inlineImageAssetIds,
  mergeThemeTokens,
  postProcessWechatHtml,
  renderArticleHtml,
  renderThemeSampleHtml,
  themeFromTokens,
  validateLeafIntegrity,
} from './ThemeRenderer'

describe('renderArticleHtml', () => {
  it('渲染标题/段落并保证所有文本节点包裹 leaf', () => {
    const blocks: ArticleBlock[] = [
      { id: 'b1', kind: 'h2', text: '第一节' },
      { id: 'b2', kind: 'p', text: '这是 **加粗** 的段落，还有行内代码 `npm i` 与列表。' },
    ]
    const html = renderArticleHtml({ themeId: 'paipiange', blocks, title: '测试', author: '拍片哥' })
    expect(html).toContain('<strong')
    expect(html).not.toMatch(/<h1\b/)
    expect(validateLeafIntegrity(html).bare).toBe(0)
  })

  it('行内 HTML 被转义，无法注入脚本', () => {
    const blocks: ArticleBlock[] = [{ id: 'b1', kind: 'p', text: '<script>alert(1)</script><img src=x onerror=alert(1)>' }]
    const html = renderArticleHtml({ themeId: 'paipiange', blocks })
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;')
  })

  it('HTML 注释不计入 leaf 完整性', () => {
    const html = '<!-- 渲染注释 --><p><span leaf="">正文</span></p>'
    expect(validateLeafIntegrity(html).bare).toBe(0)
  })

  it('素材图片输出 __INLINE_n__ 令牌，外链图片保留原地址', () => {
    const blocks: ArticleBlock[] = [
      { id: 'b1', kind: 'img', assetId: 'asset-1', alt: '本地图' },
      { id: 'b2', kind: 'img', src: 'https://example.com/remote.png', alt: '外链图' },
    ]
    const html = renderArticleHtml({ themeId: 'paipiange', blocks, inlineImageTokens: true })
    expect(html).toContain('__INLINE_0__')
    expect(html).toContain('https://example.com/remote.png')
    expect(inlineImageAssetIds({ themeId: 'paipiange', blocks })).toEqual(['asset-1'])
  })

  it('assetUrl 回调用于预览素材地址', () => {
    const blocks: ArticleBlock[] = [{ id: 'b1', kind: 'img', assetId: 'asset-1', alt: '图' }]
    const html = renderArticleHtml({ themeId: 'paipiange', blocks, assetUrl: (id) => `/api/paipiange.asset?id=${id}` })
    expect(html).toContain('/api/paipiange.asset?id=asset-1')
    expect(html).not.toContain('__INLINE_')
  })

  it('外链转换为脚注并附加参考链接区', () => {
    const blocks: ArticleBlock[] = [{ id: 'b1', kind: 'p', text: '看这个 [示例站](https://example.com/a)。' }]
    const html = renderArticleHtml({ themeId: 'paipiange', blocks })
    expect(html).toContain('参考链接')
    expect(html).toContain('https://example.com/a')
    expect(html).toContain('[1]')
  })
})

describe('fixCjkSpacingText', () => {
  it('中英文交界补空格，URL 不受影响', () => {
    expect(fixCjkSpacingText('用ABC工具', true)).toBe('用 ABC 工具')
    expect(fixCjkSpacingText('下载 https://a.com/x.zip 文件', true)).toBe('下载 https://a.com/x.zip 文件')
    expect(fixCjkSpacingText('用ABC工具', false)).toBe('用ABC工具')
  })
})

describe('fixCjkBoldPunctuation', () => {
  it('加粗尾部标点外移并保持 leaf 包裹', () => {
    const input = '<strong style="color:#1e1f23;"><span leaf="">结论。</span></strong>'
    const out = fixCjkBoldPunctuation(input)
    expect(out).toBe('<strong style="color:#1e1f23;"><span leaf="">结论</span></strong><span leaf="">。</span>')
  })
})

describe('convertLinksToFootnotes', () => {
  it('普通外链转脚注，微信链接保留', () => {
    const html = '<p><a href="https://example.com">示例</a></p><p><a href="https://mp.weixin.qq.com/s/abc">微信原文</a></p>'
    const out = convertLinksToFootnotes(html)
    expect(out).toContain('参考链接')
    expect(out).toContain('[1] 示例: https://example.com')
    expect(out).toContain('<a href="https://mp.weixin.qq.com/s/abc">微信原文</a>')
  })
})

describe('postProcessWechatHtml', () => {
  it('为带背景/文字色的标签注入夜间模式属性', () => {
    const html = '<p style="margin:0;color:#23251d;background:#fdfdf8;">文字</p>'
    const out = postProcessWechatHtml(html)
    expect(out).toContain('data-darkmode-bgcolor=')
    expect(out).toContain('data-darkmode-color=')
  })
})

describe('validateLeafIntegrity', () => {
  it('统计裸文本节点', () => {
    expect(validateLeafIntegrity('<p>裸文本</p>').bare).toBe(1)
    expect(validateLeafIntegrity('<p><span leaf="">包裹</span></p>').bare).toBe(0)
    expect(validateLeafIntegrity('<img src="x.png"><p><span leaf="">包裹</span></p>').bare).toBe(0)
  })
})

describe('P1.3 自定义主题 token 合并与样例渲染', () => {
  it('mergeThemeTokens 缺省字段继承 BASE_THEME_TOKENS', () => {
    const merged = mergeThemeTokens({ accent: '#123456', bodySize: '16px' })
    expect(merged.accent).toBe('#123456')
    expect(merged.bodySize).toBe('16px')
    expect(merged.textColor).toBe(BASE_THEME_TOKENS.textColor)
    expect(merged.headingColor).toBe(BASE_THEME_TOKENS.headingColor)
  })

  it('themeFromTokens 自定义 id 不回落到内置主题', () => {
    const custom = themeFromTokens('custom:test-1', '测试蓝', { headingColor: '#114477', accent: '#2266aa' })
    expect(custom.id).toBe('custom:test-1')
    expect(custom.name).toBe('测试蓝')
    expect(custom.headingColor).toBe('#114477')
    expect(custom.accent).toBe('#2266aa')
  })

  it('renderThemeSampleHtml 输出含自定义色且所有文本节点 leaf 完整', () => {
    const custom = themeFromTokens('custom:test-2', '青瓷刊物', {
      headingColor: '#1f5a52',
      accent: '#2a7f72',
      textColor: '#2c3330',
      bodySize: '16px',
    })
    const html = renderThemeSampleHtml(custom)
    expect(html).toContain('青瓷刊物')
    expect(html).toContain('#1f5a52')
    expect(html).toContain('#2c3330')
    expect(validateLeafIntegrity(html).bare).toBe(0)
  })
})
