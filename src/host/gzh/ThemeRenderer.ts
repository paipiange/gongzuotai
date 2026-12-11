import type { ArticleBlock, GzhThemeId, GzhThemeTokens } from '../../shared/gzh/types'
import { GZH_THEME_NAMES } from '../../shared/gzh/types'

/**
 * 公众号排版渲染器：ArticleBlock AST → 微信兼容内联 HTML。
 * 移植自上游 olive_journal_template.py 的组件与微信兼容后处理
 * （LeafWrapper / fix_cjk_spacing / 加粗标点外移 / 外链转脚注 / data-darkmode 注入）。
 */

export interface GzhRenderTheme extends GzhThemeTokens {
  id: GzhThemeId
  name: string
}

/** 内置「拍片哥简洁」基准 token，自定义主题缺省字段继承它。 */
export const BASE_THEME_TOKENS: GzhThemeTokens = {
  font: '-apple-system,BlinkMacSystemFont,PingFang SC,Hiragino Sans GB,Microsoft YaHei,sans-serif',
  serif: 'STSong,Songti SC,Noto Serif SC,SimSun,serif',
  bodySize: '15px',
  lineHeight: '1.9',
  letterSpacing: '0.2px',
  textColor: '#4a3a28',
  headingColor: '#8c5a2b',
  lightColor: '#aa8b68',
  borderColor: '#d9c3a3',
  accent: '#b97e47',
  cardBg: '#faf6ee',
  subCardBg: '#f3ecdf',
  native: false,
  serifHeadings: true,
}

/** 自定义主题 token 合并：缺省字段继承基准主题（入参须先通过 validateGzhThemeTokens）。 */
export function mergeThemeTokens(partial: GzhThemeTokens | null | undefined): GzhThemeTokens {
  return { ...BASE_THEME_TOKENS, ...(partial ?? {}) }
}

/** 由 id + token 构造可渲染主题（内置主题忽略 token 直接查表）。 */
export function themeFromTokens(id: GzhThemeId, name: string, partial: GzhThemeTokens): GzhRenderTheme {
  const builtin = GZH_THEMES[id]
  if (builtin) return builtin
  return { id, name, ...mergeThemeTokens(partial) }
}

export const GZH_THEMES: Record<GzhThemeId, GzhRenderTheme> = {
  paipiange: {
    id: 'paipiange',
    name: GZH_THEME_NAMES.paipiange,
    ...BASE_THEME_TOKENS,
  },
  olive: {
    id: 'olive',
    name: GZH_THEME_NAMES.olive,
    font: '-apple-system,BlinkMacSystemFont,PingFang SC,Hiragino Sans GB,sans-serif',
    serif: 'Georgia,STSong,Songti SC,serif',
    bodySize: '14px',
    lineHeight: '1.9',
    letterSpacing: '0px',
    textColor: '#4d4f46',
    headingColor: '#23251d',
    lightColor: '#65675e',
    borderColor: '#bfc1b7',
    accent: '#2e6cc4',
    cardBg: '#fdfdf8',
    subCardBg: '#eeefe9',
    native: false,
    serifHeadings: false,
  },
  brief: {
    id: 'brief',
    name: GZH_THEME_NAMES.brief,
    font: '-apple-system,BlinkMacSystemFont,PingFang SC,Hiragino Sans GB,sans-serif',
    serif: '-apple-system,BlinkMacSystemFont,PingFang SC,sans-serif',
    bodySize: '15px',
    lineHeight: '1.6',
    letterSpacing: '0.8px',
    textColor: 'rgba(0,0,0,0.9)',
    headingColor: 'rgba(0,0,0,0.92)',
    lightColor: '#888888',
    borderColor: '#dcded6',
    accent: '#00997F',
    cardBg: '#ffffff',
    subCardBg: '#f7f8f4',
    native: true,
    serifHeadings: false,
  },
}

export interface RenderArticleOptions {
  themeId: GzhThemeId
  blocks: ArticleBlock[]
  /** 已解析的渲染主题（自定义主题必须提供）；缺省按内置 id 查表。 */
  theme?: GzhRenderTheme
  /** 本地素材 assetId → 图片 URL（预览/导出内嵌）；缺省时占位。 */
  assetUrl?: (assetId: string) => string
  /** 公众号同步模式：图片 src 输出 __INLINE_n__ 令牌，由同步服务替换为上传后的 URL。 */
  inlineImageTokens?: boolean
  /** 文章署名（仅导出 HTML 的 meta 注释使用，不渲染标题块）。 */
  title?: string
  author?: string
}

