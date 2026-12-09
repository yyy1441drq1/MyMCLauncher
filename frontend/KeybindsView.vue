<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { KeybindConfig, KeybindIssue, ScannedModKey } from './launcher-types'
import PxIcon from './PxIcon.vue'
import PixelLoader from './PixelLoader.vue'

interface KeyEntryView {
  keyId: string
  label: string
  category: string
  source: string
  defaultValue: string
  value: string
  modified: boolean
  isMod: boolean
  clearedBy: string | null
  aliases: string[]
}

const VANILLA_CATALOG: ReadonlyArray<{
  keyId: string
  label: string
  category: string
  defaultValue: string
}> = [
  // Movement
  { keyId: 'key_key.forward', label: '前进', category: 'movement', defaultValue: 'key.keyboard.w' },
  { keyId: 'key_key.back', label: '后退', category: 'movement', defaultValue: 'key.keyboard.s' },
  { keyId: 'key_key.left', label: '向左移动', category: 'movement', defaultValue: 'key.keyboard.a' },
  { keyId: 'key_key.right', label: '向右移动', category: 'movement', defaultValue: 'key.keyboard.d' },
  { keyId: 'key_key.jump', label: '跳跃', category: 'movement', defaultValue: 'key.keyboard.space' },
  { keyId: 'key_key.sneak', label: '潜行', category: 'movement', defaultValue: 'key.keyboard.left.shift' },
  { keyId: 'key_key.sprint', label: '疾跑', category: 'movement', defaultValue: 'key.keyboard.left.control' },
  // Gameplay
  { keyId: 'key_key.attack', label: '攻击 / 破坏', category: 'gameplay', defaultValue: 'key.mouse.left' },
  { keyId: 'key_key.use', label: '使用物品 / 放置方块', category: 'gameplay', defaultValue: 'key.mouse.right' },
  { keyId: 'key_key.pickItem', label: '选取方块', category: 'gameplay', defaultValue: 'key.mouse.middle' },
  // Inventory
  { keyId: 'key_key.inventory', label: '打开 / 关闭物品栏', category: 'inventory', defaultValue: 'key.keyboard.e' },
  { keyId: 'key_key.swapOffhand', label: '与副手交换物品', category: 'inventory', defaultValue: 'key.keyboard.f' },
  { keyId: 'key_key.drop', label: '丢弃选中物品', category: 'inventory', defaultValue: 'key.keyboard.q' },
  { keyId: 'key_key.hotbar.1', label: '快捷栏 1', category: 'inventory', defaultValue: 'key.keyboard.1' },
  { keyId: 'key_key.hotbar.2', label: '快捷栏 2', category: 'inventory', defaultValue: 'key.keyboard.2' },
  { keyId: 'key_key.hotbar.3', label: '快捷栏 3', category: 'inventory', defaultValue: 'key.keyboard.3' },
  { keyId: 'key_key.hotbar.4', label: '快捷栏 4', category: 'inventory', defaultValue: 'key.keyboard.4' },
  { keyId: 'key_key.hotbar.5', label: '快捷栏 5', category: 'inventory', defaultValue: 'key.keyboard.5' },
  { keyId: 'key_key.hotbar.6', label: '快捷栏 6', category: 'inventory', defaultValue: 'key.keyboard.6' },
  { keyId: 'key_key.hotbar.7', label: '快捷栏 7', category: 'inventory', defaultValue: 'key.keyboard.7' },
  { keyId: 'key_key.hotbar.8', label: '快捷栏 8', category: 'inventory', defaultValue: 'key.keyboard.8' },
  { keyId: 'key_key.hotbar.9', label: '快捷栏 9', category: 'inventory', defaultValue: 'key.keyboard.9' },
  // Camera
  { keyId: 'key_key.togglePerspective', label: '切换视角', category: 'camera', defaultValue: 'key.keyboard.f5' },
  { keyId: 'key_key.smoothCamera', label: '切换电影视角', category: 'camera', defaultValue: 'key.keyboard.unknown' },
  { keyId: 'key_key.screenshot', label: '截屏', category: 'camera', defaultValue: 'key.keyboard.f2' },
  { keyId: 'key_key.fullscreen', label: '切换全屏', category: 'camera', defaultValue: 'key.keyboard.f11' },
  { keyId: 'key_key.spectatorOutlines', label: '高亮玩家（旁观）', category: 'camera', defaultValue: 'key.keyboard.unknown' },
  // UI & Creative
  { keyId: 'key_key.advancements', label: '进度', category: 'ui', defaultValue: 'key.keyboard.l' },
  { keyId: 'key_key.loadToolbarActivator', label: '读取快捷栏', category: 'ui', defaultValue: 'key.keyboard.x' },
  { keyId: 'key_key.saveToolbarActivator', label: '保存快捷栏', category: 'ui', defaultValue: 'key.keyboard.c' },
  // Multiplayer
  { keyId: 'key_key.chat', label: '打开聊天栏', category: 'multiplayer', defaultValue: 'key.keyboard.t' },
  { keyId: 'key_key.command', label: '输入命令', category: 'multiplayer', defaultValue: 'key.keyboard.slash' },
  { keyId: 'key_key.playerlist', label: '列出玩家', category: 'multiplayer', defaultValue: 'key.keyboard.tab' },
  { keyId: 'key_key.socialInteractions', label: '社交界面', category: 'multiplayer', defaultValue: 'key.keyboard.p' },
]

