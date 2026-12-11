/**
 * P3 本地自动创作纯调度引擎：
 * - 读取用户本地时区（默认回落 Asia/Shanghai，绝不硬编码）
 * - 基于标准 Intl.DateTimeFormat 计算下一个符合频率与 HH:mm 的 UTC ISO 触发槽位
 * - 校验计划输入与生成诚实运行条件声明（DSH 关闭不会在后台运行，群发始终人工）
 */

import type {
  GzhScheduleCreateInput,
  GzhScheduleFrequency,
  GzhScheduleMissedPolicy,
  GzhStyleId,
  GzhThemeId,
} from '../../shared/gzh/types'
import { isCustomStyleId, isThemeId } from '../../shared/gzh/validation'
import { GzhError } from './types'

const BUILTIN_STYLE_IDS = new Set(['paipiange', 'olive', 'brief', 'tool_review', 'deep'])
function isStyleId(value: string): value is GzhStyleId {
  return BUILTIN_STYLE_IDS.has(value) || isCustomStyleId(value)
}

export const GZH_SCHEDULER_NOTICE =
  '定时创作仅在拍片哥工作台（DSH）运行时触发；关闭 DSH 后不会在后台继续运行。重启后将按计划配置自动跳过或补跑一次，每次仅生成本地待审核草稿，最终群发始终由人工完成。'

/** 读取用户本机 IANA 时区，无法获取时回落 Asia/Shanghai。 */
export function detectDefaultTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz && isValidTimezone(tz)) return tz
  } catch {
    // 回落默认时区
  }
  return 'Asia/Shanghai'
}

export function isValidTimezone(timezone: string): boolean {
  if (!timezone || typeof timezone !== 'string') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0))
    return true
  } catch {
    return false
  }
}

export interface ZonedClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  weekday: number // 0 = Sun .. 6 = Sat
  dateStr: string // YYYY-MM-DD
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export function getZonedClock(date: Date, timezone: string): ZonedClock {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  })
  const parts = formatter.formatToParts(date)
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  const year = Number(pick('year'))
  const month = Number(pick('month'))
  const day = Number(pick('day'))
  const rawHour = Number(pick('hour'))
  const hour = rawHour === 24 ? 0 : rawHour
  const minute = Number(pick('minute'))
  const weekday = WEEKDAY_MAP[pick('weekday')] ?? 0
  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return { year, month, day, hour, minute, weekday, dateStr }
}

export function parseRunTime(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim())
  if (!match) return null
  return { hour: Number(match[1]), minute: Number(match[2]) }
}

/** 把目标时区的墙钟 (year, month, day, hour, minute) 精确转为 UTC Date。 */
function zonedWallTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timezone: string): Date {
  const approxUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  // 两次迭代修正时区偏移（含夏令时边界）
  let guess = approxUtc
  for (let iter = 0; iter < 2; iter += 1) {
    const actual = getZonedClock(new Date(guess), timezone)
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, 0, 0)
    const delta = approxUtc - actualAsUtc
    if (delta === 0) break
    guess += delta
  }
  return new Date(guess)
}

function matchesFrequency(weekday: number, frequency: GzhScheduleFrequency, targetWeekday: number): boolean {
  if (frequency === 'daily') return true
  if (frequency === 'weekdays') return weekday >= 1 && weekday <= 5
  return weekday === targetWeekday
}

/**
 * 计算大于 `fromDate` 的下一次计划触发时间（UTC ISO 字符串）。
 * 按目标时区逐日探测（最多 14 天），无外部 cron 依赖且准确处理时区与夏令时。
 */
