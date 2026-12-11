/**
 * 公众号创作工坊（GZH Studio）Host API 客户端。
 * 对应 Host 端 src/host/api/routes/gzh.ts 的路由。
 */

import type {
  GzhAccountInsightRecord,
  GzhArticleVersion,
  GzhBrowserReadonlyAuth,
  GzhCapabilities,
  GzhCompareStylesInput,
  GzhCompareStylesResult,
  GzhCreateInput,
  GzhCustomStyle,
  GzhCustomTheme,
  GzhHotTopicResult,
  GzhInsightLesson,
  GzhInsightSource,
  GzhProjectDetail,
  GzhProjectRecord,
  GzhQualityReport,
  GzhRestyleInput,
  GzhRewritePlatform,
  GzhRewriteRecord,
  GzhScheduleCreateInput,
  GzhScheduleRecord,
  GzhScheduleRunRecord,
  GzhSchedulerRuntimeInfo,
  GzhStep,
  GzhStickerCard,
  GzhStickerPack,
  GzhStylePublicInfo,
  GzhThemeId,
  GzhThemeInfo,
  GzhThemeTokens,
  GzhWechatSyncRecord,
} from '../../../shared/gzh/types'
import { apiFetch, BASE, HostError } from './client'

export type {
  GzhProjectRecord,
  GzhProjectDetail,
  GzhCapabilities,
  GzhQualityReport,
  GzhStep,
  GzhArticleVersion,
  GzhHotTopicResult,
  GzhCustomStyle,
  GzhCustomTheme,
  GzhThemeId,
  GzhThemeInfo,
  GzhThemeTokens,
  GzhStickerCard,
  GzhStickerPack,
  GzhRewritePlatform,
  GzhRewriteRecord,
  GzhAccountInsightRecord,
  GzhInsightLesson,
  GzhBrowserReadonlyAuth,
  GzhScheduleCreateInput,
  GzhScheduleRecord,
  GzhScheduleRunRecord,
  GzhSchedulerRuntimeInfo,
  GzhStylePublicInfo,
  GzhRestyleInput,
  GzhCompareStylesInput,
  GzhCompareStylesResult,
}

export interface GzhRevisionConflict {
  errorCode: 'REVISION_CONFLICT'
  expectedRevision: number
  actualRevision: number
}

export class GzhConflictError extends HostError {
  constructor(
    message: string,
    readonly expectedRevision: number,
    readonly actualRevision: number,
  ) {
    super(message, 409)
    this.name = 'GzhConflictError'
  }
}

export function isRevisionConflict(value: unknown): value is GzhRevisionConflict {
  if (!value || typeof value !== 'object') return false
  return (value as Record<string, unknown>).errorCode === 'REVISION_CONFLICT'
}

async function apiFetchDetailed<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
  } catch (cause) {
    throw new HostError(`无法连接到本地服务: ${cause instanceof Error ? cause.message : String(cause)}`, 0)
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string; errorCode?: string; expectedRevision?: number; actualRevision?: number } | null
    if (body?.errorCode === 'REVISION_CONFLICT') {
      throw new GzhConflictError(body.error ?? '文章已被其他编辑修改', body.expectedRevision ?? 0, body.actualRevision ?? 0)
    }
    throw new HostError(body?.error ?? `请求失败 (HTTP ${response.status})`, response.status)
  }
  return response.json() as Promise<T>
}

export async function getGzhCapabilities(): Promise<GzhCapabilities> {
  const data = await apiFetch<{ capabilities: GzhCapabilities }>(`.gzh.capabilities`)
  return data.capabilities
}

export async function getGzhStyles(): Promise<{
  styles: GzhStylePublicInfo[]
  upstream: { name: string; repository: string; author: string; license: string; pinnedCommit: string; styleVersion: string; auditedAt: string } | null
}> {
  return apiFetch(`.gzh.styles`)
}

