<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { Instance, SavedServer, ServerGroup, ServerStatus, TerracottaState } from './launcher-types'
import ServerOnlineStatus from './ServerOnlineStatus.vue'
import PixelLoader from './PixelLoader.vue'
import PxIcon from './PxIcon.vue'

const props = defineProps<{ instances: Instance[]; selectedId?: string | null; launching: boolean }>()
const api = window.launcher
const groups = ref<ServerGroup[]>([])
const statuses = reactive(new Map<string, ServerStatus | null>())
const loading = ref(true)
const error = ref('')
const dialog = ref<HTMLDialogElement | null>(null)
const editing = ref<{ id: string; index?: number; revision: string; name: string; address: string; icon?: string; resources: SavedServer['resources'] } | null>(null)
const saving = ref(false)
const editorError = ref('')
const removing = ref(false)
const nameTouched = ref(false)
const probing = ref(false)
const probed = ref<ServerStatus | null>(null)
const probedAddress = ref('')
let probeTimer: ReturnType<typeof setTimeout> | undefined
let probeRequest = 0
const editingGroup = computed(() => groups.value.find(({ id }) => id === editing.value?.id))
const choices = computed(() => groups.value.filter(({ locked, error }) => !locked && !error))
const visibleGroups = computed(() => groups.value.filter(({ servers, error }) => servers.length || error))
const homeTab = ref<'servers' | 'coop'>('servers')
const tc = ref<TerracottaState | null>(null)
const tcCode = ref('')
const tcBusy = ref(false)
const tcError = ref('')
const selectedInstance = computed(() => props.instances.find((item) => item.id === props.selectedId) ?? null)
const tcState = computed(() => tc.value?.state || 'idle')
const isTcDownloading = computed(() => Boolean(tc.value?.downloading || tcState.value === 'downloading'))
const isTcStarting = computed(() => tcState.value === 'starting')
const isTcHostActive = computed(() => ['host-scanning', 'host-starting', 'host-ok'].includes(tcState.value))
const isTcGuestActive = computed(() => ['guest-connecting', 'guest-starting', 'guest-ok'].includes(tcState.value))
const isTcLive = computed(() => tcState.value === 'host-ok' || tcState.value === 'guest-ok')
const hasCoopBanner = computed(() => isTcDownloading.value || isTcStarting.value || isTcHostActive.value || isTcGuestActive.value)
let listRequest = 0
let statusRequest = 0
let timer: ReturnType<typeof setInterval> | undefined
let tcTimer: ReturnType<typeof setInterval> | undefined
let active = true

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
const statusKey = (address: string) => address.trim().toLowerCase()
const serverName = (server: SavedServer) => server.name || server.address || '未命名服务器'
const serverIcon = (server: SavedServer) => server.icon || statuses.get(statusKey(server.address))?.icon || ''

async function refreshStatus(clear = false) {
  const token = ++statusRequest
  if (clear) statuses.clear()
  const existing = new Set(groups.value.flatMap(({ servers }) => servers.map(({ address }) => statusKey(address))))
  const addresses = [...existing].filter((key) => key && !statuses.has(key))
  for (const key of statuses.keys()) if (!existing.has(key)) statuses.delete(key)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(5, addresses.length) }, async () => {
    while (active && token === statusRequest && next < addresses.length) {
      const address = addresses[next++]
      const value = await api.call('serverStatus', { address }).catch(() => null)
      if (active && token === statusRequest) statuses.set(address, value)
    }
  }))
}

async function loadServers({ refresh = false, quiet = false } = {}) {
  const token = ++listRequest
  if (!quiet) {
    loading.value = true
    error.value = ''
  }
  try {
    const result = await api.call('serverOverview')
    if (!active || token !== listRequest) return
    const changed = JSON.stringify(groups.value.map(({ id, revision }) => [id, revision])) !==
      JSON.stringify(result.map(({ id, revision }) => [id, revision]))
    groups.value = result
    if (refresh || changed) void refreshStatus(refresh)
  } catch (cause) {
    if (active && token === listRequest && !quiet) error.value = message(cause)
  } finally {
    if (active && token === listRequest) loading.value = false
  }
}

