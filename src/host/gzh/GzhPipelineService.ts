import { readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import type {
  ArticleBlock,
  GzhAccountInsightRecord,
  GzhArticleVersion,
  GzhBrowserReadonlyAuth,
  GzhCapabilities,
  GzhCompareStylesInput,
  GzhCompareStylesResult,
  GzhCreateInput,
  GzhCustomStyle,
  GzhCustomTheme,
  GzhInsightLesson,
  GzhInsightSource,
  GzhOutline,
  GzhProjectDetail,
  GzhProjectRecord,
  GzhProjectStatus,
  GzhQualityReport,
  GzhResolvedStyleOptions,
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
  GzhStyleId,
  GzhStylePublicInfo,
  GzhThemeId,
  GzhThemeInfo,
  GzhThemeTokens,
  GzhTitleCandidate,
} from '../../shared/gzh/types'
import { GZH_STEPS, GZH_STEP_LABELS, GZH_THEME_NAMES, defaultThemeForStyle } from '../../shared/gzh/types'
import { GZH_BUILTIN_THEME_IDS, isCustomStyleId, isCustomThemeId, isKnownStyleId, isThemeId, validateGzhArticlePatch, validateGzhCreateInput, validateGzhThemeName, validateGzhThemeTokens } from '../../shared/gzh/validation'
import { QueueTaskError, type GenerationQueue, type QueueExecutionContext } from '../queue/GenerationQueue'
import type { TaskRecord, TaskRepository } from '../storage/taskRepository'
import type { CreationRepository } from '../storage/creationRepository'
import type { AssetRepository } from '../storage/assetRepository'
import { isPrivateAsset } from '../storage/assetRepository'
import { detectImageMimeFromMagic } from '../comicgen/StyleValidator'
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
import { GZH_STICKER_HEIGHT, GZH_STICKER_WIDTH, renderStickerCardSvg } from '../../shared/gzh/stickerCard'
import { buildStickerCaptionText, buildStickerCardPrompt, buildStickerCardsFromArticle, buildStickerPreviewHtml, validateStickerCards } from './StickerPackService'
import { GZH_REWRITE_PLATFORMS, buildRewritePrompt, computeMechanicalSimilarity, isRewritePlatform, parseRewriteOutput } from './RewriteService'
import { computeBreakoutMetrics, defaultBrowserReadonlyAuth, deriveInsightNotes, normalizeBrowserReadonlyAuth, type RawArticleMetricInput } from './InsightsService'
import { GZH_SCHEDULER_NOTICE, computeNextRunAt, detectDefaultTimezone, getZonedClock, validateScheduleCreateInput } from './ScheduleEngine'
import {
  getDualStylePreset,
  isDualStyleId,
  listPublicStylePresets,
  readUpstreamStyleMeta,
  resolveDualStyleOptions,
  type UpstreamStyleMeta,
} from './styles/StyleRegistry'
import {
  DUAL_STYLE_SYSTEM_PROMPT,
  buildDualOutlinePrompt,
  buildDualReviewPrompt,
  buildDualRevisePrompt,
  buildDualTopicPrompt,
  buildDualWritePrompt,
} from './styles/StylePromptBuilder'
import { runDualStyleValidation } from './styles/StyleValidator'

const MAX_AUTO_REVISE_ROUNDS = 2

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
  creations?: CreationRepository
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
  private scheduleTimer: ReturnType<typeof setInterval> | null = null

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
    let styleVersion = config.styleVersion
    let ruleDigest = config.ruleDigest
    let lengthMode = config.lengthMode
    let evidenceMode = config.evidenceMode
    let archetype = config.archetype
    let imageCount = config.imageCount
    if (isDualStyleId(config.styleId)) {
      const resolved = resolveDualStyleOptions(config)
      styleVersion = resolved.styleVersion
      ruleDigest = resolved.ruleDigest
      lengthMode = resolved.lengthMode
      evidenceMode = resolved.evidenceMode
      archetype = resolved.archetype
      if (input.imageCount === undefined) imageCount = resolved.recommendedImages
    }
    const project = this.deps.repo.createProject({
      title: fallbackTitle,
      mode: config.mode,
      config: {
        topic: config.topic,
        sourceUrls: config.sourceUrls,
        mode: config.mode,
        styleId: config.styleId,
        generateImages: config.generateImages,
        imageCount,
        coverMode: config.coverMode,
        autoSyncWechatDraft: config.autoSyncWechatDraft !== false,
        extraRequirement: config.extraRequirement,
        reviewMode: config.reviewMode,
        textBackendId: config.textBackendId,
        textModel: config.textModel,
        imageBackendId: config.imageBackendId,
        imageModel: config.imageModel,
        themeId: config.themeId,
        lengthMode,
        customMinCjk: config.customMinCjk,
        customMaxCjk: config.customMaxCjk,
        evidenceMode,
        archetype,
        experience: config.experience,
        styleWeights: config.styleWeights,
        styleVersion,
        ruleDigest,
      },
    })
    if (config.sourceUrls.length > 0) this.deps.repo.addSourceUrls(project.id, config.sourceUrls)
    return project
  }

  /** 公开的写作风格预设清单（不含内部系统提示词与任何密钥）。 */
  listPublicStyles(): { styles: GzhStylePublicInfo[]; upstream: UpstreamStyleMeta | null } {
    return {
      styles: listPublicStylePresets(),
      upstream: readUpstreamStyleMeta(),
    }
  }

  /**
   * 切换写作风格并新建文章版本重写：
   * - 强校验风格 ID（未知直接 400，绝不静默回退）
   * - 乐观锁 expectedRevision（冲突返回 409）
   * - clientRequestId 幂等防重
   * - 保留旧版本正文、封面、排版主题与已同步草稿记录，新版本重新执行流水线并失效旧质检报告
   */
  restyleProject(projectId: string, input: GzhRestyleInput): GzhProjectRecord {
    const project = this.requireProject(projectId)
    const rawStyleId = typeof input?.styleId === 'string' ? input.styleId.trim() : ''
    if (!rawStyleId || !isKnownStyleId(rawStyleId)) {
      throw new GzhError(`不支持的写作风格「${rawStyleId || '空'}」`, 'PLAN_INVALID', 400)
    }
    const targetStyleId = (isCustomStyleId(rawStyleId) ? rawStyleId.toLowerCase() : rawStyleId) as GzhStyleId
    if (isCustomStyleId(targetStyleId) && !this.deps.repo.getCustomStyle(targetStyleId)) {
      throw new GzhError('所选自定义风格不存在或已删除', 'PLAN_INVALID', 400)
    }

    const clientReqId = typeof input.clientRequestId === 'string' && input.clientRequestId.trim()
      ? input.clientRequestId.trim().slice(0, 80)
      : null
    if (clientReqId) {
      const existingRev = this.deps.repo.findRevisionByClientRequestId(projectId, clientReqId)
      if (existingRev) return this.requireProject(projectId)
    }

    if (input.expectedRevision !== project.currentRevision) {
      throw new VersionConflictError('内容已被其他操作更新，请刷新后重试', input.expectedRevision, project.currentRevision)
    }
    if (project.status === 'generating') {
      throw new GzhError('项目正在生成中，请暂停或等待完成后再切换风格重写', 'PLAN_INVALID', 409)
    }

    const validatedOpts = validateGzhCreateInput({
      topic: project.config.topic || project.title || '重写',
      sourceUrls: project.config.sourceUrls,
      mode: project.config.mode,
      styleId: targetStyleId,
      generateImages: project.config.generateImages,
      imageCount: project.config.imageCount,
      coverMode: project.config.coverMode,
      autoSyncWechatDraft: project.config.autoSyncWechatDraft,
      extraRequirement: project.config.extraRequirement,
      reviewMode: project.config.reviewMode,
      themeId: project.config.themeId,
      lengthMode: input.lengthMode ?? project.config.lengthMode,
      customMinCjk: input.customMinCjk ?? project.config.customMinCjk,
      customMaxCjk: input.customMaxCjk ?? project.config.customMaxCjk,
      evidenceMode: input.evidenceMode ?? project.config.evidenceMode,
      archetype: input.archetype ?? project.config.archetype,
      experience: input.experience ?? project.config.experience,
      styleWeights: input.styleWeights ?? project.config.styleWeights,
    })
    if (!validatedOpts.ok || !validatedOpts.value) {
      throw new GzhError(validatedOpts.error ?? '风格参数无效', 'PLAN_INVALID', 400)
    }
    const nextValidated = validatedOpts.value
    let resolvedOptions: GzhResolvedStyleOptions | null = null
    let nextStyleVersion: string | undefined
    let nextRuleDigest: string | undefined
    if (isDualStyleId(targetStyleId)) {
      resolvedOptions = resolveDualStyleOptions({
        styleId: targetStyleId,
        lengthMode: nextValidated.lengthMode,
        customMinCjk: nextValidated.customMinCjk,
        customMaxCjk: nextValidated.customMaxCjk,
        evidenceMode: nextValidated.evidenceMode,
        archetype: nextValidated.archetype,
        experience: nextValidated.experience,
        styleWeights: nextValidated.styleWeights,
      })
      nextStyleVersion = resolvedOptions.styleVersion
      nextRuleDigest = resolvedOptions.ruleDigest
    }

    const nextConfig = {
      ...project.config,
      styleId: targetStyleId,
      lengthMode: resolvedOptions?.lengthMode ?? nextValidated.lengthMode,
      customMinCjk: nextValidated.customMinCjk,
      customMaxCjk: nextValidated.customMaxCjk,
      evidenceMode: resolvedOptions?.evidenceMode ?? nextValidated.evidenceMode,
      archetype: resolvedOptions?.archetype ?? nextValidated.archetype,
      experience: nextValidated.experience,
      styleWeights: nextValidated.styleWeights,
      styleVersion: nextStyleVersion,
      ruleDigest: nextRuleDigest,
    }

    const prevRev = this.deps.repo.getRevision(projectId, project.currentRevision)
    const newRevision = this.deps.repo.bumpRevision(projectId)
    this.deps.repo.updateProjectConfig(projectId, nextConfig)
    // 在新版本记录 clientRequestId 与目标风格快照，同时保留旧版本不动；主题沿用已有排版主题（与写作风格正交）
    if (prevRev) {
      this.deps.repo.upsertRevision(projectId, newRevision, {
        title: prevRev.title,
        digest: prevRev.digest,
        author: prevRev.author,
        markdown: prevRev.markdown,
        blocks: prevRev.blocks,
        themeId: prevRev.themeId,
        ruleVersion: nextStyleVersion ? `${targetStyleId}@${nextStyleVersion}` : RULE_VERSION,
        humanized: false,
        wordCount: prevRev.wordCount,
        styleId: targetStyleId,
        styleVersion: nextStyleVersion ?? null,
        ruleDigest: nextRuleDigest ?? null,
        resolvedOptions,
        clientRequestId: clientReqId,
      })
    } else if (clientReqId) {
      this.deps.repo.upsertRevision(projectId, newRevision, {
        title: project.title || '待重写',
        digest: '',
        author: '拍片哥',
        markdown: '',
        blocks: [],
        themeId: project.config.themeId ?? defaultThemeForStyle(targetStyleId),
        ruleVersion: nextStyleVersion ? `${targetStyleId}@${nextStyleVersion}` : RULE_VERSION,
        humanized: false,
        wordCount: 0,
        styleId: targetStyleId,
        styleVersion: nextStyleVersion ?? null,
        ruleDigest: nextRuleDigest ?? null,
        resolvedOptions,
        clientRequestId: clientReqId,
      })
    }

    this.deps.repo.stalePendingSteps(projectId, newRevision)
    const sources = this.deps.repo.listSources(projectId)
    const hasRetrievedOrNoSources = sources.length === 0 || sources.some((s) => s.status === 'retrieved')
    if (hasRetrievedOrNoSources) {
      this.deps.repo.ensureStep(projectId, 'research', newRevision, 'skipped')
      this.deps.repo.updateStep(projectId, 'research', newRevision, {
        status: 'skipped',
        output: { skipped: '切换风格复用既有素材', sourceCount: sources.length },
      })
    }
    if (input.reuseImages === true) {
      this.deps.repo.ensureStep(projectId, 'visuals', newRevision, 'skipped')
      this.deps.repo.updateStep(projectId, 'visuals', newRevision, {
        status: 'skipped',
        output: { skipped: '切换风格复用既有配图' },
      })
    }

    this.deps.repo.updateProject(projectId, {
      status: 'generating',
      currentDetail: `正在按新风格（${targetStyleId}）重写第 ${newRevision} 版…`,
      errorCode: null,
      errorMessage: null,
    })
    this.scheduleNext(this.requireProject(projectId))
    return this.requireProject(projectId)
  }

  /**
   * P1：同素材多风格一键对比生成（仅由用户显式发起，创建独立对比项目，不覆盖原稿，
   * 明确返回预计模型调用次数供用户核对成本）。
   */
  compareStyles(projectId: string, input: GzhCompareStylesInput): GzhCompareStylesResult {
    const sourceProject = this.requireProject(projectId)
    const rawIds = Array.isArray(input?.styleIds) ? input.styleIds : []
    const uniqueStyles: GzhStyleId[] = []
    for (const raw of rawIds) {
      if (typeof raw !== 'string') continue
      const trimmed = raw.trim()
      if (!isKnownStyleId(trimmed)) {
        throw new GzhError(`对比列表包含不支持的风格「${trimmed}」`, 'PLAN_INVALID', 400)
      }
      const norm = (isCustomStyleId(trimmed) ? trimmed.toLowerCase() : trimmed) as GzhStyleId
      if (!uniqueStyles.includes(norm)) uniqueStyles.push(norm)
    }
    if (uniqueStyles.length < 2 || uniqueStyles.length > 3) {
      throw new GzhError('多风格对比需要选择 2 到 3 种不同风格', 'PLAN_INVALID', 400)
    }

    const sourceRows = this.deps.repo.listSources(projectId)
    const hasRetrieved = sourceRows.some((s) => s.status === 'retrieved')
    const created: GzhProjectRecord[] = []

    for (const styleId of uniqueStyles) {
      const styleLabel = isDualStyleId(styleId)
        ? getDualStylePreset(styleId).displayName
        : this.resolveStyleOf(styleId).name
      const child = this.createProject({
        topic: sourceProject.config.topic || sourceProject.title,
        sourceUrls: hasRetrieved ? [] : sourceProject.config.sourceUrls,
        mode: sourceProject.config.mode,
        styleId,
        generateImages: input.generateImages ?? false,
        imageCount: sourceProject.config.imageCount,
        coverMode: input.generateImages ? sourceProject.config.coverMode : 'none',
        autoSyncWechatDraft: false,
        extraRequirement: [sourceProject.config.extraRequirement, `同素材多风格对比（来源项目：${sourceProject.title}，风格：${styleLabel}）`]
          .filter(Boolean)
          .join('\n'),
        reviewMode: 'auto',
        textBackendId: input.textBackendId ?? sourceProject.config.textBackendId,
        textModel: sourceProject.config.textModel,
        imageBackendId: sourceProject.config.imageBackendId,
        imageModel: sourceProject.config.imageModel,
        lengthMode: input.lengthMode ?? sourceProject.config.lengthMode,
        customMinCjk: input.customMinCjk ?? sourceProject.config.customMinCjk,
        customMaxCjk: input.customMaxCjk ?? sourceProject.config.customMaxCjk,
        evidenceMode: input.evidenceMode ?? sourceProject.config.evidenceMode,
        archetype: input.archetype ?? sourceProject.config.archetype,
        experience: input.experience ?? sourceProject.config.experience,
      })
      if (hasRetrieved) {
        this.deps.repo.cloneSourcesToProject(projectId, child.id)
        this.deps.repo.ensureStep(child.id, 'research', child.currentRevision, 'skipped')
        this.deps.repo.updateStep(child.id, 'research', child.currentRevision, {
          status: 'skipped',
          output: { skipped: '复用原项目已抓取素材', sourceCount: sourceRows.length },
        })
      }
      this.deps.repo.updateProject(child.id, {
        title: `[${styleLabel}] ${(sourceProject.title || sourceProject.config.topic).slice(0, 24)}`,
        status: 'generating',
        currentDetail: `多风格对比（${styleLabel}）排队中…`,
      })
      this.scheduleNext(this.requireProject(child.id))
      created.push(this.requireProject(child.id))
    }

    return {
      sourceProjectId: projectId,
      estimatedModelCalls: uniqueStyles.length * 4,
      projects: created,
    }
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

    const rawBlocks = safe.markdown !== undefined ? markdownToBlocks(safe.markdown) : current.blocks
    const blocks = rawBlocks.map((block) => {
      if (block.kind !== 'img' || !block.assetId) return block
      const asset = this.deps.assets.getById(block.assetId)
      if (!asset || asset.kind !== 'image' || asset.deletedAt || isPrivateAsset(asset)) {
        return { ...block, assetId: undefined }
      }
      return block
    })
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
      ruleVersion: current.ruleVersion || RULE_VERSION,
      humanized: safe.markdown !== undefined ? false : current.humanized,
      wordCount: countCjk(blocksToPlainText(blocks)),
      styleId: current.styleId ?? project.config.styleId,
      styleVersion: current.styleVersion ?? project.config.styleVersion ?? null,
      ruleDigest: current.ruleDigest ?? project.config.ruleDigest ?? null,
      resolvedOptions: current.resolvedOptions ?? null,
    }
    if (!next.title) throw new GzhError('标题不能为空', 'PLAN_INVALID', 400)

    const newRevision = this.deps.repo.bumpRevision(projectId)
    this.deps.repo.upsertRevision(projectId, newRevision, next)
    this.deps.repo.stalePendingSteps(projectId, newRevision)
    // 手动编辑正文只重跑 render → validate → finalize，绝不能重跑前置生成节点覆盖用户修改
    for (const priorStep of ['research', 'topic', 'outline', 'write', 'humanize', 'visuals'] as const) {
      this.deps.repo.ensureStep(projectId, priorStep, newRevision, 'skipped')
      this.deps.repo.updateStep(projectId, priorStep, newRevision, {
        status: 'skipped',
        output: { skipped: '手动编辑正文，保留当前内容直接重新排版与质检' },
      })
    }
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

  // ---------- 历史版本与回滚 ----------

  listRevisions(projectId: string): GzhArticleVersion[] {
    this.requireProject(projectId)
    return this.deps.repo.listRevisions(projectId)
  }

  /** 回滚到指定历史版本（追加为新版本，不覆盖也不删除中间版本）。 */
  async rollbackRevision(
    projectId: string,
    input: { targetRevision: number; expectedRevision: number },
  ): Promise<GzhProjectRecord> {
    const project = this.requireProject(projectId)
    if (input.expectedRevision !== project.currentRevision) {
      throw new VersionConflictError('内容已被其他操作更新，请刷新后重试', input.expectedRevision, project.currentRevision)
    }
    const target = this.deps.repo.getRevision(projectId, input.targetRevision)
    if (!target) throw new GzhError(`历史版本 r${input.targetRevision} 不存在`, 'PROJECT_NOT_FOUND', 404)
    if (target.revision === project.currentRevision) return project

    const newRevision = this.deps.repo.bumpRevision(projectId)
    this.deps.repo.upsertRevision(projectId, newRevision, {
      title: target.title,
      digest: target.digest,
      author: target.author,
      markdown: target.markdown,
      blocks: target.blocks,
      themeId: target.themeId,
      ruleVersion: target.ruleVersion,
      humanized: target.humanized,
      wordCount: target.wordCount,
      styleId: target.styleId ?? project.config.styleId,
      styleVersion: target.styleVersion ?? null,
      ruleDigest: target.ruleDigest ?? null,
      resolvedOptions: target.resolvedOptions ?? null,
    })
    if (target.styleId && target.styleId !== project.config.styleId) {
      this.deps.repo.updateProjectConfig(projectId, {
        ...project.config,
        styleId: target.styleId,
        styleVersion: target.styleVersion ?? undefined,
        ruleDigest: target.ruleDigest ?? undefined,
      })
    }
    this.deps.repo.stalePendingSteps(projectId, newRevision)
    this.deps.repo.updateProject(projectId, {
      title: target.title,
      wordCount: target.wordCount,
      currentDetail: `已从 r${target.revision} 回滚并生成 r${newRevision}`,
      errorCode: null,
      errorMessage: null,
    })
    await this.validateNow(projectId)
    return this.requireProject(projectId)
  }

  // ---------- 正文截图上传、单图替换与 AI 单图重画 ----------

  uploadInlineImage(projectId: string, input: { bytes: Buffer; name?: string; alt?: string }): { assetId: string; alt: string; markdown: string } {
    this.requireProject(projectId)
    if (!input.bytes || input.bytes.byteLength === 0) throw new GzhError('图片数据为空', 'PLAN_INVALID', 400)
    if (input.bytes.byteLength > 10 * 1024 * 1024) throw new GzhError('图片不能超过 10MB', 'PLAN_INVALID', 413)
    const mimeType = detectImageMimeFromMagic(input.bytes)
    if (!mimeType) throw new GzhError('图片格式无效，仅支持 JPEG、PNG 或 WebP', 'PLAN_INVALID', 400)
    const cleanName = (input.name || '正文截图').trim().slice(0, 64)
    const alt = (input.alt || cleanName.replace(/\.[^.]+$/, '') || '实拍截图').trim().slice(0, 80)
    const asset = this.deps.assets.save({
      kind: 'image',
      name: cleanName,
      mimeType,
      data: input.bytes,
      tags: ['gzh', 'inline'],
    })
    return { assetId: asset.id, alt, markdown: `![${alt}](asset:${asset.id})` }
  }

  /** 用本地实拍截图替换当前正文中的指定配图（新建版本并重新质检）。 */
  async replaceInlineImage(projectId: string, input: { oldAssetId: string; bytes: Buffer; name?: string }): Promise<GzhProjectRecord> {
    const project = this.requireProject(projectId)
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成', 'PROJECT_NOT_FOUND', 404)
    const hasTarget = revision.blocks.some((b) => b.kind === 'img' && b.assetId === input.oldAssetId)
    if (!hasTarget) throw new GzhError('未在当前正文中找到指定的配图', 'PLAN_INVALID', 404)

    const uploaded = this.uploadInlineImage(projectId, { bytes: input.bytes, name: input.name })
    const nextBlocks = revision.blocks.map((b) => (
      b.kind === 'img' && b.assetId === input.oldAssetId ? { ...b, assetId: uploaded.assetId, src: undefined } : b
    ))
    const nextMarkdown = revision.markdown.includes(`asset:${input.oldAssetId}`)
      ? revision.markdown.split(`asset:${input.oldAssetId}`).join(`asset:${uploaded.assetId}`)
      : blocksToMarkdown(nextBlocks)
    const newRevision = this.deps.repo.bumpRevision(projectId)
    this.deps.repo.upsertRevision(projectId, newRevision, {
      ...revision,
      blocks: nextBlocks,
      markdown: nextMarkdown,
    })
    this.deps.repo.stalePendingSteps(projectId, newRevision)
    this.deps.repo.updateProject(projectId, { currentDetail: `已替换正文配图（r${newRevision}）` })
    await this.validateNow(projectId)
    return this.requireProject(projectId)
  }

  /** AI 重画正文中的单张配图（新建版本并重新质检）。 */
  async regenerateInlineImage(
    projectId: string,
    input: { assetId: string; prompt?: string; alt?: string; imageBackendId?: string; signal?: AbortSignal },
  ): Promise<GzhProjectRecord> {
    const project = this.requireProject(projectId)
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成', 'PROJECT_NOT_FOUND', 404)
    const targetBlock = revision.blocks.find((b) => b.kind === 'img' && b.assetId === input.assetId)
    if (!targetBlock) throw new GzhError('未在当前正文中找到指定的配图', 'PLAN_INVALID', 404)

    const alt = (input.alt || targetBlock.alt || revision.title || '正文配图').trim().slice(0, 80)
    const prompt = (input.prompt?.trim() || `公众号文章配图：${alt}。结合主题「${revision.title}」，干净构图、清晰质感、无文字水印。`).slice(0, 600)
    const asset = await this.visuals.generateFigure({
      prompt,
      negativePrompt: '文字乱码, 水印, logo, 低分辨率, 变形',
      width: 1024,
      height: 576,
      backendId: input.imageBackendId ?? project.config.imageBackendId,
      model: project.config.imageModel,
      name: `配图-${alt}`,
      signal: input.signal,
    })
    const nextBlocks = revision.blocks.map((b) => (
      b.kind === 'img' && b.assetId === input.assetId ? { ...b, assetId: asset.id, alt, src: undefined } : b
    ))
    const nextMarkdown = revision.markdown.includes(`asset:${input.assetId}`)
      ? revision.markdown.split(`asset:${input.assetId}`).join(`asset:${asset.id}`)
      : blocksToMarkdown(nextBlocks)
    const newRevision = this.deps.repo.bumpRevision(projectId)
    this.deps.repo.upsertRevision(projectId, newRevision, {
      ...revision,
      blocks: nextBlocks,
      markdown: nextMarkdown,
    })
    this.deps.repo.stalePendingSteps(projectId, newRevision)
    this.deps.repo.updateProject(projectId, { currentDetail: `已重画配图并生成 r${newRevision}` })
    await this.validateNow(projectId)
    return this.requireProject(projectId)
  }

  /** 按当前质检问题一键 AI 定向润色修复（新建版本，绝不覆盖旧稿）。 */
  async fixArticleByQuality(
    projectId: string,
    input: { expectedRevision: number; signal?: AbortSignal },
  ): Promise<{ fixed: boolean; project: GzhProjectRecord; report: GzhQualityReport; note?: string }> {
    const project = this.requireProject(projectId)
    if (input.expectedRevision !== project.currentRevision) {
      throw new VersionConflictError('内容已被其他操作更新，请刷新后重试', input.expectedRevision, project.currentRevision)
    }
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成', 'PROJECT_NOT_FOUND', 404)

    let report = this.deps.repo.getQualityReport(projectId, project.currentRevision)
    if (!report) report = await this.validateNow(projectId)
    const actionable = report.issues.filter((i) => i.severity === 'error' || i.severity === 'warning')
    if (actionable.length === 0) {
      return { fixed: false, project, report, note: '当前文章没有需要修复的质检问题' }
    }

    const textBackend = resolveGzhTextBackend(this.deps, project.config.textBackendId, project.config.textModel)
    if (!textBackend) throw new GzhError('未配置可用的文字模型后端，无法执行一键修复', 'MODEL_NOT_CONFIGURED', 400)

    const facts = this.deps.repo.listFacts(projectId)
    let systemPrompt = SAFETY_SYSTEM
    let userPrompt: string
    if (isDualStyleId(project.config.styleId)) {
      systemPrompt = DUAL_STYLE_SYSTEM_PROMPT
      const options = revision.resolvedOptions ?? resolveDualStyleOptions(project.config)
      userPrompt = buildDualRevisePrompt({
        title: revision.title,
        markdown: revision.markdown,
        facts,
        options,
        issues: actionable,
      })
    } else {
      const style = this.resolveStyleOf(project.config.styleId)
      const issuesBlock = actionable.slice(0, 10).map((i, idx) => `${idx + 1}. ${i.message}`).join('\n')
      userPrompt = `${buildHumanizePrompt({ title: revision.title, markdown: revision.markdown, style, facts })}\n\n【本次质检优先修复项】\n${issuesBlock}`
    }

    const raw = await runGzhTextPrompt(this.deps, textBackend, { system: systemPrompt, user: userPrompt }, input.signal)
    const fixedMd = cleanMarkdown(raw)
    const fixedBlocks = markdownToBlocks(fixedMd)
    const fixedCjk = countCjk(blocksToPlainText(fixedBlocks))
    if (fixedBlocks.length < 3 || fixedCjk < 80) {
      throw new GzhError('一键修复结果过短，已保留原版本', 'QUALITY_BLOCKED', 502)
    }

    const newRevision = this.deps.repo.bumpRevision(projectId)
    this.deps.repo.upsertRevision(projectId, newRevision, {
      ...revision,
      markdown: fixedMd,
      blocks: fixedBlocks,
      humanized: true,
      wordCount: fixedCjk,
    })
    this.deps.repo.stalePendingSteps(projectId, newRevision)
    this.deps.repo.updateProject(projectId, {
      wordCount: fixedCjk,
      currentDetail: `已按质检建议一键修复并生成 r${newRevision}`,
    })
    const nextReport = await this.validateNow(projectId)
    return { fixed: true, project: this.requireProject(projectId), report: nextReport }
  }

  /** 生成可直接复制粘贴到微信公众号编辑器的带内联图片 HTML。 */
  renderCopyableHtml(projectId: string): { html: string; plainText: string } {
    const project = this.requireProject(projectId)
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成', 'PROJECT_NOT_FOUND', 404)
    const html = renderArticleHtml({
      theme: this.resolveThemeOf(revision.themeId),
      themeId: revision.themeId,
      blocks: revision.blocks,
      assetUrl: (assetId) => this.assetToDataUrl(assetId) ?? '',
      title: revision.title,
      author: revision.author,
    })
    return { html, plainText: `${revision.title}\n\n${blocksToPlainText(revision.blocks)}` }
  }

  /** 同步重跑排版 + 质检（支持可选 deepReview 模型深度风格审校）。 */
  async validateNow(projectId: string, options?: { deepReview?: boolean; signal?: AbortSignal }): Promise<GzhQualityReport> {
    const project = this.requireProject(projectId)
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成', 'PROJECT_NOT_FOUND', 404)
    const html = renderArticleHtml({ theme: this.resolveThemeOf(revision.themeId), themeId: revision.themeId, blocks: revision.blocks, inlineImageTokens: true, title: revision.title, author: revision.author })
    let report: GzhQualityReport
    if (isDualStyleId(project.config.styleId)) {
      const styleOptions = revision.resolvedOptions ?? resolveDualStyleOptions(project.config)
      const sources = this.deps.repo.listSources(projectId).filter((s) => s.status === 'retrieved')
      let modelReview: ((prompt: string) => Promise<string>) | undefined
      let reviewPrompt: string | undefined
      if (options?.deepReview) {
        const textBackend = resolveGzhTextBackend(this.deps, project.config.textBackendId, project.config.textModel)
        if (!textBackend) throw new GzhError('未配置可用的文字模型后端，无法执行深度风格审校', 'MODEL_NOT_CONFIGURED', 400)
        reviewPrompt = buildDualReviewPrompt({ title: revision.title, markdown: revision.markdown, options: styleOptions })
        modelReview = (prompt: string) => runGzhTextPrompt(this.deps, textBackend, { system: DUAL_STYLE_SYSTEM_PROMPT, user: prompt }, options.signal)
      }
      report = await runDualStyleValidation({
        title: revision.title,
        markdown: revision.markdown,
        blocks: revision.blocks,
        options: styleOptions,
        sources,
        topicText: project.config.topic,
        themeHtml: html,
        imageCount: countImageBlocks(revision.blocks),
      }, { modelReview, reviewPrompt })
    } else {
      const style = this.resolveStyleOf(project.config.styleId)
      report = runQualityValidation({
        title: revision.title,
        blocks: revision.blocks,
        styleId: project.config.styleId,
        cjkWindow: { min: style.minCjk, max: style.maxCjk },
        themeHtml: html,
        imageCount: countImageBlocks(revision.blocks),
        ruleVersion: RULE_VERSION,
      })
    }
    this.deps.repo.saveQualityReport(projectId, project.currentRevision, report)
    this.deps.repo.updateProject(projectId, {
      status: report.passed ? 'ready' : 'needs_attention',
      currentDetail: report.passed
        ? (options?.deepReview ? '深度风格审校通过' : '重新质检通过')
        : '重新质检未通过，请处理问题',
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

    const mdContent = `# ${revision.title}\n\n${revision.digest ? `> ${revision.digest}\n\n` : ''}${blocksToMarkdown(revision.blocks)}\n`
    entries.push({ name: 'article.md', data: encoder.encode(mdContent) })
    const plainTxt = `${revision.title}\n\n${revision.digest ? `${revision.digest}\n\n` : ''}${blocksToPlainText(revision.blocks)}\n`
    entries.push({ name: 'article.txt', data: encoder.encode(plainTxt) })
    const html = renderArticleHtml({
      theme: this.resolveThemeOf(revision.themeId),
      themeId: revision.themeId,
      blocks: revision.blocks,
      assetUrl: (assetId) => this.assetToDataUrl(assetId) ?? '',
      title: revision.title,
      author: revision.author,
    })
    entries.push({ name: 'article.html', data: encoder.encode(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(revision.title)}</title></head><body style="max-width:720px;margin:0 auto;padding:16px;">${html}</body></html>`) })

    const topicStep = this.latestSucceededStep(projectId, 'topic', project.currentRevision)
      ?? this.latestSucceededStepAnyRevision(projectId, 'topic')
    const titleCandidates = titlesFromOutput(topicStep)
    const titlesTxt = titleCandidates.length > 0
      ? titleCandidates.map((t, idx) => `${idx + 1}. ${t.title}${t.angle ? ` [${t.angle}]` : ''}${t.reason ? ` — ${t.reason}` : ''}`).join('\n') + '\n'
      : `1. ${revision.title}\n`
    entries.push({ name: 'titles.txt', data: encoder.encode(titlesTxt) })

    const sources = this.deps.repo.listSources(projectId)
    const sourcesMd = sources.length > 0
      ? `# 参考来源\n\n` + sources.map((s, idx) => `- [S${idx + 1}] ${s.title || s.url} (${s.url})${s.license ? ` · 许可：${s.license}` : ''}${s.retrievedAt ? ` · 抓取：${s.retrievedAt}` : ''}`).join('\n') + '\n'
      : '# 参考来源\n\n（本次创作基于用户直接输入的主题与素材）\n'
    entries.push({ name: 'sources.md', data: encoder.encode(sourcesMd) })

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
    if (report) {
      const reportJson = JSON.stringify(report, null, 2)
      entries.push({ name: '质检报告.json', data: encoder.encode(reportJson) })
      entries.push({ name: 'quality-report.json', data: encoder.encode(reportJson) })
    }

    const manifest = {
      kind: 'gzh-article-bundle',
      projectId: project.id,
      revision: revision.revision,
      styleId: revision.styleId ?? project.config.styleId,
      styleVersion: revision.styleVersion ?? project.config.styleVersion ?? null,
      ruleDigest: revision.ruleDigest ?? project.config.ruleDigest ?? null,
      themeId: revision.themeId,
      evidenceMode: project.config.evidenceMode ?? 'source-based',
      lengthMode: project.config.lengthMode ?? 'standard',
      exportedAt: new Date().toISOString(),
      files: entries.map((entry) => ({
        name: entry.name,
        bytes: entry.data.byteLength,
        sha256: createHash('sha256').update(entry.data).digest('hex'),
      })),
    }
    entries.push({ name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest, null, 2)) })

    const result = this.deps.exports.exportZip(`gzh-${project.title}`, entries)
    return { id: result.id, fileName: result.fileName, relativePath: result.relativePath, sizeBytes: result.sizeBytes }
  }

  /** 同步到微信公众号草稿箱（支持多账号选择与更新已有 media_id，绝不自动群发）。 */
  async syncWechatDraft(
    projectId: string,
    options?: { accountId?: string; updateMediaId?: string },
  ): Promise<{ mediaId: string; imageCount: number; updated: boolean; accountName?: string }> {
    const project = this.requireProject(projectId)
    if (project.status === 'cancelled' || project.status === 'failed') {
      throw new GzhError('项目已取消或失败，不能同步草稿', 'PUBLISH_UNCERTAIN', 409)
    }
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!revision) throw new GzhError('正文尚未生成，无法同步草稿', 'PROJECT_NOT_FOUND', 404)

    let configOverride: { appId: string; appSecret: string; defaultAuthor?: string } | undefined
    let accountName: string | undefined
    if (options?.accountId?.trim()) {
      const account = this.deps.settings.getWechatAccount(options.accountId.trim())
      if (!account || !account.appId || !account.appSecret) {
        throw new GzhError('所选公众号账号不存在或缺少 AppSecret，请先在「设置中心 → 微信公众号」检查配置', 'PUBLISH_UNCERTAIN', 400)
      }
      configOverride = { appId: account.appId, appSecret: account.appSecret, defaultAuthor: account.defaultAuthor }
      accountName = account.name
    }

    let coverAsset = project.coverAssetId ? this.deps.assets.getById(project.coverAssetId) : null
    if (!coverAsset || coverAsset.kind !== 'image' || coverAsset.deletedAt) {
      // 自动兜底：若正文里已有本地配图，默认取首张作为封面并回写
      const firstInlineId = inlineImageAssetIds({ themeId: revision.themeId, blocks: revision.blocks })[0]
      const fallbackAsset = firstInlineId ? this.deps.assets.getById(firstInlineId) : null
      if (fallbackAsset && fallbackAsset.kind === 'image' && !fallbackAsset.deletedAt && !isPrivateAsset(fallbackAsset)) {
        coverAsset = fallbackAsset
        this.deps.repo.updateProject(projectId, { coverAssetId: fallbackAsset.id })
      }
    }
    if (!coverAsset || coverAsset.kind !== 'image' || coverAsset.deletedAt) {
      throw new GzhError('缺少公众号封面，请在当前「交付」页上方上传本地图片、一键生成文字封面或 AI 生成封面后再同步', 'PUBLISH_UNCERTAIN', 400)
    }
    const coverDataUrl = await this.visuals.convertAssetToJpegDataUrl(coverAsset)

    const assetIds = inlineImageAssetIds({ themeId: revision.themeId, blocks: revision.blocks })
    const inlineImages: Array<{ dataUrl: string }> = []
    for (const assetId of assetIds) {
      const asset = this.deps.assets.getById(assetId)
      if (!asset || asset.kind !== 'image' || asset.deletedAt) {
        throw new GzhError('正文存在缺失的配图素材，请重新生成配图后再同步', 'PUBLISH_UNCERTAIN', 409)
      }
      const dataUrl = await this.visuals.prepareImageForWechatDataUrl(asset)
      inlineImages.push({ dataUrl })
    }
    const contentHtml = renderArticleHtml({ theme: this.resolveThemeOf(revision.themeId), themeId: revision.themeId, blocks: revision.blocks, inlineImageTokens: true, title: revision.title, author: revision.author })
    const updateMediaId = options?.updateMediaId?.trim() || ''
    const draftPayload = {
      title: revision.title,
      author: revision.author || configOverride?.defaultAuthor,
      digest: revision.digest,
      contentHtml,
      inlineImages,
      coverDataUrl,
    }
    const result = updateMediaId
      ? await this.deps.wechat.updateArticleDraft({ ...draftPayload, mediaId: updateMediaId }, configOverride)
      : await this.deps.wechat.createArticleDraft(draftPayload, configOverride)
    this.deps.repo.recordWechatSync(projectId, revision.revision, result.mediaId, revision.title)
    this.deps.repo.updateProject(projectId, {
      currentDetail: updateMediaId ? '已更新公众号草稿箱中的现有草稿' : '已同步到公众号草稿箱',
    })
    return { mediaId: result.mediaId, imageCount: result.imageCount, updated: Boolean(updateMediaId), accountName }
  }

  // ---------- 公众号封面管理（上传 / AI 生成 / 指定正文首图） ----------

  uploadProjectCover(projectId: string, input: { bytes: Buffer; name?: string }): GzhProjectRecord {
    const project = this.requireProject(projectId)
    if (!input.bytes || input.bytes.byteLength === 0) {
      throw new GzhError('封面图片数据为空', 'PLAN_INVALID', 400)
    }
    if (input.bytes.byteLength > 10 * 1024 * 1024) {
      throw new GzhError('封面图片不能超过 10MB', 'PLAN_INVALID', 413)
    }
    const mimeType = detectImageMimeFromMagic(input.bytes)
    if (!mimeType) {
      throw new GzhError('封面图片格式无效，仅支持 JPEG、PNG 或 WebP', 'PLAN_INVALID', 400)
    }
    const asset = this.deps.assets.save({
      kind: 'image',
      name: (input.name || `公众号封面-${project.title || 'cover'}`).trim().slice(0, 64),
      mimeType,
      data: input.bytes,
      tags: ['gzh', 'cover'],
    })
    return this.deps.repo.updateProject(projectId, { coverAssetId: asset.id })!
  }

  setProjectCoverAsset(projectId: string, assetId?: string): GzhProjectRecord {
    const project = this.requireProject(projectId)
    let targetId = assetId?.trim() || ''
    if (!targetId) {
      const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
      if (!revision) throw new GzhError('正文尚未生成，无法提取首图', 'PLAN_INVALID', 409)
      targetId = inlineImageAssetIds({ themeId: revision.themeId, blocks: revision.blocks })[0] ?? ''
      if (!targetId) throw new GzhError('当前正文没有可用的本地配图，请上传封面或生成文字封面', 'PLAN_INVALID', 400)
    }
    const asset = this.deps.assets.getById(targetId)
    if (!asset || asset.kind !== 'image' || asset.deletedAt || isPrivateAsset(asset)) {
      throw new GzhError('指定的封面素材不存在或不可用', 'PLAN_INVALID', 400)
    }
    return this.deps.repo.updateProject(projectId, { coverAssetId: asset.id })!
  }

  async generateProjectCover(
    projectId: string,
    options?: { prompt?: string; imageBackendId?: string; signal?: AbortSignal },
  ): Promise<GzhProjectRecord> {
    const project = this.requireProject(projectId)
    const revision = this.deps.repo.getRevision(projectId, project.currentRevision)
    const topicTitle = revision?.title || project.title || project.config.topic || '公众号文章'
    const prompt = options?.prompt?.trim()
      || `公众号封面插画：${topicTitle}。2.35:1 横幅居中构图、暖棕金国风刊物质感、干净背景、无文字水印。`
    const cover = await this.visuals.generateCover({
      prompt,
      backendId: options?.imageBackendId ?? project.config.imageBackendId,
      model: project.config.imageModel,
      signal: options?.signal,
    })
    return this.deps.repo.updateProject(projectId, { coverAssetId: cover.id })!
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

  // ---------- P1.4 小绿书（3:4 封面 + 4~8 张要点卡，独立版本） ----------

  listStickerPacks(projectId: string): GzhStickerPack[] {
    this.requireProject(projectId)
    return this.deps.repo.listStickerPacks(projectId)
  }

  /** 从当前长文版本派生独立小绿书版本（不改动长文 revision）。 */
  createStickerPack(projectId: string, options?: { pointCount?: number; themeId?: GzhThemeId }): GzhStickerPack {
    const project = this.requireProject(projectId)
    const article = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!article) throw new GzhError('长文正文尚未生成，无法派生小绿书卡片', 'PLAN_INVALID', 409)
    const themeId = options?.themeId && isThemeId(options.themeId) ? options.themeId : article.themeId
    // 确保主题可用（如果已被删除回落到默认内置主题）
    let resolvedThemeId: GzhThemeId = themeId
    try {
      this.resolveThemeOf(themeId)
    } catch {
      resolvedThemeId = 'paipiange'
    }
    const cards = buildStickerCardsFromArticle(article, options?.pointCount ?? 5)
    const now = new Date().toISOString()
    const pack: GzhStickerPack = {
      id: randomUUID(),
      projectId,
      sourceRevision: article.revision,
      revision: 1,
      title: article.title.slice(0, 48) || project.title.slice(0, 48) || '未命名小绿书',
      aspectRatio: '3:4',
      themeId: resolvedThemeId,
      cards,
      wechatMediaId: null,
      createdAt: now,
      updatedAt: now,
    }
    return this.deps.repo.upsertStickerPack(pack)
  }

  /** 编辑小绿书标题、主题或卡片文本/字号/排版（仅递增小绿书自身 revision，不改动长文）。 */
  updateStickerPack(packId: string, patch: { title?: string; themeId?: GzhThemeId; cards?: unknown }): GzhStickerPack {
    const current = this.deps.repo.getStickerPack(packId)
    if (!current) throw new GzhError('小绿书版本不存在或已删除', 'PROJECT_NOT_FOUND', 404)
    const nextTitle = patch.title !== undefined ? String(patch.title).trim().slice(0, 64) : current.title
    if (!nextTitle) throw new GzhError('小绿书标题不能为空', 'PLAN_INVALID', 400)
    const nextThemeId = patch.themeId !== undefined ? patch.themeId : current.themeId
    if (!isThemeId(nextThemeId)) throw new GzhError('不支持的排版主题', 'PLAN_INVALID', 400)
    const nextCards = patch.cards !== undefined ? validateStickerCards(patch.cards) : current.cards
    const updated: GzhStickerPack = {
      ...current,
      revision: current.revision + 1,
      title: nextTitle,
      themeId: nextThemeId,
      cards: nextCards,
      updatedAt: new Date().toISOString(),
    }
    return this.deps.repo.upsertStickerPack(updated)
  }

  deleteStickerPack(packId: string): boolean {
    return this.deps.repo.deleteStickerPack(packId)
  }

  /** 单张卡片 3:4 生图 / 逐图重试（失败仅标记该卡 failed，不丢其他卡片与文本编辑）。 */
  async generateStickerCardImage(
    packId: string,
    cardId: string,
    options?: { imageBackendId?: string; signal?: AbortSignal },
  ): Promise<GzhStickerPack> {
    const pack = this.deps.repo.getStickerPack(packId)
    if (!pack) throw new GzhError('小绿书版本不存在或已删除', 'PROJECT_NOT_FOUND', 404)
    const project = this.requireProject(pack.projectId)
    const index = pack.cards.findIndex((card) => card.id === cardId)
    if (index < 0) throw new GzhError('指定的卡片不存在', 'PLAN_INVALID', 404)

    const target = pack.cards[index]
    const markCard = (patch: Partial<GzhStickerCard>, bumpRev: boolean): GzhStickerPack => {
      const latest = this.deps.repo.getStickerPack(packId) ?? pack
      const cards = latest.cards.map((card) => (card.id === cardId ? { ...card, ...patch } : card))
      return this.deps.repo.upsertStickerPack({
        ...latest,
        revision: bumpRev ? latest.revision + 1 : latest.revision,
        cards,
        updatedAt: new Date().toISOString(),
      })
    }

    markCard({ status: 'generating', error: null }, false)
    try {
      const asset = await this.visuals.generateFigure({
        prompt: buildStickerCardPrompt(target, pack.cards.length),
        width: GZH_STICKER_WIDTH,
        height: GZH_STICKER_HEIGHT,
        backendId: options?.imageBackendId ?? project.config.imageBackendId,
        model: project.config.imageModel,
        name: `小绿书-${target.kind === 'cover' ? '封面' : `要点${target.index}`}`,
        signal: options?.signal,
      })
      return markCard({ assetId: asset.id, status: 'ready', error: null }, true)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '卡片生图失败'
      markCard({ status: 'failed', error: message.slice(0, 300) }, false)
      throw cause instanceof GzhError ? cause : new GzhError(message, 'IMAGE_FAILED', 502)
    }
  }

  /** 导出小绿书 3:4 卡片 ZIP（已生图用真实图片，未生图用 3:4 排版 SVG；含 manifest sha256 与离线预览页）。 */
  exportStickerPackZip(packId: string): { id: string; fileName: string; relativePath: string; sizeBytes: number } {
    const pack = this.deps.repo.getStickerPack(packId)
    if (!pack) throw new GzhError('小绿书版本不存在或已删除', 'PROJECT_NOT_FOUND', 404)
    let themeTokens: GzhThemeTokens | null = null
    try {
      themeTokens = this.resolveThemeOf(pack.themeId)
    } catch {
      themeTokens = GZH_THEMES.paipiange
    }
    const encoder = new TextEncoder()
    const entries: Array<{ name: string; data: Uint8Array }> = []
    const renderedFiles: Array<{ card: GzhStickerCard; fileName: string; source: 'asset' | 'vector-card' }> = []

    for (const card of pack.cards) {
      const prefix = card.kind === 'cover' ? '00-cover' : `${String(card.index).padStart(2, '0')}-point`
      let addedAsset = false
      if (card.assetId) {
        const asset = this.deps.assets.getById(card.assetId)
        if (asset && !asset.deletedAt) {
          try {
            const bytes = readFileSync(this.deps.assets.resolveAbsolutePath(asset))
            const ext = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : 'png'
            const fileName = `${prefix}.${ext}`
            entries.push({ name: fileName, data: bytes })
            renderedFiles.push({ card, fileName, source: 'asset' })
            addedAsset = true
          } catch {
            // 文件缺失时回落为 SVG 文字卡
          }
        }
      }
      if (!addedAsset) {
        const fileName = `${prefix}.svg`
        const svg = renderStickerCardSvg(card, themeTokens)
        entries.push({ name: fileName, data: encoder.encode(svg) })
        renderedFiles.push({ card, fileName, source: 'vector-card' })
      }
    }

    entries.push({ name: 'caption.txt', data: encoder.encode(`${buildStickerCaptionText(pack)}\n`) })
    entries.push({ name: 'cards.json', data: encoder.encode(JSON.stringify(pack.cards, null, 2)) })
    entries.push({ name: 'preview.html', data: encoder.encode(buildStickerPreviewHtml(pack, renderedFiles)) })

    const manifest = {
      kind: 'gzh-sticker-pack',
      packId: pack.id,
      projectId: pack.projectId,
      sourceRevision: pack.sourceRevision,
      revision: pack.revision,
      aspectRatio: pack.aspectRatio,
      exportedAt: new Date().toISOString(),
      files: entries.map((entry) => ({
        name: entry.name,
        bytes: entry.data.byteLength,
        sha256: createHash('sha256').update(entry.data).digest('hex'),
      })),
      cards: renderedFiles.map((item) => ({
        index: item.card.index,
        kind: item.card.kind,
        fileName: item.fileName,
        source: item.source,
      })),
    }
    entries.push({ name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest, null, 2)) })

    const result = this.deps.exports.exportZip('xiaolvshu', entries)
    return { id: result.id, fileName: result.fileName, relativePath: result.relativePath, sizeBytes: result.sizeBytes }
  }

  /** 复用现有公众号贴图草稿接口同步小绿书（仅同步已生成的真实图片，绝不自动群发）。 */
  async syncStickerPackWechat(packId: string): Promise<{ mediaId: string; imageCount: number; pack: GzhStickerPack }> {
    const pack = this.deps.repo.getStickerPack(packId)
    if (!pack) throw new GzhError('小绿书版本不存在或已删除', 'PROJECT_NOT_FOUND', 404)
    const images: Array<{ dataUrl: string; caption: string }> = []
    for (const card of pack.cards) {
      if (!card.assetId) continue
      const asset = this.deps.assets.getById(card.assetId)
      if (!asset || asset.kind !== 'image' || asset.deletedAt) continue
      const dataUrl = await this.visuals.prepareImageForWechatDataUrl(asset)
      images.push({ dataUrl, caption: `${card.title}${card.subtitle ? `：${card.subtitle}` : ''}`.slice(0, 200) })
    }
    if (images.length === 0) {
      throw new GzhError('暂无已生成的卡片图片可同步到公众号贴图，请先对卡片点击「生成配图」', 'PLAN_INVALID', 400)
    }
    const draft = await this.deps.wechat.createStickerDraft({
      title: pack.title,
      images,
      coverDataUrl: '',
    })
    const updated = this.deps.repo.upsertStickerPack({
      ...pack,
      wechatMediaId: draft.mediaId,
      updatedAt: new Date().toISOString(),
    })
    return { mediaId: draft.mediaId, imageCount: draft.imageCount, pack: updated }
  }

  // ---------- P2 多平台改写（小红书 / 抖音口播 / X，新建独立创作记录，不覆盖原稿） ----------

  listRewrites(projectId: string): GzhRewriteRecord[] {
    this.requireProject(projectId)
    return this.deps.repo.listRewrites(projectId)
  }

  async createPlatformRewrite(
    projectId: string,
    input: { platform: GzhRewritePlatform; textBackendId?: string },
    signal?: AbortSignal,
  ): Promise<GzhRewriteRecord> {
    if (!isRewritePlatform(input?.platform)) {
      throw new GzhError('不支持的目标平台，可选：xiaohongshu / douyin / x', 'PLAN_INVALID', 400)
    }
    const project = this.requireProject(projectId)
    const article = this.deps.repo.getRevision(projectId, project.currentRevision)
    if (!article) throw new GzhError('长文原稿尚未生成，无法发起多平台改写', 'PLAN_INVALID', 409)

    const sources = this.deps.repo.listSources(projectId).filter((s) => s.status === 'retrieved')
    const facts = this.deps.repo.listFacts(projectId)
    const backend = resolveGzhTextBackend(this.deps, input.textBackendId || project.config.textBackendId)
    if (!backend) throw new GzhError('未配置可用的文字模型后端，无法执行多平台改写', 'MODEL_NOT_CONFIGURED', 400)

    const prompt = buildRewritePrompt({
      platform: input.platform,
      title: article.title,
      markdown: article.markdown,
      sources,
      facts,
    })
    const raw = await runGzhTextPrompt(this.deps, backend, { system: SAFETY_SYSTEM, user: prompt }, signal)
    const parsed = parseRewriteOutput(input.platform, raw, article.title, sources)
    const similarity = computeMechanicalSimilarity(article.markdown, parsed.content)

    const meta = GZH_REWRITE_PLATFORMS.find((p) => p.id === input.platform)!
    let creationId: string | null = null
    if (this.deps.creations) {
      const created = this.deps.creations.create({
        type: meta.creationType,
        title: parsed.title,
        summary: `从公众号项目《${article.title}》(r${article.revision})改写为${meta.label}`,
        bodyMd: parsed.content,
        source: 'ai',
        params: {
          platform: input.platform,
          sourceGzhProjectId: projectId,
          sourceRevision: article.revision,
          structured: parsed.structured,
          similarityScore: similarity.score,
          sources: sources.map((s) => ({ title: s.title, url: s.url })),
          factsCount: facts.length,
        },
        tags: ['多平台改写', meta.label],
      })
      creationId = created.id
    }

    const now = new Date().toISOString()
    return this.deps.repo.insertRewrite({
      id: randomUUID(),
      projectId,
      sourceRevision: article.revision,
      platform: input.platform,
      creationId,
      title: parsed.title,
      content: parsed.content,
      structured: parsed.structured,
      sourcesCount: sources.length,
      factsCount: facts.length,
      similarityScore: similarity.score,
      similarityNote: similarity.note,
      createdAt: now,
      updatedAt: now,
    })
  }

  deleteRewrite(rewriteId: string): boolean {
    return this.deps.repo.deleteRewrite(rewriteId)
  }

  // ---------- P2 数据复盘与经验库 ----------

  listAccountInsights(accountId?: string): GzhAccountInsightRecord[] {
    return this.deps.repo.listAccountInsights(accountId)
  }

  /** 通过微信官方授权数据接口拉取真实图文统计（datacube/getarticlesummary）。 */
  async fetchOfficialWechatInsights(input: {
    accountId?: string
    accountName?: string
    beginDate: string
    endDate: string
  }): Promise<GzhAccountInsightRecord> {
    const dateRe = /^\d{4}-\d{2}-\d{2}$/
    if (!dateRe.test(input.beginDate) || !dateRe.test(input.endDate)) {
      throw new GzhError('统计周期日期格式无效，应为 YYYY-MM-DD', 'PLAN_INVALID', 400)
    }
    const rows = await this.deps.wechat.fetchArticleSummary(input.beginDate, input.endDate)
    const activeAccount = this.deps.settings.listWechatAccounts().find((a) => a.id === (input.accountId || this.deps.settings.getActiveWechatAccountId()))
    const accountId = input.accountId?.trim() || activeAccount?.id || 'default-wechat'
    const accountName = input.accountName?.trim() || activeAccount?.name || '当前微信公众号'

    return this.saveInsightRecord({
      accountId,
      accountName,
      periodStart: input.beginDate,
      periodEnd: input.endDate,
      source: 'official_api',
      articles: rows.map((row) => ({
        title: row.title,
        publishedAt: row.refDate,
        reads: row.reads,
        shares: row.shares,
        favorites: row.favorites,
        completionRate: null,
        ecpm: null,
      })),
    })
  }

  /** 导入真实数据记录（人工导出 / 授权只读浏览器采集），缺失字段保持 null 并在 missingFields 诚实标注。 */
  importAccountInsights(input: {
    accountId?: string
    accountName?: string
    periodStart: string
    periodEnd: string
    source?: GzhInsightSource
    articles: RawArticleMetricInput[]
  }): GzhAccountInsightRecord {
    const periodStart = String(input.periodStart ?? '').trim()
    const periodEnd = String(input.periodEnd ?? '').trim()
    if (!periodStart || !periodEnd) throw new GzhError('请提供完整的统计周期（开始与结束日期）', 'PLAN_INVALID', 400)
    if (!Array.isArray(input.articles)) throw new GzhError('文章指标列表格式无效', 'PLAN_INVALID', 400)
    const source: GzhInsightSource = input.source === 'official_api' || input.source === 'browser_readonly' ? input.source : 'manual_import'
    if (source === 'browser_readonly' && !this.getBrowserReadonlyAuth().enabled) {
      throw new GzhError('本地浏览器只读授权模块当前未开启，请先手动启用授权开关并完成主动登录', 'PLAN_INVALID', 403)
    }
    return this.saveInsightRecord({
      accountId: input.accountId?.trim() || 'manual-account',
      accountName: input.accountName?.trim() || '手动导入账号',
      periodStart,
      periodEnd,
      source,
      articles: input.articles,
    })
  }

  private saveInsightRecord(input: {
    accountId: string
    accountName: string
    periodStart: string
    periodEnd: string
    source: GzhInsightSource
    articles: RawArticleMetricInput[]
  }): GzhAccountInsightRecord {
    const computed = computeBreakoutMetrics(input.articles)
    const now = new Date().toISOString()
    const draft: GzhAccountInsightRecord = {
      id: randomUUID(),
      accountId: input.accountId,
      accountName: input.accountName,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      source: input.source,
      fetchedAt: now,
      articles: computed.articles,
      missingFields: computed.missingFields,
      baselineReads: computed.baselineReads,
      baselineMethod: computed.baselineMethod,
      notes: [],
      createdAt: now,
      updatedAt: now,
    }
    draft.notes = deriveInsightNotes(draft)
    return this.deps.repo.insertAccountInsight(draft)
  }

  deleteAccountInsight(id: string): boolean {
    return this.deps.repo.deleteAccountInsight(id)
  }

  listInsightLessons(accountId?: string): GzhInsightLesson[] {
    return this.deps.repo.listInsightLessons(accountId)
  }

  /** 记录复盘经验建议（仅作参考，绝不自动覆盖用户风格）。 */
  saveInsightLesson(input: { accountId?: string; title: string; suggestion: string; basis?: string }): GzhInsightLesson {
    const title = String(input.title ?? '').trim().slice(0, 80)
    const suggestion = String(input.suggestion ?? '').trim().slice(0, 600)
    if (!title || !suggestion) throw new GzhError('经验标题和建议内容均不能为空', 'PLAN_INVALID', 400)
    const now = new Date().toISOString()
    return this.deps.repo.insertInsightLesson({
      id: randomUUID(),
      accountId: String(input.accountId ?? '').trim().slice(0, 64),
      title,
      suggestion,
      basis: String(input.basis ?? '').trim().slice(0, 300),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
  }

  dismissInsightLesson(id: string): boolean {
    return this.deps.repo.updateInsightLessonStatus(id, 'dismissed')
  }

  /** 获取本地浏览器只读授权模块状态（默认关闭）。 */
  getBrowserReadonlyAuth(): GzhBrowserReadonlyAuth {
    return normalizeBrowserReadonlyAuth(this.deps.settings.getGzhBrowserReadonlyAuthRaw())
  }

  /** 开启/更新本地浏览器只读授权（仅允许白名单域名与只读操作）。 */
  updateBrowserReadonlyAuth(patch: { enabled?: boolean; allowedDomains?: string[]; allowedActions?: string[] }): GzhBrowserReadonlyAuth {
    const current = this.getBrowserReadonlyAuth()
    const now = new Date().toISOString()
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled
    const next = normalizeBrowserReadonlyAuth({
      ...current,
      ...patch,
      enabled,
      authorizedAt: enabled ? (current.authorizedAt ?? now) : current.authorizedAt,
      revokedAt: !enabled && current.enabled ? now : current.revokedAt,
    })
    this.deps.settings.setGzhBrowserReadonlyAuthRaw(next)
    return next
  }

  /** 一键撤销本地浏览器只读授权。 */
  revokeBrowserReadonlyAuth(): GzhBrowserReadonlyAuth {
    const base = defaultBrowserReadonlyAuth()
    const revoked: GzhBrowserReadonlyAuth = { ...base, enabled: false, revokedAt: new Date().toISOString() }
    this.deps.settings.setGzhBrowserReadonlyAuthRaw(revoked)
    return revoked
  }

  // ---------- P3 本地自动创作（定时计划，仅在 DSH 运行期间触发，生成本地待审核草稿） ----------

  getSchedulerRuntimeInfo(): GzhSchedulerRuntimeInfo {
    return {
      running: this.scheduleTimer !== null,
      defaultTimezone: detectDefaultTimezone(),
      notice: GZH_SCHEDULER_NOTICE,
    }
  }

  startLocalScheduler(intervalMs = 60_000): void {
    if (this.scheduleTimer) return
    // 启动时执行一次漏跑检查（按各计划 missedPolicy 跳过或补跑一次，scheduleId+runAt 严格去重）
    try {
      this.tickSchedules(new Date(), true)
    } catch {
      // 单个定时计划异常不阻断宿主启动
    }
    this.scheduleTimer = setInterval(() => {
      try {
        this.tickSchedules(new Date(), false)
      } catch {
        // 保持调度器稳定运行
      }
    }, intervalMs)
    if (typeof this.scheduleTimer.unref === 'function') this.scheduleTimer.unref()
  }

  stopLocalScheduler(): void {
    if (!this.scheduleTimer) return
    clearInterval(this.scheduleTimer)
    this.scheduleTimer = null
  }

  listSchedules(): GzhScheduleRecord[] {
    return this.deps.repo.listSchedules()
  }

  listScheduleRuns(scheduleId?: string, limit = 50): GzhScheduleRunRecord[] {
    return this.deps.repo.listScheduleRuns(scheduleId, limit)
  }

  createSchedule(raw: unknown, nowDate: Date = new Date()): GzhScheduleRecord {
    const safe = validateScheduleCreateInput(raw)
    const now = nowDate.toISOString()
    const nextRunAt = computeNextRunAt(
      { timezone: safe.timezone, frequency: safe.frequency, runTime: safe.runTime, weekday: safe.weekday ?? 1 },
      nowDate,
    )
    const record: GzhScheduleRecord = {
      id: randomUUID(),
      name: safe.name,
      accountId: safe.accountId ?? '',
      timezone: safe.timezone,
      frequency: safe.frequency,
      runTime: safe.runTime,
      weekday: safe.weekday ?? 1,
      topicScope: safe.topicScope,
      styleId: safe.styleId,
      themeId: safe.themeId,
      generateImages: safe.generateImages,
      imageCount: safe.imageCount,
      dailyLimit: safe.dailyLimit,
      budgetNote: safe.budgetNote ?? '',
      missedPolicy: safe.missedPolicy,
      allowWechatDraftSync: safe.allowWechatDraftSync === true,
      textBackendId: safe.textBackendId,
      imageBackendId: safe.imageBackendId,
      status: 'active',
      nextRunAt,
      lastRunAt: null,
      createdAt: now,
      updatedAt: now,
    }
    return this.deps.repo.upsertSchedule(record)
  }

  updateScheduleStatus(id: string, action: 'pause' | 'resume' | 'cancel', nowDate: Date = new Date()): GzhScheduleRecord {
    const current = this.deps.repo.getSchedule(id)
    if (!current) throw new GzhError('定时计划不存在或已删除', 'PROJECT_NOT_FOUND', 404)
    if (action === 'pause') {
      if (current.status === 'cancelled') throw new GzhError('已取消的计划不能暂停', 'PLAN_INVALID', 409)
      return this.deps.repo.upsertSchedule({ ...current, status: 'paused', updatedAt: nowDate.toISOString() })
    }
    if (action === 'resume') {
      if (current.status === 'cancelled') throw new GzhError('已取消的计划不能恢复，请新建计划', 'PLAN_INVALID', 409)
      const nextRunAt = computeNextRunAt(current, nowDate)
      return this.deps.repo.upsertSchedule({ ...current, status: 'active', nextRunAt, updatedAt: nowDate.toISOString() })
    }
    return this.deps.repo.upsertSchedule({ ...current, status: 'cancelled', nextRunAt: null, updatedAt: nowDate.toISOString() })
  }

  deleteSchedule(id: string): boolean {
    return this.deps.repo.deleteSchedule(id)
  }

  /**
   * 检查到期计划并触发（可由本地定时器或单测显式驱动）。
   * - scheduleId + runAt 唯一去重，绝不重复触发同一槽位
   * - isBootRecovery=true 时，若 missedPolicy='skip' 则记录 skipped 并推进 nextRunAt；'catch_up' 则补跑一次
   * - 始终校验 dailyLimit；始终仅生成本地待审核草稿，绝不自动群发
   */
  tickSchedules(nowDate: Date = new Date(), isBootRecovery = false): GzhScheduleRunRecord[] {
    const triggered: GzhScheduleRunRecord[] = []
    const nowMs = nowDate.getTime()
    for (const schedule of this.deps.repo.listSchedules()) {
      if (schedule.status !== 'active' || !schedule.nextRunAt) continue
      const dueMs = Date.parse(schedule.nextRunAt)
      if (!Number.isFinite(dueMs) || dueMs > nowMs) continue

      const slotRunAt = schedule.nextRunAt
      const nextRunAt = computeNextRunAt(schedule, nowDate)
      const missedByOver5Min = isBootRecovery && (nowMs - dueMs > 5 * 60_000)

      if (missedByOver5Min && schedule.missedPolicy === 'skip') {
        const runDate = getZonedClock(new Date(dueMs), schedule.timezone).dateStr
        const nowIso = nowDate.toISOString()
        const skipped = this.deps.repo.insertScheduleRunIfAbsent({
          id: randomUUID(),
          scheduleId: schedule.id,
          runAt: slotRunAt,
          runDate,
          status: 'skipped',
          projectId: null,
          errorMessage: 'DSH 离线期间错过触发时间，按计划策略跳过',
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        this.deps.repo.upsertSchedule({ ...schedule, nextRunAt, updatedAt: nowIso })
        if (skipped) triggered.push(skipped)
        continue
      }

      const run = this.executeScheduleSlot(schedule, slotRunAt, nowDate)
      this.deps.repo.upsertSchedule({
        ...schedule,
        nextRunAt,
        lastRunAt: run && run.status !== 'skipped' ? nowDate.toISOString() : schedule.lastRunAt,
        updatedAt: nowDate.toISOString(),
      })
      if (run) triggered.push(run)
    }
    return triggered
  }

  /** 手动立即试跑一次定时计划（生成本地待审核草稿，同样受每日上限约束）。 */
  triggerScheduleNow(id: string, nowDate: Date = new Date()): GzhScheduleRunRecord {
    const schedule = this.deps.repo.getSchedule(id)
    if (!schedule) throw new GzhError('定时计划不存在或已删除', 'PROJECT_NOT_FOUND', 404)
    if (schedule.status === 'cancelled') throw new GzhError('已取消的计划不能触发', 'PLAN_INVALID', 409)
    const slot = nowDate.toISOString()
    const run = this.executeScheduleSlot(schedule, slot, nowDate)
    if (!run) throw new GzhError('该触发槽位已执行，已按 scheduleId+runAt 去重', 'PLAN_INVALID', 409)
    this.deps.repo.upsertSchedule({ ...schedule, lastRunAt: slot, updatedAt: slot })
    return run
  }

  /** 对失败的定时执行记录做失败恢复：重新拉起本地待审核草稿生成。 */
  retryScheduleRun(runId: string): GzhScheduleRunRecord {
    const run = this.deps.repo.getScheduleRun(runId)
    if (!run) throw new GzhError('执行记录不存在', 'PROJECT_NOT_FOUND', 404)
    if (run.status !== 'failed') throw new GzhError('仅失败的执行记录支持重试恢复', 'PLAN_INVALID', 409)
    const schedule = this.deps.repo.getSchedule(run.scheduleId)
    if (!schedule || schedule.status === 'cancelled') throw new GzhError('所属定时计划不存在或已取消', 'PLAN_INVALID', 409)

    try {
      let projectId = run.projectId
      if (projectId && this.deps.repo.getProject(projectId)) {
        this.retryStep(projectId)
      } else {
        const project = this.createDraftProjectForSchedule(schedule, run.runDate)
        projectId = project.id
        this.startGeneration(project.id)
      }
      return this.deps.repo.updateScheduleRun(run.id, { status: 'running', projectId, errorMessage: null })!
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '失败恢复启动失败'
      return this.deps.repo.updateScheduleRun(run.id, { status: 'failed', errorMessage: msg })!
    }
  }

  private executeScheduleSlot(schedule: GzhScheduleRecord, runAt: string, nowDate: Date): GzhScheduleRunRecord | null {
    const runDate = getZonedClock(nowDate, schedule.timezone).dateStr
    const nowIso = nowDate.toISOString()
    const usedToday = this.deps.repo.countScheduleRunsForDate(schedule.id, runDate)
    if (usedToday >= schedule.dailyLimit) {
      return this.deps.repo.insertScheduleRunIfAbsent({
        id: randomUUID(),
        scheduleId: schedule.id,
        runAt,
        runDate,
        status: 'skipped',
        projectId: null,
        errorMessage: `已达今日上限（${usedToday}/${schedule.dailyLimit}），跳过本次自动创作`,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
    }

    const reserved = this.deps.repo.insertScheduleRunIfAbsent({
      id: randomUUID(),
      scheduleId: schedule.id,
      runAt,
      runDate,
      status: 'queued',
      projectId: null,
      errorMessage: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    if (!reserved) return null // scheduleId + runAt 严格去重

    try {
      const project = this.createDraftProjectForSchedule(schedule, runDate)
      this.startGeneration(project.id)
      return this.deps.repo.updateScheduleRun(reserved.id, { status: 'running', projectId: project.id, errorMessage: null })!
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '定时任务启动失败'
      return this.deps.repo.updateScheduleRun(reserved.id, { status: 'failed', errorMessage: msg })!
    }
  }

  private createDraftProjectForSchedule(schedule: GzhScheduleRecord, runDate: string): GzhProjectRecord {
    // 每次定时任务只生成本地待审核草稿（manual 审核节点，绝不自动群发）
    return this.createProject({
      topic: `[定时计划:${schedule.name} ${runDate}] ${schedule.topicScope}`,
      sourceUrls: [],
      mode: 'simple',
      styleId: schedule.styleId,
      themeId: schedule.themeId,
      generateImages: schedule.generateImages,
      imageCount: schedule.imageCount,
      coverMode: schedule.generateImages ? 'first-image' : 'none',
      reviewMode: 'manual',
      extraRequirement: `本地定时自动创作待审核草稿${schedule.budgetNote ? `（预算约束：${schedule.budgetNote}）` : ''}。`,
      textBackendId: schedule.textBackendId,
      imageBackendId: schedule.imageBackendId,
    })
  }

  /** 解析风格定义：双风格预设优先；内置按表查；自定义从仓库读，被删除时给可操作错误。 */
  private resolveStyleOf(styleId: GzhStyleId): GzhStyleDefinition {
    if (isDualStyleId(styleId)) {
      const preset = getDualStylePreset(styleId)
      return {
        id: preset.id,
        name: preset.displayName,
        description: preset.description,
        minCjk: preset.lengthProfiles.standard.minCjk,
        maxCjk: preset.lengthProfiles.standard.maxCjk,
        guidance: preset.tagline,
      }
    }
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
    const presets = listPublicStylePresets()
    return {
      textOk: Boolean(resolution),
      textMode: resolution?.mode ?? null,
      textModel: resolution?.model ?? '',
      imageBackends: GzhVisualService.describeBackends(this.deps.settings.listBackends()),
      styles: [
        ...presets.map((preset) => ({
          id: preset.id,
          name: preset.name,
          description: preset.description,
          minCjk: preset.minCjk,
          maxCjk: preset.maxCjk,
          tagline: preset.tagline,
          attribution: preset.attribution,
          styleVersion: preset.styleVersion,
          lengthProfiles: preset.lengthProfiles,
          isDualStyle: preset.isDualStyle,
        })),
        ...this.deps.repo.listCustomStyles().map((style) => ({
          id: style.id, name: `${style.name}（自定义）`, description: style.description,
          minCjk: style.minCjk, maxCjk: style.maxCjk,
        })),
      ],
      stylePresets: presets,
      themes: this.listThemes().map((theme) => ({ id: theme.id, name: theme.isCustom ? `${theme.name}（自定义）` : theme.name, isCustom: theme.isCustom, tokens: theme.tokens })),
      prefs: this.deps.repo.listProjects('', undefined, 1, 0)[0]?.config ?? null,
      wechatConfigured: Boolean(this.deps.settings.getWechatChannelConfig()),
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
    const dualOptions = isDualStyleId(config.styleId) ? resolveDualStyleOptions(config) : null
    const systemPrompt = dualOptions ? DUAL_STYLE_SYSTEM_PROMPT : SAFETY_SYSTEM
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
        if (ok === 0) {
          const reasons = repo.listSources(project.id)
            .map((s) => s.error)
            .filter((e): e is string => Boolean(e))
            .slice(0, 2)
            .join('；')
          const detail = reasons ? `（原因：${reasons}）` : ''
          throw new GzhError(`所有参考链接都抓取失败${detail}，请更换链接或直接在主题框粘贴素材`, 'SOURCE_UNAVAILABLE', 502)
        }
        return { sourceCount: sources.length, retrievedCount: ok, sources: repo.listSources(project.id) }
      }
      case 'topic': {
        const sources = repo.listSources(project.id).filter((source) => source.status === 'retrieved')
        const prompt = dualOptions
          ? buildDualTopicPrompt({
              topic: config.topic,
              sources,
              options: dualOptions,
              extraRequirement: config.extraRequirement,
            })
          : buildTopicPrompt({
              topic: config.topic, sources, style, mode: config.mode, extraRequirement: config.extraRequirement,
            })
        let parsed = parseTopicResult(await runGzhTextPrompt(this.deps, backend(), { system: systemPrompt, user: prompt }, signal))
        if (!parsed) parsed = parseTopicResult(await runGzhTextPrompt(this.deps, backend(), { system: systemPrompt, user: prompt }, signal))
        if (!parsed) throw new GzhError('选题结果无法解析为有效内容，请重试', 'QUALITY_BLOCKED', 502)
        const titles = dualOptions
          ? parsed.titles.map((candidate) => ({ ...candidate, score: null }))
          : parsed.titles.map((candidate) => ({ ...candidate, score: scoreTitle4Dim(candidate.title).score }))
        const best = dualOptions
          ? titles[0]
          : [...titles].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0]
        const output: TopicStepOutput = { topic: parsed.topic, angle: parsed.angle, titles, chosenTitle: best.title }
        return output as unknown as Record<string, unknown>
      }
      case 'outline': {
        const topicStep = this.latestSucceededStep(project.id, 'topic', inputRevision)
        const topicOut = topicStep?.output as unknown as TopicStepOutput | undefined
        const chosenTitle = project.title.trim() || topicOut?.chosenTitle || '未命名文章'
        const sources = repo.listSources(project.id).filter((source) => source.status === 'retrieved')
        const prompt = dualOptions
          ? buildDualOutlinePrompt({
              topic: topicOut?.topic ?? config.topic,
              angle: topicOut?.angle ?? '',
              chosenTitle,
              topicText: config.topic,
              sources,
              options: dualOptions,
              generateImages: config.generateImages,
              imageCount: config.imageCount,
              extraRequirement: config.extraRequirement,
            })
          : buildOutlinePrompt({
              topic: topicOut?.topic ?? config.topic, angle: topicOut?.angle ?? '',
              chosenTitle, sources, topicText: config.topic, style, mode: config.mode,
              generateImages: config.generateImages, imageCount: config.imageCount,
              extraRequirement: config.extraRequirement,
            })
        let outline = parseOutlineResult(await runGzhTextPrompt(this.deps, backend(), { system: systemPrompt, user: prompt }, signal))
        if (!outline) outline = parseOutlineResult(await runGzhTextPrompt(this.deps, backend(), { system: systemPrompt, user: prompt }, signal))
        if (!outline) throw new GzhError('大纲结果无法解析为有效内容，请重试', 'QUALITY_BLOCKED', 502)
        repo.replaceFacts(project.id, outline.facts)
        repo.updateProject(project.id, { title: chosenTitle })
        return { outline: outline as unknown as Record<string, unknown> }
      }
      case 'write': {
        const outline = outlineFromOutput(this.latestSucceededStep(project.id, 'outline', inputRevision))
        if (!outline) throw new GzhError('大纲尚未生成，无法撰写正文', 'PLAN_INVALID', 409)
        const sources = repo.listSources(project.id).filter((source) => source.status === 'retrieved')
        const prompt = dualOptions
          ? buildDualWritePrompt({
              title: project.title,
              outline,
              sources,
              topicText: config.topic,
              options: dualOptions,
              extraRequirement: config.extraRequirement,
            })
          : buildWritePrompt({
              title: project.title, outline, sources, style, mode: config.mode, extraRequirement: config.extraRequirement,
            })
        const raw = await runGzhTextPrompt(this.deps, backend(), { system: systemPrompt, user: prompt }, signal)
        const markdown = cleanMarkdown(raw)
        const blocks = markdownToBlocks(markdown)
        const cjk = countCjk(blocksToPlainText(blocks))
        const minThreshold = dualOptions ? Math.max(80, Math.floor(dualOptions.minCjk * 0.3)) : Math.max(80, Math.floor(style.minCjk * 0.3))
        if (blocks.length < 3 || cjk < minThreshold) {
          throw new GzhError('正文生成结果过短或为空，已阻断（避免发布空文）', 'QUALITY_BLOCKED', 502)
        }
        const existingRev = repo.getRevision(project.id, inputRevision)
        repo.upsertRevision(project.id, inputRevision, {
          title: project.title,
          digest: outline.summary,
          author: existingRev?.author ?? '拍片哥',
          markdown,
          blocks,
          themeId: existingRev?.themeId ?? config.themeId ?? defaultThemeForStyle(config.styleId),
          ruleVersion: dualOptions ? `${dualOptions.styleId}@${dualOptions.styleVersion}` : RULE_VERSION,
          humanized: false,
          wordCount: cjk,
          styleId: config.styleId,
          styleVersion: dualOptions?.styleVersion ?? null,
          ruleDigest: dualOptions?.ruleDigest ?? null,
          resolvedOptions: dualOptions,
        })
        repo.updateProject(project.id, { wordCount: cjk })
        return { wordCount: cjk, blockCount: blocks.length, styleId: config.styleId }
      }
      case 'humanize': {
        const revision = repo.getRevision(project.id, inputRevision)
        if (!revision) throw new GzhError('正文版本不存在', 'PLAN_INVALID', 409)
        const facts = repo.listFacts(project.id)
        const prompt = dualOptions
          ? buildDualRevisePrompt({
              title: revision.title,
              markdown: revision.markdown,
              facts,
              options: dualOptions,
            })
          : buildHumanizePrompt({ title: revision.title, markdown: revision.markdown, style, facts })
        const raw = await runGzhTextPrompt(this.deps, backend(), { system: systemPrompt, user: prompt }, signal)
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
        const sanitizeCoverTopic = (rawTitle: string) => (
          config.styleId === 'khazix-paipiange'
            ? rawTitle.replace(/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+/g, '开源工具')
            : rawTitle
        )
        if (!config.generateImages) {
          if (config.coverMode === 'generate') {
            try {
              const cover = await this.visuals.generateCover({
                prompt: `公众号封面插画：${sanitizeCoverTopic(project.title || config.topic)}。居中构图、干净背景、无文字水印。`,
                backendId: config.imageBackendId,
                model: config.imageModel,
                signal,
              })
              repo.updateProject(project.id, { coverAssetId: cover.id })
              return { generated: 0, failed: 0, figures: [], coverAssetId: cover.id }
            } catch {
              return { skipped: '未开启正文配图，封面生成未成功（可在交付页手动上传或一键生成文字封面）' }
            }
          }
          return { skipped: '未开启配图生成' }
        }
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
              prompt: `公众号封面插画：${sanitizeCoverTopic(outline?.topic ?? project.title)}。居中构图、干净背景、无文字水印。`,
              backendId: config.imageBackendId,
              model: config.imageModel,
              signal,
            })
            repo.updateProject(project.id, { coverAssetId: cover.id })
          } catch {
            // 封面独立生成失败时，兜底取第一张已生成正文配图作为封面
            if (generated[0]) repo.updateProject(project.id, { coverAssetId: generated[0].assetId })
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
            repo.upsertRevision(project.id, inputRevision, { ...revision, blocks, markdown: blocksToMarkdown(blocks) })
          }
        }
        const html = renderArticleHtml({
          theme: this.resolveThemeOf(revision.themeId),
          themeId: revision.themeId, blocks, inlineImageTokens: true, title: revision.title, author: revision.author,
        })
        return { html, wordCount: revision.wordCount, blockCount: blocks.length, themeId: revision.themeId }
      }
      case 'validate': {
        let revision = repo.getRevision(project.id, inputRevision)
        if (!revision) throw new GzhError('正文版本不存在', 'PLAN_INVALID', 409)
        const renderStep = this.latestSucceededStep(project.id, 'render', inputRevision)
        let themeHtml = typeof renderStep?.output?.html === 'string' ? renderStep.output.html : undefined
        let report: GzhQualityReport
        let autoReviseRounds = 0
        if (dualOptions) {
          const sources = repo.listSources(project.id).filter((s) => s.status === 'retrieved')
          const facts = repo.listFacts(project.id)
          report = await runDualStyleValidation({
            title: revision.title,
            markdown: revision.markdown,
            blocks: revision.blocks,
            options: dualOptions,
            sources,
            topicText: config.topic,
            themeHtml,
            imageCount: countImageBlocks(revision.blocks),
          })
          // 有上限自动返修（最多 2 轮，仅当存在阻塞性 blocker 问题时触发，绝不无限循环）
          while (report.hardFails > 0 && autoReviseRounds < MAX_AUTO_REVISE_ROUNDS) {
            let textBackend: ReturnType<typeof resolveGzhTextBackend> | null = null
            try { textBackend = backend() } catch { textBackend = null }
            if (!textBackend) break
            autoReviseRounds += 1
            const revisePrompt = buildDualRevisePrompt({
              title: revision.title,
              markdown: revision.markdown,
              facts,
              options: dualOptions,
              issues: report.issues,
            })
            const rawFixed = await runGzhTextPrompt(this.deps, textBackend, { system: systemPrompt, user: revisePrompt }, signal)
            const fixedMd = cleanMarkdown(rawFixed)
            const fixedBlocks = markdownToBlocks(fixedMd)
            const fixedCjk = countCjk(blocksToPlainText(fixedBlocks))
            if (fixedBlocks.length < 3 || fixedCjk < Math.max(80, Math.floor(dualOptions.minCjk * 0.3))) break
            repo.upsertRevision(project.id, inputRevision, {
              ...revision,
              markdown: fixedMd,
              blocks: fixedBlocks,
              humanized: true,
              wordCount: fixedCjk,
            })
            repo.updateProject(project.id, { wordCount: fixedCjk })
            revision = repo.getRevision(project.id, inputRevision) ?? revision
            themeHtml = renderArticleHtml({
              theme: this.resolveThemeOf(revision.themeId),
              themeId: revision.themeId,
              blocks: revision.blocks,
              inlineImageTokens: true,
              title: revision.title,
              author: revision.author,
            })
            report = await runDualStyleValidation({
              title: revision.title,
              markdown: revision.markdown,
              blocks: revision.blocks,
              options: dualOptions,
              sources,
              topicText: config.topic,
              themeHtml,
              imageCount: countImageBlocks(revision.blocks),
            })
          }
        } else {
          report = runQualityValidation({
            title: revision.title, blocks: revision.blocks, styleId: config.styleId,
            cjkWindow: { min: style.minCjk, max: style.maxCjk },
            themeHtml, imageCount: countImageBlocks(revision.blocks), ruleVersion: RULE_VERSION,
          })
        }
        repo.saveQualityReport(project.id, inputRevision, report)
        return { passed: report.passed, hardFails: report.hardFails, warnings: report.warnings, checkCount: report.checks.length, autoReviseRounds }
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

        // 勾选「生成完成后自动推送到公众号草稿」时：已配置公众号直接推草稿，未配置则静默跳过不报错
        if (report.passed && config.autoSyncWechatDraft !== false) {
          const wxConfig = this.deps.settings.getWechatChannelConfig()
          if (!wxConfig) {
            repo.updateProject(project.id, {
              currentDetail: '已完成定稿（未配置公众号，已跳过自动推送草稿）',
            })
            return { ready: true, passed: true, coverAssetId: fresh?.coverAssetId ?? null, autoWechatDraft: 'skipped_unconfigured' }
          }
          try {
            const synced = await this.syncWechatDraft(project.id)
            repo.updateProject(project.id, {
              currentDetail: `已完成定稿并自动推送到公众号草稿箱（media_id: ${synced.mediaId.slice(0, 14)}…）`,
            })
            return { ready: true, passed: true, coverAssetId: fresh?.coverAssetId ?? null, autoWechatDraft: 'synced', mediaId: synced.mediaId }
          } catch (cause) {
            const reason = cause instanceof Error ? cause.message : '自动推送草稿失败'
            repo.updateProject(project.id, {
              currentDetail: `已完成定稿（自动推送草稿未成功：${reason}，可在交付页重试）`,
            })
            return { ready: true, passed: true, coverAssetId: fresh?.coverAssetId ?? null, autoWechatDraft: 'failed', autoWechatError: reason }
          }
        }

        return { ready: report.passed, passed: report.passed, coverAssetId: fresh?.coverAssetId ?? null, autoWechatDraft: 'disabled' }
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
    this.syncRunningScheduleRuns()
  }

  private syncRunningScheduleRuns(): void {
    for (const run of this.deps.repo.listScheduleRuns(undefined, 50)) {
      if (run.status !== 'running' || !run.projectId) continue
      const project = this.deps.repo.getProject(run.projectId)
      if (!project) continue
      if (project.status === 'awaiting_review' || project.status === 'ready') {
        this.deps.repo.updateScheduleRun(run.id, { status: 'draft_ready', errorMessage: null })
      } else if (project.status === 'needs_attention' || project.status === 'failed') {
        this.deps.repo.updateScheduleRun(run.id, { status: 'failed', errorMessage: project.errorMessage ?? '生成失败，可点击重试恢复' })
      } else if (project.status === 'cancelled') {
        this.deps.repo.updateScheduleRun(run.id, { status: 'cancelled', errorMessage: '关联项目已取消' })
      }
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
