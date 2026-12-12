import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export interface FetchedPage {
  title: string
  siteName: string
  excerpt: string
  publishedAt: string | null
  license: string | null
  /** 主体纯文本（后续选题/大纲的事实来源）。 */
  text: string
}

export interface FetchOptions {
  signal?: AbortSignal
  maxBytes?: number
  timeoutMs?: number
}

const PRIVATE_IPV4 = /^(10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.)/
const METADATA_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal', 'metadata.goog'])

function isPublicIp(ip: string): boolean {
  if (ip.includes(':')) {
    const lower = ip.toLowerCase()
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return false
    return true
  }
  if (PRIVATE_IPV4.test(ip)) return false
  const octets = ip.split('.').map(Number)
  if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n))) return false
  if (octets[0] >= 224) return false
  if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) return false
  return true
}

/**
 * 校验外链抓取 URL：仅 http/https、无内嵌凭据、DNS 解析结果全部为公网地址，
 * 并封禁云元数据地址（SSRF 防护）。用户显式配置的模型后端不经过本函数。
 */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error('链接格式无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http(s) 链接')
  }
  if (parsed.username || parsed.password) {
    throw new Error('链接不能包含用户名或密码')
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1')
  if (METADATA_HOSTS.has(hostname)) {
    throw new Error('禁止访问该地址')
  }
  if (isIP(hostname)) {
    if (!isPublicIp(hostname)) throw new Error('禁止访问内网或本机地址')
    return parsed
  }
  const addresses = await lookup(hostname, { all: true })
  if (addresses.length === 0) throw new Error('域名无法解析')
  for (const { address } of addresses) {
    if (!isPublicIp(address)) throw new Error('该域名解析到内网地址，已阻止访问')
  }
  return parsed
}

