import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ComicAspectRatio,
  ComicExportOptions,
  ComicExportResult,
  ComicProjectRecord,
} from '../../shared/comic/types'
import { StorybookError } from '../../shared/storybook/types'
import {
  HeadlessChromiumPdfEngine,
  loadBundledOflFonts,
  type StorybookPdfEngine,
} from '../storybook/StorybookExportService'
import type { AssetRepository } from '../storage/assetRepository'
import type { StoragePaths } from '../storage/paths'
import { renderComicSheetPng } from './ComicCompositor'
import { buildStoredZip } from './StyleImporter'
import { detectEmbeddedSecret } from './StyleValidator'
import { ComicError } from './types'

/**
 * 手绘漫画打包与导出器（遵循 TECH_SPEC 10）：
 * - ZIP 包含：cover.png（如有）、article.txt、article.md、article.html（行内样式+离线 data URI，严格转义无脚本）、
 *   images/01.png...、prompts/storyboard.json、prompts/prompts.txt、project.json（脱敏，不含密钥/服务地址/私人原图）
 * - 支持小红书图集包、4 格拼图与竖版长图导出
 * - 支持脱敏 project.json 安全重新导入校验
 */
export class ComicExporter {
  constructor(
    private readonly assets: AssetRepository,
    private readonly paths: StoragePaths,
    private readonly pdfEngine: StorybookPdfEngine = new HeadlessChromiumPdfEngine(),
  ) {}