export async function restyleGzhProject(id: string, input: GzhRestyleInput): Promise<GzhProjectRecord> {
  const data = await apiFetchDetailed<{ project: GzhProjectRecord }>(`.gzh.restyle?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.project
}

export async function compareGzhStyles(id: string, input: GzhCompareStylesInput): Promise<GzhCompareStylesResult> {
  return apiFetchDetailed<GzhCompareStylesResult>(`.gzh.compare?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

/** 拉取热点选题候选（aihot + tophub 统一来源）。 */
export async function getGzhHotTopics(params?: { window?: '2h' | '24h' | '7d'; category?: string; limit?: number }): Promise<GzhHotTopicResult> {
  const qs = new URLSearchParams()
  if (params?.window) qs.set('window', params.window)
  if (params?.category) qs.set('category', params.category)
  if (params?.limit) qs.set('limit', String(params.limit))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return apiFetch<GzhHotTopicResult>(`.gzh.hottopics${suffix}`)
}

/** 列出全部自定义风格。 */
export async function getGzhCustomStyles(): Promise<GzhCustomStyle[]> {
  const data = await apiFetch<{ styles: GzhCustomStyle[] }>('.gzh.customstyles')
  return data.styles
}

/** 从获授权文章抽取并保存自定义风格（不保存原文）。 */
export async function importGzhCustomStyle(articleText: string, textBackendId?: string): Promise<GzhCustomStyle> {
  const data = await apiFetch<{ style: GzhCustomStyle }>('.gzh.customstyles', {
    method: 'POST',
    body: JSON.stringify({ articleText, textBackendId: textBackendId || undefined }),
  })
  return data.style
}

export async function deleteGzhCustomStyle(id: string): Promise<boolean> {
  try {
    const data = await apiFetch<{ ok: boolean }>(`.gzh.customstyle.delete?id=${encodeURIComponent(id)}`, { method: 'POST' })
    return data.ok === true
  } catch (cause) {
    if (cause instanceof HostError && cause.status === 404) return false
    throw cause
  }
}

/** 导出自定义风格 JSON（浏览器端触发下载）。 */
export async function downloadGzhCustomStyle(id: string, name: string): Promise<void> {
  const response = await fetch(`/api/paipiange.gzh.customstyle.export?id=${encodeURIComponent(id)}`)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new HostError((body as { error?: string } | null)?.error ?? '导出失败', response.status)
  }
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `gzh-style-${name}.json`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

/** 全部排版主题（内置 + 自定义）。 */
export async function getGzhThemes(): Promise<GzhThemeInfo[]> {
  const data = await apiFetch<{ themes: GzhThemeInfo[] }>(`.gzh.themes`)
  return data.themes
}

/** 从 JSON token 导入自定义排版主题。 */
export async function importGzhThemeJson(name: string, tokens: GzhThemeTokens): Promise<GzhCustomTheme> {
  const data = await apiFetch<{ theme: GzhCustomTheme }>(`.gzh.themes`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'json', name, tokens }),
  })
  return data.theme
}

/** 从授权参考页面提取并保存排版主题（page=URL 抓取 / html=粘贴页面 HTML）。 */
export async function learnGzhThemeFromPage(input: { name?: string; url?: string; html?: string }): Promise<{ theme: GzhCustomTheme; notes: string[] }> {
  const mode = input.url ? 'page' : 'html'
  const data = await apiFetch<{ theme: GzhCustomTheme; notes?: string[] }>(`.gzh.themes`, {
    method: 'POST',
    body: JSON.stringify({ mode, name: input.name, url: input.url, html: input.html }),
  })
  return { theme: data.theme, notes: data.notes ?? [] }
}

/** 实时预览：按主题 id 或草稿 token 渲染样例文章。 */
export async function previewGzhTheme(input: { id?: string; tokens?: GzhThemeTokens }): Promise<string> {
  const data = await apiFetch<{ html: string }>(`.gzh.theme.preview`, {
    method: 'POST',
    body: JSON.stringify({ id: input.id, tokens: input.tokens }),
  })
  return data.html
}

export async function deleteGzhTheme(id: string): Promise<boolean> {
  try {
    const data = await apiFetch<{ ok: boolean }>(`.gzh.theme.delete?id=${encodeURIComponent(id)}`, { method: 'POST' })
    return data.ok === true
  } catch (cause) {
    if (cause instanceof HostError && cause.status === 404) return false
    throw cause
  }
}

