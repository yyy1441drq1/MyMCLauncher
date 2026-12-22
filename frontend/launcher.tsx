import { createApp, Fragment, h, reactive, render as vueRender } from 'vue'
import type { VNodeChild } from 'vue'
import { supportedWaapiEasing } from 'motion-v'
import type {
  CatalogueDrawerState,
  CatalogueEntry,
  CatalogueSort,
  CatalogueTab,
  GameDir,
  InstalledFile,
  Instance,
  JobProgress,
  LauncherCall,
  LauncherState,
  Loader,
  PackPreview,
  PublicServerDetails,
  ResourceProject,
  ResourceSite,
  ResourceType,
  ResourceVersion,
  SakuraState,
  VersionFilter,
} from './launcher-types'
import type { Task } from './tasks'

import LauncherShell from './LauncherShell.vue'
import Navigation from './Navigation.vue'
import PxIcon from './PxIcon.vue'
import DownloadTasks from './DownloadTasks.vue'
import HeaderDownloads from './HeaderDownloads.vue'
import HeaderUpdate from './HeaderUpdate.vue'
import PackInstallation from './PackInstallation.vue'
import SkinPage from './SkinPage.vue'
import PublicServers from './PublicServers.vue'
import UpdateNotesModal from './UpdateNotesModal.vue'
import BigScreenMode, { type BigScreenOverlay, type BigScreenStore } from './BigScreenMode.vue'
import { getMissedReleases, RELEASE_NOTES, type ReleaseNote } from './changelog'
import { bytes, taskActive } from './tasks'
import { setInstancePress } from './instance-motion'
import { bindHeroGlass, bindNavigationGlass } from './glass'
import { createDotMatrix } from './dot-matrix'
import { attachTickerSprings } from './ticker-spring'
import { createBootExperience } from './boot-onboarding'
import { startSegmentedControls, syncAllSegmentedControls } from './segmented-tabs'
import {
  account,
  accountAvatar,
  btn,
  catalogueDate,
  catalogueLoaders,
  catalogueRows,
  currentInstance,
  displayResourceVersionName,
  downloadMetrics,
  effectiveResourceVersionType,
  instanceMeta,
  loaderNames,
  microsoftPending,
  outlineIcon,
  packPreviewBody,
  pickerVersions,
  playtimeText,
  projectVersionSpecs,
  resourceNames,
  select,
  selected,
  text,
  textInput,
  versionTypeLabels,
  view,
  viewAccountPanel,
} from './views'

import {
  addCatalogueProjects,
  catalogueSourceNames,
  catalogueTabs,
  currentFileType,
  nextCatalogueSources,
  pendingInstanceSelection,
  replaceSnapshot,
  samePublishedProject,
  setPendingInstanceSelection,
  state,
  ui,
  visibleSelectedId,
} from './launcher-state'

type FormValues = Record<string, string>
type Action = (data: FormValues, button?: HTMLButtonElement, event?: MouseEvent) => unknown
interface RememberedFocus {
  attributes: string
  selection: [number | null, number | null] | null
  value?: string
}
interface ArtworkEntry {
  pending?: Promise<void> | null
  image?: HTMLImageElement
  retryAt?: number
}

createApp(LauncherShell).mount('#app')

function paint(target: HTMLElement, content: VNodeChild, key?: string | number) {
  vueRender(h(Fragment, { key }, [content]), target)
}

const api = window.launcher
const page = document.querySelector<HTMLElement>('#page')!
const navigation = document.querySelector<HTMLElement>('#nav')!
const headerNavSlot = document.querySelector<HTMLElement>('#header-nav-slot')!
const appFooter = document.querySelector<HTMLElement>('.app-footer')!
const headerDownloads = document.querySelector<HTMLElement>('#header-downloads')!
const headerActions = document.querySelector<HTMLElement>('#header-actions')!
const headerUpdate = document.querySelector<HTMLElement>('#header-update')!
const bigScreenRoot = document.querySelector<HTMLElement>('#big-screen-root')!
const modal = document.querySelector<HTMLDialogElement>('#dialog')!
const accountPanel = document.querySelector<HTMLElement>('#account-panel')!
const packDrop = document.querySelector<HTMLElement>('#pack-drop')!
const noticeBox = document.querySelector<HTMLElement>('#notice')!
const packUpdateNotice = document.querySelector<HTMLElement>('#pack-update-notice')!
const backToTop = document.querySelector<HTMLButtonElement>('#back-to-top')!
const dotMatrixCanvas = document.querySelector<HTMLCanvasElement>('#dot-matrix-canvas')
const dotMatrix = dotMatrixCanvas ? createDotMatrix(dotMatrixCanvas) : null
const bootExperience = createBootExperience({
  getSettings: () => state?.settings,
  saveSetting: async (key, value) => {
    await apiCall('settings', { key, value })
  },
  previewCustomAccent: (color) => {
    const isDark = document.documentElement.dataset.theme === 'dark'
    document.documentElement.dataset.accent = 'custom'
    applyCustomAccent(color, isDark)
    dotMatrix?.configure(state.settings.bgMotion || 'drs', state.settings.background !== 'image')
  },
  onOverlayChange: (mode) => {
    if (!mode) {
      if (state?.version && state.settings.onboardingDone && !state.settings.lastSeenVersion && onboardingWasPending) {
        onboardingWasPending = false
        void apiCall('settings', { key: 'lastSeenVersion', value: state.version }).catch(() => {})
      } else {
        maybeShowUpdateNotesOnStartup()
      }
      if (ui.route !== 'home') {
        ui.route = 'home'
        render()
      }
      enterHomePage(1)
      requestAnimationFrame(() => navigationView?.reposition())
    }
  },
  getGameDirHints: () => apiCall('detectGameDirs'),
  mountGameDirs: async (items) => {
    await apiCall('mountGameDirs', { items })
  },
  pickInstallRoot: () => apiCall('pickInstallRoot'),
})
attachTickerSprings(page)
paint(
  page,
  <div class="empty app-boot-loader" role="status">
    <span class="pixel-loader" role="status" aria-label="正在打开启动器">
      <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
    </span>
  </div>,
)
const motionTheme = matchMedia('(prefers-color-scheme: dark)')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const instanceRippleDuration = 1237.5
const instanceReturnLead = 500
const instanceReturnFallback = 325
let navigationView: InstanceType<typeof Navigation> | undefined
let dialogRevision = 0
let pendingProgressSync: JobProgress | undefined
let progressSyncRequest: Promise<void> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let modalResult: ((data: FormValues) => unknown) | null
let modalClose: (() => void) | null
let instancePress: { id: number; button: HTMLButtonElement } | null
let finishInstanceReturn: ((selected: boolean) => void) | null
let instanceRipple: Animation | null
let backgroundValue = ''
let manifestRequest: Promise<void> | null
let latestLoaderRequest = 0
let pickerObserver: IntersectionObserver | undefined
let catalogueFrame = 0
let dragDepth = 0
let launchAfterSignIn: { id: string; address?: string; world?: string; account: string } | null = null
let javaListRequest: Promise<void> | null
let launchInfoRead = 0
let homeStatsRead = 0
let lastHomeStatsKey = ''
let homeWheelLockUntil = 0
let updateNotesChecked = false
let onboardingWasPending = false
let updateNotesMount: HTMLDivElement | null = null

function closeUpdateNotes(persistSeen: boolean) {
  if (updateNotesMount) {
    vueRender(null, updateNotesMount)
  }
  if (persistSeen && state?.version && state.settings.lastSeenVersion !== state.version) {
    void apiCall('settings', { key: 'lastSeenVersion', value: state.version }).catch(() => {})
  }
}

function showUpdateNotesModal(options: {
  releases: ReleaseNote[]
  previousVersion?: string
  manual?: boolean
}) {
  if (!state || !options.releases.length) return
  if (!updateNotesMount) {
    updateNotesMount = document.createElement('div')
    updateNotesMount.id = 'update-notes-root'
    document.body.append(updateNotesMount)
  }
  const shouldPersist = !options.manual
  vueRender(
    h(UpdateNotesModal, {
      releases: options.releases,
      currentVersion: state.version,
      previousVersion: options.previousVersion,
      manual: options.manual,
      onClose: () => closeUpdateNotes(shouldPersist),
    }),
    updateNotesMount,
  )
}

function maybeShowUpdateNotesOnStartup() {
  if (updateNotesChecked || !state || !state.settings.onboardingDone) return
  updateNotesChecked = true
  const missed = getMissedReleases(state.settings.lastSeenVersion, state.version)
  if (!missed.length) return
  showUpdateNotesModal({
    releases: missed,
    previousVersion: state.settings.lastSeenVersion || undefined,
    manual: false,
  })
}

function setHomeExplore(expanded: boolean) {
  if (ui.route !== 'home' || ui.homeExplore === expanded) return
  ui.homeExplore = expanded
  homeWheelLockUntil = Date.now() + 420
  render()
  requestAnimationFrame(() => syncAllSegmentedControls())
}

async function refreshHomeStats(id: string | null | undefined, force = false) {
  if (!id || ui.route !== 'home') return
  const key = id + ':' + (state?.instances.find((item) => item.id === id)?.directory || '')
  if (!force && lastHomeStatsKey === key && ui.homeStats[id]) return
  lastHomeStatsKey = key
  const token = ++homeStatsRead
  try {
    const [mods, worlds] = await Promise.all([
      apiCall('files', { id, type: 'mod' }).catch(() => [] as InstalledFile[]),
      apiCall('instanceWorlds', { id }).catch(() => []),
    ])
    if (token !== homeStatsRead) return
    const next = {
      mods: mods.length,
      enabledMods: mods.filter((file) => file.enabled).length,
      worlds: worlds.length,
    }
    const prev = ui.homeStats[id]
    ui.homeStats[id] = next
    if (
      ui.route === 'home' &&
      visibleSelectedId() === id &&
      (!prev || prev.mods !== next.mods || prev.enabledMods !== next.enabledMods || prev.worlds !== next.worlds)
    ) {
      render()
    }
  } catch {
    // Ignore transient read errors on home summary stats.
  }
}
const pendingPackDialogs: PackPreview[][] = []
let pendingPackTasks: string[] = []
let pendingPublicJoin: { task: string; address: string } | null = null
const artworkCache = new Map<string, ArtworkEntry>()
const fileLists = new Map<string, InstalledFile[]>()
const artworkTargets = '[data-art-id], [data-art-url]'
const artworkObserver = new IntersectionObserver(
  (entries, observer) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting || !target.isConnected) continue
      observer.unobserve(target)
      if (target instanceof HTMLElement) void loadArtwork(target)
    }
  },
  { root: page, rootMargin: '100px 0px' },
)
const catalogueObserver = new IntersectionObserver(
  ([intersection]) => {
    if (intersection?.isIntersecting && intersection.target.isConnected) void getCatalogue()
  },
  { root: page, rootMargin: '0px', threshold: 1 },
)

const apiCall: LauncherCall = api.call
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

function artworkKey(target: HTMLElement) {
  const { artUrl, artId, artName, artType, artVersion } = target.dataset
  const baseName = artName ? artName.replace(/\.disabled$/i, '') : artName
  return artUrl || JSON.stringify([artId, artType, baseName, artVersion])
}

function rememberArtwork(key: string, entry: ArtworkEntry) {
  artworkCache.delete(key)
  artworkCache.set(key, entry)
  if (artworkCache.size > 800) artworkCache.delete(artworkCache.keys().next().value!)
}

function showArtwork(target: HTMLElement, image?: HTMLImageElement) {
  if (!image || !target.isConnected || target.querySelector(':scope > img')) return
  const node = image.isConnected ? (image.cloneNode() as HTMLImageElement) : image
  const smooth =
    target.classList.contains('hero-cover') &&
    devicePixelRatio *
      Math.min(target.clientWidth / image.naturalWidth, target.clientHeight / image.naturalHeight) >
      1
  node.classList.toggle('smooth-cover', smooth)
  node.dataset.artworkKey = artworkKey(target)
  target.append(node)
}

async function loadArtwork(target: HTMLElement) {
  const key = artworkKey(target)
  const { artUrl: url, artId: id, artName: name, artType: type, artAlternates: alternates } = target.dataset
  let entry = artworkCache.get(key)
  if (!entry || (entry.retryAt && Date.now() >= entry.retryAt)) {
    const loading: ArtworkEntry = {}
    entry = loading
    loading.pending = (async () => {
      const source = await (url
        ? apiCall('projectIcon', { url, alternates: alternates ? alternates.split('\n') : undefined })
        : apiCall(type ? 'fileArtwork' : 'instanceArtwork', { id, name, type }))
      if (!source) return
      const image = new Image()
      image.alt = ''
      image.decoding = 'async'
      image.referrerPolicy = 'no-referrer'
      image.src = source
      await image.decode()
      image.dataset.loaded = ''
      loading.image = image
    })()
      .catch(() => {})
      .finally(() => {
        loading.pending = null
        if (!loading.image) loading.retryAt = Date.now() + 5000
      })
  }
  rememberArtwork(key, entry)
  if (entry.pending) await entry.pending
  if (!entry.image) return
  if (target.isConnected && artworkKey(target) === key) {
    showArtwork(target, entry.image)
  } else {
    for (const el of page.querySelectorAll<HTMLElement>(artworkTargets)) {
      if (artworkKey(el) === key) showArtwork(el, entry.image)
    }
  }
}

function watchArtwork(scope: HTMLElement) {
  const eager = !page.contains(scope) || Boolean(scope.closest('.pz-discover-shell'))
  for (const target of scope.querySelectorAll<HTMLElement>(artworkTargets)) {
    const key = artworkKey(target)
    const image = target.querySelector<HTMLImageElement>(':scope > img[data-artwork-key]')
    if (image && image.dataset.artworkKey !== key) image.remove()
    const entry = artworkCache.get(key)
    if (entry?.image) {
      rememberArtwork(key, entry)
      showArtwork(target, entry.image)
    } else if (!entry?.retryAt || Date.now() >= entry.retryAt) {
      if (eager || target.closest('.pz-discover-shell')) void loadArtwork(target)
      else artworkObserver.observe(target)
    }
  }
}
const countTasks = () => state.jobs.filter(taskActive).length
const selectedId = () => {
  const id = visibleSelectedId()
  if (!id) throw Error('请先安装并选择实例')
  return id
}
const activeInstanceId = () => {
  if (!ui.instance || !currentInstance()) throw Error('请先选择实例')
  return ui.instance
}

const LAST_RESOURCE_INSTANCE_KEY = 'pizza:last-resource-instance'
let lastResourceInstanceId = (() => {
  try {
    return localStorage.getItem(LAST_RESOURCE_INSTANCE_KEY) || ''
  } catch {
    return ''
  }
})()

function rememberResourceInstance(id: string | null | undefined) {
  if (!id) return
  lastResourceInstanceId = id
  try {
    localStorage.setItem(LAST_RESOURCE_INSTANCE_KEY, id)
  } catch {}
}

function preferredResourceInstanceId(instances = state.instances) {
  return (
    instances.find((item) => item.id === lastResourceInstanceId)?.id ||
    instances.find((item) => item.id === visibleSelectedId())?.id ||
    instances[0]?.id ||
    ''
  )
}

const noticeMotions = new WeakMap<HTMLElement, { visible: boolean; animation: Animation }>()
function setNoticeVisible(element: HTMLElement, visible: boolean) {
  const previous = noticeMotions.get(element)
  if (previous?.visible === visible || (!previous && element.hidden === !visible)) return
  element.inert = !visible
  if (reducedMotion.matches) {
    previous?.animation.cancel()
    noticeMotions.delete(element)
    element.hidden = !visible
    return
  }
  const retracted = { opacity: 0, transform: 'translateY(-12px) scale(.96)' }
  const expanded = { opacity: 1, transform: 'none' }
  const current = getComputedStyle(element)
  const from = previous ? { opacity: Number(current.opacity), transform: current.transform }
    : visible ? retracted : expanded
  previous?.animation.cancel()
  element.hidden = false
  const duration = visible ? 215 : 175
  const animation = element.animate([from, visible ? expanded : retracted], {
    duration, easing: current.getPropertyValue(visible ? '--spring' : '--ease-out').trim(), fill: 'both',
  })
  noticeMotions.set(element, { visible, animation })
  const finish = () => {
    if (noticeMotions.get(element)?.animation !== animation) return
    noticeMotions.delete(element)
    element.hidden = !visible
    animation.cancel()
  }
  void animation.finished.then(finish, () => {})
  setTimeout(finish, duration + 60)
}

function notify(message: string, error = false, detail = '') {
  clearTimeout(noticeTimer)
  paint(
    noticeBox,
    detail ? (
      <>
        <strong>{message}</strong>
        <div class="notice-detail muted small">{detail}</div>
      </>
    ) : (
      message
    ),
  )
  noticeBox.classList.toggle('notice-error', error)
  setNoticeVisible(noticeBox, true)
  noticeTimer = setTimeout(
    () => setNoticeVisible(noticeBox, false),
    error ? 9000 : 4200,
  )
}

const fail = (error: unknown) => notify(errorMessage(error), true)

const dismissedPackUpdates = new Set<string>()
const updateKey = (item: Instance) => item.id + ':' + item.packUpdate?.versionId
const unreadPackUpdates = () => state.instances.filter((item) => item.packUpdate && !dismissedPackUpdates.has(updateKey(item)))
let packNoticeKey = ''

function renderPackUpdateNotice() {
  const updates = unreadPackUpdates()
  const key = JSON.stringify(updates.map((item) => [updateKey(item), item.name]))
  if (key === packNoticeKey) return
  packNoticeKey = key
  const first = updates[0]
  if (!first) {
    setNoticeVisible(packUpdateNotice, false)
    return
  }
  paint(packUpdateNotice, (
    <>
      <div role="status">
        <strong>{updates.length === 1 ? '整合包有可用更新' : `${updates.length} 个实例有整合包更新`}</strong>
        {updates.length === 1 && <div class="notice-detail muted small">{first.name} · {first.packUpdate?.number}</div>}
      </div>
      <div class="row pack-notice-actions">
        {btn('查看更新', 'view-pack-updates')}
        {btn('稍后', 'dismiss-pack-updates', {}, 'ghost')}
      </div>
    </>
  ))
  setNoticeVisible(packUpdateNotice, true)
}

function dismissPackUpdates(items: Instance[]) {
  for (const item of items) dismissedPackUpdates.add(updateKey(item))
  renderPackUpdateNotice()
}

let lastUpdateRenderKey = ''
function renderAppUpdateNotice() {
  const key = JSON.stringify(state?.updateInfo ?? null)
  if (key === lastUpdateRenderKey) return
  lastUpdateRenderKey = key
  paint(headerUpdate, <HeaderUpdate info={state?.updateInfo} />)
}

function pageGroup(targetRoute = ui.route) {
  if (targetRoute === 'tasks') return ''
  const route = targetRoute === 'pack-install' ? ui.packReturn : targetRoute
  if (route === 'tasks' || route === 'pack-install') return ''
  if (route.startsWith('download')) return 'download-auto'
  if (route.startsWith('settings')) return 'settings-launch'
  if (route === 'skins') return 'skins'
  return 'home'
}

function renderNavigation() {
  const current = pageGroup()
  if (navigationView) navigationView.setPage(current)
  else {
    navigationView = createApp(Navigation, { initialPage: current }).mount(navigation) as InstanceType<
      typeof Navigation
    >
    bindNavigationGlass(navigation)
  }
}

function renderTasksBadge() {
  paint(headerDownloads, <HeaderDownloads jobs={state.jobs} paused={state.paused} />)
  const count = countTasks()
  const headingButton = document.getElementById('download-head-count')
  const label = count ? `下载任务 · ${count}` : '下载任务'
  if (headingButton && headingButton.textContent !== label) headingButton.textContent = label
}

function updateDownloads() {
  const jobs = ui.route === 'tasks' ? state.jobs : state.jobs.filter((item) => ui.packTasks.includes(item.id))
  const snapshot = { jobs, paused: state.paused }
  const tasksBack =
    ui.tasksReturn && ui.tasksReturn !== 'tasks' && ui.tasksReturn !== 'pack-install'
      ? ui.tasksReturn
      : 'home'
  const content =
    ui.route === 'tasks' ? (
      <DownloadTasks {...snapshot} back={tasksBack} />
    ) : (
      <PackInstallation {...snapshot} back={ui.packReturn || 'home'} />
    )
  paint(page, content, ui.route)
}

function renderAccountTrigger() {
  renderBigScreenHeaderAction()
}

const bsStore = reactive<BigScreenStore>({
  enabled: false,
  route: 'home',
  accounts: [],
  accountId: null,
  login: null,
  instances: [],
  selectedId: null,
  launching: false,
  pauseOnGame: true,
  library: {
    items: [],
    steamDetected: false,
    weDetected: false,
    currentWeId: null,
    selectedId: '',
    settings: {},
  },
  overlay: '',
  artworkMap: {},
  busyWallpaper: false,
  globalAccent: 'papaya',
  isDark: false,
})
let bsWallpapersLoaded = false
const bsArtworkLoading = new Set<string>()

async function loadBigScreenWallpapers(force = false) {
  if (bsWallpapersLoaded && !force) return
  bsWallpapersLoaded = true
  try {
    bsStore.library = await apiCall('wallpapersList')
    applyEffectiveAccent()
  } catch {
    bsWallpapersLoaded = false
  }
}

function ensureBigScreenArtwork(id: string) {
  if (!id || id in bsStore.artworkMap || bsArtworkLoading.has(id)) return
  bsArtworkLoading.add(id)
  void apiCall('instanceArtwork', { id })
    .then((src) => {
      if (src) bsStore.artworkMap[id] = src
    })
    .catch(() => {})
    .finally(() => {
      bsArtworkLoading.delete(id)
    })
}

