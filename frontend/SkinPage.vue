<script lang="ts">
type ViewerLibrary = NonNullable<Window['skinview3d']>
let viewerBundle: Promise<ViewerLibrary> | undefined

function loadViewer() {
  if (window.skinview3d) return Promise.resolve(window.skinview3d)
  viewerBundle ||= new Promise<ViewerLibrary>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'frontend-dist/skinview3d.js'
    script.onerror = () => { viewerBundle = undefined; script.remove(); reject(new Error('3D 组件加载失败')) }
    script.onload = () => window.skinview3d ? resolve(window.skinview3d) : reject(new Error('3D 组件未初始化'))
    document.head.append(script)
  })
  return viewerBundle
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { LocalSkin, RemoteSkin, SkinAccount, SkinCandidate, SkinItem, SkinModel, SkinSearchResult, SkinSite, SkinSort } from './skin-types'
import PxIcon from './PxIcon.vue'
import { applyCuteShowcaseFrame, resetSkinRig, snapshotBones, type BoneSnapshot } from './skin-animations'
import PixelLoader from './PixelLoader.vue'
import SkinEditor from './SkinEditor.vue'

const props = defineProps<{ account?: SkinAccount; notify: (message: string, error?: boolean) => void }>()
const api = window.launcher
const sites = [
  { key: 'little', label: 'LittleSkin', icon: 'little.png' },
  { key: 'ely', label: 'Ely.by', icon: 'ely.ico' },
  { key: 'namemc', label: 'NameMC', icon: 'namemc.ico' },
  { key: 'skindex', label: 'Skindex', icon: 'skindex.ico' },
]
const skinSortOptions: { value: SkinSort; label: string }[] = [
  { value: 'latest', label: '最新发布' },
  { value: 'favorites', label: '最高收藏' },
  { value: 'random', label: '随机' },
]
const pagesPerGroup = 14
const origins = { file: '本地文件', little: 'LittleSkin', ely: 'Ely.by', link: '图片链接', custom: '自定义绘制', microsoft: '正版同步' }
const standard = { source: 'default', id: 'steve', name: 'Steve', png: 'steve.png', height: 64, model: 'classic' } as const
const root = ref<HTMLDivElement | null>(null)
const viewport = ref<HTMLDivElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const onlineResults = ref<HTMLDivElement | null>(null)
const previewDialog = ref<HTMLDialogElement | null>(null)
const studioSlot = ref<HTMLDivElement | null>(null)
const studioHeight = ref(0)
const previewTitle = ref('')
const previewOpen = ref(false)
const previewReady = ref(false)
const previewHD = ref(false)
const library = shallowRef<SkinItem[]>([])
const tab = ref<'library' | 'online' | 'custom'>('library')
const editorVisited = ref(false)
const provider = ref<SkinSite>('little')
const skinSort = ref<SkinSort>('latest')
const keyword = ref('')
const online = shallowRef<SkinSearchResult>({ items: [], next: false, page: 1, totalPages: null })
const onlineQuery = ref('')
const onlineSort = ref<SkinSort>('latest')
const onlinePage = computed(() => online.value.page)
const pageLimit = computed(() => online.value.totalPages ?? 0)
const pendingPage = ref<number | null>(null)
const pagePicker = ref<HTMLElement | null>(null)
const pagePickerOpen = ref(false)
const pagePickerLoading = ref(false)
const pagePickerError = ref('')
const pageGroup = ref(0)
const firstPageInGroup = computed(() => pageGroup.value * pagesPerGroup + 1)
const lastPageInGroup = computed(() => Math.min(firstPageInGroup.value + pagesPerGroup - 1, pageLimit.value))
const pageChoices = computed(() => Array.from({ length: Math.max(0, lastPageInGroup.value - firstPageInGroup.value + 1) },
  (_, offset) => firstPageInGroup.value + offset))
const siteLoading = ref(false)
const siteError = ref('')
const candidate = shallowRef<SkinCandidate>(standard)
const png = ref<string>(standard.png)
const model = ref<SkinModel>('classic')
const height = ref(64)
const previewLoading = ref(false)
const rendererState = ref('loading')
const busy = ref(false)
const applying = ref(false)
const feedback = ref('')
const failure = ref('')
const link = ref('')
let viewer: InstanceType<ViewerLibrary['SkinViewer']> | undefined
let observer: ResizeObserver | undefined
let visibilityObserver: IntersectionObserver | undefined
let modelInView = false
const autoRotate = ref(false)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
let stageAnimation: InstanceType<ViewerLibrary['FunctionAnimation']> | undefined
let baseBonePositions: BoneSnapshot | null = null
let importHost: HTMLElement | null | undefined
let visible = true
let previewRequest = 0
let searchRequest = 0
let paintRequest = 0
let previewTrigger: HTMLElement | null = null

