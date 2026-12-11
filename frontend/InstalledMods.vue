<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { InstalledFile } from './launcher-types'
import { bytes } from './tasks'
import PixelLoader from './PixelLoader.vue'
import PxIcon from './PxIcon.vue'
import type { IconName } from './icons'

type ManageableType = 'mod' | 'resourcepack' | 'shader'

const props = defineProps<{
  instance: string
  type?: ManageableType
  files: InstalledFile[]
  query: string
  status: string
  locked: boolean
}>()

const resourceType = computed<ManageableType>(() => props.type || 'mod')
const typeLabels: Record<ManageableType, string> = { mod: 'Mod', resourcepack: '资源包', shader: '光影包' }
const typeIcons: Record<ManageableType, IconName> = { mod: 'puzzle', resourcepack: 'resourcepack', shader: 'shader' }
const typeLabel = computed(() => typeLabels[resourceType.value])
const fallbackIcon = computed<IconName>(() => typeIcons[resourceType.value])

const filters = { all: '全部', enabled: '已启用', disabled: '已禁用' } as const
type Filter = keyof typeof filters
const filter = ref<Filter>('all')
const checked = ref(new Set<string>())
const root = ref<HTMLElement>()

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/
const stripMcFormat = (raw: string) => raw.replace(/§[0-9a-fk-or]/gi, '').replace(/\s{2,}/g, ' ').trim()
const fileName = (file: InstalledFile) => file.name.replace(/\.disabled$/i, '')
const cleanModStem = (rawName: string) => stripMcFormat(rawName.replace(/\.jar(?:\.disabled)?$/i, '').replace(/\.disabled$/i, ''))
const extractFilenameCnTitle = (rawName: string): string => {
  const stem = cleanModStem(rawName)
  if (!CJK_RE.test(stem)) return ''
  // 1. Leading bracketed Chinese prefix, e.g. "[超多生物群系] BiomesOPlenty-..." or "[1.21.1][车万女仆] ..."
  let rest = stem
  let bracketCn = ''
  while (true) {
    const match = rest.match(/^[\[【]\s*([^\]】]+?)\s*[\]】]\s*/)
    if (!match) break
    if (CJK_RE.test(match[1])) bracketCn = match[1].trim()
    rest = rest.slice(match[0].length)
  }
  if (bracketCn) return bracketCn
  // 2. Dash-separated Chinese prefix before English slug, e.g. "机械动力：超级管道-create_hypertube-0.6.0"
  const dash = stem.match(/^([^[\]【】\-–—]+?)\s*[-–—]\s*[A-Za-z]/)
  if (dash && CJK_RE.test(dash[1])) return dash[1].trim()
  // 3. Pure Chinese filename with optional trailing version
  const trimmed = stem.replace(/[-_\s]+v?\d+(?:\.\d+).*$/i, '').trim()
  return CJK_RE.test(trimmed) ? trimmed : ''
}
const primaryMod = (file: InstalledFile) =>
  file.mods?.find((entry) => entry.cnTitle || entry.title || entry.name)
