import { createHash } from 'node:crypto'
import type { GzhStylePublicInfo } from '../../../../shared/gzh/types'
import {
  KHAZIX_PAIPIANGE_LENGTH_PROFILES,
  KHAZIX_PAIPIANGE_MAX_HEADINGS,
  KHAZIX_PAIPIANGE_TITLE_RANGE,
} from '../rules/paipiangeRules'
import { SHARED_ARCHETYPE_META, type WritingStylePreset } from '../types'

const KP_VERSION = '1.0.0'
const KP_UPSTREAM_COMMIT = 'd7d6b2b20e6372e9be012d57897b7113d49b4f96'
const KP_UPSTREAM_REPO = 'https://github.com/KKKKhazix/khazix-skills'
const KP_UPSTREAM_AUTHOR = '数字生命卡兹克'

const KP_ARCHETYPES = [
  SHARED_ARCHETYPE_META['tool-share'],
  SHARED_ARCHETYPE_META['product-review'],
  SHARED_ARCHETYPE_META.investigation,
  SHARED_ARCHETYPE_META.phenomenon,
  SHARED_ARCHETYPE_META.methodology,
]

const CANONICAL_SPEC = {
  id: 'khazix-paipiange',
  styleVersion: KP_VERSION,
  upstreamCommit: KP_UPSTREAM_COMMIT,
  headingPolicy: 'compact',
  maxHeadings: KHAZIX_PAIPIANGE_MAX_HEADINGS,
  titleRange: KHAZIX_PAIPIANGE_TITLE_RANGE,
  lengthProfiles: KHAZIX_PAIPIANGE_LENGTH_PROFILES,
  archetypes: KP_ARCHETYPES.map((a) => a.id),
}

const RULE_DIGEST = createHash('sha256').update(JSON.stringify(CANONICAL_SPEC)).digest('hex').slice(0, 16)

export const KHAZIX_PAIPIANGE_STYLE_PRESET: WritingStylePreset = {
  id: 'khazix-paipiange',
  displayName: '卡神和拍片哥综合',
  tagline: '卡神的故事感与洞察 + 拍片哥的短平快、真截图与实用落地',
  description: '单主线融合写法（绝非拼接）：开头抓好奇与痛点，中段给真实亮点与实操用法，尾段交代门槛避坑，短句少废话。',
  styleVersion: KP_VERSION,
  ruleDigest: RULE_DIGEST,
  qualityProfileId: 'khazix-paipiange-v1',
  defaultThemeId: 'paipiange',
  defaultLengthMode: 'standard',
  defaultArchetype: 'tool-share',
  headingPolicy: 'compact',
  maxHeadings: KHAZIX_PAIPIANGE_MAX_HEADINGS,
  titleRange: KHAZIX_PAIPIANGE_TITLE_RANGE,
  lengthProfiles: KHAZIX_PAIPIANGE_LENGTH_PROFILES,
  archetypes: KP_ARCHETYPES,
  attribution: '基于 khazix-writer 写作方法与拍片哥原创规则组合',
  upstreamRepo: KP_UPSTREAM_REPO,
  upstreamLicense: 'MIT',
  upstreamAuthor: KP_UPSTREAM_AUTHOR,
  upstreamCommit: KP_UPSTREAM_COMMIT,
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