const applied = computed(() => props.account?.localSkin)
const selectedLocal = computed(() => candidate.value.source === 'local')
const isRemote = (item: SkinCandidate): item is RemoteSkin => item.source !== 'local' && item.source !== 'default'
const onlineChoice = computed(() => isRemote(candidate.value))
const canApply = computed(() => props.account && !previewLoading.value && !busy.value &&
  (candidate.value.source === 'default' ? props.account.type === 'offline' && !!applied.value :
    !(selectedLocal.value && applied.value?.id === candidate.value.id && applied.value?.model === model.value)))
const armName = (value: SkinModel) => value === 'slim' ? '细臂' : '宽臂'
const localCandidate = (item: SkinItem): LocalSkin => ({ ...item, source: 'local' })

function resetMessages() {
  feedback.value = ''
  failure.value = ''
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
function showError(error: unknown) {
  failure.value = message(error)
}

function showThumbnail(event: Event) {
  if (event.currentTarget instanceof HTMLImageElement) event.currentTarget.dataset.loaded = ''
}

async function select(item: SkinCandidate) {
  resetMessages()
  const token = ++previewRequest
  previewLoading.value = true
  try {
    const result = item.source === 'default' ? item : await api.call('skinPreview', item)
    if (!visible || token !== previewRequest) return false
    candidate.value = { ...item, name: item.name || result.name || '皮肤' }
    png.value = result.png
    height.value = result.height
    model.value = result.height === 32 ? 'classic' : item.model || result.model || 'classic'
    return true
  } catch (error) {
    if (visible && token === previewRequest) showError(error)
    return false
  } finally {
    if (token === previewRequest) previewLoading.value = false
  }
}

async function openPreview(item: RemoteSkin & { hd?: boolean }) {
  if (busy.value || previewOpen.value || !previewDialog.value) return
  previewTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  studioHeight.value = studioSlot.value?.offsetHeight || 0
  previewTitle.value = item.name || item.id || '皮肤预览'
  previewReady.value = false
  previewHD.value = !!item.hd
  previewOpen.value = true
  void select(item).then((loaded) => { if (loaded && previewOpen.value) previewReady.value = true })
  await nextTick()
  if (!visible || !previewDialog.value) return
  previewDialog.value.showModal()
  resize()
}

function closePreview() {
  previewOpen.value = false
  if (previewLoading.value) {
    ++previewRequest
    previewLoading.value = false
  }
  const trigger = previewTrigger
  previewTrigger = null
  void nextTick(() => {
    resize()
    trigger?.focus({ preventScroll: true })
  })
}

async function showCurrent() {
  const current = applied.value
  const item = library.value.find(({ id }) => id === current?.id)
  if (item && current) return select({ ...localCandidate(item), model: current.model })
  const texture = props.account?.skin?.replace(/^http:/i, 'https:')
  if (texture && /^https:\/\/textures\.minecraft\.net\/texture\/[a-z0-9]+$/i.test(texture)) {
    return select({ source: 'link', url: texture, name: '当前皮肤', model: props.account?.skinModel })
  }
  return select(standard)
}

async function reloadLibrary() {
  library.value = await api.call('skinList')
}

async function importFiles(files?: File[]) {
  if (busy.value) return
  busy.value = true
  resetMessages()
  try {
    const result = files ? await api.importDroppedSkins(files) : await api.call('skinImport')
    if (result.items.length) {
      await reloadLibrary()
      tab.value = 'library'
      const first = library.value.find(({ id }) => id === result.items[0].id)
      await select(localCandidate(first || result.items[0]))
      feedback.value = '已导入 ' + result.items.length + ' 张皮肤'
    }
    if (result.errors.length) failure.value = result.errors[0] + (result.errors.length > 1 ? '（另有文件导入失败）' : '')
  } catch (error) { showError(error) } finally { busy.value = false }
}
const dropFiles = (event: Event) => { void importFiles((event as CustomEvent<File[]>).detail) }

async function search(page = 1, term = keyword.value, order = skinSort.value) {
  const key = term.trim()
  if (provider.value === 'ely') return openPreview({ source: 'ely', id: key })
  if (provider.value !== 'little') return openPreview({ source: 'link', url: key })
  const token = ++searchRequest
  pagePickerLoading.value = false
  pendingPage.value = page
  siteLoading.value = true
  siteError.value = ''
  try {
    const result = await api.call('skinSearch', { keyword: key, page, order })
    if (!visible || token !== searchRequest) return
    if (onlineResults.value) onlineResults.value.scrollTop = 0
    online.value = result
    onlineQuery.value = key
    onlineSort.value = order
    if (result.next && result.totalPages === null && (page === 1 || pagePickerOpen.value)) void loadPageCount()
  } catch (error) {
    if (visible && token === searchRequest) siteError.value = message(error)
  } finally {
    if (token === searchRequest) {
      pendingPage.value = null
      siteLoading.value = false
    }
  }
}

function changePage(page: number) {
  pagePicker.value?.hidePopover()
  if (!siteLoading.value && page !== onlinePage.value && page >= 1 &&
      (page <= pageLimit.value || (online.value.next && page === onlinePage.value + 1))) {
    void search(page, onlineQuery.value, onlineSort.value)
  }
}

function jumpToPage(event: SubmitEvent) {
  const field = (event.currentTarget as HTMLFormElement).elements.namedItem('page') as HTMLInputElement
  changePage(field.valueAsNumber)
}

async function loadPageCount() {
  if (pagePickerLoading.value || online.value.totalPages !== null) return
  const token = searchRequest
  pagePickerLoading.value = true
  pagePickerError.value = ''
  try {
    const totalPages = await api.call('skinPageCount', { keyword: onlineQuery.value })
    if (!visible || token !== searchRequest) return
    if (totalPages < onlinePage.value) {
      await search(Math.max(1, totalPages), onlineQuery.value, onlineSort.value)
      return
    }
    online.value = { ...online.value, totalPages, next: onlinePage.value < totalPages }
    if (pagePickerOpen.value) focusPageChoice()
  } catch (error) {
    if (visible && token === searchRequest) pagePickerError.value = message(error)
  } finally {
    if (token === searchRequest) pagePickerLoading.value = false
  }
}

function togglePagePicker(event: ToggleEvent) {
  pagePickerOpen.value = event.newState === 'open'
  if (!pagePickerOpen.value) return
  pagePickerError.value = ''
  pageGroup.value = Math.floor((onlinePage.value - 1) / pagesPerGroup)
  if (online.value.totalPages === null) void loadPageCount()
  else focusPageChoice()
}

function focusPageChoice() {
  void nextTick(() => pagePicker.value?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true }))
}

