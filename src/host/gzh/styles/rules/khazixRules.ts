import type { GzhQualityCheckStatus, GzhQualityIssue, GzhStyleLengthProfile } from '../../../../shared/gzh/types'
import { blocksToPlainText, countCjk } from '../../ArticleService'
import type { LocalStyleCheckResult, StyleValidationInput } from '../types'
import {
  DUAL_FORBIDDEN_PHRASES,
  DUAL_STRUCTURAL_CLICHES,
  DUAL_VAGUE_NAMES,
  runCommonEvidenceChecks,
  stripProtectedZones,
} from './commonEvidenceRules'

export const KHAZIX_LENGTH_PROFILES: Record<'quick' | 'standard' | 'deep', GzhStyleLengthProfile> = {
  quick: { mode: 'quick', label: '快速 800–1500 字', minCjk: 800, maxCjk: 1500, recommendedImages: 3 },
  standard: { mode: 'standard', label: '标准 1500–3500 字', minCjk: 1500, maxCjk: 3500, recommendedImages: 5 },
  deep: { mode: 'deep', label: '深度 4000–8000 字', minCjk: 4000, maxCjk: 8000, recommendedImages: 7 },
}

export const KHAZIX_TITLE_RANGE = { min: 12, max: 30 }

/**
 * 卡神（khazix）四层本地规则质检：
 * - 第一层（硬性规则）：证据完整性、禁用 AI 词、结构套话、标点（排除保护区）、空泛名称、多级标题/列表约束
 * - 第二层（风格与节奏）：标题长度建议（12–30 字，非硬拦截）、篇幅区间、长短句起伏、禁止重复收尾
 * - 第三层（内容支撑）：分段具体事实/数字/场景密度、实测数据保留
 * - 第四层（自然度与密度）：口头禅/情绪标点过密检测、机械排比检测
 */
