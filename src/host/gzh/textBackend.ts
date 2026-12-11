import { generateTextWithPrompt, generateTextWithPromptDirect } from '../textgen/textGenService'
import type { LlmService } from '../textgen/types'
import { resolveTextBackend, type TextBackendResolution } from '../comicgen/ComicStoryboard'
import type { SettingsRepository } from '../storage/SettingsRepository'
import { GzhError } from './types'

export interface GzhTextDeps {
  settings: SettingsRepository
  llm?: LlmService
}

export type GzhTextBackend = TextBackendResolution

/** 解析文字后端：优先指定后端，其次应用默认；未配置时抛可读错误。 */
export function resolveGzhTextBackend(
  deps: GzhTextDeps,
  backendId?: string,
  modelOverride?: string,
): GzhTextBackend {
  const backend = resolveTextBackend(deps, backendId, modelOverride)
  if (!backend) {
    throw new GzhError(
      '未配置可用的文字模型。请先到「设置中心 → 模型与后端」添加文字后端，或在 Harness 中配置模型。',
      'MODEL_NOT_CONFIGURED',
      400,
    )
  }
  return backend
}

/** 统一执行一轮文字生成（直连 / Harness 双通道），并映射鉴权/限流/超时错误。 */
export async function runGzhTextPrompt(
  deps: GzhTextDeps,
  backend: GzhTextBackend,
  input: { system: string; user: string },
  signal?: AbortSignal,
): Promise<string> {
  try {
    if (backend.mode === 'direct') {
      const res = await generateTextWithPromptDirect(
        { baseUrl: backend.baseUrl!, apiKey: backend.apiKey ?? '', model: backend.model },
        { system: input.system, user: input.user },
        { signal },
      )
      return res.text
    }
    const res = await generateTextWithPrompt(
      deps.llm!,
      { provider: backend.provider!, model: backend.model, system: input.system, user: input.user },
      { signal },
    )
    return res.text
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause)
    if (signal?.aborted) throw new GzhError('用户取消生成', 'CANCELLED', 499)
    if (/401|403|unauthorized|forbidden/i.test(msg)) {
      throw new GzhError(`文字模型鉴权失败，请检查 API Key：${msg}`, 'MODEL_NOT_CONFIGURED', 401)
    }
    if (/429|rate.?limit/i.test(msg)) {
      throw new GzhError(`文字模型触发频率限制，请稍后重试：${msg}`, 'RATE_LIMITED', 429)
    }
    if (/timeout|timed out/i.test(msg)) {
      throw new GzhError(`文字模型响应超时：${msg}`, 'RATE_LIMITED', 504)
    }
    throw new GzhError(`文字模型调用失败：${msg}`, 'PLAN_INVALID', 502)
  }
}