let lastBsHeaderKey = ''
function renderBigScreenHeaderAction() {
  const open = bsStore.overlay === 'wallpapers'
  const key = bsStore.enabled ? (open ? 'on:open' : 'on:closed') : 'off'
  if (key === lastBsHeaderKey) return
  lastBsHeaderKey = key
  if (!bsStore.enabled) {
    vueRender(null, headerActions)
    return
  }
  paint(
    headerActions,
    <button
      type="button"
      class={'bs-header-wp-btn' + (open ? ' is-open' : '')}
      aria-pressed={open}
      aria-label="选择或同步壁纸"
      title="切换壁纸"
      onClick={() => {
        if (ui.route !== 'home') go('home')
        bsStore.overlay = bsStore.overlay === 'wallpapers' ? '' : 'wallpapers'
        renderBigScreenHeaderAction()
        if (bsStore.overlay === 'wallpapers') void loadBigScreenWallpapers(true)
      }}
    >
      <PxIcon name="resourcepack" />
      <span>壁纸</span>
    </button>,
  )
}

function syncBigScreenState() {
  if (!state) return
  const enabled = Boolean(state.settings.bigScreen)
  const wasEnabled = bsStore.enabled
  bsStore.enabled = enabled
  bsStore.route = ui.route
  bsStore.accounts = state.accounts
  bsStore.accountId = state.account
  bsStore.login = state.login ?? null
  bsStore.instances = state.instances
  bsStore.selectedId = visibleSelectedId()
  bsStore.launching = state.launching
  bsStore.pauseOnGame = state.settings.wallpaperPauseOnGame !== false
  if (!enabled) {
    bsStore.overlay = ''
    document.documentElement.dataset.weNative = 'false'
    if (wasEnabled) {
      void apiCall('weStageClose', { hideOnly: false }).catch(() => {})
    }
  }
  document.documentElement.dataset.bigScreen = enabled ? 'true' : 'false'
  document.documentElement.dataset.bsModal = enabled && ui.route !== 'home' ? 'true' : 'false'
  if (enabled && (!wasEnabled || !bsWallpapersLoaded)) {
    void loadBigScreenWallpapers()
  }
  renderBigScreenHeaderAction()
}

createApp(BigScreenMode, {
  store: bsStore,
  handlers: {
    go: (route: string) => go(route),
    setOverlay: (next: BigScreenOverlay) => {
      bsStore.overlay = next
      renderBigScreenHeaderAction()
    },
    selectAccount: (id: string) => {
      void Promise.resolve(actions['use-account']({ id })).catch(fail)
    },
    signInMicrosoft: () => {
      void Promise.resolve(actions['sign-in-microsoft']({})).catch(fail)
    },
    cancelMicrosoft: (id?: string) => {
      void Promise.resolve(actions['cancel-microsoft']({ id: id || '' })).catch(fail)
    },
    addOffline: async (name: string) => {
      try {
        await apiCall('addOffline', { name })
        notify(`已创建离线账号：${name}`)
      } catch (error) {
        fail(error)
        throw error
      }
    },
    selectInstance: (id: string) => {
      bsStore.selectedId = id
      void Promise.resolve(actions['select']({ id })).catch(fail)
    },
    manageInstance: (id: string) => {
      void Promise.resolve(actions['open-instance']({ id, section: 'overview' })).catch(fail)
    },
    launch: () => {
      void Promise.resolve(actions['launch']({})).catch(fail)
    },
    stopGame: (id: string) => {
      void Promise.resolve(actions['stop-game']({ id })).catch(fail)
    },
    selectWallpaper: (id: string) => {
      if (bsStore.library.selectedId === id) return
      bsStore.library.selectedId = id
      applyEffectiveAccent()
      void apiCall('wallpaperSelect', { id }).catch(fail)
    },
    syncWe: async () => {
      if (bsStore.busyWallpaper) return
      bsStore.busyWallpaper = true
      try {
        const res = await apiCall('wallpaperSyncWe')
        bsStore.library = res.library
        applyEffectiveAccent()
        notify(res.message)
      } catch (error) {
        fail(error)
      } finally {
        bsStore.busyWallpaper = false
      }
    },
    importLocal: async () => {
      if (bsStore.busyWallpaper) return
      bsStore.busyWallpaper = true
      try {
        const res = await apiCall('wallpaperImportLocal')
        if (res) {
          bsStore.library = res.library
          applyEffectiveAccent()
          notify(res.message)
        }
      } catch (error) {
        fail(error)
      } finally {
        bsStore.busyWallpaper = false
      }
    },
    deleteLocal: async (id: string) => {
      try {
        bsStore.library = await apiCall('wallpaperDeleteLocal', { id })
        applyEffectiveAccent()
        notify('已移除本地壁纸')
      } catch (error) {
        fail(error)
      }
    },
    ensureArtwork: (id: string) => ensureBigScreenArtwork(id),
    openWeStage: async (
      projectPath: string,
      wallpaperId?: string,
      properties?: Record<string, unknown>,
    ) => {
      try {
        const res = await apiCall('weStageOpen', { projectPath, wallpaperId, properties })
        return Boolean(res?.active)
      } catch (error) {
        fail(error)
        return false
      }
    },
    snapshotWeStage: async (maxWidth?: number) => {
      try {
        const res = await apiCall('weStageSnapshot', maxWidth ? { maxWidth } : undefined)
        return res?.dataUrl || null
      } catch {
        return null
      }
    },
    closeWeStage: async (hideOnly = false) => {
      await apiCall('weStageClose', { hideOnly }).catch(() => {})
    },
    updateWallpaperSettings: async (
      id: string,
      values: Record<string, unknown>,
      opts?: { applyNative?: boolean; weProperties?: Record<string, unknown>; reset?: boolean },
    ) => {
      if (!bsStore.library.settings) bsStore.library.settings = {}
      if (opts?.reset) {
        delete bsStore.library.settings[id]
      } else {
        const merged = { ...(bsStore.library.settings[id] || {}) }
        for (const [k, v] of Object.entries(values)) {
          if (v === null || v === undefined) delete merged[k]
          else merged[k] = v
        }
        bsStore.library.settings[id] = merged
      }
      applyEffectiveAccent()
      try {
        await apiCall('wallpaperUpdateSettings', {
          id,
          values,
          reset: Boolean(opts?.reset),
          applyNative: Boolean(opts?.applyNative),
          weProperties: opts?.weProperties,
        })
      } catch (error) {
        fail(error)
      }
    },
    pickWallpaperPropertyFile: async (title?: string) => {
      try {
        const res = await apiCall('wallpaperPickPropertyFile', { title })
        return res?.path || null
      } catch (error) {
        fail(error)
        return null
      }
    },
    syncThemeAccent: () => applyEffectiveAccent(),
  },
}).mount(bigScreenRoot)

function renderWindowControls(maximized: boolean | null) {
  const controls = document.getElementById('window-controls')!
  const visible = typeof maximized === 'boolean'
  controls.hidden = !visible
  document.documentElement.toggleAttribute('data-window-controls', visible)
  controls.toggleAttribute('data-maximized', maximized === true)
  document.documentElement.toggleAttribute('data-window-maximized', maximized === true)
  const toggle = controls.querySelector<HTMLButtonElement>('[data-command="toggle-maximize"]')!
  const label = maximized ? '还原窗口' : '最大化'
  toggle.setAttribute('aria-label', label)
  toggle.title = label
}

function renderAccountPanel() {
  if (!accountPanel.matches(':popover-open')) return
  const focus = rememberFocus(accountPanel)
  const scroll = accountPanel.scrollTop
  paint(accountPanel, viewAccountPanel())
  accountPanel.scrollTop = scroll
  restoreFocus(accountPanel, focus)
  const input = accountPanel.querySelector<HTMLInputElement>('[data-player-name]')
  if (input) syncOfflineName(input)
}

function syncOfflineName(input: HTMLInputElement) {
  const id = input.dataset.playerName
  const container = input.closest<HTMLElement>('#account-panel, .home-account-card, .pz-side-card') || accountPanel
  const label = container.querySelector(
    `.account-choice[data-id="${CSS.escape(id ?? '')}"] [data-account-name]`,
  )
  if (!label) return
  const draft = input.value.trim()
  const saved = state.accounts.find((item) => item.id === id)?.name || ''
  label.textContent = /^[A-Za-z0-9_]{1,16}$/.test(draft) ? draft : saved
}

function refreshOfflineNames() {
  for (const container of [
    accountPanel,
    page.querySelector<HTMLElement>('.home-account-card'),
    page.querySelector<HTMLElement>('.pz-side-card'),
  ].filter(Boolean) as HTMLElement[]) {
    if (container === accountPanel && !accountPanel.matches(':popover-open')) continue
    const input = container.querySelector<HTMLInputElement>('[data-player-name]')
    if (!input) continue
    for (const row of container.querySelectorAll<HTMLElement>('.account-choice')) {
      const player = state.accounts.find((item) => item.id === row.dataset.id)
      const name = row.querySelector('[data-account-name]')
      if (!player || !name) continue
      name.textContent = player.name
      if (row.dataset.id === input.dataset.playerName && document.activeElement !== input)
        input.value = player.name
    }
    syncOfflineName(input)
  }
}

function showAccounts() {
  ui.homeExplore = false
  ui.homeAccountOpen = true
  if (ui.route !== 'home') go('home')
  else render()
  requestAnimationFrame(() => {
    const card = page.querySelector<HTMLElement>('.pz-side-card, .home-account-card')
    card?.querySelector<HTMLElement>('.pz-side-acc-layer button, .pz-side-acc-layer input')?.focus({ preventScroll: true })
  })
}

function applyCustomAccent(accent: string, isDark: boolean) {
  const root = document.documentElement
  if (!/^#[0-9a-f]{6}$/i.test(accent)) {
    root.style.removeProperty('--accent')
    root.style.removeProperty('--accent-text')
    root.style.removeProperty('--accent-wash')
    root.style.removeProperty('--accent-ink')
    return
  }
  const r = parseInt(accent.slice(1, 3), 16)
  const g = parseInt(accent.slice(3, 5), 16)
  const b = parseInt(accent.slice(5, 7), 16)
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  root.style.setProperty('--accent', accent)
  root.style.setProperty('--accent-wash', `rgba(${r}, ${g}, ${b}, ${isDark ? 0.18 : 0.13})`)
  root.style.setProperty('--accent-ink', luminance > 0.54 ? '#000000' : '#ffffff')
  root.style.setProperty(
    '--accent-text',
    isDark
      ? `color-mix(in srgb, ${accent} 82%, #ffffff)`
      : `color-mix(in srgb, ${accent} 82%, #000000)`,
  )
}

function syncNavPosition(position: 'top' | 'bottom') {
  const changed = document.documentElement.dataset.nav !== position
  document.documentElement.dataset.nav = position
  const target = position === 'top' ? headerNavSlot : appFooter
  if (navigation.parentElement !== target) {
    if (position === 'top') target.appendChild(navigation)
    else target.prepend(navigation)
  }
  if (changed) {
    requestAnimationFrame(() => {
      navigationView?.reposition()
      requestAnimationFrame(() => navigationView?.reposition())
    })
  }
}

function applyEffectiveAccent() {
  if (!state) return
  const s = state.settings
  const resolvedTheme =
    s.theme === 'system' ? (motionTheme.matches ? 'dark' : 'light') : s.theme
  const isDark = resolvedTheme === 'dark'
  bsStore.globalAccent = s.accent
  bsStore.isDark = isDark
  let effective = s.accent
  if (s.bigScreen) {
    const activeId = bsStore.library.selectedId || 'builtin:pixel-obsidian'
    const wpAccent = activeId ? bsStore.library.settings?.[activeId]?.themeAccent : undefined
    if (typeof wpAccent === 'string' && /^#[0-9a-f]{6}$/i.test(wpAccent.trim())) {
      effective = wpAccent.trim().toLowerCase()
    }
  }
  document.documentElement.dataset.accent = /^#[0-9a-f]{6}$/i.test(effective) ? 'custom' : effective
  applyCustomAccent(effective, isDark)
}

function applyTheme() {
  const s = state.settings
  const resolvedTheme =
    s.theme === 'system' ? (motionTheme.matches ? 'dark' : 'light') : s.theme
  document.documentElement.dataset.theme = resolvedTheme
  document.documentElement.dataset.background = s.background
  syncNavPosition(s.navPosition === 'bottom' ? 'bottom' : 'top')
  applyEffectiveAccent()
  const atmosphere = document.querySelector<HTMLElement>('.atmosphere')!
  atmosphere.style.backgroundImage =
    s.background === 'image' && backgroundValue ? `url("${backgroundValue}")` : ''
  dotMatrix?.configure(s.bgMotion || 'drs', !s.bigScreen && s.background === 'glass')
  syncBigScreenState()
}

function rememberFocus(root: HTMLElement) {
  const el = document.activeElement
  if (!el || !root.contains(el)) return null
  const keys = ['id', 'data-field', 'data-action', 'data-route', 'data-id', 'data-type']
  const attributes = keys
    .filter((key) => el.hasAttribute(key))
    .map((key) => `[${key}="${CSS.escape(el.getAttribute(key)!)}"]`)
    .join('')
  if (!attributes) return null
  const input = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null
  const selection: RememberedFocus['selection'] = input ? [input.selectionStart, input.selectionEnd] : null
  const value = input && ['text', 'search', 'url', 'password'].includes(input.type) ? input.value : undefined
  return { attributes, selection, value }
}

function restoreFocus(root: HTMLElement, remembered: RememberedFocus | null, preserveInput = true) {
  if (!remembered) return
  const el = root.querySelector<HTMLElement>(remembered.attributes)
  if (!el || el.matches(':disabled')) return
  el.focus({ preventScroll: true })
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return
  if (preserveInput && remembered.value !== undefined) el.value = remembered.value
  if (remembered.selection?.[0] != null) el.setSelectionRange(...remembered.selection)
}

function animateInstanceRipple(button: HTMLButtonElement, { clientX, clientY }: PointerEvent) {
  instanceRipple?.cancel()
  const bounds = button.getBoundingClientRect()
  const x = clientX - bounds.left
  const y = clientY - bounds.top
  const diameter = 2 * Math.hypot(Math.max(x, bounds.width - x), Math.max(y, bounds.height - y))
  const wave = document.createElement('span')
  wave.className = 'instance-ripple'
  Object.assign(wave.style, {
    left: x + 'px',
    top: y + 'px',
    width: diameter + 'px',
    height: diameter + 'px',
  })
  const motion = getComputedStyle(button)
  const spring = motion.getPropertyValue('--spring').trim()
  const easeOut = motion.getPropertyValue('--ease-out').trim()
  button.append(wave)
  const ripple = wave.animate(
    [
      { transform: 'translate(-50%, -50%) scale(.02)', opacity: 1, easing: spring },
      { transform: 'translate(-50%, -50%) scale(1)', opacity: 0.45, offset: 0.72, easing: easeOut },
      { transform: 'translate(-50%, -50%) scale(1)', opacity: 0 },
    ],
    { duration: instanceRippleDuration },
  )
  instanceRipple = ripple
  const cleanup = () => {
    wave.remove()
    if (instanceRipple === ripple) instanceRipple = null
  }
  void ripple.finished.then(cleanup, cleanup)
}

function releaseInstancePress(event?: Event) {
  if (!instancePress || (event instanceof PointerEvent && event.pointerId !== instancePress.id)) return
  const { button } = instancePress
  instancePress = null
  setInstancePress(button, false)
}

function waitForInstanceReturn(button: HTMLButtonElement) {
  const effect = instanceRipple?.effect
  const ripple =
    effect instanceof KeyframeEffect && effect.target?.parentElement === button ? instanceRipple : null
  const remaining = ripple ? instanceRippleDuration - Number(ripple.currentTime ?? 0) : 0
  return new Promise<boolean>((resolve) => {
    const finish = (selected: boolean) => {
      clearTimeout(timer)
      finishInstanceReturn = null
      resolve(selected)
    }
    const timer = setTimeout(finish, Math.max(instanceReturnFallback, remaining - instanceReturnLead), true)
    finishInstanceReturn = finish
  })
}

let pageScrollIdleTimer: ReturnType<typeof setTimeout> | undefined

function markPageScrolling() {
  document.documentElement.toggleAttribute('data-page-at-top', page.scrollTop <= 0.5)
  document.documentElement.setAttribute('data-page-scrolling', '')
  clearTimeout(pageScrollIdleTimer)
  pageScrollIdleTimer = setTimeout(() => {
    document.documentElement.removeAttribute('data-page-scrolling')
  }, 600)
}

function updateBackToTop() {
  document.documentElement.toggleAttribute('data-page-scrolled', page.scrollTop > 4)
  document.documentElement.toggleAttribute('data-page-at-top', page.scrollTop <= 0.5)
  const suppressed = ui.route === 'download-auto' || ui.route.startsWith('settings-')
  const visible = !suppressed && page.scrollTop > 120
  if (!visible && document.activeElement === backToTop) page.focus({ preventScroll: true })
  backToTop.hidden = !visible
}

function watchVersionPicker(picker: Element | null) {
  const sentinel = picker?.querySelector('.version-more')
  if (!sentinel) return
  const versions = pickerVersions()
  pickerObserver = new IntersectionObserver(
    ([intersection]) => {
      if (!intersection?.isIntersecting || !sentinel.isConnected) return
      const start = ui.versionLimit
      ui.versionLimit = Math.min(start + 40, versions.length)
      render()
    },
    { root: picker, rootMargin: '0px 0px 72px 0px' },
  )
  pickerObserver.observe(sentinel)
}

function watchCatalogue(entry?: CatalogueEntry) {
  catalogueObserver.disconnect()
  const status = page.querySelector('#catalogue-status')
  if (status && entry && !entry.loading && nextCatalogueSources(entry).length) {
    catalogueObserver.observe(status)
  }
}

function updateCatalogueWindow(entry: CatalogueEntry, scrollTop?: number) {
  const rows = document.getElementById('catalogue-rows')
  if (!rows) return
  const list = rows.parentElement!
  const count = entry.projects.length
  list.hidden = count === 0
  rows.style.height = ''
  if (!count) {
    vueRender(null, rows)
    if (scrollTop !== undefined) page.scrollTop = scrollTop
    return
  }
  const content = catalogueRows(entry, ui.route.slice(9) as ResourceType)
  paint(rows, content)
  watchArtwork(rows)
  if (scrollTop !== undefined) page.scrollTop = scrollTop
}

function scheduleCatalogueWindow() {
  // Catalogue rows render in normal flow to support smooth accordion drawers without scroll re-renders.
}

function render({
  focus = false,
  preserveInput = true,
  scrollTop = focus ? 0 : page.scrollTop,
}: { focus?: boolean; preserveInput?: boolean; scrollTop?: number } = {}) {
  if (!state) return
  const remembered = focus ? null : rememberFocus(page)
  const previousPicker = page.querySelector('.version-picker')
  if (previousPicker && !focus) ui.pickerScroll = previousPicker.scrollTop
  pickerObserver?.disconnect()
  artworkObserver.disconnect()
  if (ui.route === 'tasks' || ui.route === 'pack-install') updateDownloads()
  else if (ui.route === 'public-servers') {
    paint(page, <PublicServers instances={state.instances} versions={ui.manifest?.versions ?? []} selected={visibleSelectedId()}
      launching={state.launching} join={joinPublicServer} install={installAndJoinPublic} />, ui.route)
  } else paint(page, ui.route === 'skins' ? <SkinPage account={account()} notify={notify} /> :
    view((project) => currentProjectDialog(project, 'modpack'), setHomeExplore), ui.route)
  if (ui.route === 'home') {
    const instances = page.querySelector('.home-instances-list')
    if (focus && instances) instances.scrollLeft = ui.homeInstancesScroll
    bindHeroGlass(page)
    void refreshHomeStats(visibleSelectedId(), focus)
  }
  const picker = page.querySelector('.version-picker')
  if (picker) picker.scrollTop = ui.pickerScroll
  const catalogue = catalogueTabs.get(ui.route)?.entry
  if (catalogue) updateCatalogueWindow(catalogue, scrollTop)
  else page.scrollTop = scrollTop
  if (focus) page.focus({ preventScroll: true })
  else restoreFocus(page, remembered, preserveInput)
  if (!catalogue) watchArtwork(page)
  watchVersionPicker(picker)
  watchCatalogue(catalogue)
  updateBackToTop()
  renderTasksBadge()
  syncAllSegmentedControls()
}

function setElementLoading(el: HTMLElement, label = '加载中', small = true) {
  const span = document.createElement('span')
  span.className = small ? 'pixel-loader is-sm' : 'pixel-loader'
  span.setAttribute('role', 'status')
  span.setAttribute('aria-label', label)
  for (let i = 0; i < 5; i++) {
    const dot = document.createElement('i')
    dot.setAttribute('aria-hidden', 'true')
    span.append(dot)
  }
  el.replaceChildren(span)
}

const slideEase = 'cubic-bezier(0.22, 1, 0.36, 1)'
const topNavOrder = ['home', 'download-auto', 'settings-launch', 'skins']
const secondaryMenuGroups = new Set(['download', 'settings', 'instance'])
let lastRouteDir: 1 | -1 = 1

function routeDirection(fromRoute: string, toRoute: string): 1 | -1 {
  if (fromRoute === 'tasks' && toRoute === 'pack-install') return 1
  if (fromRoute === 'pack-install' && toRoute === 'tasks') return -1
  if (toRoute === 'tasks') return 1
  if (fromRoute === 'tasks') return -1
  const fromNav = topNavOrder.indexOf(pageGroup(fromRoute))
  const toNav = topNavOrder.indexOf(pageGroup(toRoute))
  if (fromNav !== toNav) return toNav > fromNav ? 1 : -1
  if (toRoute === 'home') return -1
  if (fromRoute === 'home') return 1
  if (fromRoute === 'instances' && toRoute.startsWith('instance-')) return -1
  if (fromRoute.startsWith('instance-') && toRoute === 'instances') return -1
  const fromGroup = fromRoute.split('-', 1)[0]
  const toGroup = toRoute.split('-', 1)[0]
  if (fromGroup === toGroup && secondaryMenuGroups.has(toGroup)) return -1
  return 1
}

