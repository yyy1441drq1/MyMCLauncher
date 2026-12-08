<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{ initialPage: string }>()
const page = ref(props.initialPage)
const ready = ref(false)
const indicator = ref<HTMLElement | null>(null)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
let observer: ResizeObserver | undefined

// Scheme 6: Volume-Preserving Liquid Gel Spring (boundary-safe)
const POS_STIFFNESS = 370
const POS_DAMPING = 28
const POS_MASS = 0.9
const WIDTH_STIFFNESS = 420
const WIDTH_DAMPING = 38
const GEL_STIFFNESS = 260
const GEL_DAMPING = 16
const MIN_SX = 0.91
const MAX_SX = 1.15
const MIN_SY = 0.87
const MAX_SY_CAP = 1.085
const WALL_FLEX_PX = 1

const spring = {
  hasPos: false,
  navWidth: 0,
  x: 0,
  targetX: 0,
  v: 0,
  w: 0,
  targetW: 0,
  vW: 0,
  gelS: 1,
  gelV: 0,
  dir: 1,
  raf: 0,
  lastTs: 0,
}

function stopSpring() {
  if (spring.raf) {
    cancelAnimationFrame(spring.raf)
    spring.raf = 0
  }
  spring.lastTs = 0
}

function getTrackBounds(nav: HTMLElement) {
  const tabEls = nav.querySelectorAll<HTMLElement>('.tab')
  const first = tabEls[0]
  const last = tabEls[tabEls.length - 1]
  if (!first || !last) {
    return { safeLeft: 0, safeRight: nav.clientWidth }
  }
  const trackMinLeft = first.offsetLeft
  const trackMaxRight = last.offsetLeft + last.offsetWidth
  const safeLeft = Math.max(2.5, trackMinLeft - WALL_FLEX_PX)
  const safeRight = Math.min(nav.clientWidth - 2.5, trackMaxRight + WALL_FLEX_PX)
  return { safeLeft, safeRight }
}