async function probeDraftAddress(rawAddress: string) {
  const addr = rawAddress.trim()
  const token = ++probeRequest
  if (!addr || (!addr.includes('.') && !addr.includes(':') && addr.toLowerCase() !== 'localhost')) {
    probing.value = false
    probed.value = null
    probedAddress.value = ''
    return null
  }
  probing.value = true
  try {
    const result = await api.call('serverStatus', { address: addr }).catch(() => null)
    if (!active || token !== probeRequest) return null
    probed.value = result
    probedAddress.value = addr
    if (result && editing.value && editing.value.address.trim() === addr) {
      if (result.icon) editing.value.icon = result.icon
      if (result.name && !nameTouched.value && !editing.value.name.trim()) {
        editing.value.name = result.name
      }
    }
    return result
  } finally {
    if (active && token === probeRequest) probing.value = false
  }
}

function scheduleProbe() {
  clearTimeout(probeTimer)
  const draft = editing.value
  if (!draft) return
  const addr = draft.address.trim()
  if (addr !== probedAddress.value) {
    probed.value = null
    draft.icon = undefined
  }
  if (!addr) {
    probing.value = false
    return
  }
  probeTimer = setTimeout(() => { void probeDraftAddress(addr) }, 420)
}

function onNameInput() {
  nameTouched.value = Boolean(editing.value?.name.trim())
}

async function edit(group?: ServerGroup, server?: SavedServer) {
  const target = group || choices.value.find(({ id }) => id === props.selectedId) || choices.value[0]
  if (!target || target.locked || props.launching || !dialog.value) return
  clearTimeout(probeTimer)
  ++probeRequest
  editing.value = {
    id: target.id, index: server?.index, revision: target.revision, name: server?.name || '',
    address: server?.address || '', icon: server?.icon || undefined, resources: server?.resources || 'ask',
  }
  nameTouched.value = Boolean(server?.name?.trim())
  probing.value = false
  probed.value = server ? (statuses.get(statusKey(server.address)) ?? null) : null
  probedAddress.value = server?.address.trim() || ''
  removing.value = false
  editorError.value = ''
  await nextTick()
  dialog.value?.showModal()
}

function setEditingInstance(event: Event) {
  const group = choices.value.find(({ id }) => id === (event.target as HTMLSelectElement).value)
  if (group && editing.value) {
    editing.value.id = group.id
    editing.value.revision = group.revision
  }
}

async function save(action: 'add' | 'edit' | 'move' | 'remove', direction?: number) {
  if (!editing.value || saving.value) return
  const draft = editing.value
  saving.value = true
  editorError.value = ''
  try {
    if (action === 'add' && draft.address.trim()) {
      clearTimeout(probeTimer)
      const addr = draft.address.trim()
      let detected = probedAddress.value === addr ? probed.value : null
      if (!detected && (!draft.name.trim() || !draft.icon)) {
        detected = await probeDraftAddress(addr)
      }
      if (!draft.name.trim()) {
        draft.name = detected?.name || addr.replace(/:\d+$/, '').slice(0, 60)
      }
      if (!draft.icon && detected?.icon) {
        draft.icon = detected.icon
      }
    }
    const result = await api.call('editInstanceServers', { ...draft, action, direction })
    if (action === 'move' && draft.index !== undefined && direction) {
      draft.index += direction
      draft.revision = result.revision
    } else dialog.value?.close()
    await loadServers()
  } catch (cause) {
    editorError.value = message(cause)
  } finally {
    saving.value = false
  }
}

