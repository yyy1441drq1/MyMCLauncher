<script lang="ts">
import type { NewsItem, NewsSnapshot } from './launcher-types'
import { ref, shallowRef } from 'vue'

type NewsTab = 'mojang' | 'java' | 'modrinth'

const feed = shallowRef<NewsSnapshot>()
const refreshing = ref(false)
const failed = ref(false)
const current = ref<NewsTab>('mojang')
const patchHtmlCache = new Map<string, string>()
let lastAttempt = 0

async function refresh(force = false) {
  if (refreshing.value || (!force && Date.now() - lastAttempt < 30 * 60 * 1000)) return
  const api = window.launcher
  refreshing.value = true
  lastAttempt = Date.now()
  failed.value = false
  try {
    if (!feed.value) {
      const cached = await api.call('cachedNews').catch(() => undefined)
      if (cached) feed.value = cached
    }
    feed.value = await api.call('refreshNews', { force })
  } catch {
    failed.value = true
  } finally {
    refreshing.value = false
  }
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watchPostEffect } from 'vue'
import { renderPatchNotesHtml } from './rich-text'
import PixelLoader from './PixelLoader.vue'
import PxIcon from './PxIcon.vue'

const props = defineProps<{ home?: boolean }>()
const sources: Record<NewsTab, string> = {
  mojang: 'Minecraft 官方',
  java: 'Minecraft: Java Edition',
  modrinth: 'Modrinth',
}
const versions: Record<string, string> = {
  release: '正式版',
  snapshot: '快照',
  preview: '预发布',
  candidate: '候选版',
}

const root = useTemplateRef<HTMLElement>('root')
const modalRoot = useTemplateRef<HTMLElement>('modalRoot')
const selected = shallowRef<NewsItem | null>(null)
const modalOpen = ref(false)
const articleHtml = ref('')
const articleLoading = ref(false)
const message = ref('')
const modalError = ref('')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
let openSeq = 0
let closeTimer = 0

const tabLabel = computed(() =>
  props.home
    ? '社区新闻'
    : current.value === 'mojang'
      ? '官方动态'
      : current.value === 'java'
        ? '游戏更新'
        : 'Modrinth 资讯',
)

const items = computed(() => {
  const all = feed.value?.items ?? []
  if (props.home) return all.filter((item) => item.source !== 'modrinth').slice(0, 4)
  return all.filter((item) => item.source === current.value)
})

const showingCache = computed(
  () =>
    failed.value ||
    Boolean(
      feed.value?.unavailable.some((source) =>
        props.home ? source !== 'modrinth' : source === current.value,
      ),
    ),
)

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'UTC' })

function triggerArtworkSync(el?: HTMLElement | null) {
  const target = el || root.value
  if (target) {
    target.dispatchEvent(new Event('launcher-artwork-change', { bubbles: true }))
  }
}

watchPostEffect(() => {
  if (items.value.some((item) => item.image) || current.value) {
    triggerArtworkSync(root.value)
  }
})

watchPostEffect(() => {
  if (selected.value && modalRoot.value) {
    triggerArtworkSync(modalRoot.value)
  }
})

async function openArticle(item: NewsItem) {
  clearTimeout(closeTimer)
  message.value = ''
  modalError.value = ''
  selected.value = item
  articleHtml.value = ''
  articleLoading.value = false
  const req = ++openSeq

  if (item.source === 'java') {
    const cached = patchHtmlCache.get(item.id) || ''
    articleHtml.value = cached
    if (!cached && item.patch) {
      articleLoading.value = true
      void window.launcher
        .call('newsPatchNotesHtml', { id: item.id })
        .then((raw) => {
          const html = raw ? renderPatchNotesHtml(raw) : ''
          if (html) patchHtmlCache.set(item.id, html)
          if (req === openSeq) articleHtml.value = html
        })
        .catch(() => {})
        .finally(() => {
          if (req === openSeq) articleLoading.value = false
        })
    }
  } else if (item.body) {
    articleHtml.value = renderPatchNotesHtml(item.body)
  }

  await nextTick()
  triggerArtworkSync(modalRoot.value)
  if (reducedMotion.matches) {
    modalOpen.value = true
    return
  }
  void modalRoot.value?.offsetWidth
  requestAnimationFrame(() => {
    if (req === openSeq) modalOpen.value = true
  })
}

function closeArticle() {
  if (!selected.value) return
  ++openSeq
  modalOpen.value = false
  if (reducedMotion.matches) {
    selected.value = null
    return
  }
  clearTimeout(closeTimer)
  closeTimer = window.setTimeout(() => {
    selected.value = null
  }, 220)
}

async function openExternal(url: string) {
  modalError.value = ''
  try {
    await window.launcher.call('openNewsArticle', { url })
  } catch {
    modalError.value = '无法打开原网页。'
  }
}

async function openExternalLink(url: string) {
  if (!url) return
  modalError.value = ''
  try {
    await window.launcher.call('openExternalUrl', { url })
  } catch {
    modalError.value = '无法在浏览器中打开该链接。'
  }
}

function onRichBodyClick(event: MouseEvent) {
  const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[data-ext-url]')
  if (!anchor) return
  event.preventDefault()
  const url = anchor.dataset.extUrl
  if (url) void openExternalLink(url)
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && selected.value) {
    event.preventDefault()
    event.stopPropagation()
    closeArticle()
  }
}

onMounted(() => {
  // Entering All News always refreshes automatically; home preview respects cache TTL
  void refresh(!props.home)
  window.addEventListener('keydown', onKeyDown, true)
})

onBeforeUnmount(() => {
  clearTimeout(closeTimer)
  window.removeEventListener('keydown', onKeyDown, true)
})
</script>

