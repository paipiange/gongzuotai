import { SlidersHorizontal, Sparkle } from '@phosphor-icons/react'
import { useState } from 'react'
import type {
  GzhArchetype,
  GzhEvidenceMode,
  GzhLengthMode,
  GzhStyleId,
  GzhStylePublicInfo,
  GzhStyleWeightConfig,
} from '../../../shared/gzh/types'

export interface GzhStylePickerValue {
  styleId: GzhStyleId
  lengthMode: GzhLengthMode
  customMinCjk: number
  customMaxCjk: number
  evidenceMode: GzhEvidenceMode
  archetype: GzhArchetype
  styleWeights?: GzhStyleWeightConfig
}

const ARCHETYPE_OPTIONS: Array<{ id: GzhArchetype; label: string; hint: string }> = [
  { id: 'tool-share', label: '工具分享型', hint: '突出痛点、实用亮点、部署与避坑' },
  { id: 'product-review', label: '产品体验型', hint: '围绕真实场景体验与同类自然对比' },
  { id: 'phenomenon', label: '现象解读型', hint: '观察→好奇→拆解→落回现实' },
  { id: 'investigation', label: '调查实验型', hint: '按过程层层推进，记录每步发现' },
  { id: 'methodology', label: '方法论分享型', hint: '结构化经验拆解，每条有案例托底' },
]

export const FEATURED_STYLE_IDS: GzhStyleId[] = ['paipiange', 'khazix', 'khazix-paipiange']

export function isDualStyle(styleId: GzhStyleId): boolean {
  return styleId === 'khazix' || styleId === 'khazix-paipiange'
}