function setSkinSort(order: SkinSort) {
  if (order === skinSort.value) return
  skinSort.value = order
  void search()
}

function setProvider(event: Event) {
  const key = (event.currentTarget as HTMLSelectElement).value as SkinSite
  if (provider.value === key) return
  ++searchRequest
  provider.value = key
  keyword.value = ''
  pendingPage.value = null
  pagePickerLoading.value = false
  siteLoading.value = false
  siteError.value = ''
  if (key === 'little') void search()
}

const slideEase = 'cubic-bezier(0.22, 1, 0.36, 1)'
let tabAnimations: Animation[] = []

function animateTabEnter(target: 'library' | 'custom') {
  for (const anim of tabAnimations) anim.cancel()
  tabAnimations = []
  if (reducedMotion.matches || !root.value) return
  const panels =
    target === 'library'
      ? [...root.value.querySelectorAll<HTMLElement>('.skin-workspace > .skin-studio-slot, .skin-workspace > .skin-library-local')]
      : [...root.value.querySelectorAll<HTMLElement>('.skin-editor > .se-topbar, .skin-editor .se-grid > .card')]
  panels.forEach((panel, index) => {
    const anim = panel.animate(
      [
        { opacity: 0, transform: 'translateX(-24px) scale(0.99)' },
        { opacity: 1, transform: 'translateX(0) scale(1)' },
      ],
      { duration: 290, delay: 20 + Math.min(index, 6) * 32, easing: slideEase, fill: 'backwards' },
    )
    tabAnimations.push(anim)
  })
}