export async function createGzhProject(input: GzhCreateInput): Promise<GzhProjectRecord> {
  const data = await apiFetch<{ project: GzhProjectRecord }>(`.gzh.projects`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.project
}

export async function listGzhProjects(params?: {
  query?: string
  status?: string
  limit?: number
  offset?: number
}): Promise<GzhProjectRecord[]> {
  const qs = new URLSearchParams()
  if (params?.query?.trim()) qs.set('query', params.query.trim())
  if (params?.status) qs.set('status', params.status)
  if (params?.limit) qs.set('limit', String(params.limit))
  if (params?.offset) qs.set('offset', String(params.offset))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const data = await apiFetch<{ projects: GzhProjectRecord[] }>(`.gzh.projects${suffix}`)
  return data.projects
}

export async function getGzhProject(id: string): Promise<GzhProjectDetail> {
  const data = await apiFetch<{ project: GzhProjectDetail }>(`.gzh.project?id=${encodeURIComponent(id)}`)
  return data.project
}

export async function deleteGzhProject(id: string): Promise<void> {
  await apiFetch(`.gzh.project.delete?id=${encodeURIComponent(id)}`, { method: 'POST' })
}

export async function archiveGzhProject(id: string, archived: boolean): Promise<void> {
  await apiFetch(`.gzh.project.archive?id=${encodeURIComponent(id)}&archived=${archived ? 'true' : 'false'}`, { method: 'POST' })
}

async function projectAction(path: string, id: string, body?: Record<string, unknown>): Promise<GzhProjectRecord> {
  const data = await apiFetchDetailed<{ project: GzhProjectRecord }>(`${path}?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return data.project
}

export function startGzhProject(id: string): Promise<GzhProjectRecord> {
  return projectAction('.gzh.start', id)
}

export function pauseGzhProject(id: string): Promise<GzhProjectRecord> {
  return projectAction('.gzh.pause', id)
}

export function resumeGzhProject(id: string): Promise<GzhProjectRecord> {
  return projectAction('.gzh.resume', id)
}

export function cancelGzhProject(id: string): Promise<GzhProjectRecord> {
  return projectAction('.gzh.cancel', id)
}

export function approveGzhOutline(id: string, input: { titleId?: string; regenerate?: boolean }): Promise<GzhProjectRecord> {
  return projectAction('.gzh.review', id, { titleId: input.titleId, regenerate: input.regenerate === true })
}

export function retryGzhStep(id: string, step?: GzhStep): Promise<GzhProjectRecord> {
  return projectAction('.gzh.retry', id, { step })
}

export async function patchGzhArticle(
  id: string,
  expectedRevision: number,
  patch: { title?: string; digest?: string; author?: string; markdown?: string; themeId?: GzhThemeId },
): Promise<GzhProjectDetail> {
  const data = await apiFetchDetailed<{ project: GzhProjectDetail }>(`.gzh.article?id=${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ expectedRevision, ...patch }),
  })
  return data.project
}

export async function validateGzhProject(id: string, options?: { deepReview?: boolean }): Promise<GzhQualityReport> {
  const data = await apiFetch<{ report: GzhQualityReport }>(`.gzh.validate?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ deepReview: options?.deepReview === true }),
  })
  return data.report
}

export async function fixGzhArticleByQuality(
  id: string,
  expectedRevision: number,
): Promise<{ fixed: boolean; project: GzhProjectRecord; report: GzhQualityReport; note?: string }> {
  return apiFetchDetailed(`.gzh.fix?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ expectedRevision }),
  })
}

export async function getGzhCopyableHtml(id: string): Promise<{ html: string; plainText: string }> {
  return apiFetch(`.gzh.copyhtml?id=${encodeURIComponent(id)}`)
}

export async function listGzhRevisions(id: string): Promise<GzhArticleVersion[]> {
  const data = await apiFetch<{ revisions: GzhArticleVersion[] }>(`.gzh.revisions?id=${encodeURIComponent(id)}`)
  return data.revisions
}