export function GzhStylePicker({
  presets,
  allStyles,
  value,
  onChange,
  onRecommendImages,
}: {
  presets: GzhStylePublicInfo[]
  allStyles: Array<{ id: GzhStyleId; name: string; description: string; minCjk: number; maxCjk: number }>
  value: GzhStylePickerValue
  onChange: (patch: Partial<GzhStylePickerValue>) => void
  onRecommendImages?: (count: number) => void
}) {
  const [weightsOpen, setWeightsOpen] = useState(false)

  const featuredPresets = FEATURED_STYLE_IDS
    .map((id) => presets.find((p) => p.id === id))
    .filter((p): p is GzhStylePublicInfo => Boolean(p))
  const otherStyles = allStyles.filter((s) => !FEATURED_STYLE_IDS.includes(s.id))
  const activePreset = presets.find((p) => p.id === value.styleId) ?? null
  const isDual = isDualStyle(value.styleId)

  const selectStyle = (nextId: GzhStyleId) => {
    const preset = presets.find((p) => p.id === nextId)
    const nextLength: GzhLengthMode = 'standard'
    const nextArchetype: GzhArchetype = nextId === 'khazix' ? 'phenomenon' : 'tool-share'
    const std = preset?.lengthProfiles.find((lp) => lp.mode === 'standard')
    onChange({
      styleId: nextId,
      lengthMode: nextLength,
      archetype: nextArchetype,
      customMinCjk: std?.minCjk ?? (nextId === 'khazix' ? 1500 : 600),
      customMaxCjk: std?.maxCjk ?? (nextId === 'khazix' ? 3500 : 1000),
      styleWeights: undefined,
    })
    if (std && onRecommendImages) onRecommendImages(std.recommendedImages)
  }

  const selectLengthMode = (mode: GzhLengthMode) => {
    const profile = activePreset?.lengthProfiles.find((lp) => lp.mode === mode)
    onChange({
      lengthMode: mode,
      ...(profile ? { customMinCjk: profile.minCjk, customMaxCjk: profile.maxCjk } : {}),
    })
    if (profile && onRecommendImages) onRecommendImages(profile.recommendedImages)
  }

  const activeProfile = activePreset?.lengthProfiles.find((lp) => lp.mode === value.lengthMode)
  const currentWeights = value.styleWeights ?? {}

  const updateWeight = (key: keyof GzhStyleWeightConfig, num: number) => {
    onChange({
      styleWeights: {
        narrative: currentWeights.narrative ?? (value.styleId === 'khazix' ? 85 : 60),
        utility: currentWeights.utility ?? (value.styleId === 'khazix' ? 55 : 85),
        brevity: currentWeights.brevity ?? (value.styleId === 'khazix' ? 45 : 85),
        depth: currentWeights.depth ?? (value.styleId === 'khazix' ? 85 : 65),
        [key]: num,
      },
    })
  }

  return (
    <div className="pa-gzh__style-picker" data-testid="gzh-style-picker">
      <div className="pa-gzh__field">
        <span className="pa-gzh__field-label">
          <Sparkle aria-hidden="true" size={14} weight="duotone" /> 精选三写作风格 <em>（拍片哥 · 卡神 · 拍片哥和卡神）</em>
        </span>
        <div className="pa-gzh__style-cards" role="radiogroup" aria-label="三写作风格选择">
          {featuredPresets.map((preset) => {
            const selected = value.styleId === preset.id
            const std = preset.lengthProfiles.find((lp) => lp.mode === 'standard')
            const metaText = preset.id === 'paipiange'
              ? '短平快 · 强钩子 · 少废话'
              : preset.headingPolicy === 'minimal'
                ? '默认无多级标题/列表'
                : '短小标题 ≤3 · 手机短段'
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className="pa-gzh__style-card"
                data-selected={selected ? 'true' : undefined}
                data-style-id={preset.id}
                onClick={() => selectStyle(preset.id)}
              >
                <span className="pa-gzh__style-card-head">
                  <strong>{preset.name}</strong>
                  <span className="pa-gzh__style-card-pill">
                    默认 {std ? `${std.minCjk}–${std.maxCjk}` : `${preset.minCjk}–${preset.maxCjk}`} 字
                  </span>
                </span>
                <span className="pa-gzh__style-card-tagline">{preset.tagline}</span>
                <span className="pa-gzh__style-card-meta">
                  <span>{metaText}</span>
                  <span>·</span>
                  <span>v{preset.styleVersion}</span>
                </span>
                <span className="pa-gzh__style-card-attr">{preset.attribution}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="pa-gzh__field">
        <span className="pa-gzh__field-label">全部文章风格 <em>（含三精选、其他内置与自定义风格）</em></span>
        <select
          className="pa-gzh__select"
          aria-label="选择文章风格"
          value={value.styleId}
          onChange={(event) => selectStyle(event.target.value as GzhStyleId)}
        >
          {featuredPresets.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.name}（默认 {preset.minCjk}~{preset.maxCjk} 字{preset.isDualStyle ? ' · 四层质检' : ''}）
            </option>
          ))}
          {otherStyles.map((style) => (
            <option key={style.id} value={style.id}>
              {style.name}（约 {style.minCjk}~{style.maxCjk} 字）
            </option>
          ))}
        </select>
        {activePreset && !isDual && (
          <span className="pa-gzh__field-hint">{activePreset.description}</span>
        )}
      </div>

      {isDual && (
        <div className="pa-gzh__dual-options">
          <div className="pa-gzh__grid">
            <div className="pa-gzh__field">
              <span className="pa-gzh__field-label">
                篇幅档位
                {activeProfile && <em>（建议配图 {activeProfile.recommendedImages} 张）</em>}
              </span>
              <div className="pa-gzh__segmented" role="group" aria-label="篇幅档位">
                {(['quick', 'standard', 'deep', 'custom'] as const).map((mode) => {
                  const label = mode === 'quick' ? '快速' : mode === 'standard' ? '标准' : mode === 'deep' ? '深度' : '自定义'
                  return (
                    <button
                      key={mode}
                      type="button"
                      data-active={value.lengthMode === mode}
                      onClick={() => selectLengthMode(mode)}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              {activeProfile && (
                <span className="pa-gzh__field-hint">{activeProfile.label} · 建议配图 {activeProfile.recommendedImages} 张</span>
              )}
            </div>

            <div className="pa-gzh__field">
              <span className="pa-gzh__field-label">证据与实测模式</span>
              <div className="pa-gzh__segmented" role="group" aria-label="证据与实测模式">
                <button
                  type="button"
                  data-active={value.evidenceMode === 'source-based'}
                  onClick={() => onChange({ evidenceMode: 'source-based' })}
                >
                  公开资料解读
                </button>
                <button
                  type="button"
                  data-active={value.evidenceMode === 'hands-on'}
                  onClick={() => onChange({ evidenceMode: 'hands-on' })}
                >
                  已有真实实测素材
                </button>
              </div>
              <span className="pa-gzh__field-hint">
                {value.evidenceMode === 'source-based'
                  ? '严格基于参考资料解读，质检将阻断编造「我实测/亲测」或虚假耗时。'
                  : '在下方填写你的真实设备、步骤与原始数据，润色阶段将原样保留。'}
              </span>
            </div>
          </div>

          {value.lengthMode === 'custom' && (
            <div className="pa-gzh__grid">
              <label className="pa-gzh__field">
                <span className="pa-gzh__field-label">自定义最小字数 <em>（200~12000）</em></span>
                <input
                  className="pa-gzh__input"
                  type="number"
                  min={200}
                  max={12000}
                  value={value.customMinCjk}
                  onChange={(event) => onChange({ customMinCjk: Math.max(200, Math.min(12000, Math.round(Number(event.target.value) || 600))) })}
                />
              </label>
              <label className="pa-gzh__field">
                <span className="pa-gzh__field-label">自定义最大字数 <em>（优先级高于风格默认值）</em></span>
                <input
                  className="pa-gzh__input"
                  type="number"
                  min={200}
                  max={12000}
                  value={value.customMaxCjk}
                  onChange={(event) => onChange({ customMaxCjk: Math.max(200, Math.min(12000, Math.round(Number(event.target.value) || 1200))) })}
                />
              </label>
            </div>
          )}

          <div className="pa-gzh__grid">
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">文章原型</span>
              <select
                className="pa-gzh__select"
                aria-label="文章原型"
                value={value.archetype}
                onChange={(event) => onChange({ archetype: event.target.value as GzhArchetype })}
              >
                {ARCHETYPE_OPTIONS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label} — {item.hint}</option>
                ))}
              </select>
            </label>

            <div className="pa-gzh__field pa-gzh__field--align-end">
              <button
                type="button"
                className="pa-gzh__btn pa-gzh__btn--sm"
                aria-expanded={weightsOpen}
                onClick={() => setWeightsOpen((v) => !v)}
              >
                <SlidersHorizontal aria-hidden="true" size={14} />
                高级风格微调{weightsOpen ? '收起' : '（可选）'}
                {value.styleWeights ? ' · 已启用' : ''}
              </button>
              <span className="pa-gzh__field-hint">可选微调故事感/实用度权重，不改变两套内置预设默认值。</span>
            </div>
          </div>

          {weightsOpen && (
            <div className="pa-gzh__weights-box">
              <div className="pa-gzh__weights-head">
                <strong>高级维度权重（0–100）</strong>
                <button
                  type="button"
                  className="pa-gzh__btn pa-gzh__btn--sm"
                  onClick={() => onChange({ styleWeights: undefined })}
                >
                  恢复预设默认
                </button>
              </div>
              <div className="pa-gzh__grid">
                {([
                  ['narrative', '叙事故事感', value.styleId === 'khazix' ? 85 : 60],
                  ['utility', '实用干货密度', value.styleId === 'khazix' ? 55 : 85],
                  ['brevity', '短平快节奏', value.styleId === 'khazix' ? 45 : 85],
                  ['depth', '洞察与原理深度', value.styleId === 'khazix' ? 85 : 65],
                ] as const).map(([key, label, def]) => {
                  const val = currentWeights[key] ?? def
                  return (
                    <label key={key} className="pa-gzh__weight-item">
                      <span>{label} <em>{val}</em></span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={val}
                        onChange={(event) => updateWeight(key, Number(event.target.value))}
                      />
                    </label>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
