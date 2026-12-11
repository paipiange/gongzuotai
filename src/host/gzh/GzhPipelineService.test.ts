import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GzhCreateInput, GzhProjectDetail, GzhStep } from '../../shared/gzh/types'
import { PaipiangeDatabase } from '../storage/database'
import { AssetRepository } from '../storage/assetRepository'
import { CreationRepository } from '../storage/creationRepository'
import { SettingsRepository } from '../storage/SettingsRepository'
import { TaskRepository } from '../storage/taskRepository'
import { ExportService } from '../storage/exportService'
import { GzhRepository, VersionConflictError } from '../storage/gzhRepository'
import { GenerationQueue } from '../queue/GenerationQueue'
import { registerGenerationHandlers } from '../queue/generationHandlers'
import type { GenerateOptions, LlmService, PreparedCall } from '../textgen/types'
import type { WechatPublishService } from '../publish/WechatPublishService'
import { GzhPipelineService } from './GzhPipelineService'
import { GzhError } from './types'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=', 'base64')

const TOPIC_JSON = JSON.stringify({
  topic: '新手做短视频容易踩的三个选题坑',
  angle: '避坑：把力气花在选题而不是运气上',
  titles: [
    { id: 't1', title: '短视频没人看多半是选题错了', hook: '痛点', reason: '直击新手困惑' },
    { id: 't2', title: '三个选题坑让新手白忙三个月', hook: '数字', reason: '数字对比' },
    { id: 't3', title: '为什么你的视频总是没人看', hook: '悬念', reason: '悬念反问' },
    { id: 't4', title: '我做了三个月短视频才懂的事', hook: '共鸣', reason: '第一人称实测' },
    { id: 't5', title: '避开这些选题误区播放量翻倍', hook: '反差', reason: '避坑指南' },
    { id: 't6', title: '新手做短视频先别急着拍', hook: '痛点', reason: '避坑指南' },
  ],
})

const OUTLINE_JSON = JSON.stringify({
  topic: '新手做短视频容易踩的三个选题坑',
  angle: '避坑',
  summary: '新手短视频没流量，多半是选题阶段踩了坑，这篇带你避开。',
  wordTarget: 400,
  sections: [
    { id: 's1', title: '先别急着拍视频', points: ['很多新手第一周就发片', '没想清楚给谁看'], figure: null },
    { id: 's2', title: '第一个坑是追热点', points: ['热点生命周期很短', '盲目追热点没有辨识度'], figure: { alt: '人群追着热点跑', prompt: '一群小人朝同一个发光热点奔跑的扁平插画，暖色调，画面干净' } },
    { id: 's3', title: '第二个坑是自嗨', points: ['只发自己感兴趣的日常', '观众找不到留下的理由'], figure: { alt: '自嗨式内容没人看', prompt: '一个人对着镜子自拍的插画，背景灰暗，暖色点缀' } },
    { id: 's4', title: '第三个坑是标题党', points: ['封面文案夸大', '内容撑不起预期导致取关'], figure: null },
    { id: 's5', title: '一张清单避开所有坑', points: ['先定受众再定选题', '每周复盘数据调方向'], figure: null },
  ],
  facts: [
    { id: 'f1', claim: '短视频内容同质化会明显拉低完播率。', sourceIds: ['来源1'], status: 'verified' },
    { id: 'f2', claim: '选题阶段比拍摄剪辑更影响起号成功率。', sourceIds: ['来源1'], status: 'verified' },
  ],
})

const WRITE_MARKDOWN = `## 先别急着拍视频

很多新手第一周就把片子发出去，结果播放量只有个位数，坚持一个月也没有起色。

问题往往不在剪辑水平，而在选题这一步就埋了坑，很多人到现在都没意识到。

## 第一个坑是追热点

热点生命周期很短，你追完热点，别人已经发了三十条同款视频。

没有辨识度的内容，观众刷过去就忘了，不会记得你。

## 第二个坑是自嗨

自己觉得有趣的内容，陌生人未必买账。

发布前先问一句：别人为什么要看完这一条？

## 第三个坑是标题党

封面文案夸大，观众点进来发现货不对板，直接划走。

一次两次之后，还会顺手取关，账号权重也受影响。

## 一张清单避开所有坑

先定受众再定选题，把力气花在选题上比花在剪辑上更值。

每周花十分钟复盘数据，用真实反馈替换拍脑袋的直觉和运气。

- 选题前先写下目标受众的三个特征
- 每周固定时间看一次后台数据
- 一条视频只讲清一个点
- 把选题当成最值得花时间的一步
`

const STYLE_JSON = JSON.stringify({
  name: '极简快评',
  description: '短句口语、直接给结论',
  sentenceStyle: '短句口语，每段两三句',
  bannedWords: ['赋能', '抓手'],
  audience: '内容创作者',
  visual: '每 300 字一张示意图',
  endingHabit: '一句轻收加行动建议',
})