function setTab(next: 'library' | 'online' | 'custom') {
  if (tab.value === next) return
  tab.value = next
  if (next === 'custom') editorVisited.value = true
  if (next === 'online' && provider.value === 'little' && !online.value.items.length && !siteLoading.value) void search()
  if (next === 'library') {
    void nextTick(() => {
      resize()
      animateTabEnter('library')
    })
  } else if (next === 'custom') {
    void nextTick(() => animateTabEnter('custom'))
  }
}

async function onCustomSaved(item: SkinItem, applyNow: boolean) {
  await reloadLibrary()
  const saved = library.value.find(({ id }) => id === item.id) || item
  await select(localCandidate(saved))
  if (applyNow && props.account) {
    try {
      await api.call('skinApply', { accountId: props.account.id, id: saved.id, model: saved.model })
      props.notify(props.account.type === 'offline' ? `已保存并应用「${saved.name}」，下次启动生效` : `已保存并应用「${saved.name}」到 ${props.account.name}`)
    } catch (error) {
      props.notify(message(error), true)
    }
  } else {
    props.notify(`已保存「${saved.name}」到「我的皮肤」`)
  }
}

async function openSite() {
  try { await api.call('skinSite', { key: provider.value }) } catch (error) { showError(error) }
}

async function importLink() {
  if (await select({ source: 'link', url: link.value.trim() })) link.value = ''
}

async function saveChoice(choice: RemoteSkin) {
  const item = await api.call('skinSave', { ...choice, model: model.value })
  await reloadLibrary()
  candidate.value = localCandidate(library.value.find(({ id }) => id === item.id) || item)
  return item
}

async function save() {
  const choice = candidate.value
  if (!isRemote(choice) || previewLoading.value || busy.value) return
  resetMessages()
  busy.value = true
  try {
    await saveChoice(choice)
    feedback.value = '已收藏到「我的皮肤」'
  } catch (error) { showError(error) } finally { busy.value = false }
}

async function apply() {
  const player = props.account
  if (!player || !canApply.value) return
  const choice = candidate.value
  const selectedModel = model.value
  resetMessages()
  busy.value = true
  applying.value = true
  try {
    const item = isRemote(choice) ? await saveChoice(choice) : choice
    await api.call('skinApply', {
      accountId: player.id, id: item.source === 'default' ? null : item.id, model: selectedModel,
    })
    feedback.value = player.type === 'offline' ? '已应用，下一次启动游戏时生效' : '皮肤已应用到 ' + player.name
  } catch (error) { showError(error) } finally { applying.value = busy.value = false }
}

async function remove() {
  const item = candidate.value
  if (item.source !== 'local' || busy.value) return
  resetMessages()
  busy.value = true
  try {
    await api.call('skinRemove', { id: item.id })
    await reloadLibrary()
    await showCurrent()
    feedback.value = '已从皮肤库移除'
  } catch (error) { showError(error) } finally { busy.value = false }
}

function resize() {
  if (!viewer || !viewport.value) return
  const { clientWidth: width, clientHeight: height } = viewport.value
  if (width < 1 || height < 1) return
  viewer.setSize(Math.round(width), Math.round(height))
  viewer.render()
}
function resetCamera() {
  if (!viewer) return
  viewer.playerObject.rotation.y = 0
  viewer.resetCameraPose()
  const distance = viewer.camera.position.length()
  viewer.camera.position.set(distance * .3, distance * .12, distance * .946)
  viewer.controls.update()
  viewer.render()
}
async function paint() {
  if (!viewer) return
  const request = ++paintRequest
  const image = new Image()
  image.src = png.value
  try {
    await image.decode()
    if (!visible || !viewer || request !== paintRequest) return
    viewer.loadSkin(image, { model: model.value === 'slim' ? 'slim' : 'default' })
    viewer.render()
  } catch {
    if (visible && request === paintRequest) showError(new Error('无法显示这张皮肤，请重新导入'))
  }
}
function toggleAutoRotate() {
  autoRotate.value = !autoRotate.value
  updateIdleMotion()
}
function updateIdleMotion() {
  if (!viewer) return
  const animate = !reducedMotion.matches && !document.hidden && modelInView &&
    (tab.value === 'library' || previewOpen.value)
  if (reducedMotion.matches && viewer.animation) {
    viewer.animation = null
    resetSkinRig(viewer.playerObject, baseBonePositions)
    viewer.render()
  } else if (animate && !viewer.animation && stageAnimation) {
    viewer.animation = stageAnimation
  }
  if (viewer.renderPaused === animate) viewer.renderPaused = !animate
}

