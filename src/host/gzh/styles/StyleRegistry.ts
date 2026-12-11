import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  GzhArchetype,
  GzhEvidenceMode,
  GzhLengthMode,
  GzhProjectConfig,
  GzhResolvedStyleOptions,
  GzhStyleId,
  GzhStylePublicInfo,
} from '../../../shared/gzh/types'
import { defaultThemeForStyle } from '../../../shared/gzh/types'
import { GzhError } from '../types'
import { STYLE_DEFINITIONS } from '../PromptRegistry'
import { KHAZIX_STYLE_PRESET } from './presets/khazix'
import { KHAZIX_PAIPIANGE_STYLE_PRESET } from './presets/khazixPaipiange'
import { isDualStyleId, SHARED_ARCHETYPE_META, type DualStyleId, type WritingStylePreset } from './types'

const DUAL_PRESETS: Record<DualStyleId, WritingStylePreset> = {
  khazix: KHAZIX_STYLE_PRESET,
  'khazix-paipiange': KHAZIX_PAIPIANGE_STYLE_PRESET,
}

export interface UpstreamStyleMeta {
  name: string
  repository: string
  author: string
  license: string
  pinnedCommit: string
  styleVersion: string
  auditedAt: string
}

/** 仅返回脱敏后的公开预设元数据（不含系统提示词、内部规则全文或凭据）。 */
export function listPublicStylePresets(): GzhStylePublicInfo[] {
  const legacy: GzhStylePublicInfo[] = STYLE_DEFINITIONS.map((style) => ({
    id: style.id,
    name: style.name,
    tagline: style.description,
    description: style.description,
    minCjk: style.minCjk,
    maxCjk: style.maxCjk,
    defaultLengthMode: 'standard',
    lengthProfiles: [
      { mode: 'standard', label: `标准 ${style.minCjk}–${style.maxCjk} 字`, minCjk: style.minCjk, maxCjk: style.maxCjk, recommendedImages: style.id === 'brief' ? 2 : style.id === 'tool_review' ? 5 : 4 },
    ],
    archetypes: [SHARED_ARCHETYPE_META['tool-share'], SHARED_ARCHETYPE_META.phenomenon],
    titleRange: { min: 10, max: 26 },
    headingPolicy: 'standard',
    defaultThemeId: defaultThemeForStyle(style.id),
    styleVersion: 'legacy-1.0',
    ruleDigest: `legacy-${style.id}`,
    attribution: style.id === 'paipiange' ? '拍片哥工作台原创风格' : '参考 gzh-article-pipeline 开源方法（MIT）',
    isDualStyle: false,
  }))

  // 把精选三风格（拍片哥、卡神、拍片哥和卡神）固定置顶，保留其余全部风格不覆盖
  const paipiangePreset = legacy.find((s) => s.id === 'paipiange')
  const restLegacy = legacy.filter((s) => s.id !== 'paipiange')
  return [
    ...(paipiangePreset ? [paipiangePreset] : []),
    KHAZIX_STYLE_PRESET.toPublicInfo(),
    KHAZIX_PAIPIANGE_STYLE_PRESET.toPublicInfo(),
    ...restLegacy,
  ]
}

export function getDualStylePreset(styleId: string): WritingStylePreset {
  if (!isDualStyleId(styleId)) {
    throw new GzhError(`未知的双风格预设：${styleId}`, 'PLAN_INVALID', 400)
  }
  return DUAL_PRESETS[styleId]
}

/**
 * 解析并固化风格运行参数（用户自定义字数优先级最高）。
 * 当项目从数据库恢复时，优先复用快照中固化的 styleVersion / ruleDigest。
 */
