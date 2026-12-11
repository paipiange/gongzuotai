/**
 * P2 多平台改写纯逻辑：
 * - 从已确认公众号长文派生小红书图文 / 抖音口播 / X 文章的独立结构提示词与结果解析
 * - 保留来源与事实，不覆盖原稿
 * - 机械改写相似度辅助（仅用于发现机械照搬，绝不作为原创证明）
 */

import type { GzhFact, GzhRewritePlatform, GzhSource } from '../../shared/gzh/types'

export const GZH_REWRITE_PLATFORMS: Array<{
  id: GzhRewritePlatform
  label: string
  creationType: 'xiaohongshu' | 'marketing' | 'article'
  summary: string
}> = [
  { id: 'xiaohongshu', label: '小红书图文', creationType: 'xiaohongshu', summary: '短标题 + 分点正文 + 配图建议 + 话题标签（默认复制/导出）' },
  { id: 'douyin', label: '抖音口播', creationType: 'marketing', summary: '前 3 秒钩子 + 分段口播词 + 画面/字幕提示 + 互动收尾（默认复制/导出）' },
  { id: 'x', label: 'X 文章 / 串文', creationType: 'article', summary: '首条 Hook + 编号串文 Thread + 参考来源（默认复制/导出）' },
]

export function isRewritePlatform(value: unknown): value is GzhRewritePlatform {
  return value === 'xiaohongshu' || value === 'douyin' || value === 'x'
}

export function buildRewritePrompt(input: {
  platform: GzhRewritePlatform
  title: string
  markdown: string
  sources: GzhSource[]
  facts: GzhFact[]
}): string {
  const sourcesText = input.sources.length > 0
    ? input.sources.slice(0, 8).map((s, i) => `[S${i + 1}] ${s.title || s.url} (${s.url})`).join('\n')
    : '（原稿未附外部链接，仅基于原稿内事实改写）'
  const factsText = input.facts.length > 0
    ? input.facts.slice(0, 15).map((f, i) => `${i + 1}. ${f.claim}`).join('\n')
    : '（按原稿事实表述，不得编造新数字或未核验结论）'

  const specByPlatform: Record<GzhRewritePlatform, string> = {
    xiaohongshu: [
      '请把下方已确认的公众号原稿改写为「多平台改写：小红书图文」独立版本。',
      '要求：',
      '1. 输出严格 JSON：{"title":"<=20字标题","body":"分段图文正文(300~650字，短句口语)","slides":["第1张图建议","第2张图建议","第3张图建议"],"tags":["#标签1","#标签2","#标签3"]}',
      '2. 保留原稿核心事实与数字，不要编造经历或夸大效果；结尾保留信息来源说明。',
    ].join('\n'),
    douyin: [
      '请把下方已确认的公众号原稿改写为「多平台改写：抖音口播」独立版本。',
      '要求：',
      '1. 输出严格 JSON：{"title":"口播主题","hook":"前3秒开场钩子","durationSec":60,"segments":[{"cue":"0-15秒","speech":"口播词","visual":"画面/字幕提示"}],"cta":"结尾互动引导"}',
      '2. 口播自然短句、适合直接照念，总字数 220~420 字；保留原稿事实与数字，不编造数据。',
    ].join('\n'),
    x: [
      '请把下方已确认的公众号原稿改写为「多平台改写：X 串文」独立版本。',
      '要求：',
      '1. 输出严格 JSON：{"title":"主题标题","thread":["1/ 首条强观点 Hook","2/ 核心拆解","3/ 实操建议","4/ 总结与来源"]}',
      '2. 每条控制在 140~260 字符以内，逻辑递进，保留原稿核心事实与参考来源，不编造数据。',
    ].join('\n'),
  }

  return [
    specByPlatform[input.platform],
    '',
    '【必须保留的事实清单】',
    factsText,
    '',
    '【参考来源】',
    sourcesText,
    '',
    `【原稿标题】${input.title}`,
    '【原稿正文】',
    input.markdown.slice(0, 8000),
  ].join('\n')
}

export interface ParsedRewriteResult {
  title: string
  content: string
  structured: Record<string, unknown>
}

function tryExtractJson(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  try {
    const parsed = JSON.parse(cleaned) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
      } catch {
        return null
      }
    }
  }
  return null
}

