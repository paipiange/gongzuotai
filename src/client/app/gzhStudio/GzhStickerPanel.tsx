import {
  ArrowClockwise,
  DownloadSimple,
  FileZip,
  ImageSquare,
  PaperPlaneTilt,
  Plus,
  Trash,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  GZH_STICKER_FONT_SIZES,
  GZH_STICKER_LAYOUTS,
  renderStickerCardSvg,
} from '../../../shared/gzh/stickerCard'
import type {
  GzhStickerCard,
  GzhStickerFontSize,
  GzhStickerLayout,
  GzhStickerPack,
  GzhThemeId,
  GzhThemeInfo,
} from '../../../shared/gzh/types'
import {
  assetUrl,
  createGzhStickerPack,
  deleteGzhStickerPack,
  exportGzhStickerZip,
  generateGzhStickerCard,
  listGzhStickerPacks,
  syncGzhStickerWechat,
  updateGzhStickerPack,
} from '../hostClient'
import { formatLocalTime, type ToastState } from '../primitives'

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export function GzhStickerPanel({
  projectId,
  hasArticle,
  defaultThemeId,
  themeOptions,
  wechatConfigured,
  onOpenSettings,
  onToast,
}: {
  projectId: string
  hasArticle: boolean
  defaultThemeId: GzhThemeId
  themeOptions: GzhThemeInfo[]
  wechatConfigured?: boolean
  onOpenSettings?: () => void
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [packs, setPacks] = useState<GzhStickerPack[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [pointCount, setPointCount] = useState(5)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [cardBusy, setCardBusy] = useState<Record<string, boolean>>({})
  const [dirty, setDirty] = useState(false)

  // 可编辑草稿态
  const [draftTitle, setDraftTitle] = useState('')
  const [draftThemeId, setDraftThemeId] = useState<GzhThemeId>(defaultThemeId)
  const [draftCards, setDraftCards] = useState<GzhStickerCard[]>([])

  const syncActive = useCallback((list: GzhStickerPack[], preferredId?: string | null) => {
    setPacks(list)
    const target = (preferredId ? list.find((p) => p.id === preferredId) : null) ?? list[0] ?? null
    setActiveId(target?.id ?? null)
    if (target) {
      setDraftTitle(target.title)
      setDraftThemeId(target.themeId)
      setDraftCards(target.cards)
      setDirty(false)
    } else {
      setDraftTitle('')
      setDraftCards([])
      setDirty(false)
    }
  }, [])

  const loadPacks = useCallback(async (preferredId?: string | null) => {
    try {
      const list = await listGzhStickerPacks(projectId)
      syncActive(list, preferredId)
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '加载小绿书版本失败', 'warning')
    } finally {
      setLoading(false)
    }
  }, [projectId, syncActive, onToast])

  useEffect(() => {
    void loadPacks()
  }, [loadPacks])

  const activePack = useMemo(() => packs.find((p) => p.id === activeId) ?? null, [packs, activeId])
  const activeTokens = useMemo(
    () => themeOptions.find((t) => t.id === draftThemeId)?.tokens ?? null,
    [themeOptions, draftThemeId],
  )

  const handleCreate = async () => {
    if (busy) return
    setBusy(true)
    try {
      const created = await createGzhStickerPack(projectId, { pointCount, themeId: defaultThemeId })
      await loadPacks(created.id)
      onToast(`已派生 3:4 小绿书独立版本（1 封面 + ${pointCount} 张要点卡）`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '派生小绿书失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const updateCard = (cardId: string, patch: Partial<GzhStickerCard>) => {
    setDraftCards((prev) => prev.map((c) => (c.id === cardId ? { ...c, ...patch } : c)))
    setDirty(true)
  }

  const handleSave = async () => {
    if (!activePack || busy) return
    setBusy(true)
    try {
      const saved = await updateGzhStickerPack(activePack.id, {
        title: draftTitle,
        themeId: draftThemeId,
        cards: draftCards,
      })
      setPacks((prev) => prev.map((p) => (p.id === saved.id ? saved : p)))
      setDraftTitle(saved.title)
      setDraftThemeId(saved.themeId)
      setDraftCards(saved.cards)
      setDirty(false)
      onToast(`小绿书已保存为独立版本 r${saved.revision}（不影响长文正文）`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存小绿书失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const handleGenerateCard = async (card: GzhStickerCard) => {
    if (!activePack || cardBusy[card.id]) return
    // 先保存未提交的文案/提示词，保证生图使用最新内容
    if (dirty) {
      try {
        await updateGzhStickerPack(activePack.id, { title: draftTitle, themeId: draftThemeId, cards: draftCards })
        setDirty(false)
      } catch (cause) {
        onToast(cause instanceof Error ? cause.message : '保存卡片修改失败', 'warning')
        return
      }
    }
    setCardBusy((m) => ({ ...m, [card.id]: true }))
    try {
      const updated = await generateGzhStickerCard(activePack.id, card.id)
      setPacks((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
      setDraftCards(updated.cards)
      onToast(`${card.badge} 配图已生成`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : `${card.badge} 配图生成失败`, 'warning')
      await loadPacks(activePack.id)
    } finally {
      setCardBusy((m) => ({ ...m, [card.id]: false }))
    }
  }

  const handleExportZip = async () => {
    if (!activePack || busy) return
    setBusy(true)
    try {
      if (dirty) {
        await updateGzhStickerPack(activePack.id, { title: draftTitle, themeId: draftThemeId, cards: draftCards })
        setDirty(false)
      }
      const blob = await exportGzhStickerZip(activePack.id)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `xiaolvshu-r${activePack.revision}.zip`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      onToast('已导出 3:4 小绿书卡片 ZIP（含离线预览与 sha256 清单）', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '导出 ZIP 失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const handleSyncWechat = async () => {
    if (!activePack || busy) return
    if (wechatConfigured === false && onOpenSettings) {
      onToast('尚未配置微信公众号凭证，已为你跳转到「设置中心 → 微信公众号」', 'warning')
      onOpenSettings()
      return
    }
    setBusy(true)
    try {
      const result = await syncGzhStickerWechat(activePack.id)
      setPacks((prev) => prev.map((p) => (p.id === result.pack.id ? result.pack : p)))
      onToast(`已同步到公众号贴图草稿箱（media_id: ${result.mediaId}，含 ${result.imageCount} 张图）`, 'success')
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '同步公众号贴图草稿失败'
      if (/AppID|AppSecret|微信公众号/.test(msg) && onOpenSettings) {
        onToast(`${msg}，已为你跳转到设置中心`, 'warning')
        onOpenSettings()
        return
      }
      onToast(msg, 'warning')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    if (!activePack || busy) return
    if (!window.confirm(`确定删除小绿书版本「${activePack.title} (r${activePack.revision})」吗？不会影响长文正文。`)) return
    setBusy(true)
    try {
      await deleteGzhStickerPack(activePack.id)
      await loadPacks()
      onToast('已删除该小绿书版本', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '删除失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  if (!hasArticle) {
    return (
      <section className="pa-gzh__panel pa-gzh__empty">
        <p>请先完成长文「正文撰写」后再派生 3:4 小绿书卡片（长文与小绿书保持独立版本，互不覆盖）。</p>
      </section>
    )
  }

  return (
    <div className="pa-gzh__tabpane">
      <section className="pa-gzh__panel">
        <div className="pa-gzh__editor-toolbar">
          <div>
            <h3 className="pa-gzh__panel-title">小绿书卡片（3:4 · 独立版本）</h3>
            <p className="pa-gzh__summary">
              从当前长文派生 1 张封面 + 4~8 张要点卡；可编辑文本、字号与排版，支持逐图生成/重试、导出 ZIP 及同步公众号贴图草稿箱（不影响长文正文）。
            </p>
          </div>
          <div className="pa-gzh__sticker-create">
            <label className="pa-gzh__sticker-count">
              <span>要点卡数</span>
              <select
                className="pa-gzh__select"
                aria-label="要点卡数量"
                value={pointCount}
                onChange={(event) => setPointCount(Number(event.target.value))}
              >
                {[4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>{n} 张要点（共 {n + 1} 张）</option>
                ))}
              </select>
            </label>
            <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void handleCreate()} disabled={busy}>
              <Plus aria-hidden="true" size={15} />派生新版本
            </button>
          </div>
        </div>

        {packs.length > 0 && (
          <div className="pa-gzh__sticker-bar">
            <div className="pa-gzh__segmented" aria-label="小绿书版本切换">
              {packs.map((pack, idx) => (
                <button
                  key={pack.id}
                  type="button"
                  data-active={pack.id === activeId}
                  onClick={() => syncActive(packs, pack.id)}
                >
                  版本 {packs.length - idx} · r{pack.revision}（长文 r{pack.sourceRevision}）
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {loading ? (
        <section className="pa-gzh__panel pa-gzh__empty"><p>正在加载小绿书版本…</p></section>
      ) : !activePack ? (
        <section className="pa-gzh__panel pa-gzh__empty">
          <ImageSquare aria-hidden="true" size={28} weight="duotone" />
          <p>还没有派生小绿书版本，点击右上角「派生新版本」一键拆出 3:4 封面与要点卡。</p>
        </section>
      ) : (
        <section className="pa-gzh__panel">
          <div className="pa-gzh__grid">
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">小绿书标题</span>
              <input
                className="pa-gzh__input"
                value={draftTitle}
                onChange={(event) => { setDraftTitle(event.target.value); setDirty(true) }}
                aria-label="小绿书标题"
              />
            </label>
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">卡片配色主题</span>
              <select
                className="pa-gzh__select"
                value={draftThemeId}
                onChange={(event) => { setDraftThemeId(event.target.value as GzhThemeId); setDirty(true) }}
                aria-label="小绿书卡片主题"
              >
                {themeOptions.map((theme) => (
                  <option key={theme.id} value={theme.id}>{theme.name}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="pa-gzh__sticker-actions">
            <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void handleSave()} disabled={busy || !dirty}>
              保存修改{dirty ? ' *' : ''}
            </button>
            <button type="button" className="pa-gzh__btn" onClick={() => void handleExportZip()} disabled={busy}>
              <FileZip aria-hidden="true" size={15} />导出小绿书 ZIP
            </button>
            <button type="button" className="pa-gzh__btn" onClick={() => void handleSyncWechat()} disabled={busy}>
              <PaperPlaneTilt aria-hidden="true" size={15} />同步公众号贴图草稿
            </button>
            <button type="button" className="pa-gzh__btn pa-gzh__btn--danger" onClick={() => void handleDelete()} disabled={busy}>
              <Trash aria-hidden="true" size={15} />删除此版本
            </button>
            <span className="pa-gzh__editor-count">
              独立版本 r{activePack.revision} · 派生自长文 r{activePack.sourceRevision} · 更新于 {formatLocalTime(activePack.updatedAt)}
              {activePack.wechatMediaId ? ` · 已同步贴图 (${activePack.wechatMediaId})` : ''}
            </span>
          </div>

          <div className="pa-gzh__sticker-grid">
            {draftCards.map((card) => {
              const isCardBusy = Boolean(cardBusy[card.id])
              const previewSrc = card.assetId
                ? assetUrl(card.assetId)
                : svgToDataUri(renderStickerCardSvg(card, activeTokens))
              return (
                <article key={card.id} className="pa-gzh__sticker-card">
                  <div className="pa-gzh__sticker-preview">
                    <img src={previewSrc} alt={card.title} />
                    <span className="pa-gzh__sticker-tag">{card.badge} · 3:4</span>
                    <span className="pa-gzh__sticker-source">
                      {card.assetId ? 'AI 配图' : '文字卡'}
                    </span>
                  </div>
                  <div className="pa-gzh__sticker-fields">
                    <input
                      className="pa-gzh__input"
                      value={card.title}
                      onChange={(event) => updateCard(card.id, { title: event.target.value })}
                      placeholder="卡片标题"
                      aria-label={`${card.badge} 标题`}
                    />
                    <textarea
                      className="pa-gzh__input"
                      rows={3}
                      value={card.subtitle}
                      onChange={(event) => updateCard(card.id, { subtitle: event.target.value })}
                      placeholder="卡片要点正文"
                      aria-label={`${card.badge} 正文`}
                    />
                    <div className="pa-gzh__sticker-controls">
                      <select
                        className="pa-gzh__select"
                        aria-label={`${card.badge} 排版`}
                        value={card.layout}
                        onChange={(event) => updateCard(card.id, { layout: event.target.value as GzhStickerLayout })}
                      >
                        {GZH_STICKER_LAYOUTS.map((l) => (
                          <option key={l.id} value={l.id}>{l.label}</option>
                        ))}
                      </select>
                      <select
                        className="pa-gzh__select"
                        aria-label={`${card.badge} 字号`}
                        value={card.fontSize}
                        onChange={(event) => updateCard(card.id, { fontSize: event.target.value as GzhStickerFontSize })}
                      >
                        {GZH_STICKER_FONT_SIZES.map((s) => (
                          <option key={s.id} value={s.id}>{s.label}</option>
                        ))}
                      </select>
                    </div>
                    <input
                      className="pa-gzh__input"
                      value={card.imagePrompt}
                      onChange={(event) => updateCard(card.id, { imagePrompt: event.target.value })}
                      placeholder="生图提示词（可选）"
                      aria-label={`${card.badge} 生图提示词`}
                    />
                    {card.error && <p className="pa-gzh__custom-msg pa-gzh__custom-msg--err" role="alert">{card.error}</p>}
                    <div className="pa-gzh__sticker-card-actions">
                      <button
                        type="button"
                        className="pa-gzh__btn pa-gzh__btn--sm"
                        disabled={isCardBusy || busy}
                        onClick={() => void handleGenerateCard(card)}
                      >
                        <ArrowClockwise aria-hidden="true" size={14} />
                        {isCardBusy ? '生图中…' : card.status === 'failed' ? '重试此图' : card.assetId ? '重新生成' : '生成 3:4 配图'}
                      </button>
                      {card.assetId && (
                        <button
                          type="button"
                          className="pa-gzh__btn pa-gzh__btn--sm"
                          disabled={isCardBusy || busy}
                          onClick={() => updateCard(card.id, { assetId: null, status: 'idle', error: null })}
                        >
                          恢复文字卡
                        </button>
                      )}
                      {card.assetId && (
                        <a className="pa-gzh__btn pa-gzh__btn--sm" href={assetUrl(card.assetId)} download={`${card.badge}.png`}>
                          <DownloadSimple aria-hidden="true" size={14} />下载单图
                        </a>
                      )}
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
