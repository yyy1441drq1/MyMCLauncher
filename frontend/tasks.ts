const activeStatuses = ['queued', 'running', 'paused', 'pausing', 'cancelling']
export const taskActive = (item: Task) => activeStatuses.includes(item.status)

export const taskLabels = {
  queued: '排队中', running: '进行中', pausing: '正在暂停', paused: '已暂停',
  cancelling: '正在取消', cancelled: '已取消', done: '已完成', failed: '失败',
}
type TaskStatus = keyof typeof taskLabels

export interface Task {
  id: string
  key?: string
  name: string
  status: TaskStatus
  detail: string
  speed: number
  progress: number | null
  remaining?: number | null
  priority?: boolean
  userPaused?: boolean
  dismissed?: boolean
  transfer?: { bytes: number; total: number } | null
  instanceId?: string
  missingFiles?: { fileID: string | number; name: string }[]
  packOptions?: { id: string; label: string; selected?: boolean }[]
  packReview?: {
    revision: string
    plannedBytes: number
    before: string
    after: string
    entries: { name: string; action: 'add' | 'replace' | 'remove' | 'conflict'; removes?: boolean }[]
  }
  pack?: { name: string; format: string; action: string }
  steps?: { status: TaskStatus; label: string; detail?: string; progress?: number | null }[]
}

export const taskLabel = (item: Task) => item.packReview ? '待确认变更'
  : item.missingFiles?.length ? '待补齐文件' : item.priority ? '优先等待' : taskLabels[item.status]
export const bytes = (value: number) => value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`

export function taskActions(item: Task) {
  const buttons: { label: string; name: string; style: string; disabled: boolean }[] = []
  const add = (label: string, name: string, style = 'secondary', disabled = false) => buttons.push({ label, name, style, disabled })
  if (item.status === 'failed' && item.missingFiles?.length) add('补齐文件', 'supply-pack-files', 'primary')
  if (item.status === 'queued') add('优先下载', 'prioritize-task', 'secondary', item.priority)
  if (item.status === 'running' || item.status === 'queued') add('暂停', 'pause-task')
  if (item.status === 'paused' && item.packReview) add('查看更新变更', 'review-pack-update', 'primary')
  else if (item.status === 'paused' && item.packOptions) add('选择可选文件', 'choose-pack-files', 'primary')
  else if (item.userPaused) add('继续', 'resume-task')
  if (['queued', 'running', 'paused'].includes(item.status)) add('取消', 'cancel-task', 'ghost danger')
  return buttons
}

export function taskDetail(item: Task) {
  return [item.detail, item.speed > 0 ? bytes(item.speed) + '/s' : '',
    item.status === 'running' && item.progress != null ? item.progress + '%' : ''].filter(Boolean).join(' · ')
}
