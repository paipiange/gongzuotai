import type {
  GzhQualityCheckStatus,
  GzhQualityIssue,
  GzhQualityReport,
} from '../../../shared/gzh/types'
import { blocksToPlainText } from '../ArticleService'
import { validateLeafIntegrity } from '../ThemeRenderer'
import { getDualStylePreset } from './StyleRegistry'
import { runKhazixLocalChecks } from './rules/khazixRules'
import { runKhazixPaipiangeLocalChecks } from './rules/paipiangeRules'
import type { StyleValidationInput } from './types'

const HARD_BANNED_WORDS = ['翻墙', '科学上网', '梯子', '机场节点', '稳赚不赔', '暴富', '包治百病', '国家级', '全网第一', '100%有效']
const COMPLIANCE_REDLINES: Array<[RegExp, string]> = [
  [/保证收益|稳赚|必涨|年化\s*\d+%|月入过万|躺赚/, '含金融收益承诺高风险词'],
  [/根治|治愈|特效药|零副作用|秒杀医院/, '含医疗疗效绝对化用语'],
  [/绝对安全|零风险|史上最强|行业第一|全网唯一/, '含绝对化宣传词（广告法风险）'],
  [/转发抽奖|点赞抽|集赞送|免费领资料/, '含诱导分享/集赞高风险词'],
]

export interface DualStyleModelReviewFn {
  (prompt: string): Promise<string>
}

export interface ParsedModelReview {
  ok: boolean
  issues: GzhQualityIssue[]
  error?: string
}

export function parseModelReviewJson(raw: string): ParsedModelReview {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return { ok: false, issues: [], error: '模型审校未返回有效 JSON' }
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { issues?: unknown[] }
    if (!Array.isArray(parsed.issues)) return { ok: false, issues: [], error: '模型审校结果缺少 issues 数组' }
    const out: GzhQualityIssue[] = []
    for (const item of parsed.issues.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const message = typeof row.message === 'string' ? row.message.trim().slice(0, 240) : ''
      if (!message) continue
      const rawLayer = Number(row.layer)
      const layer = (rawLayer === 1 || rawLayer === 2 || rawLayer === 3 || rawLayer === 4 ? rawLayer : 2) as 1 | 2 | 3 | 4
      const rawSev = String(row.severity ?? 'warning')
      const severity: GzhQualityIssue['severity'] = rawSev === 'error' || rawSev === 'blocker'
        ? 'error'
        : rawSev === 'info'
          ? 'info'
          : 'warning'
      out.push({
        code: typeof row.code === 'string' && row.code.trim() ? row.code.trim().slice(0, 64) : `model:layer${layer}`,
        severity,
        layer,
        origin: 'model',
        message,
        suggestion: typeof row.suggestion === 'string' && row.suggestion.trim() ? row.suggestion.trim().slice(0, 240) : undefined,
      })
    }
    return { ok: true, issues: out }
  } catch {
    return { ok: false, issues: [], error: '模型审校 JSON 解析失败' }
  }
}

/**
 * 双风格统一四层质检入口：
 * - 第一层及基础 2/3/4 层全部由本地确定性规则完成（不套用 olive 专属规则）；
 * - 同时执行合规红线、HTML <h1>/本地路径泄露与 <span leaf> 完整性检查；
 * - 若传入 modelReview 可选回调，则附加模型审校结果；模型失败时诚实降级为 degradedStatus='needs-review'，绝不伪造通过。
 */