function applyIndicatorFrame(chip: HTMLElement, x: number, w: number, sx: number, sy: number) {
  chip.style.width = `${w.toFixed(2)}px`
  if (Math.abs(sx - 1) < 0.0005 && Math.abs(sy - 1) < 0.0005) {
    chip.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`
  } else {
    chip.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
  }
}

function stepSpring(ts: number) {
  const chip = indicator.value
  const nav = chip?.parentElement
  if (!chip || !nav) {
    stopSpring()
    return
  }

  if (!spring.lastTs) spring.lastTs = ts
  const dt = Math.min(0.032, Math.max(0.001, (ts - spring.lastTs) / 1000))
  spring.lastTs = ts

  const { safeLeft, safeRight } = getTrackBounds(nav)
  const subSteps = 4
  const h = dt / subSteps

  for (let i = 0; i < subSteps; i++) {
    const fX = -POS_STIFFNESS * (spring.x - spring.targetX) - POS_DAMPING * spring.v
    const aX = fX / POS_MASS
    spring.v += aX * h
    spring.x += spring.v * h

    // Soft containment in simulation so rapid edge bounces never accumulate deep past the wall
    const minSimX = safeLeft - 2.5
    const maxSimX = Math.max(minSimX, safeRight - spring.w + 2.5)
    if (spring.x < minSimX) {
      spring.x = minSimX
      if (spring.v < 0) spring.v *= -0.2
    } else if (spring.x > maxSimX) {
      spring.x = maxSimX
      if (spring.v > 0) spring.v *= -0.2
    }

    const aW = (-WIDTH_STIFFNESS * (spring.w - spring.targetW) - WIDTH_DAMPING * spring.vW) / POS_MASS
    spring.vW += aW * h
    spring.w += spring.vW * h

    // Dedicated volume-preserving jelly oscillator excited by velocity & deceleration
    const rawTargetS =
      1 +
      Math.min(0.15, Math.abs(spring.v) * 0.00011) -
      Math.max(0, -aX * spring.dir * 0.0000045)
    const clampedTargetS = Math.max(MIN_SX, Math.min(MAX_SX, rawTargetS))
    const aGel = -GEL_STIFFNESS * (spring.gelS - clampedTargetS) - GEL_DAMPING * spring.gelV
    spring.gelV += aGel * h
    spring.gelS += spring.gelV * h
  }

  const curW = Math.max(24, spring.w)
  const rawSx = Math.max(MIN_SX, Math.min(MAX_SX, spring.gelS))

  // Compute rendered horizontal span with center-origin scaleX, then clamp strictly inside [safeLeft, safeRight]
  const rawLeft = spring.x + (curW * (1 - rawSx)) / 2
  const rawRight = spring.x + (curW * (1 + rawSx)) / 2
  const clampedLeft = Math.max(safeLeft, rawLeft)
  const clampedRight = Math.min(safeRight, rawRight)
  const span = Math.max(1, clampedRight - clampedLeft)

  const renderSx = Math.max(MIN_SX, Math.min(MAX_SX, span / curW))
  const halfRenderW = (curW * renderSx) / 2
  let center = (clampedLeft + clampedRight) / 2
  const minCenter = safeLeft + halfRenderW
  const maxCenter = safeRight - halfRenderW
  if (minCenter <= maxCenter) {
    center = Math.max(minCenter, Math.min(maxCenter, center))
  }
  const renderX = center - curW / 2

  // Strict volume preservation with vertical safety margin inside nav track padding
  const padY = Math.max(2, chip.offsetTop)
  const chipH = Math.max(20, chip.offsetHeight)
  const maxDy = Math.max(0.8, padY - 2.4)
  const maxSy = Math.min(MAX_SY_CAP, 1 + (2 * maxDy) / chipH)
  const renderSy = Math.max(MIN_SY, Math.min(maxSy, 1 / renderSx))

  applyIndicatorFrame(chip, renderX, curW, renderSx, renderSy)

  const settled =
    Math.abs(spring.x - spring.targetX) < 0.08 &&
    Math.abs(spring.v) < 0.8 &&
    Math.abs(spring.w - spring.targetW) < 0.08 &&
    Math.abs(spring.vW) < 0.8 &&
    Math.abs(spring.gelS - 1) < 0.0015 &&
    Math.abs(spring.gelV) < 0.02

  if (settled) {
    spring.x = spring.targetX
    spring.v = 0
    spring.w = spring.targetW
    spring.vW = 0
    spring.gelS = 1
    spring.gelV = 0
    applyIndicatorFrame(chip, spring.x, spring.w, 1, 1)
    stopSpring()
    return
  }

  spring.raf = requestAnimationFrame(stepSpring)
}

function positionIndicator(animate = false) {
  const chip = indicator.value
  const nav = chip?.parentElement
  const tab = page.value ? nav?.querySelector<HTMLElement>(`[data-route="${CSS.escape(page.value)}"]`) : null
  if (!chip || !nav) return
  if (!tab || tab.offsetWidth <= 0) {
    stopSpring()
    spring.hasPos = false
    return
  }

  const toLeft = tab.offsetLeft
  const toWidth = tab.offsetWidth
  spring.navWidth = nav.clientWidth

  const canAnimate =
    animate &&
    !reducedMotion.matches &&
    ready.value &&
    spring.hasPos &&
    (Math.abs(toLeft - spring.x) > 0.5 || Math.abs(toWidth - spring.w) > 0.5)

  if (!canAnimate) {
    stopSpring()
    spring.hasPos = true
    spring.x = toLeft
    spring.targetX = toLeft
    spring.v = 0
    spring.w = toWidth
    spring.targetW = toWidth
    spring.vW = 0
    spring.gelS = 1
    spring.gelV = 0
    applyIndicatorFrame(chip, toLeft, toWidth, 1, 1)
  } else {
    spring.dir = toLeft >= spring.x ? 1 : -1
    spring.targetX = toLeft
    spring.targetW = toWidth
    if (!spring.raf) {
      spring.lastTs = 0
      spring.raf = requestAnimationFrame(stepSpring)
    }
  }

  if (!ready.value) {
    void chip.offsetWidth
    ready.value = true
  }
}

watch(page, () => positionIndicator(true), { flush: 'post' })
onMounted(() => {
  positionIndicator(false)
  observer = new ResizeObserver(() => {
    const chip = indicator.value
    const nav = chip?.parentElement
    if (!chip || !nav) return
    if (spring.raf && Math.abs(nav.clientWidth - spring.navWidth) < 4) {
      const tab = page.value ? nav.querySelector<HTMLElement>(`[data-route="${CSS.escape(page.value)}"]`) : null
      if (tab && tab.offsetWidth > 0) {
        spring.targetX = tab.offsetLeft
        spring.targetW = tab.offsetWidth
      }
      return
    }
    positionIndicator(false)
  })
  const parent = indicator.value?.parentElement
  if (parent) observer.observe(parent, { box: 'border-box' })
  for (const tab of parent?.querySelectorAll('.tab') ?? []) observer.observe(tab, { box: 'border-box' })
})
onUnmounted(() => {
  stopSpring()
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
          <path d="M4 7 H10 M16 7 H20 M4 17 H8 M14 17 H20"/>
          <rect x="10" y="4" width="6" height="6"/>
          <rect x="8" y="14" width="6" height="6"/>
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
          <rect x="3" y="6" width="18" height="2"/>
          <rect x="3" y="16" width="18" height="2"/>
          <rect x="9.5" y="3.5" width="7" height="7"/>
          <rect x="7.5" y="13.5" width="7" height="7"/>
        </template>
        <path v-else
          d="M8.8 3.8a3.2 3 0 0 0 6.4 0h4.5a1.5 1.5 0 0 1 1.5 1.5v4.6a1.5 1.5 0 0 1-1.5 1.5h-2.2v7.5a1.5 1.5 0 0 1-1.5 1.5H8a1.5 1.5 0 0 1-1.5-1.5v-7.5H4.3a1.5 1.5 0 0 1-1.5-1.5V5.3a1.5 1.5 0 0 1 1.5-1.5h4.5Z"/>
      </g>
    </svg><span>{{ label }}</span>
  </button>
</template>