const FILTER_TABS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'modified', label: '仅已改' },
  { id: 'movement', label: '移动' },
  { id: 'gameplay', label: '操作' },
  { id: 'inventory', label: '物品栏' },
  { id: 'camera', label: '视角' },
  { id: 'ui', label: '界面' },
  { id: 'multiplayer', label: '多人' },
  { id: 'mod', label: 'Mod' },
]

const KB_ROWS: ReadonlyArray<ReadonlyArray<{ k: string; t: string; w?: string }>> = [
  [
    { k: 'key.keyboard.escape', t: 'Esc' },
    { k: 'key.keyboard.f1', t: 'F1' }, { k: 'key.keyboard.f2', t: 'F2' }, { k: 'key.keyboard.f3', t: 'F3' }, { k: 'key.keyboard.f4', t: 'F4' },
    { k: 'key.keyboard.f5', t: 'F5' }, { k: 'key.keyboard.f6', t: 'F6' }, { k: 'key.keyboard.f7', t: 'F7' }, { k: 'key.keyboard.f8', t: 'F8' },
    { k: 'key.keyboard.f9', t: 'F9' }, { k: 'key.keyboard.f10', t: 'F10' }, { k: 'key.keyboard.f11', t: 'F11' }, { k: 'key.keyboard.f12', t: 'F12' },
  ],
  [
    { k: 'key.keyboard.grave.accent', t: '`' },
    { k: 'key.keyboard.1', t: '1' }, { k: 'key.keyboard.2', t: '2' }, { k: 'key.keyboard.3', t: '3' }, { k: 'key.keyboard.4', t: '4' },
    { k: 'key.keyboard.5', t: '5' }, { k: 'key.keyboard.6', t: '6' }, { k: 'key.keyboard.7', t: '7' }, { k: 'key.keyboard.8', t: '8' },
    { k: 'key.keyboard.9', t: '9' }, { k: 'key.keyboard.0', t: '0' }, { k: 'key.keyboard.minus', t: '-' }, { k: 'key.keyboard.equal', t: '=' },
  ],
  [
    { k: 'key.keyboard.tab', t: 'Tab', w: 'w-15' },
    { k: 'key.keyboard.q', t: 'Q' }, { k: 'key.keyboard.w', t: 'W' }, { k: 'key.keyboard.e', t: 'E' }, { k: 'key.keyboard.r', t: 'R' },
    { k: 'key.keyboard.t', t: 'T' }, { k: 'key.keyboard.y', t: 'Y' }, { k: 'key.keyboard.u', t: 'U' }, { k: 'key.keyboard.i', t: 'I' },
    { k: 'key.keyboard.o', t: 'O' }, { k: 'key.keyboard.p', t: 'P' },
  ],
  [
    { k: 'key.keyboard.caps.lock', t: 'Caps', w: 'w-18' },
    { k: 'key.keyboard.a', t: 'A' }, { k: 'key.keyboard.s', t: 'S' }, { k: 'key.keyboard.d', t: 'D' }, { k: 'key.keyboard.f', t: 'F' },
    { k: 'key.keyboard.g', t: 'G' }, { k: 'key.keyboard.h', t: 'H' }, { k: 'key.keyboard.j', t: 'J' }, { k: 'key.keyboard.k', t: 'K' },
    { k: 'key.keyboard.l', t: 'L' },
  ],
  [
    { k: 'key.keyboard.left.shift', t: 'LShift', w: 'w-22' },
    { k: 'key.keyboard.z', t: 'Z' }, { k: 'key.keyboard.x', t: 'X' }, { k: 'key.keyboard.c', t: 'C' }, { k: 'key.keyboard.v', t: 'V' },
    { k: 'key.keyboard.b', t: 'B' }, { k: 'key.keyboard.n', t: 'N' }, { k: 'key.keyboard.m', t: 'M' }, { k: 'key.keyboard.slash', t: '/' },
  ],
  [
    { k: 'key.keyboard.left.control', t: 'LCtrl', w: 'w-15' },
    { k: 'key.keyboard.left.alt', t: 'LAlt', w: 'w-15' },
    { k: 'key.keyboard.space', t: 'Space', w: 'w-space' },
    { k: 'key.keyboard.right.alt', t: 'RAlt', w: 'w-15' },
    { k: 'key.keyboard.right.control', t: 'RCtrl', w: 'w-15' },
  ],
]

const MOUSE_CAPS: ReadonlyArray<{ k: string; t: string; span?: boolean }> = [
  { k: 'key.mouse.left', t: '左键' },
  { k: 'key.mouse.right', t: '右键' },
  { k: 'key.mouse.middle', t: '中键', span: true },
  { k: 'key.mouse.4', t: '侧键 4' },
  { k: 'key.mouse.5', t: '侧键 5' },
]

