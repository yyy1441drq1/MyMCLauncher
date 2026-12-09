<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowReactive, watch } from 'vue'
import { iconPaths } from './icons'
import { bytes, taskActions, taskActive, taskLabel } from './tasks'
import type { Task } from './tasks'

type FilterId = 'all' | 'active' | 'attention' | 'done'

const props = defineProps<{ jobs: Task[]; paused: boolean; back?: string }>()
const filter = ref<FilterId>('all')
const streamEl = ref<HTMLElement>()
const icons = shallowReactive(new Map<string, string>())
const speedSamples = ref<number[]>(Array(16).fill(0))

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
function selectFilter(next: FilterId) {
  if (filter.value === next) return
  filter.value = next
  if (reducedMotion.matches) return
  void nextTick(() => {
    const container = streamEl.value
    if (!container) return
    ;[...container.children].forEach((el, index) => {
      el.animate(
        [
          { opacity: 0, transform: 'translateX(-24px) scale(0.99)' },
          { opacity: 1, transform: 'translateX(0) scale(1)' },
        ],
        {
          duration: 290,
          delay: 20 + Math.min(index, 6) * 32,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'backwards',
        },
      )
    })
  })
}

const glyphs: Record<string, string> = {
  download: iconPaths.download,
  'pause-task': iconPaths.pause,
  'resume-task': iconPaths.resume,
  'cancel-task': iconPaths.close,
  retry: iconPaths.refresh,
  warning: iconPaths.warning,
}

const isAttention = (item: Task) =>
  Boolean(item.packReview || item.packOptions || (item.status === 'failed' && !item.dismissed))
const isFinished = (item: Task) =>
  item.status === 'done' || item.status === 'cancelled' || (item.status === 'failed' && Boolean(item.dismissed))

const ordered = computed(() => {
  const running: Task[] = []
  const priority: Task[] = []
  const waiting: Task[] = []
  const paused: Task[] = []
  const attention: Task[] = []
  const finished: Task[] = []
  for (const item of props.jobs) {
    if (isAttention(item)) attention.push(item)
    else if (item.status === 'queued') (item.priority ? priority : waiting).push(item)
    else if (item.status === 'paused') paused.push(item)
    else if (taskActive(item)) running.push(item)
    else finished.push(item)
  }
  return [...running, ...priority.reverse(), ...waiting.reverse(), ...paused, ...attention, ...finished]
})

const activeList = computed(() => ordered.value.filter((item) => taskActive(item) && !isAttention(item)))
const attentionList = computed(() => ordered.value.filter(isAttention))
const doneList = computed(() => ordered.value.filter(isFinished))
const doneOnlyCount = computed(() => props.jobs.filter((item) => item.status === 'done').length)
const clearableCount = computed(() =>
  props.jobs.filter((item) => !taskActive(item) && !(item.status === 'failed' && !item.dismissed)).length,
)

const visible = computed(() => {
  if (filter.value === 'active') return activeList.value
  if (filter.value === 'attention') return attentionList.value
  if (filter.value === 'done') return doneList.value
  return ordered.value
})

const navItems = computed<{ id: FilterId; label: string; count: number; warn?: boolean }[]>(() => [
  { id: 'all', label: '全部任务', count: ordered.value.length },
  { id: 'active', label: '进行中', count: activeList.value.length },
  { id: 'attention', label: '需处理', count: attentionList.value.length, warn: attentionList.value.length > 0 },
  { id: 'done', label: '已结束', count: doneList.value.length },
])

const meterBytes = (n: number) => (n < 1024 ? n + ' B' : bytes(n))
const totalSpeed = computed(() =>
  activeList.value.reduce((sum, job) => sum + (job.status === 'running' && job.speed > 0 ? job.speed : 0), 0),
)
const totalSpeedText = computed(() => (totalSpeed.value > 0 ? meterBytes(totalSpeed.value) + '/s' : '0 KB/s'))

const totalRemaining = computed(() => {
  const secs = activeList.value
    .filter((job) => job.status === 'running' && typeof job.remaining === 'number' && job.remaining > 0)
    .map((job) => job.remaining as number)
  if (!secs.length) return ''
  const max = Math.ceil(Math.max(...secs))
  if (max < 60) return `剩余约 ${max} 秒`
  const min = Math.floor(max / 60)
  const rem = max % 60
  return rem ? `剩余约 ${min} 分 ${rem} 秒` : `剩余约 ${min} 分钟`
})

const telemetrySub = computed(() => {
  if (totalRemaining.value) return totalRemaining.value
  if (props.paused && activeList.value.length) return '已全局暂停'
  if (activeList.value.length) return `${activeList.value.length} 项任务下载中`
  if (attentionList.value.length) return `${attentionList.value.length} 项等待处理`
  return doneOnlyCount.value ? `累计完成 ${doneOnlyCount.value} 项` : '队列空闲'
})