async function startViewer() {
  try {
    const { SkinViewer, FunctionAnimation } = await loadViewer()
    if (!visible || !canvas.value || !viewport.value) return
    viewer = new SkinViewer({ canvas: canvas.value, width: 320, height: 280, zoom: .84,
      renderPaused: true, pixelRatio: Math.min(window.devicePixelRatio || 1, 2) })
    baseBonePositions = snapshotBones(viewer.playerObject)
    stageAnimation = new FunctionAnimation((player, time, delta) => {
      applyCuteShowcaseFrame(player, baseBonePositions, time, delta, autoRotate.value)
    })
    viewer.controls.enablePan = false
    viewer.controls.enableDamping = false
    viewer.controls.minDistance = 12
    viewer.controls.maxDistance = 76
    viewer.controls.addEventListener('change', () => viewer?.render())
    resetCamera()
    observer = new ResizeObserver(resize)
    observer.observe(viewport.value)
    visibilityObserver = new IntersectionObserver(([entry]) => {
      modelInView = entry.isIntersecting
      updateIdleMotion()
    })
    visibilityObserver.observe(viewport.value)
    await paint()
    if (visible) rendererState.value = 'ready'
  } catch {
    if (visible) rendererState.value = 'unavailable'
  }
}

watch([png, model], paint)
watch([tab, previewOpen], updateIdleMotion, { flush: 'post' })
watch([feedback, failure], ([success, error]) => {
  if (!previewOpen.value && (error || success)) props.notify(error || success, !!error)
})
watch(() => props.account?.id, async () => {
  if (busy.value) return
  if (
    props.account?.type === 'microsoft' &&
    (!applied.value || !library.value.some((item) => item.id === applied.value?.id))
  ) {
    try { await reloadLibrary() } catch {}
  }
  if (visible && !busy.value) void showCurrent()
})
watch(() => props.account?.localSkin?.id, async (skinId) => {
  if (!skinId || library.value.some((item) => item.id === skinId)) return
  try {
    await reloadLibrary()
    if (visible && !busy.value && !previewOpen.value && candidate.value.source !== 'local') await showCurrent()
  } catch {}
})
onMounted(async () => {
  importHost = root.value?.parentElement
  importHost?.addEventListener('import-skin-files', dropFiles)
  reducedMotion.addEventListener('change', updateIdleMotion)
  document.addEventListener('visibilitychange', updateIdleMotion)
  void startViewer()
  try {
    await reloadLibrary()
    if (visible) await showCurrent()
  } catch (error) { if (visible) showError(error) }
})
onBeforeUnmount(() => {
  visible = false
  for (const anim of tabAnimations) anim.cancel()
  tabAnimations = []
  importHost?.removeEventListener('import-skin-files', dropFiles)
  observer?.disconnect()
  visibilityObserver?.disconnect()
  reducedMotion.removeEventListener('change', updateIdleMotion)
  document.removeEventListener('visibilitychange', updateIdleMotion)
  viewer?.dispose()
  viewer = undefined
})
</script>