const DISPLAY_MAP: Record<string, string> = {
  'key.keyboard.unknown': '未绑定',
  'key.keyboard.space': 'Space',
  'key.keyboard.left.shift': 'LShift',
  'key.keyboard.right.shift': 'RShift',
  'key.keyboard.left.control': 'LCtrl',
  'key.keyboard.right.control': 'RCtrl',
  'key.keyboard.left.alt': 'LAlt',
  'key.keyboard.right.alt': 'RAlt',
  'key.keyboard.tab': 'Tab',
  'key.keyboard.caps.lock': 'Caps',
  'key.keyboard.enter': 'Enter',
  'key.keyboard.backspace': 'Backspace',
  'key.keyboard.escape': 'Esc',
  'key.keyboard.grave.accent': '`',
  'key.keyboard.minus': '-',
  'key.keyboard.equal': '=',
  'key.keyboard.slash': '/',
  'key.keyboard.backslash': '\\',
  'key.keyboard.left.bracket': '[',
  'key.keyboard.right.bracket': ']',
  'key.keyboard.semicolon': ';',
  'key.keyboard.apostrophe': "'",
  'key.keyboard.comma': ',',
  'key.keyboard.period': '.',
  'key.mouse.left': '鼠标左键',
  'key.mouse.right': '鼠标右键',
  'key.mouse.middle': '鼠标中键',
  'key.mouse.4': '鼠标侧键 4',
  'key.mouse.5': '鼠标侧键 5',
}

function formatKey(code?: string | null): string {
  if (!code || code === 'key.keyboard.unknown') return '未绑定'
  const [base, mod] = code.split(':')
  let label = DISPLAY_MAP[base]
  if (!label) {
    if (base.startsWith('key.keyboard.keypad.')) {
      label = 'Num ' + base.slice('key.keyboard.keypad.'.length)
    } else if (base.startsWith('key.keyboard.')) {
      label = base.slice('key.keyboard.'.length).toUpperCase()
    } else if (base.startsWith('key.mouse.')) {
      label = '鼠标键 ' + base.slice('key.mouse.'.length)
    } else {
      label = base
    }
  }
  if (mod) {
    const modMap: Record<string, string> = { CONTROL: 'Ctrl', SHIFT: 'Shift', ALT: 'Alt' }
    return `${modMap[mod] || mod} + ${label}`
  }
  return label
}

function eventToMcKey(e: KeyboardEvent): string | null {
  if (e.code === 'Escape') return null
  let base: string | null = null
  if (e.code.startsWith('Key')) base = 'key.keyboard.' + e.code.slice(3).toLowerCase()
  else if (e.code.startsWith('Digit')) base = 'key.keyboard.' + e.code.slice(5)
  else if (e.code.startsWith('Numpad') && /^Numpad[0-9]$/.test(e.code)) {
    base = 'key.keyboard.keypad.' + e.code.slice(6)
  } else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) {
    base = 'key.keyboard.' + e.code.toLowerCase()
  } else {
    const map: Record<string, string> = {
      Space: 'key.keyboard.space',
      ShiftLeft: 'key.keyboard.left.shift',
      ShiftRight: 'key.keyboard.right.shift',
      ControlLeft: 'key.keyboard.left.control',
      ControlRight: 'key.keyboard.right.control',
      AltLeft: 'key.keyboard.left.alt',
      AltRight: 'key.keyboard.right.alt',
      Tab: 'key.keyboard.tab',
      CapsLock: 'key.keyboard.caps.lock',
      Enter: 'key.keyboard.enter',
      Backspace: 'key.keyboard.backspace',
      Backquote: 'key.keyboard.grave.accent',
      Minus: 'key.keyboard.minus',
      Equal: 'key.keyboard.equal',
      BracketLeft: 'key.keyboard.left.bracket',
      BracketRight: 'key.keyboard.right.bracket',
      Backslash: 'key.keyboard.backslash',
      Semicolon: 'key.keyboard.semicolon',
      Quote: 'key.keyboard.apostrophe',
      Comma: 'key.keyboard.comma',
      Period: 'key.keyboard.period',
      Slash: 'key.keyboard.slash',
      ArrowUp: 'key.keyboard.up',
      ArrowDown: 'key.keyboard.down',
      ArrowLeft: 'key.keyboard.left',
      ArrowRight: 'key.keyboard.right',
      Insert: 'key.keyboard.insert',
      Delete: 'key.keyboard.delete',
      Home: 'key.keyboard.home',
      End: 'key.keyboard.end',
      PageUp: 'key.keyboard.page.up',
      PageDown: 'key.keyboard.page.down',
    }
    base = map[e.code] || null
  }
  if (!base) return null
  const isModKey = /shift|control|alt/.test(base)
  if (!isModKey) {
    if (e.ctrlKey) return base + ':CONTROL'
    if (e.altKey) return base + ':ALT'
    if (e.shiftKey) return base + ':SHIFT'
  }
  return base
}

function mouseButtonToMcKey(btn: number): string {
  if (btn === 0) return 'key.mouse.left'
  if (btn === 1) return 'key.mouse.middle'
  if (btn === 2) return 'key.mouse.right'
  if (btn === 3) return 'key.mouse.4'
  if (btn === 4) return 'key.mouse.5'
  return `key.mouse.${btn + 1}`
}

const props = defineProps<{ keybinds?: KeybindConfig }>()
const api = window.launcher

const defaultConfig = (): KeybindConfig => ({
  enabled: true,
  autoUnbindConflicts: true,
  overrides: {},
  issues: [],
  ignoredPerInstance: {},
  lastSync: null,
})

const localConfig = ref<KeybindConfig>(
  props.keybinds ? JSON.parse(JSON.stringify(props.keybinds)) : defaultConfig(),
)

