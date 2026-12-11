/**
 * 公众号创作工坊（GZH Studio）共享类型。
 * Host 与 Client 共用，纯类型 + 常量，无运行时依赖。
 */

export type GzhMode = 'simple' | 'professional'

/** 文章风格（生成口径），字数区间见 PromptRegistry / StyleRegistry。 */
export type GzhStyleId =
  | 'paipiange'
  | 'olive'
  | 'brief'
  | 'tool_review'
  | 'deep'
  | 'khazix'
  | 'khazix-paipiange'
  | `custom:${string}`

/** 篇幅档位：支持用户显式自定义区间并优先于风格默认值。 */
export type GzhLengthMode = 'quick' | 'standard' | 'deep' | 'custom'

/** 证据与实测模式：source-based 严禁编造第一人称实测；hands-on 允许注入用户真实素材。 */
export type GzhEvidenceMode = 'source-based' | 'hands-on'

/** 文章原型（用于差异化结构与质检）。 */
export type GzhArchetype = 'investigation' | 'product-review' | 'phenomenon' | 'tool-share' | 'methodology'

/** 用户提供的真实实测素材（仅 hands-on 模式启用，写作与润色阶段严格保真）。 */
export interface GzhExperienceInput {
  device?: string
  version?: string
  steps?: string
  metrics?: string
  limitations?: string
  viewpoint?: string
}

/** P1 高级可选：自定义风格维度权重（0~100，不影响两套内置默认预设）。 */
export interface GzhStyleWeightConfig {
  narrative?: number
  utility?: number
  brevity?: number
  depth?: number
}

export interface GzhStyleLengthProfile {
  mode: 'quick' | 'standard' | 'deep'
  label: string
  minCjk: number
  maxCjk: number
  recommendedImages: number
}

export interface GzhStylePublicInfo {
  id: GzhStyleId
  name: string
  tagline: string
  description: string
  minCjk: number
  maxCjk: number
  defaultLengthMode: GzhLengthMode
  lengthProfiles: GzhStyleLengthProfile[]
  archetypes: Array<{ id: GzhArchetype; label: string; hint: string }>
  titleRange: { min: number; max: number }
  headingPolicy: 'minimal' | 'compact' | 'standard'
  defaultThemeId: GzhThemeId
  styleVersion: string
  ruleDigest: string
  attribution: string
  upstreamRepo?: string
  upstreamLicense?: string
  upstreamAuthor?: string
  isDualStyle?: boolean
}

export interface GzhResolvedStyleOptions {
  styleId: GzhStyleId
  styleVersion: string
  ruleDigest: string
  lengthMode: GzhLengthMode
  minCjk: number
  maxCjk: number
  recommendedImages: number
  evidenceMode: GzhEvidenceMode
  archetype: GzhArchetype
  experience?: GzhExperienceInput
  styleWeights?: GzhStyleWeightConfig
}

/** 排版主题（渲染口径）：内置三套 + P1.3 自定义主题（custom:<uuid>）。 */
export type GzhThemeId = 'paipiange' | 'olive' | 'brief' | `custom:${string}`

export type GzhReviewMode = 'auto' | 'manual'
export type GzhCoverMode = 'generate' | 'first-image' | 'none'

/** 流水线九节点（每个节点一个独立队列任务，节点间结果持久化，支持断点恢复）。 */
export type GzhStep =
  | 'research'
  | 'topic'
  | 'outline'
  | 'write'
  | 'humanize'
  | 'visuals'
  | 'render'
  | 'validate'
  | 'finalize'

export type GzhStepStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped' | 'stale'

export type GzhProjectStatus =
  | 'draft'
  | 'generating'
  | 'awaiting_review'
  | 'paused'
  | 'needs_attention'
  | 'ready'
  | 'cancelled'
  | 'failed'

export type GzhSourceStatus = 'pending' | 'retrieved' | 'failed' | 'unavailable'

export interface GzhSource {
  id: string
  url: string
  title: string
  siteName: string
  status: GzhSourceStatus
  excerpt: string
  publishedAt: string | null
  license: string | null
  error: string | null
  retrievedAt: string | null
}

export interface GzhFact {
  id: string
  claim: string
  sourceIds: string[]
  status: 'unverified' | 'verified' | 'needs_review' | 'rejected'
}

export interface GzhTitleCandidate {
  id: string
  title: string
  hook: string
  reason: string
  score: number | null
  angle?: string
  evidenceIds?: string[]
}

