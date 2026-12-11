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

export const KHAZIX_PAIPIANGE_LENGTH_PROFILES: Record<'quick' | 'standard' | 'deep', GzhStyleLengthProfile> = {
  quick: { mode: 'quick', label: '快速 300–500 字', minCjk: 300, maxCjk: 500, recommendedImages: 2 },
  standard: { mode: 'standard', label: '标准 600–1000 字', minCjk: 600, maxCjk: 1000, recommendedImages: 4 },
  deep: { mode: 'deep', label: '深度 1000–1500 字', minCjk: 1000, maxCjk: 1500, recommendedImages: 5 },
}

export const KHAZIX_PAIPIANGE_TITLE_RANGE = { min: 12, max: 26 }
export const KHAZIX_PAIPIANGE_MAX_HEADINGS = 3

/**
 * 卡神和拍片哥综合（khazix-paipiange）四层本地规则质检：
 * - 第一层（硬性规则）：证据完整性（source-based 禁编实测）、禁用 AI 词/套话、小标题 <= 3 个（compact）、封面不暴露小众仓库名
 * - 第二层（风格与单主线融合）：标题建议 12–26 字、篇幅区间、手机端短段落（<= 75 字为主）、开篇快进主题不拖沓
 * - 第三层（实用价值与开源核实）：每块有具体信息/动作/限制、开源项目信息诚实边界
 * - 第四层（自然度）：反套话与结尾干脆不重复总结
 */
