import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PaipiangeDatabase } from '../storage/database'
import { SettingsRepository } from '../storage/SettingsRepository'
import { resolveTextBackend } from './ComicStoryboard'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

async function openSettings() {
  const dir = mkdtempSync(join(tmpdir(), 'paipiange-storyboard-resolve-'))
  tempDirs.push(dir)
  const storage = await PaipiangeDatabase.open({ dataRoot: dir })
  return { storage, settings: new SettingsRepository(storage.db) }
}

function createMuse(settings: SettingsRepository) {
  return settings.createBackend({
    name: '本机 Muse2API',
    kind: 'muse2api',
    muse: {
      baseUrl: 'http://127.0.0.1:18610',
      apiKey: 'm2a-test',
      imageModel: 'muse-image',
      videoModel: 'muse-video',
      chatModel: 'muse-spark',
      capabilities: { image: true, video: true, chat: true },
      concurrency: 1,
      requestTimeoutMs: 30_000,
      imageDeadlineMs: 600_000,
      videoDeadlineMs: 1_200_000,
    },
  })
}

describe('resolveTextBackend', () => {
  it('自动回退到已配置的 Muse2API 聊天后端（无 llm-text 时）', async () => {
    const { storage, settings } = await openSettings()
    createMuse(settings)

    const resolved = resolveTextBackend({ settings })
    expect(resolved).toMatchObject({
      mode: 'direct',
      baseUrl: 'http://127.0.0.1:18610/v1',
      apiKey: 'm2a-test',
      model: 'muse-spark',
      supportsVision: false,
    })
    storage.close()
  })

  it('自动回退时优先直连 llm-text 后端，其次才是 Muse2API', async () => {
    const { storage, settings } = await openSettings()
    createMuse(settings)
    settings.createBackend({
      name: '直连文字',
      kind: 'llm-text',
      text: { provider: 'test-provider', baseUrl: 'https://text.example.com/v1', apiKey: 'txt-key', model: 'text-model' },
    })

    const resolved = resolveTextBackend({ settings })
    expect(resolved).toMatchObject({
      mode: 'direct',
      baseUrl: 'https://text.example.com/v1',
      apiKey: 'txt-key',
      model: 'text-model',
      supportsVision: true,
    })
    storage.close()
  })

  it('显式传入 muse2api backendId 时优先解析该后端（即使同时存在 llm-text）', async () => {
    const { storage, settings } = await openSettings()
    const muse = createMuse(settings)
    settings.createBackend({
      name: '直连文字',
      kind: 'llm-text',
      text: { provider: 'test-provider', baseUrl: 'https://text.example.com/v1', apiKey: 'txt-key', model: 'text-model' },
    })

    const resolved = resolveTextBackend({ settings }, muse.id, '自定义覆盖模型')
    expect(resolved).toMatchObject({
      mode: 'direct',
      baseUrl: 'http://127.0.0.1:18610/v1',
      model: '自定义覆盖模型',
      supportsVision: false,
    })
    storage.close()
  })
})
