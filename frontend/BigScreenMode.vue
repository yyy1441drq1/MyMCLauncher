<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { followValue } from 'motion-v'
import type {
  Account,
  Instance,
  LauncherState,
  WallpaperItem,
  WallpaperLibrary,
  WallpaperPropertyDef,
  WallpaperSettingsMap,
} from './launcher-types'
import {
  ALIGNMENT_OPTIONS,
  buildDefaultResetPayload,
  buildMediaStageStyle,
  buildWeDeltaPayload,
  buildWeSavedOverridesPayload,
  formatSliderDisplay,
  formatSliderStep,
  hexToWeColor,
  resolveBuiltinSettings,
  resolveCustomPropertyValues,
  resolveThemeAccentHex,
  visibleCustomProperties,
  weColorToHex,
  type WallpaperAlignmentKey,
} from './wallpaper-props'
import PxIcon from './PxIcon.vue'
import {
  BUILTIN_WALLPAPERS,
  BuiltinWallpaperController,
  isBuiltinCanvasWallpaper,
  type BuiltinCanvasOptions,
  type BuiltinSceneId,
} from './builtin-wallpapers'

export type BigScreenOverlay = '' | 'account' | 'instances' | 'wallpapers'

export interface BigScreenStore {
  enabled: boolean
  route: string
  accounts: Account[]
  accountId: string | null
  login: LauncherState['login']
  instances: Instance[]
  selectedId: string | null
  launching: boolean
  pauseOnGame: boolean
  library: WallpaperLibrary
  overlay: BigScreenOverlay
  artworkMap: Record<string, string>
  busyWallpaper: boolean
  globalAccent: string
  isDark: boolean
}

export interface BigScreenHandlers {
  go: (route: string) => void
  setOverlay: (next: BigScreenOverlay) => void
  selectAccount: (id: string) => void
  signInMicrosoft: () => void
  cancelMicrosoft: (id?: string) => void
  addOffline: (name: string) => Promise<void>
  selectInstance: (id: string) => void
  manageInstance: (id: string) => void
  launch: () => void
  stopGame: (id: string) => void
  selectWallpaper: (id: string) => void
  syncWe: () => Promise<void>
  importLocal: () => Promise<void>
  deleteLocal: (id: string) => Promise<void>
  ensureArtwork: (id: string) => void
  openWeStage: (
    projectPath: string,
    wallpaperId?: string,
    properties?: Record<string, unknown>,
  ) => Promise<boolean>
  snapshotWeStage: (maxWidth?: number) => Promise<string | null>
  closeWeStage: (hideOnly?: boolean) => Promise<void>
  updateWallpaperSettings: (
    id: string,
    values: Record<string, unknown>,
    opts?: { applyNative?: boolean; weProperties?: Record<string, unknown>; reset?: boolean },
  ) => Promise<void>
  pickWallpaperPropertyFile: (title?: string) => Promise<string | null>
  syncThemeAccent: () => void
}

const props = defineProps<{
  store: BigScreenStore
  handlers: BigScreenHandlers
}>()

const loaderLabels: Record<string, string> = {
  vanilla: '原版',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  optifine: 'OptiFine',
  quilt: 'Quilt',
}

const dockTabs = [
  { group: 'download-auto', label: '下载' },
  { group: 'settings-launch', label: '设置' },
  { group: 'skins', label: '皮肤' },
] as const

const videoEl = ref<HTMLVideoElement | null>(null)
const imgEl = ref<HTMLImageElement | null>(null)
const builtinCanvasEl = ref<HTMLCanvasElement | null>(null)
const freezeCanvasEl = ref<HTMLCanvasElement | null>(null)
const blurCanvasEl = ref<HTMLCanvasElement | null>(null)
const dockPillEl = ref<HTMLElement | null>(null)
const dockNavEl = ref<HTMLElement | null>(null)
const verTriggerEl = ref<HTMLElement | null>(null)
const dockIndicatorEl = ref<HTMLElement | null>(null)
const avatarVisualEl = ref<HTMLElement | null>(null)
const verArtEl = ref<HTMLElement | null>(null)
const ribbonTrackEl = ref<HTMLElement | null>(null)
const dockIndicatorReady = ref(false)
const docHidden = ref(typeof document !== 'undefined' ? document.hidden : false)

const addingOffline = ref(false)
const offlineDraft = ref('')
const offlineSubmitting = ref(false)
const offlineInputEl = ref<HTMLInputElement | null>(null)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

const activeAccount = computed(() =>
  props.store.accounts.find((a) => a.id === props.store.accountId) || props.store.accounts[0] || null,
)
const selectedInstance = computed(() =>
  props.store.instances.find((i) => i.id === props.store.selectedId) || props.store.instances[0] || null,
)
const anyRunning = computed(() => props.store.instances.some((i) => Boolean(i.running)))

const allWallpapers = computed<WallpaperItem[]>(() => {
  return [...BUILTIN_WALLPAPERS, ...props.store.library.items]
})

const activeWallpaper = computed<WallpaperItem | null>(() => {
  const sel = props.store.library.selectedId
  if (sel) {
    const matched = allWallpapers.value.find((w) => w.id === sel)
    if (matched) return matched
  }
  return allWallpapers.value[0] || null
})

const activeNavGroup = computed(() => {
  const r = props.store.route
  if (r.startsWith('download')) return 'download-auto'
  if (r.startsWith('settings')) return 'settings-launch'
  if (r === 'skins') return 'skins'
  return ''
})

const activeDockTarget = computed(() => {
  if (props.store.overlay === 'instances') return 'instances'
  return activeNavGroup.value
})

const isModalOpen = computed(() => props.store.enabled && props.store.route !== 'home')
const blurActive = computed(
  () =>
    props.store.enabled &&
    (isModalOpen.value || props.store.overlay === 'account' || props.store.overlay === 'instances'),
)
const stageMotionPaused = computed(
  () =>
    !props.store.enabled ||
    docHidden.value ||
    reducedMotion.matches ||
    blurActive.value ||
    props.store.overlay === 'wallpapers' ||
    (anyRunning.value && props.store.pauseOnGame),
)

const microsoftPending = computed(() =>
  ['starting', 'waiting', 'verifying', 'saving'].includes(props.store.login?.status ?? ''),
)
const microsoftStatusText = computed(() => {
  const s = props.store.login?.status
  if (s === 'starting') return '正在准备 Microsoft 授权…'
  if (s === 'verifying') return '正在验证游戏账号…'
  if (s === 'saving') return '正在保存账号…'
  if (s === 'waiting') return '请在系统浏览器完成 Microsoft 授权。'
  if (s === 'cancelled') return '本次授权已取消'
  return ''
})

