import { ArrowRight, ArrowSquareOut, CaretRight, CopySimple, FileText, GithubLogo, Shuffle, Sparkle } from '@phosphor-icons/react'
import { useMemo } from 'react'

const HOME_GITHUB_REPO_URL = 'https://github.com/paipiange/gongzuotai'
import { categoryPills, inspirations, quickActions, type PageId, type QuickAction, type StudioId } from './data'
import type { CreationRecord } from './workspaceStore'
import { assetUrl } from './hostClient'
import type { TemplateRecord } from './hostClient'
import { EmptyState, ScenicArt, SectionHeading, formatLocalTime, statusLabels, studioLabels, type ToastState } from './primitives'
import { Hero } from './chrome'
import { HomeUpdateButton } from './UpdateCheck'

export function InspirationCard({ index, onShuffle, onCreate }: { index: number; onShuffle: () => void; onCreate: () => void }) {
  const item = inspirations[index]
  return (
    <section className="pa-inspiration-card">
      <div className="pa-inspiration-card__top">
        <span><Sparkle aria-hidden="true" size={16} weight="duotone" />创作灵感</span>
        <button type="button" onClick={onShuffle}><Shuffle aria-hidden="true" size={15} />换一换</button>
      </div>
      <div className="pa-inspiration-card__copy">
        <small>{item.eyebrow}</small>
        <h2>{item.title}</h2>
        <p>{item.description}</p>
      </div>
      <button type="button" className="pa-inspiration-card__visual" onClick={onCreate}>
        <ScenicArt variant={item.art} label={`${item.title}主题原创插画`} />
        <span>一键创作<ArrowRight aria-hidden="true" size={16} /></span>
      </button>
    </section>
  )
}

export function QuickCard({ item, onOpen }: { item: QuickAction; onOpen: (id: StudioId) => void }) {
  const Icon = item.icon
  return (
    <button type="button" className="pa-quick-card" onClick={() => onOpen(item.id)}>
      <ScenicArt variant={item.art} label={`${item.title}原创背景插画`} />
      <span className="pa-quick-card__shade" />
      <span className="pa-quick-card__body">
        <span className="pa-quick-card__icon"><Icon aria-hidden="true" size={21} weight="duotone" /></span>
        <span className="pa-quick-card__copy"><strong>{item.title}</strong><small>{item.description}</small></span>
        <span className="pa-quick-card__arrow"><CaretRight aria-hidden="true" size={17} /></span>
      </span>
    </button>
  )
}

export function RecentCreationList({ creations, onOpen }: { creations: CreationRecord[]; onOpen: (creation: CreationRecord) => void }) {
  return (
    <div className="pa-recent-list">
      {creations.slice(0, 4).map((creation) => (
        <button key={creation.id} type="button" className="pa-recent-item" onClick={() => onOpen(creation)}>
          <span className="pa-recent-item__icon"><FileText aria-hidden="true" size={19} weight="duotone" /></span>
          <span className="pa-recent-item__copy"><strong>{creation.title}</strong><small>{studioLabels[creation.studio]} · {formatLocalTime(creation.updatedAt)}</small></span>
          <span className="pa-status-badge" data-status={creation.status}>{statusLabels[creation.status]}</span>
          <CaretRight aria-hidden="true" size={16} />
        </button>
      ))}
    </div>
  )
}

