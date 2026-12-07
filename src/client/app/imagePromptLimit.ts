/**
 * 生图提示词（画面主题）的长度约束。
 *
 * 提示词库里最长的一条约 9,900 字符，早前把输入框限制在 500 字符，
 * 导致「复制 → 粘贴」被浏览器静默截断，用户看到的就是「提示词粘贴不全」。
 * 这里统一给出上限与兜底截断函数，供输入框、带入预设、任务恢复共用。
 */

/** 画面主题允许的最大字符数。 */
export const IMAGE_PROMPT_MAX_LENGTH = 20_000

/** 超过上限时截断，避免把整段长文塞进受控输入框。 */
export function clampImagePrompt(value: string): string {
  return value.length > IMAGE_PROMPT_MAX_LENGTH ? value.slice(0, IMAGE_PROMPT_MAX_LENGTH) : value
}

/** 计算「粘贴后」的总长度，用于判断是否会触达上限。 */
export function pastedPromptLength(input: {
  currentLength: number
  selectedLength: number
  pastedLength: number
}): number {
  const kept = Math.max(0, input.currentLength - Math.max(0, input.selectedLength))
  return kept + Math.max(0, input.pastedLength)
}