function skinTextureFor(item: Account | null | undefined): string {
  if (!item) return ''
  if (item.type === 'offline') return 'steve.png'
  const texture = item.skin?.replace(/^http:\/\/textures\.minecraft\.net\//i, 'https://textures.minecraft.net/')
  return /^https:\/\/textures\.minecraft\.net\/texture\/[a-z0-9]+$/i.test(texture || '') ? texture! : ''
}

function fallbackArtFor(inst: Instance | null | undefined): string {
  if (!inst) return 'game-blocks/grass-block.png'
  if (inst.loader === 'fabric') return 'loaders/fabric.png'
  if (inst.loader === 'forge') return 'loaders/forge.png'
  if (inst.loader === 'neoforge') return 'loaders/neoforge.png'
  if (inst.loader === 'optifine') return 'loaders/optifine.png'
  if (inst.loader === 'quilt') return 'loaders/quilt.png'
  return 'game-blocks/grass-block.png'
}

function artworkSrcFor(inst: Instance | null | undefined): string {
  if (!inst) return 'game-blocks/grass-block.png'
  const cached = props.store.artworkMap[inst.id]
  if (cached) return cached
  return fallbackArtFor(inst)
}

function wallpaperBadge(wp: WallpaperItem): string {
  if (wp.source === 'builtin') {
    if (wp.kind === 'canvas') return '内置 · 实时动态'
    return wp.kind === 'video' ? '内置 · 4K 动态' : '内置'
  }
  if (wp.source === 'we') {
    if (wp.kind === 'video') return 'Wallpaper · 视频'
    if (wp.kind === 'scene') return 'Wallpaper · 实时场景'
    if (wp.kind === 'web') return 'Wallpaper · 实时网页'
    return 'Wallpaper'
  }
  return wp.kind === 'video' ? '本地视频' : '本地图片'
}

function isBlockFallback(inst: Instance | null | undefined): boolean {
  if (!inst) return true
  if (props.store.artworkMap[inst.id]) return false
  return inst.loader === 'vanilla'
}

// ============================================================================
// Per-Wallpaper Adjustments (Volume, Speed, Alignment, Color, Custom Props)
// ============================================================================
const activeSavedSettings = computed<WallpaperSettingsMap>(() => {
  const id = activeWallpaper.value?.id
  if (!id) return {}
  return props.store.library.settings?.[id] || {}
})

const activeBuiltin = computed(() => resolveBuiltinSettings(activeSavedSettings.value))
const activeMediaStyle = computed(() => buildMediaStageStyle(activeSavedSettings.value))
const activeCustomValues = computed(() =>
  resolveCustomPropertyValues(activeWallpaper.value, activeSavedSettings.value),
)
const activeVisibleCustomProps = computed<WallpaperPropertyDef[]>(() =>
  visibleCustomProperties(activeWallpaper.value, activeSavedSettings.value),
)
const activeHasCustomSettings = computed(() => Object.keys(activeSavedSettings.value).length > 0)
const activeThemeAccentHex = computed(() => {
  const saved = activeSavedSettings.value.themeAccent
  if (typeof saved === 'string' && /^#[0-9a-f]{6}$/i.test(saved.trim())) {
    return saved.trim().toLowerCase()
  }
  return resolveThemeAccentHex(props.store.globalAccent, props.store.isDark)
})

// Clicking an inactive card selects & expands it; clicking the active card again collapses its drawer!
const expandedWpId = ref<string>('')
const customPropsExpanded = ref<boolean>(false)

watch(
  () => activeWallpaper.value?.id || '',
  (newId) => {
    if (!newId) {
      expandedWpId.value = ''
      customPropsExpanded.value = false
      return
    }
    const wp = allWallpapers.value.find((w) => w.id === newId)
    const propCount = wp?.properties?.length || 0
    // Keep huge 30~87-property lists collapsed behind a fast 1-click toggle so switching never lags DOM!
    customPropsExpanded.value = propCount > 0 && propCount <= 10
  },
  { immediate: true },
)

function onClickWallpaperCard(wp: WallpaperItem) {
  if (activeWallpaper.value?.id === wp.id) {
    expandedWpId.value = expandedWpId.value === wp.id ? '' : wp.id
    return
  }
  expandedWpId.value = wp.id
  props.handlers.selectWallpaper(wp.id)
}

let settingsFlushTimer = 0
let pendingPatchId = ''
let pendingPatchValues: Record<string, unknown> = {}

function flushPendingWallpaperSettings() {
  if (settingsFlushTimer) {
    window.clearTimeout(settingsFlushTimer)
    settingsFlushTimer = 0
  }
  const id = pendingPatchId
  const patch = pendingPatchValues
  if (!id || !Object.keys(patch).length) return
  pendingPatchId = ''
  pendingPatchValues = {}
  const wp = allWallpapers.value.find((w) => w.id === id)
  const isNative = Boolean(wp && wp.source === 'we' && (wp.kind === 'scene' || wp.kind === 'web'))
  const merged = { ...(props.store.library.settings?.[id] || {}), ...patch }
  const wePayload = isNative ? buildWeDeltaPayload(patch, merged) : undefined
  const hasWeProps = Boolean(wePayload && Object.keys(wePayload).length > 0)
  void props.handlers.updateWallpaperSettings(id, patch, {
    applyNative: isNative && activeWallpaper.value?.id === id && hasWeProps,
    weProperties: hasWeProps ? wePayload : undefined,
  })
}

function patchWallpaperSetting(
  wp: WallpaperItem,
  patch: Record<string, unknown>,
  immediate = false,
) {
  if (pendingPatchId && pendingPatchId !== wp.id) {
    flushPendingWallpaperSettings()
  }
  pendingPatchId = wp.id
  pendingPatchValues = { ...pendingPatchValues, ...patch }

  // Mutate in-place so `bsStore.library` reference stays stable and NEVER re-triggers stage watchers!
  if (!props.store.library.settings) props.store.library.settings = {}
  props.store.library.settings[wp.id] = {
    ...(props.store.library.settings[wp.id] || {}),
    ...patch,
  }

  if (immediate) {
    flushPendingWallpaperSettings()
  } else {
    if (settingsFlushTimer) window.clearTimeout(settingsFlushTimer)
    settingsFlushTimer = window.setTimeout(flushPendingWallpaperSettings, 95)
  }
}

function applyVideoAudioNow(muted: boolean, volume: number) {
  const el = videoEl.value
  if (!el) return
  el.muted = muted
  el.volume = muted ? 0 : Math.max(0, Math.min(1, volume / 100))
  if (!muted && el.paused) {
    void el.play().catch(() => {})
  }
}

function setVolume(wp: WallpaperItem, rawVal: number) {
  const vol = Math.max(0, Math.min(100, Math.round(rawVal)))
  const muted = vol <= 0
  // Apply synchronously inside the user gesture so WebView2 autoplay policy NEVER blocks unmute!
  if (wp.kind === 'video' && activeWallpaper.value?.id === wp.id) {
    applyVideoAudioNow(muted, vol)
  }
  patchWallpaperSetting(wp, { volume: vol, muted }, false)
}

function toggleMuted(wp: WallpaperItem) {
  const cur = resolveBuiltinSettings(props.store.library.settings?.[wp.id])
  const nextMuted = !cur.muted
  const nextVol = !nextMuted && cur.volume <= 0 ? 50 : cur.volume
  if (wp.kind === 'video' && activeWallpaper.value?.id === wp.id) {
    applyVideoAudioNow(nextMuted, nextVol)
  }
  const patch: Record<string, unknown> = { muted: nextMuted }
  if (!nextMuted && cur.volume <= 0) patch.volume = 50
  patchWallpaperSetting(wp, patch, true)
}

function setAlignment(wp: WallpaperItem, key: WallpaperAlignmentKey) {
  patchWallpaperSetting(wp, { alignment: key }, true)
}

function setWallpaperThemeAccent(wp: WallpaperItem, rawHex: string) {
  const clean = rawHex.trim().toLowerCase()
  if (!/^#[0-9a-f]{6}$/.test(clean)) return
  patchWallpaperSetting(wp, { themeAccent: clean }, false)
  props.handlers.syncThemeAccent()
}

async function pickCustomFileProp(wp: WallpaperItem, prop: WallpaperPropertyDef) {
  const picked = await props.handlers.pickWallpaperPropertyFile(prop.text || '选择自定义文件')
  if (picked) {
    patchWallpaperSetting(wp, { [prop.key]: picked }, true)
  }
}

function resetWallpaperSettings(wp: WallpaperItem) {
  if (settingsFlushTimer) {
    window.clearTimeout(settingsFlushTimer)
    settingsFlushTimer = 0
  }
  pendingPatchId = ''
  pendingPatchValues = {}
  const isNative = wp.source === 'we' && (wp.kind === 'scene' || wp.kind === 'web')
  const defaults = isNative ? buildDefaultResetPayload(wp) : undefined
  void props.handlers.updateWallpaperSettings(
    wp.id,
    {},
    {
      reset: true,
      applyNative: isNative && activeWallpaper.value?.id === wp.id,
      weProperties: defaults,
    },
  )
}

function fileBasename(p: unknown): string {
  if (typeof p !== 'string' || !p.trim()) return '未选择文件'
  const clean = p.replace(/\\/g, '/')
  return clean.split('/').pop() || clean
}

function rangePctStyle(val: unknown, min: number, max: number): Record<string, string> {
  const n = Number(val)
  if (!Number.isFinite(n) || max <= min) return { '--range-pct': '0%' }
  const pct = Math.max(0, Math.min(100, ((n - min) / (max - min)) * 100))
  return { '--range-pct': `${pct.toFixed(2)}%` }
}

// ============================================================================
// Seamless 0ms Canvas-Freeze Stage (MATHEMATICALLY ZERO Black Flash on Switch!)
// Synchronously snapshots the live <video>/<img> GPU frame onto an overlay
// canvas BEFORE unmounting, holds it opaque while the next Video or Scene
// finishes decoding/rendering, then smoothly dissolves it away.
// ============================================================================
const freezeActive = ref(false)
const freezeFadingOut = ref(false)
const freezeImgSrc = ref('')
const freezeStyle = ref<Record<string, string>>({})
const blurSnapReady = ref(false)
const blurSnapVisible = ref(false)
let blurSnapWpId = ''
let blurSnapAt = 0
let blurSnapInflight = false
let blurSnapSeq = 0
let blurSnapClearTimer = 0
let blurPrewarmTimer = 0
const currentMediaReady = ref(true)
let freezeClearTimer = 0
let mediaFallbackTimer = 0

function clearMediaTimers() {
  if (freezeClearTimer) {
    window.clearTimeout(freezeClearTimer)
    freezeClearTimer = 0
  }
  if (mediaFallbackTimer) {
    window.clearTimeout(mediaFallbackTimer)
    mediaFallbackTimer = 0
  }
  if (blurSnapClearTimer) {
    window.clearTimeout(blurSnapClearTimer)
    blurSnapClearTimer = 0
  }
  if (blurPrewarmTimer) {
    window.clearTimeout(blurPrewarmTimer)
    blurPrewarmTimer = 0
  }
}

function captureCurrentFrameToFreezeCanvas(): boolean {
  const canvas = freezeCanvasEl.value
  if (!canvas) return false
  const vid = videoEl.value
  const img = imgEl.value
  const bCanvas = builtinCanvasEl.value
  let srcEl: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null = null
  let sw = 0
  let sh = 0
  if (vid && vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
    srcEl = vid
    sw = vid.videoWidth
    sh = vid.videoHeight
  } else if (bCanvas && bCanvas.width > 1 && bCanvas.height > 1) {
    srcEl = bCanvas
    sw = bCanvas.width
    sh = bCanvas.height
  } else if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
    srcEl = img
    sw = img.naturalWidth
    sh = img.naturalHeight
  }
  if (!srcEl || !sw || !sh) return false

  // Cap snapshot size to 1920px wide for instant <2ms synchronous GPU readback
  const scale = sw > 1920 ? 1920 / sw : 1
  canvas.width = Math.max(2, Math.round(sw * scale))
  canvas.height = Math.max(2, Math.round(sh * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  try {
    ctx.drawImage(srcEl, 0, 0, canvas.width, canvas.height)
    freezeImgSrc.value = ''
    freezeStyle.value = { ...activeMediaStyle.value }
    freezeActive.value = true
    freezeFadingOut.value = false
    return true
  } catch {
    return false
  }
}

function scheduleFreezeFadeOut() {
  if (!freezeActive.value) return
  freezeFadingOut.value = true
  if (freezeClearTimer) window.clearTimeout(freezeClearTimer)
  freezeClearTimer = window.setTimeout(() => {
    freezeActive.value = false
    freezeFadingOut.value = false
    freezeImgSrc.value = ''
    freezeClearTimer = 0
  }, 260)
}

function syncVideoPlayback() {
  const el = videoEl.value
  if (!el) return
  const b = activeBuiltin.value
  el.muted = b.muted
  el.volume = b.muted ? 0 : Math.max(0, Math.min(1, b.volume / 100))
  try {
    el.playbackRate = Math.max(0.1, Math.min(2, b.rate / 100))
  } catch {}
  const shouldPause = !props.store.enabled || docHidden.value || (anyRunning.value && props.store.pauseOnGame)
  if (shouldPause) {
    if (!el.paused) el.pause()
  } else if (el.paused) {
    void el.play().catch(() => {})
  }
}

function onCurrentMediaReady() {
  if (mediaFallbackTimer) {
    window.clearTimeout(mediaFallbackTimer)
    mediaFallbackTimer = 0
  }
  syncVideoPlayback()
  currentMediaReady.value = true
  // Wait 1 paint frame so the newly decoded video/img frame is definitely composited before dissolving freeze
  requestAnimationFrame(() => {
    scheduleFreezeFadeOut()
  })
  // If transitioning FROM native Scene/Web TO Video/Image, close the native WE stage ONLY
  // after the new video/image has painted its first frame cleanly on top (ZERO black flash!)
  if (!isNativeWeWallpaper.value && weStageActive) {
    const seqAtReady = weStageSeq
    window.setTimeout(() => {
      if (seqAtReady !== weStageSeq || isNativeWeWallpaper.value) return
      document.documentElement.dataset.weNative = 'false'
      if (weStageActive) {
        weStageActive = false
        void props.handlers.closeWeStage(false).catch(() => {})
      }
    }, 260)
  }
}

watch(
  [
    () => props.store.enabled,
    () => props.store.pauseOnGame,
    anyRunning,
    docHidden,
    () => activeWallpaper.value?.mediaUrl,
    activeBuiltin,
  ],
  () => {
    nextTick(() => syncVideoPlayback())
  },
)

// ============================================================================
// Native Wallpaper Engine `-playInWindow` Scene / Web Stage Sync
// Dual-stage in Rust + 0ms synchronous canvas freeze in Vue = ZERO black box!
// ============================================================================
let weStageSeq = 0
let weStageActive = false
const weStageStatus = ref<'idle' | 'loading' | 'active' | 'error'>('idle')

const isNativeWeWallpaper = computed(() => {
  const wp = activeWallpaper.value
  return Boolean(wp && wp.source === 'we' && (wp.kind === 'scene' || wp.kind === 'web'))
})

const currentDomMedia = computed<{ kind: 'video' | 'image' | 'canvas'; src: string } | null>(() => {
  const wp = activeWallpaper.value
  if (!wp || isNativeWeWallpaper.value) return null
  if (isBuiltinCanvasWallpaper(wp)) {
    return { kind: 'canvas', src: wp.id }
  }
  if (wp.kind === 'video' && wp.mediaUrl) {
    return { kind: 'video', src: wp.mediaUrl }
  }
  const src = wp.mediaUrl || wp.previewUrl
  if (src) {
    return { kind: 'image', src }
  }
  return null
})

// ============================================================================
// Built-in 60fps Generative Canvas Wallpapers Controller
// ============================================================================
let builtinCtrl: BuiltinWallpaperController | null = null

const builtinCanvasPaused = computed(
  () =>
    !props.store.enabled ||
    docHidden.value ||
    reducedMotion.matches ||
    blurActive.value ||
    (anyRunning.value && props.store.pauseOnGame),
)

const activeBuiltinCustomAccent = computed<string | null>(() => {
  const saved = activeSavedSettings.value.themeAccent
  if (typeof saved === 'string' && /^#[0-9a-f]{6}$/i.test(saved.trim())) {
    return saved.trim().toLowerCase()
  }
  return null
})

function currentBuiltinCanvasOpts(): BuiltinCanvasOptions {
  const b = activeBuiltin.value
  return {
    speed: Math.max(0.1, Math.min(2.0, b.rate / 100)),
    paused: builtinCanvasPaused.value,
    customAccentHex: activeBuiltinCustomAccent.value,
  }
}

function disposeBuiltinCtrl() {
  if (builtinCtrl) {
    builtinCtrl.dispose()
    builtinCtrl = null
  }
}

watch(
  [
    () => (currentDomMedia.value?.kind === 'canvas' ? currentDomMedia.value.src : ''),
    builtinCanvasEl,
    () => props.store.enabled,
  ],
  ([sceneId, canvasEl, enabled]) => {
    disposeBuiltinCtrl()
    if (!enabled || !sceneId || !canvasEl) return
    builtinCtrl = new BuiltinWallpaperController(
      canvasEl,
      sceneId as BuiltinSceneId,
      currentBuiltinCanvasOpts(),
      () => {
        if (currentDomMedia.value?.kind === 'canvas' && currentDomMedia.value.src === sceneId) {
          onCurrentMediaReady()
        }
      },
    )
  },
  { flush: 'post' },
)

watch(
  [builtinCanvasPaused, () => activeBuiltin.value.rate, activeBuiltinCustomAccent],
  () => {
    builtinCtrl?.updateOptions(currentBuiltinCanvasOpts())
  },
)

// CRITICAL: `flush: 'sync'` runs BEFORE Vue unmounts the old <video>/<img> so drawImage grabs the exact live frame!
watch(
  () => ({
    id: activeWallpaper.value?.id || '',
    src:
      activeWallpaper.value &&
      !(
        activeWallpaper.value.source === 'we' &&
        (activeWallpaper.value.kind === 'scene' || activeWallpaper.value.kind === 'web')
      )
        ? activeWallpaper.value.mediaUrl || activeWallpaper.value.previewUrl
        : '',
  }),
  (next, prev) => {
    if (prev && prev.id !== next.id) {
      if (prev.src) {
        clearMediaTimers()
        captureCurrentFrameToFreezeCanvas()
      }
      if (next.src) {
        currentMediaReady.value = false
        if (mediaFallbackTimer) window.clearTimeout(mediaFallbackTimer)
        mediaFallbackTimer = window.setTimeout(() => {
          onCurrentMediaReady()
        }, 700)
      } else {
        currentMediaReady.value = true
      }
    }
  },
  { flush: 'sync' },
)

// CRITICAL: Use a PRIMITIVE STRING key so Vue NEVER re-triggers `openWeStage` when
// `bsStore.library.settings` or other unrelated fields update!
const desiredNativeWeKey = computed(() => {
  if (!props.store.enabled || docHidden.value) return ''
  if (anyRunning.value && props.store.pauseOnGame) return ''
  const wp = activeWallpaper.value
  if (!wp || wp.source !== 'we') return ''
  if (wp.kind !== 'scene' && wp.kind !== 'web') return ''
  if (!wp.filePath) return ''
  return `${wp.id}\0${wp.filePath}`
})

function paintFreezeDataUrl(dataUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const canvas = freezeCanvasEl.value
      if (!canvas || !img.naturalWidth || !img.naturalHeight) {
        resolve(false)
        return
      }
      canvas.width = Math.max(2, img.naturalWidth)
      canvas.height = Math.max(2, img.naturalHeight)
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(false)
        return
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      freezeImgSrc.value = ''
      freezeStyle.value = { objectFit: 'cover', objectPosition: '50% 50%' }
      freezeActive.value = true
      freezeFadingOut.value = false
      resolve(true)
    }
    img.onerror = () => resolve(false)
    img.src = dataUrl
  })
}