  async exportProject(project: ComicProjectRecord, options: Omit<ComicExportOptions, 'projectId'>): Promise<ComicExportResult> {
    const panels = [...project.panels].sort((a, b) => a.panelIndex - b.panelIndex)
    const panelImages: Array<{ index: number; bytes: Buffer; mimeType: string; caption: string; scene: string }> = []

    for (const panel of panels) {
      const targetAssetId = options.useRawImages
        ? (panel.rawAssetId ?? panel.composedAssetId)
        : (panel.composedAssetId ?? panel.rawAssetId)
      if (!targetAssetId) continue
      const asset = this.assets.getById(targetAssetId)
      if (!asset || asset.deletedAt || asset.privateBookId) continue
      try {
        const bytes = readFileSync(this.assets.resolveAbsolutePath(asset))
        panelImages.push({
          index: panel.panelIndex,
          bytes,
          mimeType: asset.mimeType || 'image/png',
          caption: panel.caption,
          scene: panel.scene,
        })
      } catch {
        // 跳过缺失磁盘文件
      }
    }

    if (panelImages.length === 0) {
      throw new ComicError('PLAN_INVALID', '当前作品尚未生成可导出的漫画图片', 400)
    }

    mkdirSync(this.paths.exports, { recursive: true })
    const safeTitle = sanitizeFileName(project.title || 'handdrawn-comic')
    const stamp = Date.now()

    if (options.format === 'pdf') {
      const hashtags = project.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ')
      const spec = resolveComicPdfSpec(project.settings.aspectRatio)
      const fontFiles = loadBundledOflFonts()
      const html = buildComicPdfHtml(project, panelImages, hashtags, spec, fontFiles.size > 0)
      let pdfBytes: Buffer
      try {
        pdfBytes = await this.pdfEngine.renderHtmlToPdf({
          html,
          widthMm: spec.widthMm,
          heightMm: spec.heightMm,
          fontFiles,
        })
      } catch (cause) {
        if (cause instanceof StorybookError) {
          throw new ComicError('EXPORT_FAILED', cause.message, cause.status)
        }
        throw new ComicError('EXPORT_FAILED', cause instanceof Error ? cause.message : '漫画 PDF 导出失败', 502)
      }
      const fileName = `${safeTitle}-${stamp}.pdf`
      writeFileSync(join(this.paths.exports, fileName), pdfBytes)
      return {
        fileName,
        relativePath: `exports/${fileName}`,
        sizeBytes: pdfBytes.byteLength,
        format: 'pdf',
        mimeType: 'application/pdf',
      }
    }

    if (options.format === 'long-image' || options.format === 'grid-4') {
      const png = await renderComicSheetPng({
        images: panelImages.map((img) => ({
          dataUrl: `data:${img.mimeType};base64,${img.bytes.toString('base64')}`,
          caption: img.caption,
        })),
        mode: options.format,
        title: project.title,
      })
      const suffix = options.format === 'grid-4' ? '4grid' : 'long'
      const fileName = `${safeTitle}-${suffix}-${stamp}.png`
      writeFileSync(join(this.paths.exports, fileName), png)
      return {
        fileName,
        relativePath: `exports/${fileName}`,
        sizeBytes: png.byteLength,
        format: options.format,
        mimeType: 'image/png',
      }
    }

    const encoder = new TextEncoder()
    const entries: Array<{ name: string; data: Uint8Array }> = []

    // 1. 封面（如有）与分页图片 images/01.png...
    if (panelImages[0]) {
      entries.push({ name: 'cover.png', data: new Uint8Array(panelImages[0].bytes) })
    }
    for (const img of panelImages) {
      const ext = img.mimeType === 'image/jpeg' ? 'jpg' : img.mimeType === 'image/webp' ? 'webp' : 'png'
      const num = String(img.index).padStart(2, '0')
      entries.push({ name: `images/${num}.${ext}`, data: new Uint8Array(img.bytes) })
    }

    // 2. 文案 TXT / MD / 离线 HTML（所有动态内容严格 HTML 转义，无任何 <script>）
    const hashtags = project.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ')
    const articleTxt = buildArticleTxt(project, hashtags, options.format === 'xhs-pack')
    const articleMd = buildArticleMd(project, panelImages, hashtags)
    const articleHtml = buildOfflineArticleHtml(project, panelImages, hashtags)

    entries.push({ name: 'article.txt', data: encoder.encode(articleTxt) })
    entries.push({ name: 'article.md', data: encoder.encode(articleMd) })
    entries.push({ name: 'article.html', data: encoder.encode(articleHtml) })

    // 3. 分镜与绘画提示词
    const storyboardJson = JSON.stringify(
      project.storyboard ?? {
        title: project.title,
        description: project.description,
        tags: project.tags,
        characters: [],
        pages: panels.map((p) => ({
          index: p.panelIndex,
          scene: p.scene,
          caption: p.caption,
          dialogues: p.dialogues,
          imagePrompt: p.imagePrompt,
          negativePrompt: p.negativePrompt,
          characterIds: p.characterIds,
        })),
      },
      null,
      2,
    )
    const promptsTxt = panels
      .map((p) => `=== 第 ${p.panelIndex} 张 (${p.scene || '分镜'}) ===\nCaption: ${p.caption}\nPositive: ${p.imagePrompt}\nNegative: ${p.negativePrompt}\n`)
      .join('\n')

    entries.push({ name: 'prompts/storyboard.json', data: encoder.encode(storyboardJson) })
    entries.push({ name: 'prompts/prompts.txt', data: encoder.encode(promptsTxt) })

    // 4. 脱敏 project.json（不含 API Key、后端地址、原始私人图片或人物参考图，除非用户明确授权）
    const sanitizedProject = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      title: project.title,
      description: project.description,
      tags: project.tags,
      settings: {
        pageCount: project.settings.resolvedPageCount,
        aspectRatio: project.settings.aspectRatio,
        rewriteMode: project.settings.rewriteMode,
        dialogue: project.settings.dialogue,
        textPlacement: project.settings.textPlacement,
        platform: project.settings.platform,
        engine: project.settings.engine,
      },
      styleSnapshot: {
        schemaVersion: 1,
        name: project.styleSnapshot.name,
        description: project.styleSnapshot.description,
        category: project.styleSnapshot.category,
        prompts: project.styleSnapshot.prompts,
        defaults: project.styleSnapshot.defaults,
      },
      panels: panels.map((p) => ({
        panelIndex: p.panelIndex,
        scene: p.scene,
        caption: p.caption,
        dialogues: p.dialogues,
        imagePrompt: p.imagePrompt,
        negativePrompt: p.negativePrompt,
        characterIds: p.characterIds,
        textPlacement: p.textPlacement,
      })),
    }
    entries.push({ name: 'project.json', data: encoder.encode(JSON.stringify(sanitizedProject, null, 2)) })

    // 仅当用户显式授权时才附加原始素材图片
    if (options.includeSourceImages) {
      let idx = 1
      for (const blk of project.sourceBlocks) {
        if (blk.type !== 'image' || !blk.assetId) continue
        if (blk.purpose === 'character' && !options.includeCharacterRefs) continue
        const asset = this.assets.getById(blk.assetId)
        if (!asset || asset.deletedAt || asset.privateBookId) continue
        try {
          const bytes = readFileSync(this.assets.resolveAbsolutePath(asset))
          const ext = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : 'png'
          entries.push({ name: `sources/source-${String(idx++).padStart(2, '0')}.${ext}`, data: new Uint8Array(bytes) })
        } catch { /* ignore */ }
      }
    }