const rawMetaTitle = (file: InstalledFile) => {
  const mod = primaryMod(file)
  const raw = mod?.title || mod?.name || ''
  return raw ? stripMcFormat(raw) : ''
}
const label = (file: InstalledFile) => {
  if (resourceType.value === 'mod') {
    const fileCn = extractFilenameCnTitle(file.name)
    if (fileCn) return fileCn
    const mod = primaryMod(file)
    const metaCn = mod?.cnTitle ? stripMcFormat(mod.cnTitle) : ''
    if (metaCn) return metaCn
    const metaEn = rawMetaTitle(file)
    if (metaEn) return metaEn
    return cleanModStem(file.name) || fileName(file)
  }
  const stripped = stripMcFormat(file.name.replace(/\.(?:zip|jar)(?:\.disabled)?$/i, '').replace(/\.disabled$/i, ''))
  return stripped || fileName(file)
}
const subLabel = (file: InstalledFile) => {
  if (resourceType.value !== 'mod') return ''
  const main = label(file)
  const metaEn = rawMetaTitle(file)
  if (!metaEn || metaEn.toLowerCase() === main.toLowerCase()) return ''
  // Show subtle English/original name alongside Chinese title so same-prefix addons stay distinguishable
  return CJK_RE.test(main) ? metaEn : ''
}
const version = (file: InstalledFile) => (resourceType.value === 'mod' ? file.mods?.find((entry) => entry.version)?.version : undefined)
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const matched = computed(() => {
  const words = props.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return props.files.filter((file) => {
    if (!words.length) return true
    const haystack = [
      file.name,
      label(file),
      subLabel(file),
      ...(file.mods || []).flatMap((mod) => [
        mod.cnTitle,
        mod.title,
        mod.name,
        mod.id,
        mod.version,
        mod.description,
      ]),
    ].join(' ').toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
})
const counts = computed(() => {
  const enabled = matched.value.filter((file) => file.enabled).length
  return { all: matched.value.length, enabled, disabled: matched.value.length - enabled }
})
// Sort key depends ONLY on filename (never async modMetadata) so the list order never jumps
const sortKey = (file: InstalledFile) => {
  if (resourceType.value === 'mod') {
    const fileCn = extractFilenameCnTitle(file.name)
    if (fileCn) return `${fileCn}\0${fileName(file)}`
  }
  return stripMcFormat(fileName(file).replace(/\.(?:jar|zip)$/i, '')) || fileName(file)
}
const shown = computed(() =>
  matched.value
    .filter((file) => filter.value === 'all' || file.enabled === (filter.value === 'enabled'))
    .toSorted((left, right) => collator.compare(sortKey(left), sortKey(right))),
)
const picked = computed(() => shown.value.filter((file) => checked.value.has(file.name)))
const allPicked = computed(() => shown.value.length > 0 && picked.value.length === shown.value.length)

function emitListChange() {
  root.value?.dispatchEvent(new Event('installed-mod-list-change', { bubbles: true }))
}

onMounted(() => {
  void nextTick(emitListChange)
})
watch([() => props.query, filter, resourceType], () => { checked.value = new Set() })
watch(shown, emitListChange, { flush: 'post' })

function toggleSelected(file: InstalledFile, enabled: boolean) {
  const { name } = file
  if (enabled) checked.value.add(name)
  else checked.value.delete(name)
}
function selectAll() {
  checked.value = allPicked.value ? new Set() : new Set(shown.value.map((file) => file.name))
}
const batch = computed(() => JSON.stringify(picked.value.map(({ name }) => name)))
</script>

<template>
  <section ref="root" class="card mod-library" :aria-label="'已安装的' + typeLabel">
    <div class="mod-library-bar">
      <div class="mod-library-filters" role="group" aria-label="按启用状态筛选">
        <button v-for="(title, key) in filters" :key="key" type="button" class="ghost"
          :class="{ active: filter === key }" :aria-pressed="filter === key" @click="filter = key">
          {{ title }} <span>{{ counts[key] }}</span>
        </button>
      </div>
      <button type="button" class="ghost mod-select-all" :disabled="!shown.length" @click="selectAll">
        {{ allPicked ? '取消全选' : '全选' }}
      </button>
    </div>
    <div v-if="picked.length" class="mod-selection-bar">
      <span class="mod-selection-count">已选 {{ picked.length }} 项</span>
      <div class="mod-selection-actions">
        <button type="button" class="secondary" data-action="set-mod-state" :data-type="resourceType" :data-files="batch" data-enabled="true"
          :disabled="locked || !picked.some((file) => !file.enabled)">启用</button>
        <button type="button" class="secondary" data-action="set-mod-state" :data-type="resourceType" :data-files="batch" data-enabled="false"
          :disabled="locked || !picked.some((file) => file.enabled)">禁用</button>
        <button type="button" class="ghost danger" data-action="remove-mods" :data-type="resourceType" :data-files="batch" :disabled="locked">移除</button>
      </div>
    </div>
    <div v-if="!shown.length" class="empty muted">
      <PixelLoader v-if="status === '正在读取文件…'" :label="'正在读取' + typeLabel" />
      <template v-else>{{ status || (query || filter !== 'all' ? '没有匹配的' + typeLabel : '此实例还没有' + typeLabel) }}</template>
    </div>
    <ul v-else class="mod-library-list">
      <li v-for="file in shown" :key="file.name" class="mod-library-row" :data-disabled="!file.enabled || undefined">
        <input type="checkbox" class="mod-select-checkbox" :aria-label="'选择 ' + label(file)" :checked="checked.has(file.name)"
          @change="toggleSelected(file, ($event.target as HTMLInputElement).checked)">
        <span class="library-art" aria-hidden="true" :data-art-id="instance" :data-art-type="resourceType"
          :data-art-name="file.name" :data-art-version="file.mtimeMs">
          <PxIcon :name="fallbackIcon" />
        </span>
        <div class="mod-library-text">
          <div class="mod-library-title">
            <button v-if="resourceType === 'mod'" type="button" class="mod-library-name" data-action="mod-details" :data-file="file.name" :title="label(file)">
              {{ label(file) }}
            </button>
            <strong v-else class="mod-library-name is-static" :title="label(file)">{{ label(file) }}</strong>
            <span v-if="subLabel(file)" class="mod-library-sub" :title="subLabel(file)">{{ subLabel(file) }}</span>
            <span v-if="version(file)" class="mod-ver-badge" :title="version(file)">{{ version(file) }}</span>
          </div>
          <p class="mod-library-meta small muted" :title="fileName(file)">
            <span class="mod-status-text">{{ file.enabled ? '已启用' : '已禁用' }} · {{ bytes(file.size) }}</span>
            <span v-if="fileName(file) !== label(file)" class="mod-library-file">· {{ fileName(file) }}</span>
          </p>
        </div>
        <div class="mod-library-controls">
          <input
            type="checkbox"
            class="mod-enable-switch"
            role="switch"
            :aria-checked="file.enabled"
            :aria-label="(file.enabled ? '禁用 ' : '启用 ') + label(file)"
            :title="file.enabled ? '禁用' : '启用'"
            :data-file-toggle="file.name"
            :data-type="resourceType"
            :checked="file.enabled"
            :disabled="locked"
          >
          <button type="button" class="ghost mod-row-delete" data-action="delete-file" :data-type="resourceType" :data-file="file.name"
            :disabled="locked" title="移到回收站" :aria-label="'移除 ' + label(file)">
            <PxIcon name="trash" />
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>
