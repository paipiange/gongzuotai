import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  StorybookError,
  type StorybookLanguage,
  type StorybookTtsEngineStatus,
  type StorybookTtsVoice,
} from '../../shared/storybook/types'
import { EN_VOICES, hasEdgeTtsExecutable, synthesizeEdgeTtsBuffer, ZH_VOICES } from '../videogen/ttsService'

export interface StorybookTtsProvider {
  readonly id: string
  readonly label: string
  readonly isLocal: boolean
  getStatus(): Promise<StorybookTtsEngineStatus>
  listVoices(): Promise<StorybookTtsVoice[]>
  synthesize(input: {
    text: string
    language: StorybookLanguage
    voiceId: string
    rate: number
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number }>
}

export function clampTtsRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0
  return Math.round(Math.min(1.2, Math.max(0.8, rate)) * 100) / 100
}

export function buildVoiceKey(providerId: string, voiceId: string, rate: number): string {
  const safeProvider = providerId.replace(/[^a-zA-Z0-9_-]/g, '')
  const safeVoice = voiceId.replace(/[^a-zA-Z0-9_ .-]/g, '').trim()
  return `${safeProvider}:${safeVoice}:r${clampTtsRate(rate).toFixed(2)}`
}

export function parseVoiceKey(voiceKey: string): { providerId: string; voiceId: string; rate: number } {
  const match = /^([a-zA-Z0-9_-]+):([^:]{1,120}):r(\d+\.\d{2})$/.exec(voiceKey.trim())
  if (!match) throw new StorybookError('音色指纹 voiceKey 格式无效')
  const rate = Number(match[3])
  if (!Number.isFinite(rate) || rate < 0.8 || rate > 1.2) throw new StorybookError('语速须在 0.8–1.2 之间')
  return { providerId: match[1], voiceId: match[2], rate }
}

/** Parse PCM WAV header to determine exact playback duration in milliseconds. */
export function parseWavDurationMs(data: Buffer): number {
  if (data.length < 44) return 0
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') return 0
  let offset = 12
  let byteRate = 0
  let dataBytes = 0
  while (offset + 8 <= data.length) {
    const chunkId = data.toString('ascii', offset, offset + 4)
    const chunkSize = data.readUInt32LE(offset + 4)
    if (chunkId === 'fmt ' && offset + 20 <= data.length) {
      byteRate = data.readUInt32LE(offset + 16)
    } else if (chunkId === 'data') {
      dataBytes = chunkSize
      break
    }
    offset += 8 + chunkSize + (chunkSize % 2)
  }
  if (!byteRate || !dataBytes) return 0
  return Math.max(1, Math.round((dataBytes / byteRate) * 1000))
}

function runPowerShell(script: string, env: Record<string, string>, timeoutMs: number, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...env } },
    )
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (!settled) {
        settled = true
        cleanup()
        try { proc.kill() } catch { /* ignore */ }
        reject(new StorybookError('朗读任务已取消', 499, 'storybook_tts_cancelled'))
      }
    }
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        cleanup()
        try { proc.kill() } catch { /* ignore */ }
        reject(new Error('本地语音合成超时'))
      }
    }, timeoutMs)
    proc.stdout.on('data', (chunk) => { stdout += String(chunk) })
    proc.stderr.on('data', (chunk) => { stderr += String(chunk); if (stderr.length > 2000) stderr = stderr.slice(-2000) })
    proc.on('error', (err) => {
      if (!settled) { settled = true; cleanup(); reject(err) }
    })
    proc.on('close', (code) => {
      if (!settled) { settled = true; cleanup(); resolve({ code: code ?? -1, stdout, stderr }) }
    })
  })
}

/**
 * 100% local offline Windows System.Speech TTS provider.
 * Uses environment-variable Base64 handoff so user/story text is never interpolated into shell commands.
 */
export class WindowsSapiTtsProvider implements StorybookTtsProvider {
  readonly id = 'windows-sapi'
  readonly label = 'Windows 本地语音（完全离线）'
  readonly isLocal = true
  private cachedVoices: StorybookTtsVoice[] | null = null

