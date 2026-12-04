<script lang="ts">
import type { PublicServer } from './launcher-types'

type Filters = { query: string; version: string; category: string }
let cached: { filters: Filters; results: PublicServer[]; next: number | null } | undefined
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watchPostEffect } from 'vue'
import type { GameVersion, Instance, PublicServerDetails } from './launcher-types'
import ServerOnlineStatus from './ServerOnlineStatus.vue'
import PixelLoader from './PixelLoader.vue'
import PxIcon from './PxIcon.vue'

const props = defineProps<{
  instances: Instance[]
  versions: GameVersion[]
  selected: string | null
  launching: boolean
  join: (instance: string, address: string) => Promise<void>
  install: (server: PublicServerDetails) => Promise<void>
}>()
const api = window.launcher
const query = ref(cached?.filters.query ?? '')
const version = ref(cached?.filters.version ?? '')
const category = ref(cached?.filters.category ?? '')
const results = shallowRef<PublicServer[]>(cached?.results ?? [])
const next = ref(cached?.next ?? null)
const sentinel = ref<HTMLElement | null>(null)
const loading = ref(!cached)
const searchError = ref<{ message: string; more: boolean } | null>(null)
const expanded = ref('')
const details = shallowRef<PublicServerDetails | null>(null)
const detailError = ref('')
const target = ref('')
const submitting = ref(false)
const copiedAddress = ref('')
let copyTimer = 0
let request = 0
let detailRequest = 0
let active = true
const versionOptions = computed(() => [...new Set([
  ...props.versions.filter(({ type }) => type === 'release').map(({ id }) => id),
  ...props.instances.map((item) => item.version),
  ...(version.value ? [version.value] : []),
])])
const categories = [
  ['', '全部玩法'], ['smp', '生存联机'], ['pvp', 'PVP'], ['skyblock', '空岛'],
  ['minigames', '小游戏'], ['technical', '技术生存'],
]
const loaders = { vanilla: '原版', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', optifine: 'OptiFine', quilt: 'Quilt' }
const loaderIcons: Record<string, { src: string; pixel?: boolean }> = {
  vanilla: { src: 'game-blocks/grass-block.png', pixel: true },
  fabric: { src: 'loaders/fabric.png', pixel: true },
  forge: { src: 'loaders/forge.png' },
  neoforge: { src: 'loaders/neoforge.png', pixel: true },
  optifine: { src: 'loaders/optifine.png', pixel: true },
  quilt: { src: 'loaders/quilt.png' },
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function compatible(server: PublicServerDetails, item: Instance) {
  if (!server.pack) return item.loader === 'vanilla' && (server.games.includes(item.version) || item.version === server.version)
  return item.pack?.platform === 'modrinth' && item.pack.project === server.pack.project &&
    item.pack.releaseId === server.pack.version && item.loader === server.loader && item.version === server.version
}
const matches = computed(() => details.value ? props.instances.filter((item) => compatible(details.value!, item)) : [])
const chosen = computed(() => matches.value.find((item) => item.id === target.value))

function closeDetails() {
  expanded.value = ''
  details.value = null
  detailError.value = ''
  ++detailRequest
}

async function search(more = false) {
  const offset = more ? next.value : 0
  if (offset === null || (more && (loading.value || searchError.value || !cached))) return
  const token = ++request
  const filters = more && cached ? cached.filters : { query: query.value.trim(), version: version.value, category: category.value }
  loading.value = true
  searchError.value = null
  if (!more) closeDetails()
  try {
    const data = await api.call('searchPublicServers', { ...filters, offset })
    if (!active || request !== token) return
    const merged = new Map((more ? results.value : []).map((server) => [server.id, server]))
    for (const server of data.results) merged.set(server.id, server)
    results.value = [...merged.values()]
    next.value = data.next !== null && data.next > offset ? data.next : null
    cached = { filters, results: results.value, next: next.value }
  } catch (error) {
    if (active && request === token) searchError.value = { message: message(error), more }
  } finally {
    if (active && request === token) loading.value = false
  }
}

function centerExpandedServer(id: string) {
  requestAnimationFrame(() => {
    const panel = document.getElementById('public-server-' + id)
    const row = panel?.closest<HTMLElement>('li')
    const scroller = row?.closest<HTMLElement>('main')
    if (!row || !scroller) return
    const pageRect = scroller.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    const headerH = row.querySelector<HTMLElement>('.public-server-row')?.offsetHeight || 74
    const innerH = row.querySelector<HTMLElement>('.public-server-panel-content')?.scrollHeight || 0
    const finalH = Math.max(rowRect.height, headerH + innerH)
    const target = scroller.scrollTop + (rowRect.top - pageRect.top) - Math.max(20, (pageRect.height - finalH) / 2)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    scroller.scrollTo({ top: Math.max(0, target), behavior: reduced ? 'instant' : 'smooth' })
  })
}

async function inspect(id: string) {
  if (submitting.value) return
  if (expanded.value === id) { closeDetails(); return }
  const attempt = ++detailRequest
  expanded.value = id
  details.value = null
  detailError.value = ''
  centerExpandedServer(id)
  try {
    const server = await api.call('publicServerDetails', { id })
    if (!active || detailRequest !== attempt) return
    details.value = server
    target.value = matches.value.find((item) => item.id === props.selected && !item.running)?.id ||
      matches.value.find((item) => !item.running)?.id || matches.value[0]?.id || ''
    centerExpandedServer(id)
  } catch (error) {
    if (active && detailRequest === attempt) {
      detailError.value = message(error)
      centerExpandedServer(id)
    }
  }
}

async function connect() {
  const server = details.value
  if (!server || submitting.value || props.launching || chosen.value?.running) return
  submitting.value = true
  try {
    if (chosen.value) await props.join(chosen.value.id, server.address)
    else await props.install(server)
  } catch (error) {
    if (active) detailError.value = message(error)
  } finally {
    submitting.value = false
  }
}

watchPostEffect((cleanup) => {
  const marker = sentinel.value
  if (!marker || loading.value || searchError.value || next.value === null) return
  const observer = new IntersectionObserver(([entry]) => {
    if (active && entry?.isIntersecting) void search(true)
  }, { root: marker.closest('main'), rootMargin: '0px', threshold: 1 })
  observer.observe(marker)
  cleanup(() => observer.disconnect())
})

async function copyAddress(address: string) {
  if (!address) return
  try {
    await navigator.clipboard.writeText(address)
    copiedAddress.value = address
    clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => {
      if (copiedAddress.value === address) copiedAddress.value = ''
    }, 1600)
  } catch {}
}

function serverPageUrl(server: PublicServer) {
  return server.url || `https://modrinth.com/server/${server.slug || server.id}`
}

async function openServerPage(server: PublicServer) {
  try {
    await api.call('openPublicServerPage', { url: serverPageUrl(server) })
  } catch (error) {
    detailError.value = message(error)
  }
}

onMounted(() => { if (!cached) void search() })
onBeforeUnmount(() => {
  active = false
  clearTimeout(copyTimer)
})
</script>

<template>
  <div class="public-servers">
    <div class="heading">
      <button type="button" class="back-button" data-route="home" aria-label="返回" title="返回">
        <PxIcon name="back" />
      </button>
      <h1>浏览公开服</h1>
      <span class="muted small">Modrinth</span>
    </div>
    <form class="row public-server-filters" @submit.prevent="search()">
      <span class="search-box grow">
        <input v-model="query" type="search" maxlength="100" aria-label="搜索公开服" placeholder="搜索公开服名称">
        <button type="submit" class="primary search-box-btn" aria-label="搜索" title="搜索" :disabled="submitting">
          <PxIcon name="search" />
        </button>
      </span>
      <select v-model="version" aria-label="游戏版本" @change="search()">
        <option value="">全部游戏版本</option>
        <option v-for="item in versionOptions" :key="item" :value="item">{{ item }}</option>
      </select>
      <select v-model="category" aria-label="玩法" @change="search()">
        <option v-for="[value, label] in categories" :key="value" :value="value">{{ label }}</option>
      </select>
    </form>
    <p v-if="searchError && !searchError.more" class="notice-error public-server-status" role="alert">{{ searchError.message }}</p>
    <div v-else-if="!results.length && next === null" class="muted public-server-status" role="status">
      <PixelLoader v-if="loading" label="正在查询公开服" />
      <template v-else>没有符合条件的公开服。</template>
    </div>
    <ul v-if="results.length" class="card public-server-results" :aria-busy="loading">
      <li v-for="server in results" :key="server.id" :class="{ 'is-expanded': expanded === server.id }">
        <button type="button" class="public-server-row" :aria-expanded="expanded === server.id"
          :aria-controls="'public-server-' + server.id" :aria-labelledby="'public-server-name-' + server.id"
          :aria-describedby="'public-server-meta-' + server.id"
          :disabled="submitting" @click="inspect(server.id)">
          <span class="public-server-icon" aria-hidden="true">
            <img v-if="server.icon" :src="server.icon" alt="" loading="lazy">
            <PxIcon v-else name="server" />
          </span>
          <span class="public-server-copy">
            <strong :id="'public-server-name-' + server.id" class="public-server-name">{{ server.name }}</strong>
            <span v-if="server.summary" class="public-server-summary muted small" :title="server.summary">{{ server.summary }}</span>
            <span :id="'public-server-meta-' + server.id" class="row muted small public-server-meta">
              <span>{{ server.pack ? '需要整合包' : '原版' }}</span>
              <span v-if="server.recommended">{{ server.recommended }}</span>
              <ServerOnlineStatus :status="server" />
            </span>
          </span>
          <PxIcon name="chevronDown" class="public-server-chevron" />
        </button>
        <div :id="'public-server-' + server.id" :inert="expanded !== server.id">
          <Transition name="public-server-expand">
            <div v-if="expanded === server.id" class="public-server-panel">
              <div class="public-server-panel-content">
                <div class="public-server-details">
                  <template v-if="detailError && !details">
                    <p class="notice-error small ps-feedback" role="alert">{{ detailError }}</p>
                    <div class="ps-action-bar">
                      <div class="ps-action-left">
                        <span class="ps-inline-addr">
                          <span class="muted small">连接地址</span>
                          <strong class="ps-spec-value">{{ server.address }}</strong>
                          <button type="button" class="ps-copy-btn" @click.stop="copyAddress(server.address)">
                            {{ copiedAddress === server.address ? '已复制' : '复制' }}
                          </button>
                        </span>
                      </div>
                      <div class="ps-action-buttons">
                        <button type="button" class="secondary ps-web-btn" @click="openServerPage(server)">服务器网页 ↗</button>
                      </div>
                    </div>
                  </template>
                  <div v-else-if="!details" class="muted small ps-feedback" role="status"><PixelLoader small label="正在读取服主配置" /></div>
                  <template v-if="details">
                    <p v-if="detailError" class="notice-error small ps-feedback" role="alert">{{ detailError }}</p>
                    <div class="ps-spec-grid" :class="{ 'is-two': !details.pack }">
                      <div class="ps-spec-cell">
                        <div class="ps-spec-head">
                          <span class="ps-spec-label">连接地址</span>
                          <button type="button" class="ps-copy-btn" @click.stop="copyAddress(details.address)">
                            {{ copiedAddress === details.address ? '已复制' : '复制' }}
                          </button>
                        </div>
                        <strong class="ps-spec-value" :title="details.address">{{ details.address }}</strong>
                      </div>
                      <div class="ps-spec-cell">
                        <span class="ps-spec-label">{{ details.pack ? '游戏版本' : '推荐版本' }}</span>
                        <strong class="ps-spec-value ps-spec-with-icon">
                          <img
                            v-if="details.loader && loaderIcons[details.loader]"
                            :src="loaderIcons[details.loader].src"
                            :class="['ps-spec-img', { 'is-pixel': loaderIcons[details.loader].pixel }]"
                            alt=""
                            draggable="false"
                          >
                          <span class="ps-spec-text">{{ [details.version, details.loader ? loaders[details.loader] : ''].filter(Boolean).join(' · ') || '见服务器网页' }}</span>
                        </strong>
                      </div>
                      <div v-if="details.pack" class="ps-spec-cell">
                        <span class="ps-spec-label">所需整合包</span>
                        <strong class="ps-spec-value ps-spec-with-icon" :title="[details.pack.name || server.name, details.release].filter(Boolean).join(' · ')">
                          <svg class="ps-spec-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"
                            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M4 8.5 7 4h10l3 4.5V18.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V8.5Z"/>
                            <path d="M4 8.5h16M12 4v4.5M9.5 13h5"/>
                          </svg>
                          <span class="ps-spec-text">{{ [details.pack.name || server.name, details.release].filter(Boolean).join(' · ') }}</span>
                        </strong>
                      </div>
                    </div>
                    <div class="ps-action-bar">
                      <div class="ps-action-left">
                        <select v-if="!details.packUnavailable && matches.length" v-model="target" aria-label="加入所用实例" :disabled="submitting">
                          <option v-for="item in matches" :key="item.id" :value="item.id" :disabled="item.running">{{ item.name }} · {{ item.version }}</option>
                        </select>
                        <span v-else class="ps-action-hint">
                          {{ details.packUnavailable || (details.pack ? '将自动安装所需整合包并加入服务器' : '将自动准备兼容原版实例并加入服务器') }}
                        </span>
                      </div>
                      <div class="ps-action-buttons">
                        <button type="button" :class="[details.packUnavailable ? 'primary' : 'secondary', 'ps-web-btn']" @click="openServerPage(details)">服务器网页 ↗</button>
                        <button v-if="!details.packUnavailable" type="button" class="primary ps-join-btn" :disabled="launching || submitting || chosen?.running" @click="connect">
                          <PixelLoader v-if="submitting" small label="请稍候" />
                          <template v-else>{{ chosen ? '加入服务器' : '安装并加入' }}</template>
                        </button>
                      </div>
                    </div>
                  </template>
                </div>
              </div>
            </div>
          </Transition>
        </div>
      </li>
    </ul>
    <div v-if="next !== null && !searchError" ref="sentinel" class="public-server-sentinel muted small" role="status">
      <PixelLoader v-if="loading" small label="正在加载更多公开服" />
    </div>
    <p v-else-if="searchError?.more" class="notice-error public-server-status" role="alert">{{ searchError.message }}</p>
  </div>
</template>