function enterHeading(dir: 1 | -1 = 1) {
  if (reducedMotion.matches) return
  const heading = page.querySelector('.heading, .tasks-heading')
  if (!heading) return
  heading.animate(
    [
      { opacity: 0, translate: `${dir * 12}px 0` },
      { opacity: 1, translate: '0 0' },
    ],
    { duration: 240, easing: slideEase, fill: 'backwards' },
  )
}

function enterSubpageElements(elements: Element[], sidebar = false, dir: 1 | -1 = 1) {
  if (reducedMotion.matches) return
  const dx = dir * (sidebar ? 17 : 24)
  const visible = elements.filter((element) => !element.matches('[hidden], :empty, .is-covered'))
  visible.forEach((element, index) => {
    const delay = sidebar ? 14 + Math.min(index, 8) * 22 : 20 + Math.min(index, 6) * 32
    if (sidebar) {
      element.animate(
        [
          { opacity: 0, translate: `${dx}px 0` },
          { opacity: 1, translate: '0 0' },
        ],
        { duration: 260, delay, easing: slideEase, fill: 'backwards' },
      )
    } else {
      element.animate(
        [
          { opacity: 0, transform: `translateX(${dx}px)` },
          { opacity: 1, transform: 'translateX(0)' },
        ],
        { duration: 290, delay, easing: slideEase, fill: 'backwards' },
      )
    }
  })
}

function enterHomePage(dir: 1 | -1 = 1) {
  if (reducedMotion.matches) return
  const home = page.querySelector('.pz-home')
  if (!home) return
  const blocks: Element[] = []
  const sideCard = home.querySelector('.pz-side-card')
  if (sideCard) blocks.push(sideCard)
  const launchCard = home.querySelector('.pz-launch-card')
  if (launchCard) blocks.push(launchCard)
  const discover = home.querySelector('.pz-discover-deck')
  if (discover) blocks.push(discover)
  enterSubpageElements(blocks, false, dir)
}

function enterStandalonePage(dir: 1 | -1 = 1) {
  if (reducedMotion.matches) return
  enterHeading(dir)
  const root =
    page.children.length === 1 && page.firstElementChild?.matches('section, div')
      ? page.firstElementChild
      : page
  const blocks = [...root.children]
    .filter((child) => !child.matches('.heading, .tasks-heading, [hidden], :empty'))
    .flatMap((child) => (child.matches('.stack, .two-col, .tile-grid, .tasks-layout') ? [...child.children] : [child]))
  if (blocks.length) enterSubpageElements(blocks, false, dir)
}

async function getManifest(force = false) {
  if (manifestRequest) return manifestRequest
  ui.manifestError = ''
  if (force) ui.manifest = null
  if (!ui.manifest) {
    manifestRequest = apiCall('manifest', { force })
      .then((manifest) => {
        ui.manifest = manifest
        ui.version ||= ui.manifest.latest.release
        if (ui.route === 'download-auto' && ui.loader !== 'vanilla') void getLoaders()
      })
      .catch((error) => {
        ui.manifestError = errorMessage(error)
      })
    await manifestRequest
    manifestRequest = null
  }
  if (ui.route === 'download-auto' || ui.route === 'public-servers' || catalogueTabs.has(ui.route)) render()
}

async function getLoaders() {
  const request = ++latestLoaderRequest
  ui.loaderVersions = null
  ui.loaderVersion = ''
  ui.loaderError = ''
  render({ preserveInput: false })
  if (!ui.version || ui.loader === 'vanilla') return
  try {
    const list = await apiCall('loaderVersions', { version: ui.version, loader: ui.loader })
    if (request !== latestLoaderRequest) return
    ui.loaderVersions = list
    ui.loaderVersion = list[0]?.id || ''
  } catch (error) {
    if (request !== latestLoaderRequest) return
    ui.loaderError = errorMessage(error)
  }
  if (ui.route === 'download-auto') render()
}

interface CatalogueFilterOptions {
  version?: string
  category?: string
  categories?: string[]
  loader?: string
  sort?: CatalogueSort
  platform?: '' | ResourceSite
}

function normalizeCategories(category = '', categories?: string[]) {
  const list = Array.isArray(categories) ? categories : category ? category.split(',') : []
  return [...new Set(list.map((s) => s.trim()).filter(Boolean))].sort()
}

function catalogueCacheKey(
  query: string,
  version: string,
  categories: string[],
  loader: string,
  sort: CatalogueSort,
  platform: '' | ResourceSite,
) {
  return JSON.stringify([query, version, categories.join(','), loader, sort, platform])
}

function newCatalogueEntry(
  query: string,
  version = '',
  category = '',
  categories?: string[],
  loader = '',
  sort: CatalogueSort = '',
  platform: '' | ResourceSite = '',
): CatalogueEntry {
  const normalized = normalizeCategories(category, categories)
  return {
    query,
    version,
    category: normalized[0] || '',
    categories: normalized,
    loader,
    sort,
    platform,
    results: new Map(),
    alternateProjects: new Map(),
    projects: [],
    scroll: 0,
    started: false,
    loading: false,
    sources: {
      modrinth: { offset: 0, total: null, error: '' },
      curseforge: { offset: 0, total: null, error: '' },
    },
  }
}

function selectCatalogue(
  tab: CatalogueTab,
  query: string,
  { version = '', category = '', categories, loader = '', sort = '', platform = '' }: CatalogueFilterOptions = {},
) {
  const normalized = normalizeCategories(category, categories)
  const key = catalogueCacheKey(query, version, normalized, loader, sort, platform)
  const entry = tab.cache.get(key) ?? newCatalogueEntry(query, version, category, normalized, loader, sort, platform)
  tab.cache.delete(key)
  tab.cache.set(key, entry)
  if (tab.cache.size > 12) tab.cache.delete(tab.cache.keys().next().value!)
  tab.entry = entry
}

function searchCatalogue(query: string, options: CatalogueFilterOptions = {}) {
  const tab = catalogueTabs.get(ui.route)
  if (!tab) return
  const prev = tab.entry
  const nextVersion = options.version !== undefined ? options.version : prev.version
  const nextCategories =
    options.categories !== undefined
      ? options.categories
      : options.category !== undefined
        ? normalizeCategories(options.category)
        : prev.categories
  const nextLoader = options.loader !== undefined ? options.loader : prev.loader
  const nextSort = options.sort !== undefined ? options.sort : prev.sort
  const nextPlatform = options.platform !== undefined ? options.platform : prev.platform
  tab.draft = query
  prev.scroll = page.scrollTop
  selectCatalogue(tab, query.trim(), {
    version: nextVersion,
    categories: nextCategories,
    loader: nextLoader,
    sort: nextSort,
    platform: nextPlatform,
  })
  if (!tab.entry.started) return getCatalogue()
  render({ preserveInput: false, scrollTop: tab.entry.scroll })
}

async function getCatalogue(retry = false) {
  const type = ui.route.slice(9) as ResourceType
  const entry = catalogueTabs.get(ui.route)?.entry
  if (!entry || entry.loading) return
  const sources = nextCatalogueSources(entry, retry)
  if (!sources.length) return
  const sync = () => {
    if (catalogueTabs.get(ui.route)?.entry !== entry) return
    render()
  }
  const wasEmpty = entry.projects.length === 0
  entry.started = true
  entry.loading = true
  for (const [, source] of sources) source.error = ''
  sync()
  const batches = await Promise.all(
    sources.map(async ([platform, source]) => {
      try {
        const { results, total, consumed } = await apiCall('projectSearch', {
          type,
          platform,
          query: entry.query,
          offset: source.offset,
          version: entry.version,
          category: entry.category,
          categories: entry.categories,
          loader: entry.loader,
          sort: entry.sort,
        })
        source.offset += consumed
        source.total = consumed ? total : source.offset
        return results
      } catch (error) {
        source.error = errorMessage(error)
        return [] as ResourceProject[]
      }
    }),
  )
  const fetched = batches.flat()
  const alternates = await fetchUnmatchedAlternates(entry, fetched, type)
  for (const batch of batches) {
    if (batch.length) addCatalogueProjects(entry, batch, type)
  }
  applyResolvedAlternates(entry, alternates)
  entry.loading = false
  sync()
  if (wasEmpty && entry.projects.length > 0 && catalogueTabs.get(ui.route)?.entry === entry) {
    const list = page.querySelector('#catalogue-results')
    if (list) enterSubpageElements([list], false, lastRouteDir)
  }
}

const checkedAlternates = new WeakSet<ResourceProject>()

async function fetchUnmatchedAlternates(
  entry: CatalogueEntry,
  fetched: ResourceProject[],
  type: ResourceType,
): Promise<Record<string, ResourceProject>> {
  if (!fetched.length) return {}
  const pending = fetched.filter((project) => {
    const key = project.platform + ':' + project.id
    if (entry.results.has(key) || checkedAlternates.has(project)) return false
    const hasPeerInBatch = fetched.some(
      (other) => other !== project && other.platform !== project.platform && samePublishedProject(other, project, type),
    )
    if (hasPeerInBatch) return false
    const hasPeerInEntry = entry.projects.some(
      (row) => row.platform !== project.platform && samePublishedProject(row, project, type),
    )
    return !hasPeerInEntry
  })
  if (!pending.length) return {}
  for (const project of pending) checkedAlternates.add(project)
  try {
    return await apiCall('projectAlternates', {
      type,
      projects: pending.map((p) => ({
        id: p.id,
        platform: p.platform,
        slug: p.slug,
        title: p.title,
        rawTitle: p.rawTitle,
      })),
    })
  } catch {
    return {}
  }
}

function applyResolvedAlternates(entry: CatalogueEntry, matches: Record<string, ResourceProject>) {
  for (const project of entry.projects) {
    if (entry.alternateProjects.has(project)) continue
    const alt = matches[project.platform + ':' + project.id]
    if (!alt) continue
    entry.alternateProjects.set(project, alt)
    project.source = 'Modrinth / CurseForge'
    if (alt.categories?.length) {
      project.categories = [...new Set([...(project.categories || []), ...alt.categories])]
    }
    if (alt.games?.length) {
      project.games = [...new Set([...(project.games || []), ...alt.games])]
    }
    if (entry.drawer?.project === project) {
      entry.drawer.alternate = alt
    }
  }
}

const fileListKey = (id: string | null, type: ResourceType) => JSON.stringify([id, type])
let fileRead = 0

function showCachedFiles(type: ResourceType) {
  const key = fileListKey(ui.instance, type)
  ui.files = fileLists.get(key) || []
  ui.filesStatus = fileLists.has(key) ? '' : '正在读取文件…'
}

async function getFiles() {
  const type = currentFileType()
  if (!type || !currentInstance()) return
  const route = ui.route
  const id = ui.instance
  const key = fileListKey(id, type)
  const read = ++fileRead
  const isCurrent = () =>
    read === fileRead && ui.route === route && ui.instance === id && currentFileType() === type
  try {
    let files = await apiCall('files', { id, type })
    if (read !== fileRead) return
    const fileKey = (file: Pick<InstalledFile, 'name' | 'size' | 'mtimeMs'>) =>
      JSON.stringify([file.name, file.size, file.mtimeMs])
    if (type === 'mod') {
      const cached = new Map((fileLists.get(key) || []).filter((file) => file.mods).map((file) => [fileKey(file), file.mods]))
      files = files.map((file) => {
        const mods = cached.get(fileKey(file))
        return mods ? { ...file, mods } : file
      })
    }
    const publishFiles = (list: InstalledFile[]) => {
      fileLists.delete(key)
      fileLists.set(key, list)
      if (fileLists.size > 24) fileLists.delete(fileLists.keys().next().value!)
      if (!isCurrent() || (!ui.filesStatus && JSON.stringify(ui.files) === JSON.stringify(list))) return
      ui.files = list
      ui.filesStatus = ''
      render()
    }
    publishFiles(files)
    if (type === 'mod' && files.some((file) => !file.mods)) {
      void apiCall('modMetadata', { id }).then((metadata) => {
        if (read !== fileRead) return
        const byFile = new Map(metadata.map((file) => [fileKey(file), file.mods]))
        publishFiles(files.map((file) => ({ ...file, mods: byFile.get(fileKey(file)) ?? file.mods })))
      }).catch(() => {})
    }
    return
  } catch (error) {
    if (!isCurrent()) return
    ui.filesStatus = errorMessage(error)
  }
  render()
}

let sakuraPollTimer: ReturnType<typeof setInterval> | undefined

function pickDefaultSakuraSelections(sk: SakuraState | null) {
  if (!sk) return
  const tcpTunnels = (sk.tunnels || []).filter((t) => t.tunnelType === 'tcp')
  if (sk.activeTunnelId) {
    ui.sakuraSelectedTunnel = sk.activeTunnelId
  } else if (!tcpTunnels.some((t) => t.id === ui.sakuraSelectedTunnel)) {
    ui.sakuraSelectedTunnel = tcpTunnels[0]?.id || 0
  }
  const userLevel = sk.user?.groupLevel ?? 0
  const unverified = sk.user ? sk.user.realname === 0 : false
  const eligible = (sk.nodes || []).filter(
    (n) => n.allowCreate && !n.offline && n.vip <= userLevel && (!unverified || !n.mainland),
  )
  const fallback = (sk.nodes || []).filter((n) => n.allowCreate && !n.offline && n.vip <= userLevel)
  const pool = eligible.length ? eligible : fallback.length ? fallback : sk.nodes || []
  if (!pool.some((n) => n.id === ui.sakuraNewNodeId)) {
    ui.sakuraNewNodeId = pool[0]?.id || 0
  }
}

function syncSakuraPolling() {
  const active =
    ui.route === 'settings-multiplayer' &&
    Boolean(ui.sakura && (ui.sakura.running || ui.sakura.downloading))
  if (active && !sakuraPollTimer) {
    sakuraPollTimer = setInterval(() => {
      if (ui.route !== 'settings-multiplayer') {
        clearInterval(sakuraPollTimer)
        sakuraPollTimer = undefined
        return
      }
      void refreshSakuraState()
    }, 1200)
  } else if (!active && sakuraPollTimer) {
    clearInterval(sakuraPollTimer)
    sakuraPollTimer = undefined
  }
}

async function refreshSakuraState() {
  try {
    const next = await apiCall('sakuraState')
    const changed = JSON.stringify(next) !== JSON.stringify(ui.sakura)
    ui.sakura = next
    pickDefaultSakuraSelections(next)
    syncSakuraPolling()
    if (changed && ui.route === 'settings-multiplayer') render()
  } catch {
    // Keep last known snapshot on transient poll errors
  }
}

async function refreshRoom() {
  try {
    const [room, sk] = await Promise.all([
      apiCall('roomInfo'),
      apiCall('sakuraState').catch(() => ui.sakura),
    ])
    ui.room = room
    const hosted = room.host.find((item) => item.instance === visibleSelectedId()) || room.host[0]
    if (hosted && !ui.sakuraLocalPort) {
      ui.sakuraLocalPort = String(hosted.port)
    }
    if (sk) {
      ui.sakura = sk
      pickDefaultSakuraSelections(sk)
      if (sk.running) ui.mpTab = 'host'
    }
    syncSakuraPolling()
    if (ui.route === 'settings-multiplayer') render()
    // Auto-load SakuraFrp account info & tunnels when a saved token exists
    if (sk && sk.hasToken && !sk.user && !ui.sakuraBusy) {
      ui.sakuraBusy = true
      if (ui.route === 'settings-multiplayer') render()
      try {
        const refreshed = await apiCall('sakuraRefresh')
        ui.sakura = refreshed
        pickDefaultSakuraSelections(refreshed)
      } catch {
        // Error is captured inside sakura snapshot
      } finally {
        ui.sakuraBusy = false
        syncSakuraPolling()
        if (ui.route === 'settings-multiplayer') render()
      }
    }
  } catch (error) {
    fail(error)
  }
}

const launchSettingsVisible = () => ['settings-launch', 'instance-config'].includes(ui.route)

async function refreshLaunchInfo() {
  const id = ui.route === 'instance-config' ? ui.instance : undefined
  const request = ++launchInfoRead
  try {
    const info = await apiCall('launchInfo', { id })
    if (request !== launchInfoRead || !launchSettingsVisible()) return
    ui.launchInfo = info
    render()
  } catch (error) {
    if (request === launchInfoRead && launchSettingsVisible()) fail(error)
  }
}

function refreshJavaList(force = false) {
  if (javaListRequest || (!force && ui.javaRuntimes)) return javaListRequest
  ui.javaStatus = '正在检测 Java…'
  if (force && launchSettingsVisible()) render()
  javaListRequest = apiCall('listJava', force ? { refresh: true } : undefined)
    .then((items) => {
      ui.javaRuntimes = items
      ui.javaStatus = items.length ? '' : '未检测到本地 Java，安装游戏时会下载相应版本。'
    })
    .catch((error) => {
      ui.javaStatus = '检测 Java 失败：' + errorMessage(error)
    })
    .finally(() => {
      javaListRequest = null
      if (launchSettingsVisible()) render()
    })
  return javaListRequest
}

let newsReturnScroll = 0

function go(route: string) {
  if (ui.route === route) {
    if (route === 'home') {
      if (bsStore.overlay) {
        bsStore.overlay = ''
        renderBigScreenHeaderAction()
      }
      if (ui.homeExplore) setHomeExplore(false)
      page.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
    }
    return
  }
  const fromRoute = ui.route
  if (route === 'tasks' && fromRoute !== 'tasks') {
    if (fromRoute !== 'pack-install') {
      ui.tasksReturn = fromRoute
    } else if (ui.packReturn && ui.packReturn !== 'tasks' && ui.packReturn !== 'pack-install') {
      ui.tasksReturn = ui.packReturn
    }
  }
  const dir = routeDirection(fromRoute, route)
  lastRouteDir = dir
  const returningFromNews = ui.route === 'news' && route === 'home'
  if (ui.route === 'home' && route === 'news') newsReturnScroll = page.scrollTop
  const openingMenu = ui.route.split('-', 1)[0] !== route.split('-', 1)[0]
  const switchingDownloadTabs = ui.route.startsWith('download-') && route.startsWith('download-')
  if (ui.route === 'home') {
    ui.homeInstancesScroll = page.querySelector('.home-instances-list')?.scrollLeft ?? 0
    if (route !== 'home') ui.homeExplore = false
  }
  if (ui.route === 'instances') {
    finishInstanceReturn?.(false)
    releaseInstancePress()
    instanceRipple?.cancel()
  }
  const previous = catalogueTabs.get(ui.route)?.entry
  if (previous) previous.scroll = page.scrollTop
  if (ui.route === 'download-auto') {
    ui.installScroll = page.scrollTop
    ui.pickerScroll = page.querySelector('.version-picker')?.scrollTop || 0
  }
  ui.route = route
  if (bsStore.enabled && route !== 'home') {
    bsStore.overlay = ''
  }
  syncBigScreenState()
  if (
    route.startsWith('download-') &&
    Object.hasOwn(resourceNames, route.slice(9)) &&
    !catalogueTabs.has(route)
  ) {
    const entry = newCatalogueEntry('', '')
    const tab = {
      draft: '',
      cache: new Map([[catalogueCacheKey('', '', [], '', '', ''), entry]]),
      entry,
    }
    catalogueTabs.set(route, tab)
  }
  const entry = catalogueTabs.get(route)?.entry
  const fileType = currentFileType()
  if (fileType) {
    ui.fileQuery = ''
    showCachedFiles(fileType)
    void getFiles()
  }
  if (route === 'settings-multiplayer') void refreshRoom()
  renderNavigation()
  const savedScroll = entry?.scroll ?? (route === 'download-auto' ? ui.installScroll : returningFromNews ? newsReturnScroll : 0)
  render({ focus: true, scrollTop: switchingDownloadTabs ? 0 : savedScroll })
  if (route === 'home') {
    enterHomePage(dir)
  } else {
    const content =
      [...page.querySelectorAll<HTMLElement>('.subpage-content')].find((el) => el.style.display !== 'none') ??
      page.querySelector('.subpage-content')
    if (content) {
      if (openingMenu) {
        enterHeading(dir)
        enterSubpageElements([...page.querySelectorAll('.subpage-menu :is(.tab, .subpage-menu-label)')], true, dir)
      }
      enterSubpageElements(
        [...content.children].flatMap((child) =>
          child.matches('.stack, .two-col, .tile-grid, .se-grid') ? [...child.children] : [child],
        ),
        false,
        dir,
      )
    } else {
      enterStandalonePage(dir)
    }
  }
  if (launchSettingsVisible()) {
    void refreshLaunchInfo()
    void refreshJavaList()
  }
  if ((route === 'download-auto' || route === 'public-servers' || entry) && !ui.manifest) void getManifest()
  if (entry && !entry.started) void getCatalogue()
}

