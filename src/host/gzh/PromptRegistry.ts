import { GZH_UPSTREAM_NOTICE, type GzhCustomStyle, type GzhFact, type GzhOutline, type GzhSource, type GzhStyleId, type GzhTitleCandidate } from '../../shared/gzh/types'

/**
 * 公众号创作工坊规则注册表。
 *
 * 规则提炼自上游 gzh-article-pipeline（MIT, Copyright 2026 lukaizj）的
 * SKILL.md / references/*.md / scripts/validate_article.py，锁定于
 * engines/gzh-pipeline/upstream.json 记录的 commit；原始规则文件由
 * scripts/sync-gzh-pipeline.mjs 管理，本文件为打包友好的内联提炼版。
 */

export const RULE_VERSION = 'gzh-rules-v1.0'

export const UPSTREAM_NOTICE = GZH_UPSTREAM_NOTICE

// ---------- 风格定义（字数窗口与写法指引） ----------

export interface GzhStyleDefinition {
  id: GzhStyleId
  name: string
  description: string
  minCjk: number
  maxCjk: number
  guidance: string
}

export const STYLE_DEFINITIONS: GzhStyleDefinition[] = [
  {
    id: 'paipiange',
    name: '拍片哥风格',
    description: '强钩子、短句口语、少废话；封面默认不出现具体仓库名',
    minCjk: 300,
    maxCjk: 500,
    guidance: '极简精炼流：开头一句话直给痛点或爽点，正文只保留最实用的步骤与结论，短句口语，一段只讲一件事，不铺垫不注水，结尾一句轻收。',
  },
  {
    id: 'olive',
    name: '橄榄手记',
    description: '上游内刊与轻量排版规则',
    minCjk: 950,
    maxCjk: 1300,
    guidance: '橄榄手记内刊流：前三句只讲痛点现场+能得到的爽结果+一个强悬念钩子，严禁开头泄底（不出现工具英文名/GitHub 地址/Stars）；正文按 01/02/03 递进，每 300~500 字安排一个案例、步骤或金句卡片；关键结论加粗独立成段；结尾传送门后加一句轻总结，再接关注卡片。',
  },
  {
    id: 'brief',
    name: '热点快讯',
    description: '事件时间、影响、来源、克制判断',
    minCjk: 400,
    maxCjk: 850,
    guidance: '热点快讯流：开头直接交代事件时间与核心变化，讲清对普通人的实际影响，注明信息来源，判断克制不吹捧；段落短小，信息密度高，不用情绪化夸张词。',
  },
  {
    id: 'tool_review',
    name: '开源神器',
    description: '真实截图、功能、局限、官方安装地址',
    minCjk: 500,
    maxCjk: 800,
    guidance: '工具实测流：前 3 句直接进变化事件与实测初印象；段落压短至 20~40 字；每隔 120~200 字配一张真实软件界面图；必须单列一段真实缺点或与收费原版的差距；官方安装地址全盘给出，零套路。',
  },
  {
    id: 'deep',
    name: '深度测评',
    description: '对比、来源、证据、优缺点',
    minCjk: 1000,
    maxCjk: 2200,
    guidance: '深度测评流：用真实场景/对话带出问题，可附 30 秒结论分流卡；正文按真实测试过程展开，附证据链、数据对比与优缺点；事实必须有来源支撑，判断留边界；每隔约 300 字配图或收获点。',
  },
]

export function styleDefinitionOf(styleId: GzhStyleId): GzhStyleDefinition {
  return STYLE_DEFINITIONS.find((style) => style.id === styleId) ?? STYLE_DEFINITIONS[0]
}

/** 把自定义风格摘要组装成与内置风格同构的写法指引（供所有阶段提示词使用）。 */
export function customStyleDefinitionOf(profile: GzhCustomStyle): GzhStyleDefinition {
  const parts = [
    profile.sentenceStyle,
    profile.audience ? `目标受众：${profile.audience}` : '',
    profile.visual ? `配图与版式：${profile.visual}` : '',
    profile.endingHabit ? `结尾：${profile.endingHabit}` : '',
    profile.bannedWords.length > 0 ? `禁用词：${profile.bannedWords.join('、')}` : '',
  ].filter(Boolean)
  return {
    id: profile.id,
    name: profile.name,
    description: profile.description,
    minCjk: profile.minCjk,
    maxCjk: profile.maxCjk,
    guidance: parts.join('；') || profile.description,
  }
}

