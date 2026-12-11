import { Flask, Trash } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import type { GzhExperienceInput } from '../../../shared/gzh/types'

const DEVICE_MEMO_KEY = 'paipiange:gzh:last-experience-device'

function readSavedDeviceMemo(): { device?: string; version?: string } | null {
  try {
    const raw = window.localStorage.getItem(DEVICE_MEMO_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { device?: unknown; version?: unknown }
    const device = typeof parsed.device === 'string' ? parsed.device.trim() : ''
    const version = typeof parsed.version === 'string' ? parsed.version.trim() : ''
    return device || version ? { device: device || undefined, version: version || undefined } : null
  } catch {
    return null
  }
}

function writeSavedDeviceMemo(device?: string, version?: string): void {
  try {
    const d = (device ?? '').trim()
    const v = (version ?? '').trim()
    if (!d && !v) {
      window.localStorage.removeItem(DEVICE_MEMO_KEY)
      return
    }
    window.localStorage.setItem(DEVICE_MEMO_KEY, JSON.stringify({ device: d, version: v }))
  } catch {
    // 隐私模式或存储受限时忽略
  }
}

/**
 * 真实实测素材表单（仅当 evidenceMode === 'hands-on' 时展示）。
 * 用户填写的设备、版本、步骤、原始实测数据与槽点会以结构化方式传入写作与润色阶段并原样保真；
 * 自动记忆本机常用实测设备与版本（仅本地 localStorage，可一键清除）。
 */
export function GzhExperienceForm({
  value,
  onChange,
}: {
  value: GzhExperienceInput
  onChange: (next: GzhExperienceInput) => void
}) {
  const [hasMemo, setHasMemo] = useState(() => Boolean(readSavedDeviceMemo()))

  useEffect(() => {
    if (value.device || value.version) return
    const memo = readSavedDeviceMemo()
    if (memo && (memo.device || memo.version)) {
      onChange({ ...value, device: memo.device ?? '', version: memo.version ?? '' })
      setHasMemo(true)
    }
    // 仅在首次展开表单且为空时自动回填常用设备
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const update = (key: keyof GzhExperienceInput, text: string) => {
    const next = { ...value, [key]: text }
    onChange(next)
    if (key === 'device' || key === 'version') {
      writeSavedDeviceMemo(next.device, next.version)
      setHasMemo(Boolean((next.device ?? '').trim() || (next.version ?? '').trim()))
    }
  }

  const clearMemo = () => {
    writeSavedDeviceMemo('', '')
    setHasMemo(false)
    onChange({ ...value, device: '', version: '' })
  }

  return (
    <div className="pa-gzh__exp-box" data-testid="gzh-experience-form">
      <div className="pa-gzh__exp-head">
        <Flask aria-hidden="true" size={15} weight="duotone" />
        <strong>真实实测素材（仅引用你填写的事实，绝不编造）</strong>
        {hasMemo && (
          <button type="button" className="pa-gzh__btn pa-gzh__btn--sm" style={{ marginLeft: 'auto' }} onClick={clearMemo}>
            <Trash aria-hidden="true" size={13} />清除记忆设备
          </button>
        )}
      </div>
      <div className="pa-gzh__grid">
        <label className="pa-gzh__field">
          <span className="pa-gzh__field-label">实测设备</span>
          <input
            className="pa-gzh__input"
            value={value.device ?? ''}
            onChange={(event) => update('device', event.target.value)}
            placeholder="例如：Windows 11 + RTX 4060 / MacBook Air M2"
          />
        </label>
        <label className="pa-gzh__field">
          <span className="pa-gzh__field-label">软件 / 模型版本</span>
          <input
            className="pa-gzh__input"
            value={value.version ?? ''}
            onChange={(event) => update('version', event.target.value)}
            placeholder="例如：v1.4.2 / commit abc1234"
          />
        </label>
      </div>
      <label className="pa-gzh__field">
        <span className="pa-gzh__field-label">原始实测数据 <em>（耗时、体积、准确率等原始数字，润色时原样保留）</em></span>
        <input
          className="pa-gzh__input"
          value={value.metrics ?? ''}
          onChange={(event) => update('metrics', event.target.value)}
          placeholder="例如：整理 1000 个零散文件耗时 23 秒，内存占用约 180MB，未误删原文件"
        />
      </label>
      <div className="pa-gzh__grid">
        <label className="pa-gzh__field">
          <span className="pa-gzh__field-label">实际操作步骤</span>
          <textarea
            className="pa-gzh__input"
            rows={2}
            value={value.steps ?? ''}
            onChange={(event) => update('steps', event.target.value)}
            placeholder="例如：下载解压 → 选定下载目录 → 勾选仅预览不移动 → 确认分类规则"
          />
        </label>
        <label className="pa-gzh__field">
          <span className="pa-gzh__field-label">遇到的槽点与限制</span>
          <textarea
            className="pa-gzh__input"
            rows={2}
            value={value.limitations ?? ''}
            onChange={(event) => update('limitations', event.target.value)}
            placeholder="例如：中文扫描 PDF 识别慢；不支持云盘直接挂载"
          />
        </label>
      </div>
      <label className="pa-gzh__field">
        <span className="pa-gzh__field-label">你的真实观点 / 推荐结论</span>
        <input
          className="pa-gzh__input"
          value={value.viewpoint ?? ''}
          onChange={(event) => update('viewpoint', event.target.value)}
          placeholder="例如：适合桌面和下载目录堆满截图/发票的普通人，但专业归档仍建议手动"
        />
      </label>
    </div>
  )
}
