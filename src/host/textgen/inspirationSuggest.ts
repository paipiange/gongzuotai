import type { LlmService } from './types'
import { generateText, generateTextWithPromptDirect, type DirectTextConfig } from './textGenService'

export interface SuggestionInput {
  /** Optional seed topics (recent creation titles) to ground the suggestions. */
  topics?: string[]
  count?: number
  provider: string
  model: string
}

export interface Suggestion {
  title: string
  description: string
  promptTemplate: string
  category: string
  tags: string[]
}

const CATEGORIES = ['文章创作', '营销文案', '小红书笔记', '图片生成']

/**
 * Ask the Harness text model for a batch of content-topic suggestions, then
 * parse them into structured inspiration records. The model is prompted to
 * return strict JSON so the result can be consumed programmatically.
 */
export async function suggestInspirations(
  llm: LlmService,
  input: SuggestionInput,
): Promise<Suggestion[]> {
  const count = Math.min(Math.max(input.count ?? 3, 1), 6)
  const historyNote = input.topics?.length
    ? `\n参考用户近期创作主题（用于延续风格）：\n${input.topics.slice(0, 10).map((t, i) => `${i + 1}. ${t}`).join('\n')}`
    : ''

  const prompt = [
    `你是内容策划，请为用户推荐 ${count} 个可执行的创作选题。${historyNote}`,
    '严格按以下 JSON 数组格式返回，不要输出任何多余文字、解释或 Markdown 代码块标记：',
    '[',
    '  {"title":"选题标题","description":"一句话说明选题价值与受众","promptTemplate":"可直接用于生成该内容的提示词","category":"文章创作|营销文案|小红书笔记|图片生成","tags":["标签1","标签2"]}',
    ']',
  ].join('\n')

  const result = await generateText(llm, {
    provider: input.provider,
    model: input.model,
    studio: 'article',
    topic: '内容选题推荐',
    requirement: prompt,
  })

  return parseSuggestions(result.text)
}

/**
 * Direct-mode variant: ask a third-party OpenAI-compatible text backend for
 * topic suggestions, bypassing the Harness `llm` service entirely. This avoids
 * the `llm` service's provider/model plumbing (which has historically thrown
 * `Cannot read properties of undefined (reading 'provider')` when the default
 * `deepseek-official` route has no registered adapter or credentials).
 */
export async function suggestInspirationsDirect(
  config: DirectTextConfig,
  input: { topics?: string[]; count?: number },
): Promise<Suggestion[]> {
  const count = Math.min(Math.max(input.count ?? 3, 1), 6)
  const historyNote = input.topics?.length
    ? `\n参考用户近期创作主题（用于延续风格）：\n${input.topics.slice(0, 10).map((t, i) => `${i + 1}. ${t}`).join('\n')}`
    : ''

  const system = '你是专业的内容策划师，擅长为中文新媒体创作者推荐可落地执行的选题。'
  const user = [
    `请为用户推荐 ${count} 个可执行的创作选题。${historyNote}`,
    '只输出一个 JSON 数组，不要 Markdown 代码块、不要任何解释文字。每个元素为：',
    '[',
    '  {"title":"下班后一小时自我提升","description":"给上班族可立即执行的自律方法","promptTemplate":"写一篇关于下班后一小时自我提升的文章","category":"文章创作","tags":["自律","成长"]}',
    ']',
    '字段规则：title 不超过12字；description 不超过20字；promptTemplate 只是一段普通文字，绝不能包含 JSON、方括号或引号；category 只能从「文章创作|营销文案|小红书笔记|图片生成」中选。',
    '输出前自查：JSON 必须完整闭合，字符串内不得出现未转义的引号。',
  ].join('\n')

  const result = await generateTextWithPromptDirect(config, { system, user })
  const parsed = parseSuggestions(result.text)
  if (parsed.length) return parsed

  // 模型输出 JSON 断裂时，让它依据原输出自修复一次，避免直接返回空选题
  const repair = await generateTextWithPromptDirect(config, {
    system,
    user: `你刚才的输出不是合法 JSON，无法解析。请把下面的内容改写为一个合法的 JSON 数组，保留其中所有选题条目，其余文字全部丢弃：\n\n${result.text.slice(0, 4000)}`,
  })
  return parseSuggestions(repair.text)
}

/** Parse the model's JSON array, tolerating fenced code blocks and stray text. */
function parseSuggestions(text: string): Suggestion[] {
  const cleaned = text
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim()

  const start = cleaned.indexOf('[')
  const end = cleaned.lastIndexOf(']')
  if (start === -1 || end === -1 || end <= start) return []

  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown
    if (!Array.isArray(parsed)) return []
    const out: Suggestion[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      const title = typeof obj.title === 'string' ? obj.title.trim() : ''
      if (!title) continue
      const category = typeof obj.category === 'string' && CATEGORIES.includes(obj.category) ? obj.category : '文章创作'
      const tags = Array.isArray(obj.tags)
        ? obj.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean).slice(0, 5)
        : []
      out.push({
        title,
        description: typeof obj.description === 'string' ? obj.description.trim() : '',
        promptTemplate: typeof obj.promptTemplate === 'string' ? obj.promptTemplate.trim() : title,
        category,
        tags,
      })
    }
    return out
  } catch {
    return []
  }
}
