import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultStorybookSettings } from '../../shared/storybook/presets'
import type { StoryPlan, StorybookLanguage } from '../../shared/storybook/types'
import { PaipiangeDatabase } from '../storage/database'
import { AssetRepository } from '../storage/assetRepository'
import { ExportService } from '../storage/exportService'
import { SettingsRepository } from '../storage/SettingsRepository'
import { StorybookRepository } from '../storage/StorybookRepository'
import { TaskRepository } from '../storage/taskRepository'
import { GenerationQueue } from '../queue/GenerationQueue'
import { registerGenerationHandlers } from '../queue/generationHandlers'
import type { LlmService } from '../textgen/types'
import { StorybookService } from './StorybookService'
import { findPdfBrowser, HeadlessChromiumPdfEngine, type StorybookPdfEngine } from './StorybookExportService'
import {
  buildVoiceKey, EdgeOnlineTtsProvider, parseWavDurationMs,
  StorybookNarrationEngine, WindowsSapiTtsProvider, type StorybookTtsProvider,
} from './StorybookNarrationService'
import { parseTranslationResult } from './StorybookTranslationService'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

// Minimal synthetic 100ms PCM WAV for fast deterministic queue/cache tests.
function makeTinyWav(durationMs = 200): Buffer {
  const sampleRate = 8000
  const numSamples = Math.max(1, Math.round((sampleRate * durationMs) / 1000))
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

const dirs: string[] = []
const dbs: PaipiangeDatabase[] = []
const queues: GenerationQueue[] = []

afterEach(async () => {
  for (const q of queues.splice(0)) await q.stop()
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makePlan(): StoryPlan {
  return {
    schemaVersion: 1,
    title: '小星的星光之旅',
    summary: '小星在夜空中结识了会发光的小狐狸。',
    storyBible: {
      style: 'watercolor',
      palette: ['indigo', 'warm gold'],
      characters: [{ id: 'hero', name: '小星', appearance: '棕色短发、黄色外套' }],
      continuityRules: ['保持服装一致'],
    },
    cover: { pageNo: 0, title: '小星的星光之旅', text: '献给勇敢的小星', visualBrief: '星空森林', characterIds: ['hero'], scene: 'night', composition: 'wide' },
    pages: Array.from({ length: 8 }, (_, i) => ({
      pageNo: i + 1,
      title: `第${i + 1}页`,
      text: `小星沿着星光小路向前走，发现了第${i + 1}颗温暖的星星。`,
      visualBrief: `星光场景 ${i + 1}`,
      characterIds: ['hero'],
      scene: 'night',
      composition: 'medium',
    })),
  }
}

async function waitForIdle(queue: GenerationQueue, tasks: TaskRepository, ids: string[], timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const done = ids.every((id) => {
      const s = tasks.getById(id)?.status
      return s === 'success' || s === 'failed' || s === 'cancelled'
    })
    if (done) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error('Timed out waiting for queue tasks')
}

async function setupP2Harness(options?: { llmResponder?: (userJson: string) => string; ttsProvider?: StorybookTtsProvider; pdfEngine?: StorybookPdfEngine }) {
  const root = mkdtempSync(join(tmpdir(), 'paipiange-sb-p2-'))
  dirs.push(root)
  const storage = await PaipiangeDatabase.open({ dataRoot: root, seedBuiltin: false })
  dbs.push(storage)
  const books = new StorybookRepository(storage.db)
  const assets = new AssetRepository(storage.db, storage.paths)
  const exports = new ExportService(storage.paths)
  const tasks = new TaskRepository(storage.db)
  const settings = new SettingsRepository(storage.db)
  const textBackend = settings.createBackend({ name: 'Mock Text', kind: 'llm-text', text: { provider: 'mock', model: 'mock-text' } })
  const queue = new GenerationQueue(tasks, { concurrency: 2 })
  queues.push(queue)

  const llm: LlmService = {
    listProviders: () => [{ id: 'mock' }],
    prepareCall: async ({ messages }) => {
      const userMsg = messages.find((m) => m.role === 'user')?.content ?? '{}'
      const parsed = JSON.parse(userMsg) as { pageId?: string; pageNo?: number }
      const text = options?.llmResponder
        ? options.llmResponder(userMsg)
        : JSON.stringify({
            pageId: parsed.pageId,
            title: `Starlight Journey Page ${parsed.pageNo}`,
            text: `Little Star walked along the glowing path and discovered warm star number ${parsed.pageNo}.`,
          })
      return {
        async *stream() {
          yield { type: 'text-delta', index: 0, text }
          yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } }
          yield { type: 'finish', reason: 'stop' }
        },
      }
    },
  }

  let synthCalls = 0
  const mockTts: StorybookTtsProvider = options?.ttsProvider ?? {
    id: 'mock-local',
    label: 'Mock Local TTS',
    isLocal: true,
    async listVoices() {
      return [
        { id: 'zh-local', providerId: 'mock-local', language: 'zh-CN', label: 'ZH Local', isLocal: true, available: true },
        { id: 'en-local', providerId: 'mock-local', language: 'en-US', label: 'EN Local', isLocal: true, available: true },
      ]
    },
    async getStatus() {
      return { id: 'mock-local', label: 'Mock Local TTS', isLocal: true, available: true, hint: 'local', voices: await this.listVoices() }
    },
    async synthesize({ language }) {
      synthCalls++
      const wav = makeTinyWav(language === 'en-US' ? 250 : 300)
      return { data: wav, mimeType: 'audio/wav', durationMs: parseWavDurationMs(wav) }
    },
  }

  const narration = new StorybookNarrationEngine([mockTts, new EdgeOnlineTtsProvider()])
  const service = new StorybookService({
    db: storage.db, books, tasks, queue, assets, settings, exports,
    paths: storage.paths, pdfEngine: options?.pdfEngine, narration, llm,
  })
  registerGenerationHandlers(queue, {
    assets, settings,
    buildImageGen: () => ({ generate: async () => [], generateByBackend: async () => [] }),
    llm,
    storybooks: service,
  })
  queue.onTaskChange(() => service.reconcile())
  queue.start()

  const book = books.createBook({
    ...defaultStorybookSettings,
    requestedPages: 8,
    textBackendId: textBackend.id,
    textModel: 'mock-text',
  })
  const refAsset = assets.save({
    kind: 'image', name: 'ref.png', mimeType: 'image/png', data: TINY_PNG,
    privateBookId: book.id, privatePurpose: 'reference',
  })
  books.saveCharacter(book.id, books.getBook(book.id)!.revision, { referenceAssetId: refAsset.id })
  const locked = books.lockCharacter(book.id, books.getBook(book.id)!.revision, refAsset.id)
  service.consent(locked.id, locked.revision, { guardian: true, text: true, image: false, photo: false })

  const planTaskId = books.transaction(() => {
    const target = books.reserveTarget(locked.id, 'plan')
    const task = tasks.start({ kind: 'text' })
    books.linkTask({ ...target, taskId: task.id, bookId: locked.id, operation: 'plan', pageId: null })
    return task.id
  })
  tasks.markSuccess(planTaskId, { plan: makePlan() })
  expect(books.applyTaskResultIfCurrent(planTaskId)).toBe(true)
  const pages = books.getPages(book.id)
  for (const p of pages) {
    const img = assets.save({
      kind: 'image', name: `p${p.pageNo}.png`, mimeType: 'image/png', data: TINY_PNG,
      privateBookId: book.id, privatePurpose: 'illustration',
    })
    storage.db.prepare("UPDATE storybook_pages SET image_asset_id = ?, image_status = 'success' WHERE id = ?").run(img.id, p.id)
  }

  return { storage, books, assets, tasks, queue, service, bookId: book.id, pages, getSynthCalls: () => synthCalls }
}

describe('P2 real local TTS engine (Windows SAPI)', () => {
  it('synthesizes real zh-CN and en-US WAV audio offline and rejects cross-language voice mismatch', async () => {
    if (process.platform !== 'win32') return
    const sapi = new WindowsSapiTtsProvider()
    const status = await sapi.getStatus()
    expect(status.isLocal).toBe(true)
    expect(status.available).toBe(true)

    const zhVoice = status.voices.find((v) => v.language === 'zh-CN')
    const enVoice = status.voices.find((v) => v.language === 'en-US')
    expect(zhVoice).toBeDefined()
    expect(enVoice).toBeDefined()

    const zhAudio = await sapi.synthesize({ text: '小星走进温暖的魔法森林。', language: 'zh-CN', voiceId: zhVoice!.id, rate: 1.0 })
    expect(zhAudio.mimeType).toBe('audio/wav')
    expect(zhAudio.data.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(zhAudio.durationMs).toBeGreaterThan(200)

    const enAudio = await sapi.synthesize({ text: 'Little Star walked into the warm forest.', language: 'en-US', voiceId: enVoice!.id, rate: 1.05 })
    expect(enAudio.mimeType).toBe('audio/wav')
    expect(enAudio.durationMs).toBeGreaterThan(200)

    // Must refuse reading English with a Chinese-only voice
    await expect(sapi.synthesize({ text: 'Hello world', language: 'en-US', voiceId: zhVoice!.id, rate: 1.0 }))
      .rejects.toThrow(/不能直接朗读/)
  }, 30_000)
})

describe('P2 bilingual translation validation, audio queue caching and stale invalidation', () => {
  it('rejects mismatched pageId, untranslated text, and unsafe markup in translation parser', () => {
    expect(() => parseTranslationResult('{"pageId":"other","title":"Hi","text":"Hello world from star."}', 'p1', 'en-US')).toThrow(/不匹配/)
    expect(() => parseTranslationResult('{"pageId":"p1","title":"标题","text":"这是一段未翻译的中文故事。"}', 'p1', 'en-US')).toThrow(/未正确翻译/)
    expect(() => parseTranslationResult('{"pageId":"p1","title":"Hi","text":"<script>alert(1)</script> hello world"}', 'p1', 'en-US')).toThrow(/不安全/)
    expect(parseTranslationResult('{"pageId":"p1","title":"Star","text":"Little Star smiled warmly."}', 'p1', 'en-US')).toEqual({
      pageId: 'p1', title: 'Star', text: 'Little Star smiled warmly.',
    })
  })

  it('uses persistent audio tasks, reuses exact cache, and invalidates only affected language on edits', async () => {
    const h = await setupP2Harness()
    const [cover, p1] = h.pages
    const zhKey = buildVoiceKey('mock-local', 'zh-local', 1.0)
    const enKey = buildVoiceKey('mock-local', 'en-local', 1.0)

    // Remote Edge TTS blocked without explicit allowRemote consent
    await expect(h.service.narrate(h.bookId, {
      pageIds: [cover.id], language: 'zh-CN',
      voiceKey: buildVoiceKey('edge-tts', 'zh-CN-XiaoxiaoNeural', 1.0),
      clientRequestId: 'remote-block',
    })).rejects.toThrow(/远程网络服务/)

    // Cross-language voice mismatch blocked
    await expect(h.service.narrate(h.bookId, {
      pageIds: [cover.id], language: 'zh-CN', voiceKey: enKey, clientRequestId: 'lang-mismatch',
    })).rejects.toThrow(/不匹配/)

    // Enqueue zh-CN audio for cover + p1 -> persisted as TaskKind='audio'
    const run1 = await h.service.narrate(h.bookId, { pageIds: [cover.id, p1.id], language: 'zh-CN', voiceKey: zhKey, clientRequestId: 'nar-1' })
    expect(run1.accepted).toBe(2)
    expect(h.tasks.getById(run1.taskIds[0])?.kind).toBe('audio')
    await waitForIdle(h.queue, h.tasks, run1.taskIds)
    h.service.reconcile()
    expect(h.getSynthCalls()).toBe(2)

    // Second request with same voice & revision hits cache (skipped = 2, 0 new synth calls)
    const run2 = await h.service.narrate(h.bookId, { pageIds: [cover.id, p1.id], language: 'zh-CN', voiceKey: zhKey, clientRequestId: 'nar-2' })
    expect(run2.accepted).toBe(0)
    expect(run2.skipped).toBe(2)
    expect(h.getSynthCalls()).toBe(2)

    // Translate cover & p1 to en-US, then narrate en-US
    const trRun = h.service.translate(h.bookId, { pageIds: [cover.id, p1.id], targetLanguage: 'en-US', protagonistAlias: 'Little Star', clientRequestId: 'tr-1' })
    await waitForIdle(h.queue, h.tasks, trRun.taskIds)
    h.service.reconcile()

    const enRun = await h.service.narrate(h.bookId, { pageIds: [cover.id, p1.id], language: 'en-US', voiceKey: enKey, clientRequestId: 'nar-en-1' })
    expect(enRun.accepted).toBe(2)
    await waitForIdle(h.queue, h.tasks, enRun.taskIds)
    h.service.reconcile()

    // Editing en-US translation marks ONLY p1 en-US audio stale; zh-CN audio & illustrations stay success!
    h.service.updateTranslation(h.bookId, p1.id, 'en-US', h.books.getBook(h.bookId)!.revision, {
      title: 'Page One Revised', text: 'Little Star found a bright golden flower.',
    })
    expect(h.books.getAudio(p1.id, 'en-US', enKey)?.status).toBe('stale')
    expect(h.books.getAudio(p1.id, 'zh-CN', zhKey)?.status).toBe('success')
    expect(h.books.getPage(h.bookId, p1.id).imageStatus).toBe('success')

    // Editing Chinese source text on p1 marks p1 translation AND p1 zh-CN audio stale, leaving cover untouched!
    h.service.updatePage(h.bookId, p1.id, h.books.getBook(h.bookId)!.revision, { text: '小星在星光下轻轻歌唱。' })
    expect(h.books.getTranslation(p1.id, 'en-US')?.status).toBe('stale')
    expect(h.books.getAudio(p1.id, 'zh-CN', zhKey)?.status).toBe('stale')
    expect(h.books.getAudio(cover.id, 'zh-CN', zhKey)?.status).toBe('success')

    // Reader progress persists cleanly
    h.service.saveReaderProgress(h.bookId, { pageNo: 2, language: 'bilingual', mode: 'spread' })
    const reader = h.service.readerPayload(h.bookId)
    expect(reader.progress).toMatchObject({ pageNo: 2, language: 'bilingual', mode: 'spread' })
  })

  it('exports bilingual PDF and offline narrated ZIP with audio tracks and zero external requests', async () => {
    const browser = findPdfBrowser()
    const pdfEngine: StorybookPdfEngine = browser
      ? new HeadlessChromiumPdfEngine()
      : { async renderHtmlToPdf({ html }) { return Buffer.from(`%PDF-1.4\n% ${html.length}\n%%EOF`) } }

    const h = await setupP2Harness({ pdfEngine })
    const zhKey = buildVoiceKey('mock-local', 'zh-local', 1.0)
    const enKey = buildVoiceKey('mock-local', 'en-local', 1.0)

    const trRun = h.service.translate(h.bookId, { targetLanguage: 'en-US', clientRequestId: 'tr-all' })
    await waitForIdle(h.queue, h.tasks, trRun.taskIds)
    h.service.reconcile()

    const zhRun = await h.service.narrate(h.bookId, { pageIds: [h.pages[0].id, h.pages[1].id], language: 'zh-CN', voiceKey: zhKey, clientRequestId: 'zh-all' })
    const enRun = await h.service.narrate(h.bookId, { pageIds: [h.pages[0].id, h.pages[1].id], language: 'en-US', voiceKey: enKey, clientRequestId: 'en-all' })
    await waitForIdle(h.queue, h.tasks, [...zhRun.taskIds, ...enRun.taskIds])
    h.service.reconcile()

    // Bilingual PDF
    const pdfRec = await h.service.exportBook(h.bookId, { format: 'pdf', bilingualMode: 'bilingual' })
    expect(pdfRec.status).toBe('success')
    const pdfData = h.service.downloadExport(pdfRec.id).data
    expect(pdfData.subarray(0, 5).toString('ascii')).toBe('%PDF-')
    if (browser) {
      const pageCount = (pdfData.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length
      expect(pageCount).toBe(9) // cover + 8 story pages
    }

    // Offline narrated bilingual ZIP
    const zipRec = await h.service.exportBook(h.bookId, {
      format: 'zip', variant: 'full', bilingualMode: 'bilingual', includeAudio: true,
    })
    expect(zipRec.status).toBe('success')
    const zipLatin = h.service.downloadExport(zipRec.id).data.toString('latin1')
    expect(zipLatin).toContain('index.html')
    expect(zipLatin).toContain('book.pdf')
    expect(zipLatin).toContain('audio/zh-CN/000-cover.wav')
    expect(zipLatin).toContain('audio/en-US/000-cover.wav')
    expect(zipLatin).toContain('audio/zh-CN/001.wav')
    expect(zipLatin).toContain('sb-lang')
    expect(zipLatin).not.toMatch(/https?:\/\//i)
  }, 45_000)
})