export async function rollbackGzhRevision(
  id: string,
  targetRevision: number,
  expectedRevision: number,
): Promise<GzhProjectRecord> {
  const data = await apiFetchDetailed<{ project: GzhProjectRecord }>(`.gzh.rollback?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ targetRevision, expectedRevision }),
  })
  return data.project
}

export async function uploadGzhInlineImage(
  id: string,
  file: Blob,
  fileName = 'screenshot.png',
): Promise<{ assetId: string; alt: string; markdown: string; url: string }> {
  const response = await fetch(`${BASE}.gzh.image?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'image/png',
      'X-File-Name': encodeURIComponent(fileName),
    },
    body: file,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new HostError(body?.error ?? `上传截图失败 (HTTP ${response.status})`, response.status)
  }
  return response.json()
}

export async function replaceGzhInlineImage(
  id: string,
  oldAssetId: string,
  file: Blob,
  fileName = 'screenshot.png',
): Promise<GzhProjectRecord> {
  const response = await fetch(
    `${BASE}.gzh.image?id=${encodeURIComponent(id)}&replaceAssetId=${encodeURIComponent(oldAssetId)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'image/png',
        'X-File-Name': encodeURIComponent(fileName),
      },
      body: file,
    },
  )
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new HostError(body?.error ?? `替换配图失败 (HTTP ${response.status})`, response.status)
  }
  const data = await response.json() as { project: GzhProjectRecord }
  return data.project
}

export async function regenerateGzhInlineImage(
  id: string,
  input: { assetId: string; prompt?: string; alt?: string; imageBackendId?: string },
): Promise<GzhProjectRecord> {
  const data = await apiFetchDetailed<{ project: GzhProjectRecord }>(`.gzh.image?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'regenerate', ...input }),
  })
  return data.project
}

/** 导出成稿 ZIP（article.md / article.html / 图片 / 质检报告），返回 Blob 供下载。 */
export async function exportGzhBundle(id: string): Promise<Blob> {
  const response = await fetch(`${BASE}.gzh.export?id=${encodeURIComponent(id)}`, { method: 'POST' })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new HostError(body?.error ?? `导出失败 (HTTP ${response.status})`, response.status)
  }
  return response.blob()
}

export async function syncGzhWechatDraft(
  id: string,
  options?: { accountId?: string; updateMediaId?: string },
): Promise<{ mediaId: string; imageCount: number; updated?: boolean; accountName?: string }> {
  const data = await apiFetch<{ draft: { mediaId: string; imageCount: number; updated?: boolean; accountName?: string } }>(
    `.gzh.wechat.draft?id=${encodeURIComponent(id)}`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...(options?.accountId ? { accountId: options.accountId } : {}),
        ...(options?.updateMediaId ? { updateMediaId: options.updateMediaId } : {}),
      }),
    },
  )
  return data.draft
}

/** 上传本地图片或文字封面 JPEG 作为项目公众号封面。 */
export async function uploadGzhCover(id: string, file: Blob, fileName = 'cover.jpg'): Promise<GzhProjectRecord> {
  const response = await fetch(`${BASE}.gzh.cover?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'image/jpeg',
      'X-File-Name': encodeURIComponent(fileName),
    },
    body: file,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new HostError(body?.error ?? `上传封面失败 (HTTP ${response.status})`, response.status)
  }
  const data = await response.json() as { project: GzhProjectRecord }
  return data.project
}

/** 使用生图后端 AI 生成 900×383 公众号封面。 */
export async function generateGzhCover(id: string, options?: { prompt?: string; imageBackendId?: string }): Promise<GzhProjectRecord> {
  const data = await apiFetch<{ project: GzhProjectRecord }>(`.gzh.cover?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'generate', ...options }),
  })
  return data.project
}