export function HomePage({
  inspirationIndex,
  activeCategory,
  creations,
  carouselImages,
  carouselIntervalMs,
  homeTemplates,
  onCategory,
  onShuffle,
  onOpenStudio,
  onOpenCreation,
  onNavigate,
  onToast,
}: {
  inspirationIndex: number
  activeCategory: string
  creations: CreationRecord[]
  carouselImages?: string[]
  carouselIntervalMs?: number
  homeTemplates: TemplateRecord[]
  onCategory: (category: string) => void
  onShuffle: () => void
  onOpenStudio: (studio: StudioId) => void
  onOpenCreation: (creation: CreationRecord) => void
  onNavigate: (page: PageId) => void
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const visibleActions = useMemo(() => {
    if (activeCategory === '热门推荐') return quickActions.slice(0, 4)
    return quickActions.filter((item) => item.category === activeCategory)
  }, [activeCategory])

  const openGithubRepo = () => {
    window.open(HOME_GITHUB_REPO_URL, '_blank', 'noopener,noreferrer')
  }

  const copyGithubRepo = async () => {
    try {
      await navigator.clipboard.writeText(HOME_GITHUB_REPO_URL)
      onToast(`已复制仓库地址：${HOME_GITHUB_REPO_URL}`, 'success')
    } catch {
      onToast('复制失败，请点击打开仓库后从地址栏复制', 'warning')
    }
  }

  return (
    <div className="pa-home">
      <div className="pa-home__hero-grid">
        <Hero
          onStart={() => onOpenStudio('article')}
          images={carouselImages}
          intervalMs={carouselIntervalMs}
          secondaryAction={
            <>
              <HomeUpdateButton onToast={onToast} />
              <button
                type="button"
                className="pa-hero-update-button pa-hero-github-button"
                onClick={openGithubRepo}
                title={`打开开源仓库：${HOME_GITHUB_REPO_URL}`}
              >
                <GithubLogo aria-hidden="true" size={16} weight="duotone" />
                <span>GitHub · paipiange/gongzuotai</span>
                <ArrowSquareOut aria-hidden="true" size={14} />
              </button>
            </>
          }
        />
        <InspirationCard index={inspirationIndex} onShuffle={onShuffle} onCreate={() => onOpenStudio('article')} />
      </div>

      <div className="pa-category-pills" aria-label="创作类型筛选">
        {categoryPills.map((category) => (
          <button key={category} type="button" data-active={activeCategory === category} aria-pressed={activeCategory === category} onClick={() => onCategory(category)}>
            {category}
          </button>
        ))}
      </div>

      <div className="pa-quick-grid" data-count={visibleActions.length}>
        {visibleActions.map((item) => <QuickCard key={item.id} item={item} onOpen={onOpenStudio} />)}
      </div>

      <div className="pa-home__bottom-grid">
        <section className="pa-panel pa-templates-panel">
          <SectionHeading title="模板中心" action="更多模板" onAction={() => onNavigate('templates')} />
          {homeTemplates.length === 0 ? (
            <EmptyState title="暂无模板" description="模板中心还没有可用模板，可到「设置中心 → 模板管理」导入，或等待内置模板加载。" action="前往模板中心" onAction={() => onNavigate('templates')} />
          ) : (
            <div className="pa-template-grid">
              {homeTemplates.slice(0, 5).map((template, index) => (
                <button key={template.id} type="button" className="pa-template-card" onClick={() => onNavigate('templates')}>
                  <span className="pa-template-card__art">
                    {template.coverAssetId ? (
                      <img className="pa-template-card__cover" src={assetUrl(template.coverAssetId)} alt={`${template.name}模板封面`} loading="lazy" />
                    ) : (
                      <ScenicArt variant={(['blossom', 'river', 'portrait', 'court', 'night'] as const)[index % 5]} label={`${template.name}模板插画`} />
                    )}
                  </span>
                  <span className="pa-template-card__copy"><strong>{template.name}</strong><small>{template.description || '按模板提示词快速生成内容'}</small></span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="pa-panel pa-recent-panel">
          <SectionHeading title="创作记录" action="查看更多" onAction={() => onNavigate('history')} />
          {creations.some((item) => item.status !== 'archived')
            ? <RecentCreationList creations={creations.filter((item) => item.status !== 'archived')} onOpen={onOpenCreation} />
            : <EmptyState title="还没有创作记录" description="完成并保存内容后，会在这里显示真实的本地记录。" action="开始创作" onAction={() => onOpenStudio('article')} />}
        </section>
      </div>

      <footer className="pa-panel pa-home__repo-bar" aria-label="开源仓库地址">
        <div className="pa-home__repo-info">
          <GithubLogo aria-hidden="true" size={18} weight="duotone" />
          <strong>开源仓库</strong>
          <button type="button" className="pa-home__repo-link" onClick={openGithubRepo}>
            {HOME_GITHUB_REPO_URL}
            <ArrowSquareOut aria-hidden="true" size={14} />
          </button>
        </div>
        <div className="pa-home__repo-actions">
          <button type="button" className="pa-secondary-button" onClick={() => void copyGithubRepo()}>
            <CopySimple aria-hidden="true" size={15} />复制地址
          </button>
          <button type="button" className="pa-secondary-button" onClick={openGithubRepo}>
            <GithubLogo aria-hidden="true" size={15} />打开 GitHub
          </button>
        </div>
      </footer>
    </div>
  )
}
