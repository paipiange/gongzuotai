import type { GzhStep } from '../../shared/gzh/types'

/** 公众号工坊业务错误：带错误码与 HTTP 状态，路由层统一映射。 */
export class GzhError extends Error {
  constructor(
    message: string,
    readonly code = 'generation',
    readonly status = 400,
  ) {
    super(message)
    this.name = 'GzhError'
  }
}

export const GZH_ERROR_CODES = [
  'MODEL_NOT_CONFIGURED',
  'SOURCE_UNAVAILABLE',
  'REVISION_CONFLICT',
  'RATE_LIMITED',
  'QUALITY_BLOCKED',
  'PUBLISH_UNCERTAIN',
  'CANCELLED',
  'PLAN_INVALID',
  'PROJECT_NOT_FOUND',
  'IMAGE_NOT_CONFIGURED',
  'IMAGE_FAILED',
  'THEME_FETCH_BLOCKED',
  'THEME_FETCH_FAILED',
  'THEME_FETCH_TOO_LARGE',
  'THEME_EXTRACT_EMPTY',
  'THEME_EXTRACT_FAILED',
] as const

export type GzhErrorCode = (typeof GZH_ERROR_CODES)[number]

export interface GzhTaskPayload {
  mode: 'gzh-step'
  projectId: string
  step: GzhStep
  inputRevision: number
}

export function isGzhTaskPayload(value: unknown): value is GzhTaskPayload {
  if (!value || typeof value !== 'object') return false
  const payload = value as Record<string, unknown>
  return payload.mode === 'gzh-step'
    && typeof payload.projectId === 'string'
    && typeof payload.step === 'string'
    && Number.isInteger(Number(payload.inputRevision))
}
