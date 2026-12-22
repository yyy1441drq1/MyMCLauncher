<script lang="ts">
import { ref, shallowRef } from 'vue'
import type {
  NewsItem,
  NewsSnapshot,
  ProjectDetail,
  ResourceProject,
  ResourceVersion,
} from './launcher-types'

const FRESH_MS = 30 * 60 * 1000
const PAGE_SIZE = 12
const MAX_OFFSET = 240

const hotPacks = ref<ResourceProject[]>([])
const discoverPacks = ref<ResourceProject[]>([])
const packsLoading = ref(false)
const packsFailed = ref(false)
const packsLoadedAt = ref(0)
const usedOffsets = new Set<number>()
let hotReqSeq = 0
let discoverReqSeq = 0

const newsFeed = shallowRef<NewsSnapshot | null>(null)
const newsLoading = ref(false)
const newsFailed = ref(false)
let lastNewsAttempt = 0
const patchHtmlCache = new Map<string, string>()
const projectDetailCache = new Map<string, ProjectDetail>()
const projectVersionsCache = new Map<string, ResourceVersion[]>()

function shuffle<T>(list: readonly T[]): T[] {
  const arr = [...list]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

function pickRandomOffset(initial = false): number {
  if (initial) {
    // Rotate across pages 1..4 (offset 12..48) so discovery stays distinct from deterministic Top 6
    const initialPool = [12, 24, 36, 48]
    const chosen = initialPool[Math.floor(Math.random() * initialPool.length)] ?? 12
    usedOffsets.add(chosen)
    return chosen
  }
  const pages = Math.max(1, Math.floor(MAX_OFFSET / PAGE_SIZE))
  if (usedOffsets.size >= pages - 1) usedOffsets.clear()
  const avail: number[] = []
  for (let i = 1; i < pages; i++) {
    const off = i * PAGE_SIZE
    if (!usedOffsets.has(off)) avail.push(off)
  }
  const chosen = avail[Math.floor(Math.random() * avail.length)] ?? 12
  usedOffsets.add(chosen)
  return chosen
}

function dedupeProjects(list: ResourceProject[]): ResourceProject[] {
  const seen = new Set<string>()
  const out: ResourceProject[] = []
  for (const item of list) {
    if (!item.id || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

async function loadHotPacks() {
  const token = ++hotReqSeq
  try {
    const res = await window.launcher.call('projectSearch', {
      platform: 'modrinth',
      type: 'modpack',
      sort: 'downloads',
      offset: 0,
    })
    if (token !== hotReqSeq) return
    const list = Array.isArray(res?.results) ? dedupeProjects(res.results) : []
    if (list.length) {
      // Deterministic ranking by downloads descending (never randomized)
      hotPacks.value = [...list].sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0)).slice(0, 12)
    }
  } catch {
    // Handled alongside discover pool
  }
}

async function loadDiscoverPacks(primaryOffset: number, secondaryOffset?: number) {
  const token = ++discoverReqSeq
  packsLoading.value = true
  packsFailed.value = false
  try {
    const calls = [
      window.launcher.call('projectSearch', {
        platform: 'modrinth',
        type: 'modpack',
        sort: 'downloads',
        offset: primaryOffset,
      }),
    ]
    if (secondaryOffset !== undefined && secondaryOffset !== primaryOffset) {
      calls.push(
        window.launcher.call('projectSearch', {
          platform: 'modrinth',
          type: 'modpack',
          sort: 'updated',
          offset: secondaryOffset,
        }),
      )
    }
    const responses = await Promise.allSettled(calls)
    if (token !== discoverReqSeq) return
    const merged: ResourceProject[] = []
    for (const r of responses) {
      if (r.status === 'fulfilled' && Array.isArray(r.value?.results)) {
        merged.push(...r.value.results)
      }
    }
    const hotTopIds = new Set(hotPacks.value.slice(0, 6).map((p) => p.id))
    const uniqueAll = dedupeProjects(merged)
    const filtered = uniqueAll.filter((p) => !hotTopIds.has(p.id))
    const pool = filtered.length >= 7 ? filtered : uniqueAll
    const withGallery = shuffle(pool.filter((p) => p.gallery && p.gallery.length > 0))
    const withoutGallery = shuffle(pool.filter((p) => !p.gallery || p.gallery.length === 0))
    const ordered = [...withGallery, ...withoutGallery]
    if (ordered.length) {
      discoverPacks.value = ordered.slice(0, 16)
      packsLoadedAt.value = Date.now()
    } else if (!hotPacks.value.length && responses.every((r) => r.status === 'rejected')) {
      packsFailed.value = true
    }
  } catch {
    if (token === discoverReqSeq && !hotPacks.value.length) packsFailed.value = true
  } finally {
    if (token === discoverReqSeq) packsLoading.value = false
  }
}

async function ensurePacks(force = false) {
  const stale = packsLoadedAt.value > 0 && Date.now() - packsLoadedAt.value >= FRESH_MS
  if (force || !hotPacks.value.length || !discoverPacks.value.length || stale) {
    packsLoading.value = true
    packsFailed.value = false
    const first = pickRandomOffset(true)
    const second = pickRandomOffset(false)
    await loadHotPacks()
    await loadDiscoverPacks(first, second)
    if (!hotPacks.value.length && !discoverPacks.value.length) {
      packsFailed.value = true
    }
  }
}

async function shufflePacks() {
  if (packsLoading.value) return
  const first = pickRandomOffset(false)
  const second = pickRandomOffset(false)
  await loadDiscoverPacks(first, second)
}

async function ensureNews(force = false) {
  if (newsLoading.value || (!force && newsFeed.value && Date.now() - lastNewsAttempt < FRESH_MS)) return
  newsLoading.value = true
  newsFailed.value = false
  lastNewsAttempt = Date.now()
  try {
    if (!newsFeed.value) {
      const cached = await window.launcher.call('cachedNews').catch(() => null)
      if (cached) newsFeed.value = cached
    }
    newsFeed.value = await window.launcher.call('refreshNews', { force })
  } catch {
    newsFailed.value = true
  } finally {
    newsLoading.value = false
  }
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watchPostEffect } from 'vue'
import type {
  NewsItem as NewsItemType,
  ProjectDetail as ProjectDetailType,
  ProjectGalleryItem,
  ResourceProject as ProjectType,
  ResourceVersion as VersionType,
} from './launcher-types'
import { renderPatchNotesHtml, renderSafeMarkdown } from './rich-text'
import PxIcon from './PxIcon.vue'
import PixelLoader from './PixelLoader.vue'

type DiscoverTab = 'all' | 'packs' | 'news'
type PackDetailTab = 'desc' | 'gallery' | 'versions'
type ActiveDetail =
  | { kind: 'pack'; pack: ProjectType }
  | { kind: 'news'; item: NewsItemType }

const props = defineProps<{
  expanded: boolean
  currentInstanceName?: string
  openProject: (project: ProjectType) => void
  onExpand: () => void
  onCollapse: () => void
}>()

const root = useTemplateRef<HTMLElement>('root')
const scrollBox = useTemplateRef<HTMLElement>('scrollBox')
const detailRoot = useTemplateRef<HTMLElement>('detailRoot')

const tab = ref<DiscoverTab>('all')
const activeDetail = shallowRef<ActiveDetail | null>(null)
const detailOpen = ref(false)
const packTab = ref<PackDetailTab>('desc')
const verFilter = ref('all')
const lightboxImg = shallowRef<ProjectGalleryItem | null>(null)

const packDetail = shallowRef<ProjectDetailType | null>(null)
const packDetailLoading = ref(false)
const packVersions = shallowRef<VersionType[]>([])
const packVersionsLoading = ref(false)

const detailPatchHtml = ref('')
const detailPatchLoading = ref(false)
const detailError = ref('')
let detailSeq = 0
let closeTimer = 0

const compactFmt = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const dateFmt = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'UTC' })
const shortDateFmt = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