// ---------- 系统安全层（每次生成都注入） ----------

export const SAFETY_SYSTEM = `你是「拍片哥工作台」公众号文章的策划与写作引擎。必须遵守以下硬性红线：

1. 事实零编造：所有时间、数字、型号、链接、事件必须来自用户提供的素材与来源链接；素材缺失时明确标注「来源未核实」，严禁凭记忆补全或伪造。
2. 合规红线：严禁出现「逼氪」「速看」「马上删」「再不看就没了」「惊呆了」「震惊」等诱导恐吓词与广告法极限词；严禁医疗绝对断言、投资承诺；严禁引导「后台回复暗号领取」与「评论区盖楼」话术。
3. 版权红线：严禁教唆破解腾讯音乐/腾讯视频 VIP、微信外挂、盗版软件（crack/keygen/pirate/warez）。
4. 标题锁死 <= 26 字，前 15 字必须能独立撑住点击；严禁黑话（MD/Agent/智能体/Docker/抓包/逆向等）与「白嫖/破解」类低价词。
5. 去 AI 味：严禁「赋能/抓手/打法/闭环/颗粒度/底层逻辑/综上所述/总而言之/在当今……的时代」等八股腔；不堆砌 Emoji，文末不带 #标签 串。
6. 输出必须是中文，段落短、一句一层意思。`

// ---------- 各阶段提示词 ----------

export function buildTopicPrompt(input: {
  topic: string
  sources: GzhSource[]
  style: GzhStyleDefinition
  mode: 'simple' | 'professional'
  extraRequirement: string
}): string {
  const context = [
    input.topic.trim() ? `用户主题/素材：\n${input.topic.trim().slice(0, 2000)}` : '',
    input.sources.length
      ? `参考来源：\n${input.sources.map((s, i) => `${i + 1}. [${s.title || s.siteName || s.url}] ${s.url}\n${s.excerpt.slice(0, 300)}`).join('\n')}`
      : '',
    input.extraRequirement.trim() ? `用户补充要求：${input.extraRequirement.trim()}` : '',
  ].filter(Boolean).join('\n\n')

  return `${context}

请基于以上素材，为「${input.style.name}」风格（${input.style.description}）的公众号文章策划选题，并严格输出如下 JSON（不要输出任何其他文字）：

{
  "topic": "文章主题一句话（<= 40 字）",
  "angle": "切入角度（反常识/避坑/揭秘/共鸣/教程 之一 + 一句话说明）",
  "titles": [
    { "id": "t1", "title": "候选标题（严格 <= 26 字，前 15 字必须能独立撑住点击）", "hook": "钩子类型（痛点/数字/反差/悬念）", "reason": "为什么这样写（一句话）" }
  ]
}

硬性要求：
- titles 必须恰好给出 6 个不同范式（痛点直述、数字对比、悬念反问、第一人称实测、大牌事件、避坑指南各一个），严禁重复句式；
- 严禁「受够…？装这免费工具…」类疲劳句式与「震惊/揭秘/封神/逆天」空洞词；
- ${input.mode === 'professional' ? '专业模式：额外给出每个标题的传播归因（为什么点开、为什么转发），写入 reason 字段。' : '标题用小白白话，避免技术黑话。'}`
}

export function parseTopicResult(raw: string): { topic: string; angle: string; titles: GzhTitleCandidate[] } | null {
  const parsed = extractJsonObject(raw)
  if (!parsed) return null
  const titles = Array.isArray(parsed.titles)
    ? parsed.titles
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .map((t, index) => ({
        id: typeof t.id === 'string' ? t.id : `t${index + 1}`,
        title: String(t.title ?? t.text ?? '').trim().slice(0, 64),
        hook: String(t.hook ?? '').trim().slice(0, 20),
        reason: String(t.reason ?? '').trim().slice(0, 200),
        score: null,
        ...(typeof t.angle === 'string' && t.angle.trim() ? { angle: t.angle.trim().slice(0, 40) } : {}),
        ...(Array.isArray(t.evidenceIds)
          ? { evidenceIds: t.evidenceIds.filter((e): e is string => typeof e === 'string').slice(0, 8) }
          : {}),
      }))
      .filter((t) => t.title.length >= 5)
    : []
  if (titles.length < 2) return null
  return {
    topic: String(parsed.topic ?? '').trim().slice(0, 40),
    angle: String(parsed.angle ?? '').trim().slice(0, 100),
    titles: titles.slice(0, 8),
  }
}

