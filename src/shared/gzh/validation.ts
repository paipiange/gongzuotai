import type { GzhCoverMode, GzhCreateInput, GzhMode, GzhReviewMode, GzhStyleId } from './types'

export const GZH_STYLE_IDS: GzhStyleId[] = ['paipiange', 'olive', 'brief', 'tool_review', 'deep']
export const GZH_MODES: GzhMode[] = ['simple', 'professional']
export const GZH_REVIEW_MODES: GzhReviewMode[] = ['auto', 'manual']
export const GZH_COVER_MODES: GzhCoverMode[] = ['generate', 'first-image', 'none']

/** 自定义风格 id 规则：custom: 前缀 + 小写 UUID。 */
export const GZH_CUSTOM_STYLE_RE = /^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isCustomStyleId(value: string): value is `custom:${string}` {
  return GZH_CUSTOM_STYLE_RE.test(value)
}

export const GZH_TOPIC_MAX = 2000
export const GZH_SOURCE_URL_MAX = 5
export const GZH_URL_MAX = 2048
export const GZH_EXTRA_MAX = 2000
export const GZH_IMAGE_COUNT_MIN = 1
export const GZH_IMAGE_COUNT_MAX = 8

export interface GzhValidationResult {
  ok: boolean
  value?: GzhCreateInput
  error?: string
}

/** 判断字符串是否为可外链抓取的 http(s) URL。 */
export function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value.trim())) return false
  try {
    const parsed = new URL(value.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const v = item.trim()
    if (v && !out.includes(v)) out.push(v)
  }
  return out
}

/** 校验客户端创建入参；返回规范化后的值或中文错误。 */
export function validateGzhCreateInput(raw: unknown): GzhValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '请求体无效' }
  const body = raw as Record<string, unknown>

  const topic = str(body.topic).slice(0, GZH_TOPIC_MAX)
  const sourceUrls = strArray(body.sourceUrls).slice(0, GZH_SOURCE_URL_MAX)
  if (!topic && sourceUrls.length === 0) {
    return { ok: false, error: '请填写主题或至少提供一个参考链接' }
  }
  if (sourceUrls.some((url) => !isHttpUrl(url) || url.length > GZH_URL_MAX)) {
    return { ok: false, error: '参考链接必须是有效的 http(s) 地址' }
  }

  const mode: GzhMode = body.mode === 'professional' ? 'professional' : 'simple'
  const rawStyleId = str(body.styleId)
  const styleId: GzhStyleId = GZH_STYLE_IDS.includes(rawStyleId as GzhStyleId)
    ? rawStyleId as GzhStyleId
    : isCustomStyleId(rawStyleId)
      ? rawStyleId.toLowerCase() as GzhStyleId
      : 'paipiange'
  const reviewMode: GzhReviewMode = str(body.reviewMode) === 'manual' ? 'manual' : 'auto'
  const coverMode: GzhCoverMode = GZH_COVER_MODES.includes(str(body.coverMode) as GzhCoverMode)
    ? str(body.coverMode) as GzhCoverMode
    : 'generate'
  const generateImages = body.generateImages !== false
  const rawCount = Math.round(Number(body.imageCount))
  const imageCount = Number.isFinite(rawCount)
    ? Math.min(GZH_IMAGE_COUNT_MAX, Math.max(GZH_IMAGE_COUNT_MIN, rawCount))
    : 4
  const extraRequirement = str(body.extraRequirement).slice(0, GZH_EXTRA_MAX)

  return {
    ok: true,
    value: {
      topic,
      sourceUrls,
      mode,
      styleId,
      generateImages,
      imageCount,
      coverMode,
      extraRequirement,
      reviewMode,
      textBackendId: str(body.textBackendId) || undefined,
      textModel: str(body.textModel) || undefined,
      imageBackendId: str(body.imageBackendId) || undefined,
      imageModel: str(body.imageModel) || undefined,
      idempotencyKey: str(body.idempotencyKey) || undefined,
    },
  }
}

export interface GzhArticlePatch {
  title?: string
  digest?: string
  author?: string
  markdown?: string
  themeId?: 'paipiange' | 'olive' | 'brief'
}

const GZH_THEME_IDS = ['paipiange', 'olive', 'brief'] as const

/** 校验文章编辑 PATCH（乐观锁 expectedRevision 由路由层处理）。 */
export function validateGzhArticlePatch(raw: unknown): { ok: boolean; value?: GzhArticlePatch; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '请求体无效' }
  const body = raw as Record<string, unknown>
  const patch: GzhArticlePatch = {}
  if (typeof body.title === 'string') patch.title = body.title.trim().slice(0, 64)
  if (typeof body.digest === 'string') patch.digest = body.digest.trim().slice(0, 120)
  if (typeof body.author === 'string') patch.author = body.author.trim().slice(0, 16)
  if (typeof body.markdown === 'string') {
    if (body.markdown.length > 200_000) return { ok: false, error: '正文过长（超过 20 万字符）' }
    patch.markdown = body.markdown
  }
  if (typeof body.themeId === 'string') {
    if (!GZH_THEME_IDS.includes(body.themeId as (typeof GZH_THEME_IDS)[number])) {
      return { ok: false, error: '不支持的排版主题' }
    }
    patch.themeId = body.themeId as GzhArticlePatch['themeId']
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: '没有可更新的字段' }
  return { ok: true, value: patch }
}