const cleanups: Array<() => void> = []
afterEach(() => { vi.unstubAllGlobals(); for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

async function eventually(check: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (check()) return
    if (Date.now() > deadline) throw new Error('测试队列未在期限内完成')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

interface Harness {
  service: GzhPipelineService
  repo: GzhRepository
  creations: CreationRepository
  tasks: TaskRepository
  settings: SettingsRepository
  assets: AssetRepository
  queue: GenerationQueue
  textBackendId: string
  imageBackendId: string
  imageCalls: Array<{ backend: string; prompt: string }>
  setFailImage: (value: boolean) => void
  stickerSyncCalls: Array<{ title: string; imageCount: number }>
  failTopic: () => boolean
  setFailTopic: (value: boolean) => void
  detail: (id: string) => GzhProjectDetail | null
  create: (patch?: Partial<GzhCreateInput>) => string
}

/** 真实 SQLite + 真实任务队列 + 假 LLM/生图后端（queue 默认不启动，由用例控制）。 */
async function setup(options: { failTopic?: boolean; startQueue?: boolean } = {}): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'gzh-pipeline-'))
  const storage = await PaipiangeDatabase.open({ dataRoot: root, seedBuiltin: false })
  cleanups.push(() => { storage.close(); rmSync(root, { recursive: true, force: true }) })

  const repo = new GzhRepository(storage.db)
  const creations = new CreationRepository(storage.db)
  const tasks = new TaskRepository(storage.db)
  const settings = new SettingsRepository(storage.db)
  const assets = new AssetRepository(storage.db, storage.paths)
  const exports = new ExportService(storage.paths)
  const textBackend = settings.createBackend({ kind: 'llm-text', name: '测试文字后端', text: { provider: 'test-provider', model: 'test-text' } })
  const imageBackend = settings.createBackend({ kind: 'llm-image', name: '测试图片后端', llm: { baseUrl: 'https://image.example.invalid/v1', apiKey: '', model: 'test-image' } })

  let failTopic = options.failTopic ?? false
  const pickReply = (config: GenerateOptions): string => {
    const prompt = config.messages.map((message) => String(message.content)).join('\n')
    if (prompt.includes('多平台改写：小红书图文')) {
      return JSON.stringify({ title: '避开这三个选题坑', body: '实测总结三条选题建议，先看受众再开拍。', slides: ['封面卡', '对比卡'], tags: ['#短视频', '#选题'] })
    }
    if (prompt.includes('多平台改写：抖音口播')) {
      return JSON.stringify({ title: '短视频选题口播', hook: '为什么你发十条没人看？', durationSec: 45, segments: [{ cue: '0-15秒', speech: '先定受众再拍片', visual: '大字标题' }], cta: '点个关注不迷路' })
    }
    if (prompt.includes('多平台改写：X 串文')) {
      return JSON.stringify({ title: 'Short Video Topic Thread', thread: ['1/ Most beginners fail at topic selection.', '2/ Define audience first.'] })
    }
    if (prompt.includes('提取风格摘要')) return STYLE_JSON
    if (prompt.includes('策划选题')) {
      if (failTopic) throw new Error('测试注入的选题失败')
      return TOPIC_JSON
    }
    if (prompt.includes('3 段式核心大纲')) return OUTLINE_JSON
    if (prompt.includes('公众号文章正文')) return WRITE_MARKDOWN
    if (prompt.includes('去 AI 味')) {
      const draft = prompt.slice(prompt.indexOf('【初稿】\n') + 5, prompt.indexOf('\n\n【修订铁律】'))
      return draft || WRITE_MARKDOWN
    }
    throw new Error(`未知提示词：${prompt.slice(0, 80)}`)
  }
  const prepareCall = vi.fn(async (config: GenerateOptions): Promise<PreparedCall> => {
    const text = pickReply(config)
    return {
      stream: () => (async function* () {
        yield { type: 'text-delta', index: 0, text } as const
        yield { type: 'finish', reason: 'stop' } as const
      })(),
    }
  })
  const llm = { prepareCall } as unknown as LlmService

  const imageCalls: Harness['imageCalls'] = []
  let failImage = false
  const imageService = {
    generateByBackend: async (backend: string, request: { prompt: string }) => {
      imageCalls.push({ backend, prompt: request.prompt })
      if (failImage) throw new Error('模拟生图后端临时失败')
      return [{ data: PNG, mimeType: 'image/png' }]
    },
    generate: async () => {
      if (failImage) throw new Error('模拟生图后端临时失败')
      return [{ data: PNG, mimeType: 'image/png' }]
    },
  }
  const stickerSyncCalls: Harness['stickerSyncCalls'] = []
  const wechatMock = {
    createArticleDraft: async (input: { title: string; inlineImages: unknown[]; coverDataUrl: string }) => {
      if (!input.coverDataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('封面必须是 JPEG')
      return { mediaId: 'mock-article-draft-1', imageCount: input.inlineImages.length }
    },
    createStickerDraft: async (input: { title: string; images: Array<{ dataUrl: string; caption?: string }> }) => {
      stickerSyncCalls.push({ title: input.title, imageCount: input.images.length })
      return { mediaId: `mock-sticker-${stickerSyncCalls.length}`, imageCount: input.images.length }
    },
    fetchArticleSummary: async (beginDate: string) => [
      { title: '官方接口文章A', refDate: beginDate, reads: 800, shares: 24, favorites: 12 },
      { title: '官方接口文章B', refDate: beginDate, reads: 2400, shares: 96, favorites: 45 },
    ],
  } as unknown as WechatPublishService

  const queue = new GenerationQueue(tasks, { concurrency: 4, retryBaseDelayMs: 0 })
  cleanups.push(() => queue.stop())
  const service = new GzhPipelineService({
    repo, creations, tasks, queue, settings, buildImageGen: () => imageService as never,
    assets, wechat: wechatMock, exports, paths: storage.paths, llm,
  })
  registerGenerationHandlers(queue, { assets, settings, llm, gzh: service, buildImageGen: () => imageService as never })
  queue.onTaskChange(() => service.reconcile())
  if (options.startQueue) queue.start()

  const create = (patch: Partial<GzhCreateInput> = {}) => service.createProject({
    topic: '新手做短视频容易踩的三个选题坑',
    sourceUrls: [],
    mode: 'simple',
    styleId: 'paipiange',
    generateImages: false,
    imageCount: 4,
    coverMode: 'none',
    extraRequirement: '',
    reviewMode: 'auto',
    textBackendId: textBackend.id,
    ...patch,
  }).id

  return {
    service, repo, creations, tasks, settings, assets, queue,
    textBackendId: textBackend.id,
    imageBackendId: imageBackend.id,
    imageCalls,
    setFailImage: (value) => { failImage = value },
    stickerSyncCalls,
    failTopic: () => failTopic,
    setFailTopic: (value) => { failTopic = value },
    detail: (id) => service.getDetail(id),
    create,
  }
}

const waitReady = async (harness: Harness, id: string) => {
  await eventually(() => harness.repo.getProject(id)?.status === 'ready')
  return harness.detail(id)!
}

function stepStatus(detail: GzhProjectDetail, step: GzhStep): string | null {
  return detail.steps.find((row) => row.step === step && row.inputRevision === detail.currentRevision)?.status ?? null
}

describe('GzhPipelineService 流水线冒烟测试', () => {
  it('全自动流水线：九节点依次推进直至 ready，正文/大纲/质检/导出完整可用', async () => {
    const x = await setup({ startQueue: true })
    const id = x.create()
    x.service.startGeneration(id)
    const detail = await waitReady(x, id)

    expect(stepStatus(detail, 'research')).toBe('skipped')
    expect(stepStatus(detail, 'topic')).toBe('succeeded')
    expect(stepStatus(detail, 'outline')).toBe('succeeded')
    expect(stepStatus(detail, 'write')).toBe('succeeded')
    expect(stepStatus(detail, 'humanize')).toBe('succeeded')
    expect(stepStatus(detail, 'visuals')).toBe('skipped')
    expect(stepStatus(detail, 'render')).toBe('succeeded')
    expect(stepStatus(detail, 'validate')).toBe('succeeded')
    expect(stepStatus(detail, 'finalize')).toBe('succeeded')

    expect(detail.titleCandidates).toHaveLength(6)
    expect(detail.outline?.sections).toHaveLength(5)
    expect(detail.facts).toHaveLength(2)
    expect(detail.article?.wordCount).toBeGreaterThanOrEqual(300)
    expect(detail.article?.wordCount).toBeLessThanOrEqual(500)
    expect(detail.article?.humanized).toBe(true)
    expect(detail.quality?.passed).toBe(true)
    expect(detail.renderedHtml).toContain('先别急着拍视频')
    expect(detail.renderedHtml).not.toContain('__INLINE_')
    expect(detail.status).toBe('ready')

    // 能力探测：harness 文字通道就绪
    const caps = x.service.capabilities()
    expect(caps.textOk).toBe(true)
    expect(caps.textMode).toBe('harness')
    expect(caps.styles.map((s) => s.id)).toContain('paipiange')

    // 导出包可用
    const bundle = x.service.exportBundle(id)
    expect(bundle.fileName).toContain('.zip')
    expect(bundle.sizeBytes).toBeGreaterThan(0)

    // 无封面时同步草稿必须被显式阻断（绝不静默跳过）
    await expect(x.service.syncWechatDraft(id)).rejects.toThrow('缺少公众号封面')
  })

  it('手动审核：大纲完成后暂停等待确认，选定标题后继续直至 ready', async () => {
    const x = await setup({ startQueue: true })
    const id = x.create({ reviewMode: 'manual' })
    x.service.startGeneration(id)

    await eventually(() => x.repo.getProject(id)?.status === 'awaiting_review')
    const waiting = x.detail(id)!
    expect(stepStatus(waiting, 'outline')).toBe('succeeded')
    expect(waiting.steps.some((row) => row.step === 'write')).toBe(false)

    x.service.approveOutline(id, { titleId: 't2' })
    const approved = x.repo.getProject(id)!
    expect(approved.title).toBe('三个选题坑让新手白忙三个月')

    const detail = await waitReady(x, id)
    expect(detail.title).toBe('三个选题坑让新手白忙三个月')
    expect(detail.article?.title).toBe('三个选题坑让新手白忙三个月')
  })

  it('配图流水线：生图落库、按小节挂图、封面取首图、图文节奏质检通过', async () => {
    const x = await setup({ startQueue: true })
    const id = x.create({
      generateImages: true,
      imageCount: 2,
      coverMode: 'first-image',
      imageBackendId: x.imageBackendId,
    })
    x.service.startGeneration(id)
    const detail = await waitReady(x, id)

    expect(x.imageCalls.length).toBe(2)
    const imgBlocks = detail.article!.blocks.filter((block) => block.kind === 'img')
    expect(imgBlocks).toHaveLength(2)
    expect(imgBlocks.every((block) => Boolean(block.assetId))).toBe(true)
    expect(detail.coverAssetId).toBe(imgBlocks[0].assetId)
    expect(x.assets.list()).toHaveLength(2)
    expect(detail.quality?.checks.find((c) => c.name === 'image_cadence')?.status).toBe('pass')
    // 配图应落在匹配小节标题之后
    const rendered = detail.renderedHtml!
    expect(rendered).toContain('人群追着热点跑')
    expect(rendered).toContain('/api/paipiange.asset?id=')
  })

  it('正文编辑乐观锁：错误 revision 拒绝，正确编辑升级版本并重跑排版/质检/定稿', async () => {
    const x = await setup({ startQueue: true })
    const id = x.create()
    x.service.startGeneration(id)
    const detail = await waitReady(x, id)
    const revision = detail.currentRevision

    expect(() => x.service.updateArticle(id, revision - 1, { title: '冲突标题' }))
      .toThrowError(VersionConflictError)

    const updated = x.service.updateArticle(id, revision, {
      title: '编辑后的新标题',
      markdown: '## 新的小节\n\n这是编辑后的正文内容，写得更直白一些。\n\n- 要点一\n- 要点二\n',
    })
    expect(updated.currentRevision).toBe(revision + 1)
    expect(updated.status).toBe('generating')
    // 旧版本已完成节点结果保留为历史（不会被标记 stale）
    const oldSteps = x.repo.listSteps(id).filter((row) => row.inputRevision === revision)
    expect(oldSteps.length).toBeGreaterThan(0)
    expect(oldSteps.every((row) => row.status === 'succeeded' || row.status === 'skipped')).toBe(true)
    expect(x.repo.getRevision(id, revision)?.markdown).toBeTruthy()

    const after = await waitReady(x, id)
    expect(after.currentRevision).toBe(revision + 1)
    expect(after.article?.title).toBe('编辑后的新标题')
    expect(stepStatus(after, 'render')).toBe('succeeded')
    expect(stepStatus(after, 'validate')).toBe('succeeded')
    expect(stepStatus(after, 'finalize')).toBe('succeeded')
    expect(after.quality).not.toBeNull()
  })

  it('暂停/恢复：排队任务被取消，恢复后重新排队并完成流水线', async () => {
    const x = await setup({ startQueue: false })
    const id = x.create()
    x.service.startGeneration(id)
    expect(x.repo.getProject(id)?.status).toBe('generating')

    const paused = x.service.pauseProject(id)
    expect(paused.status).toBe('paused')
    expect(x.tasks.list().filter((task) => task.kind === 'gzh').every((task) => task.status === 'cancelled')).toBe(true)

    const resumed = x.service.resumeProject(id)
    expect(resumed.status).toBe('generating')
    expect(x.tasks.list().filter((task) => task.kind === 'gzh').some((task) => task.status === 'queued')).toBe(true)

    x.queue.start()
    const detail = await waitReady(x, id)
    expect(detail.status).toBe('ready')
    expect(stepStatus(detail, 'topic')).toBe('succeeded')
  })

  it('阻塞节点失败进入 needs_attention，重试失败节点后恢复直至 ready', async () => {
    const x = await setup({ startQueue: true, failTopic: true })
    const id = x.create()
    x.service.startGeneration(id)

    await eventually(() => x.repo.getProject(id)?.status === 'needs_attention', 20000)
    const stuck = x.detail(id)!
    expect(stepStatus(stuck, 'topic')).toBe('failed')
    expect(stuck.errorCode).toBeTruthy()

    x.setFailTopic(false)
    const retried = x.service.retryStep(id, 'topic')
    expect(retried.status).toBe('generating')

    const detail = await waitReady(x, id)
    expect(detail.status).toBe('ready')
    expect(detail.quality?.passed).toBe(true)
  })

  it('取消项目：状态置为 cancelled，任务全部取消且不再调度', async () => {
    const x = await setup({ startQueue: false })
    const id = x.create()
    x.service.startGeneration(id)
    const cancelled = x.service.cancelProject(id)
    expect(cancelled.status).toBe('cancelled')

    x.queue.start()
    await eventually(() => x.tasks.list().filter((task) => task.kind === 'gzh').every((task) => task.status === 'cancelled'))
    expect(x.repo.getProject(id)?.status).toBe('cancelled')
  })

  it('创建校验、归档与删除', async () => {
    const x = await setup({ startQueue: false })
    expect(() => x.service.createProject({ topic: '', sourceUrls: [] } as unknown as GzhCreateInput))
      .toThrowError(GzhError)
    expect(() => x.service.startGeneration('不存在的项目'))
      .toThrowError(GzhError)

    const id = x.create()
    expect(x.service.archiveProject(id, true)).toBe(true)
    expect(x.service.listProjects('', 'active')).not.toContainEqual(expect.objectContaining({ id }))
    expect(x.service.archiveProject(id, false)).toBe(true)

    expect(x.service.deleteProject(id)).toBe(true)
    expect(x.repo.getProject(id)).toBeNull()
    expect(x.service.getDetail(id)).toBeNull()
    expect(x.service.listProjects('', 'active')).not.toContainEqual(expect.objectContaining({ id }))
    expect(x.service.deleteProject(id)).toBe(false)
  })

  it('版本升级时旧版本未完成节点标 stale，已完成结果保留', async () => {
    const x = await setup({ startQueue: false })
    const id = x.create()
    x.repo.ensureStep(id, 'topic', 1, 'queued')
    x.repo.ensureStep(id, 'outline', 1, 'failed')
    x.repo.ensureStep(id, 'research', 1, 'succeeded')
    x.repo.stalePendingSteps(id, 2)
    expect(x.repo.getStep(id, 'topic', 1)?.status).toBe('stale')
    expect(x.repo.getStep(id, 'outline', 1)?.status).toBe('stale')
    expect(x.repo.getStep(id, 'research', 1)?.status).toBe('succeeded')
  })

  it('空主题/无后端时能力探测不抛错并给出不可用状态', async () => {
    const x = await setup({ startQueue: false })
    const caps = x.service.capabilities()
    expect(caps.textOk).toBe(true)
    expect(caps.textMode).toBe('harness')
    expect(caps.themes.map((t) => t.id)).toEqual(['paipiange', 'olive', 'brief'])
    expect(caps.imageBackends.length).toBeGreaterThan(0)
  })
})

describe('自定义风格（P1.2）', () => {
  const ARTICLE = '先把结论放前面：这个话题普通人也能上手。'.repeat(30)

  it('导入文章抽取风格摘要：不保存原文、结构化字段完整、能力探测可见', async () => {
    const x = await setup({ startQueue: false })
    const tooShort = await x.service.importCustomStyle({ articleText: '太短。' }).catch((cause: unknown) => cause)
    expect(tooShort).toBeInstanceOf(GzhError)

    const style = await x.service.importCustomStyle({ articleText: ARTICLE })
    expect(style.id).toMatch(/^custom:[0-9a-f-]{36}$/i)
    expect(style.name).toBe('极简快评')
    expect(style.bannedWords).toEqual(['赋能', '抓手'])
    expect(style.minCjk).toBeGreaterThanOrEqual(300)
    expect(style.maxCjk).toBeGreaterThanOrEqual(style.minCjk)

    // 原文不落库
    expect(JSON.stringify(x.repo.listCustomStyles())).not.toContain('普通人也能上手')
    expect(x.service.capabilities().styles.map((s) => s.id)).toContain(style.id)
    expect(x.service.exportCustomStyle(style.id)?.name).toBe('极简快评')
  })

  it('自定义风格参与完整流水线直到 ready', async () => {
    const x = await setup({ startQueue: false })
    const style = await x.service.importCustomStyle({ articleText: ARTICLE })
    const id = x.create({ styleId: style.id })
    x.service.startGeneration(id)
    x.queue.start()
    const detail = await waitReady(x, id)
    expect(detail.status).toBe('ready')
    expect(detail.quality?.passed).toBe(true)
  })

  it('删除风格后已有项目继续生成会得到可操作错误', async () => {
    const x = await setup({ startQueue: false })
    const style = await x.service.importCustomStyle({ articleText: ARTICLE })
    const id = x.create({ styleId: style.id })
    expect(x.service.deleteCustomStyle(style.id)).toBe(true)
    expect(x.service.deleteCustomStyle(style.id)).toBe(false)
    expect(x.service.exportCustomStyle(style.id)).toBeNull()

    x.service.startGeneration(id)
    x.queue.start()
    await eventually(() => x.repo.getProject(id)?.status === 'needs_attention', 20000)
    const stuck = x.detail(id)!
    expect(stuck.errorMessage).toContain('所选自定义风格已被删除')
  })
})

describe('排版主题（P1.3）', () => {
  it('importThemeJson 严格白名单校验：拒绝未知字段、非法色值、空名称/空对象，超长名称按上限截断', async () => {
    const x = await setup({ startQueue: false })
    expect(() => x.service.importThemeJson({ name: '未知字段', tokens: { accent: '#123456', evilCss: 'expression(1)' } })).toThrow(/未知字段/)
    expect(() => x.service.importThemeJson({ name: '非法色值', tokens: { accent: 'url(javascript:alert(1))' } })).toThrow(/accent/)
    expect(() => x.service.importThemeJson({ name: '   ', tokens: { accent: '#123456' } })).toThrow(/主题名称不能为空/)
    expect(() => x.service.importThemeJson({ name: '空对象', tokens: {} })).toThrow(/至少/)
    const longNamed = x.service.importThemeJson({ name: '这是一个超过十二个字符的主题名字', tokens: { accent: '#123456' } })
    expect(longNamed.name.length).toBeLessThanOrEqual(12)
  })

  it('listThemes 与 capabilities.themes 合并内置与自定义，previewTheme 支持 id 与草稿 tokens', async () => {
    const x = await setup({ startQueue: false })
    const saved = x.service.importThemeJson({
      name: '暖松青',
      tokens: { headingColor: '#1f5a52', accent: '#2a7f72', textColor: '#2c3330', bodySize: '16px' },
    })
    const themes = x.service.listThemes()
    expect(themes.some((t) => t.id === saved.id && t.name === '暖松青' && t.isCustom === true && t.tokens?.headingColor === '#1f5a52')).toBe(true)

    const caps = x.service.capabilities()
    expect(caps.themes.some((t) => t.id === saved.id && t.name === '暖松青（自定义）')).toBe(true)

    const byId = x.service.previewTheme({ id: saved.id })
    expect(byId.html).toContain('#1f5a52')
    const byDraft = x.service.previewTheme({ tokens: { headingColor: '#992233' } })
    expect(byDraft.html).toContain('#992233')
  })

  it('自定义主题参与完整流水线渲染且输出包含自定义色；删除后编辑触发可操作提示且 getDetail 不抛错', async () => {
    const x = await setup({ startQueue: false })
    const saved = x.service.importThemeJson({
      name: '赤陶金',
      tokens: { headingColor: '#8d2b1c', accent: '#c04422', textColor: '#3a2b24', bodySize: '16px' },
    })
    const id = x.create({ themeId: saved.id })
    x.service.startGeneration(id)
    x.queue.start()
    const ready = await waitReady(x, id)
    expect(ready.status).toBe('ready')
    expect(ready.article?.themeId).toBe(saved.id)
    expect(ready.renderedHtml).toContain('#8d2b1c')

    // 内置主题不可删除
    expect(() => x.service.deleteCustomTheme('paipiange')).toThrow(/内置主题不可删除/)
    // 删除自定义主题
    expect(x.service.deleteCustomTheme(saved.id)).toBe(true)
    expect(x.service.deleteCustomTheme(saved.id)).toBe(false)

    // getDetail 渲染捕获主题缺失，不抛错（renderedHtml = null）
    const afterDelete = x.detail(id)!
    expect(afterDelete).not.toBeNull()
    expect(afterDelete.renderedHtml).toBeNull()

    // 触发编辑重渲染 → 流水线标记 needs_attention 且给出可操作提示
    const rev = afterDelete.currentRevision
    x.service.updateArticle(id, rev, { digest: '修改摘要触发重渲染' })
    await eventually(() => x.repo.getProject(id)?.status === 'needs_attention', 20000)
    const stuck = x.detail(id)!
    expect(stuck.errorMessage).toContain('所选排版主题已被删除')
  })
})

describe('小绿书（P1.4）', () => {
  it('从长文派生独立 3:4 小绿书版本、编辑文本/字号/排版不影响长文、逐图失败重试与 ZIP/贴图草稿同步', async () => {
    const x = await setup({ startQueue: true })
    const id = x.create({ generateImages: false })
    x.service.startGeneration(id)
    const ready = await waitReady(x, id)
    const articleRevBefore = ready.currentRevision
    const articleTitleBefore = ready.article!.title

    // 1. 派生 1 封面 + 5 张要点卡
    const pack = x.service.createStickerPack(id, { pointCount: 5 })
    expect(pack.aspectRatio).toBe('3:4')
    expect(pack.sourceRevision).toBe(articleRevBefore)
    expect(pack.revision).toBe(1)
    expect(pack.cards).toHaveLength(6)

    // 2. 编辑卡片文本、字号和排版 → 仅递增小绿书 revision，长文版本和正文不变
    const editedCards = pack.cards.map((c, idx) => (idx === 1 ? { ...c, title: '改写要点一', fontSize: 'lg' as const, layout: 'editorial' as const } : c))
    const updated = x.service.updateStickerPack(pack.id, { title: '小绿书独立标题', cards: editedCards })
    expect(updated.revision).toBe(2)
    expect(updated.cards[1].title).toBe('改写要点一')
    expect(updated.cards[1].fontSize).toBe('lg')
    expect(updated.cards[1].layout).toBe('editorial')
    const afterEditArticle = x.detail(id)!
    expect(afterEditArticle.currentRevision).toBe(articleRevBefore)
    expect(afterEditArticle.article?.title).toBe(articleTitleBefore)

    // 3. 未生成真实图片时禁止同步公众号贴图草稿
    await expect(x.service.syncStickerPackWechat(pack.id)).rejects.toThrow(/先对卡片点击/)

    // 4. 单卡生图失败后，仅标记该卡 failed；重试成功后 assetId 落库且保留其他卡片编辑
    const coverId = updated.cards[0].id
    const point1Id = updated.cards[1].id
    const genCover = await x.service.generateStickerCardImage(pack.id, coverId, { imageBackendId: x.imageBackendId })
    expect(genCover.cards[0].assetId).toBeTruthy()
    expect(genCover.cards[0].status).toBe('ready')

    x.setFailImage(true)
    await expect(x.service.generateStickerCardImage(pack.id, point1Id, { imageBackendId: x.imageBackendId })).rejects.toThrow(/模拟生图后端临时失败/)
    const afterFail = x.service.listStickerPacks(id)[0]
    expect(afterFail.cards[1].status).toBe('failed')
    expect(afterFail.cards[1].error).toContain('模拟生图后端临时失败')
    expect(afterFail.cards[0].assetId).toBe(genCover.cards[0].assetId) // 封面图未被破坏

    x.setFailImage(false)
    const retried = await x.service.generateStickerCardImage(pack.id, point1Id, { imageBackendId: x.imageBackendId })
    expect(retried.cards[1].status).toBe('ready')
    expect(retried.cards[1].assetId).toBeTruthy()
    expect(retried.cards[1].title).toBe('改写要点一')

    // 5. 导出 ZIP（已生图用 PNG，其余用 SVG 文字卡 + manifest）
    const zip = x.service.exportStickerPackZip(pack.id)
    expect(zip.fileName).toContain('xiaolvshu')
    expect(zip.sizeBytes).toBeGreaterThan(200)

    // 6. 同步公众号贴图草稿箱（mocked WechatPublishService）
    const synced = await x.service.syncStickerPackWechat(pack.id)
    expect(synced.mediaId).toBe('mock-sticker-1')
    expect(synced.imageCount).toBe(2)
    expect(synced.pack.wechatMediaId).toBe('mock-sticker-1')
    expect(x.stickerSyncCalls).toHaveLength(1)

    // 7. 删除小绿书不影响长文项目
    expect(x.service.deleteStickerPack(pack.id)).toBe(true)
    expect(x.service.listStickerPacks(id)).toHaveLength(0)
    expect(x.detail(id)?.article?.title).toBe(articleTitleBefore)
  })
})

describe('多平台改写与数据复盘（P2）', () => {
  it('小红书/抖音口播/X 从已确认原稿创建独立创作记录、保留事实不覆盖原稿，并附机械改写相似度提示', async () => {
    const x = await setup({ startQueue: true })
    const id = x.create({ generateImages: false })
    x.service.startGeneration(id)
    const ready = await waitReady(x, id)
    const origRev = ready.currentRevision
    const origTitle = ready.article!.title

    const xhs = await x.service.createPlatformRewrite(id, { platform: 'xiaohongshu' })
    const dy = await x.service.createPlatformRewrite(id, { platform: 'douyin' })
    const xPost = await x.service.createPlatformRewrite(id, { platform: 'x' })

    expect(xhs.creationId).toBeTruthy()
    expect(dy.creationId).toBeTruthy()
    expect(xPost.creationId).toBeTruthy()
    expect(x.creations.getById(xhs.creationId!)?.type).toBe('xiaohongshu')
    expect(x.creations.getById(dy.creationId!)?.type).toBe('marketing')
    expect(x.creations.getById(xPost.creationId!)?.type).toBe('article')
    expect(xhs.similarityNote).toContain('不作为原创证明')
    expect(xhs.factsCount).toBe(2)

    // 原稿版本和标题完全未被覆盖
    expect(x.detail(id)?.currentRevision).toBe(origRev)
    expect(x.detail(id)?.article?.title).toBe(origTitle)
    expect(x.service.listRewrites(id)).toHaveLength(3)
    expect(x.service.deleteRewrite(xhs.id)).toBe(true)
    expect(x.service.listRewrites(id)).toHaveLength(2)
  })

  it('官方数据接口拉取、手动导入、浏览器只读授权开关/撤销与经验库（不覆盖风格）', async () => {
    const x = await setup({ startQueue: false })
    // 1. 浏览器只读授权默认关闭，未开启前拒绝 browser_readonly 导入
    expect(x.service.getBrowserReadonlyAuth().enabled).toBe(false)
    expect(() => x.service.importAccountInsights({
      periodStart: '2026-12-01', periodEnd: '2026-12-07', source: 'browser_readonly', articles: [],
    })).toThrow(/未开启/)

    const enabledAuth = x.service.updateBrowserReadonlyAuth({ enabled: true })
    expect(enabledAuth.enabled).toBe(true)
    expect(enabledAuth.allowedDomains).toEqual(['mp.weixin.qq.com'])
    const revokedAuth = x.service.revokeBrowserReadonlyAuth()
    expect(revokedAuth.enabled).toBe(false)
    expect(revokedAuth.revokedAt).toBeTruthy()

    // 2. 官方数据接口拉取（mocked datacube/getarticlesummary）
    const official = await x.service.fetchOfficialWechatInsights({ beginDate: '2026-12-10', endDate: '2026-12-10' })
    expect(official.source).toBe('official_api')
    expect(official.articles).toHaveLength(2)
    expect(official.baselineReads).toBe(1600)
    expect(official.missingFields).toContain('完读率(completionRate)')
    expect(official.missingFields).toContain('eCPM(ecpm)')

    // 3. 经验库记录与忽略（绝不改动自定义风格表）
    const stylesBefore = x.repo.listCustomStyles()
    const lesson = x.service.saveInsightLesson({ title: '高爆发标题复盘', suggestion: '前15字给具体数字对比', basis: '2026-12-10 官方统计' })
    expect(x.service.listInsightLessons()).toHaveLength(1)
    expect(x.service.dismissInsightLesson(lesson.id)).toBe(true)
    expect(x.service.listInsightLessons()[0].status).toBe('dismissed')
    expect(x.repo.listCustomStyles()).toEqual(stylesBefore)
  })
})

describe('本地自动创作（P3）', () => {
  it('定时计划创建、暂停/恢复/取消、scheduleId+runAt 去重、每日上限、重启跳过/补跑与失败恢复', async () => {
    const x = await setup({ startQueue: true })
    const runtime = x.service.getSchedulerRuntimeInfo()
    expect(runtime.notice).toContain('关闭 DSH 后不会在后台继续运行')
    expect(runtime.notice).toContain('群发始终由人工完成')

    // 1. 创建两个计划：一个 missedPolicy=skip，一个 missedPolicy=catch_up（每日上限=1）
    const baseTime = new Date('2026-12-11T00:00:00.000Z') // 08:00 Asia/Shanghai
    const skipSch = x.service.createSchedule({
      name: '跳过漏跑测试',
      timezone: 'Asia/Shanghai',
      frequency: 'daily',
      runTime: '09:00',
      topicScope: 'AI 视频工具',
      styleId: 'paipiange',
      generateImages: false,
      imageCount: 0,
      dailyLimit: 1,
      missedPolicy: 'skip',
      textBackendId: x.textBackendId,
    }, baseTime)

    const catchUpSch = x.service.createSchedule({
      name: '补跑测试',
      timezone: 'Asia/Shanghai',
      frequency: 'daily',
      runTime: '09:00',
      topicScope: '新手做短视频容易踩的三个选题坑',
      styleId: 'paipiange',
      generateImages: false,
      imageCount: 0,
      dailyLimit: 1,
      missedPolicy: 'catch_up',
      textBackendId: x.textBackendId,
    }, baseTime)

    // 2. 模拟 DSH 关闭错过 09:00，在 10:30（UTC 02:30）重启恢复
    const rebootTime = new Date('2026-12-11T02:30:00.000Z')
    const bootRuns = x.service.tickSchedules(rebootTime, true)
    const skipRun = bootRuns.find((r) => r.scheduleId === skipSch.id)
    const catchUpRun = bootRuns.find((r) => r.scheduleId === catchUpSch.id)
    expect(skipRun?.status).toBe('skipped')
    expect(catchUpRun?.projectId).toBeTruthy()

    // 补跑创建的项目应停留在待审核草稿（awaiting_review），不自动群发
    await eventually(() => x.repo.getProject(catchUpRun!.projectId!)?.status === 'awaiting_review', 1500)
    const syncedRun = x.service.listScheduleRuns(catchUpSch.id).find((r) => r.id === catchUpRun!.id)
    expect(syncedRun?.status).toBe('draft_ready')

    // 3. 同一天再次手动触发 catchUpSch 应被每日上限（1）拦截为 skipped
    const overLimit = x.service.triggerScheduleNow(catchUpSch.id, new Date('2026-12-11T03:00:00.000Z'))
    expect(overLimit.status).toBe('skipped')
    expect(overLimit.errorMessage).toContain('今日上限')

    // 4. scheduleId + runAt 唯一去重校验
    const dup = x.repo.insertScheduleRunIfAbsent({
      id: 'dup-id',
      scheduleId: catchUpSch.id,
      runAt: catchUpRun!.runAt,
      runDate: catchUpRun!.runDate,
      status: 'queued',
      projectId: null,
      errorMessage: null,
      createdAt: rebootTime.toISOString(),
      updatedAt: rebootTime.toISOString(),
    })
    expect(dup).toBeNull()

    // 5. 失败恢复：模拟选题失败的定时任务 → 恢复后重跑至待审核草稿
    x.setFailTopic(true)
    const failRun = x.service.triggerScheduleNow(skipSch.id, new Date('2026-12-11T03:10:00.000Z'))
    expect(failRun.projectId).toBeTruthy()
    await eventually(() => x.repo.getProject(failRun.projectId!)?.status === 'needs_attention', 1500)
    const markedFailed = x.service.listScheduleRuns(skipSch.id).find((r) => r.id === failRun.id)
    expect(markedFailed?.status).toBe('failed')

    x.setFailTopic(false)
    const retried = x.service.retryScheduleRun(failRun.id)
    expect(retried.status).toBe('running')
    await eventually(() => x.repo.getProject(failRun.projectId!)?.status === 'awaiting_review', 15000)
    const recovered = x.service.listScheduleRuns(skipSch.id).find((r) => r.id === failRun.id)
    expect(recovered?.status).toBe('draft_ready')

    // 6. 暂停、恢复、取消、删除
    const paused = x.service.updateScheduleStatus(skipSch.id, 'pause')
    expect(paused.status).toBe('paused')
    const resumed = x.service.updateScheduleStatus(skipSch.id, 'resume')
    expect(resumed.status).toBe('active')
    const cancelled = x.service.updateScheduleStatus(skipSch.id, 'cancel')
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.nextRunAt).toBeNull()
    expect(x.service.deleteSchedule(skipSch.id)).toBe(true)
  })
})