export async function runDualStyleValidation(
  input: StyleValidationInput,
  options?: { ruleVersion?: string; modelReview?: DualStyleModelReviewFn; reviewPrompt?: string },
): Promise<GzhQualityReport> {
  const preset = getDualStylePreset(input.options.styleId)
  const local = preset.id === 'khazix'
    ? runKhazixLocalChecks(input)
    : runKhazixPaipiangeLocalChecks(input)

  const checks = [...local.checks]
  const issues = [...local.issues]
  let hardFails = local.hardFails
  let warnings = local.warnings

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

  // 合规红线（共用）
  const plain = blocksToPlainText(input.blocks)
  const compHard: string[] = []
  const compWarn: string[] = []
  for (const word of HARD_BANNED_WORDS) {
    if (plain.includes(word)) compHard.push(`触发绝对禁用词：${word}`)
  }
  const scanTarget = `${input.title}\n${plain}`
  for (const [pattern, msg] of COMPLIANCE_REDLINES) {
    if (pattern.test(scanTarget)) compWarn.push(msg)
  }
  record(
    'compliance_redlines',
    compHard.length > 0 ? 'fail' : compWarn.length > 0 ? 'warning' : 'pass',
    { hard_violations: compHard, warnings: compWarn },
    [
      ...compHard.map((message) => ({ code: 'compliance:hard', severity: 'error' as const, layer: 1 as const, origin: 'local' as const, message })),
      ...compWarn.map((message) => ({ code: 'compliance:warning', severity: 'warning' as const, layer: 1 as const, origin: 'local' as const, message })),
    ],
  )

  // HTML 安全与微信 leaf 完整性检查
  if (input.themeHtml) {
    const htmlFails: string[] = []
    if (/<h1\b/i.test(input.themeHtml)) htmlFails.push('检测到 <h1> 标签，严禁在正文顶部重复大标题')
    const htmlNoImgSrc = input.themeHtml.replace(/src="[^"]*"/g, '')
    if (/\/Users\//.test(htmlNoImgSrc) || /C:\\/.test(htmlNoImgSrc)) {
      htmlFails.push('检测到正文泄露本地磁盘路径（/Users/ 或 C:\\）')
    }
    if (htmlFails.length > 0) {
      record(
        'html_safety',
        'fail',
        { fails: htmlFails },
        htmlFails.map((message) => ({ code: 'html:safety', severity: 'error' as const, layer: 1 as const, origin: 'local' as const, message })),
      )
    }

    const leaf = validateLeafIntegrity(input.themeHtml)
    record(
      'leaf_integrity',
      leaf.bare > 0 ? 'fail' : 'pass',
      { bare_text_nodes: leaf.bare, examples: leaf.examples },
      leaf.bare > 0
        ? [{ code: 'leaf_integrity:error', severity: 'error', layer: 1, origin: 'local', message: `${leaf.bare} 个文本节点未包裹 <span leaf>，微信会清除样式` }]
        : [],
    )
  }

  // 可选模型辅助审校（失败则诚实降级为 needs-review，绝不伪造通过）
  let degradedStatus: 'ok' | 'needs-review' = 'ok'
  let degradedReason: string | undefined
  if (options?.modelReview && options.reviewPrompt) {
    try {
      const raw = await options.modelReview(options.reviewPrompt)
      const parsed = parseModelReviewJson(raw)
      if (!parsed.ok) {
        degradedStatus = 'needs-review'
        degradedReason = parsed.error ?? '模型辅助审校结果无效，需人工复核'
        record(
          'model_assisted_review',
          'warning',
          { status: 'needs-review', reason: degradedReason },
          [{ code: 'review:degraded', severity: 'warning', layer: 2, origin: 'local', message: `模型审校降级为待人工复核：${degradedReason}` }],
        )
      } else {
        const hasErr = parsed.issues.some((i) => i.severity === 'error')
        record(
          'model_assisted_review',
          hasErr ? 'fail' : parsed.issues.length > 0 ? 'warning' : 'pass',
          { status: 'ok', issueCount: parsed.issues.length },
          parsed.issues,
        )
      }
    } catch (cause) {
      degradedStatus = 'needs-review'
      degradedReason = cause instanceof Error ? cause.message : '模型辅助审校调用失败'
      record(
        'model_assisted_review',
        'warning',
        { status: 'needs-review', reason: degradedReason },
        [{ code: 'review:degraded', severity: 'warning', layer: 2, origin: 'local', message: `模型审校调用失败，已降级为待人工复核：${degradedReason}` }],
      )
    }
  }

  return {
    ruleVersion: options?.ruleVersion ?? `${preset.qualityProfileId}@${input.options.styleVersion}`,
    passed: hardFails === 0,
    hardFails,
    warnings,
    checks,
    issues,
    checkedAt: new Date().toISOString(),
    styleId: preset.id,
    styleVersion: input.options.styleVersion,
    ruleDigest: input.options.ruleDigest,
    qualityProfileId: preset.qualityProfileId,
    degradedStatus,
    degradedReason,
    pendingConfirmations: local.pendingConfirmations,
  }
}
