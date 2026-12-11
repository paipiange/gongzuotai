/**
 * P2 数据复盘与经验库纯逻辑：
 * - 真实数据字段记录（阅读/分享/收藏/完读率/eCPM，缺失即 null 并写入 missingFields，绝不用 0 冒充）
 * - 可解释爆发倍率基线算法（缺数据或基线分母为零时显式返回 not_computable）
 * - 经验库建议生成（仅提供参考建议，绝不自动覆盖用户自定义风格）
 * - 本地浏览器只读授权模块配置校验（默认关闭、严格域名与只读动作白名单、可一键撤销）
 */

import type {
  GzhAccountInsightRecord,
  GzhArticleMetricItem,
  GzhBrowserReadonlyAuth,
} from '../../shared/gzh/types'

export const BROWSER_READONLY_ALLOWED_DOMAINS = ['mp.weixin.qq.com'] as const
export const BROWSER_READONLY_ALLOWED_ACTIONS = ['read_article_stats', 'read_account_overview'] as const

export const BROWSER_READONLY_DISCLAIMER =
  '本地浏览器只读授权默认关闭。开启后仅在用户主动登录的限定域名（mp.weixin.qq.com）执行只读统计查询，不读取其他网站 Cookie，不绕过验证码或访问控制，不默认接管浏览器，且可随时一键撤销。'

export function defaultBrowserReadonlyAuth(): GzhBrowserReadonlyAuth {
  return {
    enabled: false,
    allowedDomains: [...BROWSER_READONLY_ALLOWED_DOMAINS],
    allowedActions: [...BROWSER_READONLY_ALLOWED_ACTIONS],
    authorizedAt: null,
    revokedAt: null,
    disclaimer: BROWSER_READONLY_DISCLAIMER,
  }
}

export function normalizeBrowserReadonlyAuth(raw: unknown): GzhBrowserReadonlyAuth {
  const base = defaultBrowserReadonlyAuth()
  if (!raw || typeof raw !== 'object') return base
  const obj = raw as Record<string, unknown>
  const domains = Array.isArray(obj.allowedDomains)
    ? obj.allowedDomains.filter((d): d is string => typeof d === 'string' && (BROWSER_READONLY_ALLOWED_DOMAINS as readonly string[]).includes(d))
    : base.allowedDomains
  const actions = Array.isArray(obj.allowedActions)
    ? obj.allowedActions.filter((a): a is string => typeof a === 'string' && (BROWSER_READONLY_ALLOWED_ACTIONS as readonly string[]).includes(a))
    : base.allowedActions
  return {
    enabled: obj.enabled === true,
    allowedDomains: domains.length > 0 ? domains : base.allowedDomains,
    allowedActions: actions.length > 0 ? actions : base.allowedActions,
    authorizedAt: typeof obj.authorizedAt === 'string' ? obj.authorizedAt : null,
    revokedAt: typeof obj.revokedAt === 'string' ? obj.revokedAt : null,
    disclaimer: BROWSER_READONLY_DISCLAIMER,
  }
}

export interface RawArticleMetricInput {
  title: string
  publishedAt?: string | null
  reads?: number | null
  shares?: number | null
  favorites?: number | null
  completionRate?: number | null
  ecpm?: number | null
}

