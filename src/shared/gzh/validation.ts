import type {
  GzhArchetype,
  GzhCoverMode,
  GzhCreateInput,
  GzhEvidenceMode,
  GzhExperienceInput,
  GzhLengthMode,
  GzhMode,
  GzhReviewMode,
  GzhStyleId,
  GzhStyleWeightConfig,
  GzhThemeId,
  GzhThemeTokens,
} from './types'

export const GZH_STYLE_IDS: GzhStyleId[] = [
  'paipiange',
  'olive',
  'brief',
  'tool_review',
  'deep',
  'khazix',
  'khazix-paipiange',
]
export const GZH_LENGTH_MODES: GzhLengthMode[] = ['quick', 'standard', 'deep', 'custom']
export const GZH_EVIDENCE_MODES: GzhEvidenceMode[] = ['source-based', 'hands-on']
export const GZH_ARCHETYPES: GzhArchetype[] = ['investigation', 'product-review', 'phenomenon', 'tool-share', 'methodology']
export const GZH_MODES: GzhMode[] = ['simple', 'professional']
export const GZH_REVIEW_MODES: GzhReviewMode[] = ['auto', 'manual']
export const GZH_COVER_MODES: GzhCoverMode[] = ['generate', 'first-image', 'none']

export function isKnownStyleId(value: string): value is GzhStyleId {
  return GZH_STYLE_IDS.includes(value as GzhStyleId) || isCustomStyleId(value)
}

/** 自定义风格 id 规则：custom: 前缀 + 小写 UUID。 */
export const GZH_CUSTOM_STYLE_RE = /^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isCustomStyleId(value: string): value is `custom:${string}` {
  return GZH_CUSTOM_STYLE_RE.test(value)
}

/** 内置排版主题 id。 */
export const GZH_BUILTIN_THEME_IDS: GzhThemeId[] = ['paipiange', 'olive', 'brief']

/** 自定义主题 id 规则与自定义风格一致：custom: 前缀 + 小写 UUID。 */
export const GZH_CUSTOM_THEME_RE = GZH_CUSTOM_STYLE_RE

export function isCustomThemeId(value: string): value is `custom:${string}` {
  return GZH_CUSTOM_THEME_RE.test(value)
}

export function isThemeId(value: string): value is GzhThemeId {
  if ((GZH_BUILTIN_THEME_IDS as string[]).includes(value)) return true
  return isCustomThemeId(value)
}

export const GZH_THEME_NAME_MAX = 12

/** 排版主题 token 白名单字段（严格 allowlist，未知字段直接拒绝）。 */
export const GZH_THEME_TOKEN_KEYS = [
  'font', 'serif', 'bodySize', 'lineHeight', 'letterSpacing',
  'textColor', 'headingColor', 'lightColor', 'borderColor', 'accent', 'cardBg', 'subCardBg',
  'native', 'serifHeadings',
] as const

const COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba)\(\s*\d{1,3}(?:\s*,\s*\d{1,3}){2,3}\s*\))$/i
const PX_RE = /^\d+(?:\.\d+)?px$/
/** 字体族安全限制：仅字母数字、空格与常见分隔符，禁止引号/反斜杠/括号/url()/表达式。 */
const FONT_RE = /^[a-zA-Z0-9\u4e00-\u9fff ,.-]{1,80}$/

function cleanFont(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.trim()
  if (!cleaned || !FONT_RE.test(cleaned)) return null
  // 字体栈只取前三个家族，行内样式保持精简
  return cleaned.split(',').slice(0, 3).map((part) => part.trim()).filter(Boolean).join(',')
}

function cleanSize(value: unknown, min: number, max: number, unit: 'px'): string | null {
  if (typeof value !== 'string' || !PX_RE.test(value.trim())) return null
  const num = Number.parseFloat(value)
  if (!Number.isFinite(num) || num < min || num > max) return null
  return `${num}${unit}`
}

function cleanLineHeight(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null
  const num = Number.parseFloat(trimmed)
  if (!Number.isFinite(num) || num < 1.2 || num > 2.6) return null
  return trimmed
}

function cleanColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  return COLOR_RE.test(trimmed) ? trimmed : null
}

export interface GzhThemeTokenIssue {
  field: string
  error: string
}

