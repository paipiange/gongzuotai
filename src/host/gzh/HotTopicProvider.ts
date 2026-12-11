/**
 * 热点选题提供器（P1）。
 *
 * 统一 aihot 与 tophub 两个既有适配器，输出同构候选列表：
 * - 输入 category / window / limit，输出 6–8 个去重候选；
 * - 任一来源失败时降级为单源并如实标注，不伪称双引擎核验；
 * - 时间戳校验、2h/24h/7d 分桶、标题/链接去重；
 * - 对照近期已创作项目做同类主题提示（不宣称预测流量必然成功）。
 */

import { fetchAihotItems, type AihotItem } from '../textgen/aihot'
import { fetchTophubItems, listTophubNodes, type TophubItem } from '../textgen/tophub'

export type HotTopicWindow = '2h' | '24h' | '7d'

export interface HotTopicItem {
  /** 去重稳定键：来源 + 链接/标题哈希。 */
  id: string
  title: string
  url: string
  /** 来源标识：aihot 或 tophub:<节点名>。 */
  source: string
  /** 平台名（微播/知乎/微信等；aihot 无平台时为「AI 资讯」）。 */
  platform: string
  /** 归一化热度 0–100（仅来源内部相对参考，不代表流量预测）。 */
  score: number
  /** 2h / 24h / 7d 分桶。tophub 榜单无时间戳，归入 24h。 */
  window: HotTopicWindow
  publishedAt?: string
  eventAt?: string
  rank?: number
  heat?: string
  explanation?: string
  /** 已在近期项目中撰写过同类主题（仅提示，不阻止创作）。 */
  recentlyWritten?: boolean
}

export interface HotTopicResult {
  items: HotTopicItem[]
  /** 实际成功使用的来源。 */
  sourcesUsed: string[]
  /** 失败来源及原因（用于界面降级提示）。 */
  sourceErrors: Array<{ source: string; message: string }>
  /** 至少有一个来源失败即为 true。 */
  degraded: boolean
}

export interface HotTopicInput {
  category?: string
  window?: HotTopicWindow
  /** 最终候选数，默认 8，钳制 6–8。 */
  limit?: number
  /** 对照近期项目探测同类主题；传空数组跳过。 */
  recentTitles?: string[]
}

const WINDOWS: HotTopicWindow[] = ['2h', '24h', '7d']

const MAX_FUTURE_MS = 24 * 3600 * 1000
const MAX_AGE_MS = 30 * 24 * 3600 * 1000

function sha1Lite(input: string): string {
  // 稳定去重键：FNV-1a 64 位混合（无需 node:crypto，纯计算可测试）。
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = (Math.imul(h2, 0x85ebca6b) + c) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
}

