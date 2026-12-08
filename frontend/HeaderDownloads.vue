<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowReactive, watch } from 'vue'
import { bytes, taskActions, taskActive, taskLabel } from './tasks'
import { iconPaths } from './icons'
import type { Task } from './tasks'

const props = defineProps<{ jobs: Task[]; paused: boolean }>()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const open = ref(false)
const icons = shallowReactive(new Map<string, string>())
const glyphs: Record<string, string> = {
  download: iconPaths.download,
  'pause-task': iconPaths.pause,
  'resume-task': iconPaths.resume,
  'cancel-task': iconPaths.close,
  warning: iconPaths.warning,
  arrow: iconPaths.chevronRight,
  retry: iconPaths.refresh,
}

const attention = (job: Task) => Boolean(job.packReview || job.packOptions || (job.status === 'failed' && !job.dismissed))
const active = computed(() => props.jobs.filter((job) => taskActive(job) && !attention(job)))
const needsAttention = computed(() => props.jobs.filter(attention))
const groups = computed(() => [
  { id: 'active', title: '进行中', jobs: active.value },
  { id: 'attention', title: '需要处理', jobs: needsAttention.value },
].filter((group) => group.jobs.length))
const featuredId = ref('')
watch(active, (jobs) => {
  if (jobs.some((job) => job.id === featuredId.value)) return
  featuredId.value = (jobs.find((job) => job.status === 'running') ||
    jobs.find((job) => job.priority) || jobs[0])?.id || ''
}, { immediate: true })
const featured = computed(() => active.value.find((job) => job.id === featuredId.value))
const featuredPaused = computed(() => featured.value?.status === 'paused')
const featuredTitle = ref('')
const activeCount = computed(() => active.value.length)
const attentionCount = computed(() => needsAttention.value.length)
const title = (job: Task) => job.pack?.name || job.name
watch(featured, (job) => { if (job) featuredTitle.value = title(job) }, { immediate: true })

const justCompleted = ref(false)
let doneTimer: ReturnType<typeof setTimeout> | undefined
watch(activeCount, (next, prev) => {
  if (next > 0) {
    clearTimeout(doneTimer)
    justCompleted.value = false
    return
  }
  if ((prev ?? 0) > 0 && attentionCount.value === 0 && props.jobs.some((job) => job.status === 'done')) {
    clearTimeout(doneTimer)
    justCompleted.value = true
    doneTimer = setTimeout(() => { justCompleted.value = false }, 1600)
  }
})
watch(attentionCount, (next) => {
  if (next > 0) {
    clearTimeout(doneTimer)
    justCompleted.value = false
  }
})

const doneCount = computed(() => props.jobs.filter((job) => job.status === 'done').length)
const tileState = computed<'running' | 'paused' | 'done' | 'attention' | 'idle'>(() => {
  if (featured.value) return featuredPaused.value ? 'paused' : 'running'
  if (justCompleted.value) return 'done'
  if (attentionCount.value > 0) return 'attention'
  return 'idle'
})
const ringProgress = computed<number | null>(() => {
  if (tileState.value === 'done' || tileState.value === 'attention') return 100
  if (!featured.value) return 0
  return typeof featured.value.progress === 'number' && Number.isFinite(featured.value.progress)
    ? Math.max(0, Math.min(100, featured.value.progress))
    : null
})
const ringIndeterminate = computed(() => tileState.value === 'running' && ringProgress.value === null)
const ringDashOffset = computed(() => ringIndeterminate.value ? 72 : 100 - (ringProgress.value ?? 0))
const pillLabel = computed(() => {
  if (tileState.value === 'done') return '完成'
  if (tileState.value === 'attention') return attentionCount.value + ' 项'
  if (featured.value) {
    if (ringProgress.value !== null) return Math.round(ringProgress.value) + '%'
    if (activeCount.value > 1) return activeCount.value + ' 项'
  }
  return ''
})
const hoverInfo = computed(() => {
  if (featured.value) {
    const pct = ringProgress.value !== null ? Math.round(ringProgress.value) + '%' : ''
    if (featuredPaused.value) return ['已暂停', pct].filter(Boolean).join(' · ')
    return [pct || (activeCount.value + ' 项'), totalSpeedLabel.value || '下载中'].filter(Boolean).join(' · ')
  }
  if (tileState.value === 'done') return '下载完成'
  if (attentionCount.value) return attentionCount.value + ' 项需处理'
  if (doneCount.value) return '下载 · ' + doneCount.value + ' 项记录'
  return '下载 · 空闲'
})
const hovering = ref(false)
const expandedPillText = computed(() => (hovering.value || open.value ? hoverInfo.value : pillLabel.value))
const taskIds = computed(() => groups.value.flatMap((group) => group.jobs.map((job) => job.id)).join(' '))

watch([open, taskIds], ([visible, ids]) => {
  if (!visible) return
  const current = new Set(ids.split(' ').filter(Boolean))
  for (const id of icons.keys()) if (!current.has(id)) icons.delete(id)
  for (const id of current) {
    if (icons.has(id)) continue
    icons.set(id, '')
    void window.launcher.call('taskArtwork', { id }).then((image) => {
      if (icons.has(id)) icons.set(id, image)
    }).catch(() => {})
  }
})

