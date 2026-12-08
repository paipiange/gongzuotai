import type { StorybookDetail, StorybookRecord, StorybookSettings } from '../../../shared/storybook/types'
import { apiFetch, BASE } from './client'

type Revision = { bookId: string; expectedRevision: number }
type Request = Revision & { clientRequestId: string }
type Tasks = { taskIds: string[] }
const send = <T>(path: string, body: object, method = 'POST') => apiFetch<T>(`.storybook.${path}`, { method, body: JSON.stringify(body) })

export const listStorybooks = (limit = 20, offset = 0, query = '', signal?: AbortSignal) => apiFetch<{ items: StorybookRecord[]; total: number }>(`.storybook.list?${new URLSearchParams({ limit: String(limit), offset: String(offset), query })}`, { signal })
export const getStorybook = (id: string, signal?: AbortSignal) => apiFetch<StorybookDetail>(`.storybook.detail?id=${encodeURIComponent(id)}`, { signal })
export const createStorybook = (settings: StorybookSettings) => send<StorybookRecord>('create', { settings })
export const updateStorybook = (input: Revision & { settings: StorybookSettings }) => send<StorybookRecord>('update', input, 'PATCH')
export const consentStorybook = (input: Revision & { guardian: boolean; text: boolean; image: boolean; photo: boolean }) => send<StorybookRecord>('consent', input)
export const uploadStorybook = (input: Revision & { purpose: 'source' | 'reference'; dataUrl: string; guardian: true }) => send<StorybookRecord>('upload', input)
export const removeStorybookSource = (input: Revision) => send<StorybookRecord>('source.remove', input)
export const generateStorybookCharacter = (input: Request) => send<Tasks>('character.generate', input)
export const lockStorybookCharacter = (input: Revision & { referenceAssetId: string }) => send<StorybookRecord>('character.lock', input)
export const unlockStorybookCharacter = (input: Revision) => send<StorybookRecord>('character.unlock', input)
export const planStorybook = (input: Request & { replaceExisting: boolean }) => send<Tasks>('plan', input)
export const confirmStorybookPlan = (input: Revision & { planRevision: number }) => send<StorybookRecord>('plan.confirm', input)
export const updateStorybookPrompt = (input: Revision & { pageId: string; prompt: string }) => send<StorybookRecord>('prompt', input, 'PATCH')
export const generateStorybook = (input: { bookId: string; planRevision: number; clientRequestId: string; pageIds?: string[] }) => send<Tasks & { accepted: number; skipped: number }>('generate', input)
export const regenerateStorybookPage = (input: Request & { pageId: string }) => send<Tasks>('regenerate', input)
export const verifyStorybookReference = (input: Request) => send<Tasks>('reference.verify', input)
export const controlStorybookTasks = (bookId: string, action: 'pause' | 'resume' | 'cancel' | 'retry', pageId?: string) => send<{ changed: number }>('tasks', { bookId, action, ...(pageId ? { pageId } : {}) })
export const deleteStorybook = (input: Revision) => send<{ ok: true }>('delete', input, 'DELETE')
export const storybookAssetUrl = (bookId: string, id: string) => `${BASE}.storybook.asset?${new URLSearchParams({ bookId, id })}`