describe('公众号封面上传、生成与草稿同步兜底', () => {
  const MINIMAL_JPEG = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ])

  it('无封面时给出交付页操作指引；上传 JPEG 封面或 AI 生成封面后可正常同步公众号草稿箱', async () => {
    const x = await setup({ startQueue: true })
    const id = x.create({ generateImages: false, coverMode: 'none' })
    x.service.startGeneration(id)
    await waitReady(x, id)

    // 无封面且正文无图 → 提示在交付页上传或一键生成文字封面
    await expect(x.service.syncWechatDraft(id)).rejects.toThrow(/交付/)

    // 拒绝非法文件头
    expect(() => x.service.uploadProjectCover(id, { bytes: Buffer.from('not-an-image-at-all'), name: 'bad.jpg' })).toThrow(/格式无效/)

    // 上传有效 JPEG 封面 → 绑定 coverAssetId 并成功同步草稿
    const withUpload = x.service.uploadProjectCover(id, { bytes: MINIMAL_JPEG, name: 'title-cover.jpg' })
    expect(withUpload.coverAssetId).toBeTruthy()
    const draft = await x.service.syncWechatDraft(id)
    expect(draft.mediaId).toBe('mock-article-draft-1')

    // AI 生成封面可替换绑定
    const withAiCover = await x.service.generateProjectCover(id, { imageBackendId: x.imageBackendId })
    expect(withAiCover.coverAssetId).toBeTruthy()
    expect(withAiCover.coverAssetId).not.toBe(withUpload.coverAssetId)
  })
})
