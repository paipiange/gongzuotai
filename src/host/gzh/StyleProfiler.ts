/**
 * P1.2 自定义风格：从用户自己创作或获授权的文章中抽取可复用风格摘要。
 *
 * - 一次 LLM 调用输出结构化摘要（句式/禁用词/受众/视觉/结尾习惯）；
 * - 目标字数由文章实际纯汉字长度推导（非模型编造）；
 * - 仅保存结构化摘要，绝不保存文章原文。
 */

import { randomUUID } from 'node:crypto'
import type { GzhCustomStyle } from '../../shared/gzh/types'
import { countCjk } from './ArticleService'
import { extractJsonObject } from './PromptRegistry'
import { runGzhTextPrompt, resolveGzhTextBackend, type GzhTextDeps } from './textBackend'
import { GzhError } from './types'

export const STYLE_ARTICLE_MIN = 120
export const STYLE_ARTICLE_MAX = 16000
/** 目标字数窗口的钳制范围（纯汉字）。 */
export const STYLE_CJK_MIN = 300
export const STYLE_CJK_MAX = 3000
export const STYLE_NAME_MAX = 12
export const STYLE_DESC_MAX = 40
export const STYLE_FIELD_MAX = 100
export const STYLE_BANNED_MAX = 20

const STYLE_EXTRACT_SYSTEM = `你是写作风格分析助手。用户提供了一篇其本人创作或已获授权的文章，请提取可复用的风格特征。
硬性要求：
1. 只输出风格摘要，不复述原文段落，不保存原文；
2. 禁用词只能来自文章确实避免/批评的表达习惯推断，不得虚构；
3. 输出必须是 JSON，不要任何其他文字。`

/** 构造风格抽取提示词（文章截断到安全长度）。 */
export function buildStyleExtractionPrompt(articleText: string): string {
  const text = articleText.trim().slice(0, STYLE_ARTICLE_MAX)
  const cjk = countCjk(text.replace(/\s+/g, ' '))
  const range = wordTargetRange(cjk)
  return `请分析以下文章（纯汉字约 ${cjk} 字），提取风格摘要并严格输出如下 JSON（不要输出任何其他文字）：

{
  "name": "风格名（不超过 ${STYLE_NAME_MAX} 字）",
  "description": "一句话描述（不超过 ${STYLE_DESC_MAX} 字）",
  "sentenceStyle": "句式特征（短句口语/长句书面、每段长度等，不超过 ${STYLE_FIELD_MAX} 字）",
  "bannedWords": ["应避免的禁用词，最多 ${STYLE_BANNED_MAX} 个，可留空数组"],
  "audience": "目标受众（不超过 40 字）",
  "visual": "配图与版式习惯（不超过 60 字）",
  "endingHabit": "结尾习惯（不超过 60 字）"
}

文章（已获授权用于风格分析）：
${text}`
}

/** 由文章实际长度推导目标字数窗口（过短/过长时钳制，且窗口至少 200 字）。 */
export function wordTargetRange(cjk: number): { minCjk: number; maxCjk: number } {
  const n = Math.round(cjk) || 800
  const clamp = (value: number) => Math.min(STYLE_CJK_MAX, Math.max(STYLE_CJK_MIN, value))
  const minCjk = clamp(Math.round(n * 0.6))
  let maxCjk = clamp(Math.round(n * 1.4))
  if (maxCjk <= minCjk) maxCjk = clamp(minCjk + 200)
  return { minCjk, maxCjk }
}

function cleanStr(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** 解析并净化模型输出的风格摘要；无效输出返回 null。 */
export function parseStyleProfile(raw: string, articleText: string): Omit<GzhCustomStyle, 'id' | 'createdAt' | 'updatedAt'> | null {
  const parsed = extractJsonObject(raw)
  if (!parsed) return null
  const name = cleanStr(parsed.name, STYLE_NAME_MAX)
  const description = cleanStr(parsed.description, STYLE_DESC_MAX)
  const sentenceStyle = cleanStr(parsed.sentenceStyle, STYLE_FIELD_MAX)
  if (!name || !description || !sentenceStyle) return null
  const bannedWords = Array.isArray(parsed.bannedWords)
    ? parsed.bannedWords
      .filter((word): word is string => typeof word === 'string')
      .map((word) => cleanStr(word, 30))
      .filter(Boolean)
      .slice(0, STYLE_BANNED_MAX)
    : []
  const cjk = countCjk(articleText.trim().slice(0, STYLE_ARTICLE_MAX).replace(/\s+/g, ' '))
  const { minCjk, maxCjk } = wordTargetRange(cjk)
  return {
    name,
    description,
    minCjk,
    maxCjk,
    sentenceStyle,
    bannedWords,
    audience: cleanStr(parsed.audience, 60),
    visual: cleanStr(parsed.visual, 60),
    endingHabit: cleanStr(parsed.endingHabit, 60),
  }
}

export interface GzhStyleProfileInput {
  articleText: string
}

/** 校验并归一化导入文章文本。 */
export function validateStyleArticle(raw: unknown): { ok: boolean; error?: string; articleText?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: '请粘贴要学习风格的文章内容' }
  }
  const articleText = raw.trim().slice(0, STYLE_ARTICLE_MAX)
  if (countCjk(articleText.replace(/\s+/g, ' ')) < STYLE_ARTICLE_MIN) {
    return { ok: false, error: `文章太短（至少 ${STYLE_ARTICLE_MIN} 个汉字），难以抽取有效风格` }
  }
  return { ok: true, articleText }
}

/** 一次 LLM 调用抽取风格摘要（失败抛 GzhError，由路由层处理）。 */
export async function extractStyleProfile(
  deps: GzhTextDeps,
  articleText: string,
  backendId?: string,
  signal?: AbortSignal,
): Promise<GzhCustomStyle> {
  const backend = resolveGzhTextBackend(deps, backendId)
  const prompt = buildStyleExtractionPrompt(articleText)
  let raw = await runGzhTextPrompt(deps, backend, { system: STYLE_EXTRACT_SYSTEM, user: prompt }, signal)
  let profile = parseStyleProfile(raw, articleText)
  if (!profile) {
    raw = await runGzhTextPrompt(deps, backend, { system: STYLE_EXTRACT_SYSTEM, user: prompt }, signal)
    profile = parseStyleProfile(raw, articleText)
  }
  if (!profile) {
    throw new GzhError('风格抽取结果无法解析为有效摘要，请缩短文章或稍后重试', 'QUALITY_BLOCKED', 502)
  }
  const now = new Date().toISOString()
  return {
    id: `custom:${randomUUID()}`,
    ...profile,
    createdAt: now,
    updatedAt: now,
  }
}