const sparkPaths = computed(() => {
  const w = 176
  const h = 34
  const data = speedSamples.value
  const peak = Math.max(1024 * 1024, ...data)
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * w
    const y = h - 3 - (v / peak) * (h - 7)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const line = pts.map((p, i) => (i === 0 ? 'M' : 'L') + p).join(' ')
  const area = `${line} L${w},${h} L0,${h} Z`
  return { line, area }
})

let sampleTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  speedSamples.value = [...speedSamples.value.slice(1), totalSpeed.value]
  sampleTimer = setInterval(() => {
    speedSamples.value = [...speedSamples.value.slice(1), totalSpeed.value]
  }, 1000)
})
onUnmounted(() => clearInterval(sampleTimer))

const jobIds = computed(() => props.jobs.map((job) => job.id).join(' '))
watch(
  jobIds,
  (ids) => {
    const current = new Set(ids.split(' ').filter(Boolean))
    for (const id of icons.keys()) if (!current.has(id)) icons.delete(id)
    for (const id of current) {
      if (icons.has(id)) continue
      icons.set(id, '')
      void window.launcher
        .call('taskArtwork', { id })
        .then((image) => {
          if (icons.has(id)) icons.set(id, image)
        })
        .catch(() => {})
    }
  },
  { immediate: true },
)

const title = (item: Task) => item.pack?.name || item.name
const iconActions = (item: Task) => taskActions(item).filter((action) => action.name in glyphs)
const followups = (item: Task) => taskActions(item).filter((action) => !(action.name in glyphs))
const progressPct = (item: Task) =>
  typeof item.progress === 'number' && Number.isFinite(item.progress)
    ? Math.max(0, Math.min(100, Math.round(item.progress)))
    : null
const isIndeterminate = (item: Task) => item.status === 'running' && progressPct(item) === null
const transferText = (item: Task) => {
  const size =
    item.transfer &&
    (item.transfer.total
      ? `${meterBytes(item.transfer.bytes)} / ${meterBytes(item.transfer.total)}`
      : meterBytes(item.transfer.bytes))
  const spd = item.status === 'running' && item.speed > 0 ? meterBytes(item.speed) + '/s' : ''
  return [size, spd].filter(Boolean).join(' · ')
}
const subtitle = (item: Task) => {
  if (item.packOptions) return '等待选择可选文件'
  if (item.packReview) return '等待确认整合包更新变更'
  return item.detail || taskLabel(item)
}
</script>

