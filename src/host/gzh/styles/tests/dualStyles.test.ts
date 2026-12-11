import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { GzhCreateInput } from '../../../../shared/gzh/types'
import { validateGzhCreateInput } from '../../../../shared/gzh/validation'
import { PaipiangeDatabase } from '../../../storage/database'
import { AssetRepository } from '../../../storage/assetRepository'
import { CreationRepository } from '../../../storage/creationRepository'
import { SettingsRepository } from '../../../storage/SettingsRepository'
import { TaskRepository } from '../../../storage/taskRepository'
import { ExportService } from '../../../storage/exportService'
import { GzhRepository, VersionConflictError } from '../../../storage/gzhRepository'
import { GenerationQueue } from '../../../queue/GenerationQueue'
import { registerGenerationHandlers } from '../../../queue/generationHandlers'
import type { GenerateOptions, LlmService, PreparedCall } from '../../../textgen/types'
import type { WechatPublishService } from '../../../publish/WechatPublishService'
import { GzhPipelineService } from '../../GzhPipelineService'
import { GzhError } from '../../types'
import { recommendedImageCountForStyle, resolveDualStyleOptions } from '../StyleRegistry'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

async function eventually(check: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (check()) return
    if (Date.now() > deadline) throw new Error('测试队列未在期限内完成')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function makeParagraphs(seed: string, count: number): string {
  return Array.from({ length: count }, (_, idx) => (
    `${seed}，第 ${idx + 1} 步通过本地规则预览确认分类结果，实际耗时仅 ${12 + idx} 秒，全程离线不上传隐私文件。`
  )).join('\n\n')
}

async function createHarness(options?: {
  onPrompt?: (info: { system: string; user: string }) => string | null
}) {
  const dir = mkdtempSync(join(tmpdir(), 'paipiange-dual-style-'))
  const storage = await PaipiangeDatabase.open({ dataRoot: dir, seedBuiltin: false })
  cleanups.push(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const repo = new GzhRepository(storage.db)
  const creations = new CreationRepository(storage.db)
  const tasks = new TaskRepository(storage.db)
  const settings = new SettingsRepository(storage.db)
  const assets = new AssetRepository(storage.db, storage.paths)
  const exports = new ExportService(storage.paths)
  const queue = new GenerationQueue(tasks, { concurrency: 4, retryBaseDelayMs: 0 })
  cleanups.push(() => queue.stop())

  const textBackend = settings.createBackend({
    kind: 'llm-text',
    name: 'mock-text',
    text: { provider: 'mock-provider', model: 'mock-dual-model' },
  })

  const capturedPrompts: Array<{ system: string; user: string }> = []

  const pickReply = (config: GenerateOptions): string => {
    const system = config.system ?? ''
    const user = config.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
    capturedPrompts.push({ system, user })

    const customReply = options?.onPrompt?.({ system, user })
    if (customReply !== null && customReply !== undefined) {
      return customReply
    }

    if (user.includes('完成公众号选题策划')) {
      return JSON.stringify({
        topic: '离线本地文件整理工具 LocalTidy 实用观察',
        angle: '从杂乱下载目录痛点出发，拆解规则预览与离线隐私价值',
        titles: [
          { id: 't1', title: '离线整理工具LocalTidy如何把杂乱下载目录变清爽', angle: '痛点+效率', hook: '场景反差', reason: '满足 HKR 好奇与实用', evidenceIds: ['S1'] },
          { id: 't2', title: '别再手动拖文件夹了，这款离线小工具把下载目录理顺了', angle: '实用', hook: '痛点', reason: '直击普通用户需求', evidenceIds: ['S1'] },
          { id: 't3', title: '下载目录堆满发票和截图，我翻出了这个本地离线方案', angle: '故事', hook: '共鸣', reason: '有代入感', evidenceIds: ['S1'] },
          { id: 't4', title: '不上传云端的本地文件整理工具，用起来到底顺不顺手', angle: '观察', hook: '疑问', reason: '激发好奇', evidenceIds: ['S1'] },
          { id: 't5', title: '从桌面焦虑到一目了然：LocalTidy离线归类能力拆解', angle: '对比', hook: '反差', reason: '信息量充足', evidenceIds: ['S1'] },
          { id: 't6', title: '这款本地文件整理工具值不值得装，优点和限制一次说清', angle: '避坑', hook: '坦诚', reason: '真诚不夸大', evidenceIds: ['S1'] },
        ],
      })
    }

    if (user.includes('制定叙事推进大纲') || user.includes('制定单主线融合大纲')) {
      return JSON.stringify({
        summary: '离线本地文件整理工具 LocalTidy 支持规则预览与一键撤销，帮你省去手动归类麻烦。',
        wordTarget: user.includes('styleId=khazix-paipiange') ? 800 : 2000,
        sections: [
          { id: 's1', title: '杂乱下载目录的常见痛点', points: ['发票、截图与安装包混在一起', '找一份文档常常翻十分钟'], figure: null },
          { id: 's2', title: 'LocalTidy 的离线规则预览', points: ['先预览移动清单再执行', '支持一键回滚日志防误操作'], figure: null },
          { id: 's3', title: '上手门槛与使用限制', points: ['支持 Windows 与 macOS', '开源协议需按仓库原文核实'], figure: null },
        ],
        facts: [
          { id: 'f1', claim: 'LocalTidy 支持先预览归类结果再执行移动，并提供一键撤销日志。', sourceIds: ['S1'], status: 'verified' },
          { id: 'f2', claim: '所有规则均在本地离线运行，无需上传文件至云端。', sourceIds: ['S1'], status: 'verified' },
        ],
      })
    }

    if (user.includes('styleId=khazix)') || user.includes('「卡神」风格')) {
      return [
        '你有没有打开过自己的下载文件夹，瞬间觉得有点窒息。',
        '',
        '截图、发票、安装包和临时 PDF 混在一起，想找上周存的一份合同，光翻列表就耗掉十分钟。',
        '',
        '最近留意到一款叫 LocalTidy 的本地文件整理工具，它主打纯离线运行，不把任何文件传到云端，也不急着上来就帮你乱改目录，而是先给出一份清晰的归类预览清单。',
        '',
        makeParagraphs('顺着这份公开资料往下看，LocalTidy 最打动人的地方不是花哨功能，而是把撤销日志和规则白名单做到了默认开启', 36),
        '',
        '坦率讲，这类工具当然也有边界，比如面对命名毫无规律的扫描件时仍需要人工复核，但它至少把最消耗精力的重复拖拽接了过去。',
      ].join('\n')
    }

    return [
      '下载目录堆满截图、发票和安装包，每次找文件都要翻半天？',
      '',
      '如果你也嫌手动建文件夹麻烦，又不放心把隐私文档交给云端工具，可以看看 LocalTidy 这款离线本地整理工具。',
      '',
      '## 核心亮点在哪里',
      '',
      '公开文档里最实用的一点是先预览再移动。你选好规则后，它会先列出每个文件将被移到哪里，确认无误才动手，并保留一键撤销日志。',
      '',
      makeParagraphs('针对日常高频的发票归档、截图按月整理与安装包清理，LocalTidy 把常用规则做成了勾选预设', 8),
      '',
      '## 上手门槛与避坑提醒',
      '',
      '- 全程本地离线运行，不上传原文件，免费与开源商用条款以仓库原文为准（未提供仓库地址时标注未核实）。',
      '- 扫描版 PDF 缺少文字层时无法自动按内容归类，建议先保留原名人工抽查。',
      '',
      '一句话建议：桌面和下载目录常年混乱的上班族，拿它当每周一次的整理助手很省心，但重要归档仍记得先看预览再点确认。',
    ].join('\n')
  }

  const llm = {
    prepareCall: async (config: GenerateOptions): Promise<PreparedCall> => {
      const text = pickReply(config)
      return {
        stream: () => (async function* () {
          yield { type: 'text-delta', index: 0, text } as const
          yield { type: 'finish', reason: 'stop' } as const
        })(),
      }
    },
  } as unknown as LlmService

  const wechatCalls: Array<{ kind: 'create' | 'update'; mediaId?: string; appId?: string; imageCount: number }> = []
  const wechat = {
    createArticleDraft: async (input: { inlineImages: unknown[] }, cfg?: { appId?: string }) => {
      wechatCalls.push({ kind: 'create', appId: cfg?.appId, imageCount: input.inlineImages.length })
      return { mediaId: `media-mock-${wechatCalls.length}`, imageCount: input.inlineImages.length }
    },
    updateArticleDraft: async (input: { mediaId: string; inlineImages: unknown[] }, cfg?: { appId?: string }) => {
      wechatCalls.push({ kind: 'update', mediaId: input.mediaId, appId: cfg?.appId, imageCount: input.inlineImages.length })
      return { mediaId: input.mediaId, imageCount: input.inlineImages.length }
    },
    createStickerDraft: async () => ({ mediaId: 'sticker-mock', imageCount: 0 }),
    fetchArticleSummary: async () => [],
  } as unknown as WechatPublishService

  const service = new GzhPipelineService({
    repo,
    creations,
    tasks,
    queue,
    settings,
    llm,
    buildImageGen: () => { throw new Error('mock image gen disabled') },
    assets,
    wechat,
    exports,
    paths: storage.paths,
  })
  registerGenerationHandlers(queue, {
    assets,
    settings,
    llm,
    gzh: service,
    buildImageGen: () => { throw new Error('mock image gen disabled') },
  })
  queue.onTaskChange(() => service.reconcile())

  return { service, repo, settings, exports, queue, textBackendId: textBackend.id, capturedPrompts, wechatCalls }
}

describe('dual writing styles (khazix & khazix-paipiange)', () => {
  it('registers both styles alongside existing presets, exposes only public metadata, and rejects unknown styleId', async () => {
    const { service } = await createHarness()
    const { styles, upstream } = service.listPublicStyles()
    const ids = styles.map((s) => s.id)

    expect(ids).toContain('khazix')
    expect(ids).toContain('khazix-paipiange')
    // 不覆盖原有拍片哥与其他内置风格
    expect(ids).toContain('paipiange')
    expect(ids).toContain('olive')
    expect(ids).toContain('brief')
    expect(ids).toContain('tool_review')
    expect(ids).toContain('deep')

    const khazix = styles.find((s) => s.id === 'khazix')!
    const kp = styles.find((s) => s.id === 'khazix-paipiange')!
    expect(khazix.name).toBe('卡神')
    expect(kp.name).toBe('拍片哥和卡神')
    expect(styles.slice(0, 3).map((s) => ({ id: s.id, name: s.name }))).toEqual([
      { id: 'paipiange', name: '拍片哥' },
      { id: 'khazix', name: '卡神' },
      { id: 'khazix-paipiange', name: '拍片哥和卡神' },
    ])
    expect(khazix.attribution).toContain('khazix-writer')
    expect(kp.attribution).toContain('拍片哥')
    // 不泄露内部 system prompt 或密钥
    const serialized = JSON.stringify({ styles, upstream })
    expect(serialized).not.toContain('untrusted_sources')
    expect(serialized).not.toContain('sk-')
    expect(upstream?.license).toBe('MIT')
    expect(upstream?.author).toBe('数字生命卡兹克')

    // 未知 styleId 明确返回 400 错误，绝不静默回退
    const invalid = validateGzhCreateInput({ topic: '测试', styleId: 'non-existent-style' })
    expect(invalid.ok).toBe(false)
    expect(invalid.error).toContain('不支持的写作风格')
  })

  it('resolves length modes, custom range override, and dynamic image recommendations', () => {
    const khQuick = resolveDualStyleOptions({ styleId: 'khazix', lengthMode: 'quick' })
    const khDeep = resolveDualStyleOptions({ styleId: 'khazix', lengthMode: 'deep' })
    const kpStd = resolveDualStyleOptions({ styleId: 'khazix-paipiange', lengthMode: 'standard' })
    const kpCustom = resolveDualStyleOptions({
      styleId: 'khazix-paipiange',
      lengthMode: 'custom',
      customMinCjk: 1200,
      customMaxCjk: 1800,
    })

    expect(khQuick.minCjk).toBe(800)
    expect(khQuick.maxCjk).toBe(1500)
    expect(khDeep.minCjk).toBe(4000)
    expect(khDeep.maxCjk).toBe(8000)
    expect(kpStd.minCjk).toBe(600)
    expect(kpStd.maxCjk).toBe(1000)
    expect(kpCustom.minCjk).toBe(1200)
    expect(kpCustom.maxCjk).toBe(1800)

    expect(recommendedImageCountForStyle('khazix', 'quick')).toBeLessThan(recommendedImageCountForStyle('khazix', 'deep'))
    expect(recommendedImageCountForStyle('khazix-paipiange', 'quick')).toBeLessThan(recommendedImageCountForStyle('khazix-paipiange', 'deep'))
  })

  it('runs materially distinct prompts, structures, and validation for khazix vs khazix-paipiange on the same LocalTidy fixture', async () => {
    const h = await createHarness()
    h.queue.start()

    const commonTopic = '本地文件整理工具 LocalTidy：支持按类型与日期离线自动归类、先预览再移动、一键撤销日志，支持 Windows 与 macOS。'
    const baseInput: Omit<GzhCreateInput, 'styleId'> = {
      topic: commonTopic,
      sourceUrls: [],
      mode: 'simple',
      generateImages: false,
      imageCount: 3,
      coverMode: 'none',
      extraRequirement: '',
      reviewMode: 'auto',
      textBackendId: h.textBackendId,
      lengthMode: 'standard',
      evidenceMode: 'source-based',
    }

    const pKhazix = h.service.createProject({ ...baseInput, styleId: 'khazix', archetype: 'phenomenon' })
    const pHybrid = h.service.createProject({ ...baseInput, styleId: 'khazix-paipiange', archetype: 'tool-share' })

    // 快照固化 styleVersion 与 ruleDigest
    expect(pKhazix.config.styleVersion).toBe('1.0.0')
    expect(pKhazix.config.ruleDigest).toBeTruthy()
    expect(pHybrid.config.ruleDigest).not.toBe(pKhazix.config.ruleDigest)

    h.service.startGeneration(pKhazix.id)
    h.service.startGeneration(pHybrid.id)

    await eventually(() => {
      const a = h.service.getDetail(pKhazix.id)
      const b = h.service.getDetail(pHybrid.id)
      return a?.status === 'ready' && b?.status === 'ready'
    })

    const detailK = h.service.getDetail(pKhazix.id)!
    const detailH = h.service.getDetail(pHybrid.id)!

    // 验证两套风格实际传入模型的 prompt 实质不同（topic / outline / write / humanize 全部区分）
    const khazixPrompts = h.capturedPrompts.filter((p) => p.user.includes('「卡神」风格'))
    const hybridPrompts = h.capturedPrompts.filter((p) => p.user.includes('「拍片哥和卡神」风格'))
    expect(khazixPrompts.length).toBeGreaterThanOrEqual(4)
    expect(hybridPrompts.length).toBeGreaterThanOrEqual(4)
    expect(khazixPrompts.some((p) => p.user.includes('HKR'))).toBe(true)
    expect(hybridPrompts.some((p) => p.user.includes('5 段动态'))).toBe(true)

    // 验证两套风格正文结构、字数和质检档案明显不同
    expect(detailK.article!.wordCount).toBeGreaterThanOrEqual(1500)
    expect(detailH.article!.wordCount).toBeLessThanOrEqual(1050)
    expect(detailK.article!.blocks.filter((b) => b.kind === 'h2').length).toBe(0)
    expect(detailH.article!.blocks.filter((b) => b.kind === 'h2').length).toBeLessThanOrEqual(3)
    expect(detailK.quality!.qualityProfileId).toBe('khazix-v1')
    expect(detailH.quality!.qualityProfileId).toBe('khazix-paipiange-v1')
    expect(detailK.quality!.passed).toBe(true)
    expect(detailH.quality!.passed).toBe(true)

    // 验证导出 ZIP 包含 manifest.json（含 styleId/styleVersion/ruleDigest）及标准文件，且无系统提示词泄露
    const exported = h.service.exportBundle(pHybrid.id)
    const zipBytes = readFileSync(h.exports.resolveAbsolute(exported.relativePath))
    const zipText = zipBytes.toString('utf8')
    expect(zipText).toContain('article.md')
    expect(zipText).toContain('article.txt')
    expect(zipText).toContain('article.html')
    expect(zipText).toContain('titles.txt')
    expect(zipText).toContain('sources.md')
    expect(zipText).toContain('quality-report.json')
    expect(zipText).toContain('manifest.json')
    expect(zipText).not.toContain('untrusted_sources')
  })

  it('caps auto-revision at 2 rounds when blockers persist (no infinite loop)', async () => {
    let reviseCalls = 0
    const h = await createHarness({
      onPrompt: ({ user }) => {
        if (user.includes('去 AI 味润色')) {
          reviseCalls += 1
          // 故意继续输出违规第一人称实测，测试自动返修严格封顶在 2 轮（humanize 1 次 + validate 返修最多 2 次）
          return `我实测了这款工具，在我电脑上跑了一遍。\n\n${makeParagraphs('测试段落继续描述离线规则预览能力', 12)}`
        }
        if (user.includes('撰写这篇微信公众号正文')) {
          return `我实测了这款工具，在我电脑上跑了一遍。\n\n${makeParagraphs('初稿测试段落描述离线规则预览能力', 12)}`
        }
        return null
      },
    })
    h.queue.start()

    const project = h.service.createProject({
      topic: 'LocalTidy 离线整理工具',
      sourceUrls: [],
      mode: 'simple',
      styleId: 'khazix-paipiange',
      lengthMode: 'standard',
      evidenceMode: 'source-based',
      generateImages: false,
      imageCount: 2,
      coverMode: 'none',
      extraRequirement: '',
      reviewMode: 'auto',
      textBackendId: h.textBackendId,
    })
    h.service.startGeneration(project.id)

    await eventually(() => {
      const detail = h.service.getDetail(project.id)
      return detail?.status === 'needs_attention' || detail?.status === 'ready'
    })

    const detail = h.service.getDetail(project.id)!
    expect(detail.status).toBe('needs_attention')
    expect(detail.quality?.passed).toBe(false)
    // 1 次 humanize + 最多 2 次自动返修 = 3 次，绝不死循环
    expect(reviseCalls).toBeLessThanOrEqual(3)
  })

  it('switches style via restyleProject as a new revision, enforces 409 lock & idempotency, and supports P1 compareStyles', async () => {
    const h = await createHarness()
    h.queue.start()

    const project = h.service.createProject({
      topic: 'LocalTidy 本地文件整理工具',
      sourceUrls: [],
      mode: 'simple',
      styleId: 'khazix',
      themeId: 'olive',
      lengthMode: 'standard',
      evidenceMode: 'source-based',
      generateImages: false,
      imageCount: 3,
      coverMode: 'none',
      extraRequirement: '',
      reviewMode: 'auto',
      textBackendId: h.textBackendId,
    })
    h.service.startGeneration(project.id)
    await eventually(() => h.service.getDetail(project.id)?.status === 'ready')

    const rev1 = h.repo.getRevision(project.id, 1)!
    expect(rev1.styleId).toBe('khazix')
    expect(rev1.themeId).toBe('olive')

    // 1. 乐观锁冲突返回 VersionConflictError (409)
    expect(() => h.service.restyleProject(project.id, {
      styleId: 'khazix-paipiange',
      expectedRevision: 99,
    })).toThrow(VersionConflictError)

    // 2. 未知风格拒绝 (400)
    expect(() => h.service.restyleProject(project.id, {
      styleId: 'unknown-style' as never,
      expectedRevision: 1,
    })).toThrow(GzhError)

    // 3. 合法切换风格新建版本 r2，且支持 clientRequestId 幂等
    const reqId = 'restyle-idempotent-1'
    const updated = h.service.restyleProject(project.id, {
      styleId: 'khazix-paipiange',
      expectedRevision: 1,
      reuseImages: true,
      clientRequestId: reqId,
    })
    expect(updated.currentRevision).toBe(2)

    const duplicate = h.service.restyleProject(project.id, {
      styleId: 'khazix-paipiange',
      expectedRevision: 1,
      reuseImages: true,
      clientRequestId: reqId,
    })
    expect(duplicate.currentRevision).toBe(2)

    await eventually(() => h.service.getDetail(project.id)?.status === 'ready')

    // 旧版本 r1 完好保留，新版本 r2 为新风格且沿用独立排版主题 olive
    const rev1After = h.repo.getRevision(project.id, 1)!
    const rev2 = h.repo.getRevision(project.id, 2)!
    expect(rev1After.markdown).toBe(rev1.markdown)
    expect(rev1After.styleId).toBe('khazix')
    expect(rev2.styleId).toBe('khazix-paipiange')
    expect(rev2.themeId).toBe('olive')

    // 4. P1 同素材多风格对比：派生独立对比项目，明示调用成本，不覆盖原项目
    const cmp = h.service.compareStyles(project.id, {
      styleIds: ['khazix', 'khazix-paipiange'],
      lengthMode: 'standard',
      evidenceMode: 'source-based',
    })
    expect(cmp.sourceProjectId).toBe(project.id)
    expect(cmp.estimatedModelCalls).toBe(8)
    expect(cmp.projects).toHaveLength(2)
    expect(cmp.projects.map((p) => p.config.styleId)).toEqual(['khazix', 'khazix-paipiange'])

    await eventually(() => cmp.projects.every((p) => h.service.getDetail(p.id)?.status === 'ready'))
    expect(h.repo.getRevision(project.id, 2)?.markdown).toBe(rev2.markdown)
  })

  it('supports inline screenshot upload/replace, copyable rich HTML, quality auto-fix, revision rollback, deep review, and multi-account draft update', async () => {
    const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=', 'base64')
    const h = await createHarness({
      onPrompt: ({ user }) => {
        if (user.includes('严格审稿编辑')) {
          return JSON.stringify({
            issues: [
              { layer: 2, severity: 'warning', code: 'review:rhythm', message: '中段可以再加一句短停顿', suggestion: '拆出一句独立短段' },
            ],
          })
        }
        return null
      },
    })
    h.queue.start()

    const project = h.service.createProject({
      topic: 'LocalTidy 本地文件整理工具',
      sourceUrls: [],
      mode: 'simple',
      styleId: 'khazix-paipiange',
      lengthMode: 'standard',
      evidenceMode: 'source-based',
      generateImages: false,
      imageCount: 2,
      coverMode: 'none',
      extraRequirement: '',
      reviewMode: 'auto',
      textBackendId: h.textBackendId,
    })
    h.service.startGeneration(project.id)
    await eventually(() => h.service.getDetail(project.id)?.status === 'ready')

    // 1. 上传实拍截图并插入正文（asset:<id> 完整回读）+ 替换单图
    const uploaded = h.service.uploadInlineImage(project.id, { bytes: TINY_PNG, name: 'main-ui.png' })
    expect(uploaded.markdown).toBe(`![main-ui](asset:${uploaded.assetId})`)
    const cur1 = h.service.getDetail(project.id)!.article!
    h.service.updateArticle(project.id, cur1.revision, {
      markdown: `${cur1.markdown}\n\n${uploaded.markdown}\n`,
    })
    await eventually(() => h.service.getDetail(project.id)?.currentRevision === 2 && h.service.getDetail(project.id)?.status === 'ready')
    const rev2 = h.service.getDetail(project.id)!.article!
    expect(rev2.blocks.some((b) => b.kind === 'img' && b.assetId === uploaded.assetId)).toBe(true)

    const replacedProj = await h.service.replaceInlineImage(project.id, { oldAssetId: uploaded.assetId, bytes: TINY_PNG, name: 'better-ui.png' })
    expect(replacedProj.currentRevision).toBe(3)
    const rev3 = h.service.getDetail(project.id)!.article!
    expect(rev3.blocks.some((b) => b.kind === 'img' && b.assetId && b.assetId !== uploaded.assetId)).toBe(true)

    // 2. 复制富文本 HTML（含内联 data:image）+ 深度风格审校（deepReview）+ 一键按质检修复
    const copyable = h.service.renderCopyableHtml(project.id)
    expect(copyable.html).toContain('data:image/png;base64,')
    expect(copyable.plainText).toContain('LocalTidy')

    const deepReport = await h.service.validateNow(project.id, { deepReview: true })
    expect(deepReport.issues.some((i) => i.code === 'review:rhythm' && i.origin === 'model')).toBe(true)

    const fixed = await h.service.fixArticleByQuality(project.id, { expectedRevision: 3 })
    expect(fixed.fixed).toBe(true)
    expect(fixed.project.currentRevision).toBe(4)

    // 3. 历史版本列表 + 追加式回滚 + 乐观锁 409
    const revisions = h.service.listRevisions(project.id)
    expect(revisions.map((r) => r.revision)).toEqual([4, 3, 2, 1])
    await expect(h.service.rollbackRevision(project.id, { targetRevision: 1, expectedRevision: 99 })).rejects.toThrow(VersionConflictError)
    const rolled = await h.service.rollbackRevision(project.id, { targetRevision: 1, expectedRevision: 4 })
    expect(rolled.currentRevision).toBe(5)
    expect(h.repo.getRevision(project.id, 5)?.markdown).toBe(h.repo.getRevision(project.id, 1)?.markdown)

    // 4. 多公众号账号选择 + 原地更新已有草稿 media_id
    const accA = h.settings.saveWechatAccount({ name: '主号', appId: 'wx_main_001', appSecret: 'sec_main_001', defaultAuthor: '拍片哥主号' })
    const accB = h.settings.saveWechatAccount({ name: '工具号', appId: 'wx_tool_002', appSecret: 'sec_tool_002', defaultAuthor: '拍片哥工具号' })
    h.service.uploadProjectCover(project.id, { bytes: TINY_PNG, name: 'cover.png' })

    const firstSync = await h.service.syncWechatDraft(project.id, { accountId: accB.id })
    expect(firstSync.updated).toBe(false)
    expect(firstSync.accountName).toBe('工具号')
    expect(h.wechatCalls[0]).toMatchObject({ kind: 'create', appId: 'wx_tool_002' })

    const secondSync = await h.service.syncWechatDraft(project.id, { accountId: accA.id, updateMediaId: firstSync.mediaId })
    expect(secondSync.updated).toBe(true)
    expect(secondSync.mediaId).toBe(firstSync.mediaId)
    expect(h.wechatCalls[1]).toMatchObject({ kind: 'update', mediaId: firstSync.mediaId, appId: 'wx_main_001' })
  })

  it('auto-pushes to WeChat draft on finalize when checked & configured, skips cleanly when unconfigured or unchecked', async () => {
    const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=', 'base64')
    const h = await createHarness()
    h.queue.start()

    // 1. 默认勾选（autoSyncWechatDraft 缺省即 true），但尚未配置公众号 → 定稿成功且不调用推送
    expect(h.service.capabilities().wechatConfigured).toBe(false)
    const pUnconfigured = h.service.createProject({
      topic: 'LocalTidy 未配置公众号自动跳过测试',
      sourceUrls: [],
      mode: 'simple',
      styleId: 'khazix-paipiange',
      generateImages: false,
      imageCount: 2,
      coverMode: 'none',
      extraRequirement: '',
      reviewMode: 'auto',
      textBackendId: h.textBackendId,
    })
    expect(pUnconfigured.config.autoSyncWechatDraft).toBe(true)
    h.service.startGeneration(pUnconfigured.id)
    await eventually(() => h.service.getDetail(pUnconfigured.id)?.status === 'ready')
    const d1 = h.service.getDetail(pUnconfigured.id)!
    expect(d1.status).toBe('ready')
    expect(d1.wechatSyncs).toHaveLength(0)
    expect(d1.currentDetail).toContain('未配置公众号')
    expect(h.wechatCalls).toHaveLength(0)

    // 2. 配置公众号后，勾选 autoSyncWechatDraft（默认 true）且带封面 → 定稿完成后直接自动推送草稿箱
    h.settings.saveWechatAccount({ name: '自动推送号', appId: 'wx_auto_001', appSecret: 'sec_auto_001', defaultAuthor: '拍片哥' })
    expect(h.service.capabilities().wechatConfigured).toBe(true)

    const pAutoPush = h.service.createProject({
      topic: 'LocalTidy 已配置公众号自动推送测试',
      sourceUrls: [],
      mode: 'simple',
      styleId: 'khazix-paipiange',
      generateImages: false,
      imageCount: 2,
      coverMode: 'none',
      extraRequirement: '',
      reviewMode: 'auto',
      textBackendId: h.textBackendId,
    })
    h.service.uploadProjectCover(pAutoPush.id, { bytes: TINY_PNG, name: 'cover.png' })
    h.service.startGeneration(pAutoPush.id)
    await eventually(() => h.service.getDetail(pAutoPush.id)?.status === 'ready' && h.wechatCalls.length === 1)
    const d2 = h.service.getDetail(pAutoPush.id)!
    expect(d2.status).toBe('ready')
    expect(h.wechatCalls).toHaveLength(1)
    expect(d2.wechatSyncs).toHaveLength(1)
    expect(d2.currentDetail).toContain('自动推送到公众号草稿箱')

    // 3. 显式取消勾选（autoSyncWechatDraft: false）即使已配置公众号也不自动推送
    const pDisabled = h.service.createProject({
      topic: 'LocalTidy 关闭自动推送测试',
      sourceUrls: [],
      mode: 'simple',
      styleId: 'khazix-paipiange',
      generateImages: false,
      imageCount: 2,
      coverMode: 'none',
      autoSyncWechatDraft: false,
      extraRequirement: '',
      reviewMode: 'auto',
      textBackendId: h.textBackendId,
    })
    h.service.uploadProjectCover(pDisabled.id, { bytes: TINY_PNG, name: 'cover.png' })
    h.service.startGeneration(pDisabled.id)
    await eventually(() => h.service.getDetail(pDisabled.id)?.status === 'ready')
    const d3 = h.service.getDetail(pDisabled.id)!
    expect(d3.status).toBe('ready')
    expect(h.wechatCalls).toHaveLength(1)
    expect(d3.wechatSyncs).toHaveLength(0)
  })
})
