import { BookOpen, Plus, ArrowLeft } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { StorybookRecord, StorybookSettings } from '../../../shared/storybook/types'
import { defaultStorybookSettings } from '../../../shared/storybook/presets'
import { listBackends, type Backend } from '../hostClient'
import { createStorybook, listStorybooks } from '../hostClient/storybook'
import { formatLocalTime } from '../primitives'
import { StorybookSetup } from './StorybookSetup'
import { StorybookEditor } from './StorybookEditor'
import { estimateImages, storybookError } from './storybookState'
import storybookStyles from './storybook.css?raw'

export interface StorybookTarget { bookId: string; pageId: string | null; key: string }
export function StorybookPage({ target, onOpenSettings, onDirtyChange }: {
  target: StorybookTarget | null; onOpenSettings: () => void; onDirtyChange: (dirty: boolean) => void
}) {
  const [bookId, setBookId] = useState<string | null>(target?.bookId ?? null)
  const [pageId, setPageId] = useState<string | null>(target?.pageId ?? null)
  const [backends, setBackends] = useState<Backend[]>([])
  const [modelError, setModelError] = useState('')
  const [items, setItems] = useState<StorybookRecord[]>([])
  const [total, setTotal] = useState(0)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [setup, setSetup] = useState<StorybookSettings | null>(null)
  const dirty = useRef(false)
  const alive = useRef(false)
  const creatingRef = useRef(false)
  const markDirty = (value: boolean) => { dirty.current = value; onDirtyChange(value) }
  useEffect(() => {
    alive.current = true
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty.current) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', beforeUnload)
    return () => { alive.current = false; onDirtyChange(false); window.removeEventListener('beforeunload', beforeUnload) }
  }, [onDirtyChange])
  useEffect(() => {
    let disposed = false
    listBackends().then(value => { if (!disposed) { setBackends(value); setModelError('') } }).catch(cause => { if (!disposed) setModelError(storybookError(cause)) })
    return () => { disposed = true }
  }, [reload])
  useEffect(() => {
    if (bookId) return
    const abort = new AbortController()
    setLoading(true)
    listStorybooks(20, offset, search, abort.signal).then(result => {
      if (abort.signal.aborted) return
      setItems(result.items); setTotal(result.total); setError('')
    }).catch(cause => { if (!abort.signal.aborted) setError(storybookError(cause)) }).finally(() => { if (!abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [bookId, search, offset, reload])
  const leave = () => !dirty.current || window.confirm('有未保存的设置、授权或提示词。放弃这些修改并离开吗？')
  const open = (id: string) => { if (!leave()) return; markDirty(false); setSetup(null); setBookId(id); setPageId(null) }
  const back = () => { if (!leave()) return; markDirty(false); setBookId(null); setPageId(null); setReload(x => x + 1) }
  const create = async () => {
    if (!setup || creatingRef.current) return
    creatingRef.current = true; setCreating(true); setError('')
    try {
      const book = await createStorybook(setup)
      if (!alive.current) return
      markDirty(false); setSetup(null); setBookId(book.id); setPageId(null)
    } catch (cause) { if (alive.current) setError(storybookError(cause)) }
    finally { creatingRef.current = false; if (alive.current) setCreating(false) }
  }
  if (bookId) return <><style>{storybookStyles}</style><StorybookEditor key={bookId} bookId={bookId} initialPageId={pageId} backends={backends} modelError={modelError} onBack={back} onDeleted={() => { markDirty(false); setBookId(null); setReload(x => x + 1) }} onOpenSettings={onOpenSettings} onDirtyChange={onDirtyChange} dirtyRef={dirty} /></>
  return <section className="pa-sb" aria-label="专属童话书作品库">
    <style>{storybookStyles}</style>
    <header className="pa-sb-heading"><div><span className="pa-sb-eyebrow">专属童话书</span><h1>让小小主角，走进自己的故事</h1><p>照片可选。先确认角色，再审核故事，最后逐页生成插画。</p></div><button className="pa-primary-button" disabled={creating || loading || Boolean(error)} onClick={() => { if (!leave()) return; setSetup({ ...defaultStorybookSettings }); markDirty(true) }}><Plus size={18} aria-hidden="true" />新建童话书</button></header>
    <p className="pa-sb-hint">项目保存在 Harness Host，不使用浏览器临时项目。请使用虚构昵称；尚未实现导出、有声阅读与永久删除。</p>
    {error && <div className="pa-sb-error" role="alert">{error}<button className="pa-secondary-button" onClick={() => setReload(x => x + 1)}>重新连接</button></div>}
    {modelError && <p className="pa-sb-warning" role="status">模型列表：{modelError}</p>}
    {setup ? <section className="pa-sb-new pa-panel">
      <header className="pa-sb-heading"><h2>新建故事</h2><button className="pa-secondary-button" disabled={creating} onClick={() => { if (leave()) { setSetup(null); markDirty(false) } }}><ArrowLeft aria-hidden="true" size={16} />返回作品库</button></header>
      <StorybookSetup settings={setup} onChange={setSetup} backends={backends} disabled={creating} onOpenSettings={onOpenSettings} />
      <p className="pa-sb-hint">默认简体中文、4:5 竖版。计划图片：{estimateImages(setup.requestedPages + 2, setup.imageUnitPrice)}（含 1 张角色图）。新建只保存项目，不调用模型。</p>
      <button className="pa-primary-button" disabled={creating || !setup.protagonistName.trim()} onClick={() => void create()}>{creating ? '正在创建…' : '创建并设置角色'}</button>
    </section> : <>
      <form className="pa-sb-search" onSubmit={e => { e.preventDefault(); setOffset(0); setSearch(query.trim()); setReload(x => x + 1) }}><label className="pa-visually-hidden" htmlFor="pa-sb-search">搜索作品</label><input id="pa-sb-search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索我的童话书" /><button className="pa-secondary-button">搜索</button><button type="button" className="pa-secondary-button" onClick={() => setReload(x => x + 1)}>刷新</button></form>
      {loading ? <p role="status">正在读取作品库…</p> : !error && !items.length ? <div className="pa-sb-empty"><BookOpen size={48} aria-hidden="true" /><h2>{search ? '没有匹配作品' : '第一本故事，从一个主角开始'}</h2><p>还没有生成内容。新建项目后可用描述生成角色，或上传有权使用的照片。</p></div> : <div className="pa-sb-library">{items.map(book => <button className="pa-sb-book" key={book.id} onClick={() => open(book.id)}><BookOpen size={32} aria-hidden="true" /><strong>{book.title || `${book.settings.protagonistName}的童话书`}</strong><span>{book.settings.requestedPages} 页正文 + 封面 · {book.planRevision ? `分镜版本 ${book.planRevision}` : '尚未生成故事'}</span><small>更新于 {formatLocalTime(book.updatedAt)}</small><span>打开作品 →</span></button>)}</div>}
      {total > 20 && <nav className="pa-sb-actions" aria-label="作品库分页"><button className="pa-secondary-button" disabled={offset === 0 || loading} onClick={() => setOffset(n => Math.max(0, n - 20))}>上一批</button><span>{offset + 1}–{Math.min(offset + 20, total)} / {total}</span><button className="pa-secondary-button" disabled={offset + 20 >= total || loading} onClick={() => setOffset(n => n + 20)}>下一批</button></nav>}
    </>}
  </section>
}