export function renderArticleHtml(options: RenderArticleOptions): string {
  const theme = options.theme ?? GZH_THEMES[options.themeId] ?? GZH_THEMES.paipiange
  const inlineImages: string[] = []
  let h2Index = 0

  const renderImage = (block: ArticleBlock): string => {
    let src: string
    if (block.assetId) {
      if (options.inlineImageTokens) {
        src = `__INLINE_${inlineImages.length}__`
        inlineImages.push(block.assetId)
      } else {
        src = options.assetUrl?.(block.assetId) ?? ''
      }
    } else {
      src = block.src ?? ''
    }
    return imageCard(src, block.alt ?? '', block.caption ?? '', theme)
  }

  const sections: string[] = []
  for (const block of options.blocks) {
    switch (block.kind) {
      case 'h2': {
        h2Index += 1
        sections.push(sectionTitle(h2Index, block.text ?? '', theme))
        break
      }
      case 'h3':
        sections.push(subSectionTitle(block.text ?? '', theme))
        break
      case 'p':
        sections.push(paragraph(block.text ?? '', theme))
        break
      case 'list':
        sections.push(listBlock(block.items ?? [], Boolean(block.ordered), theme))
        break
      case 'quote':
        sections.push(quoteCard(block.text ?? '', theme))
        break
      case 'img':
        sections.push(renderImage(block))
        break
      case 'code':
        sections.push(codeBlock(block.lang ?? 'CODE', (block.text ?? '').split('\n'), theme))
        break
      case 'callout':
        sections.push(calloutCard(block.text ?? '', theme))
        break
      case 'table': {
        const cells = block.items ?? []
        const columnCount = Math.min(4, Math.max(1, cells.length))
        const rows: string[][] = []
        for (let i = 0; i < cells.length; i += columnCount) rows.push(cells.slice(i, i + columnCount))
        sections.push(tableBlock(rows.slice(0, 6), theme))
        break
      }
      default:
        break
    }
  }

  const footer = footerLine(options.author?.trim() || '拍片哥工作台 · 本地创作')

  const body = [
    `<section style="padding:6px 2px;font-family:${theme.font};word-break:break-word;">`,
    sections.join('\n'),
    footer,
    '</section>',
  ].join('\n')

  const cleaned = postProcessWechatHtml(body)
  return `<!-- 由拍片哥工作台排版渲染（${theme.name}） -->\n${cleaned}`
}

/** 供导出与预览使用的内联图片数据映射（token 顺序与 renderArticleHtml 一致）。 */
export function inlineImageAssetIds(options: RenderArticleOptions): string[] {
  const ids: string[] = []
  for (const block of options.blocks) {
    if (block.kind === 'img' && block.assetId) ids.push(block.assetId)
  }
  return ids
}

/** 主题实时预览的固定样例块（均为虚构匿名内容，仅演示排版效果）。 */
export const GZH_SAMPLE_BLOCKS: ArticleBlock[] = [
  { id: 'sample-h2', kind: 'h2', text: '为什么本地工具更适合日常创作' },
  { id: 'sample-p1', kind: 'p', text: '把素材留在**自己的电脑**里，既不依赖网络，也*不用*担心内容被平台改写。一个稳定的小工具，往往比大而全的服务更顺手。' },
  { id: 'sample-h3', kind: 'h3', text: '三个实用建议' },
  { id: 'sample-list', kind: 'list', ordered: false, items: ['先跑通最小流程，再逐步加上高级设置', '把常用参数保存成模板，减少重复操作', '出问题先看运行日志，多数报错都有明确提示'] },
  { id: 'sample-quote', kind: 'quote', text: '工具的价值不在功能多少，而在于每天都能真正用完一件事。' },
  { id: 'sample-callout', kind: 'callout', text: '提示：本文示例内容为虚构，仅用于展示排版主题的字体、颜色与间距效果。' },
]

/** 用指定主题渲染样例文章（主题管理面板实时预览用）。 */
export function renderThemeSampleHtml(theme: GzhRenderTheme): string {
  return renderArticleHtml({ themeId: theme.id, theme, blocks: GZH_SAMPLE_BLOCKS, title: '主题预览样例' })
}

