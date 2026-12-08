import { StorybookError } from '../../../shared/storybook/types'
import { json, type ApiDeps, type RegisterRoute } from './shared'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StorybookError('请求必须为对象')
  return value as Record<string, unknown>
}

function id(body: Record<string, unknown>, key = 'bookId'): string {
  const value = body[key]
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,120}$/.test(value)) throw new StorybookError(`${key} 格式无效`)
  return value
}

function integer(body: Record<string, unknown>, key: string, min = 1): number {
  const value = body[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new StorybookError(`${key} 格式无效`)
  return value
}

function boolean(body: Record<string, unknown>, key: string): boolean {
  if (typeof body[key] !== 'boolean') throw new StorybookError(`${key} 必须为布尔值`)
  return body[key]
}

export function registerStorybookRoutes({ storybooks }: ApiDeps, register: RegisterRoute) {
  const route = (suffix: string, method: string, handler: (body: Record<string, unknown>, request: Request) => unknown | Promise<unknown>, accepted = false) => {
    register(`/api/paipiange.storybook.${suffix}`, [method], async (request) => {
      try {
        let body: Record<string, unknown>
        if (method === 'GET') body = Object.fromEntries(new URL(request.url).searchParams)
        else {
          const text = await request.text()
          if (text.length > (suffix === 'upload' ? 14 * 1024 * 1024 : 64 * 1024)) throw new StorybookError('请求体过大', 413)
          try { body = object(JSON.parse(text)) } catch (error) { if (error instanceof StorybookError) throw error; throw new StorybookError('JSON 请求无效') }
        }
        const result = await handler(body, request)
        return result instanceof Response ? result : json(result, accepted ? 202 : 200)
      } catch (error) {
        if (error instanceof StorybookError) return json({ error: error.message, code: error.code }, error.status)
        return json({ error: '童话书操作失败，请刷新后重试', code: 'storybook_internal' }, 500)
      }
    })
  }
  route('list', 'GET', (body) => {
    const limit = body.limit === undefined ? 20 : Number(body.limit)
    const offset = body.offset === undefined ? 0 : Number(body.offset)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) throw new StorybookError('分页参数无效')
    const query = typeof body.query === 'string' ? body.query : ''
    if (query.length > 200) throw new StorybookError('搜索词过长')
    return storybooks.list(limit, offset, query)
  })
  route('create', 'POST', (body) => storybooks.create(body.settings))
  route('detail', 'GET', (body) => storybooks.detail(id(body, 'id')))
  route('progress', 'GET', (body) => {
    const detail = storybooks.detail(id(body))
    return { ...detail.progress, pages: detail.pages, tasks: detail.tasks }
  })
  route('update', 'PATCH', (body) => storybooks.update(id(body), integer(body, 'expectedRevision'), body.settings))
  route('consent', 'POST', (body) => storybooks.consent(id(body), integer(body, 'expectedRevision'), {
    guardian: boolean(body, 'guardian'), text: boolean(body, 'text'), image: boolean(body, 'image'), photo: boolean(body, 'photo'),
  }))
  route('upload', 'POST', (body) => {
    if (body.purpose !== 'source' && body.purpose !== 'reference') throw new StorybookError('素材用途无效')
    return storybooks.upload(id(body), integer(body, 'expectedRevision'), body.purpose, body.dataUrl, boolean(body, 'guardian'))
  })
  route('source.remove', 'POST', (body) => storybooks.removeSource(id(body), integer(body, 'expectedRevision')))
  route('asset', 'GET', (body) => {
    const asset = storybooks.readAsset(id(body), id(body, 'id'))
    return new Response(new Uint8Array(asset.data), { headers: { 'Content-Type': asset.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
  })
  route('character.generate', 'POST', (body) => storybooks.generateCharacter(id(body), integer(body, 'expectedRevision'), id(body, 'clientRequestId')), true)
  route('reference.verify', 'POST', (body) => storybooks.generateCharacter(id(body), integer(body, 'expectedRevision'), id(body, 'clientRequestId'), true), true)
  route('character.lock', 'POST', (body) => storybooks.lock(id(body), integer(body, 'expectedRevision'), id(body, 'referenceAssetId')))
  route('character.unlock', 'POST', (body) => storybooks.unlock(id(body), integer(body, 'expectedRevision')))
  route('plan', 'POST', (body) => storybooks.plan(id(body), integer(body, 'expectedRevision'), id(body, 'clientRequestId'), boolean(body, 'replaceExisting')), true)
  route('plan.confirm', 'POST', (body) => storybooks.confirmPlan(id(body), integer(body, 'expectedRevision'), integer(body, 'planRevision')))
  route('prompt', 'PATCH', (body) => {
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 4000) throw new StorybookError('画面提示词须为 1–4000 字符')
    return storybooks.prompt(id(body), id(body, 'pageId'), integer(body, 'expectedRevision'), body.prompt)
  })
  route('generate', 'POST', (body) => {
    let pageIds: string[] | undefined
    if (body.pageIds !== undefined) {
      if (!Array.isArray(body.pageIds) || !body.pageIds.length || body.pageIds.length > 21) throw new StorybookError('页列表须为 1–21 页')
      pageIds = body.pageIds.map((value) => id({ pageId: value }, 'pageId'))
    }
    return storybooks.generate(id(body), integer(body, 'planRevision'), id(body, 'clientRequestId'), pageIds)
  }, true)
  route('regenerate', 'POST', (body) => storybooks.regenerate(id(body), id(body, 'pageId'), integer(body, 'expectedRevision'), id(body, 'clientRequestId')), true)
  route('tasks', 'POST', (body) => {
    if (body.action !== 'pause' && body.action !== 'resume' && body.action !== 'cancel' && body.action !== 'retry') throw new StorybookError('任务操作无效')
    return storybooks.control(id(body), body.action, body.pageId === undefined ? undefined : id(body, 'pageId'))
  })
  route('delete', 'DELETE', (body) => storybooks.delete(id(body), integer(body, 'expectedRevision')))
}
