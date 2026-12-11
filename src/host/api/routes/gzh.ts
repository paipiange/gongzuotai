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
    return json({ report: await gzh.validateNow(id) })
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
    return json({ draft: await gzh.syncWechatDraft(id) })
  }))
}