    const zipBytes = buildStoredZip(entries)
    const suffix = options.format === 'xhs-pack' ? 'xhs-pack' : 'comic'
    const fileName = `${safeTitle}-${suffix}-${stamp}.zip`
    writeFileSync(join(this.paths.exports, fileName), zipBytes)

    return {
      fileName,
      relativePath: `exports/${fileName}`,
      sizeBytes: zipBytes.byteLength,
      format: options.format,
      mimeType: 'application/zip',
    }
  }
}

/** 校验重新导入的 project.json（防凭证泄露、防非法 schema）。 */
export function validateImportedProjectJson(raw: unknown): {
  title: string
  description: string
  tags: string[]
  panels: Array<{
    panelIndex: number
    scene: string
    caption: string
    dialogues: Array<{ speakerId: string; text: string }>
    imagePrompt: string
    negativePrompt: string
    characterIds: string[]
  }>
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ComicError('PLAN_INVALID', '导入的项目 JSON 必须是对象', 400)
  }
  const secretHit = detectEmbeddedSecret(JSON.stringify(raw))
  if (secretHit) {
    throw new ComicError('PLAN_INVALID', `导入项目包含疑似敏感凭证（${secretHit}），已拒绝`, 400)
  }
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
    throw new ComicError('PLAN_INVALID', `不支持的项目 schemaVersion: ${String(obj.schemaVersion)}`, 400)
  }
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 120) : '导入的漫画项目'
  const description = typeof obj.description === 'string' ? obj.description.trim().slice(0, 3000) : ''
  const tags = Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string').slice(0, 12) : []
  const rawPanels = Array.isArray(obj.panels) ? obj.panels : []
  if (rawPanels.length === 0 || rawPanels.length > 20) {
    throw new ComicError('PLAN_INVALID', '导入项目必须包含 1–20 张有效分镜', 400)
  }
  const panels = rawPanels.map((item, idx) => {
    const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    return {
      panelIndex: idx + 1,
      scene: typeof rec.scene === 'string' ? rec.scene.slice(0, 200) : '',
      caption: typeof rec.caption === 'string' ? rec.caption.slice(0, 300) : '',
      dialogues: Array.isArray(rec.dialogues)
        ? rec.dialogues
          .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
          .map((d) => ({
            speakerId: typeof d.speakerId === 'string' ? d.speakerId.slice(0, 64) : '',
            text: typeof d.text === 'string' ? d.text.slice(0, 120) : '',
          }))
          .filter((d) => d.text)
        : [],
      imagePrompt: typeof rec.imagePrompt === 'string' ? rec.imagePrompt.slice(0, 2000) : '',
      negativePrompt: typeof rec.negativePrompt === 'string' ? rec.negativePrompt.slice(0, 800) : '',
      characterIds: Array.isArray(rec.characterIds)
        ? rec.characterIds.filter((c): c is string => typeof c === 'string')
        : [],
    }
  })
  return { title, description, tags, panels }
}

function buildArticleTxt(project: ComicProjectRecord, hashtags: string, xhsMode: boolean): string {
  const title = xhsMode && project.title.length > 20 ? `${project.title.slice(0, 20)}…` : project.title
  const lines = [title, '', project.description].filter((v) => v !== undefined)
  if (hashtags) lines.push('', hashtags)
  return lines.join('\n').trim() + '\n'
}

function buildArticleMd(
  project: ComicProjectRecord,
  images: Array<{ index: number; mimeType: string; caption: string; scene: string }>,
  hashtags: string,
): string {
  const out: string[] = [`# ${project.title || '手绘漫画'}`, '']
  if (project.description) out.push(project.description, '')
  for (const img of images) {
    const ext = img.mimeType === 'image/jpeg' ? 'jpg' : img.mimeType === 'image/webp' ? 'webp' : 'png'
    const num = String(img.index).padStart(2, '0')
    out.push(`![第 ${img.index} 张 - ${img.scene || '漫画'}](./images/${num}.${ext})`)
    if (img.caption) out.push('', `> ${img.caption}`)
    out.push('')
  }
  if (hashtags) out.push(hashtags, '')
  return out.join('\n')
}

