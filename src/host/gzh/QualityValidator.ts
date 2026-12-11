import type { ArticleBlock, GzhQualityReport, GzhStyleId } from '../../shared/gzh/types'
import { validateLeafIntegrity } from './ThemeRenderer'

/**
 * 9 项质量与合规检测，移植自上游 scripts/validate_article.py。
 * 字数窗口口径按 docs/gzh-pipeline-integration.md：
 * paipiange(300-500) / olive(950-1300) / brief(400-850) / tool_review(500-800) / deep(1000-2200)。
 */

export const STYLE_CJK_WINDOWS: Record<string, { min: number; max: number }> = {
  paipiange: { min: 300, max: 500 },
  olive: { min: 950, max: 1300 },
  brief: { min: 400, max: 850 },
  tool_review: { min: 500, max: 800 },
  deep: { min: 1000, max: 2200 },
  khazix: { min: 1500, max: 3500 },
  'khazix-paipiange': { min: 600, max: 1000 },
}

const TITLE_JARGON_BLACKLIST = [
  'MD', 'Markdown', 'Agent', '智能体', '紫微斗数', '天纪',
  'DNS', '软路由', '旁路由', '抓包', '逆向', '端口映射',
  '固件', '编译', '内网穿透', 'AI切片', '战情室', 'KDBX', 'Docker',
]
const TITLE_GEEK_LABELS = ['GitHub', '开源', '万星']
const LOW_ECPM_BAIT_WORDS = ['白嫖', '破解版', '全网看剧', '打游戏']
const HARD_BANNED_WORDS = ['逼氪']
const PUBLIC_AUDIENCE_KEYWORDS = [
  '电脑', '手机', '浏览器', '微信', 'U盘', '电视', '大屏', '汽车',
  'PDF', '合同', '发票', '银行', '证券', '密码', '金库', '会员', 'VIP',
  '录音笔', '会议', '纪要', '语音', '网课', '英语', '内存', '空间',
  '广告', '文件', '弹窗', '老旧', '省钱', '免费',
  'AI', '豆包', '官方', '教程', '指南', '整理', '总结', '助手',
  '办公', '职场', '数字人', '剪映', '算力', '终端', '非程序员',
]
const HIGH_ECPM_ANCHOR_KEYWORDS = [
  '合同', '发票', '报销', '财务', '银行', '证券', '账密', '密码', '金库',
  'PDF', '办公', 'Excel', '会议', '纪要', '录音笔', '网课', '英语', '企业', '会员', 'VIP',
  '职场', '算力', '选型', '数字人', '非程序员',
]
const VIRAL_HOOK_KEYWORDS = [
  '恶心吐了', '坑爹', '流氓', '别再', '别让', '别花', '别开', '别扔', '别当',
  '太危险', '冤枉钱', '一键', '1秒', '秒变', '连根拔起', '翻倍', '拉满',
  '骗了你', '扒透', '锁死', '彻底', '神作', '神器', '省下', '出精华', '全免费',
  '我把', '我连夜换了', '原来', '居然', '最怕', '每天', '少爬', '替你', '直连', '直接',
  '手搓', '几十块', '闲置', '不用', '一招', '全包', '免费', '开源', '无水印',
  '正式推出', '官方推出', '上线', '实测', '小白', '分钟', '看懂', '上手',
  '开始收费', '收费了', '关闭', '砍', '狠角色', '支持4K', 'MB/s', '邀请码', '真不一样', '能救',
  '选型', '算力', '跑通', '跑通了', '省60%', '不开终端', '非程序员', '元/秒', '指南', '横评', '避坑', '对比', '免费层', '对标',
  '搓了一个', '挖到了', '接管', '太野了', '真香', '真爽', '不限速', '一屏', '不用开会员', '不充会员',
]
const EMPTY_CLICKBAIT_WORDS = [
  '震惊', '揭秘', '不看后悔', '封神了', '逆天了',
  '天塌了', '颠覆认知', '细思极恐', '惊呆了', '吓尿了',
]

const AI_BUZZWORDS = ['赋能', '抓手', '打法', '闭环', '颗粒度', '对齐', '沉淀', '方法论前置', '底层逻辑', '心智', '调性']
const AI_PATTERNS = [
  /在当今.{0,15}的时代/,
  /众所周知/,
  /不言而喻/,
  /综上所述/,
  /总而言之/,
  /最后总结一下/,
  /不仅.{1,25}而且/,
  /!!!+/,
]

