<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { KeybindConfig, KeybindIssue } from './launcher-types'
import PxIcon from './PxIcon.vue'

interface KeyEntryView {
  keyId: string
  label: string
  enLabel: string
  groupId: string
  groupName: string
  groupEnName: string
  isMod: boolean
  source: string
  defaultValue: string
  value: string
  modified: boolean
  clearedBy: string | null
  aliases: string[]
}

interface KeyGroupView {
  id: string
  name: string
  enName: string
  isMod: boolean
  entries: KeyEntryView[]
  modifiedCount: number
  conflictCount: number
}

const VANILLA_GROUPS: ReadonlyArray<{ id: string; name: string; enName: string }> = [
  { id: 'vanilla:movement', name: '移动', enName: 'Movement' },
  { id: 'vanilla:gameplay', name: '游戏玩法', enName: 'Gameplay' },
  { id: 'vanilla:inventory', name: '物品栏', enName: 'Inventory' },
  { id: 'vanilla:misc', name: '视角与杂项', enName: 'Miscellaneous' },
  { id: 'vanilla:multiplayer', name: '多人游戏', enName: 'Multiplayer' },
]

const VANILLA_GROUP_MAP: Record<string, { name: string; enName: string }> = Object.fromEntries(
  VANILLA_GROUPS.map((g) => [g.id, { name: g.name, enName: g.enName }]),
)

