/**
 * P1.3 排版主题学习：从授权参考页面提取有限样式 token。
 *
 * 安全约束：
 * - 仅允许 http/https 且 DNS 解析后逐地址校验为公网（禁环回/私网/链路本地/元数据地址）；
 * - 重定向逐跳重新校验（最多 3 跳）；超时与响应体积上限；
 * - 只解析行内样式与基础标签属性，绝不执行页面脚本、不导入任意 CSS/JS。
 */

import { lookup } from 'node:dns/promises'
import { Buffer } from 'node:buffer'
import type { GzhThemeTokens } from '../../shared/gzh/types'
import { validateGzhThemeName, validateGzhThemeTokens } from '../../shared/gzh/validation'
import { GzhError } from './types'

export const THEME_FETCH_TIMEOUT_MS = 12_000
export const THEME_FETCH_MAX_BYTES = 1024 * 1024 * 1.5
export const THEME_MAX_REDIRECTS = 3
/** 粘贴 HTML 提取模式的上限（UI 与后端双重限制）。 */
export const THEME_HTML_PASTE_MAX_BYTES = 1024 * 1024 * 2

const FETCH_USER_AGENT = 'paipiange-gzh-theme-learner/1.0 (authorized reference page style extraction)'

// ---------- SSRF 防护（纯函数，可单测） ----------

function parseIpv4(value: string): number | null {
  const parts = value.split('.')
  if (parts.length !== 4) return null
  let out = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const num = Number(part)
    if (num > 255) return null
    out = out * 256 + num
  }
  return out
}

/** IPv4 是否为内网/保留/组播等不可外访地址。 */
export function isPrivateIpv4(value: string): boolean {
  const ip = parseIpv4(value)
  if (ip === null) return true
  const inRange = (base: number, bits: number) => ip >>> (32 - bits) === base >>> (32 - bits)
  return (
    inRange(0, 8) ||
    inRange(10 << 24, 8) ||
    inRange(100 << 24 | 64 << 16, 10) ||
    inRange(127 << 24, 8) ||
    inRange(169 << 24 | 254 << 16, 16) ||
    inRange(172 << 24 | 16 << 16, 12) ||
    inRange(192 << 24, 24) ||
    inRange(192 << 24 | 168 << 16, 16) ||
    inRange(198 << 24 | 18 << 16, 15) ||
    inRange(198 << 24 | 51 << 16 | 100 << 8, 24) ||
    inRange(203 << 24 | 113 << 16, 24) ||
    inRange(224 << 24, 4) ||
    inRange(240 << 24, 4)
  )
}

function parseIpv6Groups(value: string): number[] | null {
  let text = value.trim()
  if (text.includes('%')) text = text.slice(0, text.indexOf('%'))
  const doubleColon = text.indexOf('::')
  const head = doubleColon >= 0 ? text.slice(0, doubleColon) : text
  const tail = doubleColon >= 0 ? text.slice(doubleColon + 2) : ''
  const parseSide = (side: string): number[] | null => {
    if (!side) return []
    const parts = side.split(':')
    const groups: number[] = []
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return null
      groups.push(Number.parseInt(part, 16))
    }
    return groups
  }
  const headGroups = parseSide(head)
  const tailGroups = parseSide(tail)
  if (!headGroups || !tailGroups) return null
  if (doubleColon >= 0) {
    const missing = 8 - headGroups.length - tailGroups.length
    if (missing < 1) return null
    return [...headGroups, ...new Array<number>(missing).fill(0), ...tailGroups]
  }
  return headGroups.length === 8 ? headGroups : null
}