function cleanOptionalMetric(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return null
  return num
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]
  return (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * 爆发倍率基线计算（纯函数）：
 * - 基线 = 周期内全部有效阅读量（>0）的中位数（可解释、抗单篇极值干扰）
 * - 缺阅读数据或基线分母为 0 / null 时，返回 breakoutMultiplier = null、breakoutStatus = 'not_computable'
 */
export function computeBreakoutMetrics(inputs: RawArticleMetricInput[]): {
  articles: GzhArticleMetricItem[]
  baselineReads: number | null
  baselineMethod: string
  missingFields: string[]
} {
  const normalized = inputs.slice(0, 100).map((item) => ({
    title: String(item.title ?? '').trim().slice(0, 120) || '未命名文章',
    publishedAt: typeof item.publishedAt === 'string' && item.publishedAt.trim() ? item.publishedAt.trim().slice(0, 32) : null,
    reads: cleanOptionalMetric(item.reads),
    shares: cleanOptionalMetric(item.shares),
    favorites: cleanOptionalMetric(item.favorites),
    completionRate: cleanOptionalMetric(item.completionRate),
    ecpm: cleanOptionalMetric(item.ecpm),
  }))

  const positiveReads = normalized
    .map((item) => item.reads)
    .filter((v): v is number => v !== null && v > 0)
    .sort((a, b) => a - b)

  const baselineReads = positiveReads.length > 0 ? Number(median(positiveReads).toFixed(2)) : null
  const baselineMethod = baselineReads !== null
    ? `账号周期有效阅读量中位数（样本 ${positiveReads.length} 篇，基线 ${baselineReads}）`
    : '有效阅读样本不足或分母为零，无法建立基线'

  const articles: GzhArticleMetricItem[] = normalized.map((item) => {
    if (item.reads === null || baselineReads === null || baselineReads <= 0) {
      return {
        ...item,
        breakoutMultiplier: null,
        breakoutStatus: 'not_computable',
        breakoutExplanation: item.reads === null
          ? '缺少阅读量字段，爆发倍率不可计算'
          : '基线分母为零或缺少有效基线，爆发倍率不可计算',
      }
    }
    const mult = Number((item.reads / baselineReads).toFixed(2))
    return {
      ...item,
      breakoutMultiplier: mult,
      breakoutStatus: 'computed',
      breakoutExplanation: `${item.reads} / 基线 ${baselineReads} = ${mult} 倍`,
    }
  })

  const fieldDefs: Array<{ key: keyof RawArticleMetricInput; label: string }> = [
    { key: 'reads', label: '阅读量(reads)' },
    { key: 'shares', label: '分享数(shares)' },
    { key: 'favorites', label: '收藏数(favorites)' },
    { key: 'completionRate', label: '完读率(completionRate)' },
    { key: 'ecpm', label: 'eCPM(ecpm)' },
  ]
  const missingFields: string[] = []
  if (normalized.length === 0) {
    missingFields.push(...fieldDefs.map((f) => f.label))
  } else {
    for (const def of fieldDefs) {
      const hasAny = normalized.some((item) => item[def.key] !== null)
      if (!hasAny) missingFields.push(def.label)
    }
  }

  return { articles, baselineReads, baselineMethod, missingFields }
}

/** 基于真实统计记录生成可解释复盘建议（仅作经验参考，绝不自动改写用户风格）。 */
export function deriveInsightNotes(record: Pick<GzhAccountInsightRecord, 'articles' | 'baselineReads' | 'missingFields' | 'source'>): string[] {
  const notes: string[] = []
  if (record.articles.length === 0) {
    notes.push('本次统计周期内没有文章记录，暂无法产出内容复盘结论。')
    return notes
  }
  const computed = record.articles.filter((a) => a.breakoutStatus === 'computed' && a.breakoutMultiplier !== null)
  if (computed.length > 0 && record.baselineReads !== null) {
    const sorted = [...computed].sort((a, b) => (b.breakoutMultiplier ?? 0) - (a.breakoutMultiplier ?? 0))
    const top = sorted[0]
    if ((top.breakoutMultiplier ?? 0) >= 1.5) {
      notes.push(`高爆发参考：《${top.title}》达到基线 ${top.breakoutMultiplier} 倍（${top.reads} 阅读 / 基线 ${record.baselineReads}），建议记录其选题角度与标题结构到经验库。`)
    } else {
      notes.push(`本周期阅读分布较平稳（最高 ${top.breakoutMultiplier} 倍，基线 ${record.baselineReads}），可结合分享与完读率进一步筛选方向。`)
    }
  } else {
    notes.push('由于缺少有效阅读数据或基线分母为零，本周期爆发倍率不可计算。')
  }
  if (record.missingFields.length > 0) {
    notes.push(`以下字段本次未获取到（受账号权限或数据源字段限制）：${record.missingFields.join('、')}。`)
  }
  notes.push('经验库建议仅供人工参考，不会自动修改或覆盖你的写作风格配置。')
  return notes
}