async function syncNativeWeStage() {
  const seq = ++weStageSeq
  const key = desiredNativeWeKey.value
  if (!key) {
    weStageStatus.value = 'idle'
    const waitingForMedia = Boolean(props.store.enabled && currentDomMedia.value && !currentMediaReady.value)
    if (waitingForMedia && weStageActive) {
      return
    }
    document.documentElement.dataset.weNative = 'false'
    if (weStageActive) {
      weStageActive = false
      await props.handlers.closeWeStage(false).catch(() => {})
    }
    return
  }

  const sep = key.indexOf('\0')
  const wpId = key.slice(0, sep)
  const filePath = key.slice(sep + 1)

  const wasActive = weStageActive
  weStageActive = true

  // CRITICAL: Cancel any pending freeze-clear timer IMMEDIATELY so rapid clicks (A -> B -> C)
  // NEVER drop `freezeActive` while the stage is parked off-screen!
  if (freezeClearTimer) {
    window.clearTimeout(freezeClearTimer)
    freezeClearTimer = 0
  }
  if (freezeActive.value) {
    freezeFadingOut.value = false
  }

  // CRITICAL: When switching Scene A -> Scene B, capture a lossless PrintWindow snapshot of
  // Scene A, DECODE it into `freezeCanvasEl`, and wait 2 paint frames BEFORE hot-swapping Scene B
  // off-screen so WebView2 has 100% composited the opaque freeze frame (ZERO transparent/black flash!).
  if (wasActive && !freezeActive.value) {
    const snap = await props.handlers.snapshotWeStage().catch(() => null)
    if (seq !== weStageSeq) return
    if (snap) {
      clearMediaTimers()
      const painted = await paintFreezeDataUrl(snap)
      if (seq !== weStageSeq) return
      if (!painted) {
        freezeImgSrc.value = snap
        freezeStyle.value = { objectFit: 'cover', objectPosition: '50% 50%' }
        freezeActive.value = true
        freezeFadingOut.value = false
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (seq !== weStageSeq) return
    }
  } else if (!wasActive && !freezeActive.value) {
    weStageStatus.value = 'loading'
  }
  // Always pass effective volume (0 when muted by default) + any user's saved overrides!
  const initialProps = buildWeSavedOverridesPayload(props.store.library.settings?.[wpId])
  try {
    const ok = await props.handlers.openWeStage(filePath, wpId, initialProps)
    if (seq !== weStageSeq) return
    if (ok) {
      weStageStatus.value = 'active'
      document.documentElement.dataset.weNative = 'true'
      requestAnimationFrame(() => scheduleFreezeFadeOut())
      // Pre-warm a tiny 420px blur snapshot right after scene settles so opening Download /
      // Settings / Skins / Versions / Avatar blurs on Frame 0 with ZERO 1-beat lag!
      if (blurPrewarmTimer) window.clearTimeout(blurPrewarmTimer)
      blurPrewarmTimer = window.setTimeout(() => {
        blurPrewarmTimer = 0
        if (seq === weStageSeq && isNativeWeWallpaper.value && activeWallpaper.value?.id === wpId) {
          void warmBlurSnapshot(true)
        }
      }, 180)
    } else if (!wasActive) {
      weStageStatus.value = 'error'
      document.documentElement.dataset.weNative = 'false'
      weStageActive = false
      scheduleFreezeFadeOut()
    } else {
      scheduleFreezeFadeOut()
    }
  } catch {
    if (seq !== weStageSeq) return
    weStageStatus.value = 'error'
    if (!wasActive) {
      document.documentElement.dataset.weNative = 'false'
      weStageActive = false
    }
    scheduleFreezeFadeOut()
  }
}

watch(
  desiredNativeWeKey,
  () => {
    void syncNativeWeStage()
  },
  { immediate: true },
)

// Pre-baked GPU Gaussian Blur Canvas for Native Wallpaper Engine Scene/Web wallpapers!
// Decodes & bakes the 20px-equivalent Gaussian blur onto a 420px offscreen/DOM canvas DURING
// pre-warm (post-load & dock hover), so clicking any dock tab / avatar / version button simply
// composites a pre-blurred GPU texture on Frame 0 (ZERO decode stall, ZERO 1-beat lag)!
function paintBlurredCanvas(dataUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const canvas = blurCanvasEl.value
      if (!canvas || !img.naturalWidth || !img.naturalHeight) {
        resolve(false)
        return
      }
      const w = Math.max(2, img.naturalWidth)
      const h = Math.max(2, img.naturalHeight)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(false)
        return
      }
      ctx.save()
      // On a 420px-wide canvas covering a ~1160px viewport, 8px blur * (1160/420) ≈ 22px crisp Gaussian blur!
      // Pad by 20px via overscale so blurred edges NEVER darken or bleed transparent!
      ctx.filter = 'blur(8px) saturate(1.12)'
      const padX = Math.round(w * 0.06)
      const padY = Math.round(h * 0.06)
      ctx.drawImage(img, -padX, -padY, w + padX * 2, h + padY * 2)
      ctx.restore()
      resolve(true)
    }
    img.onerror = () => resolve(false)
    img.src = dataUrl
  })
}

