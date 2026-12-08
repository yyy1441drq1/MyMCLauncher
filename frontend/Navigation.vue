<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{ initialPage: string }>()
const page = ref(props.initialPage)
const ready = ref(false)
const indicator = ref<HTMLElement | null>(null)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
let observer: ResizeObserver | undefined
let activeAnims: Animation[] = []
let lastLeft: number | null = null

function cancelAnims() {
  for (const anim of activeAnims) anim.cancel()
  activeAnims = []
}

function positionIndicator(animate = false) {
  const chip = indicator.value
  const tab = page.value ? chip?.parentElement?.querySelector<HTMLElement>(`[data-route="${CSS.escape(page.value)}"]`) : null
  if (!chip) return
  if (!tab) {
    cancelAnims()
    lastLeft = null
    return
  }
  const toLeft = tab.offsetLeft
  const toWidth = tab.offsetWidth

  cancelAnims()

  const canAnimate =
    animate &&
    !reducedMotion.matches &&
    ready.value &&
    lastLeft !== null &&
    Math.abs(toLeft - lastLeft) > 1

  chip.style.width = `${toWidth}px`
  chip.style.translate = `${toLeft}px 0`

  if (canAnimate && lastLeft !== null) {
    const fromLeft = lastLeft
    const hops = Math.min(3, Math.max(1, Math.abs(toLeft - fromLeft) / Math.max(1, toWidth)))
    const shrinkX = (Math.max(0.52, 0.64 - (hops - 1) * 0.06)).toFixed(3)
    const shrinkY = (Math.max(0.84, 0.88 - (hops - 1) * 0.02)).toFixed(3)
    const duration = Math.round(330 + (hops - 1) * 35)

    const slide = chip.animate(
      [
        { translate: `${fromLeft}px 0` },
        { translate: `${toLeft}px 0` },
      ],
      { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    )
    const pulse = chip.animate(
      [
        { scale: '1 1', offset: 0, easing: 'cubic-bezier(0.2, 0, 0.4, 1)' },
        { scale: `${shrinkX} ${shrinkY}`, offset: 0.34, easing: 'cubic-bezier(0.34, 1.45, 0.64, 1)' },
        { scale: '1 1', offset: 1 },
      ],
      { duration },
    )
    activeAnims = [slide, pulse]
    slide.onfinish = () => { activeAnims = [] }
  }

  lastLeft = toLeft
  if (!ready.value) {
    void chip.offsetWidth
    ready.value = true
  }
}

watch(page, () => positionIndicator(true), { flush: 'post' })
onMounted(() => {
  positionIndicator(false)
  observer = new ResizeObserver(() => positionIndicator(false))
  for (const tab of indicator.value?.parentElement?.querySelectorAll('.tab') ?? []) observer.observe(tab, { box: 'border-box' })
})
onUnmounted(() => {
  cancelAnims()
  observer?.disconnect()
})
defineExpose({
  setPage(route: string) { page.value = route },
  reposition: () => positionIndicator(false),
})

const tabs = [
  ['home', '启动'],
  ['download-auto', '下载'],
  ['settings-launch', '设置'],
  ['skins', '皮肤'],
]
const play = 'M6 4 L20 12 L6 20 Z'
</script>

<template>
  <span class="glass-surface" aria-hidden="true">
    <span class="glass-edge"></span><span class="glass-cover"></span>
    <span class="glass-reflection screen"></span><span class="glass-reflection overlay"></span>
  </span>
  <span ref="indicator" class="nav-indicator" :class="{ ready, 'is-hidden': !page }" aria-hidden="true"></span>
  <button v-for="[route, label] of tabs" :key="route" type="button" class="tab"
    :data-route="route" :aria-current="route === page ? 'page' : undefined">
    <svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <g class="nav-icon-outline">
        <path v-if="route === 'home'" :d="play"/>
        <template v-else-if="route === 'download-auto'">
          <path d="M12 4 V14.5 M7 10 L12 15 L17 10 M4 16.5 V20 H20 V16.5"/>
        </template>
        <template v-else-if="route === 'settings-launch'">
          <path stroke-width="1.9" stroke-linecap="round" d="M3.5 8 H12.8 M18.6 8 H20.5 M3.5 16 H5.4 M11.2 16 H20.5"/>
          <circle cx="15.7" cy="8" r="2.7" stroke-width="1.9"/>
          <circle cx="8.3" cy="16" r="2.7" stroke-width="1.9"/>
        </template>
        <template v-else>
          <path
            stroke-width="1.9"
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M9 4.5a3 2.8 0 0 0 6 0h4.5a1 1 0 0 1 1 1v4.2a1 1 0 0 1-1 1H17v7.8a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1v-7.8H4.5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1H9Z"
          />
        </template>
      </g>
      <g class="nav-icon-solid">
        <path v-if="route === 'home'" :d="play"/>
        <path v-else-if="route === 'download-auto'"
          d="M10.2 3 H13.8 V9.5 H18.5 L12 16.5 L5.5 9.5 H10.2 Z M3 15.5 H5.4 V18.6 H18.6 V15.5 H21 V21 H3 Z"/>
        <template v-else-if="route === 'settings-launch'">
          <rect x="3" y="7" width="18" height="2" rx="1"/>
          <rect x="3" y="15" width="18" height="2" rx="1"/>
          <circle cx="15.7" cy="8" r="3.4"/>
          <circle cx="8.3" cy="16" r="3.4"/>
        </template>
        <path v-else
          d="M8.8 3.8a3.2 3 0 0 0 6.4 0h4.5a1.5 1.5 0 0 1 1.5 1.5v4.6a1.5 1.5 0 0 1-1.5 1.5h-2.2v7.5a1.5 1.5 0 0 1-1.5 1.5H8a1.5 1.5 0 0 1-1.5-1.5v-7.5H4.3a1.5 1.5 0 0 1-1.5-1.5V5.3a1.5 1.5 0 0 1 1.5-1.5h4.5Z"/>
      </g>
    </svg><span>{{ label }}</span>
  </button>
</template>