watch(
  () => props.keybinds,
  (next) => {
    if (next) localConfig.value = JSON.parse(JSON.stringify(next))
  },
  { deep: true },
)

const activeCategory = ref<string>('all')
const search = ref('')
const selectedCap = ref<string | null>(null)
const recordingId = ref<string | null>(null)
const healOpen = ref(true)
const syncing = ref(false)
const busy = ref(false)
const bannerNotice = ref<{ text: string; undo?: KeybindConfig } | null>(null)
let noticeTimer: ReturnType<typeof setTimeout> | undefined

// Mod import dialog state
const importDialog = ref<HTMLDialogElement | null>(null)
const importLoading = ref(false)
const importError = ref('')
const scannedMods = ref<ScannedModKey[]>([])
const importSelected = ref<Set<string>>(new Set())

function showFeedback(text: string, undoSnapshot?: KeybindConfig) {
  bannerNotice.value = { text, undo: undoSnapshot }
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    bannerNotice.value = null
  }, 5200)
}

function cloneConfig(): KeybindConfig {
  return JSON.parse(JSON.stringify(localConfig.value))
}

const allEntries = computed<KeyEntryView[]>(() => {
  const overrides = localConfig.value.overrides || {}
  const list: KeyEntryView[] = VANILLA_CATALOG.map((def) => {
    const ov = overrides[def.keyId]
    const value = ov ? ov.value : def.defaultValue
    return {
      keyId: def.keyId,
      label: def.label,
      category: def.category,
      source: '',
      defaultValue: def.defaultValue,
      value,
      modified: Boolean(ov && !ov.clearedBy),
      isMod: false,
      clearedBy: ov?.clearedBy ?? null,
      aliases: ov?.aliases ?? [],
    }
  })

  const vanillaSet = new Set(VANILLA_CATALOG.map((d) => d.keyId))
  for (const [keyId, ov] of Object.entries(overrides)) {
    if (vanillaSet.has(keyId)) continue
    list.push({
      keyId,
      label: ov.label || keyId.replace(/^key_/, ''),
      category: 'mod',
      source: ov.source || 'Mod',
      defaultValue: 'key.keyboard.unknown',
      value: ov.value,
      modified: !ov.clearedBy,
      isMod: true,
      clearedBy: ov.clearedBy ?? null,
      aliases: ov.aliases ?? [],
    })
  }
  return list
})

const modifiedCount = computed(() => allEntries.value.filter((e) => e.modified).length)
const clearedCount = computed(() => allEntries.value.filter((e) => Boolean(e.clearedBy)).length)
const issues = computed<KeybindIssue[]>(() => localConfig.value.issues || [])