function syncTcPolling() {
  const needPoll = Boolean(tc.value && (tc.value.running || tc.value.downloading))
  if (needPoll && !tcTimer) {
    tcTimer = setInterval(() => { void loadTerracotta() }, 1500)
  } else if (!needPoll && tcTimer) {
    clearInterval(tcTimer)
    tcTimer = undefined
  }
}

async function loadTerracotta() {
  try {
    const next = await api.call('terracottaState')
    if (!active) return
    tc.value = next
    syncTcPolling()
  } catch {
    // Silent on transient poll errors
  }
}

async function startTcHost() {
  if (tcBusy.value) return
  tcBusy.value = true
  tcError.value = ''
  try {
    tc.value = await api.call('terracottaHost')
    syncTcPolling()
  } catch (cause) {
    tcError.value = message(cause)
  } finally {
    if (active) tcBusy.value = false
  }
}

async function joinTcGuest() {
  const code = tcCode.value.trim()
  if (!code) {
    tcError.value = '请输入好友分享的联机码'
    return
  }
  if (tcBusy.value) return
  tcBusy.value = true
  tcError.value = ''
  try {
    tc.value = await api.call('terracottaGuest', { code })
    syncTcPolling()
  } catch (cause) {
    tcError.value = message(cause)
  } finally {
    if (active) tcBusy.value = false
  }
}

async function stopTc() {
  if (tcBusy.value) return
  tcBusy.value = true
  tcError.value = ''
  try {
    tc.value = await api.call('terracottaStop')
    syncTcPolling()
  } catch (cause) {
    tcError.value = message(cause)
  } finally {
    if (active) tcBusy.value = false
  }
}

function selectHomeTab(tab: 'servers' | 'coop') {
  homeTab.value = tab
  if (tab === 'coop') void loadTerracotta()
}

watch(() => JSON.stringify(props.instances.map(({ id, directory, name, version, loader, running }) => [id, directory, name, version, loader, running])),
  () => { void loadServers() }, { immediate: true })
onMounted(() => {
  void loadTerracotta()
  timer = setInterval(() => {
    if (!loading.value && !saving.value && props.instances.some(({ running }) => running)) void loadServers({ quiet: true })
  }, 3000)
})
onBeforeUnmount(() => { active = false; clearInterval(timer); clearInterval(tcTimer); clearTimeout(probeTimer) })
</script>

