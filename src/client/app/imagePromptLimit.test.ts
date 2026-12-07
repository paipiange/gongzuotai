import { describe, expect, it } from 'vitest'
import { IMAGE_PROMPT_MAX_LENGTH, clampImagePrompt, pastedPromptLength } from './imagePromptLimit'

describe('imagePromptLimit', () => {
  it('上限足够容纳提示词库里的长提示词', () => {
    // 提示词库最长提示词约 9,900 字符，500 字符的旧上限会静默截断粘贴内容。
    expect(IMAGE_PROMPT_MAX_LENGTH).toBeGreaterThanOrEqual(10_000)
  })

  it('未超限的提示词原样保留（不截断粘贴内容）', () => {
    const prompt = '一只橘猫在窗台晒太阳的治愈插画，'.repeat(100)
    expect(clampImagePrompt(prompt)).toBe(prompt)
  })

  it('超限时截断到上限长度', () => {
    const prompt = 'a'.repeat(IMAGE_PROMPT_MAX_LENGTH + 10)
    expect(clampImagePrompt(prompt)).toHaveLength(IMAGE_PROMPT_MAX_LENGTH)
  })

  it('粘贴长度计算考虑选中文本的替换', () => {
    expect(pastedPromptLength({ currentLength: 100, selectedLength: 0, pastedLength: 50 })).toBe(150)
    expect(pastedPromptLength({ currentLength: 100, selectedLength: 40, pastedLength: 50 })).toBe(110)
    expect(pastedPromptLength({ currentLength: 100, selectedLength: 999, pastedLength: 50 })).toBe(50)
    expect(pastedPromptLength({ currentLength: 0, selectedLength: 0, pastedLength: -5 })).toBe(0)
  })
})