export type ArticleBlockKind = 'h2' | 'h3' | 'p' | 'list' | 'quote' | 'img' | 'code' | 'callout' | 'table'

/**
 * 正文 AST（canonical source）。Markdown 编辑经安全解析器生成 AST；
 * 排版渲染、质检、导出与公众号同步都以 AST 为准。
 */
export interface ArticleBlock {
  id: string
  kind: ArticleBlockKind
  text?: string
  items?: string[]
  ordered?: boolean
  alt?: string
  /** 外链图片 http(s) URL；assetId 存在时优先使用本地素材。 */
  src?: string
  assetId?: string | null
  caption?: string
  lang?: string
}

export interface GzhOutlineSection {
  id: string
  title: string
  points: string[]
  /** 配图计划（由大纲阶段产出，visuals 阶段执行）。 */
  figure: { alt: string; prompt: string } | null
}

export interface GzhOutline {
  topic: string
  angle: string
  summary: string
  sections: GzhOutlineSection[]
  facts: GzhFact[]
  wordTarget: number
}

export interface GzhArticleVersion {
  revision: number
  title: string
  digest: string
  author: string
  markdown: string
  blocks: ArticleBlock[]
  themeId: GzhThemeId
  ruleVersion: string
  humanized: boolean
  wordCount: number
  styleId?: GzhStyleId
  styleVersion?: string | null
  ruleDigest?: string | null
  resolvedOptions?: GzhResolvedStyleOptions | null
  createdAt: string
  updatedAt: string
}

export interface GzhQualityIssue {
  code: string
  severity: 'error' | 'warning' | 'info'
  message: string
  location?: string
  layer?: 1 | 2 | 3 | 4
  origin?: 'local' | 'model'
  suggestion?: string
  evidenceIds?: string[]
}

export type GzhQualityCheckStatus = 'pass' | 'warning' | 'fail'

export interface GzhQualityReport {
  ruleVersion: string
  passed: boolean
  hardFails: number
  warnings: number
  checks: Array<{
    name: string
    status: GzhQualityCheckStatus
    detail: Record<string, unknown>
  }>
  issues: GzhQualityIssue[]
  checkedAt: string
  styleId?: GzhStyleId
  styleVersion?: string
  ruleDigest?: string
  qualityProfileId?: string
  degradedStatus?: 'ok' | 'needs-review'
  degradedReason?: string
  pendingConfirmations?: string[]
}

export interface GzhCreateInput {
  /** 主题或素材文本（与 sourceUrls 至少提供一个）。 */
  topic: string
  sourceUrls: string[]
  mode: GzhMode
  styleId: GzhStyleId
  generateImages: boolean
  imageCount: number
  /** 封面生成策略。 */
  coverMode: GzhCoverMode
  /** 生成定稿后自动推送到微信公众号草稿箱（默认 true；未配置公众号时自动跳过，不阻塞成稿）。 */
  autoSyncWechatDraft?: boolean
  extraRequirement: string
  reviewMode: GzhReviewMode
  textBackendId?: string
  textModel?: string
  imageBackendId?: string
  imageModel?: string
  /** 排版主题（缺省按风格映射）；仅影响排版渲染，不重写正文。 */
  themeId?: GzhThemeId
  /** 篇幅档位（quick / standard / deep / custom）。 */
  lengthMode?: GzhLengthMode
  customMinCjk?: number
  customMaxCjk?: number
  /** 证据模式（默认 source-based，严禁编造第一人称实测）。 */
  evidenceMode?: GzhEvidenceMode
  /** 文章原型。 */
  archetype?: GzhArchetype
  /** 实测素材（仅 hands-on 模式有效）。 */
  experience?: GzhExperienceInput
  /** P1 高级可选：自定义风格维度权重。 */
  styleWeights?: GzhStyleWeightConfig
  /** 固化在项目配置上的风格版本与规则摘要快照。 */
  styleVersion?: string
  ruleDigest?: string
  idempotencyKey?: string
}

export interface GzhRestyleInput {
  styleId: GzhStyleId
  expectedRevision: number
  lengthMode?: GzhLengthMode
  customMinCjk?: number
  customMaxCjk?: number
  evidenceMode?: GzhEvidenceMode
  archetype?: GzhArchetype
  experience?: GzhExperienceInput
  styleWeights?: GzhStyleWeightConfig
  reuseImages?: boolean
  clientRequestId?: string
}