  async listVoices(): Promise<StorybookTtsVoice[]> {
    if (process.platform !== 'win32') return []
    if (this.cachedVoices) return this.cachedVoices
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      '$list = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {',
      '  $v = $_.VoiceInfo',
      '  [PSCustomObject]@{ id = $v.Name; culture = $v.Culture.Name; gender = [string]$v.Gender }',
      '})',
      '$s.Dispose()',
      '$list | ConvertTo-Json -Compress',
    ].join('; ')
    try {
      const res = await runPowerShell(script, {}, 8000)
      if (res.code !== 0 || !res.stdout.trim()) return []
      const parsed = JSON.parse(res.stdout.trim()) as unknown
      const rawList = Array.isArray(parsed) ? parsed : [parsed]
      const voices: StorybookTtsVoice[] = []
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue
        const { id, culture, gender } = item as { id?: string; culture?: string; gender?: string }
        if (!id || !culture) continue
        const lang: StorybookLanguage | null = /^zh/i.test(culture) ? 'zh-CN' : /^en/i.test(culture) ? 'en-US' : null
        if (!lang) continue
        voices.push({
          id,
          providerId: this.id,
          language: lang,
          label: `${id} (${lang === 'zh-CN' ? '中文·本地' : 'English·Local'}${gender ? ` · ${gender}` : ''})`,
          isLocal: true,
          available: true,
        })
      }
      this.cachedVoices = voices
      return voices
    } catch {
      return []
    }
  }

  async getStatus(): Promise<StorybookTtsEngineStatus> {
    if (process.platform !== 'win32') {
      return {
        id: this.id, label: this.label, isLocal: true, available: false,
        hint: '仅在 Windows 系统可用。', voices: [],
      }
    }
    const voices = await this.listVoices()
    return {
      id: this.id,
      label: this.label,
      isLocal: true,
      available: voices.length > 0,
      hint: voices.length > 0
        ? '本机离线合成，不发送任何文本到第三方网络服务。'
        : '未检测到可用的中文/英文 Windows 系统语音包，请在系统「时间和语言 → 语音」中安装。',
      voices,
    }
  }

  async synthesize(input: {
    text: string
    language: StorybookLanguage
    voiceId: string
    rate: number
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number }> {
    if (process.platform !== 'win32') throw new StorybookError('当前系统不支持 Windows 本地语音', 422)
    const trimmed = input.text.trim()
    if (!trimmed) throw new StorybookError('朗读文本不能为空')
    const voices = await this.listVoices()
    const matched = voices.find((v) => v.id === input.voiceId)
    if (!matched) throw new StorybookError('所选本地音色不存在或未安装', 422)
    if (matched.language !== input.language) {
      throw new StorybookError(`所选音色为 ${matched.language}，不能直接朗读 ${input.language} 内容，请选择匹配语言的音色`, 422)
    }

    const workDir = mkdtempSync(join(tmpdir(), 'paipiange-sapi-'))
    const outPath = join(workDir, 'speech.wav')
    // Map rate 0.8..1.2 -> SAPI rate -3..+3 (clamped integer).
    const sapiRate = Math.max(-4, Math.min(4, Math.round((clampTtsRate(input.rate) - 1.0) * 15)))
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      'try {',
      '  $voice = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_TTS_VOICE_B64))',
      '  $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_TTS_TEXT_B64))',
      '  $out = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_TTS_OUT_B64))',
      '  $s.SelectVoice($voice)',
      '  $s.Rate = [int]$env:SB_TTS_RATE',
      '  $s.SetOutputToWaveFile($out)',
      '  $s.Speak($text)',
      '} finally { $s.Dispose() }',
    ].join('; ')

    try {
      const res = await runPowerShell(
        script,
        {
          SB_TTS_VOICE_B64: Buffer.from(input.voiceId, 'utf8').toString('base64'),
          SB_TTS_TEXT_B64: Buffer.from(trimmed, 'utf8').toString('base64'),
          SB_TTS_OUT_B64: Buffer.from(outPath, 'utf8').toString('base64'),
          SB_TTS_RATE: String(sapiRate),
        },
        45_000,
        input.signal,
      )
      if (res.code !== 0 || !existsSync(outPath)) {
        throw new Error(`Windows 本地语音合成失败：${res.stderr.slice(-240) || `exit ${res.code}`}`)
      }
      const data = readFileSync(outPath)
      const durationMs = parseWavDurationMs(data)
      if (data.byteLength < 64 || durationMs <= 0) {
        throw new Error('Windows 本地语音生成的音频为空或格式异常')
      }
      return { data, mimeType: 'audio/wav', durationMs }
    } finally {
      try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

/**
 * Online Microsoft Edge Neural TTS provider (reuses src/host/videogen/ttsService.ts).
 * Explicitly marked non-local; never claims offline privacy.
 */
export class EdgeOnlineTtsProvider implements StorybookTtsProvider {
  readonly id = 'edge-tts'
  readonly label = 'Edge 在线神经语音（需联网）'
  readonly isLocal = false

  async listVoices(): Promise<StorybookTtsVoice[]> {
    const installed = hasEdgeTtsExecutable()
    return [
      ...ZH_VOICES.map((v) => ({
        id: v.id, providerId: this.id, language: 'zh-CN' as const,
        label: `${v.label}（在线）`, isLocal: false, available: installed,
      })),
      ...EN_VOICES.map((v) => ({
        id: v.id, providerId: this.id, language: 'en-US' as const,
        label: `${v.label} (Online)`, isLocal: false, available: installed,
      })),
    ]
  }

  async getStatus(): Promise<StorybookTtsEngineStatus> {
    const voices = await this.listVoices()
    const available = hasEdgeTtsExecutable()
    return {
      id: this.id,
      label: this.label,
      isLocal: false,
      available,
      hint: available
        ? '此引擎为微软在线网络服务，会将故事文本与昵称发送至远程处理（非完全离线）。'
        : '尚未检测到本机 edge-tts 可执行文件；如需使用在线神经音色，可在用户同意后手动安装 Python 包 `pip install edge-tts`。',
      voices,
    }
  }

  async synthesize(input: {
    text: string
    language: StorybookLanguage
    voiceId: string
    rate: number
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number }> {
    const voices = await this.listVoices()
    const matched = voices.find((v) => v.id === input.voiceId)
    if (!matched) throw new StorybookError('不支持的 Edge TTS 音色', 422)
    if (matched.language !== input.language) {
      throw new StorybookError(`所选音色为 ${matched.language}，不能朗读 ${input.language} 内容，请切换对应语言音色`, 422)
    }
    return synthesizeEdgeTtsBuffer({
      text: input.text,
      voice: input.voiceId,
      rate: clampTtsRate(input.rate),
      signal: input.signal,
    })
  }
}

export class StorybookNarrationEngine {
  private readonly providers: Map<string, StorybookTtsProvider>

  constructor(providers?: StorybookTtsProvider[]) {
    const list = providers ?? [new WindowsSapiTtsProvider(), new EdgeOnlineTtsProvider()]
    this.providers = new Map(list.map((p) => [p.id, p]))
  }

  async listEngines(): Promise<StorybookTtsEngineStatus[]> {
    const results: StorybookTtsEngineStatus[] = []
    for (const provider of this.providers.values()) {
      results.push(await provider.getStatus())
    }
    return results
  }

  getProvider(providerId: string): StorybookTtsProvider {
    const provider = this.providers.get(providerId)
    if (!provider) throw new StorybookError(`不支持的语音引擎：${providerId}`, 422)
    return provider
  }

  async synthesizeByVoiceKey(input: {
    text: string
    language: StorybookLanguage
    voiceKey: string
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number; isLocal: boolean }> {
    const { providerId, voiceId, rate } = parseVoiceKey(input.voiceKey)
    const provider = this.getProvider(providerId)
    const res = await provider.synthesize({
      text: input.text,
      language: input.language,
      voiceId,
      rate,
      signal: input.signal,
    })
    return { ...res, isLocal: provider.isLocal }
  }
}