export function buildOfflineArticleHtml(
  project: ComicProjectRecord,
  images: Array<{ index: number; bytes: Buffer; mimeType: string; caption: string; scene: string }>,
  hashtags: string,
): string {
  const cards = images.map((img) => {
    const dataUri = `data:${img.mimeType};base64,${img.bytes.toString('base64')}`
    return `<figure style="margin:0 0 24px 0;background:#fff;border:1px solid #e6d6c3;border-radius:14px;overflow:hidden;">
      <img src="${dataUri}" alt="${escapeHtml(`第 ${img.index} 张 ${img.scene}`)}" style="display:block;width:100%;height:auto;" />
      ${img.caption ? `<figcaption style="padding:12px 16px;font-size:15px;line-height:1.6;color:#4a2e1b;background:#fffaf2;">${escapeHtml(img.caption)}</figcaption>` : ''}
    </figure>`
  }).join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(project.title || '手绘漫画')}</title>
</head>
<body style="margin:0;padding:24px 16px;background:#f8f1e7;color:#352115;font-family:'Noto Sans SC','Microsoft YaHei','PingFang SC',sans-serif;">
  <main style="max-width:720px;margin:0 auto;">
    <h1 style="margin:0 0 12px 0;font-size:26px;line-height:1.35;color:#2b180e;">${escapeHtml(project.title || '手绘漫画')}</h1>
    ${project.description ? `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.75;white-space:pre-wrap;color:#543624;">${escapeHtml(project.description)}</p>` : ''}
    ${cards}
    ${hashtags ? `<p style="margin:18px 0 0 0;font-size:14px;color:#8a5632;">${escapeHtml(hashtags)}</p>` : ''}
  </main>
</body>
</html>`
}

export interface ComicPdfSpec {
  widthMm: number
  heightMm: number
  marginMm: number
}

/** 按漫画画幅自适应打印尺寸（参考童话书布局规范：16:9 横版 A4 / 1:1 方形画册 / 竖版 A4）。 */
export function resolveComicPdfSpec(aspectRatio?: ComicAspectRatio): ComicPdfSpec {
  if (aspectRatio === '16:9') {
    return { widthMm: 297, heightMm: 210, marginMm: 10 }
  }
  if (aspectRatio === '1:1') {
    return { widthMm: 210, heightMm: 210, marginMm: 10 }
  }
  return { widthMm: 210, heightMm: 297, marginMm: 10 }
}

/**
 * 构建手绘漫画 PDF 排版 HTML（参考童话书暖色纸面风格：封面页 + 每张分镜独立一页）。
 * 所有动态字段严格 HTML 转义、无任何脚本，图片内嵌 data URI，配合无头 Edge/Chrome 严格 CSP 输出离线 PDF。
 */
export function buildComicPdfHtml(
  project: ComicProjectRecord,
  images: Array<{ index: number; bytes: Buffer; mimeType: string; caption: string; scene: string }>,
  hashtags: string,
  spec: ComicPdfSpec,
  useLoopbackFonts: boolean,
): string {
  const title = project.title?.trim() || '手绘漫画'
  const styleName = project.styleSnapshot?.name?.trim() || '手绘漫画'
  const fontFaceCss = useLoopbackFonts
    ? `@font-face { font-family: 'ComicPdfSans'; src: url('/fonts/NotoSansSC-VF.woff2') format('woff2'); font-weight: 100 900; font-display: block; }
       @font-face { font-family: 'ComicPdfSerif'; src: url('/fonts/SourceHanSerifSC-Heavy.woff2') format('woff2'); font-weight: 700 900; font-display: block; }`
    : ''

  const coverImage = images[0]
  const coverUri = coverImage ? `data:${coverImage.mimeType};base64,${coverImage.bytes.toString('base64')}` : ''

  const coverPage = `<section class="cm-page cm-cover" data-page-no="0" aria-label="封面">
  <div class="cm-frame">
    <div class="cm-cover-head">
      <span class="cm-badge">${escapeHtml(styleName)} · 共 ${images.length} 页分镜</span>
      <h1 class="cm-title">${escapeHtml(title)}</h1>
      ${project.description ? `<p class="cm-desc">${escapeHtml(project.description.slice(0, 260))}</p>` : ''}
    </div>
    <div class="cm-art cm-art--cover">
      ${coverUri ? `<img src="${coverUri}" alt="${escapeHtml(title)}" />` : '<div class="cm-missing">暂无封面图</div>'}
    </div>
    <div class="cm-cover-foot">
      ${hashtags ? `<div class="cm-tags">${escapeHtml(hashtags)}</div>` : ''}
      <div class="cm-folio">拍片哥工作台 · 手绘漫画画册</div>
    </div>
  </div>