/** 校验主题 token（输出中文错误）。 */
export function validateGzhThemeTokens(raw: unknown): { ok: boolean; value?: GzhThemeTokens; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '主题 token 必须是 JSON 对象' }
  const body = raw as Record<string, unknown>
  const entries = Object.entries(body)
  if (entries.length === 0) return { ok: false, error: '主题 token 为空，至少需要提供一个可识别的样式字段' }
  for (const key of Object.keys(body)) {
    if (!(GZH_THEME_TOKEN_KEYS as readonly string[]).includes(key)) {
      return { ok: false, error: `未知字段「${key}」，仅支持：${GZH_THEME_TOKEN_KEYS.join('、')}` }
    }
  }
  const tokens: GzhThemeTokens = {}
  const fail = (field: string, error: string) => ({ ok: false as const, error: `字段「${field}」${error}` })
  if (body.font !== undefined) {
    const v = cleanFont(body.font)
    if (!v) return fail('font', '无效：字体族不能包含引号、括号或脚本字符（仅字母数字与逗号分隔）')
    tokens.font = v
  }
  if (body.serif !== undefined) {
    const v = cleanFont(body.serif)
    if (!v) return fail('serif', '无效：字体族不能包含引号、括号或脚本字符')
    tokens.serif = v
  }
  if (body.bodySize !== undefined) {
    const v = cleanSize(body.bodySize, 12, 20, 'px')
    if (!v) return fail('bodySize', '无效：正文字号需为 12~20px（如 15px）')
    tokens.bodySize = v
  }
  if (body.lineHeight !== undefined) {
    const v = cleanLineHeight(body.lineHeight)
    if (!v) return fail('lineHeight', '无效：行高需为 1.2~2.6 的数字（如 1.9）')
    tokens.lineHeight = v
  }
  if (body.letterSpacing !== undefined) {
    const v = cleanSize(body.letterSpacing, 0, 2, 'px')
    if (!v) return fail('letterSpacing', '无效：字距需为 0~2px（如 0.2px）')
    tokens.letterSpacing = v
  }
  for (const key of ['textColor', 'headingColor', 'lightColor', 'borderColor', 'accent', 'cardBg', 'subCardBg'] as const) {
    if (body[key] !== undefined) {
      const v = cleanColor(body[key])
      if (!v) return fail(key, '无效：颜色需为 #rrggbb/#rgba 或 rgb()/rgba() 形式')
      tokens[key] = v
    }
  }
  for (const key of ['native', 'serifHeadings'] as const) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== 'boolean') return fail(key, '无效：需为 true 或 false')
      tokens[key] = body[key] as boolean
    }
  }
  return { ok: true, value: tokens }
}