async function warmBlurSnapshot(force = false) {
  if (!isNativeWeWallpaper.value || !weStageActive) return
  const wpId = activeWallpaper.value?.id || ''
  if (!wpId) return
  const now = performance.now()
  if (!force && blurSnapWpId === wpId && blurSnapReady.value && now - blurSnapAt < 900) return
  if (blurSnapInflight) return
  blurSnapInflight = true
  const seq = ++blurSnapSeq
  try {
    const snap = await props.handlers.snapshotWeStage(420).catch(() => null)
    if (seq !== blurSnapSeq) return
    if (snap && activeWallpaper.value?.id === wpId && isNativeWeWallpaper.value) {
      const painted = await paintBlurredCanvas(snap)
      if (seq !== blurSnapSeq) return
      if (painted) {
        blurSnapReady.value = true
        blurSnapWpId = wpId
        blurSnapAt = performance.now()
        if (blurActive.value) {
          blurSnapVisible.value = true
        }
      }
    }
  } finally {
    blurSnapInflight = false
  }
}

watch(
  () => activeWallpaper.value?.id || '',
  (id) => {
    if (id !== blurSnapWpId) {
      blurSnapReady.value = false
      blurSnapWpId = ''
      blurSnapAt = 0
      blurSnapVisible.value = false
    }
  },
)

watch(
  [blurActive, isNativeWeWallpaper],
  ([active, isNative]) => {
    if (!active || !isNative) {
      blurSnapVisible.value = false
      return
    }
    const wpId = activeWallpaper.value?.id || ''
    const isWarm = Boolean(blurSnapReady.value && blurSnapWpId === wpId)
    if (isWarm) {
      // Frame 0 synchronous reveal of pre-baked GPU blurred canvas — LITERALLY 0ms lag!
      blurSnapVisible.value = true
      if (performance.now() - blurSnapAt > 1200) {
        void warmBlurSnapshot(true)
      }
    } else {
      void warmBlurSnapshot(true)
    }
  },
  { flush: 'sync' },
)

// ============================================================================
// Scheme 6 Volume-Preserving Liquid Gel Spring for Bottom Dock Nav Tabs
// ============================================================================
const POS_STIFFNESS = 340
const POS_DAMPING = 25
const POS_MASS = 0.9
const WIDTH_STIFFNESS = 380
const WIDTH_DAMPING = 32
const GEL_STIFFNESS = 270
const GEL_DAMPING = 15
const MIN_SX = 0.88
const MAX_SX = 1.24
const MIN_SY = 0.82
const MAX_SY_CAP = 1.12
const WALL_FLEX_PX = 2

