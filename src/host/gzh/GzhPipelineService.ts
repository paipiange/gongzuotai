import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type {
  ArticleBlock,
  GzhCapabilities,
  GzhCreateInput,
  GzhCustomStyle,
  GzhCustomTheme,
  GzhOutline,
  GzhProjectDetail,
  GzhProjectRecord,
  GzhProjectStatus,
  GzhQualityReport,
  GzhStep,
  GzhStyleId,
  GzhThemeId,
  GzhThemeInfo,
  GzhThemeTokens,
  GzhTitleCandidate,
} from '../../shared/gzh/types'
import { GZH_STEPS, GZH_STEP_LABELS, GZH_THEME_NAMES, defaultThemeForStyle } from '../../shared/gzh/types'
import { GZH_BUILTIN_THEME_IDS, isCustomStyleId, isCustomThemeId, isThemeId, validateGzhArticlePatch, validateGzhCreateInput, validateGzhThemeName, validateGzhThemeTokens } from '../../shared/gzh/validation'
import { QueueTaskError, type GenerationQueue, type QueueExecutionContext } from '../queue/GenerationQueue'
import type { TaskRecord, TaskRepository } from '../storage/taskRepository'
import type { AssetRepository } from '../storage/assetRepository'
import type { SettingsRepository } from '../storage/SettingsRepository'
import type { ExportService } from '../storage/exportService'
import type { StoragePaths } from '../storage/paths'
import type { ImageGenService } from '../imagegen/ImageGenService'
import type { LlmService } from '../textgen/types'
import type { WechatPublishService } from '../publish/WechatPublishService'
import { GzhRepository, VersionConflictError, outlineFromOutput, stepOutputOf, titlesFromOutput } from '../storage/gzhRepository'
import { GzhError, isGzhTaskPayload, type GzhTaskPayload } from './types'
import { GzhVisualService } from './VisualService'
import { runGzhTextPrompt, resolveGzhTextBackend } from './textBackend'
import { fetchSourcePage } from './ResearchService'
import { fetchHotTopics, type HotTopicResult, type HotTopicWindow } from './HotTopicProvider'
import { extractStyleProfile, validateStyleArticle } from './StyleProfiler'
import { extractThemeTokensFromHtml, fetchPublicHtml, themeNameFromPage, THEME_HTML_PASTE_MAX_BYTES } from './ThemeLearner'
import {
  RULE_VERSION,
  SAFETY_SYSTEM,
  STYLE_DEFINITIONS,
  buildHumanizePrompt,
  buildOutlinePrompt,
  buildTopicPrompt,
  buildWritePrompt,
  customStyleDefinitionOf,
  parseOutlineResult,
  parseTopicResult,
  styleDefinitionOf,
  type GzhStyleDefinition,
} from './PromptRegistry'
import { runQualityValidation, scoreTitle4Dim } from './QualityValidator'
import { blocksToMarkdown, blocksToPlainText, countCjk, countImageBlocks, markdownToBlocks } from './ArticleService'
import { GZH_THEMES, inlineImageAssetIds, mergeThemeTokens, renderArticleHtml, renderThemeSampleHtml, themeFromTokens, type GzhRenderTheme } from './ThemeRenderer'

/** 阻塞节点失败 → 项目进入 needs_attention；非阻塞节点失败 → 继续下一节点。 */
const BLOCKING_STEPS = new Set<GzhStep>(['research', 'topic', 'outline', 'write', 'render'])

const NEXT_STEP: Record<GzhStep, GzhStep | null> = {
  research: 'topic',
  topic: 'outline',
  outline: 'write',
  write: 'humanize',
  humanize: 'visuals',
  visuals: 'render',
  render: 'validate',
  validate: 'finalize',
  finalize: null,
}

export interface GzhPipelineDeps {
  repo: GzhRepository
  tasks: TaskRepository
  queue: GenerationQueue
  settings: SettingsRepository
  llm?: LlmService
  buildImageGen: () => ImageGenService
  assets: AssetRepository
  wechat: WechatPublishService
  exports: ExportService
  paths: StoragePaths
}

interface TopicStepOutput {
  topic: string
  angle: string
  titles: GzhTitleCandidate[]
  chosenTitle: string
}

interface VisualsStepOutput {
  generated: number
  failed: number
  figures: Array<{ sectionId: string; assetId: string }>
}

/**
 * 公众号创作工坊流水线服务。
 * 每个节点一个独立 'gzh' 队列任务；节点结果持久化到 gzh_pipeline_steps，
 * 完成后调度下一节点；崩溃/重启由队列 recoverInterrupted + reconcile 兜底。
 */
export class GzhPipelineService {
  private readonly visuals: GzhVisualService

  constructor(private readonly deps: GzhPipelineDeps) {
    this.visuals = new GzhVisualService({
      settings: deps.settings,
      assets: deps.assets,
      buildImageGen: deps.buildImageGen,
      paths: deps.paths,
    })
  }

  // ---------- 项目创建 ----------

  createProject(input: GzhCreateInput): GzhProjectRecord {
    const validated = validateGzhCreateInput(input)
    if (!validated.ok || !validated.value) throw new GzhError(validated.error ?? '参数无效', 'PLAN_INVALID', 400)
    const config = validated.value
    const fallbackTitle = config.topic.trim().slice(0, 30) || '未命名选题'
    const project = this.deps.repo.createProject({
      title: fallbackTitle,
      mode: config.mode,
      config: {
        topic: config.topic,
        sourceUrls: config.sourceUrls,
        mode: config.mode,
        styleId: config.styleId,
        generateImages: config.generateImages,
        imageCount: config.imageCount,
        coverMode: config.coverMode,
        extraRequirement: config.extraRequirement,
        reviewMode: config.reviewMode,
        textBackendId: config.textBackendId,
        textModel: config.textModel,
        imageBackendId: config.imageBackendId,
        imageModel: config.imageModel,
        themeId: config.themeId,
      },
    })
    if (config.sourceUrls.length > 0) this.deps.repo.addSourceUrls(project.id, config.sourceUrls)
    return project
  }

  // ---------- 生命周期 ----------