export function buildOutlinePrompt(input: {
  topic: string
  angle: string
  chosenTitle: string
  sources: GzhSource[]
  topicText: string
  style: GzhStyleDefinition
  mode: 'simple' | 'professional'
  generateImages: boolean
  imageCount: number
  extraRequirement: string
}): string {
  const sourceText = input.sources.length
    ? input.sources.map((s, i) => `[来源${i + 1}] ${s.title || s.url}\n${s.excerpt.slice(0, 800)}`).join('\n\n')
    : input.topicText.trim().slice(0, 2000)

  return `文章主题：${input.topic}
切入角度：${input.angle}
拟定标题：${input.chosenTitle}
目标风格：${input.style.name}（${input.style.description}，纯汉字目标 ${input.style.minCjk}~${input.style.maxCjk} 字）
${input.extraRequirement.trim() ? `补充要求：${input.extraRequirement.trim()}` : ''}

素材内容（唯一事实来源，严禁编造之外的信息）：
${sourceText || '（用户未提供素材，仅能围绕主题作通用性建议，事实类内容必须标注「来源未核实」）'}

请制定 3 段式核心大纲（开头钩子、01/02/03 递进点、揭晓/避坑落点），并严格输出如下 JSON：

{
  "topic": "主题",
  "angle": "角度",
  "summary": "文章一句话摘要（<= 60 字，用于摘要字段）",
  "wordTarget": ${input.style.minCjk + input.style.maxCjk >> 1},
  "sections": [
    {
      "id": "s1",
      "title": "小节标题（<= 16 字）",
      "points": ["本节要点 1", "本节要点 2"],
      "figure": { "alt": "配图说明（一句中文，可写进图内文字）", "prompt": "生图提示词（中文，描述画面构图与中文文案，禁止英文占位符）" }
    }
  ],
  "facts": [
    { "id": "f1", "claim": "事实陈述（必须能在素材中找到依据）", "sourceIds": ["来源1"], "status": "verified" }
  ]
}

硬性要求：
- sections 3~6 个；每个 section 的 points 2~5 条；
- 开头 section 只做痛点钩子与悬念，严禁提前泄底（不出现工具英文真名/仓库地址/Stars/完整答案）；
- facts 逐条对应素材，来源写「来源N」编号；素材中没有的事实一律不写；${input.mode === 'professional' ? '专业模式：为无法核实的关键事实标注 status="needs_review"。' : '无法核实的关键事实一律不要写进 facts。'}
- ${input.generateImages ? `为其中 ${Math.min(input.imageCount, 4)} 个小节设计配图（figure 字段），配图 prompt 必须是中文、画面干净、图内中文文字简短明确；` : '不要输出任何 figure（generateImages 关闭）。'}
- 严禁「后台回复」「评论区聊聊」类引导。`
}

export function parseOutlineResult(raw: string): GzhOutline | null {
  const parsed = extractJsonObject(raw)
  if (!parsed) return null
  const sections = Array.isArray(parsed.sections)
    ? parsed.sections
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s, index) => ({
        id: typeof s.id === 'string' ? s.id : `s${index + 1}`,
        title: String(s.title ?? '').trim().slice(0, 40),
        points: Array.isArray(s.points) ? s.points.filter((p): p is string => typeof p === 'string').map((p) => p.trim().slice(0, 200)).slice(0, 6) : [],
        figure: s.figure && typeof s.figure === 'object'
          ? {
              alt: String((s.figure as Record<string, unknown>).alt ?? '').trim().slice(0, 60),
              prompt: String((s.figure as Record<string, unknown>).prompt ?? '').trim().slice(0, 400),
            }
          : null,
      }))
      .filter((s) => s.title || s.points.length > 0)
    : []
  if (sections.length < 2) return null
  const facts: GzhFact[] = Array.isArray(parsed.facts)
    ? parsed.facts
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
      .map((f, index) => ({
        id: typeof f.id === 'string' ? f.id : `f${index + 1}`,
        claim: String(f.claim ?? '').trim().slice(0, 300),
        sourceIds: Array.isArray(f.sourceIds) ? f.sourceIds.filter((x): x is string => typeof x === 'string').slice(0, 12) : [],
        status: (f.status === 'needs_review' || f.status === 'rejected' ? f.status : 'verified') as GzhFact['status'],
      }))
      .filter((f) => f.claim.length > 0)
    : []
  const wordTarget = Math.round(Number(parsed.wordTarget)) || 900
  return {
    topic: String(parsed.topic ?? '').trim().slice(0, 40),
    angle: String(parsed.angle ?? '').trim().slice(0, 100),
    summary: String(parsed.summary ?? '').trim().slice(0, 120),
    sections,
    facts,
    wordTarget,
  }
}