</section>`

  const panelPages = images.map((img, i) => {
    const dataUri = `data:${img.mimeType};base64,${img.bytes.toString('base64')}`
    const pageNo = i + 1
    return `<section class="cm-page" data-page-no="${pageNo}" aria-label="${escapeHtml(`第 ${pageNo} 页`)}">
  <div class="cm-frame">
    <div class="cm-art">
      <img src="${dataUri}" alt="${escapeHtml(`第 ${img.index} 张 ${img.scene || '漫画分镜'}`)}" />
    </div>
    <div class="cm-copy">
      ${img.caption ? `<p class="cm-caption">${escapeHtml(img.caption)}</p>` : ''}
      <div class="cm-folio">第 ${pageNo} / ${images.length} 页 · ${escapeHtml(title)}</div>
    </div>
  </div>
</section>`
  }).join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
${fontFaceCss}
@page { size: ${spec.widthMm}mm ${spec.heightMm}mm; margin: 0; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: #faf5ec;
  color: #2b2118;
  font-family: 'ComicPdfSans', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.cm-book {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
}
.cm-page {
  width: ${spec.widthMm}mm;
  height: ${spec.heightMm}mm;
  background: #faf5ec;
  padding: ${spec.marginMm}mm;
  position: relative;
  overflow: hidden;
  page-break-after: always;
  break-after: page;
}
.cm-page:last-child { page-break-after: auto; break-after: auto; }
.cm-frame {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  border: 1px solid #e3d5be;
  border-radius: 4mm;
  overflow: hidden;
  background: #fffdf8;
}
.cm-cover-head {
  padding: 6mm 8mm 4mm;
  text-align: center;
  flex-shrink: 0;
}
.cm-badge {
  display: inline-block;
  padding: 1.2mm 4mm;
  border-radius: 999px;
  background: #f3e5cf;
  color: #7c4d1f;
  font-size: 9.5pt;
  font-weight: 600;
  margin-bottom: 2.5mm;
}
.cm-title {
  margin: 0 0 2mm;
  font-family: 'ComicPdfSerif', 'Songti SC', 'STSong', 'SimSun', serif;
  font-size: 20pt;
  line-height: 1.3;
  color: #6f4518;
}
.cm-desc {
  margin: 0 auto;
  max-width: 165mm;
  font-size: 10.5pt;
  line-height: 1.55;
  color: #54412e;
  white-space: pre-wrap;
}
.cm-art {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  padding: 4mm 5mm;
  background: #f5ecdc;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.cm-art--cover {
  background: #f5ecdc;
  padding: 3mm 8mm;
}
.cm-art img {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 2mm;
  display: block;
}
.cm-missing { color: #8c7357; font-size: 12pt; }
.cm-copy {
  flex-shrink: 0;
  padding: 4mm 7mm 3.5mm;
  border-top: 1px solid #ede1ce;
  background: #fffdf8;
  display: flex;
  flex-direction: column;
  gap: 2mm;
}
.cm-caption {
  margin: 0;
  font-size: 11.5pt;
  line-height: 1.6;
  color: #2b2118;
  text-align: center;
  white-space: pre-wrap;
}
.cm-cover-foot {
  flex-shrink: 0;
  padding: 3.5mm 8mm 4.5mm;
  text-align: center;
  border-top: 1px solid #ede1ce;
}
.cm-tags {
  font-size: 9.5pt;
  color: #8a5632;
  margin-bottom: 1.5mm;
}
.cm-folio {
  text-align: center;
  font-size: 9pt;
  color: #9a8064;
}
@media print {
  body { background: #faf5ec; }
  .cm-page { box-shadow: none; }
}
</style>
</head>
<body>
<main class="cm-book">
${coverPage}
${panelPages}
</main>
</body>
</html>`
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function sanitizeFileName(value: string): string {
  const cleaned = value.trim().replace(/[\\/:*?"<>|#\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
  return cleaned.slice(0, 60) || 'handdrawn-comic'
}