export function computeNextRunAt(
  spec: { timezone: string; frequency: GzhScheduleFrequency; runTime: string; weekday: number },
  fromDate: Date = new Date(),
): string {
  const parsed = parseRunTime(spec.runTime)
  if (!parsed) throw new GzhError('触发时间格式无效，应为 HH:mm（如 09:00）', 'PLAN_INVALID', 400)
  if (!isValidTimezone(spec.timezone)) throw new GzhError(`无效的时区：${spec.timezone}`, 'PLAN_INVALID', 400)

  const baseClock = getZonedClock(fromDate, spec.timezone)
  const baseNoonUtc = Date.UTC(baseClock.year, baseClock.month - 1, baseClock.day, 12, 0, 0, 0)

  for (let offsetDays = 0; offsetDays <= 14; offsetDays += 1) {
    const dayProbe = new Date(baseNoonUtc + offsetDays * 86_400_000)
    const dayClock = getZonedClock(dayProbe, spec.timezone)
    if (!matchesFrequency(dayClock.weekday, spec.frequency, spec.weekday)) continue
    const candidate = zonedWallTimeToUtc(dayClock.year, dayClock.month, dayClock.day, parsed.hour, parsed.minute, spec.timezone)
    if (candidate.getTime() > fromDate.getTime()) {
      return candidate.toISOString()
    }
  }
  throw new GzhError('无法计算下一次定时触发时间，请检查频率与时区设置', 'PLAN_INVALID', 400)
}

export function validateScheduleCreateInput(raw: unknown): GzhScheduleCreateInput & { timezone: string } {
  if (!raw || typeof raw !== 'object') throw new GzhError('定时计划参数无效', 'PLAN_INVALID', 400)
  const body = raw as Record<string, unknown>
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 48) : ''
  if (!name) throw new GzhError('请填写定时计划名称', 'PLAN_INVALID', 400)

  const topicScope = typeof body.topicScope === 'string' ? body.topicScope.trim().slice(0, 500) : ''
  if (!topicScope) throw new GzhError('请填写选题范围或主题方向', 'PLAN_INVALID', 400)

  const timezone = typeof body.timezone === 'string' && body.timezone.trim()
    ? body.timezone.trim()
    : detectDefaultTimezone()
  if (!isValidTimezone(timezone)) throw new GzhError(`无效的 IANA 时区：${timezone}`, 'PLAN_INVALID', 400)

  const frequency: GzhScheduleFrequency =
    body.frequency === 'weekdays' || body.frequency === 'weekly' ? body.frequency : 'daily'

  const runTime = typeof body.runTime === 'string' ? body.runTime.trim() : '09:00'
  if (!parseRunTime(runTime)) throw new GzhError('触发时间格式应为 HH:mm（例如 09:00）', 'PLAN_INVALID', 400)

  const weekday = typeof body.weekday === 'number' && Number.isInteger(body.weekday) && body.weekday >= 0 && body.weekday <= 6
    ? body.weekday
    : 1

  const styleId = typeof body.styleId === 'string' && isStyleId(body.styleId) ? body.styleId as GzhStyleId : 'paipiange'
  const themeId = typeof body.themeId === 'string' && body.themeId.trim() && isThemeId(body.themeId.trim())
    ? body.themeId.trim() as GzhThemeId
    : undefined

  const generateImages = body.generateImages === true
  const imageCount = Math.min(8, Math.max(0, Math.round(Number(body.imageCount) || (generateImages ? 3 : 0))))
  const dailyLimit = Math.min(10, Math.max(1, Math.round(Number(body.dailyLimit) || 1)))
  const budgetNote = typeof body.budgetNote === 'string' ? body.budgetNote.trim().slice(0, 160) : ''
  const missedPolicy: GzhScheduleMissedPolicy = body.missedPolicy === 'catch_up' ? 'catch_up' : 'skip'
  const allowWechatDraftSync = body.allowWechatDraftSync === true

  return {
    name,
    accountId: typeof body.accountId === 'string' ? body.accountId.trim().slice(0, 64) : '',
    timezone,
    frequency,
    runTime,
    weekday,
    topicScope,
    styleId,
    themeId,
    generateImages,
    imageCount,
    dailyLimit,
    budgetNote,
    missedPolicy,
    allowWechatDraftSync,
    textBackendId: typeof body.textBackendId === 'string' && body.textBackendId.trim() ? body.textBackendId.trim() : undefined,
    imageBackendId: typeof body.imageBackendId === 'string' && body.imageBackendId.trim() ? body.imageBackendId.trim() : undefined,
  }
}
