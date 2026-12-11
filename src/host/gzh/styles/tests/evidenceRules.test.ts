import { describe, expect, it } from 'vitest'
import { markdownToBlocks } from '../../ArticleService'
import { runDualStyleValidation } from '../StyleValidator'
import { resolveDualStyleOptions } from '../StyleRegistry'
import { stripProtectedZones } from '../rules/commonEvidenceRules'

function padParagraphs(base: string, repeat: number): string {
  return Array.from({ length: repeat }, (_, i) => `${base}（第${i + 1}段补充观察，具体数据 ${20 + i} 秒完成处理。）`).join('\n\n')
}

describe('dual-style evidence & 4-layer quality rules', () => {
  it('excludes protected zones (URLs, code, timestamps, ratios, direct quotes) from punctuation checks', async () => {
    const md = [
      '最近看到一款开源整理工具，仓库地址在 https://github.com/example/local-tidy 发布了 2026-04-20 14:30:00 的新版本。',
      '',
      '它的界面比例支持 16:9 和 3:4 两种窗口模式，官方说明里写着「专注本地隐私：绝不上传文件」。',
      '',
      '```bash',
      'tidy --mode:fast --ratio 16:9 "C:\\work\\docs"',
      '```',
      '',
      '行内命令 `tidy --time 09:30 --tag "invoice"` 也能直接跑起来。',
      '',
      padParagraphs('这款本地文件整理工具用清晰的规则把散落的图片和发票归类，减少桌面杂乱，让人重新找回秩序感', 26),
    ].join('\n')

    const stripped = stripProtectedZones(md)
    expect(stripped).not.toContain('https://')
    expect(stripped).not.toContain('16:9')
    expect(stripped).not.toContain('14:30:00')
    expect(stripped).not.toContain('专注本地隐私：绝不上传文件')

    const options = resolveDualStyleOptions({ styleId: 'khazix', lengthMode: 'standard', evidenceMode: 'source-based' })
    const report = await runDualStyleValidation({
      title: '一款本地文件整理工具如何把杂乱下载目录变清爽',
      markdown: md,
      blocks: markdownToBlocks(md),
      options,
      sources: [],
      imageCount: 4,
    })

    expect(report.passed).toBe(true)
    expect(report.issues.some((i) => i.code === 'khazix:excess_colons')).toBe(false)
    expect(report.issues.some((i) => i.code === 'khazix:double_quotes')).toBe(false)
  })

  it('blocks fabricated first-person hands-on claims when evidenceMode is source-based', async () => {
    const md = [
      '昨晚我实测了这款本地文件整理工具，在我电脑上跑了一遍，实测耗时只有 3 秒，我花了 99 元买了会员。',
      '',
      padParagraphs('这款工具按后缀自动整理下载目录，支持批量重命名与撤销操作，提升日常办公效率', 14),
    ].join('\n')

    const options = resolveDualStyleOptions({ styleId: 'khazix-paipiange', lengthMode: 'standard', evidenceMode: 'source-based' })
    const report = await runDualStyleValidation({
      title: '本地文件整理工具实用功能拆解与使用边界',
      markdown: md,
      blocks: markdownToBlocks(md),
      options,
      sources: [],
      imageCount: 3,
    })

    expect(report.passed).toBe(false)
    expect(report.hardFails).toBeGreaterThan(0)
    expect(report.issues.some((i) => i.code === 'evidence:fabricated_hands_on' && i.severity === 'error')).toBe(true)
  })

  it('blocks impersonating 卡兹克 as the narrator', async () => {
    const md = [
      '大家好，我是数字生命卡兹克，今天来聊一款本地文件整理工具。',
      '',
      padParagraphs('通过清晰的规则配置，本地文件整理工具可以自动归类发票与截图，整个流程在离线环境运行', 24),
    ].join('\n')

    const options = resolveDualStyleOptions({ styleId: 'khazix', lengthMode: 'standard', evidenceMode: 'source-based' })
    const report = await runDualStyleValidation({
      title: '一款离线本地文件整理工具背后的设计思路',
      markdown: md,
      blocks: markdownToBlocks(md),
      options,
      sources: [],
      imageCount: 4,
    })

    expect(report.passed).toBe(false)
    expect(report.issues.some((i) => i.code === 'evidence:impersonation' && i.severity === 'error')).toBe(true)
  })

  it('allows real first-person metrics in hands-on mode and checks metric preservation', async () => {
    const md = [
      '昨晚我在 Windows 11 笔记本上用 LocalTidy v1.4.2 实测了下载目录整理。',
      '',
      '整理 1000 个零散文件耗时 23 秒，内存占用约 180MB，所有移动操作都能一键撤销，没有误删原文件。',
      '',
      '唯一要注意的是中文扫描版 PDF 识别偏慢，而且暂不支持直接挂载网盘目录。',
      '',
      padParagraphs('日常桌面和下载目录堆满截图、合同与发票时，先预览再执行分类能大幅省去手动拖拽的麻烦', 10),
    ].join('\n')

    const options = resolveDualStyleOptions({
      styleId: 'khazix-paipiange',
      lengthMode: 'standard',
      evidenceMode: 'hands-on',
      experience: {
        device: 'Windows 11',
        version: 'LocalTidy v1.4.2',
        metrics: '整理 1000 个文件耗时 23 秒，内存 180MB',
        limitations: '中文扫描 PDF 识别慢',
      },
    })
    const report = await runDualStyleValidation({
      title: '实测 LocalTidy：23秒整理1000个杂乱文件',
      markdown: md,
      blocks: markdownToBlocks(md),
      options,
      sources: [],
      imageCount: 3,
    })

    expect(report.passed).toBe(true)
    expect(report.issues.some((i) => i.code === 'evidence:fabricated_hands_on')).toBe(false)
    expect(report.issues.some((i) => i.code === 'evidence:hands_on_metrics_missing')).toBe(false)
  })

  it('does not contaminate khazix with olive 26-char title hard fail', async () => {
    const title29Chars = '为什么一个离线本地文件整理小工具让我重新找回了桌面秩序感'
    expect(title29Chars.length).toBeGreaterThan(26)
    expect(title29Chars.length).toBeLessThanOrEqual(30)

    const md = padParagraphs('把散落的截图、发票和文档交回本地离线规则处理，你才会意识到清爽桌面带来的松弛感有多珍贵', 26)
    const options = resolveDualStyleOptions({ styleId: 'khazix', lengthMode: 'standard', evidenceMode: 'source-based' })
    const report = await runDualStyleValidation({
      title: title29Chars,
      markdown: md,
      blocks: markdownToBlocks(md),
      options,
      sources: [],
      imageCount: 4,
    })

    expect(report.passed).toBe(true)
    expect(report.hardFails).toBe(0)
  })

  it('degrades honestly to needs-review when model-assisted review fails or returns invalid JSON', async () => {
    const md = padParagraphs('这款离线本地整理工具提供规则预览与回滚日志，帮助用户在几分钟内把下载目录清理干净', 12)
    const options = resolveDualStyleOptions({ styleId: 'khazix-paipiange', lengthMode: 'standard', evidenceMode: 'source-based' })

    const report = await runDualStyleValidation(
      {
        title: '离线本地文件整理工具实用体验与注意事项',
        markdown: md,
        blocks: markdownToBlocks(md),
        options,
        sources: [],
        imageCount: 3,
      },
      {
        reviewPrompt: 'review prompt',
        modelReview: async () => { throw new Error('上游模型超时') },
      },
    )

    expect(report.degradedStatus).toBe('needs-review')
    expect(report.degradedReason).toContain('超时')
    expect(report.issues.some((i) => i.code === 'review:degraded')).toBe(true)
  })
})