export function runKhazixPaipiangeLocalChecks(input: StyleValidationInput): LocalStyleCheckResult {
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

  // Layer 1a: 证据完整性（source-based 严禁编造第一人称实测）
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
    'kp_evidence_integrity',
    evidenceHard.length > 0 ? 'fail' : evidenceWarn.length > 0 ? 'warning' : 'pass',
    {
      evidenceMode: input.options.evidenceMode,
      blockers: evidenceHard.length,
      warnings: evidenceWarn.length,
      pendingConfirmations: evidenceRes.pendingConfirmations,
    },
    evidenceRes.issues,
  )

  // Layer 1b: 禁用词、套话与空泛名称
  const hitPhrases = DUAL_FORBIDDEN_PHRASES.filter((item) => unprotected.includes(item.phrase))
  const hitCliches = DUAL_STRUCTURAL_CLICHES.filter((c) => unprotected.includes(c))
  const hitVague = DUAL_VAGUE_NAMES.filter((v) => unprotected.includes(v))
  const phraseIssues: GzhQualityIssue[] = [
    ...hitPhrases.map((item) => ({
      code: 'kp:forbidden_phrase',
      severity: 'warning' as const,
      layer: 1 as const,
      origin: 'local' as const,
      message: `命中 AI 八股词「${item.phrase}」`,
      suggestion: `建议替换为：${item.replacement}`,
    })),
    ...hitCliches.map((cliche) => ({
      code: 'kp:structural_cliche',
      severity: 'warning' as const,
      layer: 1 as const,
      origin: 'local' as const,
      message: `命中开场/过渡套话「${cliche}」`,
      suggestion: '直接从具体痛点、效率差距或核心功能切入',
    })),
    ...hitVague.map((vague) => ({
      code: 'kp:vague_name',
      severity: 'warning' as const,
      layer: 1 as const,
      origin: 'local' as const,
      message: `出现空泛名称「${vague}」`,
      suggestion: '正文必须明确点出工具或项目名称，不藏名字',
    })),
  ]
  record(
    'kp_forbidden_phrases',
    phraseIssues.length > 0 ? 'warning' : 'pass',
    { phrases: hitPhrases.map((p) => p.phrase), cliches: hitCliches, vagueNames: hitVague },
    phraseIssues,
  )

  // Layer 1c: 标题层级（compact：默认 0~3 个短小标题；允许列表写安装/步骤）
  const headingBlocks = input.blocks.filter((b) => b.kind === 'h2' || b.kind === 'h3')
  const headingIssues: GzhQualityIssue[] = []
  if (headingBlocks.length > KHAZIX_PAIPIANGE_MAX_HEADINGS) {
    headingIssues.push({
      code: 'kp:too_many_headings',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: `检测到 ${headingBlocks.length} 个小标题，综合风格建议控制在 ${KHAZIX_PAIPIANGE_MAX_HEADINGS} 个以内`,
      suggestion: '保持单主线轻快节奏，减少机械分节，仅在关键转折或安装段落保留短标题',
    })
  }
  const dashHits = unprotected.match(/——/g) ?? []
  if (dashHits.length > 1) {
    headingIssues.push({
      code: 'kp:em_dash',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: `正文非保护区出现 ${dashHits.length} 处破折号「——」`,
      suggestion: '改用逗号或句号拆成短句，手机端更干脆',
    })
  }
  record(
    'kp_heading_and_punctuation',
    headingIssues.length > 0 ? 'warning' : 'pass',
    { headingCount: headingBlocks.length, maxHeadings: KHAZIX_PAIPIANGE_MAX_HEADINGS, dashCount: dashHits.length },
    headingIssues,
  )

  // Layer 2a: 标题长度建议（12–26 字）
  const titleLen = input.title.trim().length
  const titleIssues: GzhQualityIssue[] = []
  if (titleLen === 0) {
    titleIssues.push({ code: 'kp:title_empty', severity: 'error', layer: 1, origin: 'local', message: '标题不能为空' })
  } else if (titleLen > 64) {
    titleIssues.push({ code: 'kp:title_platform_limit', severity: 'error', layer: 1, origin: 'local', message: `标题 ${titleLen} 字超过微信 64 字上限` })
  } else if (titleLen < KHAZIX_PAIPIANGE_TITLE_RANGE.min || titleLen > KHAZIX_PAIPIANGE_TITLE_RANGE.max) {
    titleIssues.push({
      code: 'kp:title_range_advice',
      severity: 'warning',
      layer: 2,
      origin: 'local',
      message: `当前标题 ${titleLen} 字，综合风格建议控制在 ${KHAZIX_PAIPIANGE_TITLE_RANGE.min}–${KHAZIX_PAIPIANGE_TITLE_RANGE.max} 字，兼顾悬念与明确收益`,
    })
  }
  record(
    'kp_title_advice',
    titleIssues.some((i) => i.severity === 'error') ? 'fail' : titleIssues.length > 0 ? 'warning' : 'pass',
    { titleLength: titleLen, suggestedMin: KHAZIX_PAIPIANGE_TITLE_RANGE.min, suggestedMax: KHAZIX_PAIPIANGE_TITLE_RANGE.max },
    titleIssues,
  )

  // Layer 2b: 篇幅窗口（优先用户自定义或档位配置）
  const { minCjk, maxCjk, lengthMode } = input.options
  const cjkOk = cjkTotal >= minCjk && cjkTotal <= maxCjk
  const cjkTooShort = cjkTotal < Math.max(80, Math.floor(minCjk * 0.4))
  const lengthIssues: GzhQualityIssue[] = cjkTooShort
    ? [{
        code: 'kp:length_too_short',
        severity: 'error',
        layer: 1,
        origin: 'local',
        message: `正文仅 ${cjkTotal} 字，远低于目标区间 ${minCjk}–${maxCjk} 字（档位：${lengthMode}）`,
      }]
    : !cjkOk
      ? [{
          code: 'kp:length_window',
          severity: 'warning',
          layer: 2,
          origin: 'local',
          message: `当前正文 ${cjkTotal} 字，偏离综合风格设定区间 ${minCjk}–${maxCjk} 字（档位：${lengthMode}）`,
          suggestion: cjkTotal > maxCjk ? '砍掉铺垫废话，只保留最能帮读者省时间的亮点与踩坑提醒' : '补足核心亮点或落地细节，避免像简讯提纲',
        }]
      : []
  record(
    'kp_length_window',
    cjkTooShort ? 'fail' : cjkOk ? 'pass' : 'warning',
    { cjkTotal, minCjk, maxCjk, lengthMode },
    lengthIssues,
  )

  // Layer 2c: 手机端短段落 & 开场节奏
  const longParas = paragraphs
    .map((text, idx) => ({ idx: idx + 1, cjk: countCjk(text) }))
    .filter((p) => p.cjk > 85)
  const firstTwoCjk = paragraphs.slice(0, 2).reduce((sum, p) => sum + countCjk(p), 0)
  const pacingIssues: GzhQualityIssue[] = []
  if (longParas.length > 0) {
    pacingIssues.push({
      code: 'kp:mobile_paragraph_too_long',
      severity: 'warning',
      layer: 2,
      origin: 'local',
      message: `${longParas.length} 个段落超过 85 字，手机端阅读偏厚`,
      suggestion: '拍片哥节奏要求每段 1–3 句短话，超过 3 行的段落请拆成两段',
    })
  }
  if (firstTwoCjk > 160) {
    pacingIssues.push({
      code: 'kp:slow_opening',
      severity: 'warning',
      layer: 2,
      origin: 'local',
      message: `前两段合计 ${firstTwoCjk} 字偏长，开场进入价值点偏慢`,
      suggestion: '前 60–100 字先抛具体场景痛点或悬念，快速给出本文能帮读者省什么事',
    })
  }
  record(
    'kp_mobile_pacing',
    pacingIssues.length > 0 ? 'warning' : 'pass',
    { longParagraphs: longParas.length, firstTwoCjk },
    pacingIssues,
  )

  // Layer 3: 实用价值密度 & 开源项目/封面合规
  const hasConcreteUtility = /\d|下载|安装|打开|步骤|配置|命令|免费|收费|开源|限制|注意|避坑|截图|效果|对比|官网|GitHub/.test(plain)
  const hasGithubSource = input.sources.some((s) => /github\.com\//i.test(s.url))
    || /github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+/i.test(input.topicText ?? '')
  const utilityIssues: GzhQualityIssue[] = []
  if (!hasConcreteUtility) {
    utilityIssues.push({
      code: 'kp:low_practical_value',
      severity: 'warning',
      layer: 3,
      origin: 'local',
      message: '正文缺少具体动作、数据、使用门槛或避坑信息，实用价值偏弱',
      suggestion: '补充 2–3 个具体可用场景、明确收费/限制或落地步骤',
    })
  }
  if (hasGithubSource && !/github\.com|开源|MIT|Apache|GPL|协议|未核实/i.test(input.markdown)) {
    utilityIssues.push({
      code: 'kp:opensource_meta_missing',
      severity: 'warning',
      layer: 3,
      origin: 'local',
      message: '素材包含 GitHub 开源仓库，但正文未说明仓库地址、协议或「未核实」边界',
      suggestion: '开源工具请交代真实仓库地址、协议/商用边界，缺失项标明「未核实」',
    })
  }
  if (input.coverPrompt && /[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+/.test(input.coverPrompt)) {
    utilityIssues.push({
      code: 'kp:cover_exposes_repo_name',
      severity: 'warning',
      layer: 1,
      origin: 'local',
      message: '封面提示词中直接暴露了 GitHub 仓库路径',
      suggestion: '综合风格默认封面聚焦场景痛点与收益，不在封面上直接暴露小众仓库名',
    })
  }
  record(
    'kp_practical_utility',
    utilityIssues.length > 0 ? 'warning' : 'pass',
    { hasConcreteUtility, hasGithubSource, imageCount: input.imageCount, recommendedImages: input.options.recommendedImages },
    utilityIssues,
  )

  return {
    checks,
    issues,
    hardFails,
    warnings,
    pendingConfirmations: evidenceRes.pendingConfirmations,
  }
}