/** IPv6 是否为环回/ULA/链路本地/组播/映射私网等不可外访地址。 */
export function isPrivateIpv6(value: string): boolean {
  const groups = parseIpv6Groups(value)
  if (!groups) return true
  const first = groups[0]
  const second = groups[1]
  if (groups.every((g) => g === 0)) return true // ::
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true // ::1
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true // fec0::/10 site-local (deprecated)
  if ((first & 0xff00) === 0xff00) return true // ff00::/8 multicast
  // ::ffff:a.b.c.d 与 ::a.b.c.d 的 IPv4 映射
  const mapped = groups.slice(0, 5).every((g) => g === 0)
  if (mapped && (groups[5] === 0xffff || groups[5] === 0)) {
    const v4 = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`
    return isPrivateIpv4(v4)
  }
  return false
}

/** 主机名是否允许外访：拒绝裸 IP（非公网）并校验全部 DNS 解析地址。 */
export async function assertPublicHost(hostname: string): Promise<void> {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare.endsWith('.local')) {
    throw new GzhError('不允许访问本机或本地域名', 'THEME_FETCH_BLOCKED', 422)
  }
  const bareV4 = parseIpv4(bare)
  if (bareV4 !== null) {
    if (isPrivateIpv4(bare)) throw new GzhError('不允许访问内网地址', 'THEME_FETCH_BLOCKED', 422)
    return
  }
  if (bare.includes(':')) {
    if (isPrivateIpv6(bare)) throw new GzhError('不允许访问内网地址', 'THEME_FETCH_BLOCKED', 422)
    return
  }
  let addresses: Array<{ address: string }>
  try {
    addresses = await lookup(bare, { all: true, verbatim: true })
  } catch (cause) {
    throw new GzhError(`无法解析参考页面域名: ${cause instanceof Error ? cause.message : String(cause)}`, 'THEME_FETCH_FAILED', 422)
  }
  if (addresses.length === 0) throw new GzhError('参考页面域名无法解析', 'THEME_FETCH_FAILED', 422)
  for (const { address } of addresses) {
    const blocked = address.includes(':') ? isPrivateIpv6(address) : isPrivateIpv4(address)
    if (blocked) throw new GzhError('该域名解析到内网地址，已拒绝访问', 'THEME_FETCH_BLOCKED', 422)
  }
}

function parsePublicUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new GzhError('参考页面地址无效，请输入完整的 http(s) 链接', 'PLAN_INVALID', 400)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new GzhError('仅支持 http/https 参考页面', 'PLAN_INVALID', 400)
  }
  if (url.username || url.password) {
    throw new GzhError('参考页面地址不能包含账号口令', 'PLAN_INVALID', 400)
  }
  return url
}

/** 抓取公网参考页面原文（SSRF 防护 + 重定向复检 + 超时/体积上限）。 */
export async function fetchPublicHtml(rawUrl: string, signal?: AbortSignal): Promise<string> {
  let current = parsePublicUrl(rawUrl)
  for (let hop = 0; hop <= THEME_MAX_REDIRECTS; hop += 1) {
    await assertPublicHost(current.hostname)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('抓取超时')), THEME_FETCH_TIMEOUT_MS)
    const onOuterAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', onOuterAbort, { once: true })
    try {
      const response = await fetch(current, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': FETCH_USER_AGENT, accept: 'text/html,application/xhtml+xml' },
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) throw new GzhError('参考页面返回跳转但缺少目标地址', 'THEME_FETCH_FAILED', 422)
        current = parsePublicUrl(new URL(location, current).toString())
        continue
      }
      if (!response.ok) {
        throw new GzhError(`抓取参考页面失败（HTTP ${response.status}），请确认你有权访问该页面`, 'THEME_FETCH_FAILED', 422)
      }
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > THEME_FETCH_MAX_BYTES) {
        throw new GzhError('参考页面过大（超过 1.5MB），无法用于样式提取', 'THEME_FETCH_TOO_LARGE', 422)
      }
      if (!response.body) throw new GzhError('参考页面响应为空', 'THEME_FETCH_FAILED', 422)
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > THEME_FETCH_MAX_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new GzhError('参考页面过大（超过 1.5MB），无法用于样式提取', 'THEME_FETCH_TOO_LARGE', 422)
        }
        chunks.push(value)
      }
      return Buffer.concat(chunks).toString('utf8')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onOuterAbort)
    }
  }
  throw new GzhError(`重定向超过 ${THEME_MAX_REDIRECTS} 次，已停止跟随`, 'THEME_FETCH_FAILED', 422)
}

// ---------- 样式 token 提取（纯函数，可单测） ----------

const STYLE_ATTR_RE = /\bstyle\s*=\s*("([^"]*)"|'([^']*)')/gi

interface StyleMap extends Record<string, string[]> {}

function parseStyleValue(value: string): StyleMap {
  const map: StyleMap = {}
  for (const part of value.split(';')) {
    const sep = part.indexOf(':')
    if (sep <= 0) continue
    const key = part.slice(0, sep).trim().toLowerCase()
    let item = part.slice(sep + 1).trim().toLowerCase()
    item = item.replace(/\s*!important\s*$/, '')
    if (!key || !item || ['inherit', 'initial', 'unset', 'revert', 'none', 'transparent'].includes(item)) continue
    if (!map[key]) map[key] = []
    map[key].push(item)
  }
  return map
}

type Counter = Map<string, string[]>

function bump(counter: Counter, key: string, label: string) {
  const list = counter.get(key) ?? []
  list.push(label)
  counter.set(key, list)
}

function dominant(counter: Counter): string | null {
  let best: string | null = null
  let bestCount = 0
  for (const [key, list] of counter) {
    if (list.length > bestCount) {
      best = key
      bestCount = list.length
    }
  }
  return best
}

const FONT_FIRST_RE = /^[a-zA-Z0-9\u4e00-\u9fff ,.-]{1,80}$/
const CSS_VAR_RE = /^var\(/

function firstFontStack(value: string): string | null {
  const raw = value.trim().toLowerCase()
  if (!raw || CSS_VAR_RE.test(raw) || raw.includes('url(')) return null
  const parts = raw.split(',').map((part) => part.trim().replace(/^['"]|['"]$/g, '').trim()).filter(Boolean).slice(0, 3)
  const joined = parts.join(',')
  if (!joined || !FONT_FIRST_RE.test(joined)) return null
  return joined
}

const COLORISH_RE = /^(#[0-9a-f]{3,8}|(?:rgb|rgba)\([\d\s.,%]+\))$/i

function isColorish(value: string): boolean {
  return COLORISH_RE.test(value) && !/^#fff(fff)?$/.test(value) && !/^#000(000)?$/.test(value)
}

function collectTagStyles(html: string, tag: string): Array<{ kind: string; style: StyleMap }> {
  const out: Array<{ kind: string; style: StyleMap }> = []
  const openRe = new RegExp(`<${tag}\\b([^>]*)>`, 'gi')
  let match: RegExpExecArray | null
  while ((match = openRe.exec(html)) !== null) {
    const attrs = match[1] ?? ''
    for (const styleMatch of attrs.matchAll(STYLE_ATTR_RE)) {
      const value = styleMatch[2] ?? styleMatch[3] ?? ''
      out.push({ kind: tag, style: parseStyleValue(value) })
    }
  }
  return out
}

/** 从授权参考页面 HTML 提取有限排版 token（不执行脚本）。 */
export function extractThemeTokensFromHtml(rawHtml: string): { tokens: GzhThemeTokens; notes: string[] } {
  let html = rawHtml
  if (html.length > THEME_HTML_PASTE_MAX_BYTES) {
    html = html.slice(0, THEME_HTML_PASTE_MAX_BYTES)
  }
  html = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|iframe|object|embed|svg|canvas)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style|noscript|template|iframe|object|embed|svg|canvas)\b[^>]*\/?>/gi, '')

  const textColors: Counter = new Map()
  const bgColors: Counter = new Map()
  const headingColors: Counter = new Map()
  const linkColors: Counter = new Map()
  const fonts: Counter = new Map()
  const sizes: Counter = new Map()
  const lineHeights: Counter = new Map()
  const letterSpacings: Counter = new Map()

  const consider = (style: StyleMap, isHeading: boolean, isLink: boolean) => {
    for (const color of style['color'] ?? []) {
      if (!isColorish(color)) continue
      bump(textColors, color, isHeading ? 'heading' : isLink ? 'link' : 'text')
      if (isHeading) bump(headingColors, color, 'heading')
      if (isLink) bump(linkColors, color, 'link')
    }
    for (const bg of style['background-color'] ?? style['background'] ?? []) {
      if (!isColorish(bg)) continue
      bump(bgColors, bg, 'bg')
    }
    for (const font of style['font-family'] ?? []) {
      const stack = firstFontStack(font)
      if (stack) bump(fonts, stack, 'font')
    }
    for (const size of style['font-size'] ?? []) {
      const px = /^(\d+(?:\.\d+)?)px$/.exec(size)
      if (px) {
        const num = Number(px[1])
        if (num >= 12 && num <= 20) bump(sizes, `${num}px`, 'size')
      }
    }
    for (const lh of style['line-height'] ?? []) {
      const num = /^(\d+(?:\.\d+)?)$/.exec(lh)
      if (num) {
        const value = Number(num[1])
        if (value >= 1.2 && value <= 2.6) bump(lineHeights, num[1], 'lh')
      }
    }
    for (const ls of style['letter-spacing'] ?? []) {
      const px = /^(\d+(?:\.\d+)?)px$/.exec(ls)
      if (px) {
        const num = Number(px[1])
        if (num >= 0 && num <= 2) bump(letterSpacings, `${num}px`, 'ls')
      }
    }
  }

  // 通用标签行内样式（div/section/article/main/p/li/td/span/strong 等）
  for (const { style } of collectTagStyles(html, '(?:div|section|article|main|p|li|td|th|span|strong|em|blockquote|ul|ol|body)')) {
    consider(style, false, false)
  }
  for (const { style } of collectTagStyles(html, 'h[1-6]')) consider(style, true, false)
  for (const { style } of collectTagStyles(html, 'a')) consider(style, false, true)

  // <font color size face> 与 <body text/link/bgcolor> 兼容
  const fontTagRe = /<font\b([^>]*)>/gi
  let fontMatch: RegExpExecArray | null
  while ((fontMatch = fontTagRe.exec(html)) !== null) {
    const attrs = fontMatch[1] ?? ''
    const color = /\bcolor\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    if (color && isColorish((color[2] ?? color[3] ?? color[4] ?? '').trim())) {
      bump(textColors, (color[2] ?? color[3] ?? color[4] ?? '').trim().toLowerCase(), 'font-tag')
    }
    const size = /\bsize\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    if (size) {
      const num = Number(size[2] ?? size[3] ?? size[4])
      if (Number.isFinite(num) && num >= 1 && num <= 7) bump(sizes, `${12 + num}px`, 'font-tag')
    }
    const face = /\bface\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    if (face) {
      const stack = firstFontStack(face[2] ?? face[3] ?? face[4] ?? '')
      if (stack) bump(fonts, stack, 'font-tag')
    }
  }
  const bodyTag = /<body\b([^>]*)>/i.exec(html)?.[1] ?? ''
  for (const [attr, counter] of [['text', textColors], ['link', linkColors], ['bgcolor', bgColors]] as const) {
    const found = new RegExp(`\\b${attr}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(bodyTag)
    const value = (found?.[2] ?? found?.[3] ?? found?.[4] ?? '').trim().toLowerCase()
    if (value && isColorish(value)) bump(counter, value, 'body-attr')
  }

  const tokens: GzhThemeTokens = {}
  const notes: string[] = []
  const pick = (counter: Counter, field: keyof GzhThemeTokens, label: string) => {
    const value = dominant(counter)
    if (value && !(field in tokens)) {
      ;(tokens as Record<string, unknown>)[field] = value
      notes.push(`${label}：${value}`)
    }
  }
  pick(textColors, 'textColor', '正文色')
  pick(headingColors, 'headingColor', '标题色')
  pick(linkColors, 'accent', '强调色')
  pick(bgColors, 'cardBg', '底色')
  pick(fonts, 'font', '正文字体')
  pick(sizes, 'bodySize', '正文字号')
  pick(lineHeights, 'lineHeight', '行高')
  pick(letterSpacings, 'letterSpacing', '字距')

  if (Object.keys(tokens).length === 0) {
    throw new GzhError('未从页面中提取到可用的排版样式（颜色/字体/字号等）。该页面可能主要依赖外部样式表或脚本渲染，建议改用 JSON token 导入。', 'THEME_EXTRACT_EMPTY', 422)
  }
  const checked = validateGzhThemeTokens(tokens)
  if (!checked.ok || !checked.value) {
    throw new GzhError(`提取到的样式无法通过主题校验：${checked.error ?? '未知原因'}`, 'THEME_EXTRACT_FAILED', 422)
  }
  return { tokens: checked.value, notes }
}

/** 从页面标题推导主题名（1~12 字符，失败返回 null）。 */
export function themeNameFromPage(html: string): string | null {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''
  const cleaned = title.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  const checked = validateGzhThemeName(cleaned)
  return checked.ok ? checked.value! : null
}