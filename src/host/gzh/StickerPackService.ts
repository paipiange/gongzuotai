/**
 * P1.4 小绿书服务纯逻辑：
 * - 从长文 ArticleBlock AST 派生 3:4 封面 + 4~8 张要点卡（与长文独立版本）
 * - 校验卡片文本/字号/排版编辑
 * - 构造单卡 3:4 生图提示词（供 GzhVisualService 逐图生成/重试）
 * - 构造离线预览 HTML 与文案文本（供 ZIP 导出）
 */

import { randomUUID } from 'node:crypto'
import type {
  GzhArticleVersion,
  GzhStickerCard,
  GzhStickerPack,
} from '../../shared/gzh/types'
import {
  GZH_STICKER_MAX_POINTS,
  GZH_STICKER_MIN_POINTS,
  isStickerFontSize,
  isStickerLayout,
} from '../../shared/gzh/stickerCard'
import { GzhError } from './types'

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 从长文 AST 抽取 1 张封面 + 4~8 张要点卡（纯函数，无副作用）。 */
export function buildStickerCardsFromArticle(
  article: Pick<GzhArticleVersion, 'title' | 'digest' | 'blocks'>,
  requestedPoints = 5,
): GzhStickerCard[] {
  const pointCount = Math.min(GZH_STICKER_MAX_POINTS, Math.max(GZH_STICKER_MIN_POINTS, Math.round(requestedPoints || 5)))
  const coverTitle = (article.title || '未命名小绿书').trim().slice(0, 40)
  const firstParagraph = article.blocks.find((b) => b.kind === 'p' && b.text?.trim())?.text ?? ''
  const coverSub = cleanInlineMarkdown(article.digest || firstParagraph).slice(0, 90)

  // 按 h2/h3 段落分组抽取要点
  const sections: Array<{ heading: string; points: string[] }> = []
  let current: { heading: string; points: string[] } | null = null
  for (const block of article.blocks) {
    if (block.kind === 'h2' || block.kind === 'h3') {
      const heading = cleanInlineMarkdown(block.text ?? '')
      if (heading) {
        current = { heading, points: [] }
        sections.push(current)
      }
      continue
    }
    if (block.kind === 'p' || block.kind === 'quote' || block.kind === 'callout') {
      const text = cleanInlineMarkdown(block.text ?? '')
      if (!text) continue
      if (!current) {
        current = { heading: '', points: [] }
        sections.push(current)
      }
      current.points.push(text)
    } else if (block.kind === 'list' && Array.isArray(block.items)) {
      const joined = block.items.map(cleanInlineMarkdown).filter(Boolean).slice(0, 4).join('\n')
      if (!joined) continue
      if (!current) {
        current = { heading: '', points: [] }
        sections.push(current)
      }
      current.points.push(joined)
    }
  }

  // 把章节整理为刚好 pointCount 张要点卡（不足则拆段落补足，超出则截断）
  const pointDrafts: Array<{ title: string; subtitle: string }> = []
  for (const sec of sections) {
    if (pointDrafts.length >= pointCount) break
    const title = (sec.heading || sec.points[0]?.slice(0, 24) || `核心要点 ${pointDrafts.length + 1}`).slice(0, 36)
    const subtitle = sec.points.join('\n').slice(0, 140) || title
    pointDrafts.push({ title, subtitle })
  }

  // 如果章节数不足 pointCount，从所有段落/列表里切分补齐到 4~8 张
  if (pointDrafts.length < pointCount) {
    const flatSentences = article.blocks
      .flatMap((b) => {
        if (b.kind === 'list' && Array.isArray(b.items)) return b.items.map(cleanInlineMarkdown)
        if ((b.kind === 'p' || b.kind === 'quote' || b.kind === 'callout') && b.text) return [cleanInlineMarkdown(b.text)]
        return []
      })
      .filter((line) => line.length >= 8)
    let cursor = 0
    while (pointDrafts.length < pointCount) {
      const snippet = flatSentences[cursor % Math.max(1, flatSentences.length)] ?? coverSub ?? coverTitle
      cursor += 1
      const num = pointDrafts.length + 1
      pointDrafts.push({
        title: `核心要点 ${String(num).padStart(2, '0')}`,
        subtitle: snippet.slice(0, 140),
      })
    }
  }

  const coverCard: GzhStickerCard = {
    id: `card-${randomUUID().slice(0, 8)}`,
    index: 0,
    kind: 'cover',
    title: coverTitle,
    subtitle: coverSub,
    badge: '封面',
    layout: 'classic',
    fontSize: 'lg',
    imagePrompt: `3:4 竖版小绿书封面插画，主题：${coverTitle}。暖棕金国风刊物感，留出清晰文字呼吸空间，构图简洁高级，无乱码文字，无水印。`,
    assetId: null,
    status: 'idle',
    error: null,
  }

  const pointCards: GzhStickerCard[] = pointDrafts.slice(0, pointCount).map((draft, idx) => ({
    id: `card-${randomUUID().slice(0, 8)}`,
    index: idx + 1,
    kind: 'point',
    title: draft.title,
    subtitle: draft.subtitle,
    badge: `要点 ${String(idx + 1).padStart(2, '0')}`,
    layout: idx === pointCount - 1 ? 'quote' : 'classic',
    fontSize: 'md',
    imagePrompt: `3:4 竖版要点配图卡片（第 ${idx + 1}/${pointCount} 张），主题：${draft.title}。画面呼应：${draft.subtitle.slice(0, 80)}。统一暖色刊物插画风，留白充足，无水印。`,
    assetId: null,
    status: 'idle',
    error: null,
  }))

  return [coverCard, ...pointCards]
}