<template>
  <div class="tasks-page">
    <header class="tasks-heading">
      <div class="tasks-heading-left">
        <button class="back-button" type="button" :data-route="props.back || 'home'" aria-label="返回" title="返回">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
            <path d="M20 12 H5 M11 6 L5 12 L11 18" />
          </svg>
        </button>
        <h1>下载任务</h1>
        <span v-if="activeList.length" class="tasks-status-pill">{{ activeList.length }} 项进行中</span>
        <span v-else-if="attentionList.length" class="tasks-status-pill is-warn">{{ attentionList.length }} 项需处理</span>
      </div>
      <div class="tasks-heading-actions">
        <button v-if="activeList.length || paused" type="button" class="tasks-toolbar-btn" data-action="pause">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path v-if="paused" :d="glyphs['resume-task']" />
            <path v-else :d="glyphs['pause-task']" />
          </svg>
          <span>{{ paused ? '继续全部' : '暂停全部' }}</span>
        </button>
        <button v-if="clearableCount" type="button" class="tasks-toolbar-btn is-muted" data-action="clear-finished-tasks">
          <span>清理历史</span>
        </button>
      </div>
    </header>

    <div class="tasks-layout">
      <aside class="tasks-sidebar" aria-label="任务筛选与实时速率">
        <nav class="card tasks-nav">
          <button v-for="item in navItems" :key="item.id" type="button" class="tasks-nav-item"
            :class="{ 'is-active': filter === item.id, 'is-warn': item.warn && filter !== item.id }"
            :aria-pressed="filter === item.id" @click="selectFilter(item.id)">
            <span>{{ item.label }}</span>
            <span class="tasks-nav-count">{{ item.count }}</span>
          </button>
        </nav>

        <section class="card tasks-telemetry" aria-label="实时下载速率">
          <div class="tasks-telemetry-label">实时总速率</div>
          <div class="tasks-telemetry-speed" :class="{ 'is-live': totalSpeed > 0 }">
            {{ totalSpeedText }}
          </div>
          <svg class="tasks-sparkline" :class="{ 'is-live': totalSpeed > 0 }" viewBox="0 0 176 34" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="tasks-spark-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="currentColor" stop-opacity="0.26" />
                <stop offset="100%" stop-color="currentColor" stop-opacity="0" />
              </linearGradient>
            </defs>
            <path :d="sparkPaths.area" fill="url(#tasks-spark-fill)" />
            <path :d="sparkPaths.line" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <div class="tasks-telemetry-sub">{{ telemetrySub }}</div>
        </section>
      </aside>

      <div ref="streamEl" id="task-list" class="tasks-stream">
        <article v-for="item of visible" :key="item.id" class="dt-card"
          :data-task-id="item.id" :data-task-state="item.status"
          :class="{ 'is-failed': item.status === 'failed', 'is-done': item.status === 'done' }">
          <div class="dt-card-main">
            <div class="dt-card-icon">
              <img v-if="icons.get(item.id)" :src="icons.get(item.id)" alt="" draggable="false">
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path v-if="item.pack" d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm-8 4.5 8 4.5 8-4.5M12 21v-9M8 5.3l8 4.5" />
                <path v-else :d="glyphs.download" />
              </svg>
            </div>

            <div class="dt-card-text">
              <div class="dt-card-title-row">
                <strong v-if="item.status === 'failed'" class="dt-card-name" :title="title(item)">{{ title(item) }}</strong>
                <button v-else type="button" class="dt-card-name" :title="title(item)"
                  data-action="show-task-details" :data-id="item.id">{{ title(item) }}</button>
                <span class="dt-status-badge" :data-status="item.status" :class="{ 'is-priority': item.priority }">
                  {{ taskLabel(item) }}
                </span>
              </div>
              <p class="dt-card-detail" :class="item.status === 'failed' ? 'notice-error' : 'muted'"
                data-task-detail :title="subtitle(item)">{{ subtitle(item) }}</p>
            </div>

            <div class="dt-card-controls">
              <button v-for="action in iconActions(item)" :key="action.name" type="button" class="dt-icon-btn"
                :class="{ 'is-danger': action.name === 'cancel-task' }"
                :data-action="action.name" :data-id="item.id" :disabled="action.disabled"
                :aria-label="action.label + ' ' + title(item)" :title="action.label">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyphs[action.name]" /></svg>
              </button>
              <button v-if="(item.status === 'failed' || item.status === 'cancelled') && !item.missingFiles?.length" type="button" class="dt-icon-btn"
                data-action="retry" :data-id="item.id" :aria-label="'重试 ' + title(item)" title="重新下载">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyphs.retry" /></svg>
              </button>
              <button v-if="!taskActive(item)" type="button" class="dt-icon-btn is-danger"
                data-action="remove-task" :data-id="item.id" :aria-label="'清除记录 ' + title(item)" title="清除记录">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyphs['cancel-task']" /></svg>
              </button>
            </div>
          </div>

          <template v-if="taskActive(item)">
            <div class="ht-bar dt-bar" role="progressbar" :aria-label="title(item) + '进度'"
              :aria-valuenow="progressPct(item) ?? undefined" aria-valuemin="0" aria-valuemax="100">
              <div class="ht-bar-fill"
                :class="{ 'is-indeterminate': isIndeterminate(item), 'is-paused': item.status === 'paused' }"
                :style="isIndeterminate(item) ? undefined : { width: (progressPct(item) ?? 0) + '%' }">
              </div>
            </div>
            <div class="dt-card-meta">
              <span class="dt-card-transfer muted">{{ transferText(item) || (item.status === 'paused' ? '已暂停' : item.status === 'queued' ? '排队等待中' : '正在准备…') }}</span>
              <span class="dt-card-pct" :class="{ 'is-paused': item.status === 'paused' }">
                {{ progressPct(item) !== null ? progressPct(item) + '%' : '' }}
              </span>
            </div>
          </template>

          <div v-if="item.pack || item.status === 'failed' || followups(item).length" class="dt-card-followups">
            <button v-if="item.pack" type="button" class="secondary" data-action="show-pack-installation" :data-id="item.id">
              查看安装进度
            </button>
            <button v-if="item.status === 'failed'" type="button" class="secondary" data-action="show-task-details" :data-id="item.id">
              查看详情
            </button>
            <button v-for="action in followups(item)" :key="action.name" type="button" :class="action.style"
              :data-action="action.name" :data-id="item.id" :disabled="action.disabled">
              {{ action.label }}
            </button>
          </div>
        </article>

        <section v-if="!visible.length" class="card dt-empty">
          <span class="dt-empty-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14" /></svg>
          </span>
          <strong>{{ ordered.length ? '当前分类暂无任务' : '还没有下载任务' }}</strong>
          <p class="muted">{{ ordered.length ? '切换到其他分类查看进行中或历史任务' : '前往下载页选择 Mod、整合包、光影或游戏版本即可开始下载' }}</p>
          <button v-if="!ordered.length" type="button" class="primary" data-route="download-auto">前往下载</button>
          <button v-else type="button" class="secondary" @click="selectFilter('all')">查看全部任务</button>
        </section>
      </div>
    </div>
  </div>
</template>