<template>
  <div class="home-side">
  <aside class="home-servers" aria-label="实时服务器与好友联机">
    <header class="home-servers-header">
      <div class="home-side-tabs" role="tablist" aria-label="侧栏切换">
        <button type="button" role="tab" class="home-side-tab" :class="{ 'is-active': homeTab === 'servers' }"
          :aria-selected="homeTab === 'servers'" @click="selectHomeTab('servers')">服务器</button>
        <button type="button" role="tab" class="home-side-tab" :class="{ 'is-active': homeTab === 'coop' }"
          :aria-selected="homeTab === 'coop'" @click="selectHomeTab('coop')">
          <span class="home-side-tab-dot" :class="{ 'is-live': isTcLive }" aria-hidden="true"></span>
          <span>好友联机</span>
        </button>
      </div>
      <div class="row">
        <button v-if="homeTab === 'servers'" type="button" class="ghost home-server-icon-button" aria-label="刷新服务器" title="刷新服务器"
          :disabled="loading" @click="loadServers({ refresh: true })">
          <PxIcon name="refresh" />
        </button>
        <button v-else type="button" class="ghost home-server-icon-button" aria-label="刷新联机状态" title="刷新联机状态"
          :disabled="tcBusy" @click="loadTerracotta()">
          <PxIcon name="refresh" />
        </button>
        <button v-if="homeTab === 'servers'" type="button" class="ghost home-server-icon-button" aria-label="添加服务器" title="添加服务器"
          :disabled="loading || launching || !choices.length" @click="edit()">
          <PxIcon name="plus" />
        </button>
      </div>
    </header>

    <div v-if="hasCoopBanner" class="home-coop-banner" :class="{ 'is-live': isTcLive }">
      <div class="home-coop-banner-info">
        <div class="home-coop-banner-title">
          <span class="home-coop-pulse" :class="{ 'is-live': isTcLive }" aria-hidden="true"></span>
          <span v-if="isTcDownloading">下载联机核心 {{ tc?.downloadProgress ?? 0 }}%</span>
          <span v-else-if="isTcStarting">正在启动陶瓦核心…</span>
          <span v-else-if="tcState === 'host-ok'">房间已就绪</span>
          <span v-else-if="tcState === 'host-starting'">正在建立 P2P 组网…</span>
          <span v-else-if="tcState === 'host-scanning'">等待游戏开放局域网…</span>
          <span v-else-if="tcState === 'guest-ok'">已连入好友房间</span>
          <span v-else>正在连接好友房间…</span>
        </div>
        <div v-if="tcState === 'host-ok' && tc?.room" class="home-coop-banner-sub mono" :title="tc.room">{{ tc.room }}</div>
        <div v-else-if="tcState === 'guest-ok' && tc?.guestUrl" class="home-coop-banner-sub mono" :title="tc.guestUrl">{{ tc.guestUrl }}</div>
        <div v-else-if="tcState === 'host-scanning'" class="home-coop-banner-sub">进存档后点「对局域网开放」</div>
      </div>
      <div class="home-coop-banner-actions">
        <button v-if="tcState === 'host-ok' && tc?.room" type="button" class="secondary home-coop-mini-btn"
          data-action="copy" :data-text="tc.room">复制</button>
        <button v-else-if="tcState === 'guest-ok' && tc?.guestUrl" type="button" class="primary home-coop-mini-btn"
          data-action="terracotta-join-game" :data-address="tc.guestUrl"
          :disabled="!selectedInstance || selectedInstance.running || launching">进服</button>
        <button v-else-if="tcState === 'host-scanning' && selectedInstance && !selectedInstance.running" type="button"
          class="secondary home-coop-mini-btn" data-action="launch" :disabled="launching">启动</button>
        <button v-if="!isTcDownloading" type="button" class="ghost home-server-icon-button home-coop-stop-x"
          aria-label="停止联机" title="停止联机" :disabled="tcBusy" @click="stopTc">
          <PxIcon name="close" />
        </button>
      </div>
    </div>

    <template v-if="homeTab === 'servers'">
      <p v-if="error" class="small notice-error" role="alert">{{ error }}</p>
      <div v-else-if="loading && !groups.length" class="home-servers-loading"><PixelLoader small label="正在读取服务器" /></div>
      <p v-else-if="!visibleGroups.length" class="small muted home-servers-empty">还没有保存的服务器。</p>
      <div v-else class="home-servers-list">
        <section v-for="group in visibleGroups" :key="group.id" class="home-server-group">
          <h3 :title="group.version ? group.name + ' · ' + group.version : group.name">
            <span class="home-server-group-name">{{ group.name }}</span>
            <span v-if="group.version" class="home-server-version">{{ group.version }}</span>
          </h3>
          <p v-if="group.error" class="small notice-error">{{ group.error }}</p>
          <ul v-else>
            <li v-for="server in group.servers" :key="server.index + ':' + server.address" class="home-server-row">
              <span class="home-server-art" aria-hidden="true"><img v-if="serverIcon(server)" :src="serverIcon(server)" alt=""></span>
              <div class="home-server-info">
                <strong class="home-server-name" :title="serverName(server)">{{ serverName(server) }}</strong>
                <ServerOnlineStatus :status="statuses.get(statusKey(server.address))" :missing-address="!server.address.trim()" />
              </div>
              <div class="home-server-controls">
                <button type="button" class="ghost home-server-icon-button home-server-more-btn" :aria-label="'管理 ' + serverName(server)" title="管理服务器"
                  :disabled="group.locked || launching" @click="edit(group, server)">
                  <PxIcon name="more" />
                </button>
                <button type="button" class="secondary home-server-join" data-action="join-server" :data-id="group.id"
                  :data-address="server.address" :aria-label="'用 ' + group.name + ' 加入 ' + serverName(server)"
                  :disabled="group.locked || launching || !server.address.trim()">加入</button>
              </div>
            </li>
          </ul>
        </section>
      </div>
      <button type="button" class="home-side-footer-link" data-route="public-servers">
        <span>浏览公开服务器</span>
        <PxIcon name="arrowRight" />
      </button>
    </template>

    <div v-else class="home-coop-panel">
      <div v-if="!isTcHostActive && !isTcGuestActive" class="home-coop-box">
        <div class="home-coop-box-head">
          <strong>陶瓦跨网开房</strong>
          <span class="home-coop-compat mono">HMCL · PCL2 互通</span>
        </div>
        <button type="button" class="primary home-coop-full-btn" :disabled="tcBusy || isTcDownloading" @click="startTcHost">
          <PixelLoader v-if="isTcDownloading" small :label="'下载核心 ' + (tc?.downloadProgress ?? 0) + '%'" />
          <PixelLoader v-else-if="tcBusy" small label="启动中" />
          <span v-else>一键创建联机房间</span>
        </button>
      </div>

      <form v-if="!isTcHostActive && !isTcGuestActive" class="home-coop-box" @submit.prevent="joinTcGuest">
        <strong class="home-coop-box-label">粘贴联机码加入</strong>
        <div class="home-coop-guest-row">
          <input v-model="tcCode" class="mono home-coop-input" placeholder="U/XXXX-XXXX-XXXX-XXXX"
            :disabled="tcBusy || isTcDownloading" />
          <button type="submit" class="secondary home-coop-join-btn" :disabled="tcBusy || isTcDownloading">加入</button>
        </div>
      </form>

      <div v-if="isTcHostActive" class="home-coop-box">
        <p class="small muted home-coop-hint">
          {{ tcState === 'host-ok' ? '把上方联机码发给好友即可进服，不限对方启动器。' : '请在单人世界按 ESC → 点击「对局域网开放」，检测后自动生成联机码。' }}
        </p>
        <div v-if="tc?.profiles?.length" class="home-coop-members">
          <span v-for="p in tc.profiles" :key="p.name" class="tc-member-chip">{{ p.name }}</span>
        </div>
        <div class="home-coop-row-actions">
          <button type="button" class="secondary home-coop-flex-btn" data-action="launch"
            :disabled="!selectedInstance || selectedInstance.running || launching">
            {{ selectedInstance?.running ? '游戏运行中' : '启动当前实例' }}
          </button>
          <button type="button" class="ghost danger" :disabled="tcBusy" @click="stopTc">关闭房间</button>
        </div>
      </div>

      <div v-if="isTcGuestActive" class="home-coop-box">
        <p class="small muted home-coop-hint">
          {{ tcState === 'guest-ok' ? 'P2P 隧道已就绪，可直接启动直连或在游戏多人列表加入。' : '正在通过 EasyTier P2P 寻找并连接房主…' }}
        </p>
        <div v-if="tc?.profiles?.length" class="home-coop-members">
          <span v-for="p in tc.profiles" :key="p.name" class="tc-member-chip">{{ p.name }}</span>
        </div>
        <div class="home-coop-row-actions">
          <button v-if="tcState === 'guest-ok' && tc?.guestUrl" type="button" class="primary home-coop-flex-btn"
            data-action="terracotta-join-game" :data-address="tc.guestUrl"
            :disabled="!selectedInstance || selectedInstance.running || launching">
            {{ selectedInstance?.running ? '游戏运行中' : '一键启动并进服' }}
          </button>
          <button type="button" class="ghost danger" :disabled="tcBusy" @click="stopTc">
            {{ tcState === 'guest-ok' ? '断开联机' : '取消连接' }}
          </button>
        </div>
      </div>

      <p v-if="tcError || tc?.error" class="small notice-error" role="alert">{{ tcError || tc?.error }}</p>

      <button type="button" class="home-side-footer-link" data-route="settings-multiplayer">
        <span>局域网直连与详细设置</span>
        <PxIcon name="arrowRight" />
      </button>
    </div>
    <Teleport to="body">
      <dialog ref="dialog" aria-labelledby="home-server-dialog-title" @cancel="saving && $event.preventDefault()">
        <template v-if="editing">
          <div class="dialog-deck-bar">
            <span class="dialog-deck-tag">SERVER · CONFIG</span>
            <button type="button" class="ghost dialog-deck-close" :disabled="saving" aria-label="关闭" @click="dialog?.close()">×</button>
          </div>
          <div class="dialog-deck-body">
            <form class="stack" @submit.prevent="save(editing.index === undefined ? 'add' : 'edit')">
              <h2 id="home-server-dialog-title" class="dialog-deck-title">{{ editing.index === undefined ? '添加服务器' : '管理服务器' }}</h2>
              <div class="dialog-deck-group">
                <label v-if="editing.index === undefined" class="field">所属实例
                  <select :value="editing.id" required @change="setEditingInstance">
                    <option v-for="group in choices" :key="group.id" :value="group.id">{{ group.name }} · {{ group.version }}</option>
                  </select>
                </label>
                <p v-else class="small muted">{{ editingGroup?.name }} · {{ editingGroup?.version }}</p>
                <label class="field">服务器地址
                  <input v-model="editing.address" maxlength="300" required autofocus
                    placeholder="例如 play.molean.com 或 192.168.1.10:25565" @input="scheduleProbe">
                </label>
                <div v-if="probing || probed" class="server-probe-preview" role="status">
                  <template v-if="probing">
                    <PixelLoader small label="正在自动拉取服务器名称与图标" />
                  </template>
                  <template v-else-if="probed">
                    <span class="home-server-art" aria-hidden="true"><img v-if="probed.icon" :src="probed.icon" alt=""></span>
                    <div class="server-probe-meta">
                      <strong>{{ probed.name || editing.address.trim() }}</strong>
                      <span class="muted small">ONLINE · {{ probed.online }}{{ probed.max !== null ? ' / ' + probed.max : '' }}</span>
                    </div>
                  </template>
                </div>
                <label class="field">服务器名称（选填）
                  <input v-model="editing.name" maxlength="60" :required="editing.index !== undefined"
                    placeholder="留空将自动拉取服务器名称" @input="onNameInput">
                </label>
                <label class="field">服务器资源包
                  <select v-model="editing.resources">
                    <option value="ask">询问是否下载</option>
                    <option value="always">始终下载</option>
                    <option value="never">从不下载</option>
                  </select>
                </label>
              </div>
              <p v-if="editorError" class="small notice-error" role="alert">{{ editorError }}</p>
              <div v-if="editing.index !== undefined" class="row wrap">
                <button type="button" class="ghost" :disabled="saving || editingGroup?.locked || editing.index === 0" @click="save('move', -1)">上移</button>
                <button type="button" class="ghost" :disabled="saving || editingGroup?.locked || editing.index >= (editingGroup?.servers.length ?? 0) - 1"
                  @click="save('move', 1)">下移</button>
                <button type="button" class="ghost danger" :disabled="saving || editingGroup?.locked"
                  @click="removing ? save('remove') : removing = true">{{ removing ? '确认删除' : '删除' }}</button>
              </div>
              <div class="row dialog-actions">
                <button type="button" class="secondary" :disabled="saving" @click="dialog?.close()">取消</button>
                <button type="submit" class="primary" :disabled="saving || launching || editingGroup?.locked">保存</button>
              </div>
            </form>
          </div>
        </template>
      </dialog>
    </Teleport>
  </aside>
  </div>
</template>