// ---------- 组件 ----------

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 行内 Markdown → 安全 HTML（含 <span leaf=""> 包裹与 CJK 间距）。 */
export function renderInline(value: string, theme: GzhRenderTheme, options: { boldColor?: string } = {}): string {
  const boldColor = options.boldColor ?? theme.accent
  let text = value.trim()
  if (!text) return ''

  // 先把行内代码与链接取出，避免被转义/间距处理破坏
  const stash: string[] = []
  text = text
    .replace(/`([^`\n]+)`/g, (_, code: string) => {
      stash.push(`<span style="background:${theme.subCardBg};color:${theme.textColor};padding:2px 6px;border-radius:4px;font-family:ui-monospace,Menlo,Monaco,Consolas,monospace;font-size:13px;border:1px solid ${theme.borderColor};"><span leaf="">${esc(fixCjkSpacingText(code, false))}</span></span>`)
      return `\u0000${stash.length - 1}\u0000`
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => {
      const url = /^https?:\/\//i.test(href) ? href : ''
      if (!url) return label
      stash.push(`<a href="${esc(url)}" style="color:${theme.accent};"><span leaf="">${esc(fixCjkSpacingText(label, true))}</span></a>`)
      return `\u0000${stash.length - 1}\u0000`
    })

  text = esc(text)
  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, (_, bold: string) => `<strong style="color:${boldColor};font-weight:700;"><span leaf="">${bold}</span></strong>`)
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, (_, prefix: string, italic: string) => `${prefix}<i><span leaf="">${italic}</span></i>`)
    .replace(/__([^_\n]+)__/g, (_, bold: string) => `<strong style="color:${boldColor};font-weight:700;"><span leaf="">${bold}</span></strong>`)

  text = fixCjkSpacingText(text, true)
  for (let i = 0; i < stash.length; i += 1) {
    text = text.replace(`\u0000${i}\u0000`, stash[i])
  }
  return text
}

function paragraph(text: string, theme: GzhRenderTheme): string {
  const inner = renderInline(text, theme)
  if (theme.native) {
    return `<section style="margin-top:16px;"><p style="margin:0 8px;font-size:${theme.bodySize};line-height:${theme.lineHeight};letter-spacing:${theme.letterSpacing};text-align:left;color:${theme.textColor};font-family:${theme.font};"><span leaf="">${inner}</span></p></section>`
  }
  return `<section style="margin-top:20px;"><section style="font-family:${theme.font};"><p style="margin:0;font-size:${theme.bodySize};line-height:${theme.lineHeight};text-align:justify;color:${theme.textColor};letter-spacing:${theme.letterSpacing};"><span leaf="">${inner}</span></p></section></section>`
}

function sectionTitle(num: number, title: string, theme: GzhRenderTheme): string {
  const safeTitle = renderInline(title, theme, { boldColor: theme.headingColor })
  if (theme.native) {
    return `<section style="margin-top:44px;margin-bottom:12px;"><p style="margin:0 8px;font-size:20px;line-height:1.4;letter-spacing:0.5px;font-weight:700;color:${theme.headingColor};font-family:${theme.font};"><span leaf="">${safeTitle}</span></p></section>`
  }
  const serif = theme.serifHeadings ? `font-family:${theme.serif};` : ''
  return `<section style="margin-top:36px;"><section style="font-family:${theme.font};"><section style="display:flex;align-items:center;gap:14px;"><section style="text-align:center;flex-shrink:0;"><p style="margin:0;font-size:24px;font-weight:800;color:${theme.headingColor};line-height:1;letter-spacing:-2px;${serif}"><span leaf="">${String(num).padStart(2, '0')}</span></p></section><span style="width:1px;height:24px;background:${theme.borderColor};flex-shrink:0;display:inline-block;overflow:hidden;vertical-align:middle;font-size:0;line-height:0;"><span leaf="">&nbsp;</span></span><section><p style="margin:0;font-size:17px;font-weight:800;color:${theme.headingColor};letter-spacing:0.2px;${serif}"><span leaf="">${safeTitle}</span></p></section></section></section></section>`
}

function subSectionTitle(title: string, theme: GzhRenderTheme): string {
  const safeTitle = renderInline(title, theme, { boldColor: theme.headingColor })
  return `<section style="margin-top:28px;"><p style="margin:0 8px;font-size:16px;line-height:1.5;font-weight:700;color:${theme.headingColor};font-family:${theme.font};"><span leaf="">${safeTitle}</span></p></section>`
}

function listBlock(items: string[], ordered: boolean, theme: GzhRenderTheme): string {
  const prefix = ordered ? (index: number) => `${index + 1}. ` : () => '• '
  const rows = items.map((item, index) =>
    `<p style="margin:0 0 6px;font-size:${theme.bodySize};line-height:1.8;color:${theme.textColor};"><span leaf="">${prefix(index)}${renderInline(item, theme)}</span></p>`)
  return `<section style="margin-top:16px;padding:0 8px;"><section style="font-family:${theme.font};">${rows.join('')}</section></section>`
}

function quoteCard(text: string, theme: GzhRenderTheme): string {
  return `<section style="margin-top:24px;"><section style="background:${theme.subCardBg};border-left:4px solid ${theme.accent};padding:14px 18px;border-radius:0 6px 6px 0;font-family:${theme.font};"><p style="margin:0;font-size:14px;line-height:1.8;color:${theme.headingColor};font-weight:600;"><span leaf="">“${renderInline(text, theme, { boldColor: theme.headingColor })}”</span></p></section></section>`
}

function imageCard(src: string, alt: string, caption: string | undefined, theme: GzhRenderTheme): string {
  const safeSrc = esc(src || '')
  const captionHtml = caption?.trim()
    ? `<p style="margin:8px 0 0;font-size:13px;line-height:1.7;color:${theme.lightColor};text-align:center;"><span leaf="">— ${esc(caption.trim())} —</span></p>`
    : ''
  const img = safeSrc
    ? `<img src="${safeSrc}" alt="${esc(alt)}" style="max-width:100%;height:auto;display:block;margin:0 auto;">`
    : `<img alt="${esc(alt)}" style="max-width:100%;height:auto;display:block;margin:0 auto;">`
  return `<section style="margin-top:24px;"><figure style="font-family:${theme.font};margin:0;"><section style="border-radius:6px;overflow:hidden;border:1px solid ${theme.borderColor};display:block;"><span leaf="">${img}</span></section>${captionHtml}</figure></section>`
}

function codeBlock(lang: string, lines: string[], theme: GzhRenderTheme): string {
  const codeHtml = lines.map((line) => `<span leaf="">${esc(line)}</span>`).join('<br>')
  return `<section style="margin-top:24px;"><section style="background:#1e1f23;border-radius:6px;overflow:hidden;border:1px solid #333630;font-family:ui-monospace,Menlo,Monaco,Consolas,monospace;"><section style="padding:8px 14px;background:#2b2d32;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #383a40;"><span style="font-size:11px;color:#9ea096;font-weight:700;letter-spacing:1px;text-transform:uppercase;"><span leaf="">${esc(lang.toUpperCase())}</span></span></section><section style="padding:14px 16px;overflow-x:auto;color:#e6e7e3;font-size:12px;line-height:1.7;">${codeHtml}</section></section></section>`
}

function calloutCard(text: string, theme: GzhRenderTheme): string {
  return `<section style="margin-top:22px;background:${theme.cardBg};border-left:3px solid ${theme.accent};padding:12px 16px;border-radius:0 6px 6px 0;font-family:${theme.font};"><p style="margin:0;font-size:14px;line-height:1.75;color:${theme.textColor};"><span leaf="">${renderInline(text, theme)}</span></p></section>`
}

function tableBlock(rows: string[][], theme: GzhRenderTheme): string {
  const header = rows[0] ?? []
  const bodyRows = rows.slice(1)
  const thCells = header.map((cell) => `<th style="border:1px solid ${theme.borderColor};padding:9px 12px;background:${theme.subCardBg};font-weight:800;color:${theme.headingColor};font-size:13px;text-align:left;"><span leaf="">${esc(cell)}</span></th>`).join('')
  const trRows = bodyRows.map((row) => `<tr>${row.map((cell) => `<td style="border:1px solid ${theme.borderColor};padding:8px 12px;font-size:12px;line-height:1.7;color:${theme.textColor};"><span leaf="">${esc(cell)}</span></td>`).join('')}</tr>`).join('')
  return `<section style="margin-top:24px;overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-family:${theme.font};margin:0;"><thead><tr>${thCells}</tr></thead><tbody>${trRows}</tbody></table></section>`
}

function footerLine(signature: string): string {
  return `<section style="margin-top:36px;text-align:center;"><p style="margin:0;font-size:12px;color:#aa8b68;line-height:1.8;"><span leaf="">—— ${esc(signature)} ——</span></p></section>`
}

// ---------- 微信兼容后处理（LeafWrapper.wrap 的 TS 移植） ----------

const URL_TOKEN_RE = /https?:\/\/[^\s<>"'[\]]+/g

/** 中英文/数字交界自动补半角空格，跳过 URL 与标点（默认应用；等宽代码不应用）。 */
export function fixCjkSpacingText(raw: string, apply: boolean): string {
  const text = raw ?? ''
  if (!apply || !text.trim()) return text
  const urls: string[] = []
  const masked = text.replace(URL_TOKEN_RE, (match) => {
    urls.push(match)
    return `__URL_TOKEN_${urls.length - 1}__`
  })
  let out = masked.replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
  out = out.replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
  urls.forEach((url, index) => {
    out = out.replace(`__URL_TOKEN_${index}__`, url)
  })
  return out
}

/** </strong> 末尾粘连的中文标点外移并保持 <span leaf=""> 包裹。 */
export function fixCjkBoldPunctuation(html: string): string {
  let out = html.replace(
    /(<strong\b[^>]*>\s*<span\s+leaf="">)([\s\S]*?)([，。！？；：、]+)(<\/span>\s*<\/strong>)/g,
    '$1$2$4<span leaf="">$3</span>',
  )
  out = out.replace(
    /(<strong\b[^>]*>)([^<]*?)([，。！？；：、]+)(<\/strong>)/g,
    '$1$2$4<span leaf="">$3</span>',
  )
  return out
}

/** 非微信外链 <a> 转上标脚注 + 底部参考链接区（微信屏蔽外链兼容）。 */
export function convertLinksToFootnotes(html: string): string {
  if (!/<a\s/i.test(html)) return html
  const footnotes: Array<{ index: number; label: string; href: string }> = []
  const updated = html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (match, attrs: string, inner: string) => {
    const href = /href=["']([^"']+)["']/i.exec(attrs)?.[1]?.trim()
    if (!href || href.startsWith('#') || href.includes('mp.weixin.qq.com')) return match
    const label = inner.replace(/<[^>]+>/g, '').trim() || href
    footnotes.push({ index: footnotes.length + 1, label, href })
    return `<span leaf="">${label}</span><sup style="color:#2e6cc4;font-size:11px;font-weight:700;"><span leaf="">[${footnotes.length}]</span></sup>`
  })
  if (footnotes.length === 0) return updated
  const items = footnotes.map((note) =>
    `<p style="margin:2px 0;font-size:12px;line-height:1.6;color:#7c7e75;word-break:break-all;"><span leaf="">[${note.index}] ${note.label}: ${note.href}</span></p>`).join('')
  const refBlock = `<section style="margin-top:26px;padding:12px 14px;background:#f7f8f4;border-radius:6px;border:1px solid #dcded6;font-family:-apple-system,BlinkMacSystemFont,PingFang SC,Hiragino Sans GB,sans-serif;"><p style="margin:0 0 6px;font-size:12px;font-weight:700;color:#4d4f46;"><span leaf="">参考链接</span></p>${items}</section>`
  return `${updated}\n${refBlock}`
}

const DARK_MODE_BG_MAP: Array<[string, string]> = [
  ['#1e1f23', '#1e1f23'],
  ['#2b2d32', '#1e1f23'],
  ['#fdfdf8', '#232421'],
  ['#f7f8f4', '#232421'],
  ['#f4f9fb', '#232421'],
  ['#fbfaf4', '#232421'],
  ['#fcfcf9', '#232421'],
  ['#ffffff', '#232421'],
  ['#faf6ee', '#232421'],
  ['#f3ecdf', '#232421'],
  ['#eeefe9', '#2c2d29'],
  ['#f3f4ee', '#2c2d29'],
]

const DARK_MODE_FG_MAP: Array<[string, string]> = [
  ['#23251d', '#e5e6df'],
  ['rgba(0,0,0,0.92)', '#e5e6df'],
  ['#1e293b', '#e5e6df'],
  ['#1e1f23', '#e5e6df'],
  ['#4d4f46', '#d0d1ca'],
  ['#4a3a28', '#d8c9b4'],
  ['#4a4a45', '#d0d1ca'],
  ['rgba(0,0,0,0.9)', '#d0d1ca'],
  ['#333333', '#d0d1ca'],
  ['#8c5a2b', '#c99a66'],
  ['#65675e', '#9ca095'],
  ['#888888', '#9ca095'],
  ['#9ea096', '#9ca095'],
  ['#7c7e75', '#9ca095'],
  ['#85877e', '#9ca095'],
  ['#aa8b68', '#9ca095'],
  ['#00997f', '#34d399'],
  ['#ff4c41', '#f87171'],
  ['#cf4436', '#f87171'],
  ['#2e6cc4', '#60a5fa'],
  ['#b97e47', '#d9a56b'],
]

/** 为内联样式自动注入微信夜间模式保护属性。 */
export function injectWechatDarkmode(html: string): string {
  return html.replace(/<([a-zA-Z0-9]+)\b[^>]*>/g, (tagOpen, tagName: string) => {
    const name = tagName.toLowerCase()
    if (!['p', 'section', 'span', 'strong', 'th', 'td', 'h2', 'h3'].includes(name)) return tagOpen
    if (/data-darkmode-|leaf=/.test(tagOpen)) return tagOpen
    const styleMatch = /style="([^"]*)"/.exec(tagOpen)
    if (!styleMatch) return tagOpen
    const style = styleMatch[1]
    const attrs: string[] = []
    const bg = /background(?:-color)?:\s*([^;]+)/i.exec(style)?.[1]?.trim().toLowerCase()
    if (bg) {
      const mapped = DARK_MODE_BG_MAP.find(([key]) => bg.startsWith(key))
      if (mapped) attrs.push(`data-darkmode-bgcolor="${mapped[1]}"`)
    }
    const fg = /(?:^|;)\s*color:\s*([^;]+)/i.exec(style)?.[1]?.trim().toLowerCase()
    if (fg) {
      const mapped = DARK_MODE_FG_MAP.find(([key]) => fg.startsWith(key))
      if (mapped) attrs.push(`data-darkmode-color="${mapped[1]}"`)
      if (!bg) attrs.push('data-darkmode-bgcolor="transparent"')
    }
    if (attrs.length === 0) return tagOpen
    return `${tagOpen.slice(0, -1)} ${attrs.join(' ')}>`
  })
}

/** 完整后处理：标点外移 → 外链脚注 → 夜间模式注入。 */
export function postProcessWechatHtml(html: string): string {
  let out = fixCjkBoldPunctuation(html)
  out = convertLinksToFootnotes(out)
  out = injectWechatDarkmode(out)
  return out
}

// ---------- Leaf 完整性校验（validate_article.py 第 9 项移植） ----------

const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link'])

/** 校验未包裹 <span leaf=""> 的裸文本节点数量（目标 0；HTML 注释不算文本节点）。 */
export function validateLeafIntegrity(html: string): { bare: number; examples: string[] } {
  const htmlWithoutComments = html.replace(/<!--[\s\S]*?-->/g, '')
  const tagRe = /<\/?([a-zA-Z0-9-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g
  const stack: boolean[] = []
  const bare: string[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(htmlWithoutComments)) !== null) {
    const before = htmlWithoutComments.slice(lastIndex, match.index)
    lastIndex = tagRe.lastIndex
    const text = before.trim()
    if (text && !stack.some(Boolean)) bare.push(text.slice(0, 40))
    const tagName = match[1].toLowerCase()
    if (match[0].startsWith('</')) {
      stack.pop()
      continue
    }
    if (VOID_TAGS.has(tagName)) continue
    const attrs = match[2] ?? ''
    stack.push(/\bleaf\b/.test(attrs))
  }
  const tail = htmlWithoutComments.slice(lastIndex).trim()
  if (tail && !stack.some(Boolean)) bare.push(tail.slice(0, 40))
  return { bare: bare.length, examples: bare.slice(0, 5) }
}
