import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertSafePublicUrl, fetchSourcePage, githubRepoOf } from './ResearchService'

afterEach(() => vi.unstubAllGlobals())

describe('assertSafePublicUrl（SSRF 防护）', () => {
  it('仅接受 http/https 链接', async () => {
    await expect(assertSafePublicUrl('ftp://example.com/x')).rejects.toThrow('仅支持 http')
    await expect(assertSafePublicUrl('file:///etc/passwd')).rejects.toThrow('仅支持 http')
  })

  it('拒绝内嵌凭据', async () => {
    await expect(assertSafePublicUrl('https://user:pass@example.com/x')).rejects.toThrow('链接不能包含用户名或密码')
  })

  it('拒绝内网与本机 IPv4 地址', async () => {
    await expect(assertSafePublicUrl('http://127.0.0.1/x')).rejects.toThrow('禁止访问内网或本机地址')
    await expect(assertSafePublicUrl('http://10.0.0.8/x')).rejects.toThrow('禁止访问内网或本机地址')
    await expect(assertSafePublicUrl('http://192.168.1.1/x')).rejects.toThrow('禁止访问内网或本机地址')
    await expect(assertSafePublicUrl('http://172.16.1.1/x')).rejects.toThrow('禁止访问内网或本机地址')
    await expect(assertSafePublicUrl('http://100.64.0.1/x')).rejects.toThrow('禁止访问内网或本机地址')
    await expect(assertSafePublicUrl('http://0.0.0.0/x')).rejects.toThrow('禁止访问内网或本机地址')
  })

  it('拒绝 IPv6 本机/链路本地地址', async () => {
    await expect(assertSafePublicUrl('http://[::1]/x')).rejects.toThrow('内网')
    await expect(assertSafePublicUrl('http://[fe80::1]/x')).rejects.toThrow('内网')
  })

  it('封禁云元数据地址', async () => {
    await expect(assertSafePublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow('禁止访问该地址')
    await expect(assertSafePublicUrl('http://metadata.google.internal/computeMetadata/v1/')).rejects.toThrow('禁止访问该地址')
  })

  it('域名解析到内网地址时阻止访问', async () => {
    await expect(assertSafePublicUrl('http://localhost/x')).rejects.toThrow('内网')
  })

  it('公网地址通过校验', async () => {
    await expect(assertSafePublicUrl('https://8.8.8.8/page')).resolves.toBeInstanceOf(URL)
  })
})

describe('githubRepoOf', () => {
  it('识别 /owner/repo 主页', () => {
    expect(githubRepoOf(new URL('https://github.com/lukaizj/gzh-article-pipeline'))).toEqual({
      owner: 'lukaizj', repo: 'gzh-article-pipeline',
    })
    expect(githubRepoOf(new URL('https://github.com/owner/repo/'))).toEqual({ owner: 'owner', repo: 'repo' })
    expect(githubRepoOf(new URL('https://github.com/paipiange/gongzuotai.git'))).toEqual({ owner: 'paipiange', repo: 'gongzuotai' })
  })

  it('忽略组织/话题/特性页与深层路径', () => {
    expect(githubRepoOf(new URL('https://github.com/orgs/community'))).toBeNull()
    expect(githubRepoOf(new URL('https://github.com/topics/ai'))).toBeNull()
    expect(githubRepoOf(new URL('https://github.com/owner/repo/issues/1'))).toBeNull()
    expect(githubRepoOf(new URL('https://example.com/owner/repo'))).toBeNull()
  })
})

describe('fetchSourcePage', () => {
  it('对本机地址直接拒绝，不发起请求（端到端 SSRF）', async () => {
    const server = createServer((_req, res) => { res.end('should not be reached') })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    try {
      await expect(fetchSourcePage(`http://127.0.0.1:${port}/secret`)).rejects.toThrow('禁止访问内网或本机地址')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('解析公网页面标题、摘要、发布时间与正文（fetch 桩）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      `<!DOCTYPE html><html><head>
        <title>测试页面标题</title>
        <meta property="og:site_name" content="示例站">
        <meta name="description" content="这是摘要内容">
        <meta property="article:published_time" content="2026-12-01T10:00:00+08:00">
      </head><body><p>正文第一段内容比较长，包含足够多的中文字符用于提取。</p><p>正文第二段补充更多信息。</p></body></html>`,
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    )))
    const page = await fetchSourcePage('https://8.8.8.8/article')
    expect(page.title).toBe('测试页面标题')
    expect(page.siteName).toBe('示例站')
    expect(page.excerpt).toBe('这是摘要内容')
    expect(page.publishedAt).toBe('2026-12-01')
    expect(page.text).toContain('正文第一段')
    expect(page.text).toContain('正文第二段')
  })

  it('拒绝非 HTML 内容类型', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('binary', {
      status: 200, headers: { 'content-type': 'application/octet-stream' },
    })))
    await expect(fetchSourcePage('https://8.8.8.8/file.bin')).rejects.toThrow('不支持的内容类型')
  })

  it('HTTP 错误状态给出可读错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })))
    await expect(fetchSourcePage('https://8.8.8.8/missing')).rejects.toThrow('请求失败（HTTP 404）')
  })

  it('GitHub API 触发 403 限流时自动降级到仓库主页 HTML 与 raw README', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('api.github.com')) {
        return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url === 'https://github.com/paipiange/gongzuotai') {
        return new Response(
          `<!DOCTYPE html><html><head><title>paipiange/gongzuotai</title><meta property="og:description" content="拍片哥工作台：本地优先的多端自媒体创作工作台"></head><body><p>本地优先的一站式创作工作台，支持公众号与漫画创作。</p></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        )
      }
      if (url.includes('raw.githubusercontent.com/paipiange/gongzuotai/HEAD/README.md')) {
        return new Response('# 拍片哥工作台\n\n一站式公众号、手绘漫画与童话书本地创作工具。', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        })
      }
      return new Response('not found', { status: 404 })
    }))
    const page = await fetchSourcePage('https://github.com/paipiange/gongzuotai')
    expect(page.title).toBe('paipiange/gongzuotai')
    expect(page.siteName).toBe('GitHub')
    expect(page.excerpt).toContain('拍片哥工作台')
    expect(page.text).toContain('一站式公众号、手绘漫画与童话书本地创作工具')
  })

  it('GitHub API 与主页均返回 403 时仍可通过 raw README 降级成功', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('raw.githubusercontent.com/paipiange/gongzuotai/HEAD/README.md')) {
        return new Response('# 拍片哥工作台\n\n支持公众号三写作风格与一键同步草稿箱。', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        })
      }
      return new Response('forbidden', { status: 403, headers: { 'content-type': 'text/html' } })
    }))
    const page = await fetchSourcePage('https://github.com/paipiange/gongzuotai')
    expect(page.title).toBe('paipiange/gongzuotai')
    expect(page.text).toContain('支持公众号三写作风格与一键同步草稿箱')
  })
})
