import { createHash } from 'node:crypto'
import type { GzhStylePublicInfo } from '../../../../shared/gzh/types'
import { KHAZIX_LENGTH_PROFILES, KHAZIX_TITLE_RANGE } from '../rules/khazixRules'
import { SHARED_ARCHETYPE_META, type WritingStylePreset } from '../types'

const KHAZIX_VERSION = '1.0.0'
const KHAZIX_UPSTREAM_COMMIT = 'd7d6b2b20e6372e9be012d57897b7113d49b4f96'
const KHAZIX_UPSTREAM_REPO = 'https://github.com/KKKKhazix/khazix-skills'
const KHAZIX_UPSTREAM_AUTHOR = '数字生命卡兹克'

const KHAZIX_ARCHETYPES = [
  SHARED_ARCHETYPE_META.investigation,
  SHARED_ARCHETYPE_META['product-review'],
  SHARED_ARCHETYPE_META.phenomenon,
  SHARED_ARCHETYPE_META['tool-share'],
  SHARED_ARCHETYPE_META.methodology,
]

const CANONICAL_SPEC = {
  id: 'khazix',
  styleVersion: KHAZIX_VERSION,
  upstreamCommit: KHAZIX_UPSTREAM_COMMIT,
  headingPolicy: 'minimal',
  titleRange: KHAZIX_TITLE_RANGE,
  lengthProfiles: KHAZIX_LENGTH_PROFILES,
  archetypes: KHAZIX_ARCHETYPES.map((a) => a.id),
}

const RULE_DIGEST = createHash('sha256').update(JSON.stringify(CANONICAL_SPEC)).digest('hex').slice(0, 16)

export const KHAZIX_STYLE_PRESET: WritingStylePreset = {
  id: 'khazix',
  displayName: '卡神',
  tagline: '好奇心驱动的故事感与深度观察，像有见识的朋友认真聊天',
  description: '好奇心切入 + 递进发现 + 口语聊天感 + 四层质检；默认无多级标题与列表，适合深度故事与现象拆解。',
  styleVersion: KHAZIX_VERSION,
  ruleDigest: RULE_DIGEST,
  qualityProfileId: 'khazix-v1',
  defaultThemeId: 'brief',
  defaultLengthMode: 'standard',
  defaultArchetype: 'phenomenon',
  headingPolicy: 'minimal',
  maxHeadings: 0,
  titleRange: KHAZIX_TITLE_RANGE,
  lengthProfiles: KHAZIX_LENGTH_PROFILES,
  archetypes: KHAZIX_ARCHETYPES,
  attribution: '参考数字生命卡兹克开源 khazix-writer',
  upstreamRepo: KHAZIX_UPSTREAM_REPO,
  upstreamLicense: 'MIT',
  upstreamAuthor: KHAZIX_UPSTREAM_AUTHOR,
  upstreamCommit: KHAZIX_UPSTREAM_COMMIT,
  toPublicInfo(): GzhStylePublicInfo {
    return {
      id: this.id,
      name: this.displayName,
      tagline: this.tagline,
      description: this.description,
      minCjk: this.lengthProfiles.standard.minCjk,
      maxCjk: this.lengthProfiles.standard.maxCjk,
      defaultLengthMode: this.defaultLengthMode,
      lengthProfiles: [
        this.lengthProfiles.quick,
        this.lengthProfiles.standard,
        this.lengthProfiles.deep,
      ],
      archetypes: this.archetypes,
      titleRange: this.titleRange,
      headingPolicy: this.headingPolicy,
      defaultThemeId: this.defaultThemeId,
      styleVersion: this.styleVersion,
      ruleDigest: this.ruleDigest,
      attribution: this.attribution,
      upstreamRepo: this.upstreamRepo,
      upstreamLicense: this.upstreamLicense,
      upstreamAuthor: this.upstreamAuthor,
      isDualStyle: true,
    }
  },
}