/** 校验并规范化小绿书卡片数组（1 张封面 + 4~8 张要点卡）。 */
export function validateStickerCards(raw: unknown): GzhStickerCard[] {
  if (!Array.isArray(raw)) throw new GzhError('卡片列表格式无效', 'PLAN_INVALID', 400)
  const minTotal = 1 + GZH_STICKER_MIN_POINTS
  const maxTotal = 1 + GZH_STICKER_MAX_POINTS
  if (raw.length < minTotal || raw.length > maxTotal) {
    throw new GzhError(`小绿书需包含 1 张封面与 ${GZH_STICKER_MIN_POINTS}~${GZH_STICKER_MAX_POINTS} 张要点卡（共 ${minTotal}~${maxTotal} 张）`, 'PLAN_INVALID', 400)
  }
  const out: GzhStickerCard[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i] as Record<string, unknown> | null
    if (!item || typeof item !== 'object') throw new GzhError(`第 ${i + 1} 张卡片数据无效`, 'PLAN_INVALID', 400)
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : `card-${i}`
    const kind = i === 0 ? 'cover' : 'point'
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 60) : ''
    if (!title) throw new GzhError(`第 ${i + 1} 张卡片标题不能为空`, 'PLAN_INVALID', 400)
    const subtitle = typeof item.subtitle === 'string' ? item.subtitle.trim().slice(0, 300) : ''
    const badge = typeof item.badge === 'string' && item.badge.trim()
      ? item.badge.trim().slice(0, 16)
      : (kind === 'cover' ? '封面' : `要点 ${String(i).padStart(2, '0')}`)
    const layout = isStickerLayout(item.layout) ? item.layout : 'classic'
    const fontSize = isStickerFontSize(item.fontSize) ? item.fontSize : (kind === 'cover' ? 'lg' : 'md')
    const imagePrompt = typeof item.imagePrompt === 'string' ? item.imagePrompt.trim().slice(0, 600) : ''
    const assetId = typeof item.assetId === 'string' && item.assetId.trim() ? item.assetId.trim() : null
    const statusRaw = item.status
    const status = statusRaw === 'idle' || statusRaw === 'generating' || statusRaw === 'ready' || statusRaw === 'failed'
      ? statusRaw
      : (assetId ? 'ready' : 'idle')
    const error = typeof item.error === 'string' && item.error.trim() ? item.error.trim().slice(0, 300) : null
    out.push({ id, index: i, kind, title, subtitle, badge, layout, fontSize, imagePrompt, assetId, status, error })
  }
  return out
}

/** 构造单张小绿书卡片的 3:4 生图提示词。 */
export function buildStickerCardPrompt(card: GzhStickerCard, total: number): string {
  const custom = card.imagePrompt.trim()
  const base = custom || `3:4 竖版小绿书卡片配图：${card.title}。${card.subtitle.slice(0, 80)}`
  return [
    `Create ONE clean 3:4 vertical editorial illustration card (${card.kind === 'cover' ? 'cover' : `point ${card.index} of ${total - 1}`}).`,
    `Never compose a grid or collage.`,
    base,
    `Visual headline reference: ${card.title}`,
  ].join('\n')
}

/** 生成可复制的小绿书配文（标题 + 要点清单）。 */
export function buildStickerCaptionText(pack: GzhStickerPack): string {
  const lines = [pack.title, '']
  for (const card of pack.cards) {
    if (card.kind === 'cover') {
      if (card.subtitle) lines.push(card.subtitle, '')
      continue
    }
    lines.push(`${card.index}. ${card.title}`)
    if (card.subtitle) lines.push(`   ${card.subtitle.replace(/\n+/g, ' ')}`)
  }
  return lines.join('\n').trim()
}

/** 生成离线 HTML 预览页（使用相对文件名引用卡片图/SVG，无外链）。 */
export function buildStickerPreviewHtml(pack: GzhStickerPack, files: Array<{ card: GzhStickerCard; fileName: string }>): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const items = files.map(({ card, fileName }) => `
    <figure style="margin:0;background:#fff;border:1px solid #e5dbc8;border-radius:12px;overflow:hidden;">
      <img src="${esc(fileName)}" alt="${esc(card.title)}" style="display:block;width:100%;aspect-ratio:3/4;object-fit:cover;" />
      <figcaption style="padding:10px 12px;font-size:13px;color:#4a3a28;">
        <strong>${esc(card.badge)} · ${esc(card.title)}</strong>
        ${card.subtitle ? `<p style="margin:6px 0 0;color:#7a6a55;line-height:1.5;">${esc(card.subtitle)}</p>` : ''}
      </figcaption>
    </figure>
  `).join('\n')
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(pack.title)} - 小绿书预览</title>
</head>
<body style="margin:0;padding:24px;background:#faf6ee;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#4a3a28;">
  <h1 style="margin:0 0 8px;font-size:20px;">${esc(pack.title)}</h1>
  <p style="margin:0 0 20px;font-size:12px;color:#7a6a55;">3:4 小绿书独立版本 r${pack.revision}（派生自长文 r${pack.sourceRevision}）· 共 ${pack.cards.length} 张卡片</p>
  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px;">${items}</div>
</body>
</html>`
}
