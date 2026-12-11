/**
 * P1.4 小绿书纯共享工具：3:4 文字卡片 SVG 渲染、版式/字号标签与校验常量。
 * Host（ZIP 离线导出）与 Client（实时编辑预览）共用，无 Node/DOM 依赖。
 */

import type { GzhStickerCard, GzhStickerFontSize, GzhStickerLayout, GzhThemeTokens } from './types'

export const GZH_STICKER_WIDTH = 768
export const GZH_STICKER_HEIGHT = 1024
export const GZH_STICKER_MIN_POINTS = 4
export const GZH_STICKER_MAX_POINTS = 8

export const GZH_STICKER_LAYOUTS: Array<{ id: GzhStickerLayout; label: string }> = [
  { id: 'classic', label: '经典刊物' },
  { id: 'minimal', label: '极简留白' },
  { id: 'editorial', label: '编辑卡片' },
  { id: 'quote', label: '金句大字' },
]

export const GZH_STICKER_FONT_SIZES: Array<{ id: GzhStickerFontSize; label: string }> = [
  { id: 'sm', label: '小字' },
  { id: 'md', label: '标准' },
  { id: 'lg', label: '大字' },
]

export function isStickerLayout(value: unknown): value is GzhStickerLayout {
  return value === 'classic' || value === 'minimal' || value === 'editorial' || value === 'quote'
}

export function isStickerFontSize(value: unknown): value is GzhStickerFontSize {
  return value === 'sm' || value === 'md' || value === 'lg'
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 按近似视觉宽度（中文=2，ASCII=1）折行，避免文字溢出 3:4 画布。 */
export function wrapCjkLines(text: string, maxUnits: number, maxLines: number): string[] {
  const cleaned = text.replace(/\r/g, '').trim()
  if (!cleaned) return []
  const out: string[] = []
  for (const paragraph of cleaned.split('\n')) {
    const trimmed = paragraph.trim()
    if (!trimmed) continue
    let line = ''
    let units = 0
    for (const ch of trimmed) {
      const w = /[\u0000-\u00ff]/.test(ch) ? 1 : 2
      if (units + w > maxUnits && line) {
        out.push(line)
        if (out.length >= maxLines) return out
        line = ch
        units = w
      } else {
        line += ch
        units += w
      }
    }
    if (line) {
      out.push(line)
      if (out.length >= maxLines) return out
    }
  }
  return out.slice(0, maxLines)
}

const FONT_SCALE: Record<GzhStickerFontSize, { title: number; sub: number; titleUnits: number; subUnits: number }> = {
  sm: { title: 40, sub: 26, titleUnits: 26, subUnits: 42 },
  md: { title: 48, sub: 30, titleUnits: 22, subUnits: 36 },
  lg: { title: 58, sub: 34, titleUnits: 18, subUnits: 30 },
}

/** 生成 3:4（768×1024）小绿书卡片 SVG，用于实时预览与未生图时的文字卡导出。 */
export function renderStickerCardSvg(card: GzhStickerCard, tokens?: GzhThemeTokens | null): string {
  const bg = tokens?.cardBg || '#faf6ee'
  const subBg = tokens?.subCardBg || '#f3ecdf'
  const heading = tokens?.headingColor || '#8c5a2b'
  const text = tokens?.textColor || '#4a3a28'
  const accent = tokens?.accent || '#b97e47'
  const border = tokens?.borderColor || '#d9c3a3'
  const font = escapeXml(tokens?.font || 'PingFang SC, Microsoft YaHei, sans-serif')

  const scale = FONT_SCALE[card.fontSize] ?? FONT_SCALE.md
  const titleSize = card.kind === 'cover' ? scale.title + 8 : scale.title
  const subSize = scale.sub
  const titleLines = wrapCjkLines(card.title || '未命名卡片', card.kind === 'cover' ? scale.titleUnits - 2 : scale.titleUnits, 4)
  const subLines = wrapCjkLines(card.subtitle || '', scale.subUnits, 8)
  const badge = escapeXml((card.badge || (card.kind === 'cover' ? '封面' : `要点 ${String(card.index).padStart(2, '0')}`)).slice(0, 16))

  const isQuote = card.layout === 'quote'
  const isMinimal = card.layout === 'minimal'
  const isEditorial = card.layout === 'editorial'
  const align = isQuote ? 'middle' : 'start'
  const textX = isQuote ? 384 : 76

  const frameSvg = isMinimal
    ? `<rect x="40" y="40" width="688" height="944" rx="18" fill="${escapeXml(bg)}" stroke="${escapeXml(border)}" stroke-width="2" />`
    : isEditorial
      ? `<rect x="32" y="32" width="704" height="960" rx="22" fill="${escapeXml(subBg)}" />
         <rect x="52" y="130" width="664" height="790" rx="16" fill="${escapeXml(bg)}" stroke="${escapeXml(border)}" stroke-width="2" />`
      : isQuote
        ? `<rect x="36" y="36" width="696" height="952" rx="24" fill="${escapeXml(bg)}" stroke="${escapeXml(accent)}" stroke-width="3" />
           <text x="384" y="210" text-anchor="middle" font-size="120" fill="${escapeXml(accent)}" opacity="0.22" font-family="${font}">“</text>`
        : `<rect x="36" y="36" width="696" height="952" rx="24" fill="${escapeXml(bg)}" stroke="${escapeXml(border)}" stroke-width="2" />
           <rect x="36" y="36" width="696" height="16" rx="8" fill="${escapeXml(accent)}" />`

  const titleStartY = isQuote ? 310 : card.kind === 'cover' ? 280 : 250
  const titleLineHeight = Math.round(titleSize * 1.42)
  const titleSvg = titleLines
    .map((line, i) => `<text x="${textX}" y="${titleStartY + i * titleLineHeight}" text-anchor="${align}" font-size="${titleSize}" font-weight="700" fill="${escapeXml(heading)}" font-family="${font}">${escapeXml(line)}</text>`)
    .join('\n  ')

  const dividerY = titleStartY + Math.max(1, titleLines.length) * titleLineHeight + 18
  const subStartY = dividerY + 56
  const subLineHeight = Math.round(subSize * 1.65)
  const subSvg = subLines
    .map((line, i) => `<text x="${textX}" y="${subStartY + i * subLineHeight}" text-anchor="${align}" font-size="${subSize}" fill="${escapeXml(text)}" font-family="${font}">${escapeXml(line)}</text>`)
    .join('\n  ')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${GZH_STICKER_WIDTH}" height="${GZH_STICKER_HEIGHT}" viewBox="0 0 ${GZH_STICKER_WIDTH} ${GZH_STICKER_HEIGHT}">
  <rect width="${GZH_STICKER_WIDTH}" height="${GZH_STICKER_HEIGHT}" fill="${escapeXml(subBg)}" />
  ${frameSvg}
  <rect x="${isQuote ? 304 : 76}" y="86" width="160" height="44" rx="22" fill="${escapeXml(accent)}" />
  <text x="${isQuote ? 384 : 156}" y="116" text-anchor="middle" font-size="22" font-weight="600" fill="#ffffff" font-family="${font}">${badge}</text>
  ${titleSvg}
  <line x1="${isQuote ? 284 : 76}" y1="${dividerY}" x2="${isQuote ? 484 : 236}" y2="${dividerY}" stroke="${escapeXml(accent)}" stroke-width="4" stroke-linecap="round" />
  ${subSvg}
  <text x="76" y="948" font-size="20" fill="${escapeXml(text)}" opacity="0.55" font-family="${font}">3:4 小绿书卡片 · 拍片哥工作台</text>
</svg>`
}