<template>
  <section
    ref="root"
    class="news-feed"
    :aria-label="home ? undefined : tabLabel"
    :aria-labelledby="home ? 'home-news-title' : undefined"
  >
    <div v-if="home" class="home-section-heading">
      <h2 id="home-news-title">社区新闻 <small>Minecraft</small></h2>
      <button type="button" class="ghost" data-route="news">全部新闻</button>
    </div>
    <div v-else class="news-toolbar">
      <div class="news-mode-switch" role="group" aria-label="新闻分类">
        <button
          type="button"
          class="news-mode-btn"
          :aria-pressed="current === 'mojang'"
          @click="current = 'mojang'"
        >官方动态</button>
        <button
          type="button"
          class="news-mode-btn"
          :aria-pressed="current === 'java'"
          @click="current = 'java'"
        >游戏更新</button>
        <button
          type="button"
          class="news-mode-btn"
          :aria-pressed="current === 'modrinth'"
          @click="current = 'modrinth'"
        >Modrinth</button>
      </div>
    </div>

    <p v-if="message" class="small notice-error" role="alert">{{ message }}</p>
    <p v-if="!home && items.length && showingCache" class="small muted news-status" role="status">
      新闻源暂不可用，正在显示已有内容。
    </p>

    <div v-if="!items.length" :class="home ? 'home-modpack-status' : 'card news-empty'" role="status">
      <PixelLoader v-if="refreshing" label="正在获取新闻" />
      <span v-else class="muted">暂时没有可显示的新闻。</span>
    </div>

    <div v-else-if="home" class="home-modpack-grid home-news-grid">
      <button
        v-for="item in items"
        :key="item.source + ':' + item.id"
        type="button"
        class="home-modpack home-news-tile"
        :aria-label="item.title"
        @click="openArticle(item)"
      >
        <span class="home-modpack-cover" :data-art-url="item.image || undefined" aria-hidden="true">
          <span class="home-modpack-cover-icon">
            <PxIcon name="news" />
          </span>
        </span>
        <span class="home-modpack-copy">
          <span class="home-modpack-title">
            <strong :title="item.title">{{ item.title }}</strong>
          </span>
          <span class="home-modpack-description" :title="item.summary || item.title">
            {{ item.summary || (item.source === 'java' ? '点击查看完整版本更新日志。' : '点击预览官方资讯。') }}
          </span>
          <span class="home-modpack-metrics">
            <span>
              <PxIcon name="updated" />{{ date.format(item.time) }}
            </span>
            <span>{{ sources[item.source] }}</span>
            <span class="home-modpack-tag">{{ item.type ? versions[item.type] : '资讯' }}</span>
          </span>
        </span>
      </button>
    </div>

    <div v-else class="card news-list" :class="{ 'is-text-feed': current === 'modrinth' }">
      <article
        v-for="item in items"
        :key="item.source + ':' + item.id"
        class="news-article"
        :class="{ 'is-text-only': !item.image }"
      >
        <span
          v-if="item.image"
          class="news-cover"
          :data-art-url="item.image"
          aria-hidden="true"
          @click="openArticle(item)"
        ></span>
        <div class="news-copy">
          <p class="news-meta muted">
            {{ sources[item.source] }}
            <span class="news-date">· {{ date.format(item.time) }}</span>
            <template v-if="item.type"> · {{ versions[item.type] || item.type }}</template>
          </p>
          <h2>
            <button type="button" class="news-title-button" @click="openArticle(item)">
              {{ item.title }}
            </button>
          </h2>
          <p v-if="item.summary" class="news-summary">{{ item.summary }}</p>
        </div>
      </article>
    </div>

    <p v-if="home && items.length && showingCache" class="small muted news-cache-note" role="status">
      新闻源暂不可用，正在显示已有内容。
    </p>

    <!-- Unified Clean Flat Pixel Article Preview Modal -->
    <Teleport to="body">
      <div
        v-if="selected"
        ref="modalRoot"
        class="pz-as-backdrop"
        :class="{ 'is-open': modalOpen }"
        role="dialog"
        aria-modal="true"
        :aria-label="selected.title"
        @click.self="closeArticle"
      >
        <div class="pz-mr-modal is-news">
          <header class="pz-mc-news-head">
            <div class="pz-mc-news-meta">
              <span v-if="selected.type" class="pz-ver-mc">
                {{ versions[selected.type] || selected.type }}
              </span>
              <span class="pz-mr-meta-tag">{{ sources[selected.source] || '官方资讯' }}</span>
              <span class="tabnums">发布于 {{ date.format(selected.time) }}</span>
            </div>
            <div class="pz-mr-head-actions">
              <button
                type="button"
                class="secondary pz-mr-src-btn"
                @click="openExternal(selected.link)"
              >
                <span>阅读官方原文</span>
                <PxIcon name="externalLink" />
              </button>
              <button
                type="button"
                class="ghost pz-mr-close"
                aria-label="关闭预览"
                title="关闭"
                @click="closeArticle"
              >
                <PxIcon name="close" />
              </button>
            </div>
          </header>

          <div class="pz-mc-news-scroll" @click="onRichBodyClick">
            <p v-if="modalError" class="small notice-error" role="alert">{{ modalError }}</p>
            <h2 class="pz-mc-news-title">{{ selected.title }}</h2>
            <span
              v-if="selected.image"
              class="pz-mr-cover-banner"
              :data-art-url="selected.image"
              aria-hidden="true"
            ></span>
            <div v-if="articleLoading" class="pz-discover-status" role="status">
              <PixelLoader small label="正在加载完整内容" />
            </div>
            <div v-else-if="articleHtml" class="pz-md-body" v-html="articleHtml"></div>
            <div v-else class="pz-md-body">
              <p>{{ selected.summary || '点击右上角「阅读官方原文」在浏览器中查看完整报道。' }}</p>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>