const dockSpring = {
  hasPos: false,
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

function stopDockSpring() {
  if (dockSpring.raf) {
    cancelAnimationFrame(dockSpring.raf)
    dockSpring.raf = 0
  }
  dockSpring.lastTs = 0
}

function applyDockIndicator(chip: HTMLElement, x: number, w: number, sx: number, sy: number) {
  chip.style.width = `${w.toFixed(2)}px`
  if (Math.abs(sx - 1) < 0.0005 && Math.abs(sy - 1) < 0.0005) {
    chip.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`
  } else {
    chip.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
  }
}

function measureDockTarget(pill: HTMLElement, el: HTMLElement) {
  const pr = pill.getBoundingClientRect()
  const er = el.getBoundingClientRect()
  return { left: er.left - pr.left, width: er.width }
}

function resolveDockTargetEl(): HTMLElement | null {
  const target = activeDockTarget.value
  if (!target) return null
  if (target === 'instances') return verTriggerEl.value
  return dockNavEl.value?.querySelector<HTMLElement>(`[data-bs-tab="${CSS.escape(target)}"]`) ?? null
}

function stepDockSpring(ts: number) {
  const chip = dockIndicatorEl.value
  const pill = dockPillEl.value
  const nav = dockNavEl.value
  if (!chip || !pill || !nav) {
    stopDockSpring()
    return
  }
  if (!dockSpring.lastTs) dockSpring.lastTs = ts
  const dt = Math.min(0.032, Math.max(0.001, (ts - dockSpring.lastTs) / 1000))
  dockSpring.lastTs = ts

  const firstTab = nav.querySelector<HTMLElement>('.bs-dock-tab')
  const verEl = verTriggerEl.value
  const firstRect = firstTab ? measureDockTarget(pill, firstTab) : null
  const lastRect = verEl ? measureDockTarget(pill, verEl) : null
  const safeLeft = firstRect ? Math.max(6, firstRect.left - WALL_FLEX_PX) : 6
  const safeRight = lastRect
    ? Math.min(pill.clientWidth - 6, lastRect.left + lastRect.width + WALL_FLEX_PX)
    : pill.clientWidth - 6

  const subSteps = 4
  const h = dt / subSteps
  for (let i = 0; i < subSteps; i++) {
    const aX = (-POS_STIFFNESS * (dockSpring.x - dockSpring.targetX) - POS_DAMPING * dockSpring.v) / POS_MASS
    dockSpring.v += aX * h
    dockSpring.x += dockSpring.v * h

    const minSimX = safeLeft - 2
    const maxSimX = Math.max(minSimX, safeRight - dockSpring.w + 2)
    if (dockSpring.x < minSimX) {
      dockSpring.x = minSimX
      if (dockSpring.v < 0) dockSpring.v *= -0.2
    } else if (dockSpring.x > maxSimX) {
      dockSpring.x = maxSimX
      if (dockSpring.v > 0) dockSpring.v *= -0.2
    }

    const aW = (-WIDTH_STIFFNESS * (dockSpring.w - dockSpring.targetW) - WIDTH_DAMPING * dockSpring.vW) / POS_MASS
    dockSpring.vW += aW * h
    dockSpring.w += dockSpring.vW * h

    const rawTargetS =
      1 +
      Math.min(0.22, Math.abs(dockSpring.v) * 0.00018) -
      Math.max(0, -aX * dockSpring.dir * 0.0000045)
    const clampedS = Math.max(MIN_SX, Math.min(MAX_SX, rawTargetS))
    const aGel = -GEL_STIFFNESS * (dockSpring.gelS - clampedS) - GEL_DAMPING * dockSpring.gelV
    dockSpring.gelV += aGel * h
    dockSpring.gelS += dockSpring.gelV * h
  }

  const curW = Math.max(24, dockSpring.w)
  const rawSx = Math.max(MIN_SX, Math.min(MAX_SX, dockSpring.gelS))
  const rawLeft = dockSpring.x + (curW * (1 - rawSx)) / 2
  const rawRight = dockSpring.x + (curW * (1 + rawSx)) / 2
  const clampedLeft = Math.max(safeLeft, rawLeft)
  const clampedRight = Math.min(safeRight, rawRight)
  const span = Math.max(1, clampedRight - clampedLeft)
  const renderSx = Math.max(MIN_SX, Math.min(MAX_SX, span / curW))
  const halfRenderW = (curW * renderSx) / 2
  let center = (clampedLeft + clampedRight) / 2
  const minCenter = safeLeft + halfRenderW
  const maxCenter = safeRight - halfRenderW
  if (minCenter <= maxCenter) center = Math.max(minCenter, Math.min(maxCenter, center))
  const renderX = center - curW / 2
  const renderSy = Math.max(MIN_SY, Math.min(MAX_SY_CAP, 1 / renderSx))

  applyDockIndicator(chip, renderX, curW, renderSx, renderSy)

  const settled =
    Math.abs(dockSpring.x - dockSpring.targetX) < 0.08 &&
    Math.abs(dockSpring.v) < 0.8 &&
    Math.abs(dockSpring.w - dockSpring.targetW) < 0.08 &&
    Math.abs(dockSpring.vW) < 0.8 &&
    Math.abs(dockSpring.gelS - 1) < 0.0015 &&
    Math.abs(dockSpring.gelV) < 0.02

  if (settled) {
    dockSpring.x = dockSpring.targetX
    dockSpring.v = 0
    dockSpring.w = dockSpring.targetW
    dockSpring.vW = 0
    dockSpring.gelS = 1
    dockSpring.gelV = 0
    applyDockIndicator(chip, dockSpring.x, dockSpring.w, 1, 1)
    stopDockSpring()
    return
  }

  dockSpring.raf = requestAnimationFrame(stepDockSpring)
}

function positionDockIndicator(animate = false) {
  const chip = dockIndicatorEl.value
  const pill = dockPillEl.value
  if (!chip || !pill) return
  const targetEl = resolveDockTargetEl()
  if (!targetEl) {
    stopDockSpring()
    dockSpring.hasPos = false
    return
  }
  const { left: toLeft, width: toWidth } = measureDockTarget(pill, targetEl)
  if (toWidth <= 0) {
    stopDockSpring()
    dockSpring.hasPos = false
    return
  }

  const canAnimate =
    animate &&
    !reducedMotion.matches &&
    dockIndicatorReady.value &&
    dockSpring.hasPos &&
    (Math.abs(toLeft - dockSpring.x) > 0.5 || Math.abs(toWidth - dockSpring.w) > 0.5)

  if (!canAnimate) {
    stopDockSpring()
    dockSpring.hasPos = true
    dockSpring.x = toLeft
    dockSpring.targetX = toLeft
    dockSpring.v = 0
    dockSpring.w = toWidth
    dockSpring.targetW = toWidth
    dockSpring.vW = 0
    if (animate && !reducedMotion.matches && dockIndicatorReady.value) {
      dockSpring.gelS = 0.90
      dockSpring.gelV = 2.6
      applyDockIndicator(chip, toLeft, toWidth, 0.90, 1.08)
      dockSpring.lastTs = 0
      dockSpring.raf = requestAnimationFrame(stepDockSpring)
    } else {
      dockSpring.gelS = 1
      dockSpring.gelV = 0
      applyDockIndicator(chip, toLeft, toWidth, 1, 1)
    }
  } else {
    dockSpring.dir = toLeft >= dockSpring.x ? 1 : -1
    dockSpring.targetX = toLeft
    dockSpring.targetW = toWidth
    if (!dockSpring.raf) {
      dockSpring.lastTs = 0
      dockSpring.raf = requestAnimationFrame(stepDockSpring)
    }
  }
  if (!dockIndicatorReady.value) {
    void chip.offsetWidth
    dockIndicatorReady.value = true
  }
}

watch(
  [activeDockTarget, () => props.store.enabled, () => selectedInstance.value?.version, () => selectedInstance.value?.loader],
  () => {
    nextTick(() => positionDockIndicator(true))
  },
)

// ============================================================================
// Silky 60fps Horizontal Cartridge Ribbon (Wheel Inertia + Pointer Drag)
// ============================================================================
let ribbonTarget = 0
let ribbonRaf = 0
let dragActive = false
let dragStartX = 0
let dragStartScroll = 0
let dragMoved = false

function stopRibbonScroll() {
  if (ribbonRaf) {
    cancelAnimationFrame(ribbonRaf)
    ribbonRaf = 0
  }
}

function stepRibbonScroll() {
  const el = ribbonTrackEl.value
  if (!el) {
    ribbonRaf = 0
    return
  }
  const diff = ribbonTarget - el.scrollLeft
  if (Math.abs(diff) < 0.45) {
    el.scrollLeft = ribbonTarget
    ribbonRaf = 0
    return
  }
  el.scrollLeft += diff * 0.22
  ribbonRaf = requestAnimationFrame(stepRibbonScroll)
}

function onRibbonWheel(e: WheelEvent) {
  const el = ribbonTrackEl.value
  if (!el) return
  const maxScroll = el.scrollWidth - el.clientWidth
  if (maxScroll <= 0) return
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
  if (!delta) return
  e.preventDefault()
  if (!ribbonRaf) ribbonTarget = el.scrollLeft
  ribbonTarget = Math.max(0, Math.min(maxScroll, ribbonTarget + delta * 1.35))
  if (!ribbonRaf) ribbonRaf = requestAnimationFrame(stepRibbonScroll)
}

function onRibbonPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  if ((e.target as HTMLElement | null)?.closest('button')) return
  const el = ribbonTrackEl.value
  if (!el) return
  stopRibbonScroll()
  dragActive = true
  dragMoved = false
  dragStartX = e.clientX
  dragStartScroll = el.scrollLeft
}

function onRibbonPointerMove(e: PointerEvent) {
  if (!dragActive) return
  const el = ribbonTrackEl.value
  if (!el) return
  const dx = e.clientX - dragStartX
  if (!dragMoved && Math.abs(dx) > 6) {
    dragMoved = true
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // Ignore if pointer already released
    }
  }
  if (!dragMoved) return
  el.scrollLeft = dragStartScroll - dx
  ribbonTarget = el.scrollLeft
}

function onRibbonPointerUp(e: PointerEvent) {
  if (!dragActive) return
  dragActive = false
  const el = ribbonTrackEl.value
  if (el?.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
  setTimeout(() => {
    dragMoved = false
  }, 40)
}

watch(
  [() => props.store.enabled, () => props.store.overlay, () => props.store.selectedId, () => props.store.instances.length],
  () => {
    if (!props.store.enabled) return
    if (selectedInstance.value) props.handlers.ensureArtwork(selectedInstance.value.id)
    if (props.store.overlay === 'instances') {
      for (const inst of props.store.instances) props.handlers.ensureArtwork(inst.id)
    }
  },
  { immediate: true },
)

// ============================================================================
// UI Interactions
// ============================================================================
// motion-v unified tactile spring (same physics family as instance-motion.ts)
const avatarPressSpring = followValue<number>(0, { type: 'spring', stiffness: 520, damping: 18, mass: 0.75 })
const verIconPressSpring = followValue<number>(0, { type: 'spring', stiffness: 520, damping: 18, mass: 0.75 })

const stopAvatarSpringSub = avatarPressSpring.on('change', (v) => {
  const el = avatarVisualEl.value
  if (!el) return
  if (Math.abs(v) < 0.0005) {
    el.style.transform = ''
  } else {
    const s = 1 - 0.1 * v
    el.style.transform = `translateY(${(1.2 * v).toFixed(2)}px) scale(${s.toFixed(4)})`
  }
})

const stopVerSpringSub = verIconPressSpring.on('change', (v) => {
  const el = verArtEl.value
  if (!el) return
  if (Math.abs(v) < 0.0005) {
    el.style.transform = ''
  } else {
    const s = 1 - 0.11 * v
    el.style.transform = `translateY(${(1.2 * v).toFixed(2)}px) scale(${s.toFixed(4)})`
  }
})

function setAvatarPressed(pressed: boolean) {
  if (reducedMotion.matches) {
    avatarPressSpring.jump(0)
    return
  }
  avatarPressSpring.set(pressed ? 1 : 0)
}

function setVerIconPressed(pressed: boolean) {
  if (reducedMotion.matches) {
    verIconPressSpring.jump(0)
    return
  }
  verIconPressSpring.set(pressed ? 1 : 0)
}

function toggleOverlay(name: BigScreenOverlay) {
  if (isModalOpen.value) props.handlers.go('home')
  props.handlers.setOverlay(props.store.overlay === name ? '' : name)
  if (name !== 'account') addingOffline.value = false
}

function clickDockTab(group: string) {
  props.handlers.setOverlay('')
  addingOffline.value = false
  if (activeNavGroup.value === group) {
    props.handlers.go('home')
  } else {
    props.handlers.go(group)
  }
}

function openModalRoute(route: string) {
  props.handlers.setOverlay('')
  addingOffline.value = false
  props.handlers.go(route)
}

function clickBlurVeil() {
  if (isModalOpen.value) {
    props.handlers.go('home')
  }
  props.handlers.setOverlay('')
  addingOffline.value = false
}

function onClickInstanceCard(id: string) {
  if (dragMoved) return
  props.handlers.selectInstance(id)
  props.handlers.setOverlay('')
}

function onManageInstance(id: string) {
  props.handlers.setOverlay('')
  props.handlers.manageInstance(id)
}

function onPrimaryLaunch() {
  const inst = selectedInstance.value
  if (!inst) {
    openModalRoute('download-auto')
    return
  }
  if (inst.running) {
    props.handlers.stopGame(inst.id)
  } else {
    props.handlers.setOverlay('')
    props.handlers.launch()
  }
}

function toggleAddOffline() {
  addingOffline.value = !addingOffline.value
  if (addingOffline.value) {
    offlineDraft.value = ''
    nextTick(() => offlineInputEl.value?.focus())
  }
}

async function submitOffline() {
  const name = offlineDraft.value.trim()
  if (!name || offlineSubmitting.value) return
  offlineSubmitting.value = true
  try {
    await props.handlers.addOffline(name)
    addingOffline.value = false
    offlineDraft.value = ''
  } finally {
    offlineSubmitting.value = false
  }
}

function onVisibilityChange() {
  docHidden.value = document.hidden
}

let dockResizeObserver: ResizeObserver | undefined

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  nextTick(() => {
    positionDockIndicator(false)
    if (dockPillEl.value) {
      dockResizeObserver = new ResizeObserver(() => positionDockIndicator(false))
      dockResizeObserver.observe(dockPillEl.value)
    }
    syncVideoPlayback()
  })
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  flushPendingWallpaperSettings()
  disposeBuiltinCtrl()
  clearMediaTimers()
  stopDockSpring()
  stopRibbonScroll()
  stopAvatarSpringSub()
  stopVerSpringSub()
  dockResizeObserver?.disconnect()
  document.documentElement.dataset.weNative = 'false'
  if (weStageActive) {
    weStageActive = false
    void props.handlers.closeWeStage(false).catch(() => {})
  }
})
</script>

<template>
  <div v-if="store.enabled" class="bs-root" :class="{ 'is-wp-open': store.overlay === 'wallpapers' }">
    <!-- 1. Full-Screen Live Wallpaper Stage (0ms synchronous canvas freeze = ZERO black flash!) -->
    <div class="bs-stage" :class="{ 'is-paused': stageMotionPaused }" aria-hidden="true">
      <!-- Active DOM media (Video / Image) -->
      <video
        v-if="currentDomMedia?.kind === 'video'"
        ref="videoEl"
        :key="currentDomMedia.src"
        class="bs-media bs-media-cur"
        :class="{ 'is-ready': currentMediaReady }"
        :style="activeMediaStyle"
        :src="currentDomMedia.src"
        crossorigin="anonymous"
        autoplay
        loop
        :muted="activeBuiltin.muted"
        playsinline
        @loadeddata="onCurrentMediaReady"
        @canplay="onCurrentMediaReady"
      />
      <canvas
        v-else-if="currentDomMedia?.kind === 'canvas'"
        ref="builtinCanvasEl"
        :key="currentDomMedia.src"
        class="bs-media bs-media-canvas bs-media-cur"
        :class="{
          'is-ready': currentMediaReady,
          'is-pixel-art': currentDomMedia.src.startsWith('builtin:pixel-'),
        }"
        :style="activeMediaStyle"
      />
      <img
        v-else-if="currentDomMedia?.kind === 'image'"
        ref="imgEl"
        :key="currentDomMedia.src"
        class="bs-media bs-media-img bs-media-cur"
        :class="{ 'is-ready': currentMediaReady }"
        :style="activeMediaStyle"
        :src="currentDomMedia.src"
        crossorigin="anonymous"
        alt=""
        @load="onCurrentMediaReady"
      />

      <!-- Synchronous 0ms GPU freeze frame held ABOVE during transitions (canvas for video/img, BMP snapshot for Scene->Scene) -->
      <img
        v-if="freezeImgSrc"
        class="bs-media bs-media-img bs-media-freeze"
        :class="{ 'is-active': freezeActive, 'is-fading-out': freezeFadingOut }"
        :style="freezeStyle"
        :src="freezeImgSrc"
        alt=""
      />
      <canvas
        v-show="!freezeImgSrc"
        ref="freezeCanvasEl"
        class="bs-media bs-media-freeze"
        :class="{ 'is-active': freezeActive && !freezeImgSrc, 'is-fading-out': freezeFadingOut }"
        :style="freezeStyle"
      />

      <!-- Pre-Baked GPU Gaussian Blur Canvas for Native Scene/Web Wallpapers (0ms Frame-0 instant!) -->
      <canvas
        ref="blurCanvasEl"
        class="bs-media bs-we-blur-snap"
        :class="{ 'is-active': blurSnapReady && blurSnapVisible }"
      />

      <div v-if="isNativeWeWallpaper && weStageStatus === 'loading' && !freezeActive" class="bs-we-loading">
        <span>正在加载 Wallpaper 实时壁纸…</span>
      </div>
      <div class="bs-scrim"></div>
    </div>

    <!-- 2. Full-Screen Transparent Background Blur Veil (ZERO darkening!) -->
    <div
      class="bs-blur-veil"
      :class="{ 'is-active': blurActive }"
      aria-hidden="true"
      @click="clickBlurVeil"
    ></div>

    <!-- 3. Overlay: Right-Edge Frameless Wallpaper Stream (Background stays SHARP!) -->
    <aside
      class="bs-wp-rail"
      :class="{ 'is-open': store.overlay === 'wallpapers' }"
      aria-label="壁纸选择"
    >
      <div class="bs-wp-actions">
        <button
          type="button"
          class="bs-cta-pill"
          :disabled="store.busyWallpaper"
          @click="handlers.syncWe()"
        >
          <PxIcon name="refresh" />
          <span>{{ store.busyWallpaper ? '同步中…' : '同步 Wallpaper' }}</span>
        </button>
        <button
          type="button"
          class="bs-soft-pill"
          :disabled="store.busyWallpaper"
          @click="handlers.importLocal()"
        >
          <PxIcon name="plus" />
          <span>导入本地</span>
        </button>
      </div>

      <div class="bs-wp-stream">
        <div v-if="!allWallpapers.length" class="bs-wp-empty">
          <strong>暂无壁纸</strong>
          <p>点击上方「同步 Wallpaper」或「导入本地」添加 4K 动态视频 / 图片壁纸。</p>
        </div>

        <div
          v-for="(wp, idx) in allWallpapers"
          :key="wp.id"
          class="bs-wp-card"
          :class="{
            'is-active': activeWallpaper?.id === wp.id,
            'is-expanded': activeWallpaper?.id === wp.id && expandedWpId === wp.id,
          }"
          :style="{ '--bs-idx': Math.min(idx, 8) }"
        >
          <button
            type="button"
            class="bs-wp-card-head"
            @click="onClickWallpaperCard(wp)"
          >
            <div class="bs-wp-thumb">
              <img
                v-if="wp.previewUrl || (wp.kind !== 'video' && wp.mediaUrl)"
                :src="wp.previewUrl || wp.mediaUrl"
                alt=""
                loading="lazy"
              />
              <video
                v-else-if="wp.kind === 'video' && wp.mediaUrl"
                :src="wp.mediaUrl"
                muted
                playsinline
                preload="metadata"
              />
              <span class="bs-wp-kind">{{ wallpaperBadge(wp) }}</span>
              <span v-if="activeWallpaper?.id === wp.id" class="bs-wp-active-badge">当前</span>
              <span
                v-if="wp.source === 'local'"
                class="bs-wp-del"
                role="button"
                tabindex="-1"
                title="移除此本地壁纸"
                aria-label="移除此本地壁纸"
                @click.stop="handlers.deleteLocal(wp.id)"
              >
                ×
              </span>
            </div>
            <div class="bs-wp-meta">
              <span class="bs-wp-title" :title="wp.title">{{ wp.title }}</span>
              <span v-if="activeWallpaper?.id === wp.id" class="bs-wp-toggle-hint">
                {{ expandedWpId === wp.id ? '收起' : '调节' }}
              </span>
            </div>
          </button>

          <!-- Expanded Adjustment Drawer Directly Below the Selected Card (click card again to collapse!) -->
          <div
            class="bs-wp-drawer"
            :class="{ 'is-open': activeWallpaper?.id === wp.id && expandedWpId === wp.id }"
            @click.stop
          >
            <div v-if="activeWallpaper?.id === wp.id && expandedWpId === wp.id" class="bs-wp-drawer-inner">
              <!-- Section 1: Sound & Playback -->
              <div class="bs-wp-group">
                <div class="bs-wp-group-title">{{ wp.kind === 'canvas' ? '播放与动态' : '播放与声音' }}</div>

                <div v-if="wp.kind !== 'image' && wp.kind !== 'canvas'" class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-ctrl-label">静音</span>
                    <button
                      type="button"
                      class="bs-wp-switch"
                      role="switch"
                      :aria-checked="activeBuiltin.muted"
                      :class="{ 'is-on': activeBuiltin.muted }"
                      @click="toggleMuted(wp)"
                    >
                      <span class="bs-wp-switch-thumb"></span>
                    </button>
                  </div>
                </div>

                <div v-if="wp.kind !== 'image' && wp.kind !== 'canvas'" class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-ctrl-label">声音音量</span>
                    <span class="bs-wp-ctrl-val">{{ activeBuiltin.muted ? '0%' : `${Math.round(activeBuiltin.volume)}%` }}</span>
                  </div>
                  <input
                    class="bs-wp-range"
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="activeBuiltin.muted ? 0 : activeBuiltin.volume"
                    :style="rangePctStyle(activeBuiltin.muted ? 0 : activeBuiltin.volume, 0, 100)"
                    @input="setVolume(wp, Number(($event.target as HTMLInputElement).value))"
                  />
                </div>

                <div v-if="wp.kind !== 'image'" class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-ctrl-label">播放速度</span>
                    <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.rate) }}%</span>
                  </div>
                  <input
                    class="bs-wp-range"
                    type="range"
                    min="10"
                    max="200"
                    step="5"
                    :value="activeBuiltin.rate"
                    :style="rangePctStyle(activeBuiltin.rate, 10, 200)"
                    @input="patchWallpaperSetting(wp, { rate: Number(($event.target as HTMLInputElement).value) })"
                  />
                </div>

                <div v-if="wp.kind === 'scene'" class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-ctrl-label">鼠标视差</span>
                    <button
                      type="button"
                      class="bs-wp-switch"
                      role="switch"
                      :aria-checked="activeBuiltin.cameraparallax"
                      :class="{ 'is-on': activeBuiltin.cameraparallax }"
                      @click="patchWallpaperSetting(wp, { cameraparallax: !activeBuiltin.cameraparallax }, true)"
                    >
                      <span class="bs-wp-switch-thumb"></span>
                    </button>
                  </div>
                </div>

                <div v-if="wp.supportsAudioProcessing" class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-ctrl-label">音频响应</span>
                    <button
                      type="button"
                      class="bs-wp-switch"
                      role="switch"
                      :aria-checked="activeBuiltin.audioprocessing"
                      :class="{ 'is-on': activeBuiltin.audioprocessing }"
                      @click="patchWallpaperSetting(wp, { audioprocessing: !activeBuiltin.audioprocessing }, true)"
                    >
                      <span class="bs-wp-switch-thumb"></span>
                    </button>
                  </div>
                </div>
              </div>

              <!-- Section 2: Alignment & Transform -->
              <div class="bs-wp-group">
                <div class="bs-wp-group-title">画面对齐</div>

                <div class="bs-wp-seg" role="group" aria-label="对齐方式">
                  <button
                    v-for="opt in ALIGNMENT_OPTIONS"
                    :key="opt.key"
                    type="button"
                    class="bs-wp-seg-btn"
                    :class="{ 'is-active': activeBuiltin.alignment === opt.key }"
                    @click="setAlignment(wp, opt.key)"
                  >
                    {{ opt.label }}
                  </button>
                </div>

                <div
                  v-if="activeBuiltin.alignment === 'cover' || activeBuiltin.alignment === 'center'"
                  class="bs-wp-ctrl"
                >
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-ctrl-label">位置偏移</span>
                    <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.alignmentposition) }}%</span>
                  </div>
                  <input
                    class="bs-wp-range"
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="activeBuiltin.alignmentposition"
                    :style="rangePctStyle(activeBuiltin.alignmentposition, 0, 100)"
                    @input="patchWallpaperSetting(wp, { alignmentposition: Number(($event.target as HTMLInputElement).value) })"
                  />
                </div>

                <template v-if="activeBuiltin.alignment === 'free'">
                  <div class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label">水平位置</span>
                      <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.alignmentx) }}%</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      :value="activeBuiltin.alignmentx"
                      :style="rangePctStyle(activeBuiltin.alignmentx, 0, 100)"
                      @input="patchWallpaperSetting(wp, { alignmentx: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>
                  <div class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label">垂直位置</span>
                      <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.alignmenty) }}%</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      :value="activeBuiltin.alignmenty"
                      :style="rangePctStyle(activeBuiltin.alignmenty, 0, 100)"
                      @input="patchWallpaperSetting(wp, { alignmenty: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>
                  <div class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label">画面缩放</span>
                      <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.alignmentz) }}%</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      min="50"
                      max="300"
                      step="1"
                      :value="activeBuiltin.alignmentz"
                      :style="rangePctStyle(activeBuiltin.alignmentz, 50, 300)"
                      @input="patchWallpaperSetting(wp, { alignmentz: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>
                </template>

                <div class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-ctrl-label">水平翻转</span>
                    <button
                      type="button"
                      class="bs-wp-switch"
                      role="switch"
                      :aria-checked="activeBuiltin.alignmentfliph"
                      :class="{ 'is-on': activeBuiltin.alignmentfliph }"
                      @click="patchWallpaperSetting(wp, { alignmentfliph: !activeBuiltin.alignmentfliph }, true)"
                    >
                      <span class="bs-wp-switch-thumb"></span>
                    </button>
                  </div>
                </div>
              </div>

              <!-- Section 3: Theme Accent & Color Options -->
              <div class="bs-wp-group">
                <div class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-group-title">主题强调色</span>
                    <label class="bs-wp-color-pill">
                      <span
                        class="bs-wp-color-swatch"
                        :style="{ background: activeThemeAccentHex }"
                      ></span>
                      <span class="bs-wp-color-hex">{{ activeThemeAccentHex.toUpperCase() }}</span>
                      <input
                        type="color"
                        class="bs-wp-color-input"
                        :value="activeThemeAccentHex"
                        @input="setWallpaperThemeAccent(wp, ($event.target as HTMLInputElement).value)"
                      />
                    </label>
                  </div>
                </div>

                <div class="bs-wp-ctrl">
                  <div class="bs-wp-ctrl-row">
                    <span class="bs-wp-group-title">颜色选项</span>
                    <button
                      type="button"
                      class="bs-wp-switch"
                      role="switch"
                      :aria-checked="activeBuiltin.wec_e"
                      :class="{ 'is-on': activeBuiltin.wec_e }"
                      @click="patchWallpaperSetting(wp, { wec_e: !activeBuiltin.wec_e }, true)"
                    >
                      <span class="bs-wp-switch-thumb"></span>
                    </button>
                  </div>
                </div>

                <template v-if="activeBuiltin.wec_e">
                  <div class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label">亮度</span>
                      <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.wec_brs) }}</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      :value="activeBuiltin.wec_brs"
                      :style="rangePctStyle(activeBuiltin.wec_brs, 0, 100)"
                      @input="patchWallpaperSetting(wp, { wec_brs: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>
                  <div class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label">对比度</span>
                      <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.wec_con) }}</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      :value="activeBuiltin.wec_con"
                      :style="rangePctStyle(activeBuiltin.wec_con, 0, 100)"
                      @input="patchWallpaperSetting(wp, { wec_con: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>
                  <div class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label">饱和度</span>
                      <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.wec_sa) }}</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      :value="activeBuiltin.wec_sa"
                      :style="rangePctStyle(activeBuiltin.wec_sa, 0, 100)"
                      @input="patchWallpaperSetting(wp, { wec_sa: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>
                  <div class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label">色相偏移</span>
                      <span class="bs-wp-ctrl-val">{{ Math.round(activeBuiltin.wec_hue) }}</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      :value="activeBuiltin.wec_hue"
                      :style="rangePctStyle(activeBuiltin.wec_hue, 0, 100)"
                      @input="patchWallpaperSetting(wp, { wec_hue: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>
                </template>
              </div>

              <!-- Section 4: Wallpaper Custom Properties (collapsible for 30~87-prop scenes so DOM never lags!) -->
              <div v-if="activeVisibleCustomProps.length" class="bs-wp-group">
                <button
                  type="button"
                  class="bs-wp-group-toggle"
                  @click="customPropsExpanded = !customPropsExpanded"
                >
                  <span class="bs-wp-group-title">壁纸专属选项（{{ activeVisibleCustomProps.length }}）</span>
                  <span class="bs-wp-ctrl-val">{{ customPropsExpanded ? '收起' : '展开' }}</span>
                </button>

                <template v-if="customPropsExpanded">
                <template v-for="prop in activeVisibleCustomProps" :key="prop.key">
                  <!-- Section / Text Heading -->
                  <div
                    v-if="prop.propType === 'text' || prop.propType === 'group'"
                    class="bs-wp-prop-heading"
                  >
                    {{ prop.text }}
                  </div>

                  <!-- Bool Switch -->
                  <div v-else-if="prop.propType === 'bool'" class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label" :title="prop.text">{{ prop.text }}</span>
                      <button
                        type="button"
                        class="bs-wp-switch"
                        role="switch"
                        :aria-checked="Boolean(activeCustomValues[prop.key])"
                        :class="{ 'is-on': Boolean(activeCustomValues[prop.key]) }"
                        @click="patchWallpaperSetting(wp, { [prop.key]: !Boolean(activeCustomValues[prop.key]) }, true)"
                      >
                        <span class="bs-wp-switch-thumb"></span>
                      </button>
                    </div>
                  </div>

                  <!-- Slider -->
                  <div v-else-if="prop.propType === 'slider'" class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label" :title="prop.text">{{ prop.text }}</span>
                      <span class="bs-wp-ctrl-val">{{ formatSliderDisplay(activeCustomValues[prop.key], prop) }}</span>
                    </div>
                    <input
                      class="bs-wp-range"
                      type="range"
                      :min="prop.min ?? 0"
                      :max="prop.max ?? 100"
                      :step="formatSliderStep(prop)"
                      :value="Number(activeCustomValues[prop.key] ?? prop.value ?? 0)"
                      :style="rangePctStyle(activeCustomValues[prop.key] ?? prop.value ?? 0, prop.min ?? 0, prop.max ?? 100)"
                      @input="patchWallpaperSetting(wp, { [prop.key]: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </div>

                  <!-- Combo Select -->
                  <div v-else-if="prop.propType === 'combo'" class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label" :title="prop.text">{{ prop.text }}</span>
                    </div>
                    <select
                      class="bs-wp-select"
                      :value="String(activeCustomValues[prop.key] ?? prop.value ?? '')"
                      @change="patchWallpaperSetting(wp, { [prop.key]: ($event.target as HTMLSelectElement).value }, true)"
                    >
                      <option
                        v-for="opt in prop.options || []"
                        :key="opt.value"
                        :value="opt.value"
                      >
                        {{ opt.label }}
                      </option>
                    </select>
                  </div>

                  <!-- Color Picker -->
                  <div v-else-if="prop.propType === 'color'" class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label" :title="prop.text">{{ prop.text }}</span>
                      <label class="bs-wp-color-pill">
                        <span
                          class="bs-wp-color-swatch"
                          :style="{ background: weColorToHex(activeCustomValues[prop.key]) }"
                        ></span>
                        <span class="bs-wp-color-hex">{{ weColorToHex(activeCustomValues[prop.key]).toUpperCase() }}</span>
                        <input
                          type="color"
                          class="bs-wp-color-input"
                          :value="weColorToHex(activeCustomValues[prop.key])"
                          @input="patchWallpaperSetting(wp, { [prop.key]: hexToWeColor(($event.target as HTMLInputElement).value) })"
                        />
                      </label>
                    </div>
                  </div>

                  <!-- Text Input -->
                  <div v-else-if="prop.propType === 'textinput'" class="bs-wp-ctrl">
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label" :title="prop.text">{{ prop.text }}</span>
                    </div>
                    <input
                      type="text"
                      class="bs-wp-text-input"
                      :value="String(activeCustomValues[prop.key] ?? '')"
                      @input="patchWallpaperSetting(wp, { [prop.key]: ($event.target as HTMLInputElement).value })"
                    />
                  </div>

                  <!-- File / SceneTexture Picker -->
                  <div
                    v-else-if="prop.propType === 'file' || prop.propType === 'scenetexture'"
                    class="bs-wp-ctrl"
                  >
                    <div class="bs-wp-ctrl-row">
                      <span class="bs-wp-ctrl-label" :title="prop.text">{{ prop.text }}</span>
                      <div class="bs-wp-file-actions">
                        <button
                          type="button"
                          class="bs-wp-mini-btn"
                          @click="pickCustomFileProp(wp, prop)"
                        >
                          选择
                        </button>
                        <button
                          v-if="activeCustomValues[prop.key]"
                          type="button"
                          class="bs-wp-mini-btn is-muted"
                          @click="patchWallpaperSetting(wp, { [prop.key]: '' }, true)"
                        >
                          清除
                        </button>
                      </div>
                    </div>
                    <div class="bs-wp-file-name" :title="String(activeCustomValues[prop.key] || '')">
                      {{ fileBasename(activeCustomValues[prop.key]) }}
                    </div>
                  </div>
                </template>
                </template>
              </div>

              <!-- Footer Reset -->
              <div class="bs-wp-drawer-foot">
                <button
                  type="button"
                  class="bs-wp-reset-btn"
                  :disabled="!activeHasCustomSettings"
                  @click="resetWallpaperSettings(wp)"
                >
                  恢复默认设置
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </aside>

    <!-- 4. Overlay: Bottom-Left Frameless Modular Account Bubbles -->
    <section
      class="bs-acc-cluster"
      :class="{ 'is-open': store.overlay === 'account' }"
      aria-label="账号管理"
    >
      <div class="bs-acc-actions">
        <button
          type="button"
          class="bs-cta-pill"
          :disabled="microsoftPending"
          @click="handlers.signInMicrosoft()"
        >
          <PxIcon name="plus" />
          <span>正版登录</span>
        </button>
        <button
          type="button"
          class="bs-soft-pill"
          :class="{ 'is-active': addingOffline }"
          :disabled="microsoftPending"
          @click="toggleAddOffline"
        >
          <span>离线账号</span>
        </button>
        <button type="button" class="bs-soft-pill" @click="openModalRoute('skins')">
          <span>皮肤 →</span>
        </button>
      </div>

      <!-- Exact Original PIZZA Microsoft Auth Flow Status Pill -->
      <div v-if="microsoftPending" class="bs-acc-status-pill" role="status">
        <span class="pixel-loader is-sm" role="status" :aria-label="microsoftStatusText">
          <i aria-hidden="true"></i><i aria-hidden="true"></i><i aria-hidden="true"></i><i aria-hidden="true"></i><i aria-hidden="true"></i>
        </span>
        <span class="bs-acc-status-text">{{ microsoftStatusText }}</span>
        <button
          v-if="store.login?.status !== 'saving'"
          type="button"
          class="bs-inline-ghost"
          @click="handlers.cancelMicrosoft(store.login?.id)"
        >
          取消授权
        </button>
      </div>

      <div v-else-if="store.login?.status === 'failed'" class="bs-acc-status-pill is-error" role="alert">
        <span class="bs-acc-status-text">{{ store.login.error || 'Microsoft 登录失败' }}</span>
      </div>

      <div v-else-if="store.login?.status === 'cancelled'" class="bs-acc-status-pill" role="status">
        <span class="bs-acc-status-text">本次授权已取消</span>
      </div>

      <!-- Inline Frameless Offline Account Creation Pill -->
      <form v-if="addingOffline" class="bs-acc-offline-pill" @submit.prevent="submitOffline">
        <input
          ref="offlineInputEl"
          v-model="offlineDraft"
          class="bs-acc-offline-input"
          type="text"
          maxlength="16"
          placeholder="输入离线玩家名 (A-Z, 0-9, _)"
          autocomplete="off"
          spellcheck="false"
        />
        <button type="submit" class="bs-cta-pill bs-cta-pill-sm" :disabled="offlineSubmitting || !offlineDraft.trim()">
          创建
        </button>
      </form>

      <!-- Account Bubbles List (NO outer card, NO dark backing, NO scrollbar) -->
      <div class="bs-acc-list">
        <div v-if="!store.accounts.length" class="bs-acc-empty">
          暂无账号，请登录正版或创建离线角色
        </div>

        <button
          v-for="(acc, idx) in store.accounts"
          :key="acc.id"
          type="button"
          class="bs-acc-bubble"
          :class="{ 'is-active': activeAccount?.id === acc.id }"
          :style="{ '--bs-idx': idx }"
          @click="handlers.selectAccount(acc.id)"
        >
          <span class="skin-face bs-acc-face" aria-hidden="true">
            <span class="skin-art">
              <span v-if="!skinTextureFor(acc)" class="pixel-face"></span>
              <template v-else>
                <img :src="skinTextureFor(acc)" alt="" />
                <img class="skin-hat" :src="skinTextureFor(acc)" alt="" />
              </template>
            </span>
          </span>
          <span class="bs-acc-copy">
            <strong class="bs-acc-name">{{ acc.name }}</strong>
            <span class="bs-acc-type">{{ acc.type === 'microsoft' ? 'Microsoft 正版' : '离线' }}</span>
          </span>
          <span v-if="activeAccount?.id === acc.id" class="bs-acc-check">当前</span>
        </button>
      </div>
    </section>

    <!-- 5. Overlay: Silky 60fps Horizontal Switch-Cartridge Version Ribbon -->
    <section
      class="bs-ver-ribbon"
      :class="{ 'is-open': store.overlay === 'instances' }"
      aria-label="切换游戏版本"
    >
      <div
        ref="ribbonTrackEl"
        class="bs-ver-track"
        @wheel="onRibbonWheel"
        @pointerdown="onRibbonPointerDown"
        @pointermove="onRibbonPointerMove"
        @pointerup="onRibbonPointerUp"
        @pointercancel="onRibbonPointerUp"
      >
        <div
          v-for="(inst, idx) in store.instances"
          :key="inst.id"
          class="bs-ver-card"
          :class="{ 'is-active': selectedInstance?.id === inst.id }"
          :style="{ '--bs-idx': Math.min(idx, 10) }"
          role="button"
          tabindex="0"
          @click="onClickInstanceCard(inst.id)"
          @keydown.enter.prevent="onClickInstanceCard(inst.id)"
        >
          <div class="bs-ver-card-head">
            <span class="bs-ver-art" :class="{ 'is-block': isBlockFallback(inst) }">
              <img :src="artworkSrcFor(inst)" alt="" draggable="false" />
            </span>
            <span v-if="selectedInstance?.id === inst.id" class="bs-ver-active-tag">当前版本</span>
            <span v-else-if="inst.running" class="bs-ver-running-tag">运行中</span>
          </div>
          <div class="bs-ver-card-body">
            <strong class="bs-ver-name" :title="inst.name">{{ inst.name }}</strong>
            <span class="bs-ver-meta">
              {{ inst.version }} · {{ loaderLabels[inst.loader] || inst.loader }}
            </span>
          </div>
          <div class="bs-ver-card-foot">
            <span class="bs-ver-java">{{ inst.javaMajor ? `Java ${inst.javaMajor}` : '自动 Java' }}</span>
            <button
              type="button"
              class="bs-ver-manage"
              @click.stop="onManageInstance(inst.id)"
            >
              管理
            </button>
          </div>
        </div>

        <button
          type="button"
          class="bs-ver-card bs-ver-add-card"
          :style="{ '--bs-idx': Math.min(store.instances.length, 10) }"
          @click="openModalRoute('download-auto')"
        >
          <span class="bs-ver-add-plus"><PxIcon name="plus" /></span>
          <strong>安装新版本</strong>
          <span class="bs-ver-meta">下载原版、整合包或 Mod</span>
        </button>
      </div>
    </section>

    <!-- 6. Bottom Dock Assembly (Shared Volume-Preserving Gel Pill across Nav & Version + Living Spring Avatar) -->
    <div class="bs-dock-cluster">
      <div ref="dockPillEl" class="bs-dock-pill" @pointerenter="warmBlurSnapshot(false)">
        <!-- Shared Fluid Soft Porcelain Gel Pill spanning Nav Tabs & Version Trigger -->
        <span
          ref="dockIndicatorEl"
          class="bs-dock-indicator"
          :class="{ ready: dockIndicatorReady, 'is-hidden': !activeDockTarget }"
          aria-hidden="true"
        ></span>

        <!-- Inline 40×40 (8×5 integer multiple) Pure Borderless Circular Avatar — motion-v Tactile Spring -->
        <button
          type="button"
          class="bs-avatar-orb"
          :class="{ 'is-open': store.overlay === 'account' }"
          :title="activeAccount ? `账号：${activeAccount.name}` : '添加账号'"
          aria-label="切换或管理账号"
          @pointerdown="setAvatarPressed(true)"
          @pointerup="setAvatarPressed(false)"
          @pointerleave="setAvatarPressed(false)"
          @pointercancel="setAvatarPressed(false)"
          @click="toggleOverlay('account')"
        >
          <span ref="avatarVisualEl" class="bs-avatar-visual">
            <span class="skin-face bs-orb-face" aria-hidden="true">
              <span class="skin-art">
                <span v-if="!activeAccount" class="bs-orb-plus">+</span>
                <span v-else-if="!skinTextureFor(activeAccount)" class="pixel-face"></span>
                <template v-else>
                  <img :src="skinTextureFor(activeAccount)" alt="" />
                  <img class="skin-hat" :src="skinTextureFor(activeAccount)" alt="" />
                </template>
              </span>
            </span>
          </span>
        </button>

        <!-- Bare Navigation Tabs sharing the dock's Volume-Preserving Gel Pill -->
        <nav ref="dockNavEl" class="bs-dock-nav" aria-label="快捷导航">
          <button
            v-for="tab in dockTabs"
            :key="tab.group"
            type="button"
            class="bs-dock-tab"
            :data-bs-tab="tab.group"
            :aria-current="activeNavGroup === tab.group ? 'page' : undefined"
            @click="clickDockTab(tab.group)"
          >
            {{ tab.label }}
          </button>
        </nav>

        <!-- Flat Launch Group: Version Trigger (sharing Gel Pill, native title only) + Accent Launch CTA -->
        <div class="bs-launch-pod">
          <button
            ref="verTriggerEl"
            type="button"
            class="bs-ver-trigger"
            :class="{
              'is-open': store.overlay === 'instances',
              'is-block': isBlockFallback(selectedInstance),
            }"
            :title="selectedInstance ? `当前版本：${selectedInstance.name}` : '点击选择或安装版本'"
            :aria-label="selectedInstance ? `当前版本：${selectedInstance.name}，点击切换` : '选择或安装游戏版本'"
            @pointerdown="setVerIconPressed(true)"
            @pointerup="setVerIconPressed(false)"
            @pointerleave="setVerIconPressed(false)"
            @pointercancel="setVerIconPressed(false)"
            @click="toggleOverlay('instances')"
          >
            <span ref="verArtEl" class="bs-ver-mini-art">
              <img :src="artworkSrcFor(selectedInstance)" alt="" draggable="false" />
            </span>
            <span class="bs-ver-mini-text">
              <strong>{{ selectedInstance ? selectedInstance.version : '未安装' }}</strong>
              <span>{{ selectedInstance ? (loaderLabels[selectedInstance.loader] || selectedInstance.loader) : '选择版本' }}</span>
            </span>
          </button>

          <button
            type="button"
            class="bs-launch-btn"
            :class="{ 'is-running': selectedInstance?.running }"
            :disabled="store.launching || Boolean(selectedInstance?.stopping)"
            @click="onPrimaryLaunch"
          >
            <PxIcon v-if="!selectedInstance?.running && !store.launching" name="play" class="bs-launch-play" />
            <span v-if="store.launching">启动中…</span>
            <span v-else-if="selectedInstance?.stopping">正在结束…</span>
            <span v-else-if="selectedInstance?.running">结束游戏</span>
            <span v-else-if="selectedInstance">启动游戏</span>
            <span v-else>安装版本</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