function openDialog(
  title: string,
  body: VNodeChild,
  submitLabel?: string | null,
  onSubmit: ((data: FormValues) => unknown) | null = null,
  options?: { tag?: string; hideTitle?: boolean; hideCancel?: boolean; className?: string },
) {
  if (modal.open) modal.close()
  modal.className = options?.className ?? ''
  paint(
    modal,
    <>
      <div class="dialog-deck-bar">
        <span class="dialog-deck-tag">{options?.tag || 'PIZZA · DIALOG'}</span>
        <button type="button" class="ghost dialog-deck-close" data-action="close-dialog" aria-label="关闭" title="关闭">
          <PxIcon name="close" />
        </button>
      </div>
      <div class="dialog-deck-body">
        {options?.hideTitle ? null : (
          <h2 id="dialog-heading" class="dialog-deck-title">
            {title}
          </h2>
        )}
        <form class="stack" data-form="dialog">
          {body}
          <p class="dialog-error notice-error" role="alert" hidden />
          <div class="row dialog-actions">
            {options?.hideCancel ? null : btn(submitLabel ? '取消' : '关闭', 'close-dialog')}
            {submitLabel && (
              <button type="submit" class="primary">
                {submitLabel}
              </button>
            )}
          </div>
        </form>
      </div>
    </>,
    ++dialogRevision,
  )
  modal.setAttribute('aria-labelledby', 'dialog-heading')
  modalResult = onSubmit
  modalClose = null
  modal.showModal()
}

function confirm(title: string, detail: string, label: string, action: () => unknown) {
  openDialog(title, <p>{text(detail)}</p>, label, action)
}

function queued(message: string) {
  notify(message)
}

let installDirRows: GameDir[] = []