const COMPLIANCE_REDLINES: Array<[RegExp, string]> = [
  [/后台回复.{0,12}(领取|获取|密码|暗号)/, '禁止后台回复暗号引流话术'],
  [/(评论区|留言区).{0,10}(聊聊|说说|提问|分享)/, '文末禁止评论区/留言区盖楼引导'],
  [/周杰伦.{0,12}(免费|白嫖|VIP|破解)/, '禁止触碰腾讯音乐周杰伦独家版权红线'],
  [/(QQ音乐|腾讯视频).{0,12}(VIP|SVIP|破解|白嫖)/, '禁止触碰腾讯系 VIP 白嫖版权红线'],
  [/(?<!不用装)(?<!不装)(?<!拒绝)(?<!远离)(?<!非)(?<!不是)(微信群控|微信外挂|微信协议破解)/, '禁止触碰微信生态外挂红线'],
  [/(全网最全|绝对第一|永久破解|100%有效)/, '避免广告法极限/绝对化用词'],
  [/(速看|马上删|再不看就没了|即将删除|惊呆了|吓尿了)/, '禁止营销号紧急诱导恐吓词'],
]
const ENGLISH_RISKY_WORDS = ['crack', 'keygen', 'pirate', 'warez']

const FATIGUE_TITLE_PATTERN = /(受够|网页|开会|图糊|别再|每次).{0,14}[？?!！].{0,4}(电脑|手机)?装这(个|款)?(免费|开源)?(AI)?(工具|神器)/
const RHETORICAL_TEMPLATE_PATTERN = /.{4,18}[？?].{1,14}(?:换|装|用|试试|直接)/

export interface TitleScore {
  score: number
  grade: 'S' | 'A' | 'B' | 'C'
  dimensions: { audience_match_15: number; click_hook_35: number; structure_15: number; viral_potential_35: number }
  notes: string[]
}

export function countCjk(text: string): number {
  const matches = text.match(/[\u4e00-\u9fff]/g)
  return matches ? matches.length : 0
}