export function runKhazixLocalChecks(input: StyleValidationInput): LocalStyleCheckResult {
  const checks: LocalStyleCheckResult['checks'] = []
  const issues: GzhQualityIssue[] = []
  let hardFails = 0
  let warnings = 0

  const record = (
    name: string,
    status: GzhQualityCheckStatus,
    detail: Record<string, unknown>,
    checkIssues: GzhQualityIssue[] = [],
  ) => {
    checks.push({ name, status, detail })
    for (const item of checkIssues) {
      issues.push(item)
      if (item.severity === 'error') hardFails += 1
      else if (item.severity === 'warning') warnings += 1
    }
  }

  const plain = blocksToPlainText(input.blocks)
  const cjkTotal = countCjk(plain)
  const unprotected = stripProtectedZones(input.markdown)
  const paragraphs = input.blocks.filter((b) => b.kind === 'p').map((b) => (b.text ?? '').trim()).filter(Boolean)

  // Layer 1a: 证据与身份红线（blocker）
  const evidenceRes = runCommonEvidenceChecks({
    markdown: input.markdown,
    evidenceMode: input.options.evidenceMode,
    sources: input.sources,
    topicText: input.topicText,
    experience: input.options.experience,
  })
  const evidenceHard = evidenceRes.issues.filter((i) => i.severity === 'error')
  const evidenceWarn = evidenceRes.issues.filter((i) => i.severity === 'warning')
  record(
    'khazix_evidence_integrity',
    evidenceHard.length > 0 ? 'fail' : evidenceWarn.length > 0 ? 'warning' : 'pass',
    {
      evidenceMode: input.options.evidenceMode,
      blockers: evidenceHard.length,
      warnings: evidenceWarn.length,
      pendingConfirmations: evidenceRes.pendingConfirmations,
    },
    evidenceRes.issues,
  )

  // Layer 1b: 禁用词、结构套话与空泛名称
  const hitPhrases = DUAL_FORBIDDEN_PHRASES.filter((item) => unprotected.includes(item.phrase))
  const hitCliches = DUAL_STRUCTURAL_CLICHES.filter((c) => unprotected.includes(c))
  const hitVague = DUAL_VAGUE_NAMES.filter((v) => unprotected.includes(v))
  const phraseIssues: GzhQualityIssue[] = [
    ...hitPhrases.map((item) => ({
      code: 'khazix:forbidden_phrase',
      severity: 'warning' as const,
      layer: 1 as const,
      origin: 'local' as const,
      message: `命中 AI 味高频词「${item.phrase}」`,
      suggestion: `建议替换为：${item.replacement}`,
    })),
    ...hitCliches.map((cliche) => ({
      code: 'khazix:structural_cliche',
      severity: 'warning' as const,
      layer: 1 as const,
      origin: 'local' as const,
      message: `命中结构性套话「${cliche}」`,
      suggestion: '改为直接切入场景或口语化转场',
    })),
    ...hitVague.map((vague) => ({
      code: 'khazix:vague_name',
      severity: 'warning' as const,
      layer: 1 as const,
      origin: 'local' as const,
      message: `出现空泛名称「${vague}」`,
      suggestion: '请写出具体的产品、模型或工具名称',
    })),
  ]
  record(
    'khazix_forbidden_phrases',
    phraseIssues.length > 0 ? 'warning' : 'pass',
    { phrases: hitPhrases.map((p) => p.phrase), cliches: hitCliches, vagueNames: hitVague },
    phraseIssues,
  )

  // Layer 1c: 标点与加粗规则（严格在 stripProtectedZones 后的非保护区检测）
  const colonHits = unprotected.match(/：/g) ?? []
  const dashHits = unprotected.match(/——/g) ?? []
  const doubleQuoteHits = unprotected.match(/[“”"]/g) ?? []
  const boldSpans = [...unprotected.matchAll(/\*\*([^*\n]+)\*\*/g)]
  const longBoldSpans = boldSpans.filter((m) => countCjk(m[1]) > 22)
  const punctIssues: GzhQualityIssue[] = []
  if (colonHits.length > 2) {
    punctIssues.push({
      code: 'khazix:excess_colons',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: `正文非保护区出现 ${colonHits.length} 处中文冒号「：」`,
      suggestion: '卡神风格优先用逗号衔接；网址、时间、比例、代码与引语内保留不变',
    })
  }
  if (dashHits.length > 0) {
    punctIssues.push({
      code: 'khazix:em_dash',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: `正文非保护区出现 ${dashHits.length} 处破折号「——」`,
      suggestion: '建议改为逗号或句号，减少翻译腔与报告腔',
    })
  }
  if (doubleQuoteHits.length > 0) {
    punctIssues.push({
      code: 'khazix:double_quotes',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: `正文非保护区出现 ${doubleQuoteHits.length} 处双引号`,
      suggestion: '建议改用直角引号「」或直接省去引号',
    })
  }
  if (longBoldSpans.length > 0 || boldSpans.length > 6) {
    punctIssues.push({
      code: 'khazix:excess_bold',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: `加粗过多或过长（共 ${boldSpans.length} 处，超过 22 字的加粗 ${longBoldSpans.length} 处）`,
      suggestion: '取消大段加粗，用独立短句成段来制造停顿感',
    })
  }
  record(
    'khazix_punctuation_and_bold',
    punctIssues.length > 0 ? 'warning' : 'pass',
    {
      colonCount: colonHits.length,
      dashCount: dashHits.length,
      doubleQuoteCount: doubleQuoteHits.length,
      boldCount: boldSpans.length,
      longBoldCount: longBoldSpans.length,
    },
    punctIssues,
  )

  // Layer 1d: 标题层级与列表约束（minimal：默认不用多级标题与 bullet list，methodology 原型豁免）
  const headingBlocks = input.blocks.filter((b) => b.kind === 'h2' || b.kind === 'h3')
  const listBlocks = input.blocks.filter((b) => b.kind === 'list')
  const allowStructure = input.options.archetype === 'methodology'
  const structureIssues: GzhQualityIssue[] = []
  if (!allowStructure && headingBlocks.length > 0) {
    structureIssues.push({
      code: 'khazix:heading_policy_minimal',
      severity: 'warning',
      layer: 2,
      origin: 'local',
      message: `当前原型（${input.options.archetype}）检测到 ${headingBlocks.length} 个 Markdown 小标题`,
      suggestion: '卡神风格默认不靠多级标题切块，建议改用口语化转场衔接段落（方法论/教程类除外）',
    })
  }
  if (!allowStructure && listBlocks.length > 0) {
    structureIssues.push({
      code: 'khazix:bullet_list_policy',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: `检测到 ${listBlocks.length} 处无序/有序列表块`,
      suggestion: '卡神风格避免用 bullet point 罗列观点，建议揉成自然叙事段落',
    })
  }
  record(
    'khazix_heading_policy',
    structureIssues.length > 0 ? 'warning' : 'pass',
    { headingCount: headingBlocks.length, listCount: listBlocks.length, allowStructure },
    structureIssues,
  )

  // Layer 2: 篇幅与标题建议（不把 olive 的 26 字红线套给卡神；标题 12–30 字仅作建议）
  const titleLen = input.title.trim().length
  const titleIssues: GzhQualityIssue[] = []
  if (titleLen === 0) {
    titleIssues.push({ code: 'khazix:title_empty', severity: 'error', layer: 1, origin: 'local', message: '标题不能为空' })
  } else if (titleLen > 64) {
    titleIssues.push({ code: 'khazix:title_platform_limit', severity: 'error', layer: 1, origin: 'local', message: `标题 ${titleLen} 字超过微信 64 字上限` })
  } else if (titleLen < KHAZIX_TITLE_RANGE.min || titleLen > KHAZIX_TITLE_RANGE.max) {
    titleIssues.push({
      code: 'khazix:title_range_advice',
      severity: 'info',
      layer: 2,
      origin: 'local',
      message: `当前标题 ${titleLen} 字，卡神风格建议控制在 ${KHAZIX_TITLE_RANGE.min}–${KHAZIX_TITLE_RANGE.max} 字以兼顾信息量与完整展示`,
    })
  }
  record(
    'khazix_title_advice',
    titleIssues.some((i) => i.severity === 'error') ? 'fail' : 'pass',
    { titleLength: titleLen, suggestedMin: KHAZIX_TITLE_RANGE.min, suggestedMax: KHAZIX_TITLE_RANGE.max },
    titleIssues,
  )

  const { minCjk, maxCjk, lengthMode } = input.options
  const cjkOk = cjkTotal >= minCjk && cjkTotal <= maxCjk
  const cjkTooShort = cjkTotal < Math.max(120, Math.floor(minCjk * 0.4))
  const lengthIssues: GzhQualityIssue[] = cjkTooShort
    ? [{
        code: 'khazix:length_too_short',
        severity: 'error',
        layer: 1,
        origin: 'local',
        message: `正文仅 ${cjkTotal} 字，远低于目标区间 ${minCjk}–${maxCjk} 字（档位：${lengthMode}）`,
      }]
    : !cjkOk
      ? [{
          code: 'khazix:length_window',
          severity: 'warning',
          layer: 2,
          origin: 'local',
          message: `当前正文 ${cjkTotal} 字，偏离设定区间 ${minCjk}–${maxCjk} 字（档位：${lengthMode}）`,
          suggestion: cjkTotal < minCjk ? '补充真实场景细节与递进观察，不要注水空话' : '删去重复论断，保留最打动人的主线',
        }]
      : []
  record(
    'khazix_length_window',
    cjkTooShort ? 'fail' : cjkOk ? 'pass' : 'warning',
    { cjkTotal, minCjk, maxCjk, lengthMode },
    lengthIssues,
  )

  // Layer 2/4: 长短句节奏与自然度密度
  const sentences = plain.split(/[。！？!?]+/).map((s) => countCjk(s)).filter((n) => n >= 4)
  const hasShortPunch = paragraphs.some((p) => countCjk(p) >= 4 && countCjk(p) <= 22)
  const ellipsisSpam = (unprotected.match(/。{3,}|\.{3,}/g) ?? []).length
  const questionSpam = (unprotected.match(/[？?]{3,}/g) ?? []).length
  const rhythmIssues: GzhQualityIssue[] = []
  if (sentences.length >= 6) {
    const avg = sentences.reduce((a, b) => a + b, 0) / sentences.length
    const variance = sentences.reduce((a, b) => a + (b - avg) ** 2, 0) / sentences.length
    if (variance < 16) {
      rhythmIssues.push({
        code: 'khazix:flat_rhythm',
        severity: 'warning',
        layer: 2,
        origin: 'local',
        message: '句长变化偏平，连续多句长度接近，读起来偏报告腔',
        suggestion: '在转折或关键发现处穿插短句并单独成段，拉开呼吸感',
      })
    }
  }
  if (!hasShortPunch && paragraphs.length >= 5) {
    rhythmIssues.push({
      code: 'khazix:no_pause_paragraph',
      severity: 'info',
      layer: 2,
      origin: 'local',
      message: '缺少一句话独立成段的停顿节奏',
    })
  }
  if (ellipsisSpam > 4 || questionSpam > 3) {
    rhythmIssues.push({
      code: 'khazix:punctuation_density',
      severity: 'warning',
      layer: 4,
      origin: 'local',
      message: `情绪化省略号/连问号过密（省略号 ${ellipsisSpam} 次，连问号 ${questionSpam} 次）`,
      suggestion: '适当克制口语符号密度，避免显得刻意表演',
    })
  }
  record(
    'khazix_rhythm_and_naturalness',
    rhythmIssues.some((i) => i.severity === 'warning') ? 'warning' : 'pass',
    { sentenceCount: sentences.length, hasShortPunch, ellipsisSpam, questionSpam },
    rhythmIssues,
  )

  // Layer 3: 观点证据支撑与配图节奏
  const chunks = Math.max(1, Math.ceil(plain.length / 500))
  let dryChunks = 0
  for (let i = 0; i < chunks; i += 1) {
    const slice = plain.slice(i * 500, (i + 1) * 500)
    if (slice.length > 200 && !/\d|%|秒|分钟|小时|元|美元|年|月|日|打开|截图|页面|实验|测试|数据|论文|发布/.test(slice)) {
      dryChunks += 1
    }
  }
  const contentIssues: GzhQualityIssue[] = []
  if (dryChunks > 0) {
    contentIssues.push({
      code: 'khazix:low_evidence_density',
      severity: 'warning',
      layer: 3,
      origin: 'local',
      message: `有 ${dryChunks} 段偏长文本缺少具体人、场景、数据或动作托底`,
      suggestion: '把抽象论断落到具体案例、数据或可见现象上，空观点可直接删除',
    })
  }
  record(
    'khazix_content_backing',
    contentIssues.length > 0 ? 'warning' : 'pass',
    { chunksChecked: chunks, dryChunks, imageCount: input.imageCount, recommendedImages: input.options.recommendedImages },
    contentIssues,
  )

  return {
    checks,
    issues,
    hardFails,
    warnings,
    pendingConfirmations: evidenceRes.pendingConfirmations,
  }
}