const sameDirPath = (a: string, b: string) =>
  String(a || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase() ===
  String(b || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()

function installDirDefaultId() {
  const root = String(state.settings.installRoot || '')
  if (!root) return ''
  return installDirRows.find((item) => !item.error && sameDirPath(item.path, root))?.id || ''
}

let installDirSelection = ''
let installDirCardsRevision = 0

function installDirChip(row: GameDir | null) {
  if (!row) return <span class="idf-chip">默认托管</span>
  if (row.error) return <span class="idf-chip is-error">不可用</span>
  if (row.kind === 'empty') return <span class="idf-chip">空目录</span>
  if (row.shared === true) return <span class="idf-chip">共享文件</span>
  if (row.kind === 'parent') return <span class="idf-chip">多目录</span>
  return <span class="idf-chip">版本隔离</span>
}

function installDirCard(row: GameDir | null) {
  const value = row ? row.id : ''
  const active = installDirSelection === value
  const iconName = row ? (row.error ? 'warning' : 'folder') : 'brandCube'
  return (
    <label class={'idf-card' + (active ? ' is-active' : '') + (row?.error ? ' is-error' : '')}>
      <input
        class="idf-radio"
        type="radio"
        name="dirId"
        data-install-dir="1"
        value={value}
        checked={active}
      />
      <span class="idf-icon" aria-hidden="true">
        <PxIcon name={iconName} />
      </span>
      <span class="idf-card-main">
        <span class="idf-card-name" title={row ? row.label : 'PIZZA 默认目录'}>
          {row ? row.label : 'PIZZA 默认目录'}
        </span>
        <span class="idf-card-sub">
          {row ? (
            <>
              <span class="idf-card-path" title={row.path}>
                {row.path}
              </span>
              {row.count ? <span class="idf-card-count">· {row.count} 个版本</span> : null}
            </>
          ) : (
            <span class="idf-card-path">随启动器统一管理，自动隔离版本</span>
          )}
        </span>
      </span>
      <span class="idf-card-right">
        {installDirChip(row)}
        <span class="idf-check" aria-hidden="true" />
      </span>
    </label>
  )
}

function renderInstallDirCards() {
  const host = modal.querySelector<HTMLElement>('#install-dir-cards')
  if (!host) return
  paint(
    host,
    <>
      {installDirCard(null)}
      {installDirRows.map((row) => installDirCard(row))}
      <button type="button" class="secondary idf-browse" data-action="browse-install-dir">
        <PxIcon name="folderPlus" />
        <span>浏览其他文件夹…</span>
      </button>
    </>,
    ++installDirCardsRevision,
  )
  const radio = host.querySelector<HTMLInputElement>(
    `input[name="dirId"][value="${CSS.escape(installDirSelection)}"]`,
  )
  if (radio) radio.checked = true
}

// 点击安装后的目录选择弹窗；隔离不在此选择，默认跟随目标目录约定
function chooseInstallDir(submitLabel: string, onClose?: (() => void) | null) {
  return new Promise<{ dirId: string } | null>((resolve) => {
    void (async () => {
      installDirRows = await apiCall('rescanGameDirs')
      installDirSelection = installDirDefaultId()
      let settled = false
      openDialog(
        '选择安装目录',
        <div class="idf-cards" id="install-dir-cards" />,
        submitLabel,
        async (data) => {
          const dirId = String(data.dirId || '')
          const row = installDirRows.find((item) => item.id === dirId)
          if (row?.error) throw Error(row.error)
          if (row) {
            const probe = await apiCall('probeGameDir', { path: row.path })
            if (!probe.writable) throw Error(`目录不可写（${probe.error}），请检查权限或同步盘占用`)
          }
          settled = true
          resolve({ dirId })
        },
        { tag: 'PIZZA · 安装', className: 'install-dir-dialog', hideCancel: true },
      )
      modalClose = () => {
        onClose?.()
        if (!settled) resolve(null)
      }
      renderInstallDirCards()
    })().catch((error) => {
      fail(error)
      resolve(null)
    })
  })
}

function showPackInstallation(ids: string[]) {
  ui.packTasks = ids
  if (ui.route === 'pack-install') render({ focus: true })
  else {
    ui.packReturn = ui.route
    go('pack-install')
  }
}

function followPackInstallation(ids: string[]) {
  pendingPackTasks = ids
  showPackInstallation(ids)
  finishPackInstallation()
}

function finishPackInstallation() {
  if (!pendingPackTasks.length || modal.open) return
  const tasks = pendingPackTasks
    .map((id) => state.jobs.find((job) => job.id === id))
    .filter((job): job is Task => !!job)
  if (!tasks.length || tasks.some((task) => taskActive(task) || task.status === 'failed')) return
  pendingPackTasks = []
  const completed = tasks.findLast((task) => task.status === 'done' && task.instanceId)
  const instance = completed?.instanceId
  const join = pendingPublicJoin?.task === completed?.id ? pendingPublicJoin : null
  if (tasks.some(({ id }) => id === pendingPublicJoin?.task)) pendingPublicJoin = null
  if (!state.instances.some(({ id }) => id === instance)) return
  const select = state.selected === instance ? Promise.resolve() : apiCall('select', { id: instance })
  void select.then(() => {
    go('home')
    if (join && instance) return launchInstance(instance, join.address)
  }).catch(fail)
}

function followRetriedPack(id: string, next: string) {
  if (pendingPublicJoin?.task === id) pendingPublicJoin.task = next
  if (pendingPackTasks.includes(id)) {
    pendingPackTasks = pendingPackTasks.map((task) => (task === id ? next : task))
  }
  if (ui.route === 'pack-install') {
    showPackInstallation(ui.packTasks.map((task) => (task === id ? next : task)))
  }
  finishPackInstallation()
}

function queuePackPreview(request: Promise<PackPreview[]>) {
  request
    .then((previews) => {
      if (!previews.length) return
      const ids = new Set(
        pendingPackDialogs
          .flat()
          .map((pack) => pack.id)
          .filter(Boolean),
      )
      for (const item of modal.querySelectorAll<HTMLElement>('[data-pack]')) ids.add(item.dataset.pack!)
      const pending = previews.filter((pack) => !pack.id || !ids.has(pack.id))
      if (pending.length) pendingPackDialogs.push(pending)
      openNextPackPreview()
    })
    .catch(fail)
}

function openNextPackPreview() {
  if (modal.open || !pendingPackDialogs.length) return
  const previews = pendingPackDialogs.shift()!
  const valid = previews.filter((item): item is PackPreview & { id: string } => !!item.id)
  const completed = new Set<string>()
  const tasks: string[] = []
  openDialog(
    valid.length ? '导入整合包' : '无法导入文件',
    packPreviewBody(previews),
    valid.length ? '确认导入' : null,
    async (data) => {
      const selections = valid
        .filter(({ id }) => (valid.length === 1 || data['use-' + id]) && !completed.has(id))
        .map(({ id }) => {
          const target = data['target-' + id]
          return {
            id,
            action: target && target !== 'new' ? 'update' : 'new',
            target,
            name: data['name-' + id],
            confirmUnknown: !!data['verify-' + id],
          }
        })
      if (!selections.length) throw Error('请选择至少一个可导入的整合包')
      if (selections.some((item) => item.action === 'new')) {
        const packClose = modalClose
        const dir = await chooseInstallDir('确认导入', packClose)
        if (!dir) return
        const results = await apiCall('importPacks', {
          selections: selections.map((item) => (item.action === 'new' ? { ...item, dirId: dir.dirId } : item)),
        })
        for (const result of results) if (result.task) tasks.push(result.task)
        const failed = results.filter((result) => result.error)
        if (failed.length) {
          throw Error(failed
            .map((result) => `${valid.find((pack) => pack.id === result.id)?.label || result.id}：${result.error}`)
            .join('；'))
        }
        return
      }
      const results = await apiCall('importPacks', { selections })
      for (const result of results) {
        const row = modal.querySelector<HTMLElement>(`[data-pack="${CSS.escape(result.id)}"]`)
        if (!row) continue
        const message = row.querySelector<HTMLElement>('[data-pack-error]')!
        message.hidden = !result.error
        message.textContent = result.error || ''
        if (result.task) {
          completed.add(result.id)
          tasks.push(result.task)
          row.hidden = true
          const option = row.querySelector<HTMLInputElement>(
            'input[name="use-' + CSS.escape(result.id) + '"]',
          )
          if (option) option.checked = false
        }
      }
      if (results.some((result) => result.error))
        throw Error(completed.size ? '部分整合包已入队，请处理其余文件。' : '请检查下方的导入提示。')
    },
  )
  modal.classList.add('pack-preview')
  modal.querySelector<HTMLInputElement>('[data-new-name] input')?.focus({ preventScroll: true })
  modalClose = () => {
    void apiCall('discardPacks', { ids: valid.map(({ id }) => id) }).catch(fail)
    if (tasks.length) followPackInstallation(tasks)
  }
  for (const select of modal.querySelectorAll<HTMLSelectElement>('[data-pack-target]')) {
    select.addEventListener('change', () => {
      const pack = valid.find((item) => item.id === select.dataset.packTarget)
      if (!pack) return
      const target = pack.targets.find((item) => item.id === select.value)
      const row = select.closest<HTMLElement>('[data-pack]')!
      row.querySelector<HTMLElement>('[data-new-name]')!.hidden = !!target
      row.querySelector<HTMLElement>('[data-update-review]')!.hidden = !target
      const confirmation = row.querySelector<HTMLInputElement>(`input[name="verify-${pack.id}"]`)
      if (confirmation) confirmation.checked = false
      if (target) {
        const before = [target.release, target.version, loaderNames[target.loader]]
          .filter(Boolean)
          .join(' · ')
        const after = [pack.release, pack.version, loaderNames[pack.loader]].filter(Boolean).join(' · ')
        row.querySelector<HTMLElement>('[data-version-change]')!.textContent = `${before} → ${after}`
      }
    })
  }
}

function managePack(item: Instance, preferredVersion?: string) {
  const pack = item.pack
  if (!pack?.project) return
  let versions: ResourceVersion[] = []
  let details: Awaited<ReturnType<typeof loadRelease>> | null = null
  const loadRelease = (version: string) => apiCall('packRelease', { id: item.id, version })
  const canChange = !item.running && !item.packRecoveryNeeded && item.isolation !== false
  openDialog('整合包版本', (
    <>
      <p class="muted">已安装 {text(pack.release || item.version)} · {instanceMeta(item)}</p>
      <label class="field">
        发布版本
        <select name="version" required disabled aria-label="发布版本" />
      </label>
      <label class="field">
        安装到
        {select(canChange ? [['current', '更新当前实例'], ['new', '新建独立实例']]
          : [['new', '新建独立实例']], canChange ? 'current' : 'new', { name: 'destination' })}
      </label>
      <div data-pack-version-status="" class="muted small" role="status">
        <span class="pixel-loader is-sm" role="status" aria-label="正在读取发布版本">
          <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
        </span>
      </div>
      <div data-pack-change-risk="" class="stack" hidden>
        <p data-pack-risk-text="" class="notice-error small" />
        <label class="row small"><input type="checkbox" name="acknowledge" />继续更新此实例</label>
      </div>
      <details open><summary>更新日志</summary><p class="pack-release-notes small muted" /></details>
      {pack.platform === 'curseforge' && btn('打开 CurseForge 下载', 'open-project-file', {
        'data-pack-website': true, 'data-id': pack.project, hidden: true,
      })}
    </>
  ), '继续', async (form) => {
    const version = versions.find((row) => row.id === form.version && row.downloadable)
    if (!version) throw Error('请选择可直接下载的发布版')
    if (form.destination === 'current' && risk(version) && !form.acknowledge) {
      throw Error('请确认版本变更风险，或安装到新实例')
    }
    await apiCall('changePackVersion', { id: item.id, version: version.id, separate: form.destination === 'new' })
    queued('已加入整合包安装任务')
  })
  modal.classList.add('pack-preview')
  const form = modal.querySelector<HTMLFormElement>('form')!
  const versionInput = form.querySelector<HTMLSelectElement>('[name="version"]')!
  const destination = form.querySelector<HTMLSelectElement>('[name="destination"]')!
  const status = form.querySelector<HTMLElement>('[data-pack-version-status]')!
  const notes = form.querySelector<HTMLElement>('.pack-release-notes')!
  const riskBox = form.querySelector<HTMLElement>('[data-pack-change-risk]')!
  const acknowledgement = riskBox.querySelector<HTMLInputElement>('input')!
  const riskText = riskBox.querySelector<HTMLElement>('[data-pack-risk-text]')!
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!
  const website = form.querySelector<HTMLButtonElement>('[data-pack-website]')
  const installed = () => versions.find((row) => row.id === pack.releaseId)
  const risk = (version: ResourceVersion) => {
    if (version.id === pack.releaseId) return ''
    const row = details?.id === version.id ? details : version
    const reasons = []
    if (row.games?.length && !row.games.includes(item.version)) reasons.push('更换 Minecraft 版本')
    if (row.loaders?.length && !row.loaders.includes(item.loader)) reasons.push('更换模组加载器')
    if (Date.parse(row.updated || '') < Date.parse(installed()?.updated || '')) reasons.push('降级整合包')
    return reasons.length ? reasons.join('、') + '可能影响存档兼容。' : ''
  }
  const selectedVersion = () => versions.find((row) => row.id === versionInput.value)
  const updateDestination = () => {
    const version = selectedVersion()
    const warning = destination.value === 'current' && version ? risk(version) : ''
    riskText.textContent = warning || ''
    riskBox.hidden = !warning
    acknowledgement.checked = false
    submit.disabled = !version?.downloadable
    submit.textContent = destination.value === 'new' ? '准备新实例'
      : version && version.id === pack.releaseId ? '准备重新安装' : '准备更新'
  }
  const updateVersion = async () => {
    const version = selectedVersion()
    details = null
    updateDestination()
    if (!version) return
    if (website) {
      website.hidden = version.downloadable
      website.dataset.fileId = version.id
    }
    const date = version.updated && Number.isFinite(Date.parse(version.updated))
      ? new Date(version.updated).toLocaleDateString('zh-CN') : ''
    status.textContent = [date, ...(version.games || []).slice(0, 6),
      ...(version.loaders || []), version.downloadable ? '' : '此版本仅可从网站下载'].filter(Boolean).join(' · ')
    setElementLoading(notes, '正在读取更新日志', true)
    try {
      const next = await loadRelease(version.id)
      if (!form.isConnected || versionInput.value !== version.id) return
      details = next
      let body = next.changelog
      if (next.format === 'html') {
        const template = document.createElement('template')
        template.innerHTML = body
        for (const tag of template.content.querySelectorAll('style, script, template')) tag.remove()
        for (const line of template.content.querySelectorAll('br, p, li, h1, h2, h3, div')) line.after('\n')
        body = template.content.textContent || ''
      }
      notes.textContent = body?.trim() || '作者未提供更新日志。'
      if (risk(version) && riskBox.hidden) updateDestination()
    } catch {
      if (form.isConnected && versionInput.value === version.id) notes.textContent = '暂时无法读取更新日志。'
    }
  }
  submit.disabled = true
  versionInput.addEventListener('change', () => void updateVersion())
  destination.addEventListener('change', updateDestination)
  void apiCall('packVersions', { id: item.id }).then((result) => {
    if (!form.isConnected) return
    versions = result
    const latestReleaseId = versions.find((row) => row.type === 'release')?.id
    const latestTestId = versions.find((row) => row.type === 'beta' || row.type === 'alpha')?.id
    versionInput.replaceChildren(...versions.map((row) => {
      const stageTag = row.id === latestReleaseId
        ? '最新正式'
        : row.id === latestTestId
          ? '最新测试'
          : row.type === 'alpha' ? 'Alpha' : row.type === 'beta' ? 'Beta' : ''
      const tags = [row.id === pack.releaseId ? '已安装' : '', stageTag,
        row.downloadable ? '' : '仅网站下载'].filter(Boolean)
      return new Option([row.number, ...tags].join(' · '), row.id)
    }))
    versionInput.disabled = !versions.length
    const preferred = versions.find((row) => row.downloadable && row.id === preferredVersion)
      || versions.find((row) => row.downloadable && row.type === 'release')
      || versions.find((row) => row.downloadable)
    if (preferred) versionInput.value = preferred.id
    if (versions.length) void updateVersion()
    else status.textContent = '此项目没有可用发布版。'
  }).catch((error) => {
    if (form.isConnected) status.textContent = errorMessage(error)
  })
}

function openModpackInstallDialog(project: ResourceProject, alternate?: ResourceProject) {
  let versions: ResourceVersion[] = []
  let versionSource = project
  let activePlatform: ResourceSite =
    project.platform === 'modrinth'
      ? 'modrinth'
      : alternate?.platform === 'modrinth'
        ? 'modrinth'
        : project.platform
  let mcFilter = 'all'
  let loading = true
  let errorText = ''
  let loadSeq = 0

  const mrProject = project.platform === 'modrinth' ? project : alternate?.platform === 'modrinth' ? alternate : null
  const cfProject = project.platform === 'curseforge' ? project : alternate?.platform === 'curseforge' ? alternate : null
  const dialogTags = (project.tags || []).filter(Boolean).slice(0, 4)
  const descTooltip =
    project.rawDescription && project.description
      ? `${project.description}\n\n原文：${project.rawDescription}`
      : project.description

  openDialog(
    project.title,
    <>
      <div class="pd-hero">
        <span
          class="download-thumb catalogue-thumb pd-icon"
          aria-hidden="true"
          data-art-url={project.icon || undefined}
        >
          {outlineIcon('modpack')}
        </span>
        <div class="pd-hero-copy">
          <div class="pd-title-row">
            <div class="pd-title-stack">
              <h2
                id="dialog-heading"
                class="pd-title"
                title={project.rawTitle ? `${project.title} (${project.rawTitle})` : project.title}
              >
                {project.title}
              </h2>
              {project.rawTitle ? <span class="pd-subtitle">{project.rawTitle}</span> : null}
            </div>
            <div class="cd-links">
              {mrProject ? (
                <button
                  type="button"
                  class="secondary cd-link-btn"
                  data-action="open-project-page"
                  data-platform="modrinth"
                  data-type="modpack"
                  data-slug={mrProject.slug || ''}
                  data-id={mrProject.id}
                  title="在浏览器打开 Modrinth 原页面"
                >
                  Modrinth ↗
                </button>
              ) : null}
              {cfProject && cfProject.slug ? (
                <button
                  type="button"
                  class="secondary cd-link-btn"
                  data-action="open-project-page"
                  data-platform="curseforge"
                  data-type="modpack"
                  data-slug={cfProject.slug}
                  data-id={cfProject.id}
                  title="在浏览器打开 CurseForge 原页面"
                >
                  CurseForge ↗
                </button>
              ) : null}
              {project.wikiUrl ? (
                <button
                  type="button"
                  class="secondary cd-link-btn is-wiki"
                  data-action="open-wiki"
                  data-url={project.wikiUrl}
                  title="在浏览器打开 MC 百科词条"
                >
                  MC 百科 ↗
                </button>
              ) : null}
            </div>
          </div>
          {dialogTags.length ? (
            <div class="pd-tags">
              {dialogTags.map((tag) => (
                <span class="project-tag">{tag}</span>
              ))}
            </div>
          ) : null}
          {project.description ? (
            <p class="pd-desc" title={descTooltip}>
              {project.description}
            </p>
          ) : null}
        </div>
      </div>

      <div id="mp-dialog-drawer" class="catalogue-drawer is-dialog-drawer" />
    </>,
    null,
    null,
    { tag: '下载 · 整合包', hideTitle: true, hideCancel: true, className: 'project-dialog is-modpack-drawer' },
  )

  const heroThumb = modal.querySelector<HTMLElement>('.pd-icon[data-art-url]')
  if (heroThumb) void loadArtwork(heroThumb)
  const drawerHost = modal.querySelector<HTMLElement>('#mp-dialog-drawer')
  if (!drawerHost) return

  const installVersion = async (item: ResourceVersion, button: HTMLButtonElement) => {
    if (!item.downloadable) return
    button.disabled = true
    try {
      const dir = await chooseInstallDir('加入下载')
      if (!dir) return
      await apiCall('downloadProject', {
        name: project.title,
        id: versionSource.id,
        platform: versionSource.platform,
        type: 'modpack',
        versionId: item.id,
        dirId: dir.dirId,
      })
      queued(`已将整合包「${project.title}」加入下载任务`)
    } catch (error) {
      fail(error)
    } finally {
      if (button.isConnected) button.disabled = false
    }
  }

  const paintDrawer = () => {
    if (!drawerHost.isConnected) return
    const sorted = [...versions].sort(
      (a, b) => (Date.parse(b.updated || '') || 0) - (Date.parse(a.updated || '') || 0),
    )
    const mcOptions: string[] = []
    const seenMc = new Set<string>()
    for (const v of sorted) {
      for (const g of v.games || []) {
        if (/^1\.\d+(?:\.\d+)?$/.test(g) && !seenMc.has(g)) {
          seenMc.add(g)
          mcOptions.push(g)
          if (mcOptions.length >= 6) break
        }
      }
      if (mcOptions.length >= 6) break
    }
    if (mcFilter !== 'all' && !seenMc.has(mcFilter)) mcFilter = 'all'
    const visible = mcFilter === 'all' ? sorted : sorted.filter((v) => (v.games || []).includes(mcFilter))
    const latestReleaseId = visible.find((v) => effectiveResourceVersionType(v) === 'release')?.id
    const latestTestId = visible.find((v) => effectiveResourceVersionType(v) !== 'release')?.id

    paint(
      drawerHost,
      <>
        <div class="cd-top">
          <div class="cd-controls">
            <div class="cd-pack-summary">
              <span class="cd-count">
                {loading
                  ? '正在查询版本…'
                  : visible.length
                    ? `共 ${visible.length} 个可用版本`
                    : '暂无可用版本'}
              </span>
            </div>
            {mrProject && cfProject ? (
              <div class="cd-source-switch" role="group" aria-label="切换下载源">
                <button
                  type="button"
                  class="cd-source-btn"
                  aria-pressed={activePlatform === 'modrinth'}
                  onClick={() => {
                    if (activePlatform !== 'modrinth') {
                      activePlatform = 'modrinth'
                      void load(true)
                    }
                  }}
                >
                  Modrinth
                </button>
                <button
                  type="button"
                  class="cd-source-btn"
                  aria-pressed={activePlatform === 'curseforge'}
                  onClick={() => {
                    if (activePlatform !== 'curseforge') {
                      activePlatform = 'curseforge'
                      void load(true)
                    }
                  }}
                >
                  CurseForge
                </button>
              </div>
            ) : null}
          </div>
          {!loading && mcOptions.length > 1 ? (
            <div class="pz-vf-bar mp-dialog-vf" role="group" aria-label="按 Minecraft 版本筛选">
              <button
                type="button"
                class={`pz-vf-chip${mcFilter === 'all' ? ' is-active' : ''}`}
                onClick={() => {
                  mcFilter = 'all'
                  paintDrawer()
                }}
              >
                全部
              </button>
              {mcOptions.map((mc) => (
                <button
                  key={mc}
                  type="button"
                  class={`pz-vf-chip tabnums${mcFilter === mc ? ' is-active' : ''}`}
                  onClick={() => {
                    mcFilter = mc
                    paintDrawer()
                  }}
                >
                  {mc}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div class="cd-body mp-dialog-body">
          {loading ? (
            <div class="cd-state" role="status">
              <span class="pixel-loader is-small" role="img" aria-label="正在查询兼容版本">
                <span class="pixel-loader-grid" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
              </span>
              <span class="muted small">正在查询可用版本…</span>
            </div>
          ) : errorText ? (
            <div class="cd-state is-error" role="alert">
              <span class="notice-error small">版本查询失败：{text(errorText)}</span>
              <button type="button" class="secondary cd-mini-btn" onClick={() => void load(true)}>
                重试
              </button>
            </div>
          ) : !visible.length ? (
            <div class="cd-state" role="status">
              <span class="muted small">暂无可直接下载的整合包版本。</span>
            </div>
          ) : (
            <div class="cd-versions" role="list" aria-label="可用版本列表">
              {visible.slice(0, 40).map((item) => {
                const effType = effectiveResourceVersionType(item)
                const isLatestRelease = item.id === latestReleaseId
                const isLatestTest = !isLatestRelease && item.id === latestTestId
                const [baseLabel, baseClass] = versionTypeLabels[effType] || ['正式', 'is-release']
                const typeLabel = isLatestRelease ? '最新正式' : isLatestTest ? '最新测试' : baseLabel
                const typeClass = isLatestRelease
                  ? 'is-release is-latest-release'
                  : isLatestTest
                    ? 'is-beta is-latest-test'
                    : baseClass
                const versionDisplay = displayResourceVersionName(item)
                const gamesText =
                  item.games.slice(0, 4).join(' / ') + (item.games.length > 4 ? ` +${item.games.length - 4}` : '')
                const loaderText = (item.loaders || [])
                  .map((l) => catalogueLoaders[l] || l)
                  .filter((v, i, a) => a.indexOf(v) === i)
                  .slice(0, 3)
                  .join(' / ')
                const dateObj = new Date(item.updated || NaN)
                const dateText =
                  item.updated && Number.isFinite(dateObj.getTime()) ? catalogueDate.format(dateObj) : ''
                return (
                  <div key={item.id} class="cd-version-row" role="listitem">
                    <div class="cd-version-main">
                      <span class={'cd-type-badge ' + typeClass}>{typeLabel}</span>
                      <strong class="cd-version-name" title={text(item.number || item.name)}>
                        {text(versionDisplay)}
                      </strong>
                      <span class="cd-version-meta">
                        {gamesText ? <span>{gamesText}</span> : null}
                        {loaderText ? <span>{loaderText}</span> : null}
                        {dateText ? <span>{dateText}</span> : null}
                        <span>{text(item.source)}</span>
                      </span>
                    </div>
                    <div class="cd-version-action">
                      {item.downloadable ? (
                        <button
                          type="button"
                          class="primary cd-dl-btn"
                          onClick={(event: MouseEvent) =>
                            void installVersion(item, event.currentTarget as HTMLButtonElement)
                          }
                        >
                          安装
                        </button>
                      ) : (
                        <button
                          type="button"
                          class="secondary cd-dl-btn"
                          data-action="open-project-file"
                          data-id={versionSource.id}
                          data-file-id={item.id}
                        >
                          官网下载 ↗
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </>,
    )
  }

  const load = async (explicitPlatform = false) => {
    const seq = ++loadSeq
    loading = true
    errorText = ''
    paintDrawer()
    const preferred =
      activePlatform === 'modrinth' && mrProject
        ? mrProject
        : activePlatform === 'curseforge' && cfProject
          ? cfProject
          : project
    const fallback = preferred === project ? alternate : project
    const candidates = explicitPlatform || !fallback ? [preferred] : [preferred, fallback]
    try {
      let result: ResourceVersion[] | undefined
      let failure: unknown
      let source = preferred
      for (const candidate of candidates) {
        try {
          const found = await apiCall('projectVersions', {
            id: candidate.id,
            platform: candidate.platform,
            type: 'modpack',
          })
          if (seq !== loadSeq || !drawerHost.isConnected) return
          if (!result?.length || found.length) {
            result = found
            source = candidate
          }
          if (found.some((item) => item.downloadable)) break
        } catch (err) {
          if (seq !== loadSeq || !drawerHost.isConnected) return
          failure = err
        }
      }
      if (!result || (!result.length && failure)) throw failure
      versions = result
      versionSource = source
      activePlatform = source.platform
    } catch (err) {
      if (seq === loadSeq && drawerHost.isConnected) {
        errorText = errorMessage(err)
      }
    } finally {
      if (seq === loadSeq && drawerHost.isConnected) {
        loading = false
        paintDrawer()
      }
    }
  }

  void load()
}

function currentProjectDialog(project: ResourceProject, type: ResourceType, alternate?: ResourceProject) {
  if (type === 'modpack') {
    openModpackInstallDialog(project, alternate)
    return
  }
  let versions: ResourceVersion[] = []
  let versionSource = project
  const requiresInstance = true
  const browsingVersion = catalogueTabs.get(ui.route)?.entry.version
  const instances =
    type === 'mod' ? state.instances.filter((row) => row.loader !== 'vanilla') : state.instances
  const initial =
    instances.find((item) => item.id === lastResourceInstanceId)?.id ||
    instances.find(
      (item) => item.id === visibleSelectedId() && (!browsingVersion || item.version === browsingVersion),
    )?.id ||
    instances.find((item) => item.version === browsingVersion)?.id ||
    instances.find((item) => item.id === visibleSelectedId())?.id ||
    instances[0]?.id ||
    ''
  const typeLabel = resourceNames[type]
  if (requiresInstance && !initial) {
    openDialog(
      project.title,
      <p>{type === 'mod' ? '请先安装一个带模组加载器的实例。' : '请先安装一个实例。'}</p>,
      null,
      null,
      { tag: `下载 · ${typeLabel}` },
    )
    return
  }
  const sourceLabel = catalogueSourceNames[project.platform] || project.source || ''
  const dialogTags = (project.tags || []).filter(Boolean).slice(0, 4)
  const descTooltip =
    project.rawDescription && project.description
      ? `${project.description}\n\n原文：${project.rawDescription}`
      : project.description
  openDialog(
    project.title,
    <>
      <div class="pd-hero">
        <span
          class="download-thumb catalogue-thumb pd-icon"
          aria-hidden="true"
          data-art-url={project.icon || undefined}
        >
          {outlineIcon(type)}
        </span>
        <div class="pd-hero-copy">
          <div class="pd-title-row">
            <div class="pd-title-stack">
              <h2 id="dialog-heading" class="pd-title" title={project.rawTitle ? `${project.title} (${project.rawTitle})` : project.title}>
                {project.title}
              </h2>
              {project.rawTitle ? <span class="pd-subtitle">{project.rawTitle}</span> : null}
            </div>
            <div class="pd-hero-badges">
              {project.wikiUrl ? (
                <button
                  type="button"
                  class="pd-wiki-btn"
                  data-action="open-wiki"
                  data-url={project.wikiUrl}
                  title="在浏览器打开 MC 百科词条"
                >
                  MC 百科 ↗
                </button>
              ) : null}
              {sourceLabel ? <span class="pd-source-tag">{sourceLabel}</span> : null}
            </div>
          </div>
          {dialogTags.length ? (
            <div class="pd-tags">
              {dialogTags.map((tag) => (
                <span class="project-tag">{tag}</span>
              ))}
            </div>
          ) : null}
          {project.description ? (
            <p class="pd-desc" title={descTooltip}>
              {project.description}
            </p>
          ) : null}
        </div>
      </div>

      <div class="dialog-deck-group pd-config">
        {requiresInstance ? (
          <div class="field pd-field">
            <div class="pd-label-row">
              <label for="project-instance">目标实例</label>
              <span id="project-instance-env" class="pd-env-chips" />
            </div>
            {select(
              instances.map((item) => [
                item.id,
                `${item.name} · ${item.version}${item.loader !== 'vanilla' ? ' ' + loaderNames[item.loader] : ''}`,
              ]),
              initial,
              { id: 'project-instance', name: 'instance', 'data-project-instance': true },
            )}
          </div>
        ) : null}
        {type === 'datapack' ? (
          <div class="field pd-field">
            <div class="pd-label-row">
              <label for="project-world">目标存档</label>
            </div>
            <select id="project-world" name="world" aria-label="目标存档" required disabled />
            <p id="project-world-status" class="pd-status" role="status" />
          </div>
        ) : null}
        <div class="field pd-field">
          <div class="pd-label-row">
            <label for="project-version">可用版本</label>
            <span id="project-version-count" class="pd-count-chip" />
          </div>
          <select id="project-version" name="versionId" aria-label="可用版本" required disabled />
          <p id="project-version-status" class="pd-status" role="status" />
          {project.platform === 'curseforge' || alternate?.platform === 'curseforge'
            ? btn('打开 CurseForge 下载', 'open-project-file', {
                id: 'project-website',
                'data-id': project.id,
                hidden: true,
              })
            : ''}
        </div>
      </div>

      <div id="project-version-meta" class="pd-meta-host" />
    </>,
    '加入下载',
    async (form) => {
      if (!versions.some((row) => row.id === form.versionId && row.downloadable))
        throw Error('请选择可直接下载的版本')
      if (requiresInstance && form.instance) rememberResourceInstance(form.instance)
      await apiCall('downloadProject', {
        name: project.title,
        id: versionSource.id,
        platform: versionSource.platform,
        type,
        ...form,
      })
      queued('已加入下载任务')
    },
    { tag: `下载 · ${typeLabel}`, hideTitle: true, className: 'project-dialog' },
  )
  const heroThumb = modal.querySelector<HTMLElement>('.pd-icon[data-art-url]')
  if (heroThumb) void loadArtwork(heroThumb)
  const form = modal.querySelector('form')!
  const selectVersion = form.querySelector<HTMLSelectElement>('#project-version')!
  const instanceInput = form.querySelector<HTMLSelectElement>('#project-instance')
  const instanceEnv = form.querySelector<HTMLElement>('#project-instance-env')
  const versionCount = form.querySelector<HTMLElement>('#project-version-count')
  const worldInput = form.querySelector<HTMLSelectElement>('#project-world')
  const worldStatus = form.querySelector<HTMLElement>('#project-world-status')
  const status = form.querySelector<HTMLElement>('#project-version-status')!
  const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!
  const website = form.querySelector<HTMLButtonElement>('#project-website')
  const versionMeta = form.querySelector<HTMLElement>('#project-version-meta')!
  const target = () => state.instances.find((row) => row.id === instanceInput?.value)
  const updateInstanceEnv = () => {
    if (!instanceEnv) return
    const item = target()
    paint(
      instanceEnv,
      item ? (
        <>
          <span class="pd-env-chip is-version">{item.version}</span>
          <span class="pd-env-chip">{loaderNames[item.loader]}</span>
        </>
      ) : null,
    )
  }
  const updateVersionMeta = () => {
    const selectedVersion = versions.find((option) => option.id === selectVersion.value)
    const websiteOnly = selectedVersion?.downloadable === false
    const game = target()?.version || browsingVersion
    submit.disabled = !selectedVersion?.downloadable || selectVersion.disabled || Boolean(worldInput && !worldInput.value)
    if (website) {
      website.hidden = !websiteOnly
      website.dataset.id = versionSource.id
      website.dataset.fileId = websiteOnly ? selectedVersion.id : ''
    }
    status.textContent = !selectedVersion
      ? game
        ? `没有找到支持 Minecraft ${game} 的文件。`
        : '没有找到符合所选条件的文件。'
      : websiteOnly
        ? game
          ? '支持 Minecraft ' + game + '，此文件请前往 CurseForge 官网下载。'
          : '此文件请前往 CurseForge 官网下载。'
        : ''
    paint(versionMeta, selectedVersion ? projectVersionSpecs(selectedVersion) : null)
  }
  let loadNumber = 0
  const load = async () => {
    const count = ++loadNumber
    updateInstanceEnv()
    const instance = target()
    const game = instance?.version || browsingVersion
    setElementLoading(status, '正在查询兼容文件', true)
    if (versionCount) versionCount.textContent = ''
    submit.disabled = true
    selectVersion.disabled = true
    if (website) website.hidden = true
    paint(versionMeta, null)
    if (worldInput && worldStatus && instance) {
      worldInput.disabled = true
      paint(worldInput, null)
      setElementLoading(worldStatus, '正在读取存档', true)
      void apiCall('instanceWorlds', { id: instance.id }).then((worlds) => {
        if (count !== loadNumber || !form.isConnected) return
        const options = [
          ...worlds.map((world) => ({ id: world.id, name: world.name })),
          { id: '__instance__', name: worlds.length ? '实例 datapacks 目录' : '实例 datapacks 目录（暂无存档）' },
        ]
        paint(worldInput, options.map((world) => <option key={world.id} value={world.id}>{world.name}</option>))
        worldInput.disabled = false
        worldStatus.textContent = worlds.length ? '' : '当前实例暂无存档，将保存到实例 datapacks 目录（创建新世界时可直接选用）。'
        if (!selectVersion.disabled) updateVersionMeta()
      }).catch((error) => {
        if (count !== loadNumber || !form.isConnected) return
        paint(worldInput, <option value="__instance__">实例 datapacks 目录</option>)
        worldInput.disabled = false
        worldStatus.textContent = '无法读取存档，将保存到实例 datapacks 目录。' + errorMessage(error)
        if (!selectVersion.disabled) updateVersionMeta()
      })
    }
    try {
      let result: ResourceVersion[] | undefined
      let failure: unknown
      let source = project
      for (const candidate of alternate ? [project, alternate] : [project]) {
        try {
          const found = await apiCall('projectVersions', {
            id: candidate.id, platform: candidate.platform, type, version: game, loader: instance?.loader,
          })
          if (count !== loadNumber || !form.isConnected) return
          if (!result?.length || found.length) {
            result = found
            source = candidate
          }
          if (found.some((item) => item.downloadable)) break
        } catch (error) {
          if (count !== loadNumber || !form.isConnected) return
          failure = error
        }
      }
      if (!result || (!result.length && failure)) throw failure
      versions = result
      versionSource = source
      if (versionCount) versionCount.textContent = versions.length ? `${versions.length} 个兼容` : '暂无兼容'
      const latestReleaseId = versions.find((v) => v.type === 'release')?.id
      const latestTestId = versions.find((v) => v.type === 'beta' || v.type === 'alpha')?.id
      paint(
        selectVersion,
        versions.map((item) => {
          const games =
            game && item.games.includes(game)
              ? [game, ...item.games.filter((version) => version !== game)]
              : item.games
          const tag = item.id === latestReleaseId
            ? ' · 最新正式'
            : item.id === latestTestId
              ? ' · 最新测试'
              : item.type !== 'release'
                ? ' · 测试'
                : ''
          const label =
            item.number +
            ' · ' +
            games.slice(0, 3).join(' / ') +
            tag +
            (item.downloadable ? '' : ' · 官网下载')
          return (
            <option value={item.id} key={item.id}>
              {label}
            </option>
          )
        }),
      )
      const direct = versions.find((item) => item.downloadable)
      if (direct) selectVersion.value = direct.id
      selectVersion.disabled = !versions.length
      updateVersionMeta()
    } catch (error) {
      if (count === loadNumber && form.isConnected) {
        if (versionCount) versionCount.textContent = ''
        status.textContent = '版本查询失败。' + errorMessage(error)
      }
    }
  }
  selectVersion.addEventListener('change', updateVersionMeta)
  worldInput?.addEventListener('change', updateVersionMeta)
  instanceInput?.addEventListener('change', () => {
    rememberResourceInstance(instanceInput.value)
    void load()
  })
  void load()
}

async function chooseBackground() {
  if (await apiCall('pickBackground')) {
    backgroundValue = await apiCall('background')
    applyTheme()
  }
}

async function launchInstance(id: string, address?: string, world?: string) {
  const current = account()
  try {
    await apiCall('launch', { id, address, world })
  } catch (error) {
    if (current?.type === 'microsoft' && /重新(添加账号|登录)/.test(errorMessage(error))) {
      launchAfterSignIn = { id, address, world, account: current.id }
      ui.addingAccount = true
      showAccounts()
    }
    throw error
  }
}

async function launchSelected(id: string, address?: string, world?: string) {
  rememberResourceInstance(id)
  if (visibleSelectedId() !== id) await apiCall('select', { id })
  await launchInstance(id, address, world)
}

async function joinPublicServer(instance: string, address: string) {
  await launchSelected(instance, address)
  go('home')
}

async function installAndJoinPublic(server: PublicServerDetails) {
  const dir = await chooseInstallDir('安装并加入')
  if (!dir) return
  const task = await apiCall('installPublicServer', { id: server.id, version: server.version,
    packVersion: server.pack?.version || '', address: server.address, dirId: dir.dirId })
  pendingPublicJoin = { task, address: server.address }
  if (server.pack) followPackInstallation([task])
  else {
    pendingPackTasks = [task]
    go('tasks')
    finishPackInstallation()
  }
}

let modMutation = false
const installedTypeLabels: Record<string, string> = { mod: 'Mod', resourcepack: '资源包', shader: '光影包' }
async function editModFiles(id: string, type: ResourceType, names: string[], enabled?: boolean) {
  if (modMutation) return
  modMutation = true
  const label = installedTypeLabels[type] || '文件'
  const failed: string[] = []
  try {
    for (const name of names) {
      try {
        if (enabled === undefined) await apiCall('deleteFile', { id, type, name })
        else await apiCall('enableFile', { id, type, name, enabled })
      } catch (error) {
        failed.push(errorMessage(error))
      }
    }
    if (ui.instance === id && currentFileType() === type) await getFiles()
    if (failed.length) notify(`${failed.length} 个${label}未能完成操作`, true, failed[0])
    else notify(enabled === undefined ? '已移到回收站' : enabled ? `已启用所选${label}` : `已禁用所选${label}`)
  } finally {
    modMutation = false
  }
}

let catalogueDrawerRequest = 0

function centerExpandedCatalogueItem() {
  requestAnimationFrame(() => {
    const row = page.querySelector<HTMLElement>('#catalogue-rows .catalogue-item.is-expanded')
    if (!row) return
    const pageRect = page.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    const headerH = row.querySelector<HTMLElement>('.download-row')?.offsetHeight || 78
    const innerH = row.querySelector<HTMLElement>('.cd-shell-inner')?.scrollHeight || 0
    const finalH = Math.max(rowRect.height, headerH + innerH)
    const target = page.scrollTop + (rowRect.top - pageRect.top) - Math.max(20, (pageRect.height - finalH) / 2)
    page.scrollTo({
      top: Math.max(0, target),
      behavior: reducedMotion.matches ? 'instant' : 'smooth',
    })
  })
}

function refreshDrawerDepStatus(entry: CatalogueEntry, token?: number) {
  const drawer = entry.drawer
  if (!drawer || !drawer.instanceId || !drawer.dependencies.length) return
  const requestId = token ?? drawer.requestId
  const payload = {
    id: drawer.instanceId,
    deps: drawer.dependencies.map((dep) => ({
      key: dep.platform + ':' + dep.id,
      slug: dep.slug || '',
      title: dep.title || '',
      rawTitle: dep.rawTitle || '',
      type: dep.type || 'mod',
    })),
  }
  void apiCall('checkInstalledDeps', payload)
    .then((found) => {
      if (entry.drawer !== drawer || drawer.requestId !== requestId) return
      drawer.depInstalled = found
      if (catalogueTabs.get(ui.route)?.entry === entry) {
        updateCatalogueWindow(entry)
      }
    })
    .catch(() => {})
}

async function loadCatalogueDrawer(entry: CatalogueEntry, type: ResourceType, explicitPlatform = false) {
  const drawer = entry.drawer
  if (!drawer) return
  const token = ++catalogueDrawerRequest
  drawer.requestId = token
  const sync = () => {
    if (catalogueTabs.get(ui.route)?.entry === entry && entry.drawer === drawer && drawer.requestId === token) {
      updateCatalogueWindow(entry)
    }
  }
  const requiresInstance = type !== 'modpack'
  const instance = requiresInstance ? state.instances.find((item) => item.id === drawer.instanceId) : undefined
  const game = instance?.version || entry.version
  const loader = instance?.loader || (type === 'modpack' ? entry.loader : undefined)
  const isVanillaForMod = type === 'mod' && Boolean(instance && instance.loader === 'vanilla')

  drawer.loading = !isVanillaForMod
  drawer.error = ''
  drawer.versions = []
  drawer.dependencies = []
  drawer.depInstalled = null
  drawer.depPicker = null
  drawer.depsLoading = false
  if (type === 'datapack' && instance) {
    drawer.worldsLoading = true
    drawer.worldsError = ''
    drawer.worlds = []
    drawer.worldId = '__instance__'
    void apiCall('instanceWorlds', { id: instance.id })
      .then((worlds) => {
        if (drawer.requestId !== token) return
        drawer.worlds = worlds
        drawer.worldId = worlds[0]?.id || '__instance__'
        drawer.worldsLoading = false
        sync()
      })
      .catch((error) => {
        if (drawer.requestId !== token) return
        drawer.worldsError = '无法读取存档：' + errorMessage(error)
        drawer.worldId = '__instance__'
        drawer.worldsLoading = false
        sync()
      })
  }
  sync()

  if (isVanillaForMod) return

  const candidates: ResourceProject[] = []
  const byPlatform = (platform: ResourceSite) =>
    drawer.project.platform === platform
      ? drawer.project
      : drawer.alternate?.platform === platform
        ? drawer.alternate
        : undefined
  const preferred = byPlatform(drawer.sourcePlatform) || drawer.project
  candidates.push(preferred)
  if (!explicitPlatform && drawer.alternate) {
    const other = preferred === drawer.project ? drawer.alternate : drawer.project
    candidates.push(other)
  }

  try {
    let result: ResourceVersion[] | undefined
    let failure: unknown
    let source = preferred
    for (const candidate of candidates) {
      try {
        const found = await apiCall('projectVersions', {
          id: candidate.id,
          platform: candidate.platform,
          type,
          version: game,
          loader,
        })
        if (drawer.requestId !== token) return
        if (!result?.length || found.length) {
          result = found
          source = candidate
        }
        if (found.some((item) => item.downloadable)) break
      } catch (error) {
        if (drawer.requestId !== token) return
        failure = error
      }
    }
    if (drawer.requestId !== token) return
    if (!result || (!result.length && failure)) throw failure
    drawer.versions = result
    drawer.versionSource = source
    drawer.sourcePlatform = source.platform
    drawer.loading = false

    const depIds = type === 'modpack'
      ? []
      : [...new Set(
          result
            .slice(0, 20)
            .flatMap((v) => v.dependencies || [])
            .filter((depId) => depId && depId !== source.id),
        )].slice(0, 8)
    if (depIds.length) {
      drawer.depsLoading = true
      void apiCall('projectDependencies', { ids: depIds, platform: source.platform })
        .then((deps) => {
          if (drawer.requestId !== token) return
          drawer.dependencies = deps
          drawer.depsLoading = false
          sync()
          refreshDrawerDepStatus(entry, token)
        })
        .catch(() => {
          if (drawer.requestId !== token) return
          drawer.depsLoading = false
          sync()
        })
    }
  } catch (error) {
    if (drawer.requestId !== token) return
    drawer.error = errorMessage(error)
    drawer.loading = false
  }
  sync()
}

const actions: Record<string, Action> = {
  'window-control': ({ command }) => apiCall('windowControl', { command }),
  launch: () => launchInstance(selectedId()),
  'join-server': ({ id, address }) => launchSelected(id, address),
  'continue-playing': ({ id, kind, target }) =>
    kind === 'world' ? launchSelected(id, undefined, target) : launchSelected(id, target),
  'stop-game': ({ id }) => apiCall('stopGame', { id }),
  select: async ({ id }, button, event) => {
    finishInstanceReturn?.(false)
    if (
      event &&
      button?.matches('.instance-select') &&
      event.detail > 0 &&
      !reducedMotion.matches &&
      !(await waitForInstanceReturn(button))
    )
      return
    if (!pendingInstanceSelection && state.selected === id) {
      rememberResourceInstance(id)
      go('home')
      return
    }
    rememberResourceInstance(id)
    const selection = { id }
    setPendingInstanceSelection(selection)
    if (ui.route === 'home') render()
    else go('home')
    try {
      await apiCall('select', { id })
      if (pendingInstanceSelection === selection) {
        setPendingInstanceSelection(null)
        replaceSnapshot({ ...state, selected: id })
      }
    } catch (error) {
      if (pendingInstanceSelection !== selection) return
      setPendingInstanceSelection(null)
      render()
      throw error
    }
  },
  'open-instance': ({ id, section }) => {
    ui.instanceBack = ui.route === 'home' ? 'home' : 'instances'
    ui.instance = id
    const valid = ['overview', 'config', 'mods', 'resources', 'shaders', 'export']
    go('instance-' + (valid.includes(section) ? section : 'overview'))
  },
  'import-pack': () => queuePackPreview(apiCall('pickPacks')),
  'change-pack-version': ({ id }) => {
    const item = id ? state.instances.find((row) => row.id === id) : currentInstance()
    if (item) managePack(item, item.packUpdate?.versionId)
  },
  'dismiss-pack-updates': () => dismissPackUpdates(unreadPackUpdates()),
  'view-pack-updates': () => {
    const updates = unreadPackUpdates()
    if (!updates.length) return
    dismissPackUpdates(updates)
    if (updates.length === 1) {
      const item = updates[0]
      managePack(item, item.packUpdate?.versionId)
      return
    }
    openDialog('整合包更新', (
      <div class="pack-update-list stack">
        {updates.map((item) => (
          <div key={item.id} class="row spread">
            <div class="grow">
              <b>{item.name}</b>
              <p class="small muted">{item.pack?.release || item.pack?.releaseId} → {item.packUpdate?.number}</p>
            </div>
            {btn('查看', 'change-pack-version', { 'data-id': item.id })}
          </div>
        ))}
      </div>
    ))
    modal.classList.add('pack-preview')
  },
  'restore-pack': () => {
    const item = currentInstance()
    if (!item?.packBackup) return
    const backup = item.packBackup
    confirm('恢复整合包备份',
      `恢复到 ${backup.release || backup.version}，包括当时的存档和配置。恢复前的实例会保留为新的备份，仍可切换回来。`,
      '恢复此版本', async () => followPackInstallation([await apiCall('restorePack', { id: item.id })]))
  },
  rename: () => {
    const item = currentInstance()
    if (!item) return
    openDialog(
      '重命名实例',
      textInput('实例名称', 'rename-instance', {
        name: 'name',
        value: item.name,
        required: true,
        maxlength: 60,
      }),
      '保存',
      async ({ name }) => apiCall('rename', { id: item.id, name }),
    )
  },
  'delete-instance': () => {
    const item = currentInstance()
    if (!item) return
    confirm(
      '删除实例',
      item.external
        ? `将「${item.name}」的版本目录移到系统回收站（可从回收站恢复），并从列表中移除。`
        : `将「${item.name}」的独立实例文件夹移到回收站，并移除启动器中的记录。`,
      '删除版本',
      async () => {
        await apiCall('remove', { id: item.id })
        go('instances')
        notify('实例已移入回收站')
      },
    )
  },
  repair: async () => {
    const item = currentInstance()
    if (!item) return
    if (!item.external && item.loader === 'optifine' && !(await apiCall('pickOptifine'))) return
    await apiCall('repair', { id: item.id })
    queued('已加入修复任务')
  },
  folder: ({ id, type }) => apiCall('openFolder', { id: id || activeInstanceId(), type }),
  'add-files': async ({ type }) => {
    if (await apiCall('addFiles', { id: activeInstanceId(), type })) {
      await getFiles()
      notify('文件已添加')
    }
  },
  'mod-details': ({ file }) => {
    const entry = ui.files.find((item) => item.name === file)
    if (!entry) return
    const stem = entry.name.replace(/\.jar(?:\.disabled)?$/i, '').replace(/\.disabled$/i, '')
    const cjkBracket = stem.match(/^[\[【]\s*([^\]】]*[\u3400-\u9fff\uf900-\ufaff][^\]】]*?)\s*[\]】]/)
    const primary = entry.mods?.find((mod) => mod.cnTitle || mod.title || mod.name)
    const heading = cjkBracket?.[1]?.trim() || primary?.cnTitle || primary?.title || primary?.name || entry.name
    openDialog(heading, (
      <div class="stack mod-detail">
        <p class="muted small">{entry.name} · {entry.enabled ? '已启用' : '已禁用'}</p>
        {(entry.mods || []).map((mod) => (
          <section key={mod.id} class="stack">
            <strong>{mod.cnTitle ? `${mod.cnTitle} (${mod.title || mod.id})` : (mod.title || mod.id)}</strong>
            <p class="small muted">{[mod.id, mod.loader, mod.version].filter(Boolean).join(' · ')}</p>
            {mod.description && <p>{mod.description}</p>}
          </section>
        ))}
        {!entry.mods?.length && <p class="muted small">此文件暂无可显示的 Mod 元数据。</p>}
      </div>
    ))
  },
  'set-mod-state': ({ type, files, enabled }) =>
    editModFiles(activeInstanceId(), (type || 'mod') as ResourceType, JSON.parse(files), enabled === 'true'),
  'remove-mods': ({ type, files }) => {
    const id = activeInstanceId()
    const resourceType = (type || 'mod') as ResourceType
    const label = installedTypeLabels[resourceType] || '文件'
    const names: string[] = JSON.parse(files)
    if (names.length) confirm(`移除所选${label}`, `将选中的 ${names.length} 个文件移到回收站。`,
      '移到回收站', () => editModFiles(id, resourceType, names))
  },
  'delete-file': ({ type, file }) => {
    const id = activeInstanceId()
    confirm('移除文件', `将「${file}」移到回收站。`, '移除', async () => {
      await apiCall('deleteFile', { id, type, name: file })
      await getFiles()
    })
  },
  'export-pack': async () => {
    if (
      await apiCall('exportPack', {
        id: activeInstanceId(),
        includeSaves: document.querySelector<HTMLInputElement>('#include-saves')?.checked ?? false,
      })
    )
      notify('实例已导出')
  },
  'open-home-account': () => {
    ui.homeAccountOpen = true
    if (ui.route === 'home') render()
  },
  'close-home-account': () => {
    ui.homeAccountOpen = false
    ui.addingAccount = false
    if (ui.route === 'home') render()
  },
  'close-accounts': () => {
    ui.homeAccountOpen = false
    if (accountPanel.matches(':popover-open')) accountPanel.hidePopover()
    if (ui.route === 'home') render()
  },
  'manage-accounts': () => {
    ui.homeAccountOpen = false
    if (accountPanel.matches(':popover-open')) accountPanel.hidePopover()
    go('accounts')
  },
  'add-account': () => {
    ui.addingAccount = true
    renderAccountPanel()
    if (ui.route === 'home') render()
    ;(accountPanel.matches(':popover-open') ? accountPanel : page).querySelector<HTMLElement>('[data-action="sign-in-microsoft"]')?.focus()
  },
  'cancel-add-account': () => {
    ui.addingAccount = false
    renderAccountPanel()
    if (ui.route === 'home') render()
    const scope = accountPanel.matches(':popover-open') ? accountPanel : page
    const control =
      scope.querySelector<HTMLElement>('[data-action="add-account"]') ||
      scope.querySelector<HTMLElement>('[data-action="account-mode"][data-id="microsoft"]')
    control?.focus()
  },
  'account-mode': async ({ id }) => {
    if (id === 'microsoft' && ui.addingAccount) return
    const current = account()
    const saved = current?.type === id ? current : state.accounts.find((item) => item.type === id)
    if (saved) return actions['use-account']({ id: saved.id })
    if (id === 'microsoft') return actions['add-account']({})
    ui.addingAccount = false
    await apiCall('addOffline', { name: 'Steve' })
    renderAccountPanel()
    if (ui.route === 'home') render()
  },
  'sign-in-microsoft': () =>
    apiCall('beginMicrosoft', {
      mode: 'browser',
      clientId: launchAfterSignIn ? account()?.clientId : undefined,
    }),
  'cancel-microsoft': ({ id }) => apiCall('cancelMicrosoft', { id }),
  'use-account': async ({ id, close }) => {
    launchAfterSignIn = null
    ui.addingAccount = false
    if (state.account !== id || microsoftPending()) await apiCall('selectAccount', { id })
    if (close === '1') ui.homeAccountOpen = false
    renderAccountPanel()
    if (ui.route === 'home') render()
  },
  'delete-account': ({ id }) => {
    confirm('移除账号', '将从此启动器删除账号与本地登录信息。', '移除', () =>
      apiCall('deleteAccount', { id }),
    )
  },
  'show-pack-installation': ({ id }) => showPackInstallation([id]),
  'show-task-details': ({ id }) => {
    const task = state.jobs.find((job) => job.id === id)
    if (!task) return
    if (task.pack) return showPackInstallation([id])
    go('tasks')
    page.querySelector(`[data-task-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' })
  },
  'dismiss-task-warning': ({ id }) => apiCall('dismissTask', { id }),
  'remove-task': ({ id }) => apiCall('removeTask', { id }),
  'clear-finished-tasks': () => apiCall('clearFinishedTasks'),
  'open-project-file': ({ id, fileId }) => apiCall('openProjectFile', { id, fileId }),
  'open-wiki': ({ url }) => apiCall('openWiki', { url }),
  'open-required-pack-file': ({ id, fileId }) => apiCall('openRequiredPackFile', { id, fileId }),
  'supply-pack-files': ({ id }) => {
    const item = state.jobs.find((job) => job.id === id)
    if (!item?.missingFiles?.length) return
    const files = item.missingFiles.map((file) => (
      <div class="row spread">
        <span class="summary">{text(file.name)}</span>{' '}
        {btn('打开官网', 'open-required-pack-file', { 'data-id': id, 'data-file-id': file.fileID })}
      </div>
    ))
    openDialog(
      '补齐整合包文件',
      <>
        <p>请从官网取得这些精确版本，或从已安装的同版本整合包中选择文件。启动器会校验所选文件。</p>
        {files}
      </>,
      '选取本地文件并继续',
      async () => {
        const result = await apiCall('supplyPackFiles', { id })
        if (result.task) followRetriedPack(id, result.task)
        else throw Error(`仍需补齐 ${result.remaining.join('、')}`)
      },
    )
  },
  'retry-pack': async ({ id }) => {
    const next = await apiCall('retry', { id })
    if (!next) return
    followRetriedPack(id, next)
  },
  'refresh-manifest': () => getManifest(true),
  'choose-version': ({ id }) => {
    ui.version = id
    ui.installName = null
    if (ui.loader === 'optifine') ui.optifine = ''
    return getLoaders()
  },
  'choose-version-filter': ({ id }) => {
    const next = id as VersionFilter
    if (ui.versionFilter === next) return
    ui.versionFilter = next
    ui.versionLimit = 30
    ui.pickerScroll = 0
    const picker = page.querySelector('.version-picker')
    if (picker) picker.scrollTop = 0
    render()
  },
  'choose-loader': ({ id }) => {
    const next = id as Loader
    if (ui.loader === next) return
    ui.loader = next
    ui.installName = null
    return getLoaders()
  },
  'refresh-loaders': getLoaders,
  'choose-optifine': async () => {
    const file = await apiCall('pickOptifine')
    if (file) {
      ui.optifine = file
      render()
    }
  },
  'clear-optifine': () => {
    ui.optifine = ''
    render()
  },
  'refresh-projects': () => getCatalogue(true),
  'back-to-top': () => {
    const options: ScrollToOptions = { top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' }
    page.scrollTo(options)
    page.querySelector('.version-picker')?.scrollTo(options)
  },
  project: ({ id }) => {
    const entry = catalogueTabs.get(ui.route)?.entry
    const project = entry?.results.get(id)
    if (entry && project) currentProjectDialog(project, ui.route.slice(9) as ResourceType, entry.alternateProjects.get(project))
  },
  pause: () => apiCall('pause', { paused: !state.paused }),
  'pause-task': ({ id }) => apiCall('pauseTask', { id }),
  'resume-task': ({ id }) => apiCall('resumeTask', { id }),
  'review-pack-update': ({ id }) => {
    const plan = state.jobs.find((job) => job.id === id)?.packReview
    if (!plan) return
    const conflicts = plan.entries.filter((row) => row.action === 'conflict')
    const changes = plan.entries.filter((row) => row.action !== 'conflict')
    const labels = { add: '新增', replace: '替换', remove: '移除' } as const
    openDialog('确认整合包更新', (
      <>
        <p>{plan.before} → {plan.after}</p>
        {conflicts.length ? <p class="muted small">检测到本地修改。勾选需要按新版处理的文件，其余保留本地版本。</p> : null}
        <div class="pack-update-list stack">
          {conflicts.map((row, index) => (
            <label key={row.name} class="row">
              <input type="checkbox" name={'conflict-' + index} />
              <span><b>{row.name}</b><br /><small>{row.removes ? '按新版移除此文件' : '使用整合包的新版文件'}</small></span>
            </label>
          ))}
          {changes.map((row) => (
            <p key={row.name} class="small"><b>{labels[row.action as keyof typeof labels]}</b> · {row.name}</p>
          ))}
          {!plan.entries.length && <p class="muted small">没有需要变更的整合包文件。</p>}
        </div>
        <p class="muted small">
          此操作会保留一份更新前的完整实例备份。
          {plan.plannedBytes ? ' 准备新版实例预计需要约 ' + bytes(plan.plannedBytes) + ' 可用空间。' : ''}
        </p>
      </>
    ), '应用更新', (form) => apiCall('confirmPackUpdate', {
      id, revision: plan.revision, useNew: conflicts.filter((_, index) => form['conflict-' + index]).map((row) => row.name),
    }))
    modal.classList.add('pack-preview')
  },
  'choose-pack-files': ({ id }) => {
    const options = state.jobs.find((job) => job.id === id)?.packOptions
    if (!options?.length) return
    openDialog(
      '选择可选文件',
      <div class="pack-preview-list stack">
        {options.map((item) => (
          <label class="row">
            <input type="checkbox" name={'optional-' + text(item.id)} checked={item.selected} />
            <span>{text(item.label)}</span>
          </label>
        ))}
      </div>,
      '继续安装',
      (form) =>
        apiCall('selectPackFiles', {
          id,
          selection: options.filter((item) => form['optional-' + item.id]).map((item) => item.id),
        }),
    )
  },
  'cancel-task': ({ id }) => apiCall('cancelTask', { id }),
  'prioritize-task': ({ id }) => apiCall('prioritizeTask', { id }),
  retry: async ({ id }) => {
    const next = await apiCall('retry', { id })
    if (!next) return
    if (pendingPublicJoin?.task === id) pendingPublicJoin.task = next
    pendingPackTasks = pendingPackTasks.map((task) => task === id ? next : task)
    if (ui.route === 'pack-install' && ui.packTasks.includes(id)) {
      ui.packTasks = ui.packTasks.map((task) => task === id ? next : task)
      updateDownloads()
    }
    finishPackInstallation()
  },
  'choose-java': async ({ target }) => {
    if (await apiCall('pickJava', { instance: target === 'instance' ? activeInstanceId() : undefined })) {
      await refreshJavaList(true)
    }
  },
  'refresh-java': () => Promise.all([refreshLaunchInfo(), refreshJavaList(true)]),
  'choose-background': chooseBackground,
  accent: ({ id }) => apiCall('settings', { key: 'accent', value: id }),
  'reset-settings': () =>
    confirm('重置设置', '将全局设置恢复为初始值，账号和已安装的实例会保留。', '重置', async () => {
      await apiCall('resetSettings')
      notify('设置已重置')
    }),
  external: ({ key }) => apiCall('open', { key }),
  copy: async ({ text }) => {
    await apiCall('copy', { text })
    notify('已复制')
  },
  'mp-tab': ({ id }) => {
    if (id === 'host' || id === 'guest' || id === 'lan') {
      ui.mpTab = id
      render()
    }
  },
  'sakura-open-panel': () => apiCall('openLink', { target: 'sakura' }),
  'paste-sakura-token': async () => {
    const raw = (await navigator.clipboard?.readText?.().catch(() => '')) || ''
    const trimmed = raw.trim()
    if (!trimmed) {
      notify('剪贴板为空，请先在樱花面板复制访问密钥')
      return
    }
    ui.sakuraTokenDraft = trimmed
    render()
    notify('已粘贴访问密钥')
  },
  'paste-join-address': async () => {
    const raw = (await navigator.clipboard?.readText?.().catch(() => '')) || ''
    const trimmed = raw.trim()
    if (!trimmed) {
      notify('剪贴板为空，请先复制好友分享的联机地址')
      return
    }
    ui.joinAddress = trimmed
    render()
    notify('已粘贴联机地址')
  },
  'sakura-use-lan-port': ({ port }) => {
    const p = String(port || '').trim()
    if (p) {
      ui.sakuraLocalPort = p
      render()
      notify(`已填入局域网端口 ${p}`)
    }
  },
  'sakura-pick-tunnel': ({ id }) => {
    const tid = Number(id) || 0
    if (tid > 0) {
      ui.sakuraSelectedTunnel = tid
      const found = ui.sakura?.tunnels.find((t) => t.id === tid)
      if (found && !ui.sakuraLocalPort) {
        ui.sakuraLocalPort = String(found.localPort || 25565)
      }
      render()
    }
  },
  'sakura-toggle-create': () => {
    ui.sakuraCreating = !ui.sakuraCreating
    pickDefaultSakuraSelections(ui.sakura)
    render()
  },
  'sakura-toggle-logs': () => {
    ui.sakuraShowLogs = !ui.sakuraShowLogs
    render()
  },
  'sakura-refresh': async () => {
    ui.sakuraBusy = true
    render()
    try {
      const next = await apiCall('sakuraRefresh')
      ui.sakura = next
      pickDefaultSakuraSelections(next)
      notify('已刷新樱花账号与隧道列表')
    } finally {
      ui.sakuraBusy = false
      syncSakuraPolling()
      if (ui.route === 'settings-multiplayer') render()
    }
  },
  'sakura-logout': () =>
    confirm('解绑樱花账号', '将清除本地加密保存的 SakuraFrp 访问密钥并停止当前穿透。', '解绑', async () => {
      ui.sakura = await apiCall('sakuraLogout')
      ui.sakuraTokenDraft = ''
      ui.sakuraSelectedTunnel = 0
      ui.sakuraCreating = false
      syncSakuraPolling()
      notify('已解绑樱花账号')
      if (ui.route === 'settings-multiplayer') render()
    }),
  'sakura-start': async ({ id }) => {
    const tunnelId = Number(id) || ui.sakuraSelectedTunnel
    if (!tunnelId) throw Error('请先选择或创建一条 TCP 隧道')
    const pickedTunnel = ui.sakura?.tunnels.find((t) => t.id === tunnelId)
    const rawPort = ui.sakuraLocalPort.trim()
    const parsedPort = Number(rawPort)
    const localPort =
      rawPort && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 && !pickedTunnel?.lockEdit
        ? parsedPort
        : undefined
    ui.mpTab = 'host'
    ui.sakuraBusy = true
    render()
    try {
      const next = await apiCall('sakuraStart', { tunnelId, localPort })
      ui.sakura = next
      pickDefaultSakuraSelections(next)
      syncSakuraPolling()
      if (next.state === 'error' && next.error) {
        notify(next.error)
      } else {
        notify(next.state === 'running' ? '樱花穿透已就绪，可复制地址给好友' : '樱花穿透已启动，正在连接节点…')
      }
    } finally {
      ui.sakuraBusy = false
      if (ui.route === 'settings-multiplayer') render()
    }
  },
  'sakura-stop': async () => {
    ui.sakuraBusy = true
    render()
    try {
      ui.sakura = await apiCall('sakuraStop')
      syncSakuraPolling()
      notify('已停止樱花穿透')
    } finally {
      ui.sakuraBusy = false
      if (ui.route === 'settings-multiplayer') render()
    }
  },
  'sakura-delete-tunnel': ({ id, name }) =>
    confirm('删除隧道', `确定要从 SakuraFrp 删除隧道「${name || '#' + id}」吗？此操作不可撤销。`, '删除', async () => {
      ui.sakuraBusy = true
      render()
      try {
        const next = await apiCall('sakuraDeleteTunnel', { tunnelId: Number(id) })
        ui.sakura = next
        pickDefaultSakuraSelections(next)
        notify('已删除隧道')
      } finally {
        ui.sakuraBusy = false
        if (ui.route === 'settings-multiplayer') render()
      }
    }),
  probe: async () => {
    ui.roomStatus = '正在检测 TCP 连接…'
    render()
    try {
      ui.roomStatus = (await apiCall('probe', { address: ui.joinAddress }))
        ? '目标端口可连接'
        : '目标端口不可连接'
    } catch (error) {
      ui.roomStatus = errorMessage(error)
    }
    if (ui.route === 'settings-multiplayer') render()
  },
  log: async () => {
    const data = await apiCall('launcherLog')
    openDialog(
      '启动器运行日志',
      <>
        {data.log ? <pre>{text(data.log)}</pre> : <p class="muted">暂无启动器运行日志。</p>}
        <div class="row wrap">
          {data.log ? btn('打开日志文件', 'open-launcher-log') : ''}
          {data.log ? btn('在文件夹中显示', 'reveal-launcher-log') : ''}
          {data.log ? btn('复制日志', 'copy-text', { 'data-text': data.log }) : ''}
        </div>
      </>,
    )
  },
  'open-launcher-log': () => apiCall('log'),
  'reveal-launcher-log': () => apiCall('log', { reveal: true }),
  'game-log': () => apiCall('log', { id: selectedId() }),
  'reveal-game-log': () => apiCall('log', { id: selectedId(), reveal: true }),
  'copy-text': async ({ text: value }) => {
    if (!value) return
    await apiCall('copy', { text: value })
    notify('已复制到剪贴板')
  },
  crash: async () => {
    const report = await apiCall('crashReport', { id: selectedId() })
    openDialog(
      '崩溃分析',
      <>
        <p>{text(report.finding)}</p>
        {report.log ? (
          <>
            <pre>{text(report.log)}</pre>
            <div class="row wrap">
              {report.hasGameLog !== false ? btn('打开完整日志', 'game-log') : ''}
              {report.hasGameLog !== false ? btn('在文件夹中显示', 'reveal-game-log') : ''}
              {btn('复制日志', 'copy-text', { 'data-text': report.log })}
            </div>
          </>
        ) : (
          ''
        )}
      </>,
    )
  },
  'clear-cache': () =>
    confirm('清理缓存', '删除缓存的版本清单和整合包下载文件。', '清理', async () => {
      const result = await apiCall('clearCache')
      artworkCache.clear()
      ui.manifest = null
      notify(result?.clearedBytes ? `已清理 ${bytes(result.clearedBytes)} 缓存` : '缓存已清理')
    }),
  'rescan-game-dirs': async () => {
    await apiCall('rescanGameDirs')
    notify('游戏目录已重新扫描')
  },
  'add-game-dir': async () => {
    const added = await apiCall('addGameDir')
    if (!added) return
    notify(added.error ? `已添加${added.label}：${added.error}` : `已读取 ${added.label}（${added.count} 个版本）`)
  },
  'open-game-dir': ({ id }) => apiCall('openGameDir', { id }),
  'detect-game-dirs': async () => {
    const hints = await apiCall('detectGameDirs')
    notify(hints.length ? `发现 ${hints.length} 个可能的游戏目录` : '没有发现其他启动器的游戏目录')
  },
  'mount-game-dir': async ({ dir: folder, label }) => {
    await apiCall('mountGameDirs', { items: [{ path: folder, label }] })
    notify(`已读取 ${label || ''}`)
  },
  'mount-all-game-dirs': async () => {
    const hints = state.gameDirHints || []
    const before = (state.gameDirs || []).length
    const dirs = await apiCall('mountGameDirs', { items: hints })
    notify(`已挂载 ${Math.max(0, dirs.length - before)} 个游戏目录`)
  },
  'dismiss-game-dir-hints': () => apiCall('dismissGameDirHints'),
  'browse-install-dir': async () => {
    const row = await apiCall('pickInstallDir')
    if (!row) return
    installDirRows = [...installDirRows.filter((item) => item.id !== row.id), row]
    installDirSelection = row.id
    renderInstallDirCards()
  },
  'pick-install-root': async () => {
    const row = await apiCall('pickInstallRoot')
    if (row) notify(`默认安装目录已设为 ${row.label}`)
  },
  'clear-install-root': async () => {
    await apiCall('settings', { key: 'installRoot', value: '' })
    notify('已恢复为每次安装时选择目录')
  },
  'rename-game-dir': ({ id, label }) =>
    openDialog(
      '重命名游戏目录',
      textInput('显示名称', 'rename-game-dir', { name: 'label', value: label || '', required: true, maxlength: 40 }),
      '保存',
      async ({ label: value }) => {
        await apiCall('renameGameDir', { id, label: value })
      },
    ),
  'remove-game-dir': ({ id, label }) =>
    confirm('移除游戏目录', `只从启动器列表移除「${label || ''}」，不会删除任何游戏文件。`, '移除', async () => {
      await apiCall('removeGameDir', { id })
      notify('已从列表移除该游戏目录')
    }),
  backup: async () => {
    if (await apiCall('backup', { id: selectedId() })) notify('存档已备份')
  },
  update: async () => {
    const result = await apiCall('update')
    if (result.changed) return
    if (result.status === 'error') {
      notify(result.error || '检查更新失败，请稍后重试', true)
      return
    }
    notify(
      result.available
        ? `发现新版本 v${result.version}`
        : `当前已是最新版本（v${state.version}）`,
    )
  },
  'update-download': async () => {
    await apiCall('updateDownload')
  },
  'update-install': async () => {
    await apiCall('updateInstall')
  },
  'show-changelog': () => {
    showUpdateNotesModal({
      releases: RELEASE_NOTES,
      manual: true,
    })
  },
  'update-notes': () => {
    const info = state.updateInfo
    if (!info?.version) return
    openDialog(
      `新版本 v${info.version}`,
      <div class="stack">
        {info.releaseDate ? <div class="muted small">发布日期：{info.releaseDate.slice(0, 10)}</div> : ''}
        <pre class="pack-release-notes">{info.releaseNotes || '暂无更新说明。'}</pre>
      </div>,
      info.canAutoInstall ? '立即更新' : '前往下载',
      async () => {
        if (info.canAutoInstall) await apiCall('updateDownload')
        else await apiCall('open', { key: 'update' })
      },
    )
  },
  'dismiss-app-update': () => {
    const panel = document.querySelector<HTMLElement>('#header-update-panel')
    if (panel?.matches(':popover-open')) panel.hidePopover()
  },
  licenses: () => apiCall('licenses'),
  'toggle-project-drawer': async ({ id }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab || !id) return
    const type = ui.route.slice(9) as ResourceType
    const entry = tab.entry
    if (entry.drawer?.key === id) {
      entry.drawer = null
      updateCatalogueWindow(entry)
      return
    }
    const project = entry.results.get(id)
    if (!project) return
    const alternate = entry.alternateProjects.get(project)
    const defaultSource =
      project.platform === 'modrinth'
        ? project
        : alternate?.platform === 'modrinth'
          ? alternate
          : project
    const initialInstance = preferredResourceInstanceId()
    const drawer: CatalogueDrawerState = {
      key: id,
      project,
      alternate,
      instanceId: initialInstance,
      worldId: type === 'datapack' ? '__instance__' : '',
      worlds: [],
      worldsLoading: false,
      worldsError: '',
      versions: [],
      dependencies: [],
      depInstalled: null,
      depPicker: null,
      depsLoading: false,
      versionSource: defaultSource,
      loading: true,
      error: '',
      requestId: 0,
      sourcePlatform: defaultSource.platform,
    }
    entry.drawer = drawer
    updateCatalogueWindow(entry)
    centerExpandedCatalogueItem()
    if (!reducedMotion.matches) {
      await new Promise((resolve) => setTimeout(resolve, 220))
      if (catalogueTabs.get(ui.route)?.entry !== entry || entry.drawer !== drawer) return
    }
    await loadCatalogueDrawer(entry, type)
  },
  'switch-drawer-platform': async ({ platform }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab?.entry.drawer || (platform !== 'modrinth' && platform !== 'curseforge')) return
    if (tab.entry.drawer.sourcePlatform === platform) return
    tab.entry.drawer.sourcePlatform = platform
    await loadCatalogueDrawer(tab.entry, ui.route.slice(9) as ResourceType, true)
  },
  'install-instance-loader': async ({ id, loader }, button) => {
    if (!id || !loader || !Object.hasOwn(loaderNames, loader) || loader === 'vanilla') return
    const instance = state.instances.find((item) => item.id === id)
    if (!instance) throw Error('未找到目标实例')
    const loaderLabel = loaderNames[loader as Loader]
    if (button) button.disabled = true
    try {
      await apiCall('installLoader', { id, loader })
      notify(`已开始为「${instance.name}」安装 ${loaderLabel}`)
    } finally {
      if (button && button.isConnected) button.disabled = false
    }
  },
  'reload-project-drawer': async () => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab?.entry.drawer) return
    await loadCatalogueDrawer(tab.entry, ui.route.slice(9) as ResourceType, true)
  },
  'open-project-page': ({ platform, type, slug, id }) =>
    apiCall('openProjectPage', { platform, type, slug, id }),
  'download-drawer-version': async ({ versionId }) => {
    const tab = catalogueTabs.get(ui.route)
    const drawer = tab?.entry.drawer
    if (!drawer || !versionId) return
    const type = ui.route.slice(9) as ResourceType
    const chosen = drawer.versions.find((row) => row.id === versionId && row.downloadable)
    if (!chosen) throw Error('请选择可直接下载的版本')
    if (type !== 'modpack' && !drawer.instanceId) throw Error('请先安装一个游戏实例')
    if (type !== 'modpack') rememberResourceInstance(drawer.instanceId)
    if (type === 'datapack' && !drawer.worldId) throw Error('请先选择目标存档')
    let dirId = ''
    if (type === 'modpack') {
      const dir = await chooseInstallDir('加入下载')
      if (!dir) return
      dirId = dir.dirId
    }
    await apiCall('downloadProject', {
      name: drawer.project.title,
      id: drawer.versionSource.id,
      platform: drawer.versionSource.platform,
      type,
      versionId,
      ...(type !== 'modpack' ? { instance: drawer.instanceId } : {}),
      ...(type === 'datapack' ? { world: drawer.worldId } : {}),
      ...(dirId ? { dirId } : {}),
    })
    notify(type === 'modpack' ? `已将整合包「${drawer.project.title}」加入下载任务` : `已将「${drawer.project.title}」加入下载任务`)
  },
  'enable-drawer-dependency': async ({ id, platform, type: depType, file }, button) => {
    const tab = catalogueTabs.get(ui.route)
    const drawer = tab?.entry.drawer
    if (!drawer || !id || !file) return
    const dep = drawer.dependencies.find((item) => item.id === id && item.platform === platform)
    const targetType = (depType && Object.hasOwn(resourceNames, depType) ? depType : 'mod') as ResourceType
    if (button) button.disabled = true
    try {
      await apiCall('enableFile', { id: drawer.instanceId, type: targetType, name: file, enabled: true })
      notify(`已启用前置「${dep?.title || file}」`)
      refreshDrawerDepStatus(tab.entry)
    } finally {
      if (button && button.isConnected) button.disabled = false
    }
  },
  'toggle-dep-versions': async ({ id, platform, type: depType }) => {
    const tab = catalogueTabs.get(ui.route)
    const drawer = tab?.entry.drawer
    if (!drawer || !id || (platform !== 'modrinth' && platform !== 'curseforge')) return
    const depKey = platform + ':' + id
    if (drawer.depPicker?.key === depKey) {
      drawer.depPicker = null
      updateCatalogueWindow(tab.entry)
      return
    }
    const targetType = (depType && Object.hasOwn(resourceNames, depType) ? depType : 'mod') as ResourceType
    const instance = state.instances.find((item) => item.id === drawer.instanceId)
    if (!instance) throw Error('请先安装一个游戏实例')
    if (targetType === 'mod' && instance.loader === 'vanilla') {
      throw Error(`实例「${instance.name}」未安装模组加载器`)
    }
    const reqId = (drawer.depPicker?.requestId || 0) + 1
    const picker = {
      key: depKey,
      loading: true,
      error: '',
      versions: [] as ResourceVersion[],
      requestId: reqId,
    }
    drawer.depPicker = picker
    updateCatalogueWindow(tab.entry)
    try {
      const versions = await apiCall('projectVersions', {
        id,
        platform,
        type: targetType,
        version: instance.version,
        loader: instance.loader,
      })
      if (tab.entry.drawer !== drawer || drawer.depPicker !== picker) return
      picker.versions = versions
      picker.loading = false
      updateCatalogueWindow(tab.entry)
    } catch (error) {
      if (tab.entry.drawer !== drawer || drawer.depPicker !== picker) return
      picker.error = errorMessage(error)
      picker.loading = false
      updateCatalogueWindow(tab.entry)
    }
  },
  'download-drawer-dependency': async ({ id, platform, type: depType, versionId }, button) => {
    const tab = catalogueTabs.get(ui.route)
    const drawer = tab?.entry.drawer
    if (!drawer || !id || (platform !== 'modrinth' && platform !== 'curseforge')) return
    const depKey = platform + ':' + id
    const dep = drawer.dependencies.find((item) => item.id === id && item.platform === platform)
    const targetType = (depType && Object.hasOwn(resourceNames, depType) ? depType : 'mod') as ResourceType
    const instance = state.instances.find((item) => item.id === drawer.instanceId)
    if (!instance) throw Error('请先安装一个游戏实例')
    rememberResourceInstance(instance.id)
    if (targetType === 'mod' && instance.loader === 'vanilla') {
      throw Error(`实例「${instance.name}」未安装模组加载器`)
    }
    if (targetType === 'datapack' && !drawer.worldId) throw Error('请先选择目标存档')
    if (!versionId) throw Error('请先选择要下载的版本')
    const depStatus = drawer.depInstalled?.[depKey]
    const replaceFile = depStatus?.installed && depStatus.file ? depStatus.file : ''
    if (button) button.disabled = true
    try {
      await apiCall('downloadProject', {
        name: dep?.title || id,
        id,
        platform,
        type: targetType,
        versionId,
        instance: instance.id,
        ...(targetType === 'datapack' ? { world: drawer.worldId } : {}),
        ...(replaceFile ? { replaceFile } : {}),
      })
      notify(
        replaceFile
          ? `已将前置「${dep?.title || id}」加入下载任务（完成后自动替换旧文件）`
          : `已将前置「${dep?.title || id}」加入下载任务`,
      )
    } finally {
      if (button && button.isConnected) button.disabled = false
    }
  },
  'toggle-modpack-category': async ({ id }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab || !id) return
    const current = tab.entry.categories
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    await searchCatalogue(tab.draft, { categories: next })
  },
  'set-catalogue-resolution': async ({ id = '' }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab) return
    const resIds = new Set(['16x', '32x', '64x', '128x', '256x', '512x+'])
    const hadSame = Boolean(id && tab.entry.categories.includes(id))
    const base = tab.entry.categories.filter((item) => !resIds.has(item))
    const next = !id || hadSame ? base : [...base, id]
    await searchCatalogue(tab.draft, { categories: next })
  },
  'set-modpack-loader': async ({ id = '' }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab) return
    const next = id && tab.entry.loader === id ? '' : id
    await searchCatalogue(tab.draft, { loader: next })
  },
  'set-catalogue-version': async ({ id = '' }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab) return
    const next = id && tab.entry.version === id ? '' : id
    await searchCatalogue(tab.draft, { version: next })
  },
  'set-catalogue-sort': async ({ id = '' }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab) return
    const next = (id && tab.entry.sort === id ? '' : id) as CatalogueSort
    await searchCatalogue(tab.draft, { sort: next })
  },
  'set-modpack-platform': async ({ id = '' }) => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab) return
    const next = (id === 'modrinth' || id === 'curseforge' ? id : '') as '' | ResourceSite
    await searchCatalogue(tab.draft, { platform: next })
  },
  'reset-modpack-filters': async () => {
    const tab = catalogueTabs.get(ui.route)
    if (!tab) return
    await searchCatalogue(tab.draft, { version: '', categories: [], loader: '', sort: '', platform: '' })
  },
  'close-dialog': () => modal.close(),
}

page.addEventListener('pointerdown', (event) => {
  if (!(event.target instanceof Element)) return
  if (event.button !== 0 || !event.isPrimary || reducedMotion.matches) return
  const button = event.target.closest<HTMLButtonElement>('.instance-select:enabled')
  if (!button) return
  finishInstanceReturn?.(false)
  releaseInstancePress()
  instancePress = { id: event.pointerId, button }
  setInstancePress(button, true)
  animateInstanceRipple(button, event)
})
document.addEventListener('pointerup', releaseInstancePress)
document.addEventListener('pointercancel', releaseInstancePress)
window.addEventListener('blur', releaseInstancePress)

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return
  const button = event.target.closest('button')
  if (!button || button.disabled || !state) return
  const { route, action, ...data } = button.dataset
  if (button.popoverTargetElement === accountPanel)
    accountPanel.toggleAttribute('data-instant', event.detail === 0)
  if (route) go(route)
  if (!action || !Object.hasOwn(actions, action)) return
  Promise.resolve()
    .then(() => actions[action](data as FormValues, button, event))
    .catch(fail)
})

document.addEventListener('input', (event) => {
  const el = event.target
  if (!(el instanceof HTMLInputElement)) return
  const fieldName = el.dataset.field
  if (fieldName === 'projectQuery') {
    const tab = catalogueTabs.get(ui.route)
    if (tab) tab.draft = el.value
  } else if (fieldName && el.tagName === 'INPUT') {
    if (
      fieldName === 'instanceQuery' ||
      fieldName === 'versionQuery' ||
      fieldName === 'fileQuery' ||
      fieldName === 'installName' ||
      fieldName === 'joinAddress' ||
      fieldName === 'sakuraTokenDraft' ||
      fieldName === 'sakuraLocalPort' ||
      fieldName === 'sakuraNewName'
    )
      ui[fieldName] = el.value
    if (
      !(event as InputEvent).isComposing &&
      ['instanceQuery', 'versionQuery', 'fileQuery'].includes(fieldName)
    ) {
      if (fieldName === 'versionQuery') {
        ui.versionLimit = 30
        const picker = page.querySelector('.version-picker')
        if (picker) picker.scrollTop = 0
      }
      render()
    }
  }
  if (el.type === 'range') {
    const min = Number(el.min) || 0
    const max = Number(el.max) || 100
    const pct = max > min ? Math.max(0, Math.min(100, ((Number(el.value) - min) / (max - min)) * 100)) : 0
    el.style.setProperty('--range-pct', `${pct}%`)
    const out = el.parentElement?.querySelector('output')
    if (out)
      out.textContent = el.value === '0' ? '跟随全局' : el.value + (el.id === 'threads' ? ' 路' : ' GB')
  }
})

document.addEventListener('change', (event) => {
  const el = event.target
  if (
    !(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)
  )
    return
  const { field, setting, instanceSetting, fileToggle, type } = el.dataset
  const value =
    el instanceof HTMLInputElement && el.type === 'checkbox'
      ? el.checked
      : el instanceof HTMLInputElement && (el.type === 'number' || el.type === 'range')
        ? Number(el.value)
        : el.value
  const run = async () => {
    if (el.dataset.installDir === '1') {
      installDirSelection = (el as HTMLInputElement).value
      modal.querySelectorAll<HTMLElement>('.idf-card').forEach((card) => {
        card.classList.toggle('is-active', card.contains(el))
      })
      return
    }
    if (field === 'drawerInstance') {
      const tab = catalogueTabs.get(ui.route)
      if (tab?.entry.drawer) {
        const nextId = String(value)
        tab.entry.drawer.instanceId = nextId
        rememberResourceInstance(nextId)
        await loadCatalogueDrawer(tab.entry, ui.route.slice(9) as ResourceType)
      }
    } else if (field === 'sakuraNewNodeId') {
      ui.sakuraNewNodeId = Number(value) || 0
    } else if (field === 'drawerWorld') {
      const tab = catalogueTabs.get(ui.route)
      if (tab?.entry.drawer) {
        tab.entry.drawer.worldId = String(value)
        updateCatalogueWindow(tab.entry)
      }
    } else if (field === 'catalogueVersion' || field === 'catalogueCategory' || field === 'catalogueSort') {
      const query = el.form?.querySelector<HTMLInputElement>('input[name=query]')
      const opts: CatalogueFilterOptions = {}
      if (field === 'catalogueVersion') opts.version = String(value)
      else if (field === 'catalogueCategory') opts.category = String(value)
      else if (field === 'catalogueSort') opts.sort = String(value) as CatalogueSort
      await searchCatalogue(query?.value ?? '', opts)
    } else if (field && el instanceof HTMLSelectElement) {
      if (field === 'loader') ui.loader = el.value as Loader
      else if (field === 'loaderVersion') {
        ui.loaderVersion = el.value
        if (ui.loader === 'optifine') ui.optifine = ''
      } else if (field === 'localAddress') ui.localAddress = el.value
      if (field === 'loader') {
        ui.installName = null
        await getLoaders()
      } else render()
    } else if (setting) {
      if (setting === 'background' && value === 'image' && !backgroundValue) {
        backgroundValue = await apiCall('background')
        if (!backgroundValue) {
          await chooseBackground()
          render()
          return
        }
      }
      await apiCall('settings', { key: setting, value })
      if (setting === 'source') ui.manifest = null
      applyTheme()
    } else if (instanceSetting) {
      await apiCall('instanceSettings', { id: activeInstanceId(), key: instanceSetting, value })
    } else if (fileToggle) {
      await apiCall('enableFile', { id: activeInstanceId(), type, name: fileToggle, enabled: value })
      await getFiles()
    }
  }
  void run().catch((error) => {
    fail(error)
    render({ preserveInput: false })
  })
})

const forms: Record<string, (data: FormValues) => unknown> = {
  install: async ({ name }) => {
    const dir = await chooseInstallDir('确认安装')
    if (!dir) return
    await apiCall('install', {
      name,
      version: ui.version,
      loader: ui.loader,
      loaderVersion: ui.loaderVersion,
      useLocalOptifine: Boolean(ui.loader === 'optifine' && ui.optifine),
      dirId: dir.dirId,
    })
    queued('已加入安装任务')
  },
  search: ({ query, version, category, sort }) =>
    searchCatalogue(query, {
      ...(version !== undefined ? { version } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(sort !== undefined ? { sort: sort as CatalogueSort } : {}),
    }),
  'sakura-login': async ({ token }) => {
    const trimmed = (token || ui.sakuraTokenDraft || '').trim()
    if (!trimmed) throw Error('请输入 SakuraFrp 访问密钥')
    ui.sakuraBusy = true
    render()
    try {
      const next = await apiCall('sakuraLogin', { token: trimmed })
      ui.sakura = next
      ui.sakuraTokenDraft = ''
      pickDefaultSakuraSelections(next)
      syncSakuraPolling()
      notify(`已绑定樱花账号：${next.user?.name || '成功'}`)
    } finally {
      ui.sakuraBusy = false
      if (ui.route === 'settings-multiplayer') render()
    }
  },
  'sakura-create-tunnel': async ({ nodeId, name, localPort }) => {
    const nid = Number(nodeId) || ui.sakuraNewNodeId
    if (!nid) throw Error('请选择一个可用的穿透节点')
    const port = Number(localPort || ui.sakuraLocalPort) || 25565
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw Error('本地端口须在 1 ~ 65535 之间')
    }
    ui.sakuraBusy = true
    render()
    try {
      const next = await apiCall('sakuraCreateTunnel', {
        nodeId: nid,
        name: (name || ui.sakuraNewName || 'pizza-mc').trim(),
        localPort: port,
      })
      ui.sakura = next
      ui.sakuraCreating = false
      ui.sakuraNewName = ''
      ui.sakuraLocalPort = String(port)
      pickDefaultSakuraSelections(next)
      notify('已创建 TCP 隧道')
    } finally {
      ui.sakuraBusy = false
      if (ui.route === 'settings-multiplayer') render()
    }
  },
  join: async ({ address }) => {
    const trimmed = (address || ui.joinAddress || '').trim()
    if (!trimmed) throw Error('请输入联机服务器地址')
    ui.joinAddress = trimmed
    await apiCall('launch', { id: selectedId(), address: trimmed })
  },
}

document.addEventListener('submit', (event) => {
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const name = form.dataset.form
  if (!name) return
  event.preventDefault()
  if (form.dataset.busy) return
  const run = name === 'dialog' ? modalResult : forms[name]
  if (!run) return
  const payload = Object.fromEntries(
    Array.from(new FormData(form, event.submitter || undefined), ([name, value]) => [name, String(value)]),
  )
  const submits = [...form.querySelectorAll<HTMLButtonElement>('[type=submit]')]
  const error = form.querySelector<HTMLElement>('.dialog-error, .form-error')
  if (error) {
    error.hidden = true
    error.textContent = ''
  }
  form.dataset.busy = 'true'
  submits.forEach((button) => {
    button.disabled = true
  })
  Promise.resolve()
    .then(() => run(payload))
    .then(() => {
      if (name === 'dialog' && form.isConnected && modal.open) modal.close()
    })
    .catch((failure) => {
      if (error?.isConnected) {
        error.hidden = false
        error.textContent = errorMessage(failure)
      } else fail(failure)
    })
    .finally(() => {
      delete form.dataset.busy
      submits.forEach((button) => {
        button.disabled = false
      })
    })
})

modal.addEventListener('close', () => {
  if (modal.open) return
  const close = modalClose
  modalResult = null
  modalClose = null
  modal.classList.remove('pack-preview')
  vueRender(null, modal)
  close?.()
  openNextPackPreview()
  finishPackInstallation()
})

document.addEventListener('input', (event) => {
  if (event.target instanceof HTMLInputElement && event.target.matches('[data-player-name]')) {
    syncOfflineName(event.target)
    return
  }
  if (
    event.target instanceof HTMLInputElement &&
    event.target.type === 'color' &&
    event.target.dataset.setting === 'accent' &&
    /^#[0-9a-f]{6}$/i.test(event.target.value)
  ) {
    const color = event.target.value.toLowerCase()
    const isDark = document.documentElement.dataset.theme === 'dark'
    document.documentElement.dataset.accent = 'custom'
    applyCustomAccent(color, isDark)
    dotMatrix?.configure(state.settings.bgMotion || 'drs', state.settings.background !== 'image')
    const wrapper = event.target.closest<HTMLElement>('.custom-color-swatch')
    if (wrapper) {
      wrapper.querySelector<HTMLElement>('i')?.style.setProperty('--sample', color)
      const label = wrapper.querySelector('span')
      if (label) label.textContent = color.toUpperCase()
    }
  }
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && bsStore.enabled && !modal.open) {
    if (bsStore.overlay) {
      event.preventDefault()
      bsStore.overlay = ''
      renderBigScreenHeaderAction()
      return
    }
    if (ui.route !== 'home') {
      event.preventDefault()
      go('home')
      return
    }
  }
  if (
    event.key === 'Enter' &&
    !event.isComposing &&
    event.target instanceof HTMLInputElement &&
    event.target.matches('[data-player-name]')
  ) {
    event.preventDefault()
    event.target.blur()
  }
})

document.addEventListener('change', async (event) => {
  const input = event.target
  if (!(input instanceof HTMLInputElement) || !input.matches('[data-player-name]')) return
  const id = input.dataset.playerName
  const saved = state.accounts.find((item) => item.id === id)?.name
  const name = input.value.trim()
  input.value = name
  if (name === saved) return
  try {
    await apiCall('renameOffline', { id, name })
  } catch (error) {
    if (input.isConnected && input.value === name) {
      input.value = state.accounts.find((item) => item.id === id)?.name || ''
      syncOfflineName(input)
    }
    fail(error)
  }
})

accountPanel.addEventListener('beforetoggle', (event) => {
  const trigger = document.querySelector<HTMLElement>('.pz-acc-switch-btn, .account-button')
  const open = event.newState === 'open'
  if (open) {
    const anchor = document.querySelector<HTMLElement>('.pz-acc-compact')
    if (anchor) {
      const rect = anchor.getBoundingClientRect()
      const left = Math.max(16, Math.round(rect.left))
      const top = Math.max(60, Math.round(rect.bottom + 8))
      accountPanel.style.left = `${left}px`
      accountPanel.style.top = `${top}px`
      accountPanel.style.right = 'auto'
    } else {
      accountPanel.style.left = ''
      accountPanel.style.top = ''
      accountPanel.style.right = ''
    }
    paint(accountPanel, viewAccountPanel())
    requestAnimationFrame(() => syncAllSegmentedControls())
  }
  trigger?.setAttribute('aria-expanded', String(open))
  trigger?.toggleAttribute('data-hover-dismissed', !open && !!trigger.querySelector('.skin-face:hover'))
  if (!open && !microsoftPending()) ui.addingAccount = false
})

document.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  if (ui.route === 'skins' && [...event.dataTransfer.items].some((item) => item.type === 'image/png')) return
  dragDepth += 1
  packDrop.hidden = false
})

document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
})

function resetPackDrop() {
  dragDepth = 0
  packDrop.hidden = true
}

document.addEventListener('dragleave', () => {
  if (dragDepth > 0 && --dragDepth === 0) resetPackDrop()
})

document.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  resetPackDrop()
  if (state && event.dataTransfer.files.length) {
    try {
      const files = [...event.dataTransfer.files]
      if (ui.route === 'skins' && files.every((file) => /\.png$/i.test(file.name))) {
        page.dispatchEvent(new CustomEvent('import-skin-files', { detail: files }))
      } else queuePackPreview(api.inspectDroppedPacks(files))
    } catch (error) {
      fail(error)
    }
  }
})
window.addEventListener('blur', resetPackDrop)

motionTheme.addEventListener('change', () => {
  if (state) applyTheme()
})

function applyJobProgress(update: JobProgress) {
  if (!state || update.sequence <= state.sequence) return
  const { id, sequence, steps, ...metrics } = update
  const index = state.jobs.findIndex((item) => item.id === id)
  const previous = state.jobs[index]
  if (
    sequence !== state.sequence + 1 ||
    previous?.status !== 'running' ||
    steps.some(({ index }) => !previous.steps?.[index])
  ) {
    if (!pendingProgressSync || sequence > pendingProgressSync.sequence) pendingProgressSync = update
    progressSyncRequest ??= apiCall('state')
      .then((snapshot) => {
        applySnapshot(snapshot)
        const pending = pendingProgressSync
        pendingProgressSync = progressSyncRequest = undefined
        if (pending && state.sequence >= sequence) applyJobProgress(pending)
      })
      .catch((error) => {
        pendingProgressSync = progressSyncRequest = undefined
        fail(error)
      })
    return
  }
  const job: Task = { ...previous, ...metrics }
  if (steps.length && job.steps) {
    job.steps = [...job.steps]
    for (const { index, ...changes } of steps) job.steps[index] = { ...job.steps[index], ...changes }
  }
  state.sequence = sequence
  state.jobs = state.jobs.with(index, job)
  renderTasksBadge()
  if (ui.route === 'tasks' || ui.route === 'pack-install') updateDownloads()
}

function applySnapshot(next: LauncherState) {
  const previous = state
  if (previous && next.sequence < previous.sequence) return
  const { jobs: _nextJobs, paused: _nextPaused, sequence: _nextSequence, windowMaximized, updateInfo: nextUpdate, ...nextPage } = next
  const {
    jobs: _oldJobs,
    paused: _oldPaused,
    sequence: _oldSequence,
    windowMaximized: oldMaximized,
    updateInfo: oldUpdate,
    ...oldPage
  } = previous || {}
  replaceSnapshot(next)
  renderAppUpdateNotice()
  renderPackUpdateNotice()
  if (!previous || windowMaximized !== oldMaximized) renderWindowControls(windowMaximized)
  const accountsChanged =
    previous?.account !== next.account || JSON.stringify(previous?.accounts) !== JSON.stringify(next.accounts)
  const loginChanged = JSON.stringify(previous?.login) !== JSON.stringify(next.login)
  const updateChanged = JSON.stringify(oldUpdate) !== JSON.stringify(nextUpdate)
  const signedIn =
    next.login?.status === 'done' &&
    (previous?.login?.id !== next.login.id || previous.login.status !== 'done')
  if (signedIn) ui.addingAccount = false
  if (accountsChanged) renderAccountTrigger()
  syncBigScreenState()
  if (!previous || JSON.stringify(nextPage) !== JSON.stringify(oldPage) || (updateChanged && ui.route === 'settings-about')) {
    applyTheme()
    if (!previous) renderNavigation()
    render({ scrollTop: !previous ? 0 : undefined })
    if (!previous && ui.route === 'home' && !document.documentElement.dataset.bootOverlay) enterHomePage()
  } else if (ui.route === 'tasks' || ui.route === 'pack-install') {
    updateDownloads()
    renderTasksBadge()
  } else renderTasksBadge()
  const activeTab = catalogueTabs.get(ui.route)
  const activeDrawer = activeTab?.entry.drawer
  if (previous) {
    const newlyCompletedDownload = next.jobs.some((job) => {
      if (job.status !== 'done') return false
      const prevJob = previous.jobs.find((p) => p.id === job.id)
      return !prevJob || prevJob.status !== 'done'
    })
    for (const [route, tab] of catalogueTabs) {
      const dr = tab.entry.drawer
      if (!dr || !dr.instanceId) continue
      const prevInst = previous.instances.find((item) => item.id === dr.instanceId)
      const nextInst = next.instances.find((item) => item.id === dr.instanceId)
      if (prevInst && nextInst && (prevInst.loader !== nextInst.loader || prevInst.version !== nextInst.version)) {
        void loadCatalogueDrawer(tab.entry, route.slice(9) as ResourceType)
        continue
      }
      if (newlyCompletedDownload && dr.dependencies.length) {
        refreshDrawerDepStatus(tab.entry)
      }
    }
    if (activeDrawer && activeDrawer.instanceId && activeTab) {
      const loaderKey = 'repair/' + activeDrawer.instanceId
      const prevInstalling = previous.jobs.some((j) => j.key === loaderKey && taskActive(j))
      const nextInstalling = next.jobs.some((j) => j.key === loaderKey && taskActive(j))
      if (prevInstalling !== nextInstalling) {
        updateCatalogueWindow(activeTab.entry)
      }
    }
  }
  if (accountsChanged || loginChanged) {
    const sameAccountRows =
      !loginChanged &&
      previous &&
      previous.account === next.account &&
      previous.accounts.length === next.accounts.length &&
      next.accounts.every((item, index) => {
        const old = previous.accounts[index]
        return (
          item.id === old.id &&
          item.type === old.type &&
          (item.type === 'offline' || JSON.stringify(item) === JSON.stringify(old))
        )
      })
    if (sameAccountRows) refreshOfflineNames()
    else renderAccountPanel()
  }
  if (launchAfterSignIn && previous?.login?.status !== 'done' && next.login?.status === 'done') {
    const pending = launchAfterSignIn
    launchAfterSignIn = null
    if (pending.account === next.account && pending.id === next.selected) {
      void apiCall('launch', { id: pending.id, address: pending.address, world: pending.world }).catch(fail)
    }
  }
  if (ui.route === 'settings-multiplayer') void refreshRoom()
  const jobFinished =
    previous &&
    next.jobs.some((j) => j.status === 'done' && previous.jobs.find((p) => p.id === j.id)?.status !== 'done')
  if (jobFinished) {
    fileLists.clear()
    lastHomeStatsKey = ''
    for (const k of Object.keys(ui.homeStats)) delete ui.homeStats[k]
    if (currentFileType()) void getFiles()
    if (ui.route === 'home') void refreshHomeStats(visibleSelectedId(), true)
  }
  finishPackInstallation()
}

document.addEventListener('DOMContentLoaded', async () => {
  setInterval(() => {
    const text = document.getElementById('hero-playtime')
    if (!text) return
    const item = selected()
    if (item?.playStartedAt) text.textContent = playtimeText(item)
  }, 1000)
  page.addEventListener('installed-mod-list-change', () => watchArtwork(page))
  document.addEventListener('launcher-artwork-change', (event) => {
    if (event.target instanceof HTMLElement) watchArtwork(event.target)
  })
  page.addEventListener('scroll', updateBackToTop, { capture: true, passive: true })
  page.addEventListener('scroll', markPageScrolling, { passive: true })
  page.addEventListener('scroll', scheduleCatalogueWindow, { passive: true })
  page.addEventListener(
    'wheel',
    (event) => {
      const target = event.target instanceof Element ? event.target : null
      // 展开的 select::picker 仍是 select 的后代，拦截滚轮会让下拉列表滚不动
      const openSelect = target?.closest<HTMLSelectElement>('select')
      if (openSelect?.matches(':open')) return
      const drawer = target?.closest<HTMLElement>('.catalogue-drawer')
      if (drawer) {
        const list = target?.closest<HTMLElement>('.cd-body')
        if (!list) {
          event.preventDefault()
          return
        }
        const atTop = list.scrollTop <= 0 && event.deltaY < 0
        const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1 && event.deltaY > 0
        if (atTop || atBottom || list.scrollHeight <= list.clientHeight) event.preventDefault()
        return
      }
      const scroller = target?.closest<HTMLElement>('.home-instances-list')
      if (scroller && scroller.scrollWidth > scroller.clientWidth) {
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
        if (delta) {
          event.preventDefault()
          scroller.scrollLeft += delta * 1.15
          return
        }
      }
      // Home Two-Layer 3D Perspective Hinge Wheel Switching
      if (ui.route === 'home' && !bsStore.enabled) {
        if (document.querySelector('.pz-as-backdrop, .pz-upd-backdrop')) return
        const serverList = target?.closest<HTMLElement>('.home-servers-list')
        if (serverList && serverList.scrollHeight > serverList.clientHeight + 2) {
          const atSrvTop = serverList.scrollTop <= 0 && event.deltaY < 0
          const atSrvBot = serverList.scrollTop + serverList.clientHeight >= serverList.scrollHeight - 1 && event.deltaY > 0
          if (!atSrvTop && !atSrvBot) return
        }
        const discoverBody = target?.closest<HTMLElement>('.pz-discover-body')
        if (ui.homeExplore && discoverBody) {
          if (discoverBody.scrollTop > 0 || event.deltaY > 0) return
        }
        if (Date.now() < homeWheelLockUntil) {
          event.preventDefault()
          return
        }
        if (!ui.homeExplore && event.deltaY > 24) {
          event.preventDefault()
          setHomeExplore(true)
          return
        }
        if (ui.homeExplore && event.deltaY < -24) {
          event.preventDefault()
          setHomeExplore(false)
          return
        }
      }
    },
    { passive: false },
  )
  page.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null
    const stepBtn = target?.closest<HTMLElement>('[data-ticker-step]')
    if (!stepBtn) return
    const scroller = page.querySelector<HTMLElement>('.home-instances-list')
    const step = Number(stepBtn.dataset.tickerStep || 0)
    if (scroller && step) scroller.scrollBy({ left: step, behavior: reducedMotion.matches ? 'auto' : 'smooth' })
  })
  new ResizeObserver(scheduleCatalogueWindow).observe(page)
  startSegmentedControls()
  document.addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLImageElement && event.target.matches('.skin-art > img'))
        event.target.remove()
    },
    true,
  )
  api.onNotice(({ title, detail, error }) => notify(title, error, detail))
  api.onState(applySnapshot)
  api.onJobProgress(applyJobProgress)
  try {
    applySnapshot(await apiCall('state'))
    if (state.settings.background === 'image') {
      backgroundValue = await apiCall('background')
      applyTheme()
    }
    onboardingWasPending = !state.settings.onboardingDone
    bootExperience.markStateReady(onboardingWasPending)
  } catch (error) {
    bootExperience.forceFinishSplash()
    paint(
      page,
      <p class="empty notice-error">
        启动器无法打开：{error instanceof Error ? error.message : String(error)}
      </p>,
    )
  }
})