const categoryNames: Record<string, string> = {
  adventure: '冒险',
  challenging: '硬核',
  combat: '战斗',
  'kitchen-sink': '水槽包',
  kitchen_sink: '水槽包',
  lightweight: '轻量',
  magic: '魔法',
  multiplayer: '多人',
  optimization: '性能优化',
  quests: '任务',
  technology: '科技',
}

const envLabels: Record<string, string> = {
  required: '必需',
  optional: '可选',
  unsupported: '无需安装',
}

const loaderLabels: Record<string, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  minecraft: '原版',
}

const newsSources: Record<string, string> = {
  mojang: 'Minecraft 官方',
  java: 'Minecraft: Java Edition',
  modrinth: 'Modrinth 资讯',
}

const newsTypes: Record<string, string> = {
  release: '正式版',
  snapshot: '快照',
  preview: '预发布',
  candidate: '候选版',
}

const hasAnyPacks = computed(() => hotPacks.value.length > 0 || discoverPacks.value.length > 0)
const featuredPack = computed(() => discoverPacks.value[0] ?? hotPacks.value[0] ?? null)
const rankedPacks = computed(() => hotPacks.value.slice(0, 6))
const galleryPacks = computed(() => {
  const pool = discoverPacks.value.length > 1 ? discoverPacks.value.slice(1) : hotPacks.value.slice(6)
  if (tab.value === 'packs') return pool.slice(0, 12)
  return pool.slice(0, 6)
})

const allNews = computed(() => {
  const raw = newsFeed.value?.items ?? []
  // Keep Discover visual magazine cohesive with Minecraft Official & Java Updates (all carry cover art)
  const official = raw.filter((n) => n.source !== 'modrinth')
  return official.length ? official : raw
})
const featuredNews = computed(() => {
  const list = allNews.value
  return list.find((n) => Boolean(n.image)) ?? list[0] ?? null
})
const secondaryNews = computed(() => {
  const heroId = featuredNews.value?.id
  const rest = allNews.value.filter((n) => n.id !== heroId)
  return tab.value === 'news' ? rest.slice(0, 12) : rest.slice(0, 5)
})
const moreNews = computed(() => {
  if (tab.value !== 'all') return []
  const heroId = featuredNews.value?.id
  return allNews.value.filter((n) => n.id !== heroId).slice(5, 11)
})

const showPacks = computed(() => tab.value === 'all' || tab.value === 'packs')
const showNews = computed(() => tab.value === 'all' || tab.value === 'news')

const activePackGallery = computed<ProjectGalleryItem[]>(() => {
  if (packDetail.value?.gallery?.length) return packDetail.value.gallery
  if (activeDetail.value?.kind === 'pack' && activeDetail.value.pack.gallery?.length) {
    return activeDetail.value.pack.gallery.map((url) => ({ url }))
  }
  return []
})

const renderedPackBody = computed(() => {
  const body = packDetail.value?.body?.trim()
  if (body) return renderSafeMarkdown(body)
  return ''
})

const detailMcVersions = computed(() => {
  const raw =
    packDetail.value?.gameVersions?.length
      ? packDetail.value.gameVersions
      : activeDetail.value?.kind === 'pack'
        ? activeDetail.value.pack.games || []
        : []
  const stable = raw.filter((v) => /^1\.\d+(?:\.\d+)?$/.test(v))
  const src = stable.length ? stable : raw
  return [...src].reverse().slice(0, 8)
})

const detailLoaders = computed(() => {
  const raw = packDetail.value?.loaders?.length
    ? packDetail.value.loaders
    : activeDetail.value?.kind === 'pack'
      ? (activeDetail.value.pack.categories || []).filter((c) => c in loaderLabels)
      : []
  return raw.map((l) => loaderLabels[l.toLowerCase()] || l)
})

const versionFilterOptions = computed(() => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of packVersions.value) {
    for (const g of v.games || []) {
      if (/^1\.\d+(?:\.\d+)?$/.test(g) && !seen.has(g)) {
        seen.add(g)
        out.push(g)
        if (out.length >= 6) return out
      }
    }
  }
  return out
})