<template>
  <div ref="root" class="skin-page subpage">
    <div class="heading"><h1>皮肤</h1></div>
    <nav class="tabs subpage-menu" aria-label="皮肤来源">
      <button type="button" class="tab" :class="{ active: tab === 'library' }"
        :aria-pressed="tab === 'library'" @click="setTab('library')">我的皮肤</button>
      <button type="button" class="tab" :class="{ active: tab === 'online' }"
        :aria-pressed="tab === 'online'" @click="setTab('online')">在线皮肤</button>
      <button type="button" class="tab" :class="{ active: tab === 'custom' }"
        :aria-pressed="tab === 'custom'" @click="setTab('custom')">自定义皮肤</button>
    </nav>
    <dialog id="skin-preview-dialog" ref="previewDialog" class="skin-preview-dialog"
      aria-labelledby="skin-preview-title" @close="closePreview" @click.self="previewDialog?.close()"></dialog>
    <div v-show="tab === 'library'" class="skin-workspace subpage-content">
      <div ref="studioSlot" class="skin-studio-slot" :style="{ minBlockSize: previewOpen ? studioHeight + 'px' : undefined }">
        <Teleport to="#skin-preview-dialog" :disabled="!previewOpen" defer>
          <section class="card skin-studio" aria-label="皮肤预览">
            <div class="skin-preview-header">
              <h2 id="skin-preview-title" class="grow" :title="previewOpen ? previewTitle : candidate.name">{{ previewOpen ? previewTitle : candidate.name }}</h2>
              <button v-if="previewOpen" type="button" class="ghost skin-preview-close" aria-label="关闭预览" autofocus
                @click="previewDialog?.close()">×</button>
              <button v-else type="button" class="secondary" :disabled="busy" @click="showCurrent">当前皮肤</button>
            </div>
            <div ref="viewport" class="skin-viewport" :class="{ 'is-ready': rendererState === 'ready' && (!previewOpen || previewReady) }">
              <canvas ref="canvas" aria-label="可拖动的三维皮肤模型"></canvas>
              <div v-if="previewOpen && !previewReady" class="skin-preview-fallback" role="status">
                <PixelLoader v-if="previewLoading" label="正在加载 3D 预览" />
                <template v-else>无法预览这张皮肤</template>
              </div>
              <div v-else-if="rendererState !== 'ready'" class="skin-preview-fallback">
                <span class="skin-face" aria-hidden="true"><span class="skin-art">
                  <img :src="png" alt=""><img class="skin-hat" :src="png" alt="">
                </span></span>
                <PixelLoader v-if="rendererState === 'loading'" label="正在加载 3D 预览" />
                <span v-else>当前环境无法启用 3D 预览</span>
              </div>
            </div>
            <div class="skin-preview-controls">
              <span class="muted small">
                <PixelLoader v-if="applying && !previewOpen" small label="正在应用皮肤" />
                <template v-else>{{ rendererState === 'ready' ? '拖动旋转 · 滚轮缩放' : '' }}</template>
              </span>
              <div v-if="rendererState === 'ready'" class="skin-view-actions">
                <button
                  type="button"
                  class="ghost skin-rotate-btn"
                  :class="{ 'is-active': autoRotate }"
                  :aria-pressed="autoRotate"
                  @click="toggleAutoRotate"
                >
                  自动旋转
                </button>
                <button type="button" class="ghost" @click="resetCamera">重置视角</button>
              </div>
            </div>
            <div v-if="!previewOpen || previewReady" class="skin-apply-controls">
              <label class="skin-model" for="studio-model">模型
                <select id="studio-model" v-model="model" :disabled="candidate.source === 'default' || height === 32 || busy || previewLoading">
                  <option value="classic">Steve · 宽臂</option>
                  <option value="slim">Alex · 细臂</option>
                </select>
              </label>
              <button v-if="onlineChoice" type="button" class="secondary" :disabled="previewLoading || busy" @click="save">收藏</button>
              <button type="button" class="primary" :disabled="!canApply" @click="apply">
                <PixelLoader v-if="applying" small label="正在应用皮肤" />
                <template v-else>{{ candidate.source === 'default' && applied ? '恢复默认' : applied?.id === candidate.id && applied?.model === model ? '已应用' : '应用皮肤' }}</template>
              </button>
            </div>
            <p v-if="previewOpen && previewReady && previewHD" class="muted small">高清皮肤已转换为标准尺寸。</p>
            <div v-if="previewOpen && (failure || feedback || applying)" class="skin-status small" :class="{ 'notice-error': failure }"
              :role="failure ? 'alert' : 'status'">
              <template v-if="failure || feedback">{{ failure || feedback }}</template>
              <PixelLoader v-else small label="正在同步皮肤" />
            </div>
          </section>
        </Teleport>
      </div>

      <section class="card skin-library skin-library-local" aria-label="我的皮肤">
        <div class="skin-library-header">
          <button type="button" class="secondary" :disabled="busy" @click="importFiles()">导入 PNG</button>
        </div>
        <form class="skin-source-form" @submit.prevent="importLink">
          <input v-model="link" type="url" aria-label="皮肤 PNG 链接" placeholder="粘贴皮肤 PNG 链接" maxlength="2048" required>
          <button type="submit" class="secondary" :disabled="!link.trim() || busy">预览链接</button>
        </form>
        <div class="skin-grid">
          <button type="button" class="skin-tile" :class="{ 'is-chosen': candidate.source === 'default' }"
            :aria-pressed="candidate.source === 'default'" :disabled="busy" @click="select(standard)">
            <span class="skin-tile-image skin-face"><span class="skin-art">
              <img :src="standard.png" alt=""><img :src="standard.png" class="skin-hat" alt="">
            </span></span>
            <span class="skin-tile-name">Steve</span><span class="muted small">默认皮肤</span>
          </button>
          <button v-for="item in library" :key="item.id" type="button" class="skin-tile"
            :class="{ 'is-chosen': selectedLocal && candidate.id === item.id }" :disabled="busy"
            :aria-pressed="selectedLocal && candidate.id === item.id" :title="item.name" @click="select(localCandidate(item))">
            <span class="skin-tile-image"><img :src="item.thumb" alt="" loading="lazy" @load="showThumbnail"></span>
            <span class="skin-tile-name">{{ item.name }}</span>
            <span class="muted small">{{ applied?.id === item.id ? '正在使用' : origins[item.source] || armName(item.model) }}</span>
          </button>
        </div>
        <div class="skin-library-footer">
          <p class="muted small">可将 64×64 或 64×32 的 PNG 拖入页面。</p>
          <button v-if="selectedLocal && candidate.id !== applied?.id" type="button" class="ghost danger"
            :disabled="busy || previewLoading" @click="remove">移除选中项</button>
        </div>
      </section>
    </div>

    <SkinEditor
      v-if="editorVisited"
      v-show="tab === 'custom'"
      class="subpage-content"
      :account="account"
      :current-skin-png="png"
      :current-skin-name="candidate.name"
      :current-skin-model="model"
      :notify="notify"
      @saved="onCustomSaved"
    />
    <Transition name="skin-online-page">
      <section v-if="tab === 'online'" class="card skin-library skin-library-online subpage-content" aria-label="在线皮肤">
          <div class="skin-library-header">
            <div class="skin-online-toolbar">
              <select class="skin-provider" :value="provider" aria-label="皮肤站" @change="setProvider">
                <button type="button"><component :is="'selectedcontent'"></component></button>
                <option v-for="site in sites" :key="site.key" :value="site.key">
                  <img :src="'skin-sites/' + site.icon" alt=""><span>{{ site.label }}</span>
                </option>
              </select>
              <button type="button" class="ghost" @click="openSite">打开皮肤站</button>
              <form class="skin-source-form" @submit.prevent="search()">
                <input v-model="keyword" :type="provider === 'little' || provider === 'ely' ? 'search' : 'url'"
                  :maxlength="provider === 'little' ? 80 : provider === 'ely' ? 32 : 2048" :required="provider !== 'little'"
                  :aria-label="provider === 'little' ? '皮肤关键词' : provider === 'ely' ? '玩家名' : 'PNG 图片链接'"
                  :placeholder="provider === 'little' ? '搜索皮肤' : provider === 'ely' ? '输入玩家名' : '粘贴 PNG 图片链接'">
                <button type="submit" class="primary skin-search-button"
                  :aria-label="provider === 'little' || provider === 'ely' ? '搜索' : '预览皮肤'"
                  :title="provider === 'little' || provider === 'ely' ? '搜索' : '预览皮肤'"
                  :disabled="siteLoading || busy || previewLoading">
                  <PxIcon name="search" />
                </button>
              </form>
              <div v-if="provider === 'little'" class="skin-sort" role="group" aria-label="皮肤排序">
                <button v-for="choice in skinSortOptions" :key="choice.value" type="button" class="tab"
                  :class="{ active: skinSort === choice.value }" :aria-pressed="skinSort === choice.value"
                  @click="setSkinSort(choice.value)">{{ choice.label }}</button>
              </div>
            </div>
          </div>

          <div class="skin-online-stage">
            <div ref="onlineResults" class="skin-online-results" role="region" aria-label="在线皮肤结果"
              :aria-busy="siteLoading">
              <template v-if="provider === 'little'">
                <p v-if="siteError" class="notice-error small" role="alert">{{ siteError }}</p>
                <div v-else-if="siteLoading && online.items.length === 0" class="muted skin-site-empty" role="status"><PixelLoader label="正在加载皮肤" /></div>
                <p v-else-if="!online.items.length" class="muted skin-site-empty">没有找到皮肤。</p>
                <div v-if="online.items.length" :key="onlineQuery + ':' + onlinePage" class="skin-grid skin-online-grid">
                  <button v-for="(item, index) in online.items" :key="item.id + ':' + index" type="button" class="skin-tile"
                    :class="{ 'is-chosen': candidate.source === 'little' && candidate.id === item.id }"
                    :aria-pressed="candidate.source === 'little' && candidate.id === item.id"
                    :disabled="busy" :title="item.name" @click="openPreview(item)">
                    <span class="skin-tile-image"><img :src="item.thumb" alt="" loading="lazy" @load="showThumbnail"></span>
                    <span class="skin-tile-name">{{ item.name }}</span>
                    <span class="muted small skin-tile-creator">{{ item.creator || armName(item.model) }}</span>
                  </button>
                </div>
              </template>
              <p v-else-if="provider === 'ely'" class="muted skin-site-empty">输入完整玩家名查找当前皮肤。浏览皮肤库请点击「打开皮肤站」。</p>
              <p v-else class="muted skin-site-empty">打开皮肤站后，可粘贴皮肤 PNG 的图片链接预览，或将下载的 PNG 拖入启动器。</p>
            </div>
            <nav v-if="provider === 'little' && (online.items.length || onlinePage > 1)" class="skin-pagination" aria-label="在线皮肤翻页">
              <button type="button" class="secondary skin-page-arrow previous" aria-label="上一页" title="上一页"
                :disabled="onlinePage <= 1 || siteLoading" @click="changePage(onlinePage - 1)"></button>
              <button type="button" class="skin-pagination-info small" popovertarget="skin-page-picker"
                aria-haspopup="dialog" aria-controls="skin-page-picker" :aria-expanded="pagePickerOpen"
                :aria-label="'选择页码，当前第 ' + onlinePage + ' 页'" :aria-disabled="siteLoading"
                @click="siteLoading && $event.preventDefault()">
                <PixelLoader v-if="pendingPage" small :label="'正在加载第 ' + pendingPage + ' 页'" />
                <span v-else>第 {{ onlinePage }}{{ online.totalPages === null ? '' : ' / ' + online.totalPages }} 页 · {{ online.items.length }} 张</span>
              </button>
              <button type="button" class="secondary skin-page-arrow next" aria-label="下一页" title="下一页"
                :disabled="!online.next || siteLoading" @click="changePage(onlinePage + 1)"></button>
            </nav>
            <section v-if="provider === 'little'" id="skin-page-picker" ref="pagePicker" class="skin-page-picker"
              popover="auto" role="dialog" aria-label="选择皮肤页码" @toggle="togglePagePicker">
              <p v-if="pagePickerError" class="small notice-error" role="alert">{{ pagePickerError }}</p>
              <button v-if="pagePickerError" type="button" class="ghost skin-page-picker-retry" @click="loadPageCount">重试</button>
              <div v-else-if="online.totalPages === null" class="small muted skin-page-picker-status" role="status"><PixelLoader small label="正在获取总页数" /></div>
              <template v-else>
                <div class="skin-page-picker-header">
                  <button type="button" class="ghost skin-page-group-arrow previous" aria-label="上一组页码"
                    :disabled="pageGroup === 0" @click="pageGroup--"></button>
                  <span>第 {{ firstPageInGroup }}{{ firstPageInGroup === lastPageInGroup ? '' : '–' + lastPageInGroup }} 页 · 共 {{ pageLimit }} 页</span>
                  <button type="button" class="ghost skin-page-group-arrow next" aria-label="下一组页码"
                    :disabled="lastPageInGroup >= pageLimit" @click="pageGroup++"></button>
                </div>
                <div class="skin-page-numbers">
                  <button v-for="page in pageChoices" :key="page" type="button" class="ghost"
                    :aria-label="'第 ' + page + ' 页'" :aria-current="page === onlinePage ? 'page' : undefined"
                    @click="changePage(page)">{{ page }}</button>
                </div>
                <form v-if="pageLimit > pagesPerGroup" class="skin-page-jump" @submit.prevent="jumpToPage">
                  <input type="number" name="page" min="1" :max="pageLimit" required placeholder="页码" aria-label="跳转页码">
                  <button type="submit" class="ghost">跳转</button>
                </form>
              </template>
            </section>
          </div>
        </section>
      </Transition>
  </div>
</template>