/** 解析多平台改写输出：优先 JSON 结构，解析失败安全降级为纯文本（绝不 eval）。 */
export function parseRewriteOutput(
  platform: GzhRewritePlatform,
  raw: string,
  fallbackTitle: string,
  sources: GzhSource[],
): ParsedRewriteResult {
  const obj = tryExtractJson(raw)
  const sourceLines = sources.length > 0
    ? ['\n\n---\n参考来源：', ...sources.slice(0, 8).map((s, i) => `${i + 1}. ${s.title || s.url} ${s.url}`)]
    : []

  if (obj && platform === 'xiaohongshu') {
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 48) : fallbackTitle.slice(0, 24)
    const body = typeof obj.body === 'string' ? obj.body.trim() : ''
    const slides = Array.isArray(obj.slides) ? obj.slides.filter((s): s is string => typeof s === 'string').slice(0, 8) : []
    const tags = Array.isArray(obj.tags) ? obj.tags.filter((s): s is string => typeof s === 'string').slice(0, 10) : []
    const parts = [
      body || raw.trim(),
      slides.length > 0 ? `\n\n【配图建议】\n${slides.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : '',
      tags.length > 0 ? `\n\n${tags.join(' ')}` : '',
      ...sourceLines,
    ].filter(Boolean)
    return { title, content: parts.join(''), structured: { slides, tags } }
  }

  if (obj && platform === 'douyin') {
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 48) : `${fallbackTitle.slice(0, 28)}（口播）`
    const hook = typeof obj.hook === 'string' ? obj.hook.trim() : ''
    const durationSec = typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec) ? Math.max(15, Math.min(300, Math.round(obj.durationSec))) : 60
    const segments = Array.isArray(obj.segments)
      ? obj.segments
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .slice(0, 12)
        .map((s) => ({
          cue: typeof s.cue === 'string' ? s.cue : '',
          speech: typeof s.speech === 'string' ? s.speech : '',
          visual: typeof s.visual === 'string' ? s.visual : '',
        }))
      : []
    const cta = typeof obj.cta === 'string' ? obj.cta.trim() : ''
    const lines = [
      `预计时长：约 ${durationSec} 秒`,
      hook ? `\n【前 3 秒钩子】\n${hook}` : '',
      segments.length > 0
        ? `\n【分段口播】\n${segments.map((seg, i) => `${i + 1}. [${seg.cue || `段${i + 1}`}] ${seg.speech}${seg.visual ? `\n   画面/字幕：${seg.visual}` : ''}`).join('\n')}`
        : '',
      cta ? `\n【结尾互动】\n${cta}` : '',
      ...sourceLines,
    ].filter(Boolean)
    return { title, content: lines.join('\n'), structured: { hook, durationSec, segments, cta } }
  }

  if (obj && platform === 'x') {
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 64) : `${fallbackTitle.slice(0, 40)}（X 串文）`
    const thread = Array.isArray(obj.thread)
      ? obj.thread.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 15)
      : []
    const content = [
      thread.length > 0 ? thread.join('\n\n') : raw.trim(),
      ...sourceLines,
    ].filter(Boolean).join('')
    return { title, content, structured: { thread } }
  }

  // 安全降级：保留原始模型文本 + 参考来源
  const cleaned = raw.trim()
  return {
    title: `${fallbackTitle.slice(0, 36)}（${platform}）`,
    content: `${cleaned}${sourceLines.join('\n')}`,
    structured: { rawFallback: true },
  }
}

function ngrams(text: string, n = 3): Set<string> {
  const normalized = text.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()
  const out = new Set<string>()
  if (normalized.length < n) {
    if (normalized) out.add(normalized)
    return out
  }
  for (let i = 0; i <= normalized.length - n; i += 1) {
    out.add(normalized.slice(i, i + n))
  }
  return out
}

/**
 * 机械改写相似度检测（字符 3-gram Jaccard，0~1）。
 * 明确标注：仅辅助发现机械照搬，绝不作为原创证明。
 */
export function computeMechanicalSimilarity(sourceText: string, rewrittenText: string): {
  score: number
  note: string
} {
  const a = ngrams(sourceText)
  const b = ngrams(rewrittenText)
  if (a.size === 0 || b.size === 0) {
    return { score: 0, note: '文本较短无法比对；本指标仅辅助发现机械改写，不作为原创证明。' }
  }
  let inter = 0
  for (const gram of a) {
    if (b.has(gram)) inter += 1
  }
  const union = a.size + b.size - inter
  const score = union > 0 ? Number((inter / union).toFixed(3)) : 0
  const pct = Math.round(score * 100)
  const level = score >= 0.55
    ? `与原稿词组重合度较高（约 ${pct}%），建议按目标平台结构进一步改写`
    : score >= 0.3
      ? `与原稿词组重合度中等（约 ${pct}%），结构已有区分`
      : `与原稿词组重合度较低（约 ${pct}%），表达差异明显`
  return {
    score,
    note: `${level}。注意：相似度算法仅辅助发现机械改写，不作为原创证明。`,
  }
}
