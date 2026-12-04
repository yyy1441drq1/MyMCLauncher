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
const visible = computed(() =>
  Boolean(version.value) &&
  (status.value === 'available' || status.value === 'downloading' || status.value === 'downloaded'),
)
const progress = computed(() => Math.max(0, Math.min(100, Math.round(props.info?.progress ?? 0))))
const speedText = computed(() => (props.info?.bytesPerSecond ? `${bytes(props.info.bytesPerSecond)}/s` : ''))
const sourceLabel = computed(() => props.info?.activeSource || 'GitHub Releases')
const releaseDate = computed(() => (props.info?.releaseDate ? props.info.releaseDate.slice(0, 10) : ''))
const noteLines = computed(() => {
  const raw = props.info?.releaseNotes?.trim()
  if (!raw) return []
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s*/, '').replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean)
})

const pillLabel = computed(() => {
  if (status.value === 'downloading') return '更新中'
  if (status.value === 'downloaded') return '重启更新'
  return '新版本'
})

const pillAriaLabel = computed(() => {
  if (status.value === 'downloading') return `正在下载更新 v${version.value}，已完成 ${progress.value}%`
  if (status.value === 'downloaded') return `更新 v${version.value} 已就绪，点击重启安装`
  return `发现新版本 v${version.value}，点击查看更新`
})

watch(status, (next, prev) => {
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
        :data-state="status"
        popovertarget="header-update-panel"
        aria-controls="header-update-panel"
        :aria-expanded="open"
        :aria-label="pillAriaLabel"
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
            <h2 id="header-update-title">
              {{ status === 'downloaded' ? '更新已就绪' : status === 'downloading' ? '正在下载更新' : '发现新版本' }}
            </h2>
            <span v-if="status === 'available' && releaseDate" class="header-upd-pop-date">{{ releaseDate }}</span>
          </div>
          <span class="header-upd-pop-badge" :class="{ 'is-ready': status === 'downloaded' }">
            {{ status === 'downloaded' ? 'SHA-256 已校验' : 'v' + version }}
          </span>
        </header>

        <div v-if="status === 'available'" class="header-upd-pop-body">
          <div v-if="noteLines.length" class="header-upd-pop-notes">
            <p v-for="(line, idx) in noteLines" :key="idx">{{ line }}</p>
          </div>
          <p v-else class="header-upd-pop-desc">
            {{ info?.canAutoInstall ? '应用内下载校验后自动替换当前 EXE 并重启，保留全部本地数据。' : '可前往发布页下载最新单文件版本。' }}
          </p>
        </div>

        <div v-else class="header-upd-pop-body">
          <div class="header-upd-pop-bar" :class="{ 'is-done': status === 'downloaded' }" aria-hidden="true">
            <span class="header-upd-pop-bar-fill" :style="{ width: (status === 'downloaded' ? 100 : progress) + '%' }"></span>
          </div>
          <div class="header-upd-pop-meta">
            <span>{{ status === 'downloaded' ? '重启即可自动替换当前文件并打开新版' : sourceLabel }}</span>
            <span class="header-upd-pop-nums">
              {{ status === 'downloaded' ? '100%' : progress + '%' + (speedText ? ' · ' + speedText : '') }}
            </span>
          </div>
        </div>

        <footer class="header-upd-pop-actions">
          <template v-if="status === 'available'">
            <button
              v-if="info?.canAutoInstall"
              type="button"
              class="primary header-upd-pop-pri"
              data-action="update-download"
            >立即更新</button>
            <button
              v-else
              type="button"
              class="primary header-upd-pop-pri"
              data-action="external"
              data-key="update"
              @click="hide"
            >前往下载</button>
            <button type="button" class="secondary header-upd-pop-sec" @click="hide">稍后</button>
          </template>
          <template v-else-if="status === 'downloading'">
            <span class="header-upd-pop-hint">后台下载中，可继续正常使用</span>
            <button type="button" class="secondary header-upd-pop-sec" @click="hide">收起</button>
          </template>
          <template v-else>
            <button
              type="button"
              class="primary header-upd-pop-pri"
              data-action="update-install"
            >立即重启更新</button>
            <button type="button" class="secondary header-upd-pop-sec" @click="hide">稍后</button>
          </template>
        </footer>
      </section>
    </div>
  </Transition>
</template>
