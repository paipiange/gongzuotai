import { describe, expect, it } from 'vitest'
import {
  GZH_SCHEDULER_NOTICE,
  computeNextRunAt,
  detectDefaultTimezone,
  getZonedClock,
  isValidTimezone,
  validateScheduleCreateInput,
} from './ScheduleEngine'

describe('ScheduleEngine 纯逻辑（P3 本地自动创作）', () => {
  it('默认时区有效且不硬编码非法时区，运行说明明确 DSH 关闭不后台运行且群发始终人工', () => {
    const tz = detectDefaultTimezone()
    expect(isValidTimezone(tz)).toBe(true)
    expect(isValidTimezone('Invalid/Timezone')).toBe(false)
    expect(GZH_SCHEDULER_NOTICE).toContain('关闭 DSH 后不会在后台继续运行')
    expect(GZH_SCHEDULER_NOTICE).toContain('群发始终由人工完成')
  })

  it('computeNextRunAt 准确计算 Asia/Shanghai 与 UTC 下的每日、工作日与每周槽位', () => {
    // 2026-12-11T00:30:00Z = 2026-12-11 08:30 Asia/Shanghai（周五）
    const fridayMorning = new Date('2026-12-11T00:30:00.000Z')
    const sameDay = computeNextRunAt({ timezone: 'Asia/Shanghai', frequency: 'daily', runTime: '09:00', weekday: 1 }, fridayMorning)
    expect(sameDay).toBe('2026-12-11T01:00:00.000Z')

    // 周五 10:00 Asia/Shanghai 之后的工作日计划应跳到下周一 09:00
    const fridayAfter = new Date('2026-12-11T02:00:00.000Z')
    const nextWeekday = computeNextRunAt({ timezone: 'Asia/Shanghai', frequency: 'weekdays', runTime: '09:00', weekday: 1 }, fridayAfter)
    const clock = getZonedClock(new Date(nextWeekday), 'Asia/Shanghai')
    expect(clock.dateStr).toBe('2026-12-14') // 周一
    expect(clock.hour).toBe(9)
    expect(clock.minute).toBe(0)

    // 每周三（weekday = 3）
    const nextWed = computeNextRunAt({ timezone: 'UTC', frequency: 'weekly', runTime: '14:30', weekday: 3 }, fridayMorning)
    const wedClock = getZonedClock(new Date(nextWed), 'UTC')
    expect(wedClock.weekday).toBe(3)
    expect(wedClock.hour).toBe(14)
    expect(wedClock.minute).toBe(30)
  })

  it('validateScheduleCreateInput 校验必填项、时间格式、时区与每日上限', () => {
    expect(() => validateScheduleCreateInput({ name: '', topicScope: 'AI' })).toThrow(/计划名称/)
    expect(() => validateScheduleCreateInput({ name: '早报', topicScope: 'AI', runTime: '25:99' })).toThrow(/HH:mm/)
    expect(() => validateScheduleCreateInput({ name: '早报', topicScope: 'AI', timezone: 'Mars/Olympus', runTime: '09:00' })).toThrow(/时区/)

    const ok = validateScheduleCreateInput({
      name: '每日早报',
      topicScope: '开源工具动态',
      timezone: 'Asia/Shanghai',
      frequency: 'daily',
      runTime: '08:30',
      styleId: 'paipiange',
      generateImages: false,
      imageCount: 0,
      dailyLimit: 2,
      missedPolicy: 'catch_up',
    })
    expect(ok.dailyLimit).toBe(2)
    expect(ok.missedPolicy).toBe('catch_up')
    expect(ok.allowWechatDraftSync).toBe(false)
  })
})