const filteredEntries = computed(() => {
  const q = search.value.trim().toLowerCase()
  const cat = activeCategory.value
  const cap = selectedCap.value
  return allEntries.value.filter((entry) => {
    if (cat === 'modified' && !entry.modified && !entry.clearedBy) return false
    if (cat !== 'all' && cat !== 'modified' && entry.category !== cat) return false
    if (cap) {
      const base = (entry.value || '').split(':')[0]
      if (base !== cap) return false
    }
    if (q) {
      const hay = `${entry.label} ${entry.keyId} ${entry.source} ${formatKey(entry.value)}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

function bindingsForCap(capKey: string) {
  return allEntries.value.filter((e) => (e.value || '').split(':')[0] === capKey)
}

function clearedForCap(capKey: string) {
  return allEntries.value.filter((e) => e.clearedBy && (e.defaultValue || '').split(':')[0] === capKey)
}

function shortCapLabel(hits: KeyEntryView[]) {
  if (hits.length === 0) return ''
  if (hits.length === 1) return hits[0].label.replace(/^.*?·\s*/, '')
  return `${hits.length} 项`
}

function capTooltip(hits: KeyEntryView[]) {
  if (!hits.length) return '空闲按键'
  return hits.map((h) => `${h.label} (${formatKey(h.value)})`).join(' / ')
}

async function toggleSetting(field: 'enabled' | 'autoUnbindConflicts', checked: boolean) {
  try {
    const next = await api.call('keybindsConfig', { [field]: checked })
    if (next) localConfig.value = next
    showFeedback(
      field === 'enabled'
        ? checked
          ? '已开启启动前自动同步键位'
          : '已暂停启动前自动同步键位'
        : checked
          ? '已开启自动解绑所有冲突按键'
          : '已关闭自动解绑冲突（仅覆盖已改项）',
    )
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  }
}

async function commitBinding(entry: KeyEntryView, newKey: string) {
  const snapshot = cloneConfig()
  recordingId.value = null
  try {
    const res = await api.call('keybindsSet', {
      keyId: entry.keyId,
      value: newKey,
      label: entry.label,
      source: entry.source,
      isMod: entry.isMod,
    })
    if (res?.keybinds) localConfig.value = res.keybinds
    const cleared = res?.cleared || []
    if (cleared.length > 0) {
      showFeedback(
        `已将「${entry.label}」设为 ${formatKey(newKey)}，并自动解绑 ${cleared.length} 项冲突：${cleared.join('、')}`,
        snapshot,
      )
    } else if (newKey === 'key.keyboard.unknown') {
      showFeedback(`已将「${entry.label}」设为未绑定`, snapshot)
    } else {
      showFeedback(`已将「${entry.label}」绑定为 ${formatKey(newKey)}`, snapshot)
    }
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  }
}

async function resetSingle(entry: KeyEntryView) {
  const snapshot = cloneConfig()
  recordingId.value = null
  try {
    const res = await api.call('keybindsSet', { keyId: entry.keyId, reset: true })
    if (res?.keybinds) localConfig.value = res.keybinds
    showFeedback(
      entry.isMod
        ? `已移除 Mod 键位「${entry.label}」`
        : `已还原「${entry.label}」为默认（${formatKey(entry.defaultValue)}）`,
      snapshot,
    )
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  }
}

async function resetAll() {
  const snapshot = cloneConfig()
  recordingId.value = null
  try {
    const next = await api.call('keybindsResetAll')
    if (next) localConfig.value = next
    showFeedback('已将全部全局键位还原为默认', snapshot)
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  }
}

async function undoLast() {
  const snap = bannerNotice.value?.undo
  if (!snap) return
  try {
    const next = await api.call('keybindsRestore', { keybinds: snap })
    if (next) localConfig.value = next
    showFeedback('已撤销上一步键位修改')
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  }
}

async function syncAllNow() {
  if (syncing.value) return
  syncing.value = true
  try {
    const res = await api.call('keybindsSyncAll')
    if (res?.keybinds) localConfig.value = res.keybinds
    const s = res?.summary
    if (s) {
      showFeedback(
        s.instances === 0
          ? '未检测到可同步的本地实例目录'
          : `已同步至 ${s.instances} 个实例 · 写入 ${s.applied} 项 · 自动解绑 ${s.unboundConflicts} 项冲突` +
              (s.issuesFound ? ` · 发现 ${s.issuesFound} 项待迁移` : ''),
      )
    }
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  } finally {
    syncing.value = false
  }
}

async function resolveIssue(issue: KeybindIssue, action: 'alias' | 'diff' | 'ignore' | 'remove') {
  const snapshot = cloneConfig()
  try {
    const res = await api.call('keybindsResolveIssue', { issueId: issue.id, action })
    if (res?.keybinds) localConfig.value = res.keybinds
    showFeedback(res?.message || '已处理待迁移键位', snapshot)
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  }
}

async function openImportDialog() {
  importError.value = ''
  importLoading.value = true
  importSelected.value = new Set()
  scannedMods.value = []
  importDialog.value?.showModal()
  try {
    const found = await api.call('keybindsScanMods')
    scannedMods.value = found || []
    const existing = localConfig.value.overrides || {}
    for (const item of scannedMods.value) {
      if (!existing[item.keyId] && item.value !== 'key.keyboard.unknown') {
        importSelected.value.add(item.keyId)
      }
    }
  } catch (err) {
    importError.value = err instanceof Error ? err.message : String(err)
  } finally {
    importLoading.value = false
  }
}

function toggleImportItem(keyId: string) {
  const next = new Set(importSelected.value)
  if (next.has(keyId)) next.delete(keyId)
  else next.add(keyId)
  importSelected.value = next
}

async function confirmImport() {
  const chosen = scannedMods.value.filter((item) => importSelected.value.has(item.keyId))
  if (!chosen.length) {
    importDialog.value?.close()
    return
  }
  const snapshot = cloneConfig()
  busy.value = true
  try {
    const res = await api.call('keybindsImportMods', { items: chosen })
    if (res?.keybinds) localConfig.value = res.keybinds
    importDialog.value?.close()
    const cleared = res?.cleared || []
    showFeedback(
      `已导入 ${res?.added ?? chosen.length} 个 Mod 键位` +
        (cleared.length ? `，其中自动解绑冲突：${cleared.join('、')}` : ''),
      snapshot,
    )
  } catch (err) {
    importError.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

function onCapClick(capKey: string) {
  if (recordingId.value) {
    const target = allEntries.value.find((e) => e.keyId === recordingId.value)
    if (target) void commitBinding(target, capKey)
    return
  }
  selectedCap.value = selectedCap.value === capKey ? null : capKey
}

function onPillClick(entry: KeyEntryView) {
  recordingId.value = recordingId.value === entry.keyId ? null : entry.keyId
}

function handleKeyDown(e: KeyboardEvent) {
  if (!recordingId.value) return
  e.preventDefault()
  e.stopPropagation()
  if (e.code === 'Escape') {
    recordingId.value = null
    showFeedback('已取消录键')
    return
  }
  const mcKey = eventToMcKey(e)
  const target = allEntries.value.find((x) => x.keyId === recordingId.value)
  if (mcKey && target) void commitBinding(target, mcKey)
}

function handleMouseDown(e: MouseEvent) {
  if (!recordingId.value) return
  const el = e.target as HTMLElement | null
  if (el?.closest('[data-kb-cap]')) return
  const target = allEntries.value.find((x) => x.keyId === recordingId.value)
  if (!target) return
  if (e.button === 3 || e.button === 4) {
    e.preventDefault()
    e.stopPropagation()
    void commitBinding(target, mouseButtonToMcKey(e.button))
    return
  }
  if (el?.closest('.kb-pill.is-recording') && (e.button === 0 || e.button === 1 || e.button === 2)) {
    e.preventDefault()
    e.stopPropagation()
    void commitBinding(target, mouseButtonToMcKey(e.button))
    return
  }
  if (!el?.closest('.kb-pill')) {
    recordingId.value = null
  }
}

function handleContextMenu(e: MouseEvent) {
  if (recordingId.value) e.preventDefault()
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown, true)
  window.addEventListener('mousedown', handleMouseDown, true)
  window.addEventListener('contextmenu', handleContextMenu, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeyDown, true)
  window.removeEventListener('mousedown', handleMouseDown, true)
  window.removeEventListener('contextmenu', handleContextMenu, true)
  if (noticeTimer) clearTimeout(noticeTimer)
})
</script>

<template>
  <div class="stack kb-page">
    <!-- Top Policy Card -->
    <section class="card kb-policy-card">
      <div class="kb-head-row">
        <div class="kb-head-copy">
          <div class="kb-title-line">
            <h2>全局统一键位</h2>
            <span class="kb-badge is-accent">已改 {{ modifiedCount }} 项</span>
            <span v-if="clearedCount" class="kb-badge is-warn">冲突已解绑 {{ clearedCount }} 项</span>
            <span class="kb-badge">兼容 1.12.2 ~ 26.1+</span>
          </div>
          <p class="summary muted small">
            增量覆盖：仅把你改过的键位同步到各实例的 <span class="mono">options.txt</span>，未改动项保持各实例原样。
          </p>
        </div>
        <div class="kb-head-actions">
          <button type="button" class="secondary" @click="openImportDialog">
            <PxIcon name="download" class="kb-btn-icon" />
            <span>从实例导入 Mod 键位</span>
          </button>
          <button type="button" class="primary" :disabled="syncing" @click="syncAllNow">
            <PxIcon name="refresh" class="kb-btn-icon" />
            <span>{{ syncing ? '同步中...' : '立即同步到全部实例' }}</span>
          </button>
        </div>
      </div>

      <div class="kb-policy-grid">
        <label class="kb-policy-cell">
          <div class="kb-policy-text">
            <b>启动前自动同步键位</b>
            <span class="muted small">启动前自动写入并清理冲突，游戏退出后自动复扫</span>
          </div>
          <input
            type="checkbox"
            class="pizza-switch"
            :checked="localConfig.enabled"
            @change="toggleSetting('enabled', ($event.target as HTMLInputElement).checked)"
          />
        </label>
        <label class="kb-policy-cell">
          <div class="kb-policy-text">
            <b>自动解绑所有冲突按键</b>
            <span class="muted small">保留全局设定，解绑同键同修饰符的原版及 Mod 键</span>
          </div>
          <input
            type="checkbox"
            class="pizza-switch"
            :checked="localConfig.autoUnbindConflicts"
            @change="toggleSetting('autoUnbindConflicts', ($event.target as HTMLInputElement).checked)"
          />
        </label>
        <button
          type="button"
          class="ghost kb-reset-all"
          :disabled="modifiedCount === 0 && clearedCount === 0"
          @click="resetAll"
        >
          还原全部默认
        </button>
      </div>
    </section>

    <!-- Inline Undoable Notice Strip -->
    <div v-if="bannerNotice" class="kb-notice" role="status">
      <span class="kb-notice-text">{{ bannerNotice.text }}</span>
      <button v-if="bannerNotice.undo" type="button" class="kb-undo-btn" @click="undoLast">
        撤销
      </button>
    </div>

    <!-- Non-blocking Renamed / Missing Mod Key Self-Healing Banner -->
    <section v-if="issues.length" class="card kb-heal-card" :class="{ 'is-open': healOpen }">
      <button type="button" class="kb-heal-head" @click="healOpen = !healOpen">
        <div class="kb-heal-title">
          <span class="kb-badge is-warn">
            <PxIcon name="warning" class="kb-badge-icon" />
            待迁移 {{ issues.length }}
          </span>
          <div class="kb-heal-copy">
            <b>检测到已配置的 Mod 键位在实例中改名或缺失</b>
            <div class="muted small">不阻断游戏启动 · 可一键关联新键别名，使新旧版本同时生效</div>
          </div>
        </div>
        <PxIcon name="chevronDown" class="kb-chev" :class="{ 'is-open': healOpen }" />
      </button>
      <div v-if="healOpen" class="kb-heal-tray">
        <div v-for="issue in issues" :key="issue.id" class="kb-heal-item">
          <div class="kb-title-line">
            <b>{{ issue.label }}</b>
            <span class="kb-badge is-accent mono">{{ formatKey(issue.boundValue) }}</span>
            <span class="kb-badge">{{ issue.instanceName }}</span>
          </div>
          <div class="muted small">
            原键 <span class="mono">{{ issue.keyId }}</span> 未找到
            <template v-if="issue.candidateKey">
              → 疑似改名为 <b class="mono kb-ink">{{ issue.candidateKey }}</b>
              <span v-if="issue.similarity" class="kb-badge is-online">相似度 {{ issue.similarity }}%</span>
            </template>
          </div>
          <div class="kb-heal-actions">
            <button
              v-if="issue.candidateKey"
              type="button"
              class="primary kb-sm-btn"
              @click="resolveIssue(issue, 'alias')"
            >
              关联为新键别名
            </button>
            <button
              v-if="issue.candidateKey && issue.candidateValue"
              type="button"
              class="secondary kb-sm-btn"
              @click="resolveIssue(issue, 'diff')"
            >
              回采实例按键（{{ formatKey(issue.candidateValue) }}）
            </button>
            <button type="button" class="ghost kb-sm-btn" @click="resolveIssue(issue, 'ignore')">
              在此实例忽略
            </button>
            <button type="button" class="ghost danger kb-sm-btn" @click="resolveIssue(issue, 'remove')">
              从全局移除
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Scheme C: Interactive Micro-Pixel Keyboard & Mouse Map -->
    <section class="card kb-map-card">
      <div class="kb-map-head">
        <div class="kb-title-line">
          <h2>键位占用图谱</h2>
          <span v-if="recordingId" class="kb-badge is-accent">
            正在录键：可直接点击下方虚拟键帽绑定，或按物理键盘 / 鼠标侧键
          </span>
          <template v-else-if="selectedCap">
            <span class="kb-badge is-accent">已按「{{ formatKey(selectedCap) }}」筛选</span>
            <button type="button" class="ghost kb-sm-btn" @click="selectedCap = null">显示全部</button>
          </template>
          <span v-else class="muted small">点击任意键帽筛选绑定项；录键时也可直接点虚拟键帽</span>
        </div>
        <div class="kb-legend">
          <span><i class="kb-dot is-accent" />自定义同步</span>
          <span><i class="kb-dot is-default" />默认占用</span>
          <span><i class="kb-dot is-warn" />曾有冲突已解绑</span>
        </div>
      </div>

      <div class="kb-map-layout">
        <div class="kb-board">
          <div v-for="(row, rIdx) in KB_ROWS" :key="rIdx" class="kb-row">
            <button
              v-for="cap in row"
              :key="cap.k"
              type="button"
              data-kb-cap
              class="kb-cap"
              :class="[
                cap.w || '',
                {
                  'has-custom': bindingsForCap(cap.k).some((h) => h.modified),
                  'has-default':
                    bindingsForCap(cap.k).length > 0 && !bindingsForCap(cap.k).some((h) => h.modified),
                  'is-selected': selectedCap === cap.k,
                  'has-cleared': clearedForCap(cap.k).length > 0,
                },
              ]"
              :title="capTooltip(bindingsForCap(cap.k))"
              @click="onCapClick(cap.k)"
            >
              <span class="kb-cap-k">{{ cap.t }}</span>
              <span class="kb-cap-lbl">{{ shortCapLabel(bindingsForCap(cap.k)) }}</span>
            </button>
          </div>
        </div>

        <div class="kb-mouse-pad">
          <div class="kb-mouse-title">鼠标按键 / 侧键</div>
          <div class="kb-mouse-grid">
            <button
              v-for="cap in MOUSE_CAPS"
              :key="cap.k"
              type="button"
              data-kb-cap
              class="kb-mouse-cap"
              :class="{
                'span-2': cap.span,
                'has-custom': bindingsForCap(cap.k).some((h) => h.modified),
                'is-selected': selectedCap === cap.k,
              }"
              :title="capTooltip(bindingsForCap(cap.k))"
              @click="onCapClick(cap.k)"
            >
              <span class="kb-cap-k">{{ cap.t }}</span>
              <span class="kb-cap-lbl">{{ shortCapLabel(bindingsForCap(cap.k)) || '空闲' }}</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Filter + Search + Keybind List Card -->
    <section class="card kb-list-card">
      <div class="kb-toolbar">
        <div class="kb-filter-tabs" role="tablist" aria-label="键位分类">
          <button
            v-for="tab in FILTER_TABS"
            :key="tab.id"
            type="button"
            role="tab"
            :aria-selected="activeCategory === tab.id"
            :class="{ 'is-active': activeCategory === tab.id }"
            @click="activeCategory = tab.id"
          >
            {{ tab.label }}
          </button>
        </div>
        <div class="kb-search-wrap">
          <PxIcon name="search" class="kb-search-icon" />
          <input
            v-model="search"
            type="search"
            class="kb-search-input"
            placeholder="搜索功能名、键位 ID、Mod 或按键..."
          />
          <button
            v-if="search"
            type="button"
            class="kb-search-clear"
            aria-label="清空搜索"
            @click="search = ''"
          >
            <PxIcon name="close" class="kb-mini-icon" />
          </button>
        </div>
      </div>

      <div class="kb-entry-list">
        <div
          v-for="entry in filteredEntries"
          :key="entry.keyId"
          class="kb-entry-row"
          :class="{
            'is-modified': entry.modified,
            'is-cleared': Boolean(entry.clearedBy && entry.value === 'key.keyboard.unknown'),
          }"
        >
          <div class="kb-entry-info">
            <div class="kb-title-line">
              <span class="kb-entry-name">{{ entry.label }}</span>
              <span v-if="entry.isMod" class="kb-badge">{{ entry.source || 'Mod' }}</span>
              <span v-if="entry.modified" class="kb-badge is-accent">全局同步</span>
              <span v-if="entry.aliases.length" class="kb-badge is-online">
                含 {{ entry.aliases.length }} 个兼容别名
              </span>
              <span
                v-if="entry.clearedBy && entry.value === 'key.keyboard.unknown'"
                class="kb-badge is-warn"
              >
                因与「{{ entry.clearedBy }}」冲突已解绑
              </span>
            </div>
            <div class="kb-entry-meta">
              <span class="mono">{{ entry.keyId }}</span>
              <span v-if="!entry.isMod">· 默认 {{ formatKey(entry.defaultValue) }}</span>
            </div>
          </div>

          <div class="kb-entry-ctrl">
            <div class="kb-pill-wrap">
              <button
                type="button"
                class="kb-pill"
                :class="{
                  'is-recording': recordingId === entry.keyId,
                  'is-cleared': Boolean(entry.clearedBy && entry.value === 'key.keyboard.unknown'),
                  'is-unbound': !entry.clearedBy && entry.value === 'key.keyboard.unknown',
                  'is-modified': entry.modified && entry.value !== 'key.keyboard.unknown',
                }"
                :title="
                  recordingId === entry.keyId
                    ? '按 Esc 取消，或按键盘 / 鼠标侧键 / 点击上方虚拟键帽'
                    : '点击开始录键（支持键盘、组合键与鼠标侧键）'
                "
                @click="onPillClick(entry)"
              >
                {{
                  recordingId === entry.keyId
                    ? '按下按键 / 侧键...'
                    : entry.clearedBy && entry.value === 'key.keyboard.unknown'
                      ? '冲突已解绑'
                      : formatKey(entry.value)
                }}
              </button>
              <button
                v-if="recordingId !== entry.keyId && entry.value !== 'key.keyboard.unknown'"
                type="button"
                class="kb-pill-x"
                aria-label="设为未绑定"
                title="设为未绑定"
                @click.stop="commitBinding(entry, 'key.keyboard.unknown')"
              >
                <PxIcon name="close" class="kb-mini-icon" />
              </button>
            </div>
            <button
              type="button"
              class="ghost kb-row-reset"
              :class="{ 'is-hidden': !entry.modified && !entry.clearedBy && !entry.isMod }"
              :aria-label="entry.isMod ? '移除 Mod 键位' : '还原默认'"
              :title="entry.isMod ? '从全局移除' : '还原默认'"
              @click="resetSingle(entry)"
            >
              <PxIcon :name="entry.isMod ? 'trash' : 'refresh'" class="kb-btn-icon" />
            </button>
          </div>
        </div>

        <div v-if="!filteredEntries.length" class="kb-empty muted small">
          当前筛选下没有匹配的键位
          <button v-if="selectedCap || search" type="button" class="ghost kb-sm-btn" @click="selectedCap = null; search = ''">
            清除筛选
          </button>
        </div>
      </div>
    </section>

    <!-- Mod Keybind Import Dialog -->
    <dialog ref="importDialog" class="kb-import-dialog">
      <div class="kb-dialog-head">
        <div class="kb-dialog-brand">
          <span class="kb-dialog-dot" />
          <b>PIZZA · 从实例导入 Mod 键位</b>
        </div>
        <button
          type="button"
          class="ghost kb-dialog-close"
          aria-label="关闭"
          @click="importDialog?.close()"
        >
          <PxIcon name="close" class="kb-btn-icon" />
        </button>
      </div>
      <div class="kb-dialog-body">
        <div v-if="importLoading" class="kb-dialog-loading">
          <PixelLoader />
          <span class="muted small">正在扫描各实例的 options.txt...</span>
        </div>
        <p v-else-if="importError" class="small notice-error" role="alert">{{ importError }}</p>
        <div v-else-if="!scannedMods.length" class="kb-empty muted small">
          暂未在本地实例的 <span class="mono">options.txt</span> 中发现 Mod 键位。启动过一次带 Mod 的实例后再来扫描即可。
        </div>
        <template v-else>
          <p class="muted small" style="margin: 0">
            扫描到 {{ scannedMods.length }} 个 Mod 键位。导入后仅在包含对应键位的实例中生效，不会污染原版实例：
          </p>
          <div class="kb-import-list">
            <button
              v-for="item in scannedMods"
              :key="item.keyId"
              type="button"
              class="kb-import-row"
              :class="{
                'is-checked': importSelected.has(item.keyId),
                'is-already': Boolean(localConfig.overrides[item.keyId]),
              }"
              :disabled="Boolean(localConfig.overrides[item.keyId])"
              @click="toggleImportItem(item.keyId)"
            >
              <div class="kb-entry-info">
                <div class="kb-title-line">
                  <b>{{ item.label }}</b>
                  <span class="kb-badge">{{ item.source }}</span>
                  <span v-if="localConfig.overrides[item.keyId]" class="kb-badge is-online">已导入</span>
                </div>
                <div class="kb-entry-meta mono">
                  {{ item.keyId }} · {{ item.instanceName }}
                </div>
              </div>
              <span
                class="kb-badge mono"
                :class="{ 'is-accent': importSelected.has(item.keyId) && !localConfig.overrides[item.keyId] }"
              >
                {{ formatKey(item.value) }}
              </span>
            </button>
          </div>
        </template>
      </div>
      <div class="kb-dialog-foot">
        <button
          type="button"
          class="primary"
          :disabled="busy || importLoading || importSelected.size === 0"
          @click="confirmImport"
        >
          导入已选键位（{{ importSelected.size }}）
        </button>
      </div>
    </dialog>
  </div>
</template>
