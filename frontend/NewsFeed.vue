<script lang="ts">
import type { NewsItem, NewsSnapshot } from './launcher-types'
import { ref, shallowRef } from 'vue'

const feed = shallowRef<NewsSnapshot>()
const refreshing = ref(false)
const failed = ref(false)
const current = ref<'community' | 'game'>('community')
const patchCache = new Map<string, string>()
let lastAttempt = 0

async function refresh(force = false) {
  if (refreshing.value || (!force && Date.now() - lastAttempt < 30 * 60 * 1000)) return
  const api = window.launcher
  refreshing.value = true
  lastAttempt = Date.now()
  failed.value = false
  try {
    if (!feed.value) feed.value = await api.call('cachedNews')
    feed.value = await api.call('refreshNews', { force })
  } catch {
    failed.value = true
  } finally {
    refreshing.value = false
  }
}
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, useTemplateRef, watchPostEffect } from 'vue'
import PixelLoader from './PixelLoader.vue'
import PxIcon from './PxIcon.vue'

const props = defineProps<{ home?: boolean }>()
const sources = { mojang: 'Minecraft', java: 'Minecraft Java', modrinth: 'Modrinth' }
const versions = { release: '正式版', snapshot: '快照', preview: '预发布', candidate: '候选版' }
const root = useTemplateRef<HTMLElement>('root')
const dialog = useTemplateRef<HTMLDialogElement>('patch-dialog')
const selected = shallowRef<NewsItem>()
const patch = ref('')
const patchLoading = ref(false)
const message = ref('')
const tabLabel = computed(() => props.home ? '社区新闻' : current.value === 'community' ? '社区动态' : '游戏更新')
const items = computed(() => {
  const all = feed.value?.items ?? []
  if (props.home) return all.slice(0, 4)
  return all.filter((item) => (item.source === 'java') === (current.value === 'game'))
})
const showingCache = computed(() => failed.value || feed.value?.unavailable.some((source) =>
  props.home || (source === 'java') === (current.value === 'game')))
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'UTC' })
let patchRequest = 0

onMounted(() => { void refresh() })
watchPostEffect(() => {
  if (items.value.some((item) => item.image)) {
    root.value?.dispatchEvent(new Event('launcher-artwork-change', { bubbles: true }))
  }
})

async function openArticle(item: NewsItem) {
  message.value = ''
  if (item.source !== 'java') return openExternal(item.link)
  selected.value = item
  patch.value = patchCache.get(item.id) ?? ''
  const request = ++patchRequest
  patchLoading.value = !!item.patch && !patch.value
  await nextTick()
  dialog.value?.showModal()
  if (!patchLoading.value) return
  try {
    const body = await window.launcher.call('newsPatchNotes', { id: item.id })
    if (body) patchCache.set(item.id, body)
    if (request === patchRequest) patch.value = body
  } catch {
    // Keep the cached summary visible when the full release notes are unavailable.
  } finally {
    if (request === patchRequest) patchLoading.value = false
  }
}

async function openExternal(url: string) {
  try {
    await window.launcher.call('openNewsArticle', { url })
  } catch {
    message.value = '无法打开原网页。'
  }
}
</script>

<template>
  <section ref="root" class="news-feed" :aria-label="home ? undefined : tabLabel" :aria-labelledby="home ? 'home-news-title' : undefined">
    <div v-if="home" class="home-section-heading">
      <h2 id="home-news-title">社区新闻 <small>Minecraft</small></h2>
      <button type="button" class="ghost" data-route="news">全部新闻</button>
    </div>
    <div v-else class="news-toolbar">
      <div class="row" role="group" aria-label="新闻分类">
        <button type="button" :class="current === 'community' ? 'primary' : 'ghost'" :aria-pressed="current === 'community'"
          @click="current = 'community'">社区动态</button>
        <button type="button" :class="current === 'game' ? 'primary' : 'ghost'" :aria-pressed="current === 'game'"
          @click="current = 'game'">游戏更新</button>
      </div>
      <button type="button" class="secondary" :disabled="refreshing" @click="refresh(true)">
        <PixelLoader v-if="refreshing" small label="刷新中" />
        <template v-else>刷新</template>
      </button>
    </div>
    <p v-if="message" class="small notice-error" role="alert">{{ message }}</p>
    <p v-if="!home && items.length && showingCache" class="small muted news-status" role="status">新闻源暂不可用，正在显示已有内容。</p>
    <div v-if="!items.length" :class="home ? 'home-modpack-status' : 'card news-empty'" role="status">
      <PixelLoader v-if="refreshing" label="正在获取新闻" />
      <span v-else class="muted">暂时没有可显示的新闻。</span>
      <button v-if="home && !refreshing" type="button" class="secondary" @click="refresh(true)">重试</button>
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
            {{ item.summary || (item.source === 'java' ? '点击查看完整版本更新日志。' : '点击打开 Minecraft 官方资讯原文。') }}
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
    <div v-else class="card news-list">
      <article v-for="item in items" :key="item.source + ':' + item.id" class="news-article">
        <span v-if="item.image" class="news-cover" :data-art-url="item.image" aria-hidden="true"></span>
        <div class="news-copy">
          <p class="news-meta muted">{{ sources[item.source] }} <span class="news-date">· {{ date.format(item.time) }}</span><template v-if="item.type">
            · {{ versions[item.type] }}</template></p>
          <h2><button type="button" class="news-title-button" @click="openArticle(item)">{{ item.title }}</button></h2>
          <p v-if="item.summary" class="news-summary">{{ item.summary }}</p>
        </div>
        <button type="button" class="secondary news-open" @click="openArticle(item)">
          {{ item.source === 'java' ? '查看日志' : '打开原文' }}
        </button>
      </article>
    </div>
    <p v-if="home && items.length && showingCache" class="small muted news-cache-note" role="status">新闻源暂不可用，正在显示已有内容。</p>
    <Teleport to="body">
      <dialog ref="patch-dialog" class="news-patch-dialog" aria-labelledby="news-patch-title"
        @close="++patchRequest; selected = undefined">
        <template v-if="selected">
          <div class="dialog-deck-bar">
            <span class="dialog-deck-tag">{{ sources.java }} · {{ date.format(selected.time) }}</span>
            <button type="button" class="ghost dialog-deck-close" aria-label="关闭" @click="dialog?.close()">×</button>
          </div>
          <div class="dialog-deck-body news-patch-content">
            <h2 id="news-patch-title" class="dialog-deck-title">{{ selected.title }}</h2>
            <p v-if="patchLoading" class="small muted" role="status"><PixelLoader small label="正在加载完整日志" /></p>
            <p v-else-if="!patch" class="small muted">完整日志暂不可用。</p>
            <div class="news-patch-text">{{ patch || selected.summary }}</div>
            <p v-if="message" class="small notice-error" role="alert">{{ message }}</p>
            <div class="row dialog-actions">
              <button type="button" class="ghost" @click="openExternal(selected.link)">Minecraft 更新页</button>
              <button type="button" class="secondary" @click="dialog?.close()">关闭</button>
            </div>
          </div>
        </template>
      </dialog>
    </Teleport>
  </section>
</template>
