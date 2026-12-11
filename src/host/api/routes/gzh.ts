import { readFileSync } from 'node:fs'
import type { GzhStep } from '../../../shared/gzh/types'
import { GZH_STEPS } from '../../../shared/gzh/types'
import { VersionConflictError } from '../../storage/gzhRepository'
import { GzhError } from '../../gzh/types'
import { error, json, type ApiDeps, type RegisterRoute } from './shared'

/** 公众号创作工坊 HTTP 路由：项目 CRUD、流水线控制、编辑、质检、导出与草稿同步。 */
export function registerGzhRoutes(deps: ApiDeps, register: RegisterRoute) {
  const { gzh, exports } = deps

  const queryId = (request: Request, key = 'id'): string => new URL(request.url).searchParams.get(key) ?? ''
  const bodyOf = async (request: Request): Promise<Record<string, unknown>> => {
    const body = await request.json().catch(() => null)
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  }
  const wrap = async (handler: () => Promise<Response> | Response): Promise<Response> => {
    try {
      return await handler()
    } catch (cause) {
      if (cause instanceof VersionConflictError) {
        return json({ error: cause.message, errorCode: 'REVISION_CONFLICT', expectedRevision: cause.expectedRevision, actualRevision: cause.actualRevision }, 409)
      }
      if (cause instanceof GzhError) {
        return json({ error: cause.message, errorCode: cause.code }, cause.status)
      }
      const message = cause instanceof Error ? cause.message : String(cause)
      return json({ error: message, errorCode: 'generation' }, 500)
    }
  }

  register('/api/paipiange.gzh.capabilities', ['GET'], async () => wrap(() => json({ capabilities: gzh.capabilities() })))

  register('/api/paipiange.gzh.styles', ['GET'], async () => wrap(() => json(gzh.listPublicStyles())))

  register('/api/paipiange.gzh.restyle', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const expectedRevision = Math.round(Number(body.expectedRevision))
    if (!Number.isFinite(expectedRevision) || expectedRevision < 1) return error('缺少 expectedRevision')
    const project = gzh.restyleProject(id, {
      styleId: typeof body.styleId === 'string' ? body.styleId as never : '' as never,
      expectedRevision,
      lengthMode: typeof body.lengthMode === 'string' ? body.lengthMode as never : undefined,
      customMinCjk: body.customMinCjk !== undefined ? Number(body.customMinCjk) : undefined,
      customMaxCjk: body.customMaxCjk !== undefined ? Number(body.customMaxCjk) : undefined,
      evidenceMode: typeof body.evidenceMode === 'string' ? body.evidenceMode as never : undefined,
      archetype: typeof body.archetype === 'string' ? body.archetype as never : undefined,
      experience: body.experience && typeof body.experience === 'object' ? body.experience as never : undefined,
      styleWeights: body.styleWeights && typeof body.styleWeights === 'object' ? body.styleWeights as never : undefined,
      reuseImages: body.reuseImages === true,
      clientRequestId: typeof body.clientRequestId === 'string' ? body.clientRequestId : undefined,
    })
    return json({ project })
  }))

  register('/api/paipiange.gzh.compare', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const result = gzh.compareStyles(id, {
      styleIds: Array.isArray(body.styleIds) ? body.styleIds as never : [],
      lengthMode: typeof body.lengthMode === 'string' ? body.lengthMode as never : undefined,
      customMinCjk: body.customMinCjk !== undefined ? Number(body.customMinCjk) : undefined,
      customMaxCjk: body.customMaxCjk !== undefined ? Number(body.customMaxCjk) : undefined,
      evidenceMode: typeof body.evidenceMode === 'string' ? body.evidenceMode as never : undefined,
      archetype: typeof body.archetype === 'string' ? body.archetype as never : undefined,
      experience: body.experience && typeof body.experience === 'object' ? body.experience as never : undefined,
      textBackendId: typeof body.textBackendId === 'string' ? body.textBackendId : undefined,
      generateImages: body.generateImages === true,
    })
    return json(result)
  }))

  register('/api/paipiange.gzh.hottopics', ['GET'], async (request) => wrap(async () => {
    const url = new URL(request.url)
    const window = url.searchParams.get('window') ?? ''
    const category = url.searchParams.get('category') ?? ''
    const limitRaw = Number(url.searchParams.get('limit'))
    const result = await gzh.hotTopics({
      window: ['2h', '24h', '7d'].includes(window) ? window : undefined,
      category: category || undefined,
      limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
    })
    return json(result)
  }))

  register('/api/paipiange.gzh.customstyles', ['GET', 'POST'], async (request) => wrap(async () => {
    if (request.method === 'GET') {
      return json({ styles: gzh.listCustomStyles() })
    }
    const body = await bodyOf(request)
    const style = await gzh.importCustomStyle({
      articleText: typeof body.articleText === 'string' ? body.articleText : '',
      textBackendId: typeof body.textBackendId === 'string' ? body.textBackendId : undefined,
    })
    return json({ style })
  }))

  register('/api/paipiange.gzh.customstyle.delete', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少风格 id')
    if (!gzh.deleteCustomStyle(id)) return error('风格不存在或已删除', 404)
    return json({ ok: true })
  }))

  register('/api/paipiange.gzh.customstyle.export', ['GET'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少风格 id')
    const style = gzh.exportCustomStyle(id)
    if (!style) return error('风格不存在或已删除', 404)
    const payload = new TextEncoder().encode(JSON.stringify(style, null, 2))
    return new Response(new Uint8Array(payload), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`gzh-style-${style.name}.json`)}`,
        'Cache-Control': 'no-store',
      },
    })
  }))

  // ---------- P1.3 排版主题 ----------

  register('/api/paipiange.gzh.themes', ['GET', 'POST'], async (request) => wrap(async () => {
    if (request.method === 'GET') {
      return json({ themes: gzh.listThemes() })
    }
    const body = await bodyOf(request)
    const mode = body.mode
    if (mode === 'json') {
      const theme = gzh.importThemeJson({ name: typeof body.name === 'string' ? body.name : undefined, tokens: body.tokens !== undefined ? body.tokens : body.json })
      return json({ theme })
    }
    if (mode === 'page' || mode === 'html') {
      const name = typeof body.name === 'string' ? body.name : undefined
      const url = typeof body.url === 'string' ? body.url : undefined
      const html = typeof body.html === 'string' ? body.html : undefined
      const result = await gzh.learnThemeFromPage({ name, url, html })
      return json({ theme: result.theme, notes: result.notes })
    }
    return error('未知的主题导入方式，可选：json（JSON token）/ page（参考页地址）/ html（粘贴页面 HTML）')
  }))

  register('/api/paipiange.gzh.theme.preview', ['POST'], async (request) => wrap(async () => {
    const body = await bodyOf(request)
    const preview = gzh.previewTheme({
      id: typeof body.id === 'string' ? body.id : undefined,
      tokens: body.tokens !== undefined ? body.tokens : undefined,
    })
    return json({ html: preview.html, name: preview.name, id: preview.id })
  }))

  register('/api/paipiange.gzh.theme.delete', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少主题 id')
    if (!gzh.deleteCustomTheme(id)) return error('主题不存在或已删除', 404)
    return json({ ok: true })
  }))

  register('/api/paipiange.gzh.projects', ['GET', 'POST'], async (request) => wrap(async () => {
    if (request.method === 'POST') {
      const body = await bodyOf(request)
      const project = gzh.createProject(body as never)
      return json({ project })
    }
    const url = new URL(request.url)
    const query = url.searchParams.get('query') ?? ''
    const statusRaw = url.searchParams.get('status')
    const validStatuses = ['draft', 'generating', 'awaiting_review', 'paused', 'needs_attention', 'ready', 'cancelled', 'failed', 'active']
    const status = validStatuses.includes(statusRaw ?? '') ? statusRaw as never : undefined
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 100)
    const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0)
    return json({ projects: gzh.listProjects(query, status, limit, offset) })
  }))

  register('/api/paipiange.gzh.project', ['GET'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const detail = gzh.getDetail(id)
    return detail ? json({ project: detail }) : error('项目不存在', 404)
  }))

  register('/api/paipiange.gzh.project.delete', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    if (!gzh.deleteProject(id)) return error('项目不存在', 404)
    return json({ ok: true })
  }))

  register('/api/paipiange.gzh.project.archive', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const archived = new URL(request.url).searchParams.get('archived') === 'true'
    if (!gzh.archiveProject(id, archived)) return error('项目不存在', 404)
    return json({ ok: true })
  }))

  register('/api/paipiange.gzh.start', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    return json({ project: gzh.startGeneration(id) })
  }))

  register('/api/paipiange.gzh.pause', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    return json({ project: gzh.pauseProject(id) })
  }))

  register('/api/paipiange.gzh.resume', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    return json({ project: gzh.resumeProject(id) })
  }))

  register('/api/paipiange.gzh.cancel', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    return json({ project: gzh.cancelProject(id) })
  }))

  register('/api/paipiange.gzh.review', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const titleId = typeof body.titleId === 'string' ? body.titleId : undefined
    const regenerate = body.regenerate === true
    return json({ project: gzh.approveOutline(id, { titleId, regenerate }) })
  }))

  register('/api/paipiange.gzh.retry', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const step = GZH_STEPS.includes(body.step as GzhStep) ? body.step as GzhStep : undefined
    return json({ project: gzh.retryStep(id, step) })
  }))

  register('/api/paipiange.gzh.article', ['PATCH'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const expectedRevision = Math.round(Number(body.expectedRevision))
    if (!Number.isFinite(expectedRevision) || expectedRevision < 1) return error('缺少 expectedRevision')
    const { expectedRevision: _ignored, ...patch } = body
    return json({ project: gzh.updateArticle(id, expectedRevision, patch) })
  }))

  register('/api/paipiange.gzh.validate', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const deepReview = body.deepReview === true
    return json({ report: await gzh.validateNow(id, { deepReview, signal: request.signal }) })
  }))

  register('/api/paipiange.gzh.fix', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const expectedRevision = Math.round(Number(body.expectedRevision))
    if (!Number.isFinite(expectedRevision) || expectedRevision < 1) return error('缺少 expectedRevision')
    return json(await gzh.fixArticleByQuality(id, { expectedRevision, signal: request.signal }))
  }))

  register('/api/paipiange.gzh.copyhtml', ['GET'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    return json(gzh.renderCopyableHtml(id))
  }))

  register('/api/paipiange.gzh.revisions', ['GET'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    return json({ revisions: gzh.listRevisions(id) })
  }))

  register('/api/paipiange.gzh.rollback', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    const targetRevision = Math.round(Number(body.targetRevision))
    const expectedRevision = Math.round(Number(body.expectedRevision))
    if (!Number.isFinite(targetRevision) || targetRevision < 1) return error('缺少 targetRevision')
    if (!Number.isFinite(expectedRevision) || expectedRevision < 1) return error('缺少 expectedRevision')
    return json({ project: await gzh.rollbackRevision(id, { targetRevision, expectedRevision }) })
  }))

  register('/api/paipiange.gzh.image', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const contentType = (request.headers.get('content-type') || '').toLowerCase()
    const replaceAssetId = new URL(request.url).searchParams.get('replaceAssetId')?.trim() || ''
    if (contentType.startsWith('image/') || contentType.includes('application/octet-stream')) {
      const rawName = request.headers.get('x-file-name') || 'screenshot.png'
      let name = rawName
      try { name = decodeURIComponent(rawName) } catch { /* keep raw */ }
      const bytes = Buffer.from(await request.arrayBuffer())
      if (replaceAssetId) {
        return json({ project: await gzh.replaceInlineImage(id, { oldAssetId: replaceAssetId, bytes, name }) })
      }
      const uploaded = gzh.uploadInlineImage(id, { bytes, name })
      return json({ ...uploaded, url: `/api/paipiange.asset?id=${encodeURIComponent(uploaded.assetId)}` })
    }
    const body = await bodyOf(request)
    if (body.mode === 'regenerate') {
      const assetId = typeof body.assetId === 'string' ? body.assetId.trim() : ''
      if (!assetId) return error('缺少需要重画的配图 assetId')
      return json({
        project: await gzh.regenerateInlineImage(id, {
          assetId,
          prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
          alt: typeof body.alt === 'string' ? body.alt : undefined,
          imageBackendId: typeof body.imageBackendId === 'string' && body.imageBackendId.trim() ? body.imageBackendId.trim() : undefined,
          signal: request.signal,
        }),
      })
    }
    return error('请上传图片文件，或指定 mode="regenerate"')
  }))

  register('/api/paipiange.gzh.export', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const result = gzh.exportBundle(id)
    const absolute = exports.resolveAbsolute(result.relativePath)
    const buffer = readFileSync(absolute)
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
        'Cache-Control': 'no-store',
      },
    })
  }))

  register('/api/paipiange.gzh.wechat.draft', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const body = await bodyOf(request)
    return json({
      draft: await gzh.syncWechatDraft(id, {
        accountId: typeof body.accountId === 'string' && body.accountId.trim() ? body.accountId.trim() : undefined,
        updateMediaId: typeof body.updateMediaId === 'string' && body.updateMediaId.trim() ? body.updateMediaId.trim() : undefined,
      }),
    })
  }))

  register('/api/paipiange.gzh.cover', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少项目 id')
    const contentType = (request.headers.get('content-type') || '').toLowerCase()
    if (contentType.startsWith('image/') || contentType.includes('application/octet-stream')) {
      const rawName = request.headers.get('x-file-name') || 'cover.jpg'
      let name = rawName
      try { name = decodeURIComponent(rawName) } catch { /* keep raw */ }
      const bytes = Buffer.from(await request.arrayBuffer())
      return json({ project: gzh.uploadProjectCover(id, { bytes, name }) })
    }
    const body = await bodyOf(request)
    if (body.mode === 'generate') {
      const project = await gzh.generateProjectCover(id, {
        prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
        imageBackendId: typeof body.imageBackendId === 'string' && body.imageBackendId.trim() ? body.imageBackendId.trim() : undefined,
        signal: request.signal,
      })
      return json({ project })
    }
    if (body.mode === 'asset' || body.mode === 'first-image') {
      const assetId = body.mode === 'asset' && typeof body.assetId === 'string' ? body.assetId : undefined
      return json({ project: gzh.setProjectCoverAsset(id, assetId) })
    }
    return error('请上传封面图片，或指定 mode（generate / asset / first-image）')
  }))

  // ---------- P1.4 小绿书 ----------

  register('/api/paipiange.gzh.stickers', ['GET', 'POST'], async (request) => wrap(async () => {
    const projectId = queryId(request)
    if (!projectId) return error('缺少项目 id')
    if (request.method === 'GET') {
      return json({ packs: gzh.listStickerPacks(projectId) })
    }
    const body = await bodyOf(request)
    const pointCount = typeof body.pointCount === 'number' ? body.pointCount : undefined
    const themeId = typeof body.themeId === 'string' ? body.themeId as never : undefined
    const pack = gzh.createStickerPack(projectId, { pointCount, themeId })
    return json({ pack })
  }))

  register('/api/paipiange.gzh.sticker', ['PATCH'], async (request) => wrap(async () => {
    const packId = queryId(request)
    if (!packId) return error('缺少小绿书 id')
    const body = await bodyOf(request)
    const pack = gzh.updateStickerPack(packId, {
      title: typeof body.title === 'string' ? body.title : undefined,
      themeId: typeof body.themeId === 'string' ? body.themeId as never : undefined,
      cards: body.cards,
    })
    return json({ pack })
  }))

  register('/api/paipiange.gzh.sticker.delete', ['POST'], async (request) => wrap(async () => {
    const packId = queryId(request)
    if (!packId) return error('缺少小绿书 id')
    if (!gzh.deleteStickerPack(packId)) return error('小绿书版本不存在或已删除', 404)
    return json({ ok: true })
  }))

  register('/api/paipiange.gzh.sticker.generate', ['POST'], async (request) => wrap(async () => {
    const packId = queryId(request)
    if (!packId) return error('缺少小绿书 id')
    const body = await bodyOf(request)
    const cardId = typeof body.cardId === 'string' ? body.cardId.trim() : ''
    if (!cardId) return error('缺少卡片 id')
    const imageBackendId = typeof body.imageBackendId === 'string' && body.imageBackendId.trim() ? body.imageBackendId.trim() : undefined
    const pack = await gzh.generateStickerCardImage(packId, cardId, { imageBackendId, signal: request.signal })
    return json({ pack })
  }))

  register('/api/paipiange.gzh.sticker.export', ['POST'], async (request) => wrap(async () => {
    const packId = queryId(request)
    if (!packId) return error('缺少小绿书 id')
    const result = gzh.exportStickerPackZip(packId)
    const buffer = readFileSync(exports.resolveAbsolute(result.relativePath))
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
        'Cache-Control': 'no-store',
      },
    })
  }))

  register('/api/paipiange.gzh.sticker.wechat', ['POST'], async (request) => wrap(async () => {
    const packId = queryId(request)
    if (!packId) return error('缺少小绿书 id')
    const result = await gzh.syncStickerPackWechat(packId)
    return json(result)
  }))

  // ---------- P2 多平台改写 ----------

  register('/api/paipiange.gzh.rewrites', ['GET', 'POST'], async (request) => wrap(async () => {
    const projectId = queryId(request)
    if (!projectId) return error('缺少项目 id')
    if (request.method === 'GET') {
      return json({ rewrites: gzh.listRewrites(projectId) })
    }
    const body = await bodyOf(request)
    const rewrite = await gzh.createPlatformRewrite(
      projectId,
      {
        platform: body.platform as never,
        textBackendId: typeof body.textBackendId === 'string' && body.textBackendId.trim() ? body.textBackendId.trim() : undefined,
      },
      request.signal,
    )
    return json({ rewrite })
  }))

  register('/api/paipiange.gzh.rewrite.delete', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少改写记录 id')
    if (!gzh.deleteRewrite(id)) return error('改写记录不存在或已删除', 404)
    return json({ ok: true })
  }))

  // ---------- P2 数据复盘、经验库与只读浏览器授权 ----------

  register('/api/paipiange.gzh.insights', ['GET', 'POST'], async (request) => wrap(async () => {
    const url = new URL(request.url)
    if (request.method === 'GET') {
      const accountId = url.searchParams.get('accountId')?.trim() || undefined
      return json({ insights: gzh.listAccountInsights(accountId) })
    }
    const body = await bodyOf(request)
    if (body.mode === 'official') {
      const insight = await gzh.fetchOfficialWechatInsights({
        accountId: typeof body.accountId === 'string' ? body.accountId : undefined,
        accountName: typeof body.accountName === 'string' ? body.accountName : undefined,
        beginDate: typeof body.beginDate === 'string' ? body.beginDate : '',
        endDate: typeof body.endDate === 'string' ? body.endDate : '',
      })
      return json({ insight })
    }
    const insight = gzh.importAccountInsights({
      accountId: typeof body.accountId === 'string' ? body.accountId : undefined,
      accountName: typeof body.accountName === 'string' ? body.accountName : undefined,
      periodStart: typeof body.periodStart === 'string' ? body.periodStart : '',
      periodEnd: typeof body.periodEnd === 'string' ? body.periodEnd : '',
      source: typeof body.source === 'string' ? body.source as never : 'manual_import',
      articles: Array.isArray(body.articles) ? body.articles as never : [],
    })
    return json({ insight })
  }))

  register('/api/paipiange.gzh.insight.delete', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少复盘记录 id')
    if (!gzh.deleteAccountInsight(id)) return error('复盘记录不存在或已删除', 404)
    return json({ ok: true })
  }))

  register('/api/paipiange.gzh.lessons', ['GET', 'POST'], async (request) => wrap(async () => {
    const url = new URL(request.url)
    if (request.method === 'GET') {
      const accountId = url.searchParams.get('accountId')?.trim() || undefined
      return json({ lessons: gzh.listInsightLessons(accountId) })
    }
    const body = await bodyOf(request)
    if (body.action === 'dismiss') {
      const id = typeof body.id === 'string' ? body.id : ''
      if (!id) return error('缺少经验 id')
      if (!gzh.dismissInsightLesson(id)) return error('经验记录不存在', 404)
      return json({ ok: true })
    }
    const lesson = gzh.saveInsightLesson({
      accountId: typeof body.accountId === 'string' ? body.accountId : undefined,
      title: typeof body.title === 'string' ? body.title : '',
      suggestion: typeof body.suggestion === 'string' ? body.suggestion : '',
      basis: typeof body.basis === 'string' ? body.basis : undefined,
    })
    return json({ lesson })
  }))

  register('/api/paipiange.gzh.browser.auth', ['GET', 'PATCH', 'DELETE'], async (request) => wrap(async () => {
    if (request.method === 'GET') {
      return json({ auth: gzh.getBrowserReadonlyAuth() })
    }
    if (request.method === 'DELETE') {
      return json({ auth: gzh.revokeBrowserReadonlyAuth() })
    }
    const body = await bodyOf(request)
    return json({
      auth: gzh.updateBrowserReadonlyAuth({
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        allowedDomains: Array.isArray(body.allowedDomains) ? body.allowedDomains as string[] : undefined,
        allowedActions: Array.isArray(body.allowedActions) ? body.allowedActions as string[] : undefined,
      }),
    })
  }))

  // ---------- P3 本地定时创作 ----------

  register('/api/paipiange.gzh.schedules', ['GET', 'POST'], async (request) => wrap(async () => {
    if (request.method === 'GET') {
      return json({
        runtime: gzh.getSchedulerRuntimeInfo(),
        schedules: gzh.listSchedules(),
        runs: gzh.listScheduleRuns(undefined, 50),
      })
    }
    const body = await bodyOf(request)
    const schedule = gzh.createSchedule(body)
    return json({ schedule })
  }))

  register('/api/paipiange.gzh.schedule.action', ['POST'], async (request) => wrap(async () => {
    const id = queryId(request)
    if (!id) return error('缺少定时计划 id')
    const body = await bodyOf(request)
    const action = body.action
    if (action === 'pause' || action === 'resume' || action === 'cancel') {
      return json({ schedule: gzh.updateScheduleStatus(id, action) })
    }
    if (action === 'trigger') {
      return json({ run: gzh.triggerScheduleNow(id) })
    }
    if (action === 'delete') {
      if (!gzh.deleteSchedule(id)) return error('定时计划不存在', 404)
      return json({ ok: true })
    }
    return error('不支持的计划操作，可选：pause / resume / cancel / trigger / delete')
  }))

  register('/api/paipiange.gzh.schedule.run.retry', ['POST'], async (request) => wrap(async () => {
    const runId = queryId(request)
    if (!runId) return error('缺少执行记录 id')
    return json({ run: gzh.retryScheduleRun(runId) })
  }))
}