/** 链接标准化：去协议与查询参数，用于去重。 */
function normalizeUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`.toLowerCase()
  } catch {
    return url.toLowerCase()
  }
}

/** 校验时间戳：可解析、不早于 30 天前、不超过未来 1 天。 */
export function isValidTimestamp(value: string | undefined, now = Date.now()): boolean {
  if (!value) return false
  const t = Date.parse(value)
  if (!Number.isFinite(t)) return false
  return t >= now - MAX_AGE_MS && t <= now + MAX_FUTURE_MS
}

function clampLimit(limit: number | undefined): number {
  return Math.min(8, Math.max(6, Math.round(Number(limit) || 8)))
}

/** 从 aihot 条目归一化候选（分桶沿用本次查询的 window）。 */
function fromAihot(item: AihotItem, window: HotTopicWindow, now: number): HotTopicItem | null {
  if (!item.title) return null
  const url = item.link || item.originalLink || ''
  if (!isValidTimestamp(item.publishedAt, now)) return null
  const score = Math.min(100, Math.max(0, Number(item.score) || 0))
  return {
    id: sha1Lite(`aihot:${normalizeUrl(url) || normalizeTitle(item.title)}`),
    title: item.title,
    url,
    source: 'aihot',
    platform: item.category || 'AI 资讯',
    score,
    window,
    publishedAt: item.publishedAt,
    eventAt: item.publishedAt,
    explanation: item.reason?.trim() || (item.summary ? item.summary.trim().slice(0, 80) : undefined),
  }
}

/** 从 tophub 条目归一化候选（无时间戳 → 24h 分桶）。 */
function fromTophub(item: TophubItem, nodeName: string, total: number): HotTopicItem | null {
  if (!item.title) return null
  const rank = Math.max(1, Number(item.rank) || 0)
  const score = Math.min(100, Math.max(1, Math.round(100 - ((rank - 1) * 95) / total)))
  const heatText = item.heat ? item.heat.replace(/[^\d.万亿]/g, '') : ''
  // tophub 条目链接常共享 host+pathname（如 s.weibo.com/weibo?q=…），
  // normalizeUrl 去查询参数后会同键；加入标题哈希保证逐条唯一，同题去重仍由标题表负责。
  return {
    id: sha1Lite(
      `tophub:${nodeName}:${normalizeUrl(item.link) || normalizeTitle(item.title)}:${normalizeTitle(item.title)}`,
    ),
    title: item.title,
    url: item.link,
    source: `tophub:${nodeName}`,
    platform: nodeName,
    score,
    window: '24h',
    rank,
    heat: heatText || undefined,
    explanation: `${nodeName}热榜第 ${rank} 名${heatText ? ` · 热度 ${heatText}` : ''}`,
  }
}

/** 与近期标题的同类度：字符二元组 Jaccard（0–1）。 */
export function titleSimilarity(a: string, b: string): number {
  const grams = (t: string): Set<string> => {
    const s = normalizeTitle(t).replace(/[a-z0-9]+/g, (m) => ` ${m} `)
    const set = new Set<string>()
    const clean = s.replace(/\s+/g, '')
    for (let i = 0; i < clean.length - 1; i += 1) set.add(clean.slice(i, i + 2))
    if (clean.length === 1) set.add(clean)
    return set
  }
  const ga = grams(a)
  const gb = grams(b)
  if (ga.size === 0 || gb.size === 0) return 0
  let inter = 0
  for (const g of ga) if (gb.has(g)) inter += 1
  return inter / (ga.size + gb.size - inter)
}

const SIMILARITY_HINT = 0.32

/** 归一化并去重、分桶、排序、给近期同类打标。 */
export function assembleHotTopics(
  raw: HotTopicItem[],
  input: { limit: number; recentTitles: string[] },
): HotTopicItem[] {
  const byKey = new Map<string, HotTopicItem>()
  const byTitle = new Map<string, string>()
  for (const item of raw) {
    const tKey = normalizeTitle(item.title)
    if (!tKey) continue
    const existingId = byTitle.get(tKey)
    if (existingId && byKey.get(existingId)!.score >= item.score) continue
    if (existingId) byKey.delete(existingId)
    byTitle.set(tKey, item.id)
    byKey.set(item.id, item)
  }
  const recent = input.recentTitles.filter((t) => t.trim())
  const items = [...byKey.values()].map((item) => {
    const similar = recent.some((t) => titleSimilarity(item.title, t) >= SIMILARITY_HINT)
    return similar ? { ...item, recentlyWritten: true } : item
  })
  items.sort((a, b) => {
    if (a.window !== b.window) return WINDOWS.indexOf(a.window) - WINDOWS.indexOf(b.window)
    return b.score - a.score
  })
  return items.slice(0, input.limit)
}

/** 解析 tophub 节点的 window 分桶：榜单即当前热度 → 24h。 */
function tophubNodeOf(category: string | undefined): { id: string; name: string } | undefined {
  if (!category) return undefined
  const nodes = listTophubNodes()
  return nodes.find((n) => n.id === category || n.name === category || `${n.name}${n.board ?? ''}` === category)
}

/** 拉取并组装热点候选；任一来源失败时降级为单源。 */
export async function fetchHotTopics(input: HotTopicInput = {}): Promise<HotTopicResult> {
  const limit = clampLimit(input.limit)
  const window = WINDOWS.includes(input.window as HotTopicWindow) ? (input.window as HotTopicWindow) : '24h'
  const now = Date.now()
  const sourceErrors: HotTopicResult['sourceErrors'] = []
  const items: HotTopicItem[] = []
  const sourcesUsed: string[] = []

  // tophub：仅在 category 命中内置节点时启用（无需抓取首页）。
  const topNode = tophubNodeOf(input.category)
  const aihotEnabled = !topNode

  const aihotPromise = aihotEnabled
    ? fetchAihotItems({ mode: 'selected', category: input.category || undefined, window, limit: limit * 2 })
        .then((rows) => rows.map((r) => fromAihot(r, window, now)).filter((x): x is HotTopicItem => x !== null))
        .then((rows) => {
          if (rows.length > 0) sourcesUsed.push('aihot')
          items.push(...rows)
        })
        .catch((cause) => {
          sourceErrors.push({ source: 'aihot', message: cause instanceof Error ? cause.message : String(cause) })
        })
    : Promise.resolve()

  const topPromise = topNode
    ? fetchTophubItems(topNode.id)
        .then((rows) => rows.slice(0, limit * 2).map((r) => fromTophub(r, topNode.name, rows.length)).filter((x): x is HotTopicItem => x !== null))
        .then((rows) => {
          if (rows.length > 0) sourcesUsed.push(`tophub:${topNode.name}`)
          items.push(...rows)
        })
        .catch((cause) => {
          sourceErrors.push({ source: `tophub:${topNode.name}`, message: cause instanceof Error ? cause.message : String(cause) })
        })
    : Promise.resolve()

  await Promise.allSettled([aihotPromise, topPromise])

  const assembled = assembleHotTopics(items, { limit, recentTitles: input.recentTitles ?? [] })
  return {
    items: assembled,
    sourcesUsed,
    sourceErrors,
    degraded: sourceErrors.length > 0,
  }
}