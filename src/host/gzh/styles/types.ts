import type {
  ArticleBlock,
  GzhArchetype,
  GzhEvidenceMode,
  GzhExperienceInput,
  GzhLengthMode,
  GzhQualityCheckStatus,
  GzhQualityIssue,
  GzhResolvedStyleOptions,
  GzhSource,
  GzhStyleId,
  GzhStyleLengthProfile,
  GzhStylePublicInfo,
  GzhStyleWeightConfig,
  GzhThemeId,
} from '../../../shared/gzh/types'

export type DualStyleId = 'khazix' | 'khazix-paipiange'

export interface ArchetypeOption {
  id: GzhArchetype
  label: string
  hint: string
}

export interface WritingStylePreset {
  id: DualStyleId
  displayName: string
  tagline: string
  description: string
  styleVersion: string
  ruleDigest: string
  qualityProfileId: string
  defaultThemeId: GzhThemeId
  defaultLengthMode: 'standard'
  defaultArchetype: GzhArchetype
  headingPolicy: 'minimal' | 'compact'
  maxHeadings: number | null
  titleRange: { min: number; max: number }
  lengthProfiles: Record<'quick' | 'standard' | 'deep', GzhStyleLengthProfile>
  archetypes: ArchetypeOption[]
  attribution: string
  upstreamRepo: string
  upstreamLicense: string
  upstreamAuthor: string
  upstreamCommit: string
  toPublicInfo(): GzhStylePublicInfo
}

export interface LocalStyleCheckResult {
  checks: Array<{
    name: string
    status: GzhQualityCheckStatus
    detail: Record<string, unknown>
  }>
  issues: GzhQualityIssue[]
  hardFails: number
  warnings: number
  pendingConfirmations: string[]
}

export interface StyleValidationInput {
  title: string
  markdown: string
  blocks: ArticleBlock[]
  options: GzhResolvedStyleOptions
  sources: GzhSource[]
  topicText?: string
  themeHtml?: string
  imageCount: number
  coverPrompt?: string
}

export interface StyleStageContext {
  topic: string
  sources: GzhSource[]
  options: GzhResolvedStyleOptions
  extraRequirement?: string
  experience?: GzhExperienceInput
  styleWeights?: GzhStyleWeightConfig
  generateImages?: boolean
  imageCount?: number
}

export function isDualStyleId(id: string): id is DualStyleId {
  return id === 'khazix' || id === 'khazix-paipiange'
}

export const SHARED_ARCHETYPE_META: Record<GzhArchetype, ArchetypeOption> = {
  investigation: {
    id: 'investigation',
    label: '调查实验型',
    hint: '按真实过程层层推进，记录每一步发现与反应',
  },
  'product-review': {
    id: 'product-review',
    label: '产品体验型',
    hint: '围绕真实场景体验，自然带出优缺点与同类对比',
  },
  phenomenon: {
    id: 'phenomenon',
    label: '现象解读型',
    hint: '从具体现象切入，观察→好奇→拆解→落回现实',
  },
  'tool-share': {
    id: 'tool-share',
    label: '工具分享型',
    hint: '突出解决的具体痛点、核心用法、部署与避坑',
  },
  methodology: {
    id: 'methodology',
    label: '方法论分享型',
    hint: '结构化经验拆解，每条观点都有具体案例托底',
  },
}