export function buildWritePrompt(input: {
  title: string
  outline: GzhOutline
  sources: GzhSource[]
  style: GzhStyleDefinition
  mode: 'simple' | 'professional'
  extraRequirement: string
}): string {
  const sections = input.outline.sections
    .map((s, i) => `## ${s.title}\n要点：${s.points.join('；')}`)
    .join('\n\n')
  const facts = input.outline.facts.map((f, i) => `${i + 1}. ${f.claim}${f.status === 'needs_review' ? '（来源未核实，须在正文标注）' : ''}`).join('\n')

  return `请把以下大纲写成一整篇可直接发布的公众号文章正文（Markdown 格式，中文，不包含文章大标题）：

【标题】${input.title}
【风格】${input.style.name}：${input.style.guidance}
【目标纯汉字字数】${input.style.minCjk}~${input.style.maxCjk}
${input.extraRequirement.trim() ? `【补充要求】${input.extraRequirement.trim()}` : ''}

【大纲】
${sections}

【可用事实清单（唯一事实依据，逐条核对，一字不改）】
${facts}

【写作铁律】
1. 严禁出现文章总标题（# 开头的大标题）；正文直接从第一段切入。
2. 小节标题用 ## 二级标题（3~6 个），段落在 35~55 字之间，一句一层意思，关键结论用 **加粗** 并独立成段。
3. 开头前三句只讲痛点现场 + 能得到的爽结果 + 一个强悬念钩子；工具英文真名、仓库地址、Stars 数、完整答案一律放到中后段（50%~85%）揭晓。
4. 每 300~500 字安排一个具体案例、操作步骤、数字对比或金句；事实与素材对不上的一律不写，拿不准的标「来源未核实」。
5. 结尾：1~2 句轻总结 + 一个小行动建议；严禁「后台回复」「评论区聊聊/留言区提问」类引导；严禁 #标签 串与 Emoji 堆砌。
6. 去 AI 味：口语化短句、允许第一人称实测口吻、不用排比空话、不用「综上所述/总而言之」。`
}

export function buildHumanizePrompt(input: {
  title: string
  markdown: string
  style: GzhStyleDefinition
  facts: GzhFact[]
}): string {
  return `下面是一篇公众号文章初稿（Markdown），请执行「去 AI 味 + 事实零篡改保真复核」后输出修订版全文：

【标题】${input.title}
【风格要求】${input.style.guidance}

【初稿】
${input.markdown.slice(0, 16000)}

【修订铁律】
1. 删除全部 AI 八股腔：赋能/抓手/打法/闭环/颗粒度/底层逻辑/综上所述/总而言之/在当今……的时代/众所周知/不言而喻/不仅……而且 等；把书面长句改成张口能念的口语短句。
2. 事实零篡改：${input.facts.length ? '以下事实逐字保留，数字、型号、时间点、链接一个字都不能改：\n' + input.facts.map((f) => `- ${f.claim}`).join('\n') : '不得新增任何原文没有的具体数字、型号、时间、人名、链接；'}
3. 保持原有结构与小节标题；段落继续拆短（35~55 字）；严禁在开头泄底。
4. 只输出修订后的 Markdown 全文，不要任何解释、前后缀或代码块围栏。`
}

// ---------- JSON 提取（复用漫画工坊的稳健解析） ----------

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  const firstBrace = text.indexOf('{')
  if (firstBrace < 0) return null
  for (let start = firstBrace; start < text.length; start += 1) {
    if (text[start] !== '{') continue
    const candidate = balancedJson(text, start)
    if (candidate) {
      try {
        const parsed = JSON.parse(candidate) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
      } catch {
        // 继续向后寻找可解析的 JSON 片段
      }
    }
  }
  return null
}

function balancedJson(text: string, start: number): string | null {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') depth += 1
    else if (ch === '}' || ch === ']') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}