function asciiWordMatch(word: string, text: string): boolean {
  if (/^[a-zA-Z0-9.]+$/.test(word)) {
    return new RegExp(`(?<![a-zA-Z])${escapeRegExp(word)}(?![a-zA-Z])`, 'i').test(text)
  }
  return text.includes(word)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 标题四维评分（15/35/15/35），与上游 score_title_4dim 同口径。 */
export function scoreTitle4Dim(title: string): TitleScore {
  const notes: string[] = []
  const audHits = PUBLIC_AUDIENCE_KEYWORDS.filter((k) => title.toLowerCase().includes(k.toLowerCase()))
  const ecpmHits = HIGH_ECPM_ANCHOR_KEYWORDS.filter((k) => title.toLowerCase().includes(k.toLowerCase()))
  const jargonHits = TITLE_JARGON_BLACKLIST.filter((k) => asciiWordMatch(k, title))
  const geekHits = TITLE_GEEK_LABELS.filter((k) => title.toLowerCase().includes(k.toLowerCase()))
  const lowEcpmHits = LOW_ECPM_BAIT_WORDS.filter((k) => title.includes(k))

  let dimA: number
  if (jargonHits.length > 0) {
    dimA = 0
    notes.push(`命中极客/小众黑话 ${jargonHits.join('、')}，定位偏离扣至 0 分`)
  } else if (audHits.length >= 2 && ecpmHits.length > 0) {
    dimA = 15
  } else if (audHits.length >= 2) {
    dimA = 12
    notes.push('具备大众受众词，若能嵌入合同/银行/会议/会员等高 eCPM 锚点词可进一步抬高单价')
  } else if (audHits.length === 1) {
    dimA = 9
  } else {
    dimA = 4
    notes.push('缺少大众日常与高净值场景词（如银行/合同/PDF/会议/手机/电脑/会员），建议替换')
  }
  if (geekHits.length > 0) notes.push(`标题包含技术门脸词 ${geekHits.join('、')}，按双高模型建议改用省钱/安全/效率利益点`)
  if (lowEcpmHits.length > 0) {
    dimA = Math.max(0, dimA - 5)
    notes.push(`命中低 eCPM 引流词 ${lowEcpmHits.join('、')}，极易被系统塞入低单价广告`)
  }

  const hookHits = VIRAL_HOOK_KEYWORDS.filter((k) => title.includes(k))
  const hasNum = /\d+/.test(title)
  const hasPain = ['恶心', '坑爹', '流氓', '别', '危险', '冤枉', '删', '费眼', '限速', '收费', '会员', 'VIP'].some((w) => title.includes(w))
  let dimB = 10
  if (hasPain) dimB += 10
  if (hookHits.length >= 2) dimB += 10
  else if (hookHits.length === 1) dimB += 6
  if (hasNum || title.includes('免费') || title.includes('神器') || title.includes('金库')) dimB += 5
  dimB = Math.min(35, dimB)

  const tlen = title.length
  let dimC = tlen >= 15 && tlen <= 26 ? 8 : tlen <= 30 ? 4 : 0
  if (jargonHits.length === 0 && tlen <= 26) dimC += 7
  else if (tlen > 26) notes.push(`标题长度 ${tlen} 字超过 26 字上限，会被列表折叠截断`)

  const front15 = title.slice(0, 15)
  const front15Anchors = [
    ...PUBLIC_AUDIENCE_KEYWORDS,
    'GitHub', 'DeepSeek', 'Google', 'Gemini', 'Claude', 'Codex',
    'WorkBuddy', 'Qwen', 'GLM', 'Kimi', 'Seedance', 'MiniMax', 'IDM', 'UU远程',
  ]
  const hasFront15Core = front15Anchors.some((k) => front15.toLowerCase().includes(k.toLowerCase())) || /\d+/.test(front15)
  if (tlen > 15 && !hasFront15Core) {
    dimC = Math.max(0, dimC - 5)
    notes.push('前 15 字未落出明确主体或核心收益，微信列表折叠后难以独立撑住点击')
  }

  const isPureQuestion = /(吗？|怎么样？|好不好？)$/.test(title)
  const hasEmotiveColon = /[！？：]/.test(title) && /[：，！]/.test(title)
  const hasMetricOrAnchor = /\d+(?:\.\d+)?\s*(?:MB\/s|GB|4K|倍|款|个|亿|元|分钟|小时|%)/i.test(title)
    || ['IDM', '剪映', 'UU远程', '微信', '字节', '微软', '谷歌', '百度', 'GitHub', 'DeepSeek', 'WorkBuddy', 'Seedance', 'MiniMax', 'Gemini'].some((w) => title.includes(w))
  const hasRationalEval = ['选型', '横评', '指南', '避坑', '对标', '不开终端', '非程序员', '免费层', '算力'].some((w) => title.includes(w))
  let dimD = 12
  if (isPureQuestion) {
    dimD = 6
    notes.push('纯设问弱标题属于 E 级高危格式（历史均阅低）')
  } else {
    if (hasEmotiveColon || (hasRationalEval && hasMetricOrAnchor)) dimD += 12
    if (ecpmHits.length > 0 || hasMetricOrAnchor || hasRationalEval
      || ['神作', '神器', '金库', '全免费', '出精华', '狠角色', '开源版', '无水印', '太野了', '真香'].some((w) => title.includes(w))) dimD += 11
  }
  if (FATIGUE_TITLE_PATTERN.test(title)) {
    dimD = Math.max(6, dimD - 10)
    notes.push('命中高审美疲劳句式（『……？电脑装这免费工具……』），建议改用「具体指标/大牌事件 + 第一人称换新/留白悬念」')
  } else if (RHETORICAL_TEMPLATE_PATTERN.test(title)) {
    dimD = Math.max(6, dimD - 12)
    notes.push('命中套路反问句式（……？换/装……），建议改为第一人称直述或痛点落地陈述以增强活人感')
  }
  const emptyHits = EMPTY_CLICKBAIT_WORDS.filter((w) => title.includes(w))
  if (emptyHits.length > 0) {
    dimD = Math.max(0, dimD - 18)
    notes.push(`命中空洞标题党禁用词 ${emptyHits.join('、')}，请替换为具体数字或真人口语感叹`)
  }
  dimD = Math.min(35, dimD)

  const total = dimA + dimB + dimC + dimD
  const grade = total >= 90 ? 'S' : total >= 75 ? 'A' : total >= 60 ? 'B' : 'C'
  return {
    score: total,
    grade,
    dimensions: { audience_match_15: dimA, click_hook_35: dimB, structure_15: dimC, viral_potential_35: dimD },
    notes,
  }
}

/** 从 AST 提取质检用正文段落（p / list item / quote / callout，忽略代码与表格）。 */
export function blocksToParagraphs(blocks: ArticleBlock[]): string[] {
  const paragraphs: string[] = []
  for (const block of blocks) {
    if (block.kind === 'p' && block.text?.trim()) paragraphs.push(block.text.trim())
    else if (block.kind === 'list') {
      for (const item of block.items ?? []) {
        if (item.trim()) paragraphs.push(item.trim())
      }
    } else if ((block.kind === 'quote' || block.kind === 'callout') && block.text?.trim()) {
      paragraphs.push(block.text.trim())
    }
  }
  return paragraphs
}

export interface QualityInput {
  title: string
  blocks: ArticleBlock[]
  styleId: GzhStyleId
  /** 目标字数窗口；自定义风格由风格摘要提供（内置风格按 styleId 查表）。 */
  cjkWindow?: { min: number; max: number }
  /** render 节点输出的排版 HTML（可选，提供时执行 HTML 结构 + leaf 检测）。 */
  themeHtml?: string
  /** 实际配图数量（默认取 blocks 中 img 数量）。 */
  imageCount?: number
  ruleVersion: string
}

export function runQualityValidation(input: QualityInput): GzhQualityReport {
  const { title, blocks, styleId, ruleVersion } = input
  const isToolReview = styleId === 'tool_review'
  const isBrief = styleId === 'brief'
  const window = input.cjkWindow ?? STYLE_CJK_WINDOWS[styleId] ?? { min: 300, max: 2200 }
  const paragraphs = blocksToParagraphs(blocks)
  const plainParts: string[] = []
  for (const block of blocks) {
    if (block.kind === 'p' || block.kind === 'quote' || block.kind === 'callout' || block.kind === 'h2' || block.kind === 'h3') {
      if (block.text) plainParts.push(block.text)
    } else if (block.kind === 'list') {
      plainParts.push(...(block.items ?? []))
    }
  }
  const plain = plainParts.join(' ')
  const imageCount = input.imageCount ?? blocks.filter((b) => b.kind === 'img').length

  const checks: GzhQualityReport['checks'] = []
  const issues: GzhQualityReport['issues'] = []
  let hardFails = 0
  let warnings = 0

  const record = (
    name: string,
    status: 'pass' | 'warning' | 'fail',
    detail: Record<string, unknown>,
    issueMessages: Array<{ message: string; severity: 'error' | 'warning' | 'info'; code?: string }> = [],
  ) => {
    checks.push({ name, status, detail })
    if (status === 'fail') hardFails += 1
    else if (status === 'warning') warnings += 1
    for (const issue of issueMessages) {
      issues.push({ code: issue.code ?? `${name}:${issue.severity}`, severity: issue.severity, message: issue.message })
    }
  }

  // 1. 标题四维评分
  const titleIssues: GzhQualityReport['issues'] = []
  if (title.trim()) {
    const scored = scoreTitle4Dim(title)
    const bannedInTitle = HARD_BANNED_WORDS.filter((w) => title.includes(w))
    const hasTitleRedline = RHETORICAL_TEMPLATE_PATTERN.test(title) || FATIGUE_TITLE_PATTERN.test(title)
      || EMPTY_CLICKBAIT_WORDS.some((w) => title.includes(w))
    const status: 'pass' | 'warning' | 'fail' = title.length > 26 || bannedInTitle.length > 0 ? 'fail'
      : scored.score < 75 || hasTitleRedline ? 'warning' : 'pass'
    if (status === 'fail') {
      titleIssues.push({ code: 'title_quality:error', severity: 'error', message: bannedInTitle.length > 0 ? `标题含禁用词：${bannedInTitle.join('、')}` : `标题 ${title.length} 字超过 26 字上限` })
    } else if (status === 'warning') {
      titleIssues.push({ code: 'title_quality:warning', severity: 'warning', message: `标题评分 ${scored.score}/100（${scored.grade} 级），建议按提示优化` })
    }
    record('title_quality', status, {
      title, length: title.length, score: scored.score, grade: scored.grade,
      dimensions: scored.dimensions,
      notes: [...scored.notes, ...(bannedInTitle.length > 0 ? [`禁用词: ${bannedInTitle.join('、')}`] : [])],
    }, titleIssues)
  } else {
    record('title_quality', 'warning', { notes: ['未传入标题，跳过标题四维打分'] })
  }

  // 2. 纯汉字字数窗口
  const cjkTotal = countCjk(plain)
  const hardUpper = Math.max(1500, window.max)
  let wcStatus: 'pass' | 'warning' = 'pass'
  let wcNote: string
  if (cjkTotal > hardUpper) {
    wcStatus = 'warning'
    wcNote = `纯汉字超 ${hardUpper} 字，极易触发『收藏吃灰』中途跳出导致完读率崩盘`
  } else if (cjkTotal >= window.min && cjkTotal <= window.max) {
    wcNote = `处于 ${window.min}~${window.max} 黄金精读区间`
  } else {
    wcStatus = 'warning'
    wcNote = `建议控制在 ${window.min}~${window.max} 纯汉字（当前 ${cjkTotal} 字）`
  }
  record('word_count', wcStatus, { cjk_chars: cjkTotal, note: wcNote },
    wcStatus === 'warning' ? [{ code: 'word_count:warning', severity: 'warning', message: wcNote }] : [])

  // 3. 手机段落长度（tool_review ≤50，其余 ≤65 纯汉字）
  const paraThreshold = isToolReview ? 50 : 65
  const longParas: Array<Record<string, unknown>> = []
  paragraphs.forEach((para, index) => {
    const pcjk = countCjk(para)
    if (pcjk > paraThreshold) {
      longParas.push({ para_index: index + 1, cjk_chars: pcjk, preview: `${para.slice(0, 36)}...` })
    }
  })
  record('mobile_paragraph_lines', longParas.length > 0 ? 'warning' : 'pass', {
    long_paragraph_count: longParas.length, threshold_cjk: paraThreshold, examples: longParas.slice(0, 5),
  }, longParas.length > 0
    ? [{ code: 'mobile_paragraph_lines:warning', severity: 'warning', message: `${longParas.length} 个段落超过 ${paraThreshold} 字，手机端超 2~3 行，建议拆分` }]
    : [])

  // 4. AI 八股检测
  const plainNoUiQuotes = plain.replace(/「[^」]{1,20}」/g, '')
  const aiHits = AI_BUZZWORDS.filter((w) => plainNoUiQuotes.includes(w))
  const patHits = AI_PATTERNS.filter((p) => p.test(plain)).map((p) => p.source)
  record('ai_buzzwords', aiHits.length > 0 || patHits.length > 0 ? 'warning' : 'pass', {
    buzzwords: aiHits, mechanical_patterns: patHits,
  }, aiHits.length > 0 || patHits.length > 0
    ? [{ code: 'ai_buzzwords:warning', severity: 'warning', message: `命中 AI 八股：${[...aiHits, ...patHits].join('、')}` }]
    : [])

  // 5. 合规红线
  const compHard: string[] = []
  const compWarn: string[] = []
  for (const word of HARD_BANNED_WORDS) {
    if (plain.includes(word)) compHard.push(`触发绝对死刑词: ${word}`)
  }
  const scanTarget = `${title}\n${plain}`
  for (const [pattern, msg] of COMPLIANCE_REDLINES) {
    if (pattern.test(scanTarget)) compWarn.push(msg)
  }
  for (const word of ENGLISH_RISKY_WORDS) {
    if (new RegExp(`(?<![a-zA-Z])${word}(?![a-zA-Z])`, 'i').test(plain)) compWarn.push(`含高风险英文敏感词: ${word}`)
  }
  const compStatus = compHard.length > 0 ? 'fail' : compWarn.length > 0 ? 'warning' : 'pass'
  record('compliance_redlines', compStatus, { hard_violations: compHard, warnings: compWarn },
    [
      ...compHard.map((message) => ({ code: 'compliance_redlines:error', severity: 'error' as const, message })),
      ...compWarn.map((message) => ({ code: 'compliance_redlines:warning', severity: 'warning' as const, message })),
    ])

  // 6. 配图节奏
  const charsPerImage = Math.round(cjkTotal / Math.max(1, imageCount))
  const minImages = isBrief ? 1 : isToolReview ? 5 : 2
  const maxGap = isToolReview ? 260 : 480
  const imageOk = imageCount >= minImages && charsPerImage <= maxGap
  record('image_cadence', imageOk ? 'pass' : 'warning', {
    image_count: imageCount,
    cjk_per_image: charsPerImage,
    note: imageOk ? '达标（每图间距合理）' : isToolReview
      ? `工具实测模式建议配 ${minImages}+ 张真实界面截图且每 <=260 字一图（当前 ${imageCount} 图 / ~${charsPerImage} 字）`
      : '插图偏少或图文间距过大，建议约每300字配一张图',
  }, imageOk ? [] : [{ code: 'image_cadence:warning', severity: 'warning', message: `配图 ${imageCount} 张，约 ${charsPerImage} 字/图，图文节奏偏疏` }])

  // 7. 信息密度（每 400 字块须含具体数字/动作）
  const bodyJoined = paragraphs.join('')
  const dryChunks: Array<Record<string, unknown>> = []
  const chunkCount = Math.max(1, Math.ceil(bodyJoined.length / 400))
  for (let ci = 0; ci < chunkCount; ci += 1) {
    const chunk = bodyJoined.slice(ci * 400, ci * 400 + 400)
    const hasConcrete = /\d|MB|GB|TB|秒|分钟|小时|元|星|打开|点击|拖入|解压/.test(chunk)
    if (chunk.length > 150 && !hasConcrete) {
      dryChunks.push({ chunk: ci + 1, preview: `${chunk.slice(0, 35)}...` })
    }
  }
  record('info_density', dryChunks.length > 0 ? 'warning' : 'pass', {
    chunks_checked: chunkCount, low_density_chunks: dryChunks,
  }, dryChunks.length > 0
    ? [{ code: 'info_density:warning', severity: 'warning', message: `${dryChunks.length} 个段落块缺少具体数字/动作，信息密度偏低` }]
    : [])

  // 8. 开头与结构
  const first3Text = paragraphs.slice(0, 3).join(' ')
  const first3Cjk = paragraphs.slice(0, 3).reduce((sum, para) => sum + countCjk(para), 0)
  const structFails: string[] = []
  const structWarns: string[] = []
  const tableCount = blocks.filter((b) => b.kind === 'table').length
  if (input.themeHtml) {
    if (/<h1\b/i.test(input.themeHtml)) structFails.push('检测到 <h1> 标签，严禁在正文顶部重复大标题')
    const htmlNoImgSrc = input.themeHtml.replace(/src="[^"]*"/g, '')
    if (/\/Users\//.test(htmlNoImgSrc) || /C:\\/.test(htmlNoImgSrc)) {
      structFails.push('检测到正文非图片路径区域泄露本地磁盘路径 (/Users/ 或 C:\\)')
    }
  }
  if (first3Cjk > 190) structWarns.push(`前三段总字数 ${first3Cjk} 字偏长，建议控制在 190 字内只做痛点与悬念钩子`)
  if (/https?:\/\/|github\.com|仓库\s*[：:]?\s*[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+/i.test(first3Text)) {
    structWarns.push('前 3 段直接暴露网址或仓库路径，易致读者收藏即退出拉低完读率（请移至中后段/传送门）')
  }
  for (const block of blocks) {
    if (block.kind === 'quote' && block.text && countCjk(block.text) > 110) {
      structWarns.push('引用/避坑卡片单块超 110 字偏厚，建议拆为 2 句短提示防手机端阅读疲劳')
      break
    }
  }
  if (isToolReview && tableCount > 0) structWarns.push(`tool_review 轻快工具流检测到 ${tableCount} 张表格，建议改用真实软件截图+短句吐槽降低手机端阅读阻力`)
  else if (tableCount > 2) structWarns.push(`表格数量为 ${tableCount} 张，建议控制在 1~2 张以内`)
  const structStatus = structFails.length > 0 ? 'fail' : structWarns.length > 0 ? 'warning' : 'pass'
  record('opening_and_structure', structStatus, {
    first3_paragraphs_cjk: first3Cjk, table_count: tableCount, fails: structFails, warnings: structWarns,
  }, [
    ...structFails.map((message) => ({ code: 'opening_and_structure:error', severity: 'error' as const, message })),
    ...structWarns.map((message) => ({ code: 'opening_and_structure:warning', severity: 'warning' as const, message })),
  ])

  // 9. leaf 完整性（HTML 输入）
  if (input.themeHtml) {
    const leaf = validateLeafIntegrity(input.themeHtml)
    record('leaf_integrity', leaf.bare > 0 ? 'fail' : 'pass', {
      bare_text_nodes: leaf.bare, examples: leaf.examples,
    }, leaf.bare > 0
      ? [{ code: 'leaf_integrity:error', severity: 'error', message: `${leaf.bare} 个文本节点未包裹 <span leaf>，微信会清除样式` }]
      : [])
  }

  return {
    ruleVersion,
    passed: hardFails === 0,
    hardFails,
    warnings,
    checks,
    issues,
    checkedAt: new Date().toISOString(),
  }
}
