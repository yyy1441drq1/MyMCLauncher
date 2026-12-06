<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { UpdateInfo } from './launcher-types'
import { bytes } from './tasks'

const props = defineProps<{ info?: UpdateInfo | null }>()

const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const open = ref(false)
const justReady = ref(false)
let readyTimer: ReturnType<typeof setTimeout> | undefined

const status = computed(() => props.info?.status || 'idle')
const version = computed(() => props.info?.version || '')
const canAutoInstall = computed(() => props.info?.canAutoInstall !== false)
const visible = computed(() =>
  Boolean(version.value) &&
  (status.value === 'available' ||
    status.value === 'downloading' ||
    status.value === 'downloaded' ||
    (status.value === 'error' && Boolean(props.info?.available))),
)
const progress = computed(() => Math.max(0, Math.min(100, Math.round(props.info?.progress ?? 0))))
const speedText = computed(() => (props.info?.bytesPerSecond ? `${bytes(props.info.bytesPerSecond)}/s` : ''))
const sourceLabel = computed(() => props.info?.activeSource || 'GitHub Releases')

const pillLabel = computed(() => {
  if (status.value === 'downloading') return '更新中'
  if (status.value === 'downloaded') return '立即重启'
  if (status.value === 'error') return '重试更新'
  return '新版本'
})

const pillAction = computed(() => {
  if (status.value === 'downloaded') return 'update-install'
  if (status.value === 'available' || status.value === 'error') {
    return canAutoInstall.value ? 'update-download' : 'external'
  }
  return undefined
})

const pillActionKey = computed(() =>
  pillAction.value === 'external' ? 'update' : undefined,
)

const pillTitle = computed(() => {
  if (status.value === 'downloading') {
    return `正在下载 v${version.value}（${progress.value}%${speedText.value ? ' · ' + speedText.value : ''}），点击查看进度`
  }
  if (status.value === 'downloaded') return `v${version.value} 已下载完成，点击立即重启安装`
  if (status.value === 'error') return `下载失败，点击重试更新 v${version.value}`
  return canAutoInstall.value
    ? `发现新版本 v${version.value}，点击立即更新`
    : `发现新版本 v${version.value}，点击前往下载`
})

watch(status, (next, prev) => {
  if (next !== 'downloading') hide()
  if (next === 'downloaded' && prev === 'downloading') {
    clearTimeout(readyTimer)
    justReady.value = true
    readyTimer = setTimeout(() => { justReady.value = false }, 1100)
  } else if (next !== 'downloaded') {
    clearTimeout(readyTimer)
    justReady.value = false
  }
})

watch(visible, (shown) => {
  if (!shown) hide()
})

function onToggle(event: ToggleEvent) {
  open.value = event.newState === 'open'
}

function placePanel() {
  if (!panel.value || !trigger.value) return
  const anchor = trigger.value.getBoundingClientRect()
  const viewport = document.documentElement.clientWidth
  const width = Math.min(316, viewport - 24)
  const left = Math.max(12, Math.min(anchor.left, viewport - 12 - width))
  panel.value.style.setProperty('--upd-popover-width', width + 'px')
  panel.value.style.setProperty('--upd-popover-left', left + 'px')
  panel.value.style.setProperty('--upd-popover-top', anchor.bottom + 10 + 'px')
}

function hide() {
  if (panel.value?.matches(':popover-open')) panel.value.hidePopover()
}

const onResize = () => { if (open.value) placePanel() }
onMounted(() => window.addEventListener('resize', onResize))
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  clearTimeout(readyTimer)
})
</script>

<template>
  <Transition name="header-upd-enter">
    <div v-if="visible" class="header-update-wrap">
      <button
        ref="trigger"
        type="button"
        class="header-update-pill"
        :class="{ 'is-open': open, 'is-just-ready': justReady }"
        :data-state="status === 'error' ? 'available' : status"
        :data-action="pillAction"
        :data-key="pillActionKey"
        :popovertarget="status === 'downloading' ? 'header-update-panel' : undefined"
        :aria-controls="status === 'downloading' ? 'header-update-panel' : undefined"
        :aria-expanded="status === 'downloading' ? open : undefined"
        :aria-label="pillTitle"
        :title="pillTitle"
      >
        <span class="header-upd-sq" aria-hidden="true"></span>
        <span class="header-upd-label">{{ pillLabel }}</span>
        <span class="header-upd-track-collapse" :class="{ 'is-shown': status === 'downloading' }" aria-hidden="true">
          <span class="header-upd-track">
            <span class="header-upd-track-fill" :style="{ width: progress + '%' }"></span>
          </span>
        </span>
        <span class="header-upd-ver">{{ status === 'downloading' ? progress + '%' : 'v' + version }}</span>
      </button>

      <section
        ref="panel"
        id="header-update-panel"
        class="header-update-panel"
        popover="auto"
        aria-labelledby="header-update-title"
        @beforetoggle="$event.newState === 'open' && placePanel()"
        @toggle="onToggle"
      >
        <header class="header-upd-pop-head">
          <div class="header-upd-pop-title-group">
            <h2 id="header-update-title">正在下载更新</h2>
          </div>
          <span class="header-upd-pop-badge">v{{ version }}</span>
        </header>

        <div class="header-upd-pop-body">
          <div class="header-upd-pop-bar" aria-hidden="true">
            <span class="header-upd-pop-bar-fill" :style="{ width: progress + '%' }"></span>
          </div>
          <div class="header-upd-pop-meta">
            <span>{{ sourceLabel }}</span>
            <span class="header-upd-pop-nums">
              {{ progress + '%' + (speedText ? ' · ' + speedText : '') }}
            </span>
          </div>
        </div>

        <footer class="header-upd-pop-actions">
          <span class="header-upd-pop-hint">后台下载中，完成后点击右上角立即重启</span>
          <button type="button" class="secondary header-upd-pop-sec" @click="hide">收起</button>
        </footer>
      </section>
    </div>
  </Transition>
</template>
