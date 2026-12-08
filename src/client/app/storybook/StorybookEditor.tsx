import { ArrowLeft, BookOpen, CaretLeft, CaretRight, FloppyDisk } from '@phosphor-icons/react'
import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { StorybookSettings } from '../../../shared/storybook/types'
import type { Backend } from '../hostClient'
import * as api from '../hostClient/storybook'
import { formatLocalTime } from '../primitives'
import { StorybookSetup } from './StorybookSetup'
import { activeTask, estimateImages, generationBlock, imageStatusLabels, readStorybookUpload, selectedPage, settingsEqual } from './storybookState'
import { useStorybook } from './useStorybook'

function PrivateImage({ bookId, assetId, alt }: { bookId: string; assetId: string; alt: string }) {
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => { setFailed(false) }, [assetId])
  return failed ? <div className="pa-sb-image-error"><span>私有图片无法读取，请检查 Host 或素材是否丢失。</span><button className="pa-secondary-button" onClick={() => { setFailed(false); setRetry(n => n + 1) }}>重新读取</button></div> : <img src={`${api.storybookAssetUrl(bookId, assetId)}&retry=${retry}`} alt={alt} loading="lazy" onError={() => setFailed(true)} />
}

type ConsentDraft = { guardian: boolean; text: boolean; image: boolean; photo: boolean }
const emptyConsent: ConsentDraft = { guardian: false, text: false, image: false, photo: false }
export function StorybookEditor({ bookId, initialPageId, backends, modelError, onBack, onDeleted, onOpenSettings, onDirtyChange, dirtyRef }: {
  bookId: string; initialPageId: string | null; backends: Backend[]; modelError: string
  onBack: () => void; onDeleted: () => void; onOpenSettings: () => void
  onDirtyChange: (dirty: boolean) => void; dirtyRef: MutableRefObject<boolean>
}) {
  const { detail, error, connectionError, notice, busy, refresh, run } = useStorybook(bookId)
  const [draft, setDraft] = useState<{ value: StorybookSettings; revision: number } | null>(null)
  const [consentDraft, setConsentDraft] = useState<{ value: ConsentDraft; revision: number } | null>(null)
  const [promptDraft, setPromptDraft] = useState<{ pageId: string; value: string; revision: number } | null>(null)
  const [pageId, setPageId] = useState(initialPageId)
  const [tab, setTab] = useState<'canvas' | 'pages' | 'settings'>('canvas')
  const settingsRef = useRef<HTMLElement>(null)
  useEffect(() => { if (tab === 'settings') settingsRef.current?.focus({ preventScroll: true }) }, [tab])
  const dirty = Boolean(draft || consentDraft || promptDraft)
  useEffect(() => {
    dirtyRef.current = dirty || busy
    onDirtyChange(dirty || busy)
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty || busy) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty, busy, onDirtyChange, dirtyRef])
  if (!detail) return <section className="pa-sb"><button className="pa-secondary-button" onClick={onBack}><ArrowLeft aria-hidden="true" size={18} />我的童话书</button><p role={connectionError ? 'alert' : 'status'}>{connectionError || '正在读取作品与后台任务…'}</p>{connectionError && <button className="pa-primary-button" onClick={() => void refresh()}>重试连接</button>}</section>
  const { book, character, pages, tasks, progress, imageCapability } = detail
  const settings = draft?.value ?? book.settings
  const consent = consentDraft?.value ?? book.consent ?? emptyConsent
  const page = selectedPage(detail, pageId)
  const ordered = [...pages].sort((a, b) => a.pageNo - b.pageNo)
  const index = ordered.findIndex(p => p.id === page?.id)
  const currentPromptDraft = promptDraft?.pageId === page?.id ? promptDraft : null
  const revision = { bookId, expectedRevision: book.revision }
  const request = () => ({ ...revision, clientRequestId: crypto.randomUUID() })
  const blocked = busy || Boolean(connectionError)
  const generationReason = (action: 'character' | 'plan' | 'illustration' | 'verify') => {
    if (blocked) return '等待操作完成或恢复 Host 连接。'
    if (dirty) return '请先保存或放弃未保存的修改。'
    if (!backends.some(b => b.id === (action === 'plan' ? settings.textBackendId : settings.imageBackendId))) return '模型配置不可用，请前往模型设置。'
    return generationBlock(detail, action)
  }
  const characterReason = generationReason('character')
  const planReason = generationReason('plan')
  const illustrationReason = generationReason('illustration')
  const verifyReason = generationReason('verify')
  const textBackend = backends.find(b => b.id === settings.textBackendId)
  const imageBackend = backends.find(b => b.id === settings.imageBackendId)
  const providerLabel = (backend: Backend | undefined, model: string) => backend ? `${backend.name}${backend.text?.provider ? ` / ${backend.text.provider}` : ''} · ${model}` : '未配置（不发送）'
  const hasActive = tasks.some(t => activeTask(t.status))
  const canRetryPage = (id: string) => tasks.filter(task => task.pageId === id).at(-1)?.status === 'failed'
  const remaining = pages.filter(p => !['success', 'queued', 'running', 'paused'].includes(p.imageStatus) && !(p.imageStatus === 'failed' && canRetryPage(p.id)))
  const choosePage = (id: string) => {
    if (promptDraft && promptDraft.pageId !== id && !window.confirm('本页提示词尚未保存，放弃修改并切页吗？')) return
    if (promptDraft?.pageId !== id) setPromptDraft(null)
    setPageId(id); setTab('canvas')
  }
  const changeSettings = (value: StorybookSettings) => {
    setDraft(settingsEqual(value, book.settings) ? null : { value, revision: draft?.revision ?? book.revision })
    if (value.textBackendId !== settings.textBackendId || value.textModel !== settings.textModel || value.imageBackendId !== settings.imageBackendId || value.imageModel !== settings.imageModel) setConsentDraft({ value: { ...emptyConsent }, revision: book.revision })
  }
  const upload = (file: File | undefined, purpose: 'source' | 'reference') => {
    if (!file) return
    void run(async () => {
      const dataUrl = await readStorybookUpload(file)
      return api.uploadStorybook({ ...revision, purpose, dataUrl, guardian: true })
    }, purpose === 'source' ? '照片已提交 Host 净化保存；仅生成角色图时使用。' : '角色图已上传，请预览并确认锁定。')
  }
  const regenerate = () => {
    if (!page) return
    if (!window.confirm(`生成${page.pageNo === 0 ? '封面' : `第 ${page.pageNo} 页`}插画？${estimateImages(1, settings.imageUnitPrice)}。重试也可能计费。`)) return
    if (page.imageStatus === 'failed' && canRetryPage(page.id)) {
      void run(() => api.controlStorybookTasks(bookId, 'retry', page.id), result => `已重试 ${result.changed} 个本页任务；其他页面不受影响。`)
    } else {
      void run(() => api.regenerateStorybookPage({ ...request(), pageId: page.id }), '本页任务已提交。结果由 Host 保存，可离开后重新打开。')
    }
  }
  return <section className="pa-sb" aria-label="童话书编辑器">
    <header className="pa-sb-heading">
      <div><button className="pa-sb-back" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />我的童话书</button><h1>{book.title || `${settings.protagonistName}的童话书`}</h1><p role="status">{dirty ? '有未保存修改' : `已保存 · ${formatLocalTime(book.updatedAt)}`} · 版本 {book.revision}</p></div>
      <div className="pa-sb-actions"><button className="pa-secondary-button" disabled={busy} onClick={() => void refresh()}>刷新状态</button><button className="pa-secondary-button" disabled title="P1 开放 PDF / HTML / ZIP 导出">导出 · P1</button><button className="pa-secondary-button" disabled title="P2 开放翻页阅读与语音">有声阅读 · P2</button></div>
    </header>
    {(error || connectionError) && <div role="alert" className="pa-sb-error">{error && <p>{error}</p>}{connectionError && <p>{connectionError}</p>}<button className="pa-secondary-button" disabled={busy} onClick={() => void refresh()}>刷新并核对版本</button></div>}
    {notice && <p className="pa-sb-notice" role="status">{notice}</p>}
    <nav className="pa-sb-tabs" aria-label="编辑区域">{([['canvas', '当前页画布'], ['pages', '故事分镜'], ['settings', '主角与设置']] as const).map(([id, label]) => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</nav>
    <div className="pa-sb-workspace" data-tab={tab}>
      <section className="pa-sb-settings pa-panel" aria-label="主角与设置" ref={settingsRef} tabIndex={-1}>
        <h2>01 主角与故事</h2>
        {modelError && <p className="pa-sb-error">{modelError}</p>}
        <StorybookSetup settings={settings} onChange={changeSettings} backends={backends} disabled={blocked || Boolean(character.lockedAt)} onOpenSettings={onOpenSettings} />
        {character.lockedAt && <p className="pa-sb-hint">角色已锁定。需修改设定或模型时，先在下方解锁。</p>}
        <div className="pa-sb-actions"><button className="pa-primary-button" disabled={blocked || !draft} onClick={() => draft && void run(() => api.updateStorybook({ bookId, expectedRevision: draft.revision, settings: draft.value }), '设置已保存；模型变更后须重新授权。', () => { setDraft(null); setConsentDraft(null) })}><FloppyDisk aria-hidden="true" size={16} />保存设置</button><button className="pa-secondary-button" disabled={busy || !draft} onClick={() => { setDraft(null); setConsentDraft(null) }}>放弃设置修改</button></div>
        <section className="pa-sb-section" aria-label="授权与隐私">
          <h3>授权与数据范围</h3>
          <p className="pa-sb-hint">文字处理：{providerLabel(textBackend, settings.textModel)}。仅接收虚构昵称、角色描述、故事设定；不发送原照。</p>
          <p className="pa-sb-hint">图片处理：{providerLabel(imageBackend, settings.imageModel)}。接收画面提示词及已确认角色图；选择原照辅助生成时，原照仅用于角色图，不用于后续正文插画。</p>
          <p className="pa-sb-hint">这些数据可能发送至所选供应商。切换模型或供应商后同意失效，需重新确认。此处不承诺本地加密或供应商远程删除。</p>
          <fieldset disabled={blocked || Boolean(draft)} className="pa-sb-checks"><legend className="pa-visually-hidden">授权范围</legend>{([
            ['guardian', '我是监护人或已获得合法授权，素材有权使用'], ['text', '同意所选文字模型处理昵称与故事设定'], ['image', '同意所选图片模型处理角色设定与角色图'], ['photo', '同意将原照发送至所选图片模型，仅用于角色图（可选）'],
          ] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={consent[key]} onChange={e => setConsentDraft({ value: { guardian: consent.guardian, text: consent.text, image: consent.image, photo: consent.photo, [key]: e.target.checked }, revision: consentDraft?.revision ?? book.revision })} /><span>{label}</span></label>)}</fieldset>
          <p className="pa-sb-hint">撤回同意仅阻止新的外传任务；已提交任务请同时取消，无法撤回供应商已收到的数据。</p>
          <div className="pa-sb-actions"><button className="pa-secondary-button" disabled={blocked || Boolean(draft) || !consentDraft} onClick={() => void run(() => api.consentStorybook({ ...revision, expectedRevision: consentDraft?.revision ?? book.revision, guardian: consent.guardian, text: consent.text, image: consent.image, photo: consent.photo }), '授权范围已保存。', () => setConsentDraft(null))}>保存授权</button><button className="pa-secondary-button" disabled={busy || !consentDraft} onClick={() => setConsentDraft(null)}>放弃授权修改</button></div>
        </section>
        <section className="pa-sb-section" aria-label="角色确认">
          <h3>02 确认角色 {character.lockedAt ? '· 已锁定' : '· 待确认'}</h3>
          {character.referenceAssetId ? <div className="pa-sb-character"><PrivateImage bookId={bookId} assetId={character.referenceAssetId} alt="待确认的绘本角色图" /></div> : <p className="pa-sb-empty-small">还没有角色图。可用文字生成，也可手动上传。</p>}
          {character.sourceAssetId && <details><summary>查看已上传原照（仅角色图使用）</summary><div className="pa-sb-character"><PrivateImage bookId={bookId} assetId={character.sourceAssetId} alt="当前项目私有原照" /></div><button className="pa-secondary-button" disabled={blocked || dirty || hasActive} onClick={() => window.confirm('删除本项目原照文件？不会改变已锁定角色图；旧备份及供应商副本不会同步删除。') && void run(() => api.removeStorybookSource(revision), '原照已移除。')}>移除原照</button></details>}
          <p className="pa-sb-hint">可上传 PNG / JPEG / WebP，最大 10MB、长边 4096px。Host 会校验和净化图片；不接收 SVG 或任意远程 URL。</p>
          <label className="pa-sb-upload">上传可选原照<input aria-label="上传可选原照" type="file" accept="image/png,image/jpeg,image/webp" disabled={blocked || dirty || hasActive || Boolean(character.lockedAt) || !book.consent?.guardian} onChange={e => { upload(e.target.files?.[0], 'source'); e.target.value = '' }} /></label>
          <label className="pa-sb-upload">手动上传角色图<input aria-label="手动上传角色图" type="file" accept="image/png,image/jpeg,image/webp" disabled={blocked || dirty || hasActive || Boolean(character.lockedAt) || !book.consent?.guardian} onChange={e => { upload(e.target.files?.[0], 'reference'); e.target.value = '' }} /></label>
          {!book.consent?.guardian && <p className="pa-sb-hint">先保存合法授权，才可上传素材。</p>}
          <button className="pa-primary-button" disabled={Boolean(characterReason)} title={characterReason ?? undefined} onClick={() => window.confirm(`生成角色图？${estimateImages(1, settings.imageUnitPrice)}${character.sourceAssetId ? '；将发送已授权原照。' : '；仅使用文字描述。'}`) && void run(() => api.generateStorybookCharacter(request()), '角色任务已提交，可在下方查看真实进度。')}>{character.referenceAssetId ? '重新生成角色图' : '生成角色图'}</button>
          {characterReason && <p className="pa-sb-hint">{characterReason}</p>}
          <p className={imageCapability.verified ? 'pa-sb-notice' : 'pa-sb-warning'}>参考图能力：{imageCapability.verified ? '已实际验证' : '尚未验证'}。{imageCapability.reason}</p>
          {!imageCapability.verified && <><button className="pa-secondary-button" disabled={Boolean(verifyReason)} title={verifyReason ?? undefined} onClick={() => window.confirm(`使用当前角色图，实际调用一次参考图生成来验证能力？${estimateImages(1, settings.imageUnitPrice)}。这会产生一次图片费用，验证可能生成新的角色图，请完成后重新预览并锁定。`) && void run(() => api.verifyStorybookReference(request()), '参考图验证任务已提交；请等待 Host 的实际验证结果。')}>实际验证参考图能力</button>{verifyReason && <p className="pa-sb-hint">{verifyReason}</p>}</>}
          {character.lockedAt ? <button className="pa-secondary-button" disabled={blocked || dirty || hasActive} onClick={() => window.confirm('解锁将使相关插画成为旧版本，并需要重新确认分镜。继续吗？') && void run(() => api.unlockStorybookCharacter(revision), '角色已解锁，请修改或重新确认。')}>解锁角色</button> : <button className="pa-primary-button" disabled={blocked || dirty || hasActive || !character.referenceAssetId} onClick={() => character.referenceAssetId && void run(() => api.lockStorybookCharacter({ ...revision, referenceAssetId: character.referenceAssetId! }), '角色已确认锁定。现在可以生成故事。')}>确认并锁定角色</button>}
        </section>
        <section className="pa-sb-section"><h3>项目管理</h3><p className="pa-sb-hint">P0 删除仅从作品库隐藏，保留本机数据；暂不支持永久删除或界面恢复。</p><button className="pa-secondary-button" disabled={blocked || dirty} onClick={() => window.confirm('隐藏这本童话书并停止相关任务？本机数据仍保留，当前版本不能永久删除。') && void run(() => api.deleteStorybook(revision), '作品已隐藏。', onDeleted)}>隐藏作品</button></section>
      </section>
      <section className="pa-sb-pages pa-panel" aria-label="故事分镜">
        <h2>03 故事分镜</h2><p className="pa-sb-hint">封面 + {settings.requestedPages} 页正文</p>
        <button className="pa-secondary-button" disabled={Boolean(planReason)} title={planReason ?? undefined} onClick={() => {
          const replaceExisting = pages.length > 0
          if (replaceExisting && !window.confirm('重新生成故事将覆盖现有分镜，并使相关插画失效。当前版本没有历史恢复，确定继续吗？')) return
          void run(() => api.planStorybook({ ...request(), replaceExisting }), '故事任务已提交。生成后请逐页审核，再确认分镜。')
        }}>{pages.length ? '重新生成故事' : '生成故事与分镜'}</button>
        {planReason && <p className="pa-sb-hint">{planReason}</p>}
        {ordered.length ? <ol className="pa-sb-page-list">{ordered.map(p => <li key={p.id}><button className="pa-sb-page" aria-current={page?.id === p.id ? 'page' : undefined} onClick={() => choosePage(p.id)}><span className="pa-sb-thumb">{p.imageAssetId ? <img src={api.storybookAssetUrl(bookId, p.imageAssetId)} loading="lazy" alt="" /> : <BookOpen aria-hidden="true" size={22} />}</span><span><strong>{p.pageNo === 0 ? '封面' : `第 ${p.pageNo} 页`}</strong><span>{p.title}</span><small data-status={p.imageStatus}>{imageStatusLabels[p.imageStatus]}</small></span></button></li>)}</ol> : <p className="pa-sb-empty-small">确认角色后，让文字模型写出封面与完整故事。</p>}
        {pages.length > 0 && <><p className="pa-sb-hint">逐页核对标题、正文、角色与画面。正文是可选择的真实文字，不写入插画像素。</p><button className="pa-primary-button" disabled={blocked || dirty || hasActive || !character.lockedAt || book.confirmedPlanRevision === book.planRevision} onClick={() => window.confirm('已审核封面和所有正文页，确认当前分镜用于付费插画生成？') && void run(() => api.confirmStorybookPlan({ ...revision, planRevision: book.planRevision }), '当前分镜已确认，可以生成插画。')}>{book.confirmedPlanRevision === book.planRevision ? '分镜已确认' : '审核完成，确认分镜'}</button></>}
      </section>
      <section className="pa-sb-canvas-area" aria-label="当前页画布">
        <header className="pa-sb-canvas-head"><h2>{page ? (page.pageNo === 0 ? '封面' : `第 ${page.pageNo} 页`) : '当前页画布'}</h2>{page && <span data-status={page.imageStatus}>{imageStatusLabels[page.imageStatus]}</span>}</header>
        {initialPageId && !pages.some(p => p.id === initialPageId) && <p className="pa-sb-warning">任务原页面不在当前分镜中，已显示当前版本首张页面。</p>}
        {page ? <>
          <article className="pa-sb-paper" aria-label={`${page.pageNo === 0 ? '封面' : `第 ${page.pageNo} 页`}预览`}>
            <div className="pa-sb-illustration">{page.imageAssetId ? <PrivateImage key={page.imageAssetId} bookId={bookId} assetId={page.imageAssetId} alt={page.visualBrief || page.title} /> : <div className="pa-sb-placeholder"><BookOpen aria-hidden="true" size={42} /><span>{imageStatusLabels[page.imageStatus]}</span><small>插画将在这里呈现，不使用示例结果</small></div>}</div>
            <div className="pa-sb-paper-text"><h3>{page.title}</h3><p>{page.text}</p><small>{page.pageNo === 0 ? '封面' : String(page.pageNo).padStart(2, '0')}</small></div>
          </article>
          <p className="pa-sb-hint">本页文字 {Array.from(page.text).length} 字，请按读者年龄核对长度与内容。</p>
          {page.lastError && <p className="pa-sb-error" role="alert">本页生成失败：{page.lastError}</p>}
          {page.imageStatus !== 'success' && page.imageAssetId && <p className="pa-sb-warning">当前显示的是保留的旧图，不代表本次生成已完成。</p>}
          <nav className="pa-sb-page-nav" aria-label="画布翻页"><button className="pa-secondary-button" disabled={index <= 0} onClick={() => choosePage(ordered[index - 1].id)}><CaretLeft aria-hidden="true" size={18} />上一页</button><span>{index + 1} / {ordered.length}</span><button className="pa-secondary-button" disabled={index >= ordered.length - 1} onClick={() => choosePage(ordered[index + 1].id)}>下一页<CaretRight aria-hidden="true" size={18} /></button></nav>
          <details className="pa-sb-prompt pa-panel"><summary>画面说明与提示词编辑</summary><h3>画面说明</h3><p>{page.visualBrief}</p><label>本页插画提示词<textarea rows={5} value={currentPromptDraft?.value ?? page.prompt} disabled={blocked || activeTask(page.imageStatus)} onChange={e => setPromptDraft(e.target.value === page.prompt ? null : { pageId: page.id, value: e.target.value, revision: currentPromptDraft?.revision ?? book.revision })} /></label><p className="pa-sb-hint">修改提示词会使本页插画过期；请勿要求图片模型绘制正文。正文编辑在 P1 开放。</p><div className="pa-sb-actions"><button className="pa-secondary-button" disabled={blocked || !currentPromptDraft || Boolean(draft || consentDraft)} onClick={() => currentPromptDraft && void run(() => api.updateStorybookPrompt({ bookId, pageId: currentPromptDraft.pageId, expectedRevision: currentPromptDraft.revision, prompt: currentPromptDraft.value }), '本页提示词已保存，请重新核对分镜状态。', () => setPromptDraft(null))}>保存提示词</button><button className="pa-secondary-button" disabled={busy || !promptDraft} onClick={() => setPromptDraft(null)}>放弃提示词修改</button><button className="pa-primary-button" disabled={Boolean(illustrationReason) || activeTask(page.imageStatus)} title={illustrationReason ?? undefined} onClick={regenerate}>{page.imageStatus === 'failed' ? '重试本页' : page.imageAssetId ? '重新绘制本页' : '生成本页插画'}</button></div></details>
        </> : <div className="pa-sb-empty pa-sb-empty-canvas"><BookOpen size={56} aria-hidden="true" /><h2>每一页，都留给真实的故事</h2><p>先设置主角并锁定角色图，再生成故事。审核完成后，封面与正文会逐页出现在这里。</p><button className="pa-secondary-button" onClick={() => { setTab('settings'); settingsRef.current?.focus({ preventScroll: true }) }}>从主角设置开始</button></div>}
        {illustrationReason && <p className="pa-sb-hint">{illustrationReason}</p>}
      </section>
    </div>
    <footer className="pa-sb-progress pa-panel" aria-label="全书任务状态">
      <div><strong>插画 {progress.success}/{progress.total} 张成功</strong><p role="status">{progress.active} 个活动任务 · {progress.failed} 页失败 · {progress.stale} 页旧版本</p><progress max={Math.max(1, progress.total)} value={progress.success} aria-label="全书成功插画进度" /></div>
      <div className="pa-sb-actions"><button className="pa-primary-button" disabled={Boolean(illustrationReason) || !remaining.length} title={illustrationReason ?? undefined} onClick={() => window.confirm(`生成 ${remaining.length} 张缺失或过期插画？失败任务请使用「重试失败」。${estimateImages(remaining.length, settings.imageUnitPrice)}。重试可能再次收费。`) && void run(() => api.generateStorybook({ bookId, planRevision: book.planRevision, clientRequestId: crypto.randomUUID(), pageIds: remaining.map(p => p.id) }), result => `已接收 ${result.accepted} 页，跳过 ${result.skipped} 页；结果以 Host 进度为准。`)}>批量生成插画（{remaining.length}）</button>{(['pause', 'resume', 'cancel', 'retry'] as const).map(action => <button key={action} className="pa-secondary-button" disabled={blocked || (action === 'retry' || action === 'resume' ? dirty : false) || (action === 'retry' ? !tasks.some(t => t.status === 'failed') : action === 'resume' ? !tasks.some(t => t.status === 'paused') : action === 'pause' ? !tasks.some(t => t.status === 'running' || t.status === 'queued') : !hasActive)} onClick={() => {
        if ((action === 'cancel' || action === 'retry' || action === 'resume') && !window.confirm(action === 'cancel' ? '取消整书活动任务？已提交到供应商的调用可能仍收费，不保证取消免计费。' : '继续或重试任务可能产生模型费用，确认使用当前已授权配置？')) return
        void run(() => api.controlStorybookTasks(bookId, action), result => `已处理 ${result.changed} 个任务。`)
      }}>{({ pause: '暂停', resume: '继续', cancel: '取消', retry: '重试失败' })[action]}</button>)}</div>
      <p className="pa-sb-hint">预计初次制作 {estimateImages(settings.requestedPages + 2, settings.imageUnitPrice)}：1 张角色图 + 1 张封面 + {settings.requestedPages} 张正文。最大 2 个图片任务并发；取消不能保证免计费。关闭页面不会停止 Host 任务。</p>
      <details><summary>后台任务记录（{tasks.length}）</summary>{tasks.length ? <ul className="pa-sb-task-list">{tasks.map(task => <li key={task.id}><strong>{({ character: '角色 / 能力验证', plan: '故事分镜', illustration: '插画' })[task.operation]}</strong><span>{task.status} · 尝试 {task.attempt} · 重试 {task.retryCount}</span>{task.pageId && <button className="pa-secondary-button" disabled={!pages.some(p => p.id === task.pageId)} onClick={() => choosePage(task.pageId!)}>定位页面</button>}{task.errorMessage && <p className="pa-sb-error">{task.errorMessage}</p>}</li>)}</ul> : <p>还没有提交任务。</p>}</details>
    </footer>
  </section>
}