const VANILLA_CATALOG: ReadonlyArray<{
  keyId: string
  label: string
  enLabel: string
  groupId: string
  defaultValue: string
}> = [
  // Movement
  { keyId: 'key_key.forward', label: '前进', enLabel: 'Walk Forwards', groupId: 'vanilla:movement', defaultValue: 'key.keyboard.w' },
  { keyId: 'key_key.back', label: '后退', enLabel: 'Walk Backwards', groupId: 'vanilla:movement', defaultValue: 'key.keyboard.s' },
  { keyId: 'key_key.left', label: '向左移动', enLabel: 'Strafe Left', groupId: 'vanilla:movement', defaultValue: 'key.keyboard.a' },
  { keyId: 'key_key.right', label: '向右移动', enLabel: 'Strafe Right', groupId: 'vanilla:movement', defaultValue: 'key.keyboard.d' },
  { keyId: 'key_key.jump', label: '跳跃', enLabel: 'Jump', groupId: 'vanilla:movement', defaultValue: 'key.keyboard.space' },
  { keyId: 'key_key.sneak', label: '潜行', enLabel: 'Sneak', groupId: 'vanilla:movement', defaultValue: 'key.keyboard.left.shift' },
  { keyId: 'key_key.sprint', label: '疾跑', enLabel: 'Sprint', groupId: 'vanilla:movement', defaultValue: 'key.keyboard.left.control' },
  // Gameplay
  { keyId: 'key_key.attack', label: '攻击 / 破坏', enLabel: 'Attack / Destroy', groupId: 'vanilla:gameplay', defaultValue: 'key.mouse.left' },
  { keyId: 'key_key.use', label: '使用物品 / 放置方块', enLabel: 'Use Item / Place Block', groupId: 'vanilla:gameplay', defaultValue: 'key.mouse.right' },
  { keyId: 'key_key.pickItem', label: '选取方块', enLabel: 'Pick Block', groupId: 'vanilla:gameplay', defaultValue: 'key.mouse.middle' },
  // Inventory
  { keyId: 'key_key.inventory', label: '打开 / 关闭物品栏', enLabel: 'Open / Close Inventory', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.e' },
  { keyId: 'key_key.swapOffhand', label: '与副手交换物品', enLabel: 'Swap Item With Offhand', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.f' },
  { keyId: 'key_key.drop', label: '丢弃选中物品', enLabel: 'Drop Selected Item', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.q' },
  { keyId: 'key_key.hotbar.1', label: '快捷栏 1', enLabel: 'Hotbar Slot 1', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.1' },
  { keyId: 'key_key.hotbar.2', label: '快捷栏 2', enLabel: 'Hotbar Slot 2', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.2' },
  { keyId: 'key_key.hotbar.3', label: '快捷栏 3', enLabel: 'Hotbar Slot 3', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.3' },
  { keyId: 'key_key.hotbar.4', label: '快捷栏 4', enLabel: 'Hotbar Slot 4', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.4' },
  { keyId: 'key_key.hotbar.5', label: '快捷栏 5', enLabel: 'Hotbar Slot 5', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.5' },
  { keyId: 'key_key.hotbar.6', label: '快捷栏 6', enLabel: 'Hotbar Slot 6', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.6' },
  { keyId: 'key_key.hotbar.7', label: '快捷栏 7', enLabel: 'Hotbar Slot 7', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.7' },
  { keyId: 'key_key.hotbar.8', label: '快捷栏 8', enLabel: 'Hotbar Slot 8', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.8' },
  { keyId: 'key_key.hotbar.9', label: '快捷栏 9', enLabel: 'Hotbar Slot 9', groupId: 'vanilla:inventory', defaultValue: 'key.keyboard.9' },
  // Camera & Misc
  { keyId: 'key_key.togglePerspective', label: '切换视角', enLabel: 'Toggle Perspective', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.f5' },
  { keyId: 'key_key.smoothCamera', label: '切换电影视角', enLabel: 'Toggle Cinematic Camera', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.unknown' },
  { keyId: 'key_key.screenshot', label: '截屏', enLabel: 'Take Screenshot', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.f2' },
  { keyId: 'key_key.fullscreen', label: '切换全屏', enLabel: 'Toggle Fullscreen', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.f11' },
  { keyId: 'key_key.spectatorOutlines', label: '高亮玩家（旁观）', enLabel: 'Highlight Players', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.unknown' },
  { keyId: 'key_key.advancements', label: '进度', enLabel: 'Advancements', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.l' },
  { keyId: 'key_key.loadToolbarActivator', label: '读取快捷栏', enLabel: 'Load Hotbar Activator', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.x' },
  { keyId: 'key_key.saveToolbarActivator', label: '保存快捷栏', enLabel: 'Save Hotbar Activator', groupId: 'vanilla:misc', defaultValue: 'key.keyboard.c' },
  // Multiplayer
  { keyId: 'key_key.chat', label: '打开聊天栏', enLabel: 'Open Chat', groupId: 'vanilla:multiplayer', defaultValue: 'key.keyboard.t' },
  { keyId: 'key_key.command', label: '输入命令', enLabel: 'Open Command', groupId: 'vanilla:multiplayer', defaultValue: 'key.keyboard.slash' },
  { keyId: 'key_key.playerlist', label: '列出玩家', enLabel: 'List Players', groupId: 'vanilla:multiplayer', defaultValue: 'key.keyboard.tab' },
  { keyId: 'key_key.socialInteractions', label: '社交界面', enLabel: 'Social Interactions', groupId: 'vanilla:multiplayer', defaultValue: 'key.keyboard.p' },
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
const zhCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

const defaultConfig = (): KeybindConfig => ({
  enabled: true,
  syncFromGame: true,
  autoUnbindConflicts: false,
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

const activeTab = ref<'all' | 'conflicts' | 'modified' | 'vanilla' | 'mod'>('all')
const activeGroupId = ref<string>('vanilla:movement')
const search = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
const selectedCap = ref<string | null>(null)

function focusSearch() {
  searchInput.value?.focus()
}
const recordingId = ref<string | null>(null)
const healOpen = ref(true)
const syncing = ref(false)
const scanningMods = ref(false)
const bannerNotice = ref<{ text: string; undo?: KeybindConfig } | null>(null)
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let autoImportedInSession = false

function showFeedback(text: string, undoSnapshot?: KeybindConfig) {
  bannerNotice.value = { text, undo: undoSnapshot }
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    bannerNotice.value = null
  }, 5600)
}

function cloneConfig(): KeybindConfig {
  return JSON.parse(JSON.stringify(localConfig.value))
}

const allEntries = computed<KeyEntryView[]>(() => {
  const overrides = localConfig.value.overrides || {}
  const list: KeyEntryView[] = VANILLA_CATALOG.map((def) => {
    const ov = overrides[def.keyId]
    const value = ov ? ov.value : def.defaultValue
    const grp = VANILLA_GROUP_MAP[def.groupId] || { name: '原版', enName: 'Vanilla' }
    return {
      keyId: def.keyId,
      label: def.label,
      enLabel: def.enLabel,
      groupId: def.groupId,
      groupName: grp.name,
      groupEnName: grp.enName,
      isMod: false,
      source: '',
      defaultValue: def.defaultValue,
      value,
      modified: Boolean(ov && ov.modified !== false),
      clearedBy: ov?.clearedBy ?? null,
      aliases: ov?.aliases ?? [],
    }
  })

  const vanillaSet = new Set(VANILLA_CATALOG.map((d) => d.keyId))
  for (const [keyId, ov] of Object.entries(overrides)) {
    if (vanillaSet.has(keyId)) continue
    const groupName = (ov.source || '其他 Mod').trim()
    const groupEnName = (ov.enSource || '').trim()
    const modKey = (ov.modId || groupName).toLowerCase()
    const rawLabel = (ov.label || '').trim()
    const cleanLabel = rawLabel.includes(' · ') ? rawLabel.split(' · ').slice(1).join(' · ').trim() : rawLabel
    const enLabel = (ov.enLabel || '').trim()
    list.push({
      keyId,
      label: cleanLabel || groupName,
      enLabel: enLabel && enLabel.toLowerCase() !== (cleanLabel || groupName).toLowerCase() ? enLabel : '',
      groupId: `mod:${modKey}`,
      groupName,
      groupEnName: groupEnName && groupEnName.toLowerCase() !== groupName.toLowerCase() ? groupEnName : '',
      isMod: true,
      source: groupName,
      defaultValue: ov.defaultValue || 'key.keyboard.unknown',
      value: ov.value,
      modified: ov.modified === true,
      clearedBy: ov.clearedBy ?? null,
      aliases: ov.aliases ?? [],
    })
  }
  return list
})

/** Exact (base + modifier) conflict index */
const bindingsByExactValue = computed(() => {
  const map = new Map<string, KeyEntryView[]>()
  for (const entry of allEntries.value) {
    if (!entry.value || entry.value === 'key.keyboard.unknown') continue
    const list = map.get(entry.value)
    if (list) list.push(entry)
    else map.set(entry.value, [entry])
  }
  return map
})

function peersFor(entry: KeyEntryView): KeyEntryView[] {
  if (!entry.value || entry.value === 'key.keyboard.unknown') return []
  const all = bindingsByExactValue.value.get(entry.value)
  if (!all || all.length <= 1) return []
  return all.filter((item) => item.keyId !== entry.keyId)
}

function hasConflict(entry: KeyEntryView): boolean {
  return peersFor(entry).length > 0
}

function conflictSummary(entry: KeyEntryView): string {
  const peers = peersFor(entry)
  if (!peers.length) return ''
  const first = peers[0]
  const firstTag = first.isMod ? `${first.groupName} · ${first.label}` : first.label
  if (peers.length === 1) return `与「${firstTag}」同键`
  return `与「${firstTag}」等 ${peers.length} 项同键`
}

const modifiedCount = computed(() => allEntries.value.filter((e) => e.modified).length)
const modKeyCount = computed(() => allEntries.value.filter((e) => e.isMod).length)
const conflictKeyGroupCount = computed(() => {
  let groups = 0
  for (const list of bindingsByExactValue.value.values()) {
    if (list.length > 1) groups += 1
  }
  return groups
})
const issues = computed<KeybindIssue[]>(() => localConfig.value.issues || [])

const filteredEntries = computed(() => {
  const q = search.value.trim().toLowerCase()
  const tab = activeTab.value
  const cap = selectedCap.value
  return allEntries.value.filter((entry) => {
    if (tab === 'conflicts' && !hasConflict(entry)) return false
    if (tab === 'modified' && !entry.modified) return false
    if (tab === 'vanilla' && entry.isMod) return false
    if (tab === 'mod' && !entry.isMod) return false
    if (cap) {
      const base = (entry.value || '').split(':')[0]
      if (base !== cap) return false
    }
    if (q) {
      const hay = `${entry.label} ${entry.enLabel} ${entry.groupName} ${entry.groupEnName} ${entry.keyId} ${formatKey(entry.value)}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

const allFilteredGroups = computed<KeyGroupView[]>(() => {
  const map = new Map<string, KeyGroupView>()
  for (const entry of filteredEntries.value) {
    let grp = map.get(entry.groupId)
    if (!grp) {
      grp = {
        id: entry.groupId,
        name: entry.groupName,
        enName: entry.groupEnName,
        isMod: entry.isMod,
        entries: [],
        modifiedCount: 0,
        conflictCount: 0,
      }
      map.set(entry.groupId, grp)
    } else if (!grp.enName && entry.groupEnName) {
      grp.enName = entry.groupEnName
    }
    grp.entries.push(entry)
    if (entry.modified) grp.modifiedCount += 1
    if (hasConflict(entry)) grp.conflictCount += 1
  }

  const vanillaOrder = new Map(VANILLA_GROUPS.map((g, i) => [g.id, i]))
  const list = [...map.values()]
  list.sort((a, b) => {
    if (a.isMod !== b.isMod) return a.isMod ? 1 : -1
    if (!a.isMod && !b.isMod) {
      return (vanillaOrder.get(a.id) ?? 99) - (vanillaOrder.get(b.id) ?? 99)
    }
    return zhCollator.compare(a.name, b.name)
  })
  for (const grp of list) {
    if (grp.isMod) {
      grp.entries.sort((a, b) => zhCollator.compare(a.label, b.label))
    }
  }
  return list
})

const vanillaSidebarGroups = computed(() => allFilteredGroups.value.filter((g) => !g.isMod))
const modSidebarGroups = computed(() => allFilteredGroups.value.filter((g) => g.isMod))

const isFocusedQueryMode = computed(
  () => Boolean(search.value.trim()) || Boolean(selectedCap.value) || activeTab.value === 'conflicts' || activeTab.value === 'modified',
)

// Keep selected sidebar group valid whenever filters change
watch([allFilteredGroups, isFocusedQueryMode], ([groups, focused]) => {
  if (!groups.length) return
  if (focused) {
    if (activeGroupId.value !== '__all__' && !groups.some((g) => g.id === activeGroupId.value)) {
      activeGroupId.value = '__all__'
    }
  } else if (activeGroupId.value === '__all__' || !groups.some((g) => g.id === activeGroupId.value)) {
    activeGroupId.value = groups[0].id
  }
}, { immediate: true })

watch([search, selectedCap, activeTab], () => {
  if (isFocusedQueryMode.value) {
    activeGroupId.value = '__all__'
  } else if (allFilteredGroups.value.length && !allFilteredGroups.value.some((g) => g.id === activeGroupId.value)) {
    activeGroupId.value = allFilteredGroups.value[0].id
  }
})

const displayedGroups = computed<KeyGroupView[]>(() => {
  if (!allFilteredGroups.value.length) return []
  if (activeGroupId.value === '__all__') return allFilteredGroups.value
  const hit = allFilteredGroups.value.find((g) => g.id === activeGroupId.value)
  return hit ? [hit] : [allFilteredGroups.value[0]]
})

function bindingsForCap(capKey: string) {
  return allEntries.value.filter((e) => (e.value || '').split(':')[0] === capKey)
}

function capHasConflict(capKey: string): boolean {
  const hits = bindingsForCap(capKey)
  if (hits.length <= 1) return false
  const seen = new Set<string>()
  for (const h of hits) {
    if (seen.has(h.value)) return true
    seen.add(h.value)
  }
  return false
}

function shortCapLabel(hits: KeyEntryView[]) {
  if (hits.length === 0) return ''
  if (hits.length === 1) return hits[0].label
  return `${hits.length} 项`
}

function capTooltip(hits: KeyEntryView[]) {
  if (!hits.length) return '空闲按键'
  return hits
    .map((h) => `${h.isMod ? `[${h.groupName}] ` : ''}${h.label}${h.enLabel ? ` (${h.enLabel})` : ''} · ${formatKey(h.value)}`)
    .join('\n')
}

async function runAutoImportMods(manual = false) {
  if (scanningMods.value) return
  scanningMods.value = true
  try {
    const res = await api.call('keybindsAutoImportMods')
    if (res?.keybinds) localConfig.value = res.keybinds
    if (manual) {
      showFeedback(
        res?.total
          ? `已扫描全部实例，共识别 ${res.total} 个 Mod 键位（新增 ${res.added ?? 0} 项，补全中英文译名 ${res.refreshed ?? 0} 项）`
          : '未在本地实例的 options.txt 中发现 Mod 键位（请先启动过一次带 Mod 的实例）',
      )
    }
  } catch (err) {
    if (manual) showFeedback(err instanceof Error ? err.message : String(err))
  } finally {
    scanningMods.value = false
  }
}

async function toggleSetting(field: 'enabled' | 'syncFromGame', checked: boolean) {
  try {
    const next = await api.call('keybindsConfig', { [field]: checked })
    if (next) localConfig.value = next
    showFeedback(
      field === 'enabled'
        ? checked
          ? '已开启启动前自动同步键位到游戏'
          : '已暂停启动前自动同步键位'
        : checked
          ? '已开启游戏内改键自动回写到启动器'
          : '已关闭游戏内改键自动回写',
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
    if (newKey === 'key.keyboard.unknown') {
      showFeedback(`已将「${entry.label}」设为未绑定`, snapshot)
    } else {
      const sameKey = allEntries.value.filter((x) => x.keyId !== entry.keyId && x.value === newKey)
      if (sameKey.length > 0) {
        showFeedback(
          `已将「${entry.label}」设为 ${formatKey(newKey)}（与另外 ${sameKey.length} 项同键共存，可点「仅留此项」单独保留）`,
          snapshot,
        )
      } else {
        showFeedback(`已将「${entry.label}」绑定为 ${formatKey(newKey)}`, snapshot)
      }
    }
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : String(err))
  }
}

async function keepOnlyThis(entry: KeyEntryView) {
  const snapshot = cloneConfig()
  recordingId.value = null
  try {
    const res = await api.call('keybindsKeepOnly', { keyId: entry.keyId })
    if (res?.keybinds) localConfig.value = res.keybinds
    const cleared = res?.cleared || []
    if (cleared.length > 0) {
      showFeedback(
        `已保留「${entry.label}」(${formatKey(entry.value)})，并解绑其余 ${cleared.length} 项：${cleared.slice(0, 4).join('、')}${cleared.length > 4 ? ' 等' : ''}`,
        snapshot,
      )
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
    showFeedback(`已还原「${entry.label}」为默认（${formatKey(entry.defaultValue)}）`, snapshot)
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
    showFeedback('已将全部改动过的键位还原为默认', snapshot)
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
          : `已同步至 ${s.instances} 个实例 · 写入 ${s.applied} 项改动` +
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

function inspectKeyCap(canonicalValue: string) {
  const base = canonicalValue.split(':')[0]
  selectedCap.value = base
  activeTab.value = 'all'
  activeGroupId.value = '__all__'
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
  if (!autoImportedInSession) {
    autoImportedInSession = true
    void runAutoImportMods(false)
  }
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
      <div class="kb-head-top">
        <div class="kb-title-line">
          <h2>全局统一键位</h2>
          <span class="kb-badge is-accent">已改 {{ modifiedCount }} 项</span>
          <button
            v-if="conflictKeyGroupCount"
            type="button"
            class="kb-badge is-conflict kb-badge-btn"
            title="点击查看所有同键多绑项"
            @click="activeTab = 'conflicts'; selectedCap = null; activeGroupId = '__all__'"
          >
            同键多绑 {{ conflictKeyGroupCount }} 键
          </button>
          <span class="kb-badge">
            {{ scanningMods ? '正在扫描 Mod 中英文译名...' : `Mod 键位 ${modKeyCount} 项` }}
          </span>
        </div>
        <div class="kb-head-actions">
          <button
            type="button"
            class="ghost kb-sm-btn"
            :disabled="modifiedCount === 0"
            @click="resetAll"
          >
            还原默认
          </button>
          <button
            type="button"
            class="secondary kb-act-btn"
            :disabled="scanningMods"
            @click="runAutoImportMods(true)"
          >
            <PxIcon name="download" class="kb-btn-icon" />
            <span>{{ scanningMods ? '扫描中...' : '重新扫描 Mod' }}</span>
          </button>
          <button type="button" class="primary kb-act-btn" :disabled="syncing" @click="syncAllNow">
            <PxIcon name="refresh" class="kb-btn-icon" />
            <span>{{ syncing ? '同步中...' : '立即同步' }}</span>
          </button>
        </div>
      </div>

      <p class="summary muted small kb-head-sub">
        自动导入全部实例的 Mod 键位并保留中英文对照；允许同键多绑共存，解绑与否完全由你决定。
      </p>

      <div class="kb-policy-grid">
        <label class="kb-policy-cell">
          <div class="kb-policy-text">
            <b>启动前同步到游戏</b>
            <span class="muted small">把在此修改过的键位增量写入实例 options.txt</span>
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
            <b>游戏内改键自动回写</b>
            <span class="muted small">退出游戏后自动把游戏内改过的键位同步回这里</span>
          </div>
          <input
            type="checkbox"
            class="pizza-switch"
            :checked="localConfig.syncFromGame !== false"
            @change="toggleSetting('syncFromGame', ($event.target as HTMLInputElement).checked)"
          />
        </label>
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
          <span class="kb-badge is-conflict">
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
            原键在实例中未找到
            <template v-if="issue.candidateKey">
              → 发现疑似新键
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
            <span class="kb-badge is-accent">
              已按「{{ formatKey(selectedCap) }}」筛选（{{ bindingsForCap(selectedCap).length }} 项）
            </span>
            <button type="button" class="ghost kb-sm-btn" @click="selectedCap = null">显示全部</button>
          </template>
          <span v-else class="muted small">点击任意键帽查看该键上的全部绑定，多绑按键可自行决定保留哪项</span>
        </div>
        <div class="kb-legend">
          <span><i class="kb-dot is-accent" />已自定义</span>
          <span><i class="kb-dot is-default" />已占用</span>
          <span><i class="kb-dot is-conflict" />同键多绑</span>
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
                  'has-conflict': capHasConflict(cap.k),
                },
              ]"
              :title="capTooltip(bindingsForCap(cap.k))"
              @click="onCapClick(cap.k)"
            >
              <span class="kb-cap-k">{{ cap.t }}</span>
              <span class="kb-cap-lbl">{{ shortCapLabel(bindingsForCap(cap.k)) }}</span>
              <span v-if="capHasConflict(cap.k)" class="kb-cap-dot" aria-hidden="true" />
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
                'has-default':
                  bindingsForCap(cap.k).length > 0 && !bindingsForCap(cap.k).some((h) => h.modified),
                'has-conflict': capHasConflict(cap.k),
                'is-selected': selectedCap === cap.k,
              }"
              :title="capTooltip(bindingsForCap(cap.k))"
              @click="onCapClick(cap.k)"
            >
              <span class="kb-cap-k">{{ cap.t }}</span>
              <span class="kb-cap-lbl">{{ shortCapLabel(bindingsForCap(cap.k)) || '空闲' }}</span>
              <span v-if="capHasConflict(cap.k)" class="kb-cap-dot" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Scheme C: Left Mod Directory Sidebar + Right Spacious Controls Pane -->
    <section class="card kb-list-card">
      <div class="kb-toolbar">
        <div class="kb-filter-tabs" role="tablist" aria-label="键位筛选">
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'all'"
            :class="{ 'is-active': activeTab === 'all' }"
            @click="activeTab = 'all'"
          >
            全部
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'conflicts'"
            :class="{ 'is-active': activeTab === 'conflicts' }"
            @click="activeTab = 'conflicts'"
          >
            同键多绑{{ conflictKeyGroupCount ? ` ${conflictKeyGroupCount}` : '' }}
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'modified'"
            :class="{ 'is-active': activeTab === 'modified' }"
            @click="activeTab = 'modified'"
          >
            仅已改{{ modifiedCount ? ` ${modifiedCount}` : '' }}
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'vanilla'"
            :class="{ 'is-active': activeTab === 'vanilla' }"
            @click="activeTab = 'vanilla'"
          >
            原版
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'mod'"
            :class="{ 'is-active': activeTab === 'mod' }"
            @click="activeTab = 'mod'"
          >
            Mod
          </button>
        </div>

        <div class="search-box grow kb-search-box">
          <input
            ref="searchInput"
            v-model="search"
            type="search"
            placeholder="搜索中文名、英文原名、Mod 或按键..."
            aria-label="搜索键位"
          />
          <button
            type="button"
            class="search-box-btn ghost"
            aria-label="搜索键位"
            tabindex="-1"
            @click="focusSearch"
          >
            <PxIcon name="search" />
          </button>
        </div>
      </div>

      <div v-if="allFilteredGroups.length" class="kb-c-layout">
        <!-- Left Mod & Category Directory Sidebar -->
        <aside class="kb-c-sidebar" aria-label="分类与 Mod 目录">
          <button
            v-if="isFocusedQueryMode && allFilteredGroups.length > 1"
            type="button"
            class="kb-c-side-item"
            :class="{ 'is-active': activeGroupId === '__all__' }"
            @click="activeGroupId = '__all__'"
          >
            <span class="kb-c-side-name">
              <span class="kb-c-side-cn">全部匹配结果</span>
              <span class="kb-c-side-en">All Matches</span>
            </span>
            <span class="kb-c-side-right">
              <span class="kb-c-side-cnt">{{ filteredEntries.length }}</span>
            </span>
          </button>

          <template v-if="vanillaSidebarGroups.length">
            <div class="kb-c-side-label">原版分类</div>
            <button
              v-for="g in vanillaSidebarGroups"
              :key="g.id"
              type="button"
              class="kb-c-side-item"
              :class="{ 'is-active': activeGroupId === g.id }"
              @click="activeGroupId = g.id"
            >
              <span class="kb-c-side-name">
                <span class="kb-c-side-cn">{{ g.name }}</span>
                <span v-if="g.enName" class="kb-c-side-en">{{ g.enName }}</span>
              </span>
              <span class="kb-c-side-right">
                <span v-if="g.conflictCount" class="kb-c-dot-conflict" title="包含同键多绑" />
                <span class="kb-c-side-cnt">{{ g.entries.length }}</span>
              </span>
            </button>
          </template>

          <template v-if="modSidebarGroups.length">
            <div class="kb-c-side-label">已安装 Mod（{{ modSidebarGroups.length }}）</div>
            <button
              v-for="g in modSidebarGroups"
              :key="g.id"
              type="button"
              class="kb-c-side-item"
              :class="{ 'is-active': activeGroupId === g.id }"
              @click="activeGroupId = g.id"
            >
              <span class="kb-c-side-name">
                <span class="kb-c-side-cn" :title="g.name">{{ g.name }}</span>
                <span v-if="g.enName" class="kb-c-side-en" :title="g.enName">{{ g.enName }}</span>
              </span>
              <span class="kb-c-side-right">
                <span v-if="g.conflictCount" class="kb-c-dot-conflict" title="包含同键多绑" />
                <span class="kb-c-side-cnt">{{ g.entries.length }}</span>
              </span>
            </button>
          </template>
        </aside>

        <!-- Right Spacious Controls Pane -->
        <div class="kb-c-pane">
          <div v-for="group in displayedGroups" :key="group.id" class="kb-c-section">
            <div class="kb-c-pane-head">
              <div class="kb-c-pane-title">
                <span class="kb-c-bar" :class="{ 'is-vanilla': !group.isMod }" />
                <h3>{{ group.name }}</h3>
                <span v-if="group.enName" class="kb-en-sub">{{ group.enName }}</span>
                <span class="kb-badge">{{ group.isMod ? 'Mod' : '原版' }} · {{ group.entries.length }} 项</span>
                <span v-if="group.conflictCount" class="kb-badge is-conflict">
                  同键 {{ group.conflictCount }}
                </span>
              </div>
            </div>

            <div class="kb-c-rows">
              <div
                v-for="entry in group.entries"
                :key="entry.keyId"
                class="kb-c-row"
                :class="{
                  'is-modified': entry.modified && !hasConflict(entry),
                  'is-conflict': hasConflict(entry),
                }"
              >
                <div class="kb-c-row-left">
                  <div class="kb-c-line1">
                    <span class="kb-entry-name" :title="entry.keyId">{{ entry.label }}</span>
                    <span v-if="entry.enLabel" class="kb-en-sub">{{ entry.enLabel }}</span>
                    <span v-if="entry.modified" class="kb-badge is-accent">已修改</span>
                    <span v-if="entry.aliases.length" class="kb-badge is-online">
                      含 {{ entry.aliases.length }} 个兼容别名
                    </span>
                  </div>
                  <div
                    v-if="hasConflict(entry) || (entry.modified && entry.defaultValue !== entry.value)"
                    class="kb-c-line2"
                  >
                    <button
                      v-if="hasConflict(entry)"
                      type="button"
                      class="kb-badge is-conflict kb-badge-btn"
                      title="点击查看共用此按键的全部功能"
                      @click="inspectKeyCap(entry.value)"
                    >
                      {{ conflictSummary(entry) }}
                    </button>
                    <span
                      v-if="entry.modified && entry.defaultValue !== entry.value"
                      class="kb-en-sub-sm"
                    >
                      默认 {{ formatKey(entry.defaultValue) }}
                    </span>
                    <span
                      v-if="entry.clearedBy && entry.value === 'key.keyboard.unknown'"
                      class="kb-en-sub-sm"
                    >
                      · 为保留「{{ entry.clearedBy }}」已解绑
                    </span>
                  </div>
                </div>

                <div class="kb-c-row-right">
                  <button
                    v-if="hasConflict(entry) && recordingId !== entry.keyId"
                    type="button"
                    class="kb-keep-btn"
                    :title="`保留「${entry.label}」并解绑共用 ${formatKey(entry.value)} 的其余 ${peersFor(entry).length} 项`"
                    @click="keepOnlyThis(entry)"
                  >
                    仅留此项
                  </button>
                  <span v-else />

                  <div class="kb-pill-wrap">
                    <button
                      type="button"
                      class="kb-pill"
                      :class="{
                        'is-recording': recordingId === entry.keyId,
                        'is-conflict': hasConflict(entry) && recordingId !== entry.keyId,
                        'is-unbound': entry.value === 'key.keyboard.unknown',
                        'is-modified': entry.modified && entry.value !== 'key.keyboard.unknown' && !hasConflict(entry),
                      }"
                      :title="
                        recordingId === entry.keyId
                          ? '按 Esc 取消，或按键盘 / 鼠标侧键 / 点击上方虚拟键帽'
                          : '点击开始录键（支持键盘、组合键与鼠标侧键；可与其他功能共用同一按键）'
                      "
                      @click="onPillClick(entry)"
                    >
                      {{
                        recordingId === entry.keyId
                          ? '按下按键 / 侧键...'
                          : formatKey(entry.value)
                      }}
                    </button>
                    <button
                      v-if="recordingId !== entry.keyId && entry.value !== 'key.keyboard.unknown'"
                      type="button"
                      class="kb-pill-x"
                      aria-label="设为未绑定"
                      title="解绑此项"
                      @click.stop="commitBinding(entry, 'key.keyboard.unknown')"
                    >
                      <PxIcon name="close" class="kb-mini-icon" />
                    </button>
                  </div>

                  <button
                    type="button"
                    class="ghost kb-row-reset"
                    :class="{ 'is-hidden': !entry.modified && !entry.clearedBy }"
                    aria-label="还原默认"
                    title="还原默认"
                    @click="resetSingle(entry)"
                  >
                    <PxIcon name="refresh" class="kb-btn-icon" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="kb-empty muted small">
        当前筛选下没有匹配的键位
        <button
          v-if="selectedCap || search || activeTab !== 'all'"
          type="button"
          class="ghost kb-sm-btn"
          @click="selectedCap = null; search = ''; activeTab = 'all'"
        >
          清除筛选
        </button>
      </div>
    </section>
  </div>
</template>
