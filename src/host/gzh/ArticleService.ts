import type { ArticleBlock } from '../../shared/gzh/types'

/** 统计纯汉字字数（与上游 validate_article.py 口径一致）。 */
export function countCjk(text: string): number {
  const match = text.match(/[\u4e00-\u9fff]/g)
  return match ? match.length : 0
}

/**
 * 把 Markdown 安全解析为 ArticleBlock AST（canonical source）。
 * 绝不引入 HTML：所有 HTML 标签一律剥离，行内 Markdown 由渲染层处理。
 */
export function markdownToBlocks(markdown: string): ArticleBlock[] {
  const blocks: ArticleBlock[] = []
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let index = 0
  let seq = 0
  const nextId = () => `b${(seq += 1)}`

  const pushTextBlock = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    blocks.push({ id: nextId(), kind: 'p', text: trimmed.slice(0, 4000) })
  }

  while (index < lines.length) {
    const line = lines[index]

    // 代码块
    if (/^```/.test(line.trim())) {
      const lang = line.trim().slice(3).trim()
      const buffer: string[] = []
      index += 1
      while (index < lines.length && !/^```/.test(lines[index].trim())) {
        buffer.push(stripInlineHtml(lines[index]))
        index += 1
      }
      index += 1
      blocks.push({ id: nextId(), kind: 'code', text: buffer.join('\n').slice(0, 20000), lang })
      continue
    }

    const trimmed = line.trim()
    if (!trimmed) {
      index += 1
      continue
    }

    // 标题（正文禁止 h1：单 # 也降级为 h2）
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    if (heading) {
      const depth = heading[1].length
      blocks.push({ id: nextId(), kind: depth >= 3 ? 'h3' : 'h2', text: stripInlineHtml(heading[2]).trim().slice(0, 120) })
      index += 1
      continue
    }

    // 图片（独立成行：支持 https?:// 外链与本地 asset:<id> 素材引用）
    const image = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/.exec(trimmed)
    if (image) {
      const [, alt, rawSrc, caption] = image
      const assetMatch = /^asset:([a-zA-Z0-9_-]{4,80})$/.exec(rawSrc)
      blocks.push({
        id: nextId(),
        kind: 'img',
        alt: stripInlineHtml(alt).trim().slice(0, 120),
        assetId: assetMatch ? assetMatch[1] : undefined,
        src: !assetMatch && /^https?:\/\//i.test(rawSrc) ? rawSrc.slice(0, 2048) : undefined,
        caption: caption?.trim().slice(0, 200),
      })
      index += 1
      continue
    }

    // 分隔线 / 表格分隔行：跳过
    if (/^(-{3,}|\*{3,})$/.test(trimmed) || /^\|?[\s:|-]+\|[\s:|-]*$/.test(trimmed)) {
      index += 1
      continue
    }

    // 表格
    if (trimmed.startsWith('|')) {
      const rows: string[][] = []
      while (index < lines.length && lines[index].trim().startsWith('|')) {
        const cells = lines[index].trim().split('|').slice(1, -1).map((cell) => cell.trim())
        if (cells.some((cell) => cell && !/^[-:]+$/.test(cell))) {
          rows.push(cells.map((cell) => cell.slice(0, 200)))
        }
        index += 1
      }
      if (rows.length > 0) blocks.push({ id: nextId(), kind: 'table', items: rows.flat() })
      continue
    }

    // 无序/有序列表
    const listMatch = /^([-*+]|\d+[.、)])\s+(.*)$/.exec(trimmed)
    if (listMatch) {
      const ordered = /^\d/.test(listMatch[1])
      const items: string[] = []
      while (index < lines.length) {
        const item = /^([-*+]|\d+[.、)])\s+(.*)$/.exec(lines[index].trim())
        if (!item) break
        items.push(stripInlineHtml(item[2]).trim().slice(0, 500))
        index += 1
      }
      blocks.push({ id: nextId(), kind: 'list', items: items.filter(Boolean).slice(0, 30), ordered })
      continue
    }

    // 引用
    if (trimmed.startsWith('>')) {
      const buffer: string[] = []
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        buffer.push(stripInlineHtml(lines[index].trim().replace(/^>\s?/, '')))
        index += 1
      }
      blocks.push({ id: nextId(), kind: 'quote', text: buffer.join('\n').trim().slice(0, 2000) })
      continue
    }

    // 普通段落：合并到空行
    const buffer: string[] = [stripInlineHtml(trimmed)]
    index += 1
    while (index < lines.length && lines[index].trim() && !/^(#{1,6}\s|>|[-*+]\s|\d+[.、)]\s|!\[|\||```)/.test(lines[index].trim())) {
      buffer.push(stripInlineHtml(lines[index].trim()))
      index += 1
    }
    pushTextBlock(buffer.join('\n'))
  }

  return blocks
}

function stripInlineHtml(value: string): string {
  return value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

/** 段落级纯文本（供质检与字数统计）。 */
export function blocksToPlainText(blocks: ArticleBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case 'h2':
        case 'h3':
        case 'p':
        case 'quote':
        case 'callout':
          return block.text ?? ''
        case 'list':
          return (block.items ?? []).join(' ')
        case 'code':
          return block.text ?? ''
        case 'img':
          return block.alt ?? ''
        case 'table':
          return (block.items ?? []).join(' ')
        default:
          return ''
      }
    })
    .join(' ')
}

/** 统计 AST 中的配图数量（仅本地素材或外链图片）。 */
export function countImageBlocks(blocks: ArticleBlock[]): number {
  return blocks.filter((block) => block.kind === 'img' && Boolean(block.assetId || block.src)).length
}

/** AST → Markdown（导出用；行内格式原样保留，图片占位与标题结构恢复）。 */
export function blocksToMarkdown(blocks: ArticleBlock[]): string {
  const lines: string[] = []
  for (const block of blocks) {
    switch (block.kind) {
      case 'h2':
        lines.push('', `## ${block.text ?? ''}`)
        break
      case 'h3':
        lines.push('', `### ${block.text ?? ''}`)
        break
      case 'p':
        lines.push('', block.text ?? '')
        break
      case 'list':
        lines.push('', (block.items ?? []).map((item) => `${block.ordered ? '1. ' : '- '}${item}`).join('\n'))
        break
      case 'quote':
        lines.push('', (block.text ?? '').split('\n').map((line) => `> ${line}`).join('\n'))
        break
      case 'img': {
        const src = block.assetId ? `asset:${block.assetId}` : block.src ?? ''
        lines.push('', `![${block.alt ?? ''}](${src}${block.caption ? ` "${block.caption}"` : ''})`)
        break
      }
      case 'code':
        lines.push('', `\`\`\`${block.lang ?? ''}`, block.text ?? '', '```')
        break
      case 'callout':
        lines.push('', `> ${(block.text ?? '').split('\n').join('\n> ')}`)
        break
      case 'table': {
        const cells = block.items ?? []
        if (cells.length > 0) {
          lines.push('', `| ${cells.join(' | ')} |`)
        }
        break
      }
      default:
        break
    }
  }
  return lines.join('\n').trim()
}