/** 校验自定义主题名称（1~12 字符，禁止控制字符）。 */
export function validateGzhThemeName(raw: unknown): { ok: boolean; value?: string; error?: string } {
  if (typeof raw !== 'string') return { ok: false, error: '主题名称必须是文本' }
  const name = raw.trim().slice(0, GZH_THEME_NAME_MAX)
  if (!name) return { ok: false, error: '主题名称不能为空' }
  if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, error: '主题名称包含非法字符' }
  return { ok: true, value: name }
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
  if (rawStyleId && !isKnownStyleId(rawStyleId)) {
    return { ok: false, error: `不支持的写作风格「${rawStyleId}」` }
  }
  const styleId: GzhStyleId = rawStyleId
    ? (isCustomStyleId(rawStyleId) ? rawStyleId.toLowerCase() as GzhStyleId : rawStyleId as GzhStyleId)
    : 'paipiange'
  const reviewMode: GzhReviewMode = str(body.reviewMode) === 'manual' ? 'manual' : 'auto'
  const coverMode: GzhCoverMode = GZH_COVER_MODES.includes(str(body.coverMode) as GzhCoverMode)
    ? str(body.coverMode) as GzhCoverMode
    : 'generate'
  const generateImages = body.generateImages !== false
  const autoSyncWechatDraft = body.autoSyncWechatDraft !== false
  const rawCount = Math.round(Number(body.imageCount))
  const imageCount = Number.isFinite(rawCount)
    ? Math.min(GZH_IMAGE_COUNT_MAX, Math.max(GZH_IMAGE_COUNT_MIN, rawCount))
    : 4
  const extraRequirement = str(body.extraRequirement).slice(0, GZH_EXTRA_MAX)
  const rawThemeId = str(body.themeId)
  const themeId: GzhThemeId | undefined = isCustomThemeId(rawThemeId)
    ? rawThemeId.toLowerCase() as GzhThemeId
    : (GZH_BUILTIN_THEME_IDS as string[]).includes(rawThemeId)
      ? rawThemeId as GzhThemeId
      : undefined

  const rawLengthMode = str(body.lengthMode)
  if (rawLengthMode && !GZH_LENGTH_MODES.includes(rawLengthMode as GzhLengthMode)) {
    return { ok: false, error: `不支持的篇幅档位「${rawLengthMode}」` }
  }
  const lengthMode = (rawLengthMode || undefined) as GzhLengthMode | undefined

  let customMinCjk: number | undefined
  let customMaxCjk: number | undefined
  if (lengthMode === 'custom' || body.customMinCjk !== undefined || body.customMaxCjk !== undefined) {
    const minVal = body.customMinCjk !== undefined ? Math.round(Number(body.customMinCjk)) : undefined
    const maxVal = body.customMaxCjk !== undefined ? Math.round(Number(body.customMaxCjk)) : undefined
    if (lengthMode === 'custom') {
      if (minVal === undefined || maxVal === undefined || !Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
        return { ok: false, error: '自定义字数模式需要填写有效的最小字数与最大字数' }
      }
      if (minVal < 200 || maxVal > 12000 || minVal > maxVal) {
        return { ok: false, error: '自定义字数区间需在 200~12000 字内且下限不大于上限' }
      }
      customMinCjk = minVal
      customMaxCjk = maxVal
    } else {
      if (minVal !== undefined && Number.isFinite(minVal) && minVal >= 200 && minVal <= 12000) customMinCjk = minVal
      if (maxVal !== undefined && Number.isFinite(maxVal) && maxVal >= 200 && maxVal <= 12000) customMaxCjk = maxVal
      if (customMinCjk !== undefined && customMaxCjk !== undefined && customMinCjk > customMaxCjk) {
        return { ok: false, error: '自定义字数下限不能大于上限' }
      }
    }
  }

  const rawEvidenceMode = str(body.evidenceMode)
  if (rawEvidenceMode && !GZH_EVIDENCE_MODES.includes(rawEvidenceMode as GzhEvidenceMode)) {
    return { ok: false, error: `不支持的证据模式「${rawEvidenceMode}」` }
  }
  const evidenceMode = (rawEvidenceMode || undefined) as GzhEvidenceMode | undefined

  const rawArchetype = str(body.archetype)
  if (rawArchetype && !GZH_ARCHETYPES.includes(rawArchetype as GzhArchetype)) {
    return { ok: false, error: `不支持的文章原型「${rawArchetype}」` }
  }
  const archetype = (rawArchetype || undefined) as GzhArchetype | undefined

  let experience: GzhExperienceInput | undefined
  if (body.experience && typeof body.experience === 'object' && !Array.isArray(body.experience)) {
    const expObj = body.experience as Record<string, unknown>
    const cleaned: GzhExperienceInput = {}
    for (const key of ['device', 'version', 'steps', 'metrics', 'limitations', 'viewpoint'] as const) {
      const val = str(expObj[key]).slice(0, 600)
      if (val) cleaned[key] = val
    }
    if (Object.keys(cleaned).length > 0) experience = cleaned
  }

  let styleWeights: GzhStyleWeightConfig | undefined
  if (body.styleWeights && typeof body.styleWeights === 'object' && !Array.isArray(body.styleWeights)) {
    const wObj = body.styleWeights as Record<string, unknown>
    const cleaned: GzhStyleWeightConfig = {}
    for (const key of ['narrative', 'utility', 'brevity', 'depth'] as const) {
      if (wObj[key] === undefined) continue
      const num = Math.round(Number(wObj[key]))
      if (!Number.isFinite(num) || num < 0 || num > 100) {
        return { ok: false, error: `风格权重「${key}」需为 0~100 的整数` }
      }
      cleaned[key] = num
    }
    if (Object.keys(cleaned).length > 0) styleWeights = cleaned
  }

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
      autoSyncWechatDraft,
      extraRequirement,
      reviewMode,
      textBackendId: str(body.textBackendId) || undefined,
      textModel: str(body.textModel) || undefined,
      imageBackendId: str(body.imageBackendId) || undefined,
      imageModel: str(body.imageModel) || undefined,
      themeId,
      lengthMode,
      customMinCjk,
      customMaxCjk,
      evidenceMode,
      archetype,
      experience,
      styleWeights,
      idempotencyKey: str(body.idempotencyKey) || undefined,
    },
  }
}

export interface GzhArticlePatch {
  title?: string
  digest?: string
  author?: string
  markdown?: string
  themeId?: GzhThemeId
}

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
    if (!isThemeId(body.themeId)) {
      return { ok: false, error: '不支持的排版主题' }
    }
    patch.themeId = body.themeId as GzhThemeId
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: '没有可更新的字段' }
  return { ok: true, value: patch }
}