/** GitHub 仓库主页（/owner/repo[/] 或 .git）识别。 */
export function githubRepoOf(url: URL): { owner: string; repo: string } | null {
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return null
  const match = /^\/([^/?#]+)\/([^/?#]+)\/?$/.exec(url.pathname)
  if (!match) return null
  const [, owner, rawRepo] = match
  const repo = rawRepo.replace(/\.git$/i, '')
  if (!repo || owner === 'orgs' || owner === 'topics' || owner === 'features') return null
  return { owner, repo }
}

const DEFAULT_BROWSER_HEADERS: Record<string, string> = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

async function fetchLimited(url: string, options: FetchOptions, init: RequestInit = {}): Promise<{ text: string; finalUrl: string }> {
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000)
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(url, {
      ...init,
      headers: { ...DEFAULT_BROWSER_HEADERS, ...(init.headers as Record<string, string> | undefined) },
      redirect: 'follow',
      signal: controller.signal,
    })
    if (!response.ok) {
      if (response.status === 429) throw new Error('上游服务限流（429），请稍后重试')
      throw new Error(`请求失败（HTTP ${response.status}）`)
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!/text\/html|text\/plain|application\/json|xml/i.test(contentType)) {
      throw new Error(`不支持的内容类型（${contentType.slice(0, 40)}）`)
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) {
      throw new Error(`页面过大（超过 ${Math.floor(maxBytes / 1024 / 1024)}MB），已停止抓取`)
    }
    return { text: buffer.toString('utf8'), finalUrl: response.url }
  } catch (cause) {
    if (options.signal?.aborted) throw new Error('已取消')
    if (cause instanceof Error && cause.name === 'AbortError' && !options.signal?.aborted) {
      throw new Error('抓取超时')
    }
    throw cause instanceof Error ? cause : new Error(String(cause))
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

/** 尝试拉取 GitHub 仓库 README 原文（不消耗 api.github.com 匿名配额）。 */
async function fetchGithubReadme(owner: string, repo: string, options: FetchOptions): Promise<string> {
  const branches = ['HEAD', 'main', 'master']
  const filenames = ['README.md', 'readme.md', 'README.MD']
  for (const branch of branches) {
    for (const file of filenames) {
      if (options.signal?.aborted) return ''
      try {
        const res = await fetchLimited(
          `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${branch}/${file}`,
          { ...options, maxBytes: 512 * 1024, timeoutMs: 6_000 },
          { headers: { accept: 'text/plain,*/*' } },
        )
        const trimmed = res.text.trim()
        if (trimmed.length >= 20) return trimmed.slice(0, 6500)
      } catch {
        // 尝试下一候选分支/文件名
      }
    }
  }
  return ''
}

/** GitHub API 限流（403/429）或不可达时，自动降级为抓取仓库主页 HTML + raw README。 */
async function fetchGithubRepoFallback(
  owner: string,
  repo: string,
  options: FetchOptions,
  apiError: string,
): Promise<FetchedPage> {
  const repoUrl = `https://github.com/${owner}/${repo}`
  let htmlPage: FetchedPage | null = null
  let htmlErr = ''
  try {
    const { text, finalUrl } = await fetchLimited(repoUrl, options)
    htmlPage = parseHtmlPage(text, finalUrl)
  } catch (cause) {
    if (options.signal?.aborted) throw cause
    htmlErr = cause instanceof Error ? cause.message : String(cause)
  }

  const readme = await fetchGithubReadme(owner, repo, options)
  if (!htmlPage && !readme) {
    throw new Error(`GitHub 抓取失败：API 返回 ${apiError}，主页回退失败（${htmlErr || '不可达'}）且 README 未命中`)
  }

  const fullName = `${owner}/${repo}`
  const title = htmlPage?.title?.trim() || fullName
  const desc = htmlPage?.excerpt?.trim() || readme.split(/\r?\n/).find((l) => l.trim().length >= 10)?.trim().slice(0, 260) || fullName
  const parts = [
    desc,
    `GitHub 仓库：${fullName}（${repoUrl}）`,
    htmlPage?.license ? `许可证：${htmlPage.license}` : '开源协议：未核实（API 限流降级抓取）',
    readme ? `README 摘录：\n${readme}` : (htmlPage?.text ? htmlPage.text.slice(0, 6000) : ''),
  ].filter(Boolean)

  return {
    title: fullName,
    siteName: 'GitHub',
    excerpt: `${title}：${desc}`.slice(0, 420),
    publishedAt: htmlPage?.publishedAt ?? null,
    license: htmlPage?.license ?? null,
    text: parts.join('\n\n'),
  }
}

/** 抓取 GitHub 仓库元数据（优先公开 API，遇到 403/429 等限流自动降级到网页 HTML + raw README）。 */
async function fetchGithubRepoMeta(owner: string, repo: string, options: FetchOptions): Promise<FetchedPage> {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'paipiange-gzh-studio' }
  let text: string
  try {
    const res = await fetchLimited(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { ...options, maxBytes: 256 * 1024 },
      { headers },
    )
    text = res.text
  } catch (cause) {
    if (options.signal?.aborted) throw cause
    const apiErr = cause instanceof Error ? cause.message : String(cause)
    return fetchGithubRepoFallback(owner, repo, options, apiErr)
  }
  let data: Record<string, unknown>
  try {
    data = JSON.parse(text) as Record<string, unknown>
  } catch {
    return fetchGithubRepoFallback(owner, repo, options, 'GitHub 元数据解析失败')
  }
  if (typeof data.message === 'string' && (data.documentation_url || data.message.includes('rate limit'))) {
    return fetchGithubRepoFallback(owner, repo, options, `GitHub API：${data.message}`)
  }
  const name = String(data.full_name ?? `${owner}/${repo}`)
  const description = String(data.description ?? '').trim()
  const rawSpdx = data.license && typeof data.license === 'object'
    ? String((data.license as Record<string, unknown>).spdx_id ?? '')
    : ''
  const license = rawSpdx && rawSpdx !== 'NOASSERTION' ? rawSpdx : null
  const stars = typeof data.stargazers_count === 'number' && Number.isFinite(data.stargazers_count)
    ? data.stargazers_count
    : null
  const archived = data.archived === true
  const queriedAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

  // 拉取默认分支最新 commit 日期（严禁用 updated_at 代替）
  let latestCommitDate: string | null = null
  try {
    const commitRes = await fetchLimited(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?per_page=1`,
      { ...options, maxBytes: 128 * 1024, timeoutMs: 8_000 },
      { headers },
    )
    const commits = JSON.parse(commitRes.text) as Array<{ commit?: { committer?: { date?: string }; author?: { date?: string } } }>
    const rawDate = Array.isArray(commits)
      ? (commits[0]?.commit?.committer?.date ?? commits[0]?.commit?.author?.date ?? '')
      : ''
    if (rawDate) latestCommitDate = rawDate.slice(0, 10)
  } catch {
    latestCommitDate = null
  }

  const readme = await fetchGithubReadme(owner, repo, options)

  const commercialNote = license
    ? (/^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|Unlicense)$/i.test(license)
      ? `${license}（通常允许商用，需遵守原许可证署名与免责条款）`
      : /^(GPL|AGPL|LGPL)/i.test(license)
        ? `${license}（强/弱传染性开源协议，商用分发前需核查开源义务）`
        : `${license}（商用边界需核查原协议条款）`)
    : '开源协议：未核实（商用边界未核实）'

  const parts = [
    description,
    `GitHub 仓库：${name}（https://github.com/${name}）${archived ? '（已归档）' : ''}`,
    `Stars：${stars !== null ? stars : '未核实'}（查询时间：${queriedAt}）`,
    `最近提交日期：${latestCommitDate ?? '未核实'}`,
    `许可证与商用评估：${commercialNote}`,
  ].filter(Boolean)
  const textParts = [...parts, ...(readme ? [`README 摘录：\n${readme}`] : [])]
  return {
    title: name,
    siteName: 'GitHub',
    excerpt: parts.join('。') || name,
    publishedAt: latestCommitDate,
    license,
    text: textParts.join('\n\n'),
  }
}

const META_NAME_FIELDS: Record<string, string> = {
  'og:title': 'title',
  'twitter:title': 'title',
  description: 'excerpt',
  'og:description': 'excerpt',
  'twitter:description': 'excerpt',
  'article:published_time': 'publishedAt',
  'og:site_name': 'siteName',
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => {
      try { return String.fromCodePoint(Number(code)) } catch { return '' }
    })
}

function parseHtmlPage(text: string, finalUrl: string): FetchedPage {
  const meta: Record<string, string> = {}

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)
  if (titleMatch) meta.title = decodeEntities(stripTags(titleMatch[1])).trim()

  for (const match of text.matchAll(/<meta[^>]+>/gi)) {
    const tag = match[0]
    const name = /name=["']([^"']+)["']/i.exec(tag)?.[1]
      ?? /property=["']([^"']+)["']/i.exec(tag)?.[1]
    const content = /content=["']([^"']*)["']/i.exec(tag)?.[1]
    if (!name || content === undefined) continue
    const target = META_NAME_FIELDS[name.toLowerCase()]
    if (target && !meta[target]) meta[target] = decodeEntities(content).trim().slice(0, 500)
  }

  // 许可：优先 rel=license，其次常见 CC 声明
  const licenseLink = /<a[^>]+rel=["']license["'][^>]*>/i.exec(text)
    ?? /<link[^>]+rel=["']license["'][^>]*>/i.exec(text)
  let license: string | null = null
  if (licenseLink) {
    const href = /href=["']([^"']+)["']/i.exec(licenseLink[0])?.[1]
    const cc = /creativecommons\.org\/licenses\/([a-z-]+)/i.exec(href ?? '')
    license = cc ? `CC ${cc[1].toUpperCase().replace(/-/g, ' ')}` : href ?? '见页面许可声明'
  } else if (/creativecommons\.org\/licenses\/([a-z-]+)/i.test(text)) {
    const cc = /creativecommons\.org\/licenses\/([a-z-]+)/i.exec(text)![1]
    license = `CC ${cc.toUpperCase().replace(/-/g, ' ')}`
  }

  const body = extractBodyText(text)
  const excerpt = meta.excerpt || body.slice(0, 300)
  const host = safeHostname(finalUrl)
  const publishedAt = normalizeDate(meta.publishedAt)

  return {
    title: meta.title || host,
    siteName: meta.siteName || host,
    excerpt,
    publishedAt,
    license,
    text: [meta.title, meta.excerpt, publishedAt ? `发布时间：${publishedAt}` : '', body.slice(0, 8000)]
      .filter(Boolean)
      .join('\n'),
  }
}

/** 抓取普通网页：标题、站点、摘要、发布时间、许可协议与主体文本。 */
export async function fetchSourcePage(rawUrl: string, options: FetchOptions = {}): Promise<FetchedPage> {
  const url = await assertSafePublicUrl(rawUrl)
  const github = githubRepoOf(url)
  if (github) return fetchGithubRepoMeta(github.owner, github.repo, options)

  const { text, finalUrl } = await fetchLimited(url.toString(), options)
  return parseHtmlPage(text, finalUrl)
}

function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname
  } catch {
    return ''
  }
}

function normalizeDate(value: string | undefined): string | null {
  if (!value) return null
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return null
  return new Date(parsed).toISOString().slice(0, 10)
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

/** 从 HTML 提取主体文本：去掉 script/style/nav/header/footer 后按块密度拼接。 */
function extractBodyText(html: string): string {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ')
  const parts: string[] = []
  for (const match of cleaned.matchAll(/<(p|h1|h2|h3|li|blockquote|pre|td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = stripTags(match[2])
    if (text.length >= 12 || (text.length >= 8 && /[\u4e00-\u9fff]/.test(text))) parts.push(text)
  }
  const body = parts.join('\n').slice(0, 12000)
  return body || stripTags(cleaned).slice(0, 4000)
}