function onToggle(event: ToggleEvent) {
  open.value = event.newState === 'open'
}

function placePanel() {
  if (!panel.value || !trigger.value) return
  const anchor = trigger.value.getBoundingClientRect()
  const viewport = document.documentElement.clientWidth
  const width = Math.min(324, viewport - 24)
  // Align right edge cleanly under the right edge of the download button
  const left = Math.max(12, Math.min(anchor.right - width, viewport - 12 - width))
  panel.value.style.setProperty('--task-popover-width', width + 'px')
  panel.value.style.setProperty('--task-popover-left', left + 'px')
  panel.value.style.setProperty('--task-popover-top', anchor.bottom + 10 + 'px')
}

const onResize = () => { if (open.value) placePanel() }
onMounted(() => window.addEventListener('resize', onResize))
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  clearTimeout(doneTimer)
})

function hide() {
  if (panel.value?.matches(':popover-open')) panel.value.hidePopover()
}

const iconActions = (job: Task) => taskActions(job).filter((action) => action.name in glyphs)
const followups = (job: Task) => taskActions(job).filter((action) => !(action.name in glyphs))
const status = (job: Task) => job.packOptions ? '等待选择可选文件'
  : (job.status === 'running' || job.status === 'failed') && job.detail ? job.detail : taskLabel(job)
const meterBytes = (n: number) => n < 1024 ? n + ' B' : bytes(n)
const transferLabel = ({ transfer, speed }: Task) => {
  const size = transfer && (transfer.total
    ? meterBytes(transfer.bytes) + ' / ' + meterBytes(transfer.total) : meterBytes(transfer.bytes))
  return [size, speed > 0 ? meterBytes(speed) + '/s' : ''].filter(Boolean).join(' · ')
}
const totalSpeed = computed(() =>
  active.value.reduce((sum, job) => sum + (job.status === 'running' && job.speed > 0 ? job.speed : 0), 0),
)
const totalSpeedLabel = computed(() => (totalSpeed.value > 0 ? meterBytes(totalSpeed.value) + '/s' : ''))
const jobProgressPct = (job: Task) =>
  typeof job.progress === 'number' && Number.isFinite(job.progress)
    ? Math.max(0, Math.min(100, Math.round(job.progress)))
    : null
const jobIndeterminate = (job: Task) => job.status === 'running' && jobProgressPct(job) === null
</script>

