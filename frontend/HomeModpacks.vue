<script lang="ts">
import { reactive, ref } from 'vue'
import type { ResourceProject } from './launcher-types'

type ModpackMode = 'downloads' | 'updated'
interface ModpackPool {
  visible: ResourceProject[]
  reserve: ResourceProject[]
  seenIds: Set<string>
  usedOffsets: Set<number>
  total: number
  loadedAt: number
}

const BATCH_SIZE = 4
const PAGE_SIZE = 12
const FRESH_MS = 30 * 60 * 1000
const MAX_RANDOM_WINDOW: Record<ModpackMode, number> = {
  downloads: 480,
  updated: 240,
}

const mode = ref<ModpackMode>('downloads')
const loading = ref(false)
const failed = ref(false)
const pools = reactive<Record<ModpackMode, ModpackPool>>({
  downloads: { visible: [], reserve: [], seenIds: new Set(), usedOffsets: new Set(), total: 0, loadedAt: 0 },
  updated: { visible: [], reserve: [], seenIds: new Set(), usedOffsets: new Set(), total: 0, loadedAt: 0 },
})

let requestSeq = 0

function shuffle<T>(list: readonly T[]): T[] {
  const arr = [...list]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

function pickRandomOffset(pool: ModpackPool, targetMode: ModpackMode): number {
  const maxRange = Math.min(pool.total || MAX_RANDOM_WINDOW[targetMode], MAX_RANDOM_WINDOW[targetMode])
  const pageCount = Math.max(1, Math.floor(maxRange / PAGE_SIZE))
  if (pool.usedOffsets.size >= pageCount) {
    pool.usedOffsets.clear()
  }
  const available: number[] = []
  for (let page = 0; page < pageCount; page++) {
    const off = page * PAGE_SIZE
    if (!pool.usedOffsets.has(off)) available.push(off)
  }
  const chosen = available[Math.floor(Math.random() * available.length)] ?? 0
  pool.usedOffsets.add(chosen)
  return chosen
}

function takeBatch(pool: ModpackPool, candidates: ResourceProject[]): ResourceProject[] {
  const currentIds = new Set(pool.visible.map((item) => item.id))
  const withCover = shuffle(candidates.filter((p) => p.gallery?.length && !currentIds.has(p.id)))
  const withoutCover = shuffle(candidates.filter((p) => !p.gallery?.length && !currentIds.has(p.id)))
  const ordered = [...withCover, ...withoutCover]
  const picked = ordered.slice(0, BATCH_SIZE)
  pool.reserve = ordered.slice(BATCH_SIZE)
  for (const item of picked) pool.seenIds.add(item.id)
  return picked
}

async function fetchPage(targetMode: ModpackMode, offset: number, reset = false) {
  const pool = pools[targetMode]
  if (reset) {
    pool.visible = []
    pool.reserve = []
    pool.seenIds.clear()
    pool.usedOffsets.clear()
  }
  const token = ++requestSeq
  loading.value = true
  failed.value = false
  try {
    const { results, total } = await window.launcher.call('projectSearch', {
      platform: 'modrinth',
      type: 'modpack',
      sort: targetMode,
      offset,
    })
    if (token !== requestSeq) return
    if (total > 0) pool.total = total
    pool.loadedAt = Date.now()
    pool.usedOffsets.add(offset)
    const unseen = results.filter((p) => !pool.seenIds.has(p.id))
    const source = unseen.length >= BATCH_SIZE ? unseen : results
    const picked = takeBatch(pool, source)
    if (picked.length) pool.visible = picked
  } catch {
    if (token === requestSeq) failed.value = true
  } finally {
    if (token === requestSeq) loading.value = false
  }
}

async function ensureLoaded(targetMode: ModpackMode) {
  const pool = pools[targetMode]
  const expired = pool.loadedAt > 0 && Date.now() - pool.loadedAt >= FRESH_MS
  if (expired || !pool.visible.length) {
    await fetchPage(targetMode, 0, true)
  }
}

async function switchMode(next: ModpackMode) {
  if (mode.value === next && pools[next].visible.length) return
  mode.value = next
  failed.value = false
  await ensureLoaded(next)
}

async function nextBatch() {
  if (loading.value) return
  const targetMode = mode.value
  const pool = pools[targetMode]
  const expired = pool.loadedAt > 0 && Date.now() - pool.loadedAt >= FRESH_MS
  if (expired) {
    await fetchPage(targetMode, pickRandomOffset(pool, targetMode), true)
    return
  }
  if (pool.seenIds.size >= Math.min(pool.total || MAX_RANDOM_WINDOW[targetMode], MAX_RANDOM_WINDOW[targetMode]) - BATCH_SIZE) {
    pool.seenIds.clear()
  }
  const nextOffset = pickRandomOffset(pool, targetMode)
  await fetchPage(targetMode, nextOffset, false)
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, useTemplateRef, watchPostEffect } from 'vue'
import PxIcon from './PxIcon.vue'
import PixelLoader from './PixelLoader.vue'

defineProps<{ openProject: (project: ResourceProject) => void }>()

const section = useTemplateRef<HTMLElement>('section')
const number = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const categoryNames: Record<string, string> = {
  adventure: '冒险', challenging: '硬核', combat: '战斗', 'kitchen-sink': '水槽包', kitchen_sink: '水槽包', lightweight: '轻量',
  magic: '魔法', multiplayer: '多人', optimization: '性能优化', quests: '任务', technology: '科技',
}
const activePool = computed(() => pools[mode.value])
const visibleProjects = computed(() => activePool.value.visible)

let observer: IntersectionObserver | undefined

onMounted(() => {
  if (!section.value) return
  const pool = pools[mode.value]
  const needsLoad = !pool.visible.length || (pool.loadedAt > 0 && Date.now() - pool.loadedAt >= FRESH_MS)
  if (!needsLoad) return
  observer = new IntersectionObserver(([entry]) => {
    if (!entry?.isIntersecting) return
    observer?.disconnect()
    void ensureLoaded(mode.value)
  }, { root: section.value.closest('main'), rootMargin: '0px 0px 240px' })
  observer.observe(section.value)
})
onBeforeUnmount(() => observer?.disconnect())

watchPostEffect(() => {
  if (visibleProjects.value.length) {
    section.value?.dispatchEvent(new Event('launcher-artwork-change', { bubbles: true }))
  }
})
</script>

<template>
  <section ref="section" class="home-modpacks" aria-labelledby="home-modpacks-title">
    <div class="home-section-heading home-modpacks-head">
      <div class="home-modpacks-title-group">
        <h2 id="home-modpacks-title">发现整合包</h2>
        <div class="home-mode-switch" role="group" aria-label="整合包推荐排序">
          <button
            type="button"
            class="home-mode-btn"
            :aria-pressed="mode === 'downloads'"
            :disabled="loading && mode !== 'downloads'"
            @click="switchMode('downloads')"
          >热门</button>
          <button
            type="button"
            class="home-mode-btn"
            :aria-pressed="mode === 'updated'"
            :disabled="loading && mode !== 'updated'"
            @click="switchMode('updated')"
          >最新更新</button>
        </div>
      </div>
      <div class="home-modpacks-actions">
        <button
          type="button"
          class="ghost home-shuffle-btn"
          :disabled="loading"
          title="随机换一批整合包"
          @click="nextBatch"
        >
          <PxIcon name="refresh" class="home-shuffle-icon" :class="{ 'is-spinning': loading }" />
          <span>换一批</span>
        </button>
        <button type="button" class="ghost home-more-btn" data-route="download-modpack">更多</button>
      </div>
    </div>
    <div v-if="visibleProjects.length" class="home-modpack-grid">
      <button v-for="pack in visibleProjects" :key="mode + ':' + pack.id" type="button" class="home-modpack"
        :aria-label="'选择 ' + pack.title + ' 的安装版本'" @click="openProject(pack)">
        <span class="home-modpack-cover" :data-art-url="pack.gallery?.[0]"
          :data-art-alternates="pack.gallery?.slice(1).join('\n')" aria-hidden="true">
          <span class="home-modpack-cover-icon" :data-art-url="pack.icon || undefined">
            <PxIcon name="version" />
          </span>
        </span>
        <span class="home-modpack-copy">
          <span class="home-modpack-title">
            <span v-if="pack.icon" class="home-modpack-logo" :data-art-url="pack.icon" aria-hidden="true"></span>
            <strong :title="pack.title">{{ pack.title }}</strong>
          </span>
          <span class="home-modpack-description" :title="pack.description">{{ pack.description }}</span>
          <span class="home-modpack-metrics">
            <span v-if="pack.downloads != null" :title="pack.downloads.toLocaleString('zh-CN') + ' 次下载'">
              <PxIcon name="downloads" />{{ number.format(pack.downloads) }}
            </span>
            <span v-if="pack.follows != null" :title="pack.follows.toLocaleString('zh-CN') + ' 人关注'">
              <PxIcon name="heart" />{{ number.format(pack.follows) }}
            </span>
            <span v-if="pack.tags?.[0]" class="home-modpack-tag">{{ categoryNames[pack.tags[0]] || pack.tags[0] }}</span>
          </span>
        </span>
      </button>
    </div>
    <div v-else class="home-modpack-status" role="status">
      <PixelLoader v-if="loading || (!failed && !activePool.loadedAt)" label="正在获取整合包" />
      <span v-else>{{ failed ? '暂时无法获取 Modrinth 整合包。' : '暂无可浏览的整合包。' }}</span>
      <button v-if="failed" type="button" class="secondary" @click="fetchPage(mode, 0, true)">重试</button>
    </div>
  </section>
</template>