/** 指定已有素材或正文首图作为公众号封面。 */
export async function setGzhCoverAsset(id: string, assetId?: string): Promise<GzhProjectRecord> {
  const data = await apiFetch<{ project: GzhProjectRecord }>(`.gzh.cover?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify(assetId ? { mode: 'asset', assetId } : { mode: 'first-image' }),
  })
  return data.project
}

export function gzhWechatSyncsOf(detail: GzhProjectDetail): GzhWechatSyncRecord[] {
  return Array.isArray(detail.wechatSyncs) ? detail.wechatSyncs : []
}

// ---------- P1.4 小绿书 ----------

export async function listGzhStickerPacks(projectId: string): Promise<GzhStickerPack[]> {
  const data = await apiFetch<{ packs: GzhStickerPack[] }>(`.gzh.stickers?id=${encodeURIComponent(projectId)}`)
  return data.packs
}

export async function createGzhStickerPack(projectId: string, options?: { pointCount?: number; themeId?: GzhThemeId }): Promise<GzhStickerPack> {
  const data = await apiFetch<{ pack: GzhStickerPack }>(`.gzh.stickers?id=${encodeURIComponent(projectId)}`, {
    method: 'POST',
    body: JSON.stringify(options ?? {}),
  })
  return data.pack
}

export async function updateGzhStickerPack(
  packId: string,
  patch: { title?: string; themeId?: GzhThemeId; cards?: GzhStickerCard[] },
): Promise<GzhStickerPack> {
  const data = await apiFetch<{ pack: GzhStickerPack }>(`.gzh.sticker?id=${encodeURIComponent(packId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  return data.pack
}

export async function deleteGzhStickerPack(packId: string): Promise<boolean> {
  try {
    const data = await apiFetch<{ ok: boolean }>(`.gzh.sticker.delete?id=${encodeURIComponent(packId)}`, { method: 'POST' })
    return data.ok === true
  } catch (cause) {
    if (cause instanceof HostError && cause.status === 404) return false
    throw cause
  }
}

export async function generateGzhStickerCard(packId: string, cardId: string, imageBackendId?: string): Promise<GzhStickerPack> {
  const data = await apiFetch<{ pack: GzhStickerPack }>(`.gzh.sticker.generate?id=${encodeURIComponent(packId)}`, {
    method: 'POST',
    body: JSON.stringify({ cardId, imageBackendId: imageBackendId || undefined }),
  })
  return data.pack
}

export async function exportGzhStickerZip(packId: string): Promise<Blob> {
  const response = await fetch(`${BASE}.gzh.sticker.export?id=${encodeURIComponent(packId)}`, { method: 'POST' })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new HostError(body?.error ?? `导出失败 (HTTP ${response.status})`, response.status)
  }
  return response.blob()
}

export async function syncGzhStickerWechat(packId: string): Promise<{ mediaId: string; imageCount: number; pack: GzhStickerPack }> {
  return apiFetch<{ mediaId: string; imageCount: number; pack: GzhStickerPack }>(`.gzh.sticker.wechat?id=${encodeURIComponent(packId)}`, {
    method: 'POST',
  })
}

// ---------- P2 多平台改写 ----------

export async function listGzhRewrites(projectId: string): Promise<GzhRewriteRecord[]> {
  const data = await apiFetch<{ rewrites: GzhRewriteRecord[] }>(`.gzh.rewrites?id=${encodeURIComponent(projectId)}`)
  return data.rewrites
}

export async function createGzhRewrite(projectId: string, platform: GzhRewritePlatform, textBackendId?: string): Promise<GzhRewriteRecord> {
  const data = await apiFetch<{ rewrite: GzhRewriteRecord }>(`.gzh.rewrites?id=${encodeURIComponent(projectId)}`, {
    method: 'POST',
    body: JSON.stringify({ platform, textBackendId: textBackendId || undefined }),
  })
  return data.rewrite
}

export async function deleteGzhRewrite(id: string): Promise<boolean> {
  try {
    const data = await apiFetch<{ ok: boolean }>(`.gzh.rewrite.delete?id=${encodeURIComponent(id)}`, { method: 'POST' })
    return data.ok === true
  } catch (cause) {
    if (cause instanceof HostError && cause.status === 404) return false
    throw cause
  }
}

// ---------- P2 数据复盘与经验库 ----------

export async function listGzhInsights(accountId?: string): Promise<GzhAccountInsightRecord[]> {
  const suffix = accountId ? `?accountId=${encodeURIComponent(accountId)}` : ''
  const data = await apiFetch<{ insights: GzhAccountInsightRecord[] }>(`.gzh.insights${suffix}`)
  return data.insights
}

export async function fetchGzhOfficialInsights(input: { accountId?: string; accountName?: string; beginDate: string; endDate: string }): Promise<GzhAccountInsightRecord> {
  const data = await apiFetch<{ insight: GzhAccountInsightRecord }>(`.gzh.insights`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'official', ...input }),
  })
  return data.insight
}