<template>
  <div class="header-download-pill" :data-state="tileState"
    :class="{ 'has-download': Boolean(featured), 'has-label': Boolean(expandedPillText), 'is-expanded': hovering || open }">
    <button ref="trigger" type="button" class="header-download-trigger header-dl-ring-btn"
      popovertarget="header-download-panel" aria-controls="header-download-panel" :aria-expanded="open"
      :aria-label="'下载任务' + (activeCount ? '，' + activeCount + ' 个进行中' : '') + (attentionCount ? '，' + attentionCount + ' 个需要处理' : '')"
      @pointerenter="hovering = true" @pointerleave="hovering = false"
      @focus="hovering = true" @blur="hovering = false">
      <span class="header-dl-ring-wrap" aria-hidden="true">
        <svg class="header-dl-ring-svg" :class="{ 'is-indeterminate': ringIndeterminate }" viewBox="0 0 28 28">
          <circle class="header-dl-ring-track" cx="14" cy="14" r="12" pathLength="100" />
          <circle class="header-dl-ring-arc" cx="14" cy="14" r="12" pathLength="100"
            stroke-dasharray="100" :stroke-dashoffset="ringDashOffset" />
        </svg>
        <span class="header-dl-icon-stage">
          <svg class="header-dl-glyph is-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter">
            <path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14" />
          </svg>
          <svg class="header-dl-glyph is-running" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter">
            <g class="header-dl-arrow-stem"><path d="M12 3.5v11.5m0 0-4-4m4 4 4-4" /></g>
            <path d="M5 19.5h14" opacity="0.85" />
          </svg>
          <svg class="header-dl-glyph is-paused" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square">
            <path d="M9 5.5v13M15 5.5v13" />
          </svg>
          <svg class="header-dl-glyph is-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter">
            <path class="header-dl-check-path" d="M5 12.5 10 17.5 19 7" />
          </svg>
          <svg class="header-dl-glyph is-attention" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter">
            <path d="M12 6.5v7M12 17.2v.6" />
          </svg>
        </span>
      </span>
      <span class="header-dl-pct-collapse">
        <span class="header-dl-pct">{{ expandedPillText }}</span>
      </span>
      <span v-if="attentionCount && activeCount" class="header-dl-warn-dot" aria-hidden="true"></span>
    </button>
  </div>
  <section ref="panel" id="header-download-panel" class="header-download-panel" popover="auto"
    aria-labelledby="header-download-title" @beforetoggle="$event.newState === 'open' && placePanel()" @toggle="onToggle">
    <header class="header-task-heading">
      <div class="header-task-heading-left">
        <h2 id="header-download-title">下载任务</h2>
        <span v-if="activeCount" class="header-task-pill">{{ activeCount }} 项进行中</span>
        <span v-else-if="attentionCount" class="header-task-pill is-warn">{{ attentionCount }} 项需处理</span>
      </div>
      <div class="header-task-heading-right">
        <span v-if="totalSpeedLabel" class="header-task-speed">{{ totalSpeedLabel }}</span>
        <button v-if="paused || activeCount" type="button" class="header-task-bulk-btn" data-action="pause">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path v-if="paused" :d="glyphs['resume-task']" />
            <path v-else :d="glyphs['pause-task']" />
          </svg>
          <span>{{ paused ? '继续全部' : '暂停全部' }}</span>
        </button>
      </div>
    </header>
    <div class="header-task-scroll">
      <div v-if="!groups.length" class="header-task-empty">
        <span class="header-task-empty-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14" /></svg>
        </span>
        <strong>暂无下载任务</strong>
        <span class="muted">下载 Mod、整合包或游戏版本时将在此显示实时进度</span>
      </div>
      <section v-for="group in groups" :key="group.id" class="header-task-group" :data-group="group.id">
        <div class="header-task-group-head">
          <span>{{ group.title }}</span>
          <span class="header-task-group-num">{{ group.jobs.length }}</span>
        </div>
        <div class="header-task-rows">
          <article v-for="job in group.jobs" :key="job.id" class="header-task" :data-task-state="job.status">
            <div class="header-task-main">
              <div class="header-task-icon">
                <img v-if="icons.get(job.id)" :src="icons.get(job.id)" alt="" draggable="false">
                <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                  <path v-if="job.pack" d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm-8 4.5 8 4.5 8-4.5M12 21v-9M8 5.3l8 4.5"/>
                  <path v-else :d="glyphs.download"/>
                </svg>
              </div>
              <div class="header-task-text">
                <strong v-if="job.status === 'failed'" class="header-task-name" :title="title(job)">{{ title(job) }}</strong>
                <button v-else type="button" class="header-task-name" :title="title(job)"
                  data-action="show-task-details" :data-id="job.id" @click="hide">{{ title(job) }}</button>
                <p :class="job.status === 'failed' ? 'notice-error' : 'muted'" :title="status(job)">{{ status(job) }}</p>
              </div>
              <div class="header-task-controls">
                <button v-for="action in iconActions(job)" :key="action.name" type="button" class="header-task-icon-button"
                  :class="{ 'is-danger': action.name === 'cancel-task' }"
                  :data-action="action.name" :data-id="job.id" :disabled="action.disabled"
                  :aria-label="action.label + ' ' + title(job)" :title="action.label">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyphs[action.name]"/></svg>
                </button>
                <button v-if="job.status === 'failed'" type="button" class="header-task-icon-button is-danger"
                  data-action="dismiss-task-warning" :data-id="job.id" :aria-label="'收起失败提醒 ' + title(job)" title="收起失败提醒">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyphs['cancel-task']"/></svg>
                </button>
              </div>
            </div>
            <template v-if="group.id === 'active'">
              <div class="ht-bar" role="progressbar" :aria-label="title(job) + '进度'"
                :aria-valuenow="jobProgressPct(job) ?? undefined" aria-valuemin="0" aria-valuemax="100">
                <div class="ht-bar-fill"
                  :class="{ 'is-indeterminate': jobIndeterminate(job), 'is-paused': job.status === 'paused' }"
                  :style="jobIndeterminate(job) ? undefined : { width: (jobProgressPct(job) ?? 0) + '%' }">
                </div>
              </div>
              <div class="header-task-progress-line">
                <span class="header-task-transfer muted">{{ transferLabel(job) || (job.status === 'paused' ? '已暂停' : '正在准备…') }}</span>
                <span class="header-task-pct" :class="{ 'is-paused': job.status === 'paused' }">
                  {{ jobProgressPct(job) !== null ? jobProgressPct(job) + '%' : '' }}
                </span>
              </div>
            </template>
            <div v-if="job.status === 'failed' || followups(job).length" class="header-task-followups">
              <button v-if="job.status === 'failed'" type="button" class="secondary"
                data-action="show-task-details" :data-id="job.id" @click="hide">查看详情</button>
              <button v-if="job.status === 'failed' && !job.missingFiles?.length" type="button" class="primary" data-action="retry" :data-id="job.id">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyphs.retry"/></svg>重试
              </button>
              <button v-for="action in followups(job)" :key="action.name" type="button" :class="action.style"
                :data-action="action.name" :data-id="job.id" :disabled="action.disabled"
                @click="action.name === 'prioritize-task' ? undefined : hide()">{{ action.label }}</button>
            </div>
          </article>
        </div>
      </section>
    </div>
    <footer class="header-task-footer">
      <button type="button" class="header-task-all-btn" data-route="tasks" @click="hide()">
        <span>全部下载与历史</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="glyphs.arrow"/></svg>
      </button>
    </footer>
  </section>
</template>

