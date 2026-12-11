import { describe, expect, it } from 'vitest'
import {
  assertPublicHost,
  extractThemeTokensFromHtml,
  isPrivateIpv4,
  isPrivateIpv6,
  themeNameFromPage,
} from './ThemeLearner'

describe('ThemeLearner SSRF 防护', () => {
  it('isPrivateIpv4 拒绝环回/私网/链路本地/保留段，允许公网 IP', () => {
    for (const ip of [
      '0.0.0.0',
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '10.255.255.255',
      '100.64.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '192.168.1.100',
      '169.254.169.254',
      '224.0.0.1',
      'not-an-ip',
    ]) {
      expect(isPrivateIpv4(ip), `应拒绝 ${ip}`).toBe(true)
    }

    for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '93.184.216.34']) {
      expect(isPrivateIpv4(ip), `应允许 ${ip}`).toBe(false)
    }
  })

  it('isPrivateIpv6 拒绝环回/ULA/链路本地/映射内网，允许公网 IPv6', () => {
    for (const ip of [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%eth0',
      'ff02::1',
      '::ffff:7f00:1',
      '::ffff:0a00:1',
      '::ffff:a9fe:a9fe',
      '::ffff:c0a8:0101',
      'invalid',
    ]) {
      expect(isPrivateIpv6(ip), `应拒绝 ${ip}`).toBe(true)
    }

    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888']) {
      expect(isPrivateIpv6(ip), `应允许 ${ip}`).toBe(false)
    }
  })

  it('assertPublicHost 拒绝 localhost、内网裸 IP', async () => {
    await expect(assertPublicHost('localhost')).rejects.toThrow(/本机|本地/)
    await expect(assertPublicHost('127.0.0.1')).rejects.toThrow(/不允许访问内网地址/)
    await expect(assertPublicHost('169.254.169.254')).rejects.toThrow(/不允许访问内网地址/)
    await expect(assertPublicHost('[::1]')).rejects.toThrow(/不允许访问内网地址/)
    await expect(assertPublicHost('8.8.8.8')).resolves.toBeUndefined()
  })
})

describe('ThemeLearner 样式 token 提取', () => {
  it('从参考 HTML 提取主导颜色、字体、字号、行高与字距', () => {
    const html = `
      <html>
        <head><title>松烟排版参考</title></head>
        <body bgcolor="#f9f5ec">
          <h2 style="color: #7c3f1c; font-family: PingFang SC, sans-serif;">标题</h2>
          <p style="color: #333842; font-size: 16px; line-height: 1.85; letter-spacing: 0.5px; font-family: PingFang SC, sans-serif;">正文一段</p>
          <p style="color: #333842; font-size: 16px; line-height: 1.85; letter-spacing: 0.5px;">正文二段</p>
          <a style="color: #1f6feb;" href="https://example.com">参考链接</a>
        </body>
      </html>
    `
    const { tokens, notes } = extractThemeTokensFromHtml(html)
    expect(tokens.textColor).toBe('#333842')
    expect(tokens.headingColor).toBe('#7c3f1c')
    expect(tokens.accent).toBe('#1f6feb')
    expect(tokens.cardBg).toBe('#f9f5ec')
    expect(tokens.bodySize).toBe('16px')
    expect(tokens.lineHeight).toBe('1.85')
    expect(tokens.letterSpacing).toBe('0.5px')
    expect(tokens.font).toBe('pingfang sc,sans-serif')
    expect(notes.length).toBeGreaterThanOrEqual(6)
    expect(themeNameFromPage(html)).toBe('松烟排版参考')
  })

  it('剔除 script 与 style 标签后再提取，不把脚本/样式表内容混入 token', () => {
    const html = `
      <style>p { color: #ff00ff; font-size: 19px; }</style>
      <script>const s = '<p style="color:#00ff00;font-size:18px;">fake</p>';</script>
      <p style="color:#2b3a4a;font-size:15px;">真实正文</p>
    `
    const { tokens } = extractThemeTokensFromHtml(html)
    expect(tokens.textColor).toBe('#2b3a4a')
    expect(tokens.bodySize).toBe('15px')
  })

  it('空或无可用样式的 HTML 抛出 THEME_EXTRACT_EMPTY', () => {
    expect(() => extractThemeTokensFromHtml('<html><body><p>纯文本无样式</p></body></html>')).toThrow(/未从页面中提取到可用的排版样式/)
    expect(() => extractThemeTokensFromHtml('')).toThrow(/未从页面中提取到可用的排版样式/)
  })
})