export function resolveDualStyleOptions(config: Pick<
  GzhProjectConfig,
  'styleId' | 'lengthMode' | 'customMinCjk' | 'customMaxCjk' | 'evidenceMode' | 'archetype' | 'experience' | 'styleWeights' | 'styleVersion' | 'ruleDigest'
>): GzhResolvedStyleOptions {
  const preset = getDualStylePreset(config.styleId)
  const lengthMode: GzhLengthMode = config.lengthMode ?? preset.defaultLengthMode
  const evidenceMode: GzhEvidenceMode = config.evidenceMode ?? 'source-based'
  const archetype: GzhArchetype = config.archetype ?? preset.defaultArchetype

  let minCjk: number
  let maxCjk: number
  let recommendedImages: number

  if (lengthMode === 'custom' && typeof config.customMinCjk === 'number' && typeof config.customMaxCjk === 'number') {
    minCjk = config.customMinCjk
    maxCjk = config.customMaxCjk
    recommendedImages = Math.min(8, Math.max(2, Math.round(((minCjk + maxCjk) / 2) / (preset.id === 'khazix' ? 600 : 250))))
  } else {
    const profileKey = lengthMode === 'quick' || lengthMode === 'deep' ? lengthMode : 'standard'
    const profile = preset.lengthProfiles[profileKey]
    minCjk = profile.minCjk
    maxCjk = profile.maxCjk
    recommendedImages = profile.recommendedImages
  }

  return {
    styleId: preset.id,
    styleVersion: config.styleVersion || preset.styleVersion,
    ruleDigest: config.ruleDigest || preset.ruleDigest,
    lengthMode,
    minCjk,
    maxCjk,
    recommendedImages,
    evidenceMode,
    archetype,
    experience: evidenceMode === 'hands-on' ? config.experience : undefined,
    styleWeights: config.styleWeights,
  }
}

/** 计算给定风格与篇幅的建议配图数量（供前端动态联动与后端规划复用）。 */
export function recommendedImageCountForStyle(styleId: GzhStyleId, lengthMode?: GzhLengthMode, customMin?: number, customMax?: number): number {
  if (!isDualStyleId(styleId)) {
    if (styleId === 'brief') return 2
    if (styleId === 'tool_review') return 5
    return 4
  }
  const resolved = resolveDualStyleOptions({
    styleId,
    lengthMode,
    customMinCjk: customMin,
    customMaxCjk: customMax,
  })
  return resolved.recommendedImages
}

/** 读取本地固化的上游元数据（纯本地文件，运行时绝不发起网络请求）。 */
export function readUpstreamStyleMeta(): UpstreamStyleMeta | null {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    resolve(here, '../engines/writing-styles/khazix/upstream.json'),
    resolve(here, '../../../../engines/writing-styles/khazix/upstream.json'),
    resolve(here, '../../../engines/writing-styles/khazix/upstream.json'),
    resolve(process.cwd(), 'engines/writing-styles/khazix/upstream.json'),
  ]
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<UpstreamStyleMeta>
      if (parsed.name && parsed.pinnedCommit) {
        return {
          name: String(parsed.name),
          repository: String(parsed.repository ?? 'https://github.com/KKKKhazix/khazix-skills'),
          author: String(parsed.author ?? '数字生命卡兹克'),
          license: String(parsed.license ?? 'MIT'),
          pinnedCommit: String(parsed.pinnedCommit),
          styleVersion: String(parsed.styleVersion ?? '1.0.0'),
          auditedAt: String(parsed.auditedAt ?? ''),
        }
      }
    } catch {
      // 忽略单个路径读取失败，尝试下一候选
    }
  }
  return {
    name: 'khazix-skills',
    repository: KHAZIX_STYLE_PRESET.upstreamRepo,
    author: KHAZIX_STYLE_PRESET.upstreamAuthor,
    license: KHAZIX_STYLE_PRESET.upstreamLicense,
    pinnedCommit: KHAZIX_STYLE_PRESET.upstreamCommit,
    styleVersion: KHAZIX_STYLE_PRESET.styleVersion,
    auditedAt: '2026-04-20',
  }
}

export { isDualStyleId }