const filteredPackVersions = computed(() => {
  const list = packVersions.value
  if (verFilter.value === 'all') return list.slice(0, 24)
  return list.filter((v) => (v.games || []).includes(verFilter.value)).slice(0, 24)
})

const detailExternalLinks = computed(() => {
  const d = packDetail.value
  if (!d) return []
  const links: { label: string; url: string }[] = []
  if (d.sourceUrl) links.push({ label: '整合包源码', url: d.sourceUrl })
  if (d.issuesUrl) links.push({ label: '问题反馈 (Issues)', url: d.issuesUrl })
  if (d.wikiUrl) links.push({ label: '文档 Wiki', url: d.wikiUrl })
  if (d.discordUrl) links.push({ label: 'Discord 社区', url: d.discordUrl })
  return links
})

function formatIsoDate(iso?: string): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  return shortDateFmt.format(ms)
}

function packTag(pack: ProjectType): string {
  const raw = pack.tags?.[0] || pack.categories?.[0] || ''
  return raw ? categoryNames[raw] || raw : '整合包'
}

function packSourceLabel(pack: ProjectType): string {
  return pack.platform === 'curseforge' ? 'CurseForge' : 'Modrinth'
}

function triggerArtworkSync(el?: HTMLElement | null) {
  const target = el || root.value
  if (target) {
    target.dispatchEvent(new Event('launcher-artwork-change', { bubbles: true }))
  }
}

watchPostEffect(() => {
  if (hasAnyPacks.value || allNews.value.length || tab.value) {
    triggerArtworkSync(root.value)
  }
})

watchPostEffect(() => {
  if (activeDetail.value && detailRoot.value) {
    void packTab.value
    void packDetail.value
    triggerArtworkSync(detailRoot.value)
  }
})

async function openDetail(detail: ActiveDetail) {
  if (!props.expanded) {
    props.onExpand()
  }
  clearTimeout(closeTimer)
  detailError.value = ''
  lightboxImg.value = null
  packTab.value = 'desc'
  verFilter.value = 'all'
  activeDetail.value = detail
  packDetail.value = null
  packDetailLoading.value = false
  packVersions.value = []
  packVersionsLoading.value = false
  detailPatchHtml.value = ''
  detailPatchLoading.value = false

  const req = ++detailSeq

  if (detail.kind === 'pack') {
    const pid = detail.pack.id
    const cachedDetail = projectDetailCache.get(pid)
    if (cachedDetail) {
      packDetail.value = cachedDetail
    } else if ((detail.pack.platform || 'modrinth') === 'modrinth') {
      packDetailLoading.value = true
      void window.launcher
        .call('projectDetail', { id: pid, platform: 'modrinth' })
        .then((res) => {
          if (res) projectDetailCache.set(pid, res)
          if (req === detailSeq) packDetail.value = res
        })
        .catch(() => {})
        .finally(() => {
          if (req === detailSeq) packDetailLoading.value = false
        })
    }

    const cachedVersions = projectVersionsCache.get(pid)
    if (cachedVersions) {
      packVersions.value = cachedVersions
    } else {
      packVersionsLoading.value = true
      void window.launcher
        .call('projectVersions', {
          id: pid,
          platform: detail.pack.platform || 'modrinth',
          type: detail.pack.type || 'modpack',
        })
        .then((list) => {
          const safe = Array.isArray(list) ? list : []
          projectVersionsCache.set(pid, safe)
          if (req === detailSeq) packVersions.value = safe
        })
        .catch(() => {})
        .finally(() => {
          if (req === detailSeq) packVersionsLoading.value = false
        })
    }
  } else if (detail.item.source === 'java') {
    const cached = patchHtmlCache.get(detail.item.id) || ''
    detailPatchHtml.value = cached
    if (!cached && detail.item.patch) {
      detailPatchLoading.value = true
      void window.launcher
        .call('newsPatchNotesHtml', { id: detail.item.id })
        .then((raw) => {
          const html = raw ? renderPatchNotesHtml(raw) : ''
          if (html) patchHtmlCache.set(detail.item.id, html)
          if (req === detailSeq) detailPatchHtml.value = html
        })
        .catch(() => {})
        .finally(() => {
          if (req === detailSeq) detailPatchLoading.value = false
        })
    }
  } else if (detail.item.body) {
    detailPatchHtml.value = renderPatchNotesHtml(detail.item.body)
  }

  await nextTick()
  triggerArtworkSync(detailRoot.value)
  if (reducedMotion.matches) {
    detailOpen.value = true
    return
  }
  void detailRoot.value?.offsetWidth
  requestAnimationFrame(() => {
    if (req === detailSeq) detailOpen.value = true
  })
}

function closeDetail() {
  if (!activeDetail.value) return
  ++detailSeq
  lightboxImg.value = null
  detailOpen.value = false
  if (reducedMotion.matches) {
    activeDetail.value = null
    return
  }
  clearTimeout(closeTimer)
  closeTimer = window.setTimeout(() => {
    activeDetail.value = null
  }, 220)
}

function installFromDetail(pack: ProjectType) {
  closeDetail()
  props.openProject(pack)
}

async function openExternalLink(url: string) {
  if (!url) return
  detailError.value = ''
  try {
    await window.launcher.call('openExternalUrl', { url })
  } catch {
    detailError.value = '无法在浏览器中打开该链接。'
  }
}

function onRichBodyClick(event: MouseEvent) {
  const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[data-ext-url]')
  if (!anchor) return
  event.preventDefault()
  const url = anchor.dataset.extUrl
  if (url) void openExternalLink(url)
}

async function openPackSource(pack: ProjectType) {
  detailError.value = ''
  try {
    await window.launcher.call('openProjectPage', {
      platform: pack.platform || 'modrinth',
      type: pack.type || 'modpack',
      slug: pack.slug || '',
      id: pack.id,
    })
  } catch {
    detailError.value = '无法打开资源源页面。'
  }
}