export async function importGzhInsights(input: {
  accountId?: string
  accountName?: string
  periodStart: string
  periodEnd: string
  source?: GzhInsightSource
  articles: Array<{ title: string; publishedAt?: string | null; reads?: number | null; shares?: number | null; favorites?: number | null; completionRate?: number | null; ecpm?: number | null }>
}): Promise<GzhAccountInsightRecord> {
  const data = await apiFetch<{ insight: GzhAccountInsightRecord }>(`.gzh.insights`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'import', ...input }),
  })
  return data.insight
}

export async function deleteGzhInsight(id: string): Promise<boolean> {
  const data = await apiFetch<{ ok: boolean }>(`.gzh.insight.delete?id=${encodeURIComponent(id)}`, { method: 'POST' })
  return data.ok === true
}

export async function listGzhLessons(accountId?: string): Promise<GzhInsightLesson[]> {
  const suffix = accountId ? `?accountId=${encodeURIComponent(accountId)}` : ''
  const data = await apiFetch<{ lessons: GzhInsightLesson[] }>(`.gzh.lessons${suffix}`)
  return data.lessons
}

export async function saveGzhLesson(input: { accountId?: string; title: string; suggestion: string; basis?: string }): Promise<GzhInsightLesson> {
  const data = await apiFetch<{ lesson: GzhInsightLesson }>(`.gzh.lessons`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.lesson
}

export async function dismissGzhLesson(id: string): Promise<boolean> {
  const data = await apiFetch<{ ok: boolean }>(`.gzh.lessons`, {
    method: 'POST',
    body: JSON.stringify({ action: 'dismiss', id }),
  })
  return data.ok === true
}

export async function getGzhBrowserAuth(): Promise<GzhBrowserReadonlyAuth> {
  const data = await apiFetch<{ auth: GzhBrowserReadonlyAuth }>(`.gzh.browser.auth`)
  return data.auth
}

export async function updateGzhBrowserAuth(patch: { enabled?: boolean }): Promise<GzhBrowserReadonlyAuth> {
  const data = await apiFetch<{ auth: GzhBrowserReadonlyAuth }>(`.gzh.browser.auth`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  return data.auth
}

export async function revokeGzhBrowserAuth(): Promise<GzhBrowserReadonlyAuth> {
  const data = await apiFetch<{ auth: GzhBrowserReadonlyAuth }>(`.gzh.browser.auth`, { method: 'DELETE' })
  return data.auth
}

// ---------- P3 本地定时创作 ----------

export async function listGzhSchedules(): Promise<{
  runtime: GzhSchedulerRuntimeInfo
  schedules: GzhScheduleRecord[]
  runs: GzhScheduleRunRecord[]
}> {
  return apiFetch<{ runtime: GzhSchedulerRuntimeInfo; schedules: GzhScheduleRecord[]; runs: GzhScheduleRunRecord[] }>(`.gzh.schedules`)
}

export async function createGzhSchedule(input: GzhScheduleCreateInput): Promise<GzhScheduleRecord> {
  const data = await apiFetch<{ schedule: GzhScheduleRecord }>(`.gzh.schedules`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.schedule
}

export async function actOnGzhSchedule(
  id: string,
  action: 'pause' | 'resume' | 'cancel' | 'trigger' | 'delete',
): Promise<{ schedule?: GzhScheduleRecord; run?: GzhScheduleRunRecord; ok?: boolean }> {
  return apiFetch(`.gzh.schedule.action?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  })
}

export async function retryGzhScheduleRun(runId: string): Promise<GzhScheduleRunRecord> {
  const data = await apiFetch<{ run: GzhScheduleRunRecord }>(`.gzh.schedule.run.retry?id=${encodeURIComponent(runId)}`, {
    method: 'POST',
  })
  return data.run
}