  startGeneration(projectId: string): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (project.status === 'generating' || project.status === 'awaiting_review') {
      throw new GzhError('项目已在生成中', 'PLAN_INVALID', 409)
    }
    if (project.status === 'ready') {
      throw new GzhError('项目已定稿，如需重写请编辑正文或新建项目', 'PLAN_INVALID', 409)
    }
    this.deps.repo.stalePendingSteps(projectId, project.currentRevision)
    this.deps.repo.updateProject(projectId, {
      status: 'generating',
      currentDetail: '排队等待执行…',
      errorCode: null,
      errorMessage: null,
    })
    this.enqueueStep(projectId, 'research', project.currentRevision)
    return this.requireProject(projectId)
  }

  /** 手动审核闸：确认大纲后继续撰写；可选指定标题候选或重跑大纲。 */
  approveOutline(projectId: string, input?: { titleId?: string; regenerate?: boolean }): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (project.status !== 'awaiting_review') {
      throw new GzhError('项目当前不处于待确认状态', 'PLAN_INVALID', 409)
    }
    if (input?.titleId) {
      const topicStep = this.latestSucceededStep(projectId, 'topic', project.currentRevision)
      const candidates = titlesFromOutput(topicStep)
      const chosen = candidates.find((candidate) => candidate.id === input.titleId)
      if (!chosen) throw new GzhError('所选标题不存在，请重新选择', 'PLAN_INVALID', 400)
      this.deps.repo.updateProject(projectId, { title: chosen.title })
    }
    if (input?.regenerate) {
      this.deps.repo.updateProject(projectId, { status: 'generating', currentDetail: '重新拟定大纲…' })
      const row = this.deps.repo.getStep(projectId, 'outline', project.currentRevision)
      if (row) this.deps.repo.updateStep(projectId, 'outline', project.currentRevision, { attempt: row.attempt + 1 })
      this.enqueueStep(projectId, 'outline', project.currentRevision)
      return this.requireProject(projectId)
    }
    this.deps.repo.updateProject(projectId, { status: 'generating', currentDetail: '大纲已确认，继续撰写正文…' })
    this.scheduleNext(this.requireProject(projectId))
    return this.requireProject(projectId)
  }

  pauseProject(projectId: string): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (project.status !== 'generating' && project.status !== 'awaiting_review') {
      throw new GzhError('项目当前没有可暂停的任务', 'PLAN_INVALID', 409)
    }
    this.deps.repo.updateProject(projectId, { status: 'paused', currentDetail: '已暂停' })
    for (const step of this.deps.repo.listSteps(projectId).filter((row) => row.inputRevision === project.currentRevision)) {
      if (step.status === 'queued' && step.taskId) this.deps.queue.cancel(step.taskId)
      else if (step.status === 'running' && step.taskId) this.deps.queue.pause(step.taskId)
    }
    return this.requireProject(projectId)
  }

  resumeProject(projectId: string): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (project.status !== 'paused') throw new GzhError('项目当前不处于暂停状态', 'PLAN_INVALID', 409)
    this.deps.repo.updateProject(projectId, { status: 'generating', currentDetail: '已恢复，重新排队…' })
    for (const step of this.deps.repo.listSteps(projectId).filter((row) => row.inputRevision === project.currentRevision)) {
      if (step.status !== 'queued' && step.status !== 'running') continue
      const task = step.taskId ? this.deps.tasks.getById(step.taskId) : null
      if (task?.status === 'paused') {
        this.deps.repo.updateStep(projectId, step.step, step.inputRevision, { status: 'queued' })
        this.deps.queue.resume(task.id)
      } else {
        this.deps.repo.updateStep(projectId, step.step, step.inputRevision, { status: 'queued', attempt: step.attempt + 1 })
        this.enqueueStep(projectId, step.step, step.inputRevision)
      }
    }
    this.scheduleNext(this.requireProject(projectId))
    return this.requireProject(projectId)
  }

  cancelProject(projectId: string): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (project.status !== 'generating' && project.status !== 'awaiting_review' && project.status !== 'paused') {
      throw new GzhError('项目当前没有可取消的任务', 'PLAN_INVALID', 409)
    }
    for (const step of this.deps.repo.listSteps(projectId).filter((row) => row.inputRevision === project.currentRevision)) {
      if ((step.status === 'queued' || step.status === 'running') && step.taskId) {
        this.deps.queue.cancel(step.taskId)
      }
      if (step.status === 'queued' || step.status === 'running') {
        this.deps.repo.updateStep(projectId, step.step, step.inputRevision, { status: 'cancelled', errorMessage: '用户取消' })
      }
    }
    this.deps.repo.updateProject(projectId, { status: 'cancelled', currentDetail: '已取消', currentStep: null })
    return this.requireProject(projectId)
  }

  /** 失败节点重试（默认重试最近失败的阻塞节点）。 */
  retryStep(projectId: string, step?: GzhStep): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (project.status !== 'needs_attention' && project.status !== 'failed') {
      throw new GzhError('项目当前没有失败节点可重试', 'PLAN_INVALID', 409)
    }
    const target: GzhStep | null = step ?? this.findFailedStep(projectId, project.currentRevision)
    if (!target) throw new GzhError('未找到失败的节点', 'PLAN_INVALID', 400)
    const row = this.deps.repo.getStep(projectId, target, project.currentRevision)
    this.deps.repo.updateProject(projectId, {
      status: 'generating',
      currentStep: target,
      currentDetail: `重试${GZH_STEP_LABELS[target]}…`,
      errorCode: null,
      errorMessage: null,
    })
    this.deps.repo.updateStep(projectId, target, project.currentRevision, {
      status: 'queued',
      attempt: (row?.attempt ?? 0) + 1,
      errorCode: null,
      errorMessage: null,
    })
    this.enqueueStep(projectId, target, project.currentRevision)
    return this.requireProject(projectId)
  }

  // ---------- 正文编辑（乐观锁 + 版本升级） ----------

  updateArticle(
    projectId: string,
    expectedRevision: number,
    patch: { title?: string; digest?: string; author?: string; markdown?: string; themeId?: GzhThemeId },
  ): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (expectedRevision !== project.currentRevision) {
      throw new VersionConflictError('内容已被其他操作更新，请刷新后重试', expectedRevision, project.currentRevision)
    }
    const validated = validateGzhArticlePatch(patch)
    if (!validated.ok || !validated.value) throw new GzhError(validated.error ?? '参数无效', 'PLAN_INVALID', 400)
    const safe = validated.value
    const current = this.deps.repo.getRevision(projectId, expectedRevision)
    if (!current) throw new GzhError('正文版本不存在', 'PROJECT_NOT_FOUND', 404)

    const blocks = safe.markdown !== undefined ? markdownToBlocks(safe.markdown) : current.blocks
    const markdown = safe.markdown ?? current.markdown
    if (blocks.length === 0 && safe.markdown !== undefined) {
      throw new GzhError('编辑后的正文为空，已保留原版本', 'PLAN_INVALID', 400)
    }
    const next = {
      title: (safe.title ?? current.title).trim().slice(0, 64),
      digest: (safe.digest ?? current.digest).trim().slice(0, 120),
      author: (safe.author ?? current.author).trim().slice(0, 16),
      markdown,
      blocks,
      themeId: safe.themeId ?? current.themeId,
      ruleVersion: RULE_VERSION,
      humanized: safe.markdown !== undefined ? false : current.humanized,
      wordCount: countCjk(blocksToPlainText(blocks)),
    }
    if (!next.title) throw new GzhError('标题不能为空', 'PLAN_INVALID', 400)

    const newRevision = this.deps.repo.bumpRevision(projectId)
    this.deps.repo.upsertRevision(projectId, newRevision, next)
    this.deps.repo.stalePendingSteps(projectId, newRevision)
    this.deps.repo.updateProject(projectId, {
      title: next.title,
      wordCount: next.wordCount,
      status: 'generating',
      currentDetail: '正文已更新，重新排版与质检…',
      errorCode: null,
      errorMessage: null,
    })
    this.enqueueStep(projectId, 'render', newRevision)
    return this.requireProject(projectId)
  }

  /** 同步重跑排版 + 质检（UI 的「重新质检」按钮）。 */
  async validateNow(projectId: string): Promise<GzhQualityReport> {
    const project = this.requireProject(projectId)
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成', 'PROJECT_NOT_FOUND', 404)
    const html = renderArticleHtml({ theme: this.resolveThemeOf(revision.themeId), themeId: revision.themeId, blocks: revision.blocks, inlineImageTokens: true, title: revision.title, author: revision.author })
    const style = this.resolveStyleOf(project.config.styleId)
    const report = runQualityValidation({
      title: revision.title,
      blocks: revision.blocks,
      styleId: project.config.styleId,
      cjkWindow: { min: style.minCjk, max: style.maxCjk },
      themeHtml: html,
      imageCount: countImageBlocks(revision.blocks),
      ruleVersion: RULE_VERSION,
    })
    this.deps.repo.saveQualityReport(projectId, project.currentRevision, report)
    this.deps.repo.updateProject(projectId, {
      status: report.passed ? 'ready' : 'needs_attention',
      currentDetail: report.passed ? '重新质检通过' : '重新质检未通过，请处理问题',
      errorCode: report.passed ? null : 'QUALITY_BLOCKED',
      errorMessage: report.passed ? null : `${report.hardFails} 项质检未通过`,
    })
    return report
  }

  // ---------- 交付 ----------

  exportBundle(projectId: string): { id: string; fileName: string; relativePath: string; sizeBytes: number } {
    const project = this.requireProject(projectId)
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成，无法导出', 'PROJECT_NOT_FOUND', 404)
    const entries: Array<{ name: string; data: Uint8Array }> = []
    const encoder = new TextEncoder()

    entries.push({ name: 'article.md', data: encoder.encode(`# ${revision.title}\n\n${revision.digest ? `> ${revision.digest}\n\n` : ''}${blocksToMarkdown(revision.blocks)}\n`) })
    const html = renderArticleHtml({
      theme: this.resolveThemeOf(revision.themeId),
      themeId: revision.themeId,
      blocks: revision.blocks,
      assetUrl: (assetId) => this.assetToDataUrl(assetId) ?? '',
      title: revision.title,
      author: revision.author,
    })
    entries.push({ name: 'article.html', data: encoder.encode(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(revision.title)}</title></head><body style="max-width:720px;margin:0 auto;padding:16px;">${html}</body></html>`) })

    let imageIndex = 0
    for (const block of revision.blocks) {
      if (block.kind !== 'img' || !block.assetId) continue
      const asset = this.deps.assets.getById(block.assetId)
      if (!asset) continue
      try {
        const bytes = readFileSync(this.deps.assets.resolveAbsolutePath(asset))
        const ext = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : 'png'
        imageIndex += 1
        entries.push({ name: `images/${String(imageIndex).padStart(2, '0')}-${sanitizeFilePart(asset.name || block.alt || 'image')}.${ext}`, data: bytes })
      } catch {
        // 文件缺失时跳过，质检会提示
      }
    }
    const report = this.deps.repo.getQualityReport(projectId, project.currentRevision)
    if (report) entries.push({ name: '质检报告.json', data: encoder.encode(JSON.stringify(report, null, 2)) })

    const result = this.deps.exports.exportZip(`gzh-${project.title}`, entries)
    return { id: result.id, fileName: result.fileName, relativePath: result.relativePath, sizeBytes: result.sizeBytes }
  }

  /** 同步到微信公众号草稿箱（独立显式动作，绝不自动群发）。 */
  async syncWechatDraft(projectId: string): Promise<{ mediaId: string; imageCount: number }> {
    const project = this.requireProject(projectId)
    if (project.status === 'cancelled' || project.status === 'failed') {
      throw new GzhError('项目已取消或失败，不能同步草稿', 'PUBLISH_UNCERTAIN', 409)
    }
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成，无法同步草稿', 'PROJECT_NOT_FOUND', 404)

    const coverAsset = project.coverAssetId ? this.deps.assets.getById(project.coverAssetId) : null
    if (!coverAsset || coverAsset.kind !== 'image') {
      throw new GzhError('缺少公众号封面，请先在项目设置里生成或指定封面', 'PUBLISH_UNCERTAIN', 400)
    }
    const coverDataUrl = await this.visuals.convertAssetToJpegDataUrl(coverAsset)

    const assetIds = inlineImageAssetIds({ themeId: revision.themeId, blocks: revision.blocks })
    const inlineImages = assetIds.map((assetId) => {
      const dataUrl = this.assetToDataUrl(assetId)
      if (!dataUrl) throw new GzhError('正文存在缺失的配图素材，请重新生成配图后再同步', 'PUBLISH_UNCERTAIN', 409)
      return { dataUrl }
    })
    const contentHtml = renderArticleHtml({ theme: this.resolveThemeOf(revision.themeId), themeId: revision.themeId, blocks: revision.blocks, inlineImageTokens: true, title: revision.title, author: revision.author })
    const result = await this.deps.wechat.createArticleDraft({
      title: revision.title,
      author: revision.author,
      digest: revision.digest,
      contentHtml,
      inlineImages,
      coverDataUrl,
    })
    this.deps.repo.recordWechatSync(projectId, revision.revision, result.mediaId, revision.title)
    this.deps.repo.updateProject(projectId, { currentDetail: '已同步到公众号草稿箱' })
    return { mediaId: result.mediaId, imageCount: result.imageCount }
  }

  // ---------- 读取 ----------

  listProjects(query = '', status?: GzhProjectStatus | 'active', limit = 50, offset = 0): GzhProjectRecord[] {
    return this.deps.repo.listProjects(query, status, limit, offset)
  }

  archiveProject(projectId: string, archived: boolean): boolean {
    return this.deps.repo.archiveProject(projectId, archived)
  }

  /** 删除项目：先取消排队/运行中的节点任务，再软删除记录。 */
  deleteProject(projectId: string): boolean {
    const project = this.deps.repo.getProject(projectId)
    if (!project) return false
    for (const step of this.deps.repo.listSteps(projectId)) {
      if ((step.status === 'queued' || step.status === 'running') && step.taskId) {
        this.deps.queue.cancel(step.taskId)
      }
    }
    return this.deps.repo.deleteProject(projectId)
  }

  /** 客户端能力探测（文字/生图后端就绪状态、风格/主题清单、最近一次偏好）。 */
  /** P1：热点选题候选（aihot + tophub 统一来源，降级与近期同类提示）。 */
  async hotTopics(input: { category?: string; window?: string; limit?: number }): Promise<HotTopicResult> {
    const recent = this.deps.repo
      .listProjects('', undefined, 50, 0)
      .filter((project) => {
        const at = Date.parse(project.updatedAt ?? '')
        return Number.isFinite(at) && at >= Date.now() - 30 * 24 * 3600 * 1000
      })
      .map((project) => `${project.title} ${project.config.topic}`.trim())
    return fetchHotTopics({
      category: input.category || undefined,
      window: (['2h', '24h', '7d'] as const).includes(input.window as never) ? (input.window as HotTopicWindow) : undefined,
      limit: input.limit,
      recentTitles: recent,
    })
  }

  // ---------- P1.2 自定义风格 ----------

  listCustomStyles(): GzhCustomStyle[] {
    return this.deps.repo.listCustomStyles()
  }

  /** 从获授权文章抽取风格摘要并保存（一次 LLM 调用，不保存原文）。 */
  async importCustomStyle(input: { articleText: string; textBackendId?: string }, signal?: AbortSignal): Promise<GzhCustomStyle> {
    const checked = validateStyleArticle(input?.articleText)
    if (!checked.ok || !checked.articleText) throw new GzhError(checked.error ?? '文章内容无效', 'PLAN_INVALID', 400)
    const style = await extractStyleProfile(this.deps, checked.articleText, input.textBackendId, signal)
    this.deps.repo.upsertCustomStyle(style)
    return style
  }

  deleteCustomStyle(id: string): boolean {
    return this.deps.repo.deleteCustomStyle(id)
  }

  exportCustomStyle(id: string): GzhCustomStyle | null {
    return this.deps.repo.getCustomStyle(id)
  }

  // ---------- P1.3 排版主题（JSON token 导入 / 授权参考页提取 / 实时预览） ----------

  /** 全部主题：内置三套 + 自定义（自定义附 isCustom 标记，名尾不加后缀由 UI 区分）。 */
  listThemes(): GzhThemeInfo[] {
    return [
      ...GZH_BUILTIN_THEME_IDS.map((id) => ({
        id,
        name: GZH_THEME_NAMES[id],
        tokens: {
          textColor: GZH_THEMES[id].textColor,
          headingColor: GZH_THEMES[id].headingColor,
          accent: GZH_THEMES[id].accent,
          cardBg: GZH_THEMES[id].cardBg,
          bodySize: GZH_THEMES[id].bodySize,
          lineHeight: GZH_THEMES[id].lineHeight,
        },
      })),
      ...this.deps.repo.listCustomThemes().map((theme) => ({
        id: theme.id,
        name: theme.name,
        isCustom: true,
        tokens: mergeThemeTokens(theme.tokens),
      })),
    ]
  }

  private saveCustomTheme(name: string, tokens: GzhThemeTokens): GzhCustomTheme {
    const now = new Date().toISOString()
    const theme: GzhCustomTheme = { id: `custom:${randomUUID()}`, name, tokens, createdAt: now, updatedAt: now }
    this.deps.repo.upsertCustomTheme(theme)
    return theme
  }

  /** 从 JSON token 导入自定义主题（严格白名单校验，未知字段拒绝）。 */
  importThemeJson(input: { name?: string; tokens: unknown }): GzhCustomTheme {
    const nameChecked = validateGzhThemeName(input?.name)
    if (!nameChecked.ok) throw new GzhError(nameChecked.error ?? '主题名称无效', 'PLAN_INVALID', 400)
    const checked = validateGzhThemeTokens(input?.tokens)
    if (!checked.ok || !checked.value) throw new GzhError(checked.error ?? '主题 token 无效', 'PLAN_INVALID', 400)
    return this.saveCustomTheme(nameChecked.value!, checked.value)
  }

  /** 从授权参考页面提取并保存主题（URL 抓取走 SSRF 防护；粘贴 HTML 直接解析，均不执行脚本）。 */
  async learnThemeFromPage(input: { name?: string; url?: string; html?: string }, signal?: AbortSignal): Promise<{ theme: GzhCustomTheme; notes: string[] }> {
    const url = typeof input?.url === 'string' ? input.url.trim() : ''
    const pasted = typeof input?.html === 'string' ? input.html : ''
    if (url && pasted) throw new GzhError('页面地址与粘贴的 HTML 只能二选一', 'PLAN_INVALID', 400)
    if (!url && !pasted) throw new GzhError('请提供参考页面地址或粘贴页面 HTML', 'PLAN_INVALID', 400)
    const html = url ? await fetchPublicHtml(url, signal) : pasted.slice(0, THEME_HTML_PASTE_MAX_BYTES)
    const { tokens, notes } = extractThemeTokensFromHtml(html)
    const baseName = typeof input?.name === 'string' && input.name.trim() ? input.name.trim() : (themeNameFromPage(html) ?? '参考排版')
    const nameChecked = validateGzhThemeName(baseName)
    if (!nameChecked.ok) throw new GzhError(nameChecked.error ?? '主题名称无效', 'PLAN_INVALID', 400)
    const theme = this.saveCustomTheme(nameChecked.value!, tokens)
    return { theme, notes }
  }

  /** 实时预览：按已存主题 id 或草稿 token 渲染样例文章。 */
  previewTheme(input: { id?: string; tokens?: unknown }): { html: string; name: string; id: string } {
    const id = typeof input?.id === 'string' ? input.id : ''
    if (id) {
      if (!isThemeId(id)) throw new GzhError('不支持的排版主题', 'PLAN_INVALID', 400)
      const theme = this.resolveThemeOf(id)
      return { html: renderThemeSampleHtml(theme), name: theme.name, id: theme.id }
    }
    const checked = validateGzhThemeTokens(input?.tokens)
    if (!checked.ok || !checked.value) throw new GzhError(checked.error ?? '主题 token 无效', 'PLAN_INVALID', 400)
    const theme = themeFromTokens('custom:preview', '预览主题', checked.value)
    return { html: renderThemeSampleHtml(theme), name: '暂存预览', id: 'custom:preview' }
  }

  deleteCustomTheme(id: string): boolean {
    if (!isCustomThemeId(id)) throw new GzhError('内置主题不可删除', 'PLAN_INVALID', 400)
    return this.deps.repo.deleteCustomTheme(id)
  }

  /** 解析渲染主题：内置查表；自定义从仓库读，被删除时给可操作错误。 */
  resolveThemeOf(themeId: GzhThemeId): GzhRenderTheme {
    const builtin = GZH_THEMES[themeId]
    if (builtin) return builtin
    const custom = this.deps.repo.getCustomTheme(themeId)
    if (!custom) {
      throw new GzhError('所选排版主题已被删除，请在正文编辑的「排版主题」中重新选择并保存', 'PLAN_INVALID', 400)
    }
    return themeFromTokens(custom.id, custom.name, custom.tokens)
  }

  /** 解析风格定义：内置按表查；自定义从仓库读，被删除时给可操作错误。 */
  private resolveStyleOf(styleId: GzhStyleId): GzhStyleDefinition {
    if (!isCustomStyleId(styleId)) return styleDefinitionOf(styleId)
    const profile = this.deps.repo.getCustomStyle(styleId)
    if (!profile) {
      throw new GzhError('所选自定义风格已被删除，请在创建界面重新选择风格后新建项目', 'PLAN_INVALID', 400)
    }
    return customStyleDefinitionOf(profile)
  }

  capabilities(): GzhCapabilities {
    let resolution: ReturnType<typeof resolveGzhTextBackend> | null = null
    try {
      resolution = resolveGzhTextBackend(this.deps)
    } catch {
      resolution = null
    }
    return {
      textOk: Boolean(resolution),
      textMode: resolution?.mode ?? null,
      textModel: resolution?.model ?? '',
      imageBackends: GzhVisualService.describeBackends(this.deps.settings.listBackends()),
      styles: [
        ...STYLE_DEFINITIONS.map((style) => ({
          id: style.id, name: style.name, description: style.description,
          minCjk: style.minCjk, maxCjk: style.maxCjk,
        })),
        ...this.deps.repo.listCustomStyles().map((style) => ({
          id: style.id, name: `${style.name}（自定义）`, description: style.description,
          minCjk: style.minCjk, maxCjk: style.maxCjk,
        })),
      ],
      themes: this.listThemes().map((theme) => ({ id: theme.id, name: theme.isCustom ? `${theme.name}（自定义）` : theme.name, isCustom: theme.isCustom, tokens: theme.tokens })),
      prefs: this.deps.repo.listProjects('', undefined, 1, 0)[0]?.config ?? null,
    }
  }

  getDetail(projectId: string): GzhProjectDetail | null {
    const project = this.deps.repo.getProject(projectId)
    if (!project) return null
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    const outlineStep = this.latestSucceededStep(projectId, 'outline', project.currentRevision)
      ?? this.latestSucceededStepAnyRevision(projectId, 'outline')
    const topicStep = this.latestSucceededStep(projectId, 'topic', project.currentRevision)
      ?? this.latestSucceededStepAnyRevision(projectId, 'topic')
    let renderedHtml: string | null = null
    if (revision) {
      try {
        renderedHtml = renderArticleHtml({
          theme: this.resolveThemeOf(revision.themeId),
          themeId: revision.themeId,
          blocks: revision.blocks,
          assetUrl: (assetId) => `/api/paipiange.asset?id=${encodeURIComponent(assetId)}`,
          title: revision.title,
          author: revision.author,
        })
      } catch (cause) {
        // 自定义主题被删除时预览退化为空，状态区给出可操作错误
        if (!(cause instanceof GzhError)) throw cause
      }
    }
    return {
      ...project,
      sources: this.deps.repo.listSources(projectId),
      facts: this.deps.repo.listFacts(projectId),
      outline: outlineFromOutput(outlineStep),
      titleCandidates: titlesFromOutput(topicStep),
      steps: this.deps.repo.listSteps(projectId),
      article: revision,
      quality: this.deps.repo.getQualityReport(projectId, project.currentRevision),
      wechatSyncs: this.deps.repo.listWechatSyncs(projectId),
      renderedHtml,
    }
  }

  // ---------- 队列执行（'gzh' 任务处理器） ----------

  async executeTask(task: TaskRecord, context: QueueExecutionContext): Promise<Record<string, unknown>> {
    const payload: unknown = task.queuePayload
    if (!isGzhTaskPayload(payload)) throw new QueueTaskError('公众号任务载荷无效', 'PAYLOAD_INVALID', false)
    const { projectId, step, inputRevision } = payload
    const project = this.deps.repo.getProject(projectId)
    if (!project || project.status === 'cancelled') throw new QueueTaskError('项目已删除或取消', 'CANCELLED', false)
    const row = this.deps.repo.getStep(projectId, step, inputRevision)
    if (!row || row.status === 'stale') return { skipped: 'stale' }
    if (project.status !== 'generating') return { skipped: project.status }

    this.deps.repo.updateStep(projectId, step, inputRevision, { status: 'running', taskId: task.id })
    const report = (detail: string) => {
      this.deps.repo.updateProject(projectId, { currentStep: step, currentDetail: detail })
      context.updateProgress({ detail })
    }
    report(`正在${GZH_STEP_LABELS[step]}…`)
    try {
      const result = await this.runStep(project, step, inputRevision, context.signal, report)
      const status = result.skipped ? 'skipped' : 'succeeded'
      this.deps.repo.updateStep(projectId, step, inputRevision, { status, output: result })
      const fresh = this.deps.repo.getProject(projectId)
      if (fresh && fresh.status === 'generating') {
        if (step === 'outline' && fresh.config.reviewMode === 'manual') {
          this.deps.repo.updateProject(projectId, { status: 'awaiting_review', currentStep: 'outline', currentDetail: '大纲已生成，请确认后继续' })
        } else {
          this.scheduleNext(fresh)
        }
      }
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = error instanceof GzhError ? error.code : error instanceof QueueTaskError ? error.code : 'generation'
      this.deps.repo.updateStep(projectId, step, inputRevision, { status: 'failed', errorCode: code, errorMessage: message })
      report(`${GZH_STEP_LABELS[step]}失败：${message}`)
      const fresh = this.deps.repo.getProject(projectId)
      if (fresh?.status === 'generating') {
        if (BLOCKING_STEPS.has(step)) {
          this.deps.repo.updateProject(projectId, { status: 'needs_attention', currentStep: step, errorCode: code, errorMessage: message })
        } else {
          this.scheduleNext(fresh)
        }
      }
      const retryable = error instanceof QueueTaskError
        ? error.retryable
        : error instanceof GzhError
          ? ['RATE_LIMITED', 'MODEL_NOT_CONFIGURED'].includes(error.code) || error.status >= 500
          : true
      throw new QueueTaskError(message, code, retryable)
    }
  }

  private async runStep(
    project: GzhProjectRecord,
    step: GzhStep,
    inputRevision: number,
    signal: AbortSignal,
    report: (detail: string) => void,
  ): Promise<Record<string, unknown>> {
    const { repo } = this.deps
    const config = project.config
    const style = this.resolveStyleOf(config.styleId)
    const backend = () => resolveGzhTextBackend(this.deps, config.textBackendId, config.textModel)

    switch (step) {
      case 'research': {
        const sources = repo.listSources(project.id)
        if (sources.length === 0) return { skipped: '未提供参考链接', sourceCount: 0, retrievedCount: 0 }
        let ok = 0
        for (const source of sources) {
          try {
            const page = await fetchSourcePage(source.url, { signal })
            repo.updateSource(source.id, {
              status: 'retrieved', title: page.title, siteName: page.siteName, excerpt: page.excerpt,
              publishedAt: page.publishedAt, license: page.license,
              retrievedAt: new Date().toISOString(), error: null,
            })
            ok += 1
            report(`已抓取 ${ok}/${sources.length} 个来源`)
          } catch (cause) {
            repo.updateSource(source.id, {
              status: 'failed', error: cause instanceof Error ? cause.message : String(cause),
              retrievedAt: new Date().toISOString(),
            })
          }
        }
        if (ok === 0) throw new GzhError('所有参考链接都抓取失败，请更换链接或直接在主题框粘贴素材', 'SOURCE_UNAVAILABLE', 502)
        return { sourceCount: sources.length, retrievedCount: ok, sources: repo.listSources(project.id) }
      }
      case 'topic': {
        const sources = repo.listSources(project.id).filter((source) => source.status === 'retrieved')
        const prompt = buildTopicPrompt({
          topic: config.topic, sources, style, mode: config.mode, extraRequirement: config.extraRequirement,
        })
        let parsed = parseTopicResult(await runGzhTextPrompt(this.deps, backend(), { system: SAFETY_SYSTEM, user: prompt }, signal))
        if (!parsed) parsed = parseTopicResult(await runGzhTextPrompt(this.deps, backend(), { system: SAFETY_SYSTEM, user: prompt }, signal))
        if (!parsed) throw new GzhError('选题结果无法解析为有效内容，请重试', 'QUALITY_BLOCKED', 502)
        const titles = parsed.titles.map((candidate) => ({ ...candidate, score: scoreTitle4Dim(candidate.title).score }))
        const best = [...titles].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0]
        const output: TopicStepOutput = { topic: parsed.topic, angle: parsed.angle, titles, chosenTitle: best.title }
        return output as unknown as Record<string, unknown>
      }
      case 'outline': {
        const topicStep = this.latestSucceededStep(project.id, 'topic', inputRevision)
        const topicOut = topicStep?.output as unknown as TopicStepOutput | undefined
        const chosenTitle = project.title.trim() || topicOut?.chosenTitle || '未命名文章'
        const sources = repo.listSources(project.id).filter((source) => source.status === 'retrieved')
        const prompt = buildOutlinePrompt({
          topic: topicOut?.topic ?? config.topic, angle: topicOut?.angle ?? '',
          chosenTitle, sources, topicText: config.topic, style, mode: config.mode,
          generateImages: config.generateImages, imageCount: config.imageCount,
          extraRequirement: config.extraRequirement,
        })
        let outline = parseOutlineResult(await runGzhTextPrompt(this.deps, backend(), { system: SAFETY_SYSTEM, user: prompt }, signal))
        if (!outline) outline = parseOutlineResult(await runGzhTextPrompt(this.deps, backend(), { system: SAFETY_SYSTEM, user: prompt }, signal))
        if (!outline) throw new GzhError('大纲结果无法解析为有效内容，请重试', 'QUALITY_BLOCKED', 502)
        repo.replaceFacts(project.id, outline.facts)
        repo.updateProject(project.id, { title: chosenTitle })
        return { outline: outline as unknown as Record<string, unknown> }
      }
      case 'write': {
        const outline = outlineFromOutput(this.latestSucceededStep(project.id, 'outline', inputRevision))
        if (!outline) throw new GzhError('大纲尚未生成，无法撰写正文', 'PLAN_INVALID', 409)
        const sources = repo.listSources(project.id).filter((source) => source.status === 'retrieved')
        const prompt = buildWritePrompt({
          title: project.title, outline, sources, style, mode: config.mode, extraRequirement: config.extraRequirement,
        })
        const raw = await runGzhTextPrompt(this.deps, backend(), { system: SAFETY_SYSTEM, user: prompt }, signal)
        const markdown = cleanMarkdown(raw)
        const blocks = markdownToBlocks(markdown)
        const cjk = countCjk(blocksToPlainText(blocks))
        if (blocks.length < 3 || cjk < Math.max(80, Math.floor(style.minCjk * 0.3))) {
          throw new GzhError('正文生成结果过短或为空，已阻断（避免发布空文）', 'QUALITY_BLOCKED', 502)
        }
        repo.upsertRevision(project.id, inputRevision, {
          title: project.title, digest: outline.summary, author: '拍片哥',
          markdown, blocks, themeId: config.themeId ?? defaultThemeForStyle(config.styleId),
          ruleVersion: RULE_VERSION, humanized: false, wordCount: cjk,
        })
        repo.updateProject(project.id, { wordCount: cjk })
        return { wordCount: cjk, blockCount: blocks.length }
      }
      case 'humanize': {
        const revision = repo.getRevision(project.id, inputRevision)
        if (!revision) throw new GzhError('正文版本不存在', 'PLAN_INVALID', 409)
        const facts = repo.listFacts(project.id)
        const prompt = buildHumanizePrompt({ title: revision.title, markdown: revision.markdown, style, facts })
        const raw = await runGzhTextPrompt(this.deps, backend(), { system: SAFETY_SYSTEM, user: prompt }, signal)
        const markdown = cleanMarkdown(raw)
        const blocks = markdownToBlocks(markdown)
        const cjk = countCjk(blocksToPlainText(blocks))
        if (blocks.length >= 3 && cjk >= Math.floor(revision.wordCount * 0.5) && cjk <= Math.ceil(revision.wordCount * 1.5)) {
          repo.upsertRevision(project.id, inputRevision, { ...revision, markdown, blocks, humanized: true, wordCount: cjk })
          return { humanized: true, wordCount: cjk, keptOriginal: false }
        }
        return { humanized: false, wordCount: revision.wordCount, keptOriginal: true, note: '润色结果与原稿差异过大，保留初稿' }
      }
      case 'visuals': {
        if (!config.generateImages) return { skipped: '未开启配图生成' }
        const outline = outlineFromOutput(this.latestSucceededStep(project.id, 'outline', inputRevision))
        const figures = outline?.sections.filter((section) => section.figure).slice(0, config.imageCount) ?? []
        if (figures.length === 0) return { skipped: '大纲未规划配图' }
        const generated: Array<{ sectionId: string; assetId: string }> = []
        let failed = 0
        for (const section of figures) {
          const figure = section.figure!
          try {
            const asset = await this.visuals.generateFigure({
              prompt: figure.prompt,
              negativePrompt: '文字乱码, 水印, logo, 低分辨率, 变形',
              width: 1024,
              height: 576,
              backendId: config.imageBackendId,
              model: config.imageModel,
              name: `配图-${section.title}`,
              signal,
            })
            generated.push({ sectionId: section.id, assetId: asset.id })
            report(`配图 ${generated.length}/${figures.length}`)
          } catch {
            failed += 1
          }
        }
        if (generated.length === 0) throw new GzhError('配图全部生成失败，请检查生图后端配置', 'IMAGE_FAILED', 502)
        if (config.coverMode === 'generate') {
          try {
            const cover = await this.visuals.generateCover({
              prompt: `公众号封面插画：${outline?.topic ?? project.title}。居中构图、干净背景、无文字水印。`,
              backendId: config.imageBackendId,
              model: config.imageModel,
              signal,
            })
            repo.updateProject(project.id, { coverAssetId: cover.id })
          } catch {
            // 封面失败不阻塞正文，finalize 阶段兜底
          }
        } else if (config.coverMode === 'first-image') {
          repo.updateProject(project.id, { coverAssetId: generated[0].assetId })
        }
        const output: VisualsStepOutput = { generated: generated.length, failed, figures: generated }
        return output as unknown as Record<string, unknown>
      }
      case 'render': {
        const revision = repo.getRevision(project.id, inputRevision)
        if (!revision) throw new GzhError('正文版本不存在', 'PLAN_INVALID', 409)
        let blocks = revision.blocks
        const visualsStep = this.latestSucceededStep(project.id, 'visuals', inputRevision)
        const figuresRaw = Array.isArray(visualsStep?.output?.figures)
          ? visualsStep.output.figures as unknown as Array<{ sectionId: string; assetId: string }>
          : this.visualsOutputOfAnyRevision(project.id)
        const figures = figuresRaw ?? []
        if (figures.length > 0) {
          const outline = outlineFromOutput(this.latestSucceededStep(project.id, 'outline', inputRevision))
          blocks = attachFiguresToBlocks(blocks, figures, outline)
          if (blocks !== revision.blocks) {
            repo.upsertRevision(project.id, inputRevision, { ...revision, blocks })
          }
        }
        const html = renderArticleHtml({
          theme: this.resolveThemeOf(revision.themeId),
          themeId: revision.themeId, blocks, inlineImageTokens: true, title: revision.title, author: revision.author,
        })
        return { html, wordCount: revision.wordCount, blockCount: blocks.length, themeId: revision.themeId }
      }
      case 'validate': {
        const revision = repo.getRevision(project.id, inputRevision)
        if (!revision) throw new GzhError('正文版本不存在', 'PLAN_INVALID', 409)
        const renderStep = this.latestSucceededStep(project.id, 'render', inputRevision)
        const themeHtml = typeof renderStep?.output?.html === 'string' ? renderStep.output.html : undefined
        const report = runQualityValidation({
          title: revision.title, blocks: revision.blocks, styleId: config.styleId,
          cjkWindow: { min: style.minCjk, max: style.maxCjk },
          themeHtml, imageCount: countImageBlocks(revision.blocks), ruleVersion: RULE_VERSION,
        })
        repo.saveQualityReport(project.id, inputRevision, report)
        return { passed: report.passed, hardFails: report.hardFails, warnings: report.warnings, checkCount: report.checks.length }
      }
      case 'finalize': {
        const revision = repo.getRevision(project.id, inputRevision)
        if (!revision) throw new GzhError('正文版本不存在', 'PLAN_INVALID', 409)
        const report = repo.getQualityReport(project.id, inputRevision)
        if (!report) throw new GzhError('质检报告缺失，请先重新质检', 'PLAN_INVALID', 409)
        if (!project.coverAssetId && config.coverMode === 'first-image') {
          const firstImage = revision.blocks.find((block) => block.kind === 'img' && block.assetId)
          if (firstImage?.assetId) repo.updateProject(project.id, { coverAssetId: firstImage.assetId })
        }
        const fresh = repo.getProject(project.id)
        repo.updateProject(project.id, {
          status: report.passed ? 'ready' : 'needs_attention',
          currentStep: null,
          currentDetail: report.passed ? '已完成定稿' : `已完成但 ${report.hardFails} 项质检未通过，请处理`,
          errorCode: report.passed ? null : 'QUALITY_BLOCKED',
          errorMessage: report.passed ? null : `${report.hardFails} 项质检未通过`,
        })
        return { ready: report.passed, passed: report.passed, coverAssetId: fresh?.coverAssetId ?? null }
      }
      default:
        throw new QueueTaskError(`未知流水线节点: ${step}`, 'PAYLOAD_INVALID', false)
    }
  }

  // ---------- 调度 ----------

  /**
   * 崩溃/重启兜底：扫描 generating 项目，若当前版本没有任何排队/运行中的
   * 节点且存在待执行节点，则补调度。由 onTaskChange 与启动时调用。
   */
  reconcile(): void {
    const projects = this.deps.repo.listProjects('', 'active', 200)
    for (const project of projects) {
      if (project.status !== 'generating') continue
      const steps = this.deps.repo.listSteps(project.id).filter((row) => row.inputRevision === project.currentRevision)
      if (steps.some((row) => row.status === 'queued' || row.status === 'running')) continue
      this.scheduleNext(project)
    }
  }

  /** 计算并调度下一节点；已排队/运行中则直接返回（幂等）。 */
  private scheduleNext(project: GzhProjectRecord): void {
    if (project.status !== 'generating') return
    const revision = project.currentRevision
    const steps = this.deps.repo.listSteps(project.id).filter((row) => row.inputRevision === revision)
    if (steps.some((row) => row.status === 'queued' || row.status === 'running')) return
    for (const step of GZH_STEPS) {
      const row = steps.find((candidate) => candidate.step === step)
      if (!row) {
        this.enqueueStep(project.id, step, revision)
        return
      }
      if (row.status === 'succeeded' || row.status === 'skipped' || row.status === 'stale') continue
      if (row.status === 'failed' || row.status === 'cancelled') {
        if (BLOCKING_STEPS.has(step)) {
          this.deps.repo.updateProject(project.id, {
            status: 'needs_attention', currentStep: step,
            errorCode: row.errorCode ?? 'STEP_FAILED', errorMessage: row.errorMessage ?? `${GZH_STEP_LABELS[step]}失败`,
          })
        } else {
          const next = NEXT_STEP[step]
          if (next) this.enqueueStep(project.id, next, revision)
        }
        return
      }
      return
    }
  }

  private enqueueStep(projectId: string, step: GzhStep, revision: number): void {
    const row = this.deps.repo.ensureStep(projectId, step, revision, 'queued')
    const task = this.deps.tasks.enqueue({
      kind: 'gzh',
      clientRequestId: `gzh-${projectId}-${step}-r${revision}-a${row.attempt}`,
      input: { projectId, step, revision },
      queuePayload: { mode: 'gzh-step', projectId, step, inputRevision: revision },
      maxAttempts: 2,
    })
    this.deps.repo.updateStep(projectId, step, revision, { taskId: task.id, status: 'queued' })
    this.deps.queue.notify()
  }

  // ---------- 辅助 ----------

  private requireProject(projectId: string): GzhProjectRecord {
    const project = this.deps.repo.getProject(projectId)
    if (!project) throw new GzhError('项目不存在或已删除', 'PROJECT_NOT_FOUND', 404)
    return project
  }

  private findFailedStep(projectId: string, revision: number): GzhStep | null {
    const steps = this.deps.repo.listSteps(projectId).filter((row) => row.inputRevision === revision)
    for (const step of GZH_STEPS) {
      const row = steps.find((candidate) => candidate.step === step)
      if (row && (row.status === 'failed' || row.status === 'cancelled')) return step
    }
    return null
  }

  private latestSucceededStep(projectId: string, step: GzhStep, revision: number) {
    return this.deps.repo.getStep(projectId, step, revision)
  }

  private latestSucceededStepAnyRevision(projectId: string, step: GzhStep) {
    const rows = this.deps.repo.listSteps(projectId).filter((row) => row.step === step && row.status === 'succeeded')
    return rows.sort((a, b) => b.inputRevision - a.inputRevision)[0] ?? null
  }

  private visualsOutputOfAnyRevision(projectId: string): Array<{ sectionId: string; assetId: string }> | null {
    const rows = this.deps.repo.listSteps(projectId)
      .filter((row) => row.step === 'visuals' && row.status === 'succeeded')
      .sort((a, b) => b.inputRevision - a.inputRevision)
    for (const row of rows) {
      const figures = stepOutputOf<Array<{ sectionId: string; assetId: string }>>(row, 'figures')
      if (Array.isArray(figures) && figures.length > 0) return figures
    }
    return null
  }

  private assetToDataUrl(assetId: string): string | null {
    const asset = this.deps.assets.getById(assetId)
    if (!asset || asset.kind !== 'image' || asset.deletedAt) return null
    try {
      return `data:${asset.mimeType};base64,${readFileSync(this.deps.assets.resolveAbsolutePath(asset)).toString('base64')}`
    } catch {
      return null
    }
  }
}

/** 把配图素材挂到对应小节标题之后的第一个段落处（大纲小节的 figure 落位）。 */
function attachFiguresToBlocks(
  blocks: ArticleBlock[],
  figures: Array<{ sectionId: string; assetId: string }>,
  outline: GzhOutline | null,
): ArticleBlock[] {
  const bySectionTitle = new Map<string, { assetId: string; alt: string }>()
  for (const figure of figures) {
    const section = outline?.sections.find((candidate) => candidate.id === figure.sectionId)
    bySectionTitle.set((section?.title ?? '').trim(), { assetId: figure.assetId, alt: section?.figure?.alt ?? '' })
  }
  const out: ArticleBlock[] = []
  let inserted = new Set<string>()
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]
    out.push(block)
    if (block.kind !== 'h2') continue
    const match = bySectionTitle.get((block.text ?? '').trim())
    if (!match || inserted.has(match.assetId)) continue
    // 已有该小节的配图块则跳过
    let cursor = index + 1
    let hasImage = false
    for (; cursor < blocks.length; cursor += 1) {
      if (blocks[cursor].kind === 'h2') break
      if (blocks[cursor].kind === 'img') { hasImage = true; break }
    }
    if (hasImage) continue
    let anchor = index + 1
    while (anchor < blocks.length && blocks[anchor].kind !== 'h2' && blocks[anchor].kind !== 'p') anchor += 1
    if (anchor >= blocks.length || blocks[anchor].kind !== 'p') anchor = index + 1
    out.push({ id: `fig-${randomUUID().slice(0, 8)}`, kind: 'img', assetId: match.assetId, alt: match.alt })
    inserted.add(match.assetId)
  }
  // 没匹配到小节的配图挂到文末
  for (const figure of figures) {
    if (!inserted.has(figure.assetId)) {
      const section = outline?.sections.find((candidate) => candidate.id === figure.sectionId)
      out.push({ id: `fig-${randomUUID().slice(0, 8)}`, kind: 'img', assetId: figure.assetId, alt: section?.figure?.alt ?? '' })
      inserted.add(figure.assetId)
    }
  }
  return out
}

function cleanMarkdown(raw: string): string {
  return raw.trim()
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim()
}

function sanitizeFilePart(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'image'
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