export interface GzhCompareStylesInput {
  styleIds: GzhStyleId[]
  lengthMode?: GzhLengthMode
  customMinCjk?: number
  customMaxCjk?: number
  evidenceMode?: GzhEvidenceMode
  archetype?: GzhArchetype
  experience?: GzhExperienceInput
  textBackendId?: string
  generateImages?: boolean
}

export interface GzhCompareStylesResult {
  sourceProjectId: string
  estimatedModelCalls: number
  projects: GzhProjectRecord[]
}

export interface GzhProjectConfig extends Omit<GzhCreateInput, 'idempotencyKey'> {}

export interface GzhPipelineStep {
  id: string
  projectId: string
  step: GzhStep
  inputRevision: number
  status: GzhStepStatus
  taskId: string | null
  attempt: number
  output: Record<string, unknown>
  errorCode: string | null
  errorMessage: string | null
  updatedAt: string
}

export interface GzhProjectRecord {
  id: string
  title: string
  mode: GzhMode
  status: GzhProjectStatus
  currentRevision: number
  config: GzhProjectConfig
  currentStep: GzhStep | null
  currentDetail: string
  errorCode: string | null
  errorMessage: string | null
  coverAssetId: string | null
  wordCount: number | null
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface GzhProjectDetail extends GzhProjectRecord {
  sources: GzhSource[]
  facts: GzhFact[]
  outline: GzhOutline | null
  titleCandidates: GzhTitleCandidate[]
  steps: GzhPipelineStep[]
  article: GzhArticleVersion | null
  quality: GzhQualityReport | null
  wechatSyncs: GzhWechatSyncRecord[]
  renderedHtml: string | null
}

export interface GzhWechatSyncRecord {
  id: string
  projectId: string
  revision: number
  mediaId: string
  title: string
  createdAt: string
}

export interface GzhThemeInfo {
  id: GzhThemeId
  name: string
  isCustom?: boolean
  tokens?: GzhThemeTokens
}

export interface GzhCapabilities {
  textOk: boolean
  textMode: 'direct' | 'harness' | null
  textModel: string
  imageBackends: Array<{ id: string; name: string; kind: string }>
  styles: Array<{
    id: GzhStyleId
    name: string
    description: string
    minCjk: number
    maxCjk: number
    tagline?: string
    attribution?: string
    styleVersion?: string
    lengthProfiles?: GzhStyleLengthProfile[]
    isDualStyle?: boolean
  }>
  stylePresets?: GzhStylePublicInfo[]
  themes: GzhThemeInfo[]
  prefs: GzhProjectConfig | null
  /** 当前是否已配置可用微信公众号 AppID/AppSecret。 */
  wechatConfigured?: boolean
}

export const GZH_STEPS: GzhStep[] = ['research', 'topic', 'outline', 'write', 'humanize', 'visuals', 'render', 'validate', 'finalize']

export const GZH_STEP_LABELS: Record<GzhStep, string> = {
  research: '素材研究',
  topic: '选题策划',
  outline: '大纲拟定',
  write: '正文撰写',
  humanize: '去AI味',
  visuals: '配图生成',
  render: '排版渲染',
  validate: '质量质检',
  finalize: '定稿交付',
}

export const GZH_THEME_NAMES: Record<GzhThemeId, string> = {
  paipiange: '拍片哥简洁',
  olive: '橄榄手记',
  brief: '原生清爽',
}

/** 风格 → 默认排版主题。 */
export function defaultThemeForStyle(styleId: GzhStyleId): GzhThemeId {
  if (styleId === 'olive') return 'olive'
  if (styleId === 'paipiange' || styleId === 'khazix-paipiange') return 'paipiange'
  return 'brief'
}

/**
 * P1 自定义风格（导入自己或获授权的文章，LLM 抽取风格摘要）。
 * 仅保存结构化摘要，不保存文章原文；目标字数由文章实际长度推导。
 */
export interface GzhCustomStyle {
  /** `custom:<uuid>` 形式的风格 id，用作 GzhStyleId。 */
  id: GzhStyleId
  name: string
  description: string
  minCjk: number
  maxCjk: number
  /** 句式特征（短句口语 / 长句书面等）。 */
  sentenceStyle: string
  bannedWords: string[]
  audience: string
  /** 配图与版式习惯。 */
  visual: string
  /** 结尾习惯。 */
  endingHabit: string
  createdAt: string
  updatedAt: string
}

/**
 * P1.3 排版主题 token：仅允许有限白名单字段（颜色/字体/字号/行距/字距/版式开关）。
 * 全部字段可选，缺省继承内置「拍片哥简洁」；不导入任意 CSS/JS。
 */
export interface GzhThemeTokens {
  /** 正文字体族（单行，无引号/反斜杠，防微信 style 清洗与注入）。 */
  font?: string
  /** 标题衬线字体族。 */
  serif?: string
  /** 正文字号，如 '15px'（12~20px）。 */
  bodySize?: string
  /** 行高倍数，如 '1.9'（1.2~2.6）。 */
  lineHeight?: string
  /** 字距，如 '0.2px'（0~2px）。 */
  letterSpacing?: string
  textColor?: string
  headingColor?: string
  lightColor?: string
  borderColor?: string
  accent?: string
  cardBg?: string
  subCardBg?: string
  /** 原生清爽风（无框小标题大留白）vs 刊物风（序号+细线小标题）。 */
  native?: boolean
  serifHeadings?: boolean
}

/** P1.3 自定义排版主题（仅存 token，不存参考页面原文）。 */
export interface GzhCustomTheme {
  id: GzhThemeId
  name: string
  tokens: GzhThemeTokens
  createdAt: string
  updatedAt: string
}

/** P1 热点选题：统一来源的热点候选（aihot / tophub 适配后归一）。 */
export interface GzhHotTopicItem {
  id: string
  title: string
  url: string
  /** aihot 或 tophub:<节点名>。 */
  source: string
  platform: string
  /** 归一化热度 0–100，仅来源内部相对参考。 */
  score: number
  window: '2h' | '24h' | '7d'
  publishedAt?: string
  eventAt?: string
  rank?: number
  heat?: string
  explanation?: string
  /** 近期已创作过同类主题（仅提示）。 */
  recentlyWritten?: boolean
}

export interface GzhHotTopicResult {
  items: GzhHotTopicItem[]
  sourcesUsed: string[]
  sourceErrors: Array<{ source: string; message: string }>
  degraded: boolean
}

// ---------- P1.4 小绿书（3:4 封面 + 4~8 张要点卡，与长文独立版本） ----------

export type GzhStickerLayout = 'classic' | 'minimal' | 'editorial' | 'quote'
export type GzhStickerFontSize = 'sm' | 'md' | 'lg'
export type GzhStickerCardStatus = 'idle' | 'generating' | 'ready' | 'failed'

export interface GzhStickerCard {
  id: string
  index: number
  kind: 'cover' | 'point'
  title: string
  subtitle: string
  badge: string
  layout: GzhStickerLayout
  fontSize: GzhStickerFontSize
  imagePrompt: string
  assetId: string | null
  status: GzhStickerCardStatus
  error: string | null
}

export interface GzhStickerPack {
  id: string
  projectId: string
  /** 派生自哪一版长文；后续小绿书修改不覆盖长文 revision。 */
  sourceRevision: number
  /** 小绿书自身独立版本号。 */
  revision: number
  title: string
  aspectRatio: '3:4'
  themeId: GzhThemeId
  cards: GzhStickerCard[]
  wechatMediaId: string | null
  createdAt: string
  updatedAt: string
}

// ---------- P2 多平台改写与数据复盘 ----------

export type GzhRewritePlatform = 'xiaohongshu' | 'douyin' | 'x'

export interface GzhRewriteRecord {
  id: string
  projectId: string
  sourceRevision: number
  platform: GzhRewritePlatform
  /** 在 creations 表中新建的独立创作记录 id，不覆盖原稿。 */
  creationId: string | null
  title: string
  content: string
  structured: Record<string, unknown>
  sourcesCount: number
  factsCount: number
  /** 0~1 字符 3-gram Jaccard 相似度，仅辅助发现机械改写，不作为原创证明。 */
  similarityScore: number
  similarityNote: string
  createdAt: string
  updatedAt: string
}

export type GzhInsightSource = 'official_api' | 'browser_readonly' | 'manual_import'

export interface GzhArticleMetricItem {
  title: string
  publishedAt: string | null
  reads: number | null
  shares: number | null
  favorites: number | null
  completionRate: number | null
  ecpm: number | null
  /** 相对账号基线的爆发倍率；缺数据或基线分母为零时为 null（不可计算）。 */
  breakoutMultiplier: number | null
  breakoutStatus: 'computed' | 'not_computable'
  breakoutExplanation: string
}

export interface GzhAccountInsightRecord {
  id: string
  accountId: string
  accountName: string
  periodStart: string
  periodEnd: string
  source: GzhInsightSource
  fetchedAt: string
  articles: GzhArticleMetricItem[]
  /** 本次未能获取到的字段列表（如 completionRate / ecpm），绝不用 0 冒充。 */
  missingFields: string[]
  baselineReads: number | null
  baselineMethod: string
  notes: string[]
  createdAt: string
  updatedAt: string
}

export interface GzhInsightLesson {
  id: string
  accountId: string
  title: string
  suggestion: string
  basis: string
  status: 'active' | 'dismissed'
  createdAt: string
  updatedAt: string
}

export interface GzhBrowserReadonlyAuth {
  enabled: boolean
  allowedDomains: string[]
  allowedActions: string[]
  authorizedAt: string | null
  revokedAt: string | null
  disclaimer: string
}

// ---------- P3 本地自动创作（定时计划，仅 DSH 运行期间生效，生成待审核草稿） ----------

export type GzhScheduleFrequency = 'daily' | 'weekdays' | 'weekly'
export type GzhScheduleMissedPolicy = 'skip' | 'catch_up'
export type GzhScheduleStatus = 'active' | 'paused' | 'cancelled'
export type GzhScheduleRunStatus = 'queued' | 'running' | 'draft_ready' | 'failed' | 'skipped' | 'cancelled'

export interface GzhScheduleRecord {
  id: string
  name: string
  accountId: string
  /** IANA 时区，默认读用户本地时区或回落 Asia/Shanghai，不硬编码。 */
  timezone: string
  frequency: GzhScheduleFrequency
  /** HH:mm（24 小时制，按计划时区解释）。 */
  runTime: string
  /** 0=周日 .. 6=周六（仅 frequency='weekly' 生效）。 */
  weekday: number
  topicScope: string
  styleId: GzhStyleId
  themeId?: GzhThemeId
  generateImages: boolean
  imageCount: number
  /** 每日用量上限（1~10）。 */
  dailyLimit: number
  budgetNote: string
  /** DSH 关闭错过触发时间，重启后的处理策略：skip 跳过 / catch_up 补跑一次。 */
  missedPolicy: GzhScheduleMissedPolicy
  /** 默认 false：仅生成本地待审核草稿；即使开启也仅允许草稿箱同步，群发始终人工。 */
  allowWechatDraftSync: boolean
  textBackendId?: string
  imageBackendId?: string
  status: GzhScheduleStatus
  nextRunAt: string | null
  lastRunAt: string | null
  createdAt: string
  updatedAt: string
}

export interface GzhScheduleCreateInput {
  name: string
  accountId?: string
  timezone?: string
  frequency: GzhScheduleFrequency
  runTime: string
  weekday?: number
  topicScope: string
  styleId: GzhStyleId
  themeId?: GzhThemeId
  generateImages: boolean
  imageCount: number
  dailyLimit: number
  budgetNote?: string
  missedPolicy: GzhScheduleMissedPolicy
  allowWechatDraftSync?: boolean
  textBackendId?: string
  imageBackendId?: string
}

export interface GzhScheduleRunRecord {
  id: string
  scheduleId: string
  /** 计划槽位时间 ISO（与 scheduleId 联合唯一去重）。 */
  runAt: string
  /** 计划时区本地日期 YYYY-MM-DD（用于每日上限计数）。 */
  runDate: string
  status: GzhScheduleRunStatus
  projectId: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
}

export interface GzhSchedulerRuntimeInfo {
  running: boolean
  defaultTimezone: string
  notice: string
}

/** 公众号创作工坊上游开源规则仓库版权与署名信息（MIT 许可保留原作者署名）。 */
export const GZH_UPSTREAM_NOTICE = {
  name: 'gzh-article-pipeline',
  author: 'lukaizj',
  authorUrl: 'https://github.com/lukaizj',
  repository: 'https://github.com/lukaizj/gzh-article-pipeline',
  license: 'MIT',
  copyright: 'Copyright (c) 2026 lukaizj',
} as const

/** 双写作风格（「卡神」「卡神和拍片哥综合」）上游开源方法论版权与署名信息（MIT 许可）。 */
export const GZH_KHAZIX_UPSTREAM_NOTICE = {
  name: 'khazix-skills',
  subpath: 'khazix-writer',
  author: '数字生命卡兹克',
  authorHandle: 'KKKKhazix',
  authorUrl: 'https://github.com/KKKKhazix',
  repository: 'https://github.com/KKKKhazix/khazix-skills',
  license: 'MIT',
  copyright: 'Copyright (c) 2026 数字生命卡兹克',
  pinnedCommit: 'd7d6b2b20e6372e9be012d57897b7113d49b4f96',
} as const
