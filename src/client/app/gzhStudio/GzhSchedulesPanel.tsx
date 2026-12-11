import {
  ArrowClockwise,
  ArrowLeft,
  Clock,
  Pause,
  Play,
  Plus,
  Prohibit,
  Trash,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useState } from 'react'
import type {
  GzhCapabilities,
  GzhScheduleFrequency,
  GzhScheduleMissedPolicy,
  GzhScheduleRecord,
  GzhScheduleRunRecord,
  GzhSchedulerRuntimeInfo,
  GzhStyleId,
  GzhThemeId,
} from '../../../shared/gzh/types'
import {
  actOnGzhSchedule,
  createGzhSchedule,
  listGzhSchedules,
  retryGzhScheduleRun,
  type Backend,
} from '../hostClient'
import { formatLocalTime, type ToastState } from '../primitives'

const FREQ_LABELS: Record<GzhScheduleFrequency, string> = {
  daily: '每天',
  weekdays: '工作日（周一至周五）',
  weekly: '每周指定日',
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const STATUS_LABELS: Record<GzhScheduleRecord['status'], string> = {
  active: '运行中',
  paused: '已暂停',
  cancelled: '已取消',
}

const RUN_STATUS_LABELS: Record<GzhScheduleRunRecord['status'], string> = {
  queued: '排队中',
  running: '生成中',
  draft_ready: '待审核草稿',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '已取消',
}

export function GzhSchedulesPanel({
  capabilities,
  textBackends,
  onBack,
  onOpenProject,
  onToast,
}: {
  capabilities: GzhCapabilities | null
  textBackends: Backend[]
  onBack: () => void
  onOpenProject: (projectId: string) => void
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [runtime, setRuntime] = useState<GzhSchedulerRuntimeInfo | null>(null)
  const [schedules, setSchedules] = useState<GzhScheduleRecord[]>([])
  const [runs, setRuns] = useState<GzhScheduleRunRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  // 新建计划表单
  const [name, setName] = useState('')
  const [accountId, setAccountId] = useState('')
  const [timezone, setTimezone] = useState('')
  const [frequency, setFrequency] = useState<GzhScheduleFrequency>('daily')
  const [runTime, setRunTime] = useState('09:00')
  const [weekday, setWeekday] = useState(1)
  const [topicScope, setTopicScope] = useState('')
  const [styleId, setStyleId] = useState<GzhStyleId>('paipiange')
  const [themeId, setThemeId] = useState<'' | GzhThemeId>('')
  const [generateImages, setGenerateImages] = useState(false)
  const [imageCount, setImageCount] = useState(2)
  const [dailyLimit, setDailyLimit] = useState(1)
  const [budgetNote, setBudgetNote] = useState('')
  const [missedPolicy, setMissedPolicy] = useState<GzhScheduleMissedPolicy>('skip')
  const [allowWechatDraftSync, setAllowWechatDraftSync] = useState(false)
  const [textBackendId, setTextBackendId] = useState('')
  const [formErr, setFormErr] = useState('')

  const loadAll = useCallback(async () => {
    try {
      const data = await listGzhSchedules()
      setRuntime(data.runtime)
      setSchedules(data.schedules)
      setRuns(data.runs)
      setTimezone((prev) => prev || data.runtime.defaultTimezone || 'Asia/Shanghai')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '加载定时计划失败', 'warning')
    } finally {
      setLoading(false)
    }
  }, [onToast])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const handleCreate = async () => {
    if (busy) return
    setFormErr('')
    if (!name.trim() || !topicScope.trim()) {
      setFormErr('请填写计划名称与选题范围')
      return
    }
    setBusy(true)
    try {
      await createGzhSchedule({
        name: name.trim(),
        accountId: accountId.trim() || undefined,
        timezone: timezone.trim() || undefined,
        frequency,
        runTime,
        weekday,
        topicScope: topicScope.trim(),
        styleId,
        themeId: themeId || undefined,
        generateImages,
        imageCount,
        dailyLimit,
        budgetNote: budgetNote.trim() || undefined,
        missedPolicy,
        allowWechatDraftSync,
        textBackendId: textBackendId || undefined,
      })
      setName('')
      setTopicScope('')
      setBudgetNote('')
      await loadAll()
      onToast('已创建本地定时创作计划（每次仅生成待审核草稿）', 'success')
    } catch (cause) {
      setFormErr(cause instanceof Error ? cause.message : '创建定时计划失败')
    } finally {
      setBusy(false)
    }
  }

  const handleAction = async (schedule: GzhScheduleRecord, action: 'pause' | 'resume' | 'cancel' | 'trigger' | 'delete') => {
    if (busy) return
    if (action === 'cancel' && !window.confirm(`确定取消定时计划「${schedule.name}」吗？取消后不可恢复。`)) return
    if (action === 'delete' && !window.confirm(`确定删除定时计划「${schedule.name}」及其执行日志吗？`)) return
    setBusy(true)
    try {
      const res = await actOnGzhSchedule(schedule.id, action)
      await loadAll()
      if (action === 'trigger') {
        const statusLabel = res.run ? RUN_STATUS_LABELS[res.run.status] : '已触发'
        onToast(`试跑结果：${statusLabel}${res.run?.errorMessage ? `（${res.run.errorMessage}）` : ''}`, res.run?.status === 'skipped' ? 'warning' : 'success')
      } else {
        onToast('计划状态已更新', 'success')
      }
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '操作失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const handleRetryRun = async (run: GzhScheduleRunRecord) => {
    if (busy) return
    setBusy(true)
    try {
      await retryGzhScheduleRun(run.id)
      await loadAll()
      onToast('已启动失败恢复并重新生成本地待审核草稿', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '重试失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pa-gzh">
      <div className="pa-gzh__workspace-head">
        <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" size={15} />返回工坊列表
        </button>
        <div className="pa-gzh__workspace-title">
          <h2><Clock aria-hidden="true" size={18} weight="duotone" /> 本地自动创作计划（P3）</h2>
        </div>
        <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void loadAll()} disabled={busy}>
          <ArrowClockwise aria-hidden="true" size={14} />刷新
        </button>
      </div>

      <section className="pa-gzh__banner" data-tone="warning" role="status">
        <div>
          <strong>本地宿主机运行说明（{runtime?.running ? '调度器运行中' : '调度器未启动'}）</strong>
          <p>{runtime?.notice ?? '定时任务仅在 DSH 运行期间触发，关闭后不会后台运行；每次只生成本地待审核草稿，最终群发始终由人工完成。'}</p>
        </div>
      </section>

      <section className="pa-gzh__panel">
        <h3 className="pa-gzh__panel-title"><Plus aria-hidden="true" size={16} /> 新建本地定时计划</h3>
        <div className="pa-gzh__grid">
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">计划名称</span>
            <input className="pa-gzh__input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：每日 AI 早报草稿" />
          </label>
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">目标账号标识 <em>（可选，用于归类）</em></span>
            <input className="pa-gzh__input" value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder="留空表示仅本地草稿" />
          </label>
        </div>

        <label className="pa-gzh__field">
          <span className="pa-gzh__field-label">选题范围 / 主题方向</span>
          <textarea className="pa-gzh__input" rows={2} value={topicScope} onChange={(e) => setTopicScope(e.target.value)} placeholder="例如：AI 工具效率实战、开源视频剪辑工作流更新" />
        </label>

        <div className="pa-gzh__grid">
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">时区 <em>（默认读取本机时区，回落 Asia/Shanghai）</em></span>
            <input className="pa-gzh__input" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Asia/Shanghai" />
          </label>
          <div className="pa-gzh__insight-dates">
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">频率</span>
              <select className="pa-gzh__select" value={frequency} onChange={(e) => setFrequency(e.target.value as GzhScheduleFrequency)}>
                <option value="daily">每天</option>
                <option value="weekdays">工作日（周一~周五）</option>
                <option value="weekly">每周指定日</option>
              </select>
            </label>
            <label className="pa-gzh__field">
              <span className="pa-gzh__field-label">触发时刻</span>
              <input className="pa-gzh__input" type="time" value={runTime} onChange={(e) => setRunTime(e.target.value)} />
            </label>
          </div>
        </div>

        {frequency === 'weekly' && (
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">每周星期几</span>
            <select className="pa-gzh__select" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
              {WEEKDAY_LABELS.map((label, idx) => <option key={label} value={idx}>{label}</option>)}
            </select>
          </label>
        )}

        <div className="pa-gzh__grid">
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">文章风格</span>
            <select className="pa-gzh__select" value={styleId} onChange={(e) => setStyleId(e.target.value as GzhStyleId)}>
              {(capabilities?.styles ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">排版主题</span>
            <select className="pa-gzh__select" value={themeId} onChange={(e) => setThemeId(e.target.value as '' | GzhThemeId)}>
              <option value="">跟随风格默认</option>
              {(capabilities?.themes ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        </div>

        <div className="pa-gzh__grid">
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">每日用量上限（1~10 篇）</span>
            <input className="pa-gzh__input" type="number" min={1} max={10} value={dailyLimit} onChange={(e) => setDailyLimit(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} />
          </label>
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">预算说明 <em>（可选）</em></span>
            <input className="pa-gzh__input" value={budgetNote} onChange={(e) => setBudgetNote(e.target.value)} placeholder="例如：每日最多 1 篇、不自动生图以控成本" />
          </label>
        </div>

        <div className="pa-gzh__grid">
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">DSH 重启漏跑处理</span>
            <select className="pa-gzh__select" value={missedPolicy} onChange={(e) => setMissedPolicy(e.target.value as GzhScheduleMissedPolicy)}>
              <option value="skip">跳过离线期间错过的任务</option>
              <option value="catch_up">重启后补跑最近一次（按槽位去重）</option>
            </select>
          </label>
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">文字模型 <em>（可选）</em></span>
            <select className="pa-gzh__select" value={textBackendId} onChange={(e) => setTextBackendId(e.target.value)}>
              <option value="">默认模型</option>
              {textBackends.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        </div>

        <div className="pa-gzh__grid">
          <label className="pa-gzh__check">
            <input type="checkbox" checked={generateImages} onChange={(e) => setGenerateImages(e.target.checked)} />
            自动生成配图（数量：{imageCount}）
          </label>
          <label className="pa-gzh__check">
            <input type="checkbox" checked={allowWechatDraftSync} onChange={(e) => setAllowWechatDraftSync(e.target.checked)} />
            明确授权审核后可同步微信草稿箱（群发仍始终人工完成）
          </label>
        </div>
        {generateImages && (
          <label className="pa-gzh__field">
            <span className="pa-gzh__field-label">配图数量（1~8）</span>
            <input className="pa-gzh__input" type="number" min={1} max={8} value={imageCount} onChange={(e) => setImageCount(Math.max(1, Math.min(8, Number(e.target.value) || 2)))} />
          </label>
        )}

        {formErr && <p className="pa-gzh__custom-msg pa-gzh__custom-msg--err" role="alert">{formErr}</p>}
        <div className="pa-gzh__sticker-actions">
          <button type="button" className="pa-gzh__btn pa-gzh__btn--primary" onClick={() => void handleCreate()} disabled={busy}>
            <Plus aria-hidden="true" size={15} />创建定时计划
          </button>
        </div>
      </section>

      <section className="pa-gzh__panel">
        <h3 className="pa-gzh__panel-title">定时计划列表（{schedules.length}）</h3>
        {loading ? (
          <p className="pa-gzh__summary">正在加载…</p>
        ) : schedules.length === 0 ? (
          <p className="pa-gzh__summary">还没有配置定时创作计划。</p>
        ) : (
          <ul className="pa-gzh__rewrite-list">
            {schedules.map((sch) => (
              <li key={sch.id} className="pa-gzh__insight-card">
                <div className="pa-gzh__editor-toolbar">
                  <div>
                    <span className="pa-gzh__badge" data-status={sch.status === 'active' ? 'ready' : sch.status === 'paused' ? 'paused' : 'cancelled'}>
                      {STATUS_LABELS[sch.status]}
                    </span>{' '}
                    <strong>{sch.name}</strong>
                    <p className="pa-gzh__editor-count">
                      {FREQ_LABELS[sch.frequency]}{sch.frequency === 'weekly' ? `(${WEEKDAY_LABELS[sch.weekday]})` : ''} {sch.runTime} · {sch.timezone}
                      {' · '}每日上限 {sch.dailyLimit} · 漏跑：{sch.missedPolicy === 'catch_up' ? '补跑一次' : '跳过'}
                      {sch.nextRunAt ? ` · 下次预计：${formatLocalTime(sch.nextRunAt)}` : ''}
                    </p>
                    <p className="pa-gzh__custom-note">
                      选题范围：{sch.topicScope}{sch.budgetNote ? ` · 预算：${sch.budgetNote}` : ''} · {sch.allowWechatDraftSync ? '已授权审核后同步草稿箱（不自动群发）' : '仅生成本地待审核草稿'}
                    </p>
                  </div>
                  <div className="pa-gzh__sticker-card-actions">
                    {sch.status !== 'cancelled' && (
                      <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleAction(sch, 'trigger')} disabled={busy}>
                        立即试跑
                      </button>
                    )}
                    {sch.status === 'active' && (
                      <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleAction(sch, 'pause')} disabled={busy}>
                        <Pause aria-hidden="true" size={14} />暂停
                      </button>
                    )}
                    {sch.status === 'paused' && (
                      <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleAction(sch, 'resume')} disabled={busy}>
                        <Play aria-hidden="true" size={14} />恢复
                      </button>
                    )}
                    {sch.status !== 'cancelled' && (
                      <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleAction(sch, 'cancel')} disabled={busy}>
                        <Prohibit aria-hidden="true" size={14} />取消
                      </button>
                    )}
                    <button type="button" className="pa-gzh__btn pa-gzh__btn--sm pa-gzh__btn--danger" onClick={() => void handleAction(sch, 'delete')} disabled={busy}>
                      <Trash aria-hidden="true" size={14} />删除
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pa-gzh__panel">
        <h3 className="pa-gzh__panel-title">执行记录（含 scheduleId+runAt 去重与失败恢复）</h3>
        {runs.length === 0 ? (
          <p className="pa-gzh__summary">暂无定时执行记录。</p>
        ) : (
          <ul className="pa-gzh__custom-list">
            {runs.map((run) => {
              const sch = schedules.find((s) => s.id === run.scheduleId)
              return (
                <li key={run.id} className="pa-gzh__custom-item">
                  <div className="pa-gzh__theme-meta">
                    <span className="pa-gzh__custom-name">
                      <span className="pa-gzh__badge" data-status={run.status === 'draft_ready' ? 'ready' : run.status === 'failed' ? 'failed' : 'draft'}>
                        {RUN_STATUS_LABELS[run.status]}
                      </span>{' '}
                      {sch?.name ?? run.scheduleId.slice(0, 8)} · 槽位 {formatLocalTime(run.runAt)} ({run.runDate})
                    </span>
                    {run.errorMessage && <span className="pa-gzh__custom-desc">{run.errorMessage}</span>}
                  </div>
                  {run.projectId && (
                    <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => onOpenProject(run.projectId!)}>
                      查看待审核草稿
                    </button>
                  )}
                  {run.status === 'failed' && (
                    <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" onClick={() => void handleRetryRun(run)} disabled={busy}>
                      失败恢复重试
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