async function openNewsSource(item: NewsItemType) {
  detailError.value = ''
  try {
    await window.launcher.call('openNewsArticle', { url: item.link })
  } catch {
    detailError.value = '无法打开官方原文链接。'
  }
}

function onPeekHeadClick() {
  if (!props.expanded) props.onExpand()
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && activeDetail.value) {
    event.preventDefault()
    event.stopPropagation()
    if (lightboxImg.value) {
      lightboxImg.value = null
    } else {
      closeDetail()
    }
  }
}

function onBodyWheel(event: WheelEvent) {
  if (!props.expanded || activeDetail.value) return
  const el = scrollBox.value
  if (!el) return
  if (event.deltaY < -28 && el.scrollTop <= 0) {
    event.preventDefault()
    event.stopPropagation()
    props.onCollapse()
  }
}

onMounted(() => {
  void ensurePacks()
  void ensureNews()
  window.addEventListener('keydown', onKeyDown, true)
})

onBeforeUnmount(() => {
  clearTimeout(closeTimer)
  window.removeEventListener('keydown', onKeyDown, true)
})
</script>

<template>
  <div ref="root" class="pz-discover-shell">
    <!-- Top Recede Bar when Expanded -->
    <button
      type="button"
      class="pz-discover-recede"
      :tabindex="expanded ? 0 : -1"
      :aria-hidden="!expanded"
      @click="onCollapse"
    >
      <span class="pz-discover-recede-left">
        <span class="pz-discover-recede-chip">
          <PxIcon name="chevronUp" />
          <span>返回启动主页</span>
        </span>
        <span v-if="currentInstanceName" class="pz-discover-recede-inst ellipsis">
          当前实例：<strong>{{ currentInstanceName }}</strong>
        </span>
      </span>
      <span class="pz-discover-recede-hint">向上滚动或点击返回</span>
    </button>

    <!-- Main App Store "Today" Card Surface -->
    <section class="card pz-discover-deck" aria-label="今日发现">
      <header class="pz-discover-head" @click="onPeekHeadClick">
        <div class="pz-discover-title-wrap">
          <span class="pz-discover-kicker">今日发现</span>
          <h2 class="pz-discover-heading">热门整合包与官方新闻</h2>
          <span v-if="!expanded" class="pz-discover-sub">向下滚动展开探索</span>
        </div>

        <div class="pz-discover-controls" @click.stop>
          <div v-if="expanded" class="discover-tabs" role="tablist" aria-label="发现内容筛选">
            <button
              type="button"
              role="tab"
              class="discover-tab"
              :class="{ 'is-active': tab === 'all' }"
              :aria-selected="tab === 'all'"
              @click="tab = 'all'"
            >全部</button>
            <button
              type="button"
              role="tab"
              class="discover-tab"
              :class="{ 'is-active': tab === 'packs' }"
              :aria-selected="tab === 'packs'"
              @click="tab = 'packs'"
            >整合包</button>
            <button
              type="button"
              role="tab"
              class="discover-tab"
              :class="{ 'is-active': tab === 'news' }"
              :aria-selected="tab === 'news'"
              @click="tab = 'news'"
            >官方新闻</button>
          </div>

          <button
            v-if="expanded && showPacks"
            type="button"
            class="ghost pz-discover-icon-btn"
            :disabled="packsLoading"
            title="换一批推荐整合包"
            @click="shufflePacks"
          >
            <PxIcon name="refresh" :class="{ 'is-spinning': packsLoading }" />
            <span>换一批</span>
          </button>

          <button
            v-if="!expanded"
            type="button"
            class="ghost pz-discover-expand-btn"
            @click="onExpand"
          >
            <span>展开浏览</span>
            <PxIcon name="chevronDown" />
          </button>
        </div>
      </header>

      <!-- Editorial Magazine Body -->
      <div ref="scrollBox" class="pz-discover-body" @wheel="onBodyWheel">
        <!-- Loading State -->
        <div
          v-if="(!hasAnyPacks && packsLoading) && (!allNews.length && newsLoading)"
          class="pz-discover-status"
          role="status"
        >
          <PixelLoader label="正在获取今日发现" />
        </div>

        <template v-else>
          <!-- Section 1: Asymmetric App Store Story Hero Pair -->
          <div
            v-if="(showPacks && featuredPack) || (showNews && featuredNews)"
            class="pz-as-row-hero"
            :class="{ 'is-single': !(showPacks && featuredPack && showNews && featuredNews) }"
          >
            <!-- Featured Random Spotlight Modpack Story Card -->
            <article
              v-if="showPacks && featuredPack"
              class="pz-as-story"
              data-discover-card
              role="button"
              tabindex="0"
              :aria-label="'查看整合包 ' + featuredPack.title"
              @click="openDetail({ kind: 'pack', pack: featuredPack })"
              @keydown.enter.prevent="openDetail({ kind: 'pack', pack: featuredPack })"
            >
              <span
                class="pz-as-story-media"
                :data-art-url="featuredPack.gallery?.[0] || featuredPack.icon || undefined"
                :data-art-alternates="featuredPack.gallery?.slice(1).join('\n') || undefined"
                aria-hidden="true"
              ></span>
              <span class="pz-as-story-scrim" aria-hidden="true"></span>

              <div class="pz-as-story-top">
                <span class="pz-as-kicker">今日精选 · {{ packTag(featuredPack) }}</span>
                <h3 class="pz-as-headline">{{ featuredPack.title }}</h3>
                <p v-if="featuredPack.description" class="pz-as-excerpt">{{ featuredPack.description }}</p>
              </div>

              <div class="pz-as-appbar">
                <span class="pz-as-app-icon" :data-art-url="featuredPack.icon || undefined" aria-hidden="true">
                  <PxIcon name="modpack" />
                </span>
                <div class="pz-as-app-meta">
                  <strong class="ellipsis">{{ featuredPack.title }}</strong>
                  <span class="tabnums ellipsis">
                    {{ packSourceLabel(featuredPack) }}
                    <template v-if="featuredPack.downloads != null">
                      · {{ compactFmt.format(featuredPack.downloads) }} 下载
                    </template>
                  </span>
                </div>
                <button
                  type="button"
                  class="pz-as-get-btn"
                  @click.stop="openProject(featuredPack)"
                >获取</button>
              </div>
            </article>

            <!-- Featured Official News Story Card -->
            <article
              v-if="showNews && featuredNews"
              class="pz-as-story is-news"
              data-discover-card
              role="button"
              tabindex="0"
              :aria-label="'查看官方新闻 ' + featuredNews.title"
              @click="openDetail({ kind: 'news', item: featuredNews })"
              @keydown.enter.prevent="openDetail({ kind: 'news', item: featuredNews })"
            >
              <span
                class="pz-as-story-media"
                :data-art-url="featuredNews.image || undefined"
                aria-hidden="true"
              ></span>
              <span class="pz-as-story-scrim" aria-hidden="true"></span>

              <div class="pz-as-story-top">
                <span class="pz-as-kicker">
                  {{ newsSources[featuredNews.source] || 'MINECRAFT 官方' }}
                  <template v-if="featuredNews.type"> · {{ newsTypes[featuredNews.type] }}</template>
                </span>
                <h3 class="pz-as-headline">{{ featuredNews.title }}</h3>
                <p v-if="featuredNews.summary" class="pz-as-excerpt">{{ featuredNews.summary }}</p>
              </div>

              <div class="pz-as-news-foot">
                <span class="tabnums">{{ dateFmt.format(featuredNews.time) }}</span>
                <span class="pz-as-read-chip">阅读详情 <PxIcon name="arrowRight" /></span>
              </div>
            </article>
          </div>

          <!-- Section 2: Clean Open 2-Column Feed (Zero Nested Gray Boxes — Airy Server-List Rhythm) -->
          <div
            v-if="(tab === 'all' && ((showPacks && rankedPacks.length) || (showNews && secondaryNews.length))) || (tab === 'news' && secondaryNews.length)"
            class="pz-as-row-sub"
            :class="{ 'is-single': tab !== 'all' || !(showPacks && rankedPacks.length && showNews && secondaryNews.length) }"
          >
            <!-- Ranked Modpacks Open List -->
            <div v-if="tab === 'all' && showPacks && rankedPacks.length" class="pz-as-list-card">
              <div class="pz-as-list-head">
                <div>
                  <span class="pz-as-list-kicker">热门榜单</span>
                  <h3>本周热门整合包</h3>
                </div>
                <button type="button" class="ghost pz-discover-link" data-route="download-modpack">
                  <span>全部整合包</span>
                  <PxIcon name="arrowRight" />
                </button>
              </div>

              <div class="pz-as-rank-list">
                <div
                  v-for="(pack, idx) in rankedPacks"
                  :key="pack.id"
                  class="pz-as-rank-row"
                  data-discover-card
                  role="button"
                  tabindex="0"
                  @click="openDetail({ kind: 'pack', pack })"
                  @keydown.enter.prevent="openDetail({ kind: 'pack', pack })"
                >
                  <span class="pz-as-rank-num tabnums">{{ idx + 1 }}</span>
                  <span class="pz-as-rank-icon" :data-art-url="pack.icon || undefined" aria-hidden="true">
                    <PxIcon name="modpack" />
                  </span>
                  <div class="pz-as-rank-info">
                    <strong class="ellipsis" :title="pack.title">{{ pack.title }}</strong>
                    <span class="ellipsis tabnums">
                      {{ packTag(pack) }}
                      <template v-if="pack.downloads != null"> · {{ compactFmt.format(pack.downloads) }} 下载</template>
                    </span>
                  </div>
                  <button
                    type="button"
                    class="secondary pz-as-row-btn"
                    @click.stop="openProject(pack)"
                  >安装</button>
                </div>
              </div>
            </div>

            <!-- Official & Community News Open List -->
            <div v-if="showNews && secondaryNews.length" class="pz-as-list-card">
              <div class="pz-as-list-head">
                <div>
                  <span class="pz-as-list-kicker">社区快讯</span>
                  <h3>{{ tab === 'news' ? '全部官方与社区动态' : '最新官方动态' }}</h3>
                </div>
                <button type="button" class="ghost pz-discover-link" data-route="news">
                  <span>全部新闻</span>
                  <PxIcon name="arrowRight" />
                </button>
              </div>

              <div :class="tab === 'news' ? 'pz-as-news-grid-2col' : 'pz-as-mini-stack'">
                <article
                  v-for="item in secondaryNews"
                  :key="item.source + ':' + item.id"
                  class="pz-as-mini-card"
                  data-discover-card
                  role="button"
                  tabindex="0"
                  @click="openDetail({ kind: 'news', item })"
                  @keydown.enter.prevent="openDetail({ kind: 'news', item })"
                >
                  <span
                    class="pz-as-mini-thumb"
                    :data-art-url="item.image || undefined"
                    aria-hidden="true"
                  >
                    <PxIcon name="news" />
                  </span>
                  <div class="pz-as-mini-copy">
                    <span class="pz-as-mini-meta tabnums">
                      {{ newsSources[item.source] || '资讯' }} · {{ dateFmt.format(item.time) }}
                    </span>
                    <strong class="pz-as-mini-title" :title="item.title">{{ item.title }}</strong>
                    <p v-if="item.summary" class="pz-as-mini-desc">{{ item.summary }}</p>
                  </div>
                </article>
              </div>
            </div>
          </div>

          <!-- Section 3: Visual Modpack Showcase Grid (6–12 Rich Screenshot Cards!) -->
          <div v-if="showPacks && galleryPacks.length" class="pz-as-section">
            <div class="pz-as-list-head">
              <div>
                <span class="pz-as-list-kicker">视觉画廊</span>
                <h3>{{ tab === 'packs' ? '更多高人气整合包' : '值得尝试的整合包' }}</h3>
              </div>
              <div class="pz-as-sec-actions">
                <button
                  type="button"
                  class="ghost pz-discover-link"
                  :disabled="packsLoading"
                  @click="shufflePacks"
                >
                  <PxIcon name="refresh" :class="{ 'is-spinning': packsLoading }" />
                  <span>换一批</span>
                </button>
                <button type="button" class="ghost pz-discover-link" data-route="download-modpack">
                  <span>探索全部</span>
                  <PxIcon name="arrowRight" />
                </button>
              </div>
            </div>

            <div class="pz-as-pack-grid">
              <article
                v-for="pack in galleryPacks"
                :key="pack.id"
                class="pz-as-pack-tile"
                data-discover-card
                role="button"
                tabindex="0"
                @click="openDetail({ kind: 'pack', pack })"
                @keydown.enter.prevent="openDetail({ kind: 'pack', pack })"
              >
                <span
                  class="pz-as-pack-cover"
                  :data-art-url="pack.gallery?.[0] || pack.icon || undefined"
                  :data-art-alternates="pack.gallery?.slice(1).join('\n') || undefined"
                  aria-hidden="true"
                >
                  <PxIcon name="modpack" />
                </span>
                <div class="pz-as-pack-body">
                  <div class="pz-as-pack-top">
                    <span class="pz-as-pack-icon" :data-art-url="pack.icon || undefined" aria-hidden="true">
                      <PxIcon name="modpack" />
                    </span>
                    <div class="pz-as-pack-titles">
                      <strong class="ellipsis" :title="pack.title">{{ pack.title }}</strong>
                      <span class="tabnums ellipsis">
                        {{ packTag(pack) }}
                        <template v-if="pack.downloads != null"> · {{ compactFmt.format(pack.downloads) }}</template>
                      </span>
                    </div>
                  </div>
                  <p v-if="pack.description" class="pz-as-pack-desc">{{ pack.description }}</p>
                </div>
              </article>
            </div>
          </div>

          <!-- Section 4: More Official News & Release Notes (All Tab) -->
          <div v-if="tab === 'all' && moreNews.length" class="pz-as-section">
            <div class="pz-as-list-head">
              <div>
                <span class="pz-as-list-kicker">延伸阅读</span>
                <h3>更多 Minecraft 更新与专栏</h3>
              </div>
              <button type="button" class="ghost pz-discover-link" data-route="news">
                <span>进入新闻中心</span>
                <PxIcon name="arrowRight" />
              </button>
            </div>

            <div class="pz-as-news-grid-2col">
              <article
                v-for="item in moreNews"
                :key="item.source + ':' + item.id"
                class="pz-as-mini-card"
                data-discover-card
                role="button"
                tabindex="0"
                @click="openDetail({ kind: 'news', item })"
                @keydown.enter.prevent="openDetail({ kind: 'news', item })"
              >
                <span
                  class="pz-as-mini-thumb"
                  :data-art-url="item.image || undefined"
                  aria-hidden="true"
                >
                  <PxIcon name="news" />
                </span>
                <div class="pz-as-mini-copy">
                  <span class="pz-as-mini-meta tabnums">
                    {{ newsSources[item.source] || '资讯' }} · {{ dateFmt.format(item.time) }}
                  </span>
                  <strong class="pz-as-mini-title" :title="item.title">{{ item.title }}</strong>
                  <p v-if="item.summary" class="pz-as-mini-desc">{{ item.summary }}</p>
                </div>
              </article>
            </div>
          </div>

          <!-- Error / Empty Fallback -->
          <div
            v-if="showPacks && !hasAnyPacks && !packsLoading && packsFailed"
            class="pz-discover-status"
            role="status"
          >
            <span class="muted">暂时无法获取 Modrinth 整合包列表。</span>
            <button type="button" class="secondary" @click="ensurePacks(true)">重试</button>
          </div>
          <div
            v-if="showNews && !allNews.length && !newsLoading && newsFailed"
            class="pz-discover-status"
            role="status"
          >
            <span class="muted">暂时无法获取 Minecraft 官方新闻。</span>
            <button type="button" class="secondary" @click="ensureNews(true)">重试</button>
          </div>
        </template>
      </div>
    </section>

    <!-- Unified Clean Flat Pixel Detail Modal (Modrinth App + Official Minecraft Launcher) -->
    <Teleport to="body">
      <div
        v-if="activeDetail"
        ref="detailRoot"
        class="pz-as-backdrop"
        :class="{ 'is-open': detailOpen }"
        role="dialog"
        aria-modal="true"
        :aria-label="activeDetail.kind === 'pack' ? activeDetail.pack.title : activeDetail.item.title"
        @click.self="closeDetail"
      >
        <div class="pz-mr-modal" :class="{ 'is-news': activeDetail.kind === 'news' }">
          <!-- Modrinth App Style Modpack Detail -->
          <template v-if="activeDetail.kind === 'pack'">
            <header class="pz-mr-head">
              <div class="pz-mr-head-left">
                <span
                  class="pz-mr-icon"
                  :data-art-url="activeDetail.pack.icon || undefined"
                  aria-hidden="true"
                >
                  <PxIcon name="modpack" />
                </span>
                <div class="pz-mr-title-col">
                  <h2 class="pz-mr-title ellipsis" :title="activeDetail.pack.title">
                    {{ activeDetail.pack.title }}
                  </h2>
                  <p v-if="activeDetail.pack.description" class="pz-mr-summary ellipsis" :title="activeDetail.pack.description">
                    {{ activeDetail.pack.description }}
                  </p>
                  <div class="pz-mr-meta-line tabnums">
                    <span v-if="(packDetail?.downloads ?? activeDetail.pack.downloads) != null" class="pz-mr-stat">
                      <PxIcon name="downloads" />
                      <strong>{{ compactFmt.format(packDetail?.downloads ?? activeDetail.pack.downloads ?? 0) }}</strong>
                      <span>下载</span>
                    </span>
                    <span v-if="(packDetail?.followers ?? activeDetail.pack.follows) != null" class="pz-mr-stat">
                      <PxIcon name="heart" />
                      <strong>{{ compactFmt.format(packDetail?.followers ?? activeDetail.pack.follows ?? 0) }}</strong>
                      <span>关注</span>
                    </span>
                    <span
                      v-for="t in (activeDetail.pack.tags || []).slice(0, 3)"
                      :key="t"
                      class="pz-mr-meta-tag"
                    >
                      {{ categoryNames[t] || t }}
                    </span>
                  </div>
                </div>
              </div>

              <div class="pz-mr-head-actions">
                <button
                  type="button"
                  class="secondary pz-mr-src-btn"
                  @click="openPackSource(activeDetail.pack)"
                >
                  <span>{{ packSourceLabel(activeDetail.pack) }}</span>
                  <PxIcon name="externalLink" />
                </button>
                <button
                  type="button"
                  class="primary pz-mr-install-btn"
                  @click="installFromDetail(activeDetail.pack)"
                >安装</button>
                <button
                  type="button"
                  class="ghost pz-mr-close"
                  aria-label="关闭详情"
                  title="关闭"
                  @click="closeDetail"
                >
                  <PxIcon name="close" />
                </button>
              </div>
            </header>

            <div class="pz-mr-tabs-row">
              <div class="mr-detail-tabs" role="tablist" aria-label="整合包详情分区">
                <button
                  type="button"
                  role="tab"
                  class="mr-detail-tab"
                  :class="{ 'is-active': packTab === 'desc' }"
                  :aria-selected="packTab === 'desc'"
                  @click="packTab = 'desc'"
                >介绍</button>
                <button
                  v-if="activePackGallery.length"
                  type="button"
                  role="tab"
                  class="mr-detail-tab"
                  :class="{ 'is-active': packTab === 'gallery' }"
                  :aria-selected="packTab === 'gallery'"
                  @click="packTab = 'gallery'"
                >画廊 · {{ activePackGallery.length }}</button>
                <button
                  type="button"
                  role="tab"
                  class="mr-detail-tab"
                  :class="{ 'is-active': packTab === 'versions' }"
                  :aria-selected="packTab === 'versions'"
                  @click="packTab = 'versions'"
                >版本<template v-if="packVersions.length"> · {{ packVersions.length }}</template></button>
              </div>
            </div>

            <div class="pz-mr-scroll">
              <p v-if="detailError" class="small notice-error" role="alert">{{ detailError }}</p>

              <!-- Tab 1: Description (Authentic Modrinth Markdown README + Right Metadata Rail) -->
              <div v-if="packTab === 'desc'" class="pz-mr-grid">
                <div class="pz-mr-readme" @click="onRichBodyClick">
                  <div v-if="packDetailLoading && !renderedPackBody" class="pz-discover-status" role="status">
                    <PixelLoader small label="正在加载完整项目介绍" />
                  </div>
                  <template v-else>
                    <span
                      v-if="activePackGallery[0] && !renderedPackBody.includes('<img')"
                      class="pz-mr-cover-banner"
                      :data-art-url="activePackGallery[0].url"
                      aria-hidden="true"
                    ></span>
                    <div v-if="renderedPackBody" class="pz-md-body" v-html="renderedPackBody"></div>
                    <p v-else class="pz-md-fallback">
                      {{ activeDetail.pack.description || '点击右上角「安装」即可选择适配游戏版本并一键部署独立实例。' }}
                    </p>
                  </template>
                </div>

                <aside class="pz-mr-rail">
                  <div class="pz-rail-card">
                    <div class="pz-rail-h">兼容性</div>
                    <template v-if="detailMcVersions.length">
                      <div class="pz-rail-sub">Minecraft 版本</div>
                      <div class="pz-rail-chips">
                        <span v-for="v in detailMcVersions" :key="v" class="pz-rail-chip tabnums">{{ v }}</span>
                      </div>
                    </template>
                    <div class="pz-rail-sub">加载器与环境</div>
                    <div v-if="detailLoaders.length" class="pz-rail-kv">
                      <span>加载器</span>
                      <strong class="mono">{{ detailLoaders.join(' / ') }}</strong>
                    </div>
                    <div v-if="packDetail?.clientSide" class="pz-rail-kv">
                      <span>客户端</span>
                      <strong>{{ envLabels[packDetail.clientSide] || packDetail.clientSide }}</strong>
                    </div>
                    <div v-if="packDetail?.serverSide" class="pz-rail-kv">
                      <span>服务端</span>
                      <strong>{{ envLabels[packDetail.serverSide] || packDetail.serverSide }}</strong>
                    </div>
                  </div>

                  <div v-if="detailExternalLinks.length" class="pz-rail-card">
                    <div class="pz-rail-h">链接</div>
                    <div class="pz-rail-links">
                      <button
                        v-for="lnk in detailExternalLinks"
                        :key="lnk.url"
                        type="button"
                        class="pz-rail-link"
                        @click="openExternalLink(lnk.url)"
                      >
                        <span class="ellipsis">{{ lnk.label }}</span>
                        <PxIcon name="externalLink" />
                      </button>
                    </div>
                  </div>

                  <div class="pz-rail-card">
                    <div class="pz-rail-h">项目信息</div>
                    <div v-if="packDetail?.author" class="pz-rail-kv">
                      <span>作者</span>
                      <strong class="ellipsis">{{ packDetail.author }}</strong>
                    </div>
                    <div v-if="packDetail?.license" class="pz-rail-kv">
                      <span>开源协议</span>
                      <strong class="mono">{{ packDetail.license }}</strong>
                    </div>
                    <div v-if="formatIsoDate(packDetail?.updated || activeDetail.pack.updated)" class="pz-rail-kv">
                      <span>最近更新</span>
                      <strong class="tabnums">{{ formatIsoDate(packDetail?.updated || activeDetail.pack.updated) }}</strong>
                    </div>
                    <div v-if="formatIsoDate(packDetail?.published || activeDetail.pack.published)" class="pz-rail-kv">
                      <span>首次发布</span>
                      <strong class="tabnums">{{ formatIsoDate(packDetail?.published || activeDetail.pack.published) }}</strong>
                    </div>
                  </div>
                </aside>
              </div>

              <!-- Tab 2: Gallery (2-Column Screenshot Grid + Lightbox) -->
              <div v-else-if="packTab === 'gallery'" class="pz-mr-gal-grid">
                <button
                  v-for="(shot, idx) in activePackGallery"
                  :key="shot.url + idx"
                  type="button"
                  class="pz-mr-gal-card"
                  @click="lightboxImg = shot"
                >
                  <span class="pz-mr-gal-thumb" :data-art-url="shot.url" aria-hidden="true"></span>
                  <strong v-if="shot.title" class="ellipsis">{{ shot.title }}</strong>
                  <span v-if="shot.description" class="pz-mr-gal-desc">{{ shot.description }}</span>
                </button>
              </div>

              <!-- Tab 3: Versions (Filterable by MC Version + Release Badges + Changelog) -->
              <div v-else class="pz-mr-versions">
                <div v-if="packVersionsLoading" class="pz-discover-status" role="status">
                  <PixelLoader small label="正在加载版本列表" />
                </div>
                <template v-else-if="packVersions.length">
                  <div v-if="versionFilterOptions.length > 1" class="pz-vf-bar">
                    <button
                      type="button"
                      class="pz-vf-chip"
                      :class="{ 'is-active': verFilter === 'all' }"
                      @click="verFilter = 'all'"
                    >全部版本</button>
                    <button
                      v-for="mc in versionFilterOptions"
                      :key="mc"
                      type="button"
                      class="pz-vf-chip tabnums"
                      :class="{ 'is-active': verFilter === mc }"
                      @click="verFilter = mc"
                    >{{ mc }}</button>
                  </div>

                  <div class="pz-ver-list">
                    <div v-for="ver in filteredPackVersions" :key="ver.id" class="pz-ver-row">
                      <span
                        class="pz-ver-rel"
                        :class="ver.type === 'release' ? 'is-rel' : ver.type === 'beta' ? 'is-beta' : 'is-alpha'"
                        :title="ver.type === 'release' ? '正式版' : ver.type === 'beta' ? '测试版' : '快照版'"
                      >{{ ver.type === 'release' ? 'R' : ver.type === 'beta' ? 'B' : 'A' }}</span>
                      <div class="pz-ver-main">
                        <div class="pz-ver-top">
                          <strong class="pz-ver-name ellipsis">{{ ver.name || ver.number }}</strong>
                          <span v-if="ver.games?.[0]" class="pz-ver-mc tabnums">{{ ver.games[0] }}</span>
                          <span v-if="ver.loaders?.[0]" class="pz-mr-meta-tag">
                            {{ loaderLabels[ver.loaders[0].toLowerCase()] || ver.loaders[0] }}
                          </span>
                        </div>
                        <div class="pz-ver-sub tabnums">
                          <template v-if="formatIsoDate(ver.updated)">{{ formatIsoDate(ver.updated) }}</template>
                          <template v-if="ver.downloads != null"> · {{ compactFmt.format(ver.downloads) }} 次下载</template>
                        </div>
                        <p v-if="ver.changelog" class="pz-ver-cl">{{ ver.changelog }}</p>
                      </div>
                      <button
                        type="button"
                        class="secondary pz-as-row-btn"
                        @click="installFromDetail(activeDetail.pack)"
                      >安装</button>
                    </div>
                  </div>
                </template>
                <div v-else class="pz-discover-status">
                  <span class="muted">暂无可显示的发行版本。</span>
                </div>
              </div>
            </div>

            <!-- Fullscreen In-Modal Gallery Lightbox -->
            <div v-if="lightboxImg" class="pz-gal-lightbox" @click.self="lightboxImg = null">
              <img :src="lightboxImg.url" :alt="lightboxImg.title || ''" />
              <div class="pz-gal-lb-bar">
                <span class="ellipsis">{{ lightboxImg.title || lightboxImg.description || activeDetail.pack.title }}</span>
                <button type="button" class="secondary" @click="lightboxImg = null">关闭预览</button>
              </div>
            </div>
          </template>

          <!-- Official Minecraft Launcher Single-Column Patch Notes / News Modal -->
          <template v-else>
            <header class="pz-mc-news-head">
              <div class="pz-mc-news-meta">
                <span v-if="activeDetail.item.type" class="pz-ver-mc">
                  {{ newsTypes[activeDetail.item.type] || activeDetail.item.type }}
                </span>
                <span class="pz-mr-meta-tag">{{ newsSources[activeDetail.item.source] || '官方资讯' }}</span>
                <span class="tabnums">发布于 {{ dateFmt.format(activeDetail.item.time) }}</span>
              </div>
              <div class="pz-mr-head-actions">
                <button
                  type="button"
                  class="secondary pz-mr-src-btn"
                  @click="openNewsSource(activeDetail.item)"
                >
                  <span>阅读官方原文</span>
                  <PxIcon name="externalLink" />
                </button>
                <button
                  type="button"
                  class="ghost pz-mr-close"
                  aria-label="关闭详情"
                  title="关闭"
                  @click="closeDetail"
                >
                  <PxIcon name="close" />
                </button>
              </div>
            </header>

            <div class="pz-mc-news-scroll" @click="onRichBodyClick">
              <p v-if="detailError" class="small notice-error" role="alert">{{ detailError }}</p>
              <h2 class="pz-mc-news-title">{{ activeDetail.item.title }}</h2>
              <span
                v-if="activeDetail.item.image"
                class="pz-mr-cover-banner"
                :data-art-url="activeDetail.item.image"
                aria-hidden="true"
              ></span>
              <div v-if="detailPatchLoading" class="pz-discover-status" role="status">
                <PixelLoader small label="正在加载完整官方更新日志" />
              </div>
              <div v-else-if="detailPatchHtml" class="pz-md-body" v-html="detailPatchHtml"></div>
              <div v-else class="pz-md-body">
                <p>{{ activeDetail.item.summary || '点击右上角「阅读官方原文」在浏览器中查看完整图文报道。' }}</p>
              </div>
            </div>
          </template>
        </div>
      </div>
    </Teleport>
  </div>
</template>
