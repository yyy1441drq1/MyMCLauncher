import { brandLogo, iconPack, type IconName, type IconSpec } from './icons'
import { h } from 'vue'
import type { VNodeChild } from 'vue'
import HomeServers from './HomeServers.vue'
import HomeDiscover from './HomeDiscover.vue'
import KeybindsView from './KeybindsView.vue'
import NewsFeed from './NewsFeed.vue'
import InstalledMods from './InstalledMods.vue'
import type {
  Account,
  CatalogueDrawerState,
  CatalogueEntry,
  GameManifest,
  GameVersion,
  Instance,
  InstalledFile,
  PackPreview,
  LauncherState,
  LaunchSettings,
  ResourceMetrics,
  ResourceProject,
  ResourceType,
  ResourceVersion,
  VersionFilter,
  VersionType,
} from './launcher-types'

import {
  catalogueSourceNames,
  catalogueTabs,
  currentFileType,
  nextCatalogueSources,
  state,
  ui,
  visibleSelectedId,
} from './launcher-state'

const loaderNames = {
  vanilla: '原版',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  optifine: 'OptiFine',
  quilt: 'Quilt',
} as const
const accountNames = { offline: '离线账号', microsoft: 'Microsoft 正版', third: '第三方认证' }
const typeNames = { release: '正式版', snapshot: '快照', old_beta: '远古版', old_alpha: '远古版' }
const resourceNames = { mod: 'Mod', modpack: '整合包', datapack: '数据包', resourcepack: '资源包', shader: '光影包' }
const instanceTabs = [
  ['overview', '概览'],
  ['config', '设置'],
  ['mods', 'Mod 管理'],
  ['resources', '资源包'],
  ['shaders', '光影'],
  ['export', '导出'],
]
const settingTabs = [
  ['launch', '启动'],
  ['dirs', '游戏目录'],
  ['keys', '按键'],
  ['personal', '个性化'],
  ['multiplayer', '联机'],
  ['tools', '工具箱'],
  ['other', '其他'],
  ['about', '关于'],
]

type Options = ReadonlyArray<ReadonlyArray<string | number>>
type Attributes = Record<string, string | number | boolean | null | undefined>
const text = (value: unknown = '') => String(value ?? '')
const attr = (values: Attributes = {}) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== false && value != null))
const btn = (title: string, action: string | null, values: Attributes = {}, style = 'secondary') => (
  <button type="button" class={style} {...attr({ 'data-action': action, ...values })}>
    {text(title)}
  </button>
)
const routeButton = (title: string, route: string, style?: string) =>
  btn(title, null, { 'data-route': route }, style)
const pill = (label: string, active = false) => <span class={active ? 'pill active' : 'pill'}>{label}</span>
const textInput = (label: string, id: string, options: Attributes = {}) => (
  <label class="field" for={id}>
    <span>{text(label)}</span>
    <input id={id} {...attr(options)} />
  </label>
)
const searchBox = (
  input: VNodeChild,
  { submit = false, grow = false, label = '搜索' }: { submit?: boolean; grow?: boolean; label?: string } = {},
) => (
  <span class={grow ? 'search-box grow' : 'search-box'}>
    {input}
    <button
      type={submit ? 'submit' : 'button'}
      class={submit ? 'primary search-box-btn' : 'ghost search-box-btn'}
      aria-label={label}
      title={label}
      tabindex={submit ? undefined : -1}
      onClick={
        submit
          ? undefined
          : (event: MouseEvent) => {
              const prev = (event.currentTarget as HTMLElement | null)?.previousElementSibling
              if (prev instanceof HTMLInputElement) prev.focus()
            }
      }
    >
      {pxIcon('search')}
    </button>
  </span>
)
const select = (options: Options, value: unknown, props: Attributes = {}) => (
  <select {...attr(props)} value={String(value ?? '')}>
    {options.map(([id, name]) => (
      <option key={id} value={id} selected={String(id) === String(value)}>
        {text(name)}
      </option>
    ))}
  </select>
)
const field = (label: string, id: string, control: VNodeChild, note: VNodeChild = '') => (
  <div class="form-row">
    <label for={id}>
      <b>{text(label)}</b>
    </label>
    <div class="control">
      {control}
      {note ? <p class="small muted">{typeof note === 'string' ? text(note) : note}</p> : ''}
    </div>
  </div>
)
const infoField = (label: string, control: VNodeChild, note: VNodeChild = '') => (
  <div class="form-row">
    <label>
      <b>{text(label)}</b>
    </label>
    <div class="control">
      {control}
      {note ? <p class="small muted">{typeof note === 'string' ? text(note) : note}</p> : ''}
    </div>
  </div>
)
const pixelLoader = (label = '加载中', small = false) => (
  <span class={small ? 'pixel-loader is-sm' : 'pixel-loader'} role="status" aria-label={label}>
    <i aria-hidden="true" />
    <i aria-hidden="true" />
    <i aria-hidden="true" />
    <i aria-hidden="true" />
    <i aria-hidden="true" />
  </span>
)
const row = (title: string, meta: VNodeChild, action: VNodeChild, icon: VNodeChild = '') => (
  <div class="list-row">
    <div class="row grow">
      {icon}
      <div class="grow">
        <b class="summary">{text(title)}</b>
        {meta ? <div class="summary muted small">{meta}</div> : ''}
      </div>
    </div>
    {action ? <div class="row wrap">{action}</div> : ''}
  </div>
)
const empty = (title: string, detail = '', action: VNodeChild = '') => (
  <div class="empty">
    <h2>{text(title)}</h2>
    {detail ? <p>{text(detail)}</p> : ''}
    {action}
  </div>
)
function pxIcon(name: IconName, className?: string) {
  const spec: IconSpec = iconPack[name]
  const isSolid = spec.fill === 'currentColor'
  return (
    <svg
      class={className ? `px-icon ${className}` : 'px-icon'}
      viewBox={spec.viewBox || '0 0 24 24'}
      fill={isSolid ? 'currentColor' : 'none'}
      stroke={isSolid ? undefined : 'currentColor'}
      stroke-width={isSolid ? undefined : String(spec.strokeWidth ?? 2)}
      stroke-linecap={isSolid ? undefined : (spec.linecap ?? 'square')}
      stroke-linejoin={isSolid ? undefined : (spec.linejoin ?? 'miter')}
      aria-hidden="true"
    >
      {spec.paths?.map((d, idx) => (
        <path key={'p' + idx} d={d} />
      ))}
      {spec.rects?.map((r, idx) => (
        <rect
          key={'r' + idx}
          x={r.x}
          y={r.y}
          width={r.width}
          height={r.height}
          fill={r.fill || isSolid ? 'currentColor' : undefined}
          stroke={r.fill || isSolid ? 'none' : undefined}
        />
      ))}
    </svg>
  )
}
const backButton = (route: string) => (
  <button class="back-button" type="button" data-route={text(route)} aria-label="返回" title="返回">
    {pxIcon('back')}
  </button>
)
const heading = (name: string, back?: string | null, actions: VNodeChild = null) => (
  <div class="heading">
    {back && backButton(back)}
    <h1>{name}</h1>
    {actions}
  </div>
)
const pageTab = (name: string, route: string, active: boolean, icon?: VNodeChild) => (
  <button key={route} type="button" class="tab" data-route={route} aria-current={active ? 'page' : undefined}>
    {icon}<span>{name}</span>
  </button>
)
const tabs = (options: string[][], prefix: string, current: string) => (
  <nav class="tabs subpage-menu" aria-label="页面选项">
    {options.map(([id, name]) => pageTab(name, prefix + id, id === current))}
  </nav>
)
const subpage = (title: VNodeChild, menu: VNodeChild, content: VNodeChild) => (
  <div class="subpage">
    {title}
    {menu}
    <div class="subpage-content">{content}</div>
  </div>
)
const downloadDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
export const catalogueDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const compactNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const fullNumber = new Intl.NumberFormat('zh-CN')
const versionCollator = new Intl.Collator('en', { numeric: true })
const bytes = (value: number) =>
  value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`
const dirNote = (item: Instance) =>
  item.external
    ? `${item.dirLabel || '导入目录'} · ${item.isolation === false ? '共用根目录' : '版本隔离'}`
    : item.isolation === false ? '共享目录' : '独立目录'
const instanceMeta = (item: Instance) =>
  [item.version, loaderNames[item.loader], item.javaMajor && 'Java ' + item.javaMajor]
    .filter(Boolean)
    .join(' · ')
const instanceOptions = () => state.instances.map((item) => [item.id, item.name + ' · ' + item.version])
const account = () => state.accounts.find((item) => item.id === state.account)
const selected = () => state.instances.find((item) => item.id === visibleSelectedId())
const currentInstance = () => state.instances.find((item) => item.id === ui.instance)

function heroTitle(title: string, instance = false) {
  return (
    <h1
      class={instance ? 'hero-instance-name' : undefined}
      {...attr({
        title: instance ? title : null,
      })}
    >
      {text(title)}
    </h1>
  )
}

function playtimeText(item: Instance) {
  const active = item.playStartedAt ? Math.max(0, Date.now() - item.playStartedAt) : 0
  const seconds = Math.floor(((item.playtimeMs || 0) + active) / 1000)
  if (seconds <= 0) return '0 分钟'
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
}

function playStats(item: Instance) {
  const name = account()?.name
  const played = new Date(item.playStartedAt || item.played || NaN)
  const hasPlayed = Number.isFinite(played.getTime())
  const minutes = Math.floor(Math.max(0, Date.now() - played.getTime()) / 60000)
  const since =
    minutes >= 1440
      ? `${Math.floor(minutes / 1440)} 天前`
      : minutes >= 60
        ? `${Math.floor(minutes / 60)} 小时前`
        : minutes
          ? `${minutes} 分钟前`
          : '刚刚'
  const lastPlayed = item.playStartedAt ? '正在游玩' : hasPlayed ? '上次游玩 ' + since : '尚未游玩'
  return (
    <p class="hero-play-stats">
      <span>欢迎回来{name ? '，' + text(name) : ''}</span>
      <span {...attr({ title: hasPlayed ? downloadDate.format(played) : null })}>{lastPlayed}</span>
    </p>
  )
}

function packUpdateButton(item: Instance, hero = false) {
  if (!item.packUpdate) return null
  return (
    <button type="button" class={'secondary pack-version-update' + (hero ? ' hero-instance-settings' : '')}
      data-action="change-pack-version" data-id={item.id} aria-label={'查看 ' + item.name + ' 的更新'}
      title={'更新到 ' + item.packUpdate.number}>
      {pxIcon('refresh')}
    </button>
  )
}

function localDateKey(d: Date) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function playHeatmap() {
  const daily = state.dailyPlaytime || {}
  const now = new Date()
  const activeMs = state.instances.reduce(
    (sum, inst) => sum + (inst.playStartedAt ? Math.max(0, Date.now() - inst.playStartedAt) : 0),
    0,
  )
  const cells: number[] = []
  let weekMs = 0
  for (let offset = 29; offset >= 0; offset--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
    const key = localDateKey(d)
    const ms = (daily[key] || 0) + (offset === 0 ? activeMs : 0)
    if (offset < 7) weekMs += ms
    const mins = ms / 60000
    cells.push(mins <= 0 ? 0 : mins < 30 ? 1 : mins < 120 ? 2 : 3)
  }
  const weekMins = Math.floor(weekMs / 60000)
  const weekText =
    weekMins <= 0
      ? '0h'
      : weekMins < 60
        ? `${weekMins}m`
        : `${(weekMs / 3600000).toFixed(1)}h`
  return (
    <div class="pz-pixel-heatmap" title="过去 30 天游玩热力图">
      <div class="pz-hm-grid" aria-hidden="true">
        {cells.map((lv, idx) => (
          <i key={idx} class={lv ? `pz-hm-cell l${lv}` : 'pz-hm-cell'} />
        ))}
      </div>
      <span class="pz-hm-copy tabnums">
        本周 <strong id="hero-week-playtime">{weekText}</strong>
      </span>
    </div>
  )
}

function viewCompactAccountBar() {
  const active = account()
  const isOffline = active?.type === 'offline'
  const totalCount = state.accounts.length
  const subLabel = active
    ? isOffline
      ? `离线玩家${totalCount > 1 ? ` · 共 ${totalCount} 个账号` : ''}`
      : `Microsoft 正版${totalCount > 1 ? ` · 共 ${totalCount} 个账号` : ''}`
    : '登录正版或启用离线账号'
  return (
    <div class="pz-side-top-bar">
      {active ? (
        <>
          <div class="pz-acc-identity">
            {accountAvatar(active)}
            <div class="pz-acc-compact-copy">
              <div class="pz-acc-top-line">
                <strong class="pz-acc-compact-name ellipsis" title={text(active.name)}>
                  {text(active.name)}
                </strong>
                <span class={isOffline ? 'pz-acc-compact-badge is-offline' : 'pz-acc-compact-badge'}>
                  {isOffline ? '离线' : '正版'}
                </span>
              </div>
              <span class="pz-acc-compact-sub ellipsis">{subLabel}</span>
            </div>
          </div>
          <button
            type="button"
            class="ghost pz-inline-nav-btn is-right"
            data-action="open-home-account"
            aria-label="切换或管理账号"
            title="切换或管理账号"
          >
            <span>切换</span>
            {pxIcon('chevronRight')}
          </button>
        </>
      ) : (
        <>
          <div class="pz-acc-compact-copy">
            <strong class="pz-acc-compact-name muted">未登录账号</strong>
            <span class="pz-acc-compact-sub ellipsis">{subLabel}</span>
          </div>
          <button
            type="button"
            class="ghost pz-inline-nav-btn is-right"
            data-action="open-home-account"
            aria-label="登录账号"
          >
            <span>登录</span>
            {pxIcon('chevronRight')}
          </button>
        </>
      )}
    </div>
  )
}

function viewHomeAccountDrawer() {
  const active = account()
  const pending = microsoftPending()
  const adding = !active || ui.addingAccount || pending
  const mode = adding ? 'microsoft' : active?.type || 'microsoft'
  const msAccounts = state.accounts.filter((item) => item.type === 'microsoft')
  const offlineAccounts = state.accounts.filter((item) => item.type === 'offline')
  return (
    <div class="pz-side-acc-layer" aria-hidden={!ui.homeAccountOpen}>
      <div class="pz-side-top-bar">
        <button
          type="button"
          class="ghost pz-inline-nav-btn is-left pz-acc-back-btn"
          data-action="close-home-account"
          aria-label="返回服务器列表"
        >
          {pxIcon('chevronLeft')}
          <span>返回</span>
        </button>
        <span class="pz-side-acc-title">切换账号</span>
      </div>

      <div class="account-line-tabs pz-acc-seg-full" data-mode={mode} role="group" aria-label="账号类型">
        {[
          ['microsoft', 'Microsoft 正版'],
          ['offline', '离线模式'],
        ].map(([id, label]) => (
          <button
            key={id}
            type="button"
            class={id === mode ? 'account-line-tab is-active' : 'account-line-tab'}
            data-action="account-mode"
            data-id={id}
            aria-pressed={id === mode}
            disabled={pending}
          >
            {label}
          </button>
        ))}
      </div>

      {adding ? (
        <div class="pz-acc-drawer-body">
          {!pending && !state.login?.error ? (
            <p class="pz-acc-guide">使用 Microsoft 账号登录以同步正版皮肤并进入正版服务器：</p>
          ) : null}
          {microsoftCard()}
          {active && !pending ? (
            <button type="button" class="ghost pz-acc-cancel-link" data-action="cancel-add-account">
              返回账号列表
            </button>
          ) : null}
        </div>
      ) : mode === 'microsoft' ? (
        <>
          <p class="pz-acc-guide">点击下方已登录账号即可切换并返回主页：</p>
          <div class="pz-acc-list">
            {msAccounts.map((item) => {
              const current = item.id === active?.id
              return (
                <button
                  key={item.id}
                  type="button"
                  class={current ? 'pz-acc-item is-cur' : 'pz-acc-item'}
                  data-action="use-account"
                  data-id={text(item.id)}
                  data-close="1"
                  aria-pressed={current}
                >
                  {accountAvatar(item)}
                  <div class="pz-acc-item-copy">
                    <strong class="ellipsis" title={text(item.name)}>{text(item.name)}</strong>
                    <span>Microsoft 正版</span>
                  </div>
                  {current ? <span class="pz-acc-compact-badge">当前</span> : null}
                </button>
              )
            })}
          </div>
          <div class="pz-acc-foot">
            <button
              type="button"
              class="secondary pz-acc-foot-main"
              data-action="add-account"
              disabled={pending}
            >
              {pxIcon('plus')}
              <span>添加正版账号</span>
            </button>
            <button type="button" class="ghost pz-acc-foot-ghost" data-action="manage-accounts">
              管理
            </button>
          </div>
        </>
      ) : (
        <>
          <p class="pz-acc-guide">本地离线模式无需联网验证，输入玩家名后自动保存：</p>
          <div class="pz-acc-drawer-body">
            <label class="pz-acc-field-lbl" for="home-offline-name">离线玩家名</label>
            <input
              class="offline-name pz-acc-off-input"
              id="home-offline-name"
              data-player-name={text(active?.id)}
              aria-label="离线玩家名"
              title="编辑离线玩家名，按 Enter 保存"
              placeholder="输入 3–16 位玩家名..."
              value={text(active?.name)}
              maxlength="16"
              autocomplete="off"
              spellcheck="false"
            />
            <div class="pz-acc-list">
              {offlineAccounts.map((item) => {
                const current = item.id === active?.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    class={current ? 'pz-acc-item account-choice is-cur' : 'pz-acc-item account-choice'}
                    data-action="use-account"
                    data-id={text(item.id)}
                    data-close="1"
                    aria-pressed={current}
                  >
                    {accountAvatar(item)}
                    <div class="pz-acc-item-copy">
                      <strong class="ellipsis" data-account-name="" title={text(item.name)}>{text(item.name)}</strong>
                      <span>离线角色 · 本地模式</span>
                    </div>
                    {current ? <span class="pz-acc-compact-badge is-offline">当前</span> : null}
                  </button>
                )
              })}
            </div>
          </div>
          <div class="pz-acc-foot">
            <button type="button" class="secondary pz-acc-foot-main" data-action="close-home-account">
              完成并返回
            </button>
            <button type="button" class="ghost pz-acc-foot-ghost" data-action="manage-accounts">
              管理
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function viewHome(
  openModpack: (project: ResourceProject) => void,
  setHomeExplore: (expanded: boolean) => void,
) {
  const item = selected()
  const installed = state.instances
  const selectedId = visibleSelectedId()
  const explore = ui.homeExplore
  const stats = item ? ui.homeStats[item.id] : undefined
  const memLabel = item
    ? item.memory
      ? `${item.memory} GB 内存`
      : state.settings.memoryMode === 'manual'
        ? `${state.settings.memory} GB 内存`
        : '自动内存'
    : ''
  const modLabel = stats ? `${stats.enabledMods} / ${stats.mods} 个 Mod 已启用` : ''

  return (
    <div class={explore ? 'home-page pz-home pz-home-stage is-explore' : 'home-page pz-home pz-home-stage'}>
      <div class="pz-stage-upper">
        <div class="pz-home-twin">
          <aside
            class={ui.homeAccountOpen ? 'card pz-side-card is-acc-open' : 'card pz-side-card'}
            aria-label="账号与服务器"
          >
            <div class="pz-side-normal" aria-hidden={ui.homeAccountOpen}>
              <div class="pz-side-account">
                {viewCompactAccountBar()}
              </div>
              <div class="pz-side-servers">
                <HomeServers instances={installed} selectedId={selectedId} launching={state.launching} />
              </div>
            </div>
            {viewHomeAccountDrawer()}
          </aside>

          <section class={'card hero pz-launch-card' + text(item ? ' hero-instance' : '')}>
            <div class="pz-launch-top">
              {installed.length ? (
                <nav class="home-instance-ticker pz-inline-ticker" aria-label="已安装游戏">
                  <div class="home-instances-list">
                    <div class="home-instances-track">
                      {installed.map((instance) => (
                        <button
                          key={instance.id}
                          type="button"
                          class="home-instance-option"
                          data-action="select"
                          data-id={instance.id}
                          aria-pressed={instance.id === selectedId}
                          aria-label={instance.name + (instance.packUpdate ? '，有更新' : '')}
                          title={instance.name + ' · ' + [instance.version, loaderNames[instance.loader]].filter(Boolean).join(' · ')}
                        >
                          <span class="ticker-art-wrap">
                            {instanceArt(instance)}
                            {instance.packUpdate ? <i class="ticker-upd-dot" aria-hidden="true" /> : null}
                          </span>
                          <span class="ticker-copy">
                            <strong class="ticker-name">{text(instance.name)}</strong>
                            {instance.packUpdate ? (
                              <span class="instance-update-mark" title={'更新到 ' + instance.packUpdate.number}>UPD</span>
                            ) : (
                              <i class="ticker-active-sq" aria-hidden="true" />
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </nav>
              ) : (
                <span class="muted small">尚未安装实例</span>
              )}

              <div class="pz-launch-top-right">
                {installed.length ? (
                  <div class="ticker-controls">
                    <button
                      type="button"
                      class="ticker-scroll-btn"
                      data-ticker-step="-220"
                      aria-label="向左滑动实例"
                      title="向左滑动"
                    >
                      {pxIcon('chevronLeft')}
                    </button>
                    <button
                      type="button"
                      class="ticker-scroll-btn"
                      data-ticker-step="220"
                      aria-label="向右滑动实例"
                      title="向右滑动"
                    >
                      {pxIcon('chevronRight')}
                    </button>
                    {routeButton('全部', 'instances', 'ticker-manage')}
                  </div>
                ) : null}
                {playHeatmap()}
              </div>
            </div>

            {item ? (
              <>
                <div class="pz-launch-hero">
                  <button
                    type="button"
                    class="hero-cover-button"
                    data-action="open-instance"
                    data-id={item.id}
                    data-section="config"
                    aria-label={'打开 ' + item.name + ' 的游戏设置'}
                    title="打开游戏设置"
                  >
                    {instanceArt(item, true)}
                  </button>
                  <div class="pz-launch-copy">
                    <div class="pz-hero-tags">
                      <span class="pz-tag">{text(item.version)}</span>
                      <span class="pz-tag">{text([loaderNames[item.loader], item.loaderVersion].filter(Boolean).join(' '))}</span>
                      {item.javaMajor ? <span class="pz-tag">Java {item.javaMajor}</span> : null}
                    </div>
                    {heroTitle(item.name, true)}
                    <p class="pz-launch-meta tabnums">
                      {stats ? (
                        <strong class="pz-stat-accent">{modLabel}</strong>
                      ) : (
                        pixelLoader('读取 Mod 中', true)
                      )}
                      <span> · 累计 </span>
                      <strong id="hero-playtime">{playtimeText(item)}</strong>
                      {memLabel ? <span> · {memLabel}</span> : null}
                    </p>
                  </div>
                </div>

                <div class="pz-launch-actions">
                  <div class="pz-launch-primary-group">
                    {item.running ? (
                      <button
                        type="button"
                        class="primary stop-game pz-launch-cta"
                        data-action="stop-game"
                        data-id={item.id}
                        disabled={item.stopping}
                      >
                        {item.stopping ? pixelLoader('正在结束', true) : '结束游戏'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        class="primary pz-launch-cta"
                        data-action="launch"
                        disabled={state.launching}
                      >
                        {state.launching ? pixelLoader('正在启动', true) : '启动游戏'}
                      </button>
                    )}
                    <button
                      type="button"
                      class="secondary hero-instance-settings pz-launch-gear"
                      data-action="open-instance"
                      data-id={item.id}
                      data-section="config"
                      aria-label="实例设置"
                      title="实例设置"
                    >
                      <svg
                        class="hero-settings-gear-svg"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.9"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path
                          class="hero-settings-gear-outline"
                          d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
                        />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                    {packUpdateButton(item, true)}
                  </div>

                  <div class="pz-launch-quick">
                    <button
                      type="button"
                      class="ghost pz-quick-link"
                      data-action="open-instance"
                      data-id={item.id}
                      data-section="mods"
                    >
                      {pxIcon('mod')}
                      <span>Mod</span>
                    </button>
                    <button
                      type="button"
                      class="ghost pz-quick-link"
                      data-action="folder"
                      data-id={item.id}
                      data-type="root"
                    >
                      {pxIcon('folder')}
                      <span>目录</span>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div class="pz-hero-empty">
                {heroTitle('Minecraft')}
                <p class="muted">安装 Minecraft Java 版后即可启动游戏，或直接拖入 .mrpack / .zip 整合包。</p>
                <div class="row wrap hero-actions">
                  {routeButton('安装 Minecraft', 'download-auto', 'primary')}
                  {routeButton('管理实例', 'instances', 'secondary')}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      <div class="pz-stage-lower">
        <HomeDiscover
          expanded={explore}
          currentInstanceName={item?.name}
          openProject={openModpack}
          onExpand={() => setHomeExplore(true)}
          onCollapse={() => setHomeExplore(false)}
        />
      </div>
    </div>
  )
}

function viewInstances() {
  const selectedId = visibleSelectedId()
  const list = state.instances.filter((item) =>
    (item.name + item.version + loaderNames[item.loader])
      .toLowerCase()
      .includes(ui.instanceQuery.toLowerCase()),
  )
  const group = (items: Instance[], title: string) =>
    items.length ? (
      <>
        <h2 class="group-title">{title}</h2>
        {items.map((item) => (
          <div key={item.id} class="list-row instance-row">
            <button
              type="button"
              class="instance-select"
              {...attr({
                'data-action': 'select',
                'data-id': item.id,
                'aria-pressed': String(item.id === selectedId),
                'aria-label': item.name,
              })}
            >
              <span class="row instance-content">
                {instanceArt(item)}
                <span class="grow">
                  <b class="summary">{text(item.name)}</b>
                  <span class="instance-row-meta summary muted small">{text(instanceMeta(item))}</span>
                </span>{' '}
                {item.external ? <span class="pill" title={item.directory}>{text(item.dirLabel || '导入目录')}</span> : ''}{' '}
                {item.id === selectedId ? <span class="pill active instance-current">当前</span> : ''}
              </span>
            </button>{' '}
            {btn(
              '设置',
              'open-instance',
              { 'data-id': item.id, 'aria-description': item.name },
              'secondary instance-settings',
            )}{' '}
            {packUpdateButton(item)}
          </div>
        ))}
      </>
    ) : (
      ''
    )
  return [
    heading(
      '版本选择',
      'home',
      <>
        {searchBox(
          <input
            aria-label="搜索实例"
            type="search"
            data-field="instanceQuery"
            placeholder="搜索实例"
            value={text(ui.instanceQuery)}
          />,
          { label: '搜索实例' },
        )}
        {btn('导入整合包', 'import-pack', {}, 'primary')}
      </>,
    ),
    <section class="card list" id="instance-list">
      {group(
        list.filter((i) => !i.external && i.loader !== 'vanilla'),
        '可安装 Mod 的版本',
      )}
      {group(
        list.filter((i) => !i.external && i.loader === 'vanilla'),
        '常规版本',
      )}
      {[...new Set(list.filter((i) => i.external).map((i) => i.dirLabel || '导入目录'))].map((label) =>
        group(
          list.filter((i) => i.external && (i.dirLabel || '导入目录') === label),
          label,
        ),
      )}
      {list.length
        ? ''
        : empty(
            state.instances.length ? '没有匹配的实例' : '还没有实例',
            '',
            routeButton('前往安装', 'download-auto', 'secondary'),
          )}
    </section>,
  ]
}

function javaPicker(instance?: Instance) {
  const selectedPath = (instance ? instance.java : state.settings.java) || ''
  const runtimes = ui.javaRuntimes || []
  const options = [
    ['', instance ? '跟随全局设置' : '自动选择兼容的 Java'],
    ...runtimes.map(({ location, version, managed }) => [
      location,
      `Java ${version}${managed ? '（启动器管理）' : ''} · ${location}`,
    ]),
  ]
  if (selectedPath && !runtimes.some(({ location }) => location === selectedPath))
    options.push([selectedPath, selectedPath])
  const id = instance ? 'instance-java' : 'global-java'
  const attrs = instance ? { 'data-instance-setting': 'java' } : { 'data-setting': 'java' }
  const disabled = !!instance?.running
  const commands = [
    btn('浏览', 'choose-java', { 'data-target': instance ? 'instance' : undefined, disabled }),
    btn('重新检测', 'refresh-java', { disabled: ui.javaStatus === '正在检测 Java…' }),
  ]
  return field(
    'Java 运行时',
    id,
    <div class="row wrap">
      {select(options, selectedPath, { id, ...attrs, class: 'grow', disabled })}
      {commands}
    </div>,
    ui.javaStatus === '正在检测 Java…'
      ? pixelLoader('正在检测 Java', true)
      : ui.javaStatus ||
        (instance?.javaMajor
          ? `此实例需要 Java ${instance.javaMajor}。`
          : '自动模式优先使用已安装的兼容运行时。'),
  )
}

function rangePct(value: number, min: number, max: number) {
  if (max <= min) return '0%'
  return `${Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100))}%`
}

function memorySlider(value: number, instance?: Instance) {
  const id = instance ? 'instance-memory' : 'memory'
  const min = instance ? 0 : 1
  const max = Math.max(ui.launchInfo?.limit || 16, value || 0)
  const props = instance
    ? { 'data-instance-setting': 'memory', disabled: !!instance.running }
    : { 'data-setting': 'memory' }
  return (
    <div class="row">
      <input
        {...attr({ id, ...props, type: 'range', min, max, value, style: `--range-pct:${rangePct(value, min, max)}` })}
      />
      <output for={id}>{value ? value + ' GB' : '跟随全局'}</output>
    </div>
  )
}

function viewInstance(page: string) {
  const item = currentInstance()
  if (!item) return viewInstances()
  return subpage(
    heading(item.name + ' · 版本设置', ui.instanceBack),
    tabs(instanceTabs, 'instance-', page),
    viewInstanceContent(page, item),
  )
}

function viewInstanceContent(page: string, item: Instance) {
  const folder = (title: string, type: string) => btn(title, 'folder', { 'data-type': type })
  const installingLoaderJob = state.jobs.find(
    (j) => j.key === 'repair/' + item.id && (j.status === 'queued' || j.status === 'running' || j.status === 'paused'),
  )
  const quickLoaderActions = (['fabric', 'neoforge', 'forge'] as const).map((ld, idx) => (
    <button
      key={ld}
      type="button"
      class={idx === 0 ? 'primary cd-mini-btn' : 'secondary cd-mini-btn'}
      data-action="install-instance-loader"
      data-id={item.id}
      data-loader={ld}
      disabled={item.running || Boolean(installingLoaderJob)}
    >
      安装 {loaderNames[ld]}
    </button>
  ))
  if (page === 'overview') {
    return (
      <section class="card narrow about-card">
        <h2>实例概览</h2>
        {row('游戏版本', item.version, pill(item.running ? '运行中' : '已安装', item.running))}{' '}
        {row(
          '模组加载器',
          installingLoaderJob
            ? `正在安装加载器…${installingLoaderJob.detail ? '（' + installingLoaderJob.detail + '）' : ''}`
            : [loaderNames[item.loader], item.loaderVersion].filter(Boolean).join(' '),
          item.loader === 'vanilla' ? quickLoaderActions : '',
        )}{' '}
        {item.pack && row('整合包版本', item.pack.release || item.pack.releaseId || '本地整合包', [
          item.pack.project && btn(item.packUpdate ? '查看更新' : '更换版本', 'change-pack-version'),
          item.packBackup && btn('恢复备份', 'restore-pack', {
            disabled: item.running || item.packRecoveryNeeded || item.isolation === false,
          }),
        ])}
        {item.packRecoveryNeeded && <p class="notice-error" role="alert">这个实例的更新恢复失败，请查看启动器日志。</p>}
        {row('游戏目录', item.directory, folder('打开目录', 'root'))}{' '}
        {row('快捷方式', '', [
          [folder('存档', 'saves'), folder('Mods', 'mod')],
          folder('截图', 'screenshots'),
        ])}{' '}
        {row('实例维护', '', [
          [btn('重命名', 'rename'),
            btn('修复依赖', 'repair', { disabled: item.running })],
          btn('删除版本', 'delete-instance', { disabled: item.running }, 'ghost danger'),
        ])}
      </section>
    )
  }
  if (page === 'config') {
    return (
      <section class="card narrow">
        <h2>启动配置</h2>
        {' '}
        {javaPicker(item)} {field('分配内存', 'instance-memory', memorySlider(item.memory || 0, item))}{' '}
        {field(
          '版本隔离',
          'instance-isolation',
          <input
            id="instance-isolation"
            data-instance-setting="isolation"
            type="checkbox"
            checked={item.isolation}
            disabled={item.running}
          />,
          item.external
            ? '关闭后，游戏直接使用目录根部的存档和资源；开启则使用版本文件夹内的。'
            : '关闭后，游戏读取共享目录中的存档和资源。',
        )}{' '}
        {field(
          '启动时自动加入',
          'instance-join-server',
          <input id="instance-join-server" data-instance-setting="joinServer" value={text(item.joinServer)}
            placeholder="服务器地址，留空则正常启动" maxlength="300" disabled={item.running} />,
          '从服务器列表点击「加入」时，优先使用你选的地址。',
        )}{' '}
        {field(
          '额外 JVM 参数',
          'instance-jvm',
          <input
            id="instance-jvm"
            data-instance-setting="jvm"
            value={text(item.jvm)}
            placeholder="留空则跟随全局"
            maxlength="2000"
            disabled={item.running}
          />,
        )}{' '}
        {field(
          '额外游戏参数',
          'instance-game-args',
          <input
            id="instance-game-args"
            data-instance-setting="gameArgs"
            value={text(item.gameArgs)}
            placeholder="留空则跟随全局"
            maxlength="2000"
            disabled={item.running}
          />,
        )}{' '}
      </section>
    )
  }
  if (page === 'export') {
    return (
      <section class="card narrow section">
        <h2>导出实例</h2>
        <p class="muted">将配置、Mod、资源包和光影保存到可重新导入的 ZIP 文件。</p>
        <div class="row">
          <label for="include-saves">同时包含存档</label>
          <input type="checkbox" id="include-saves" />
        </div>
        <div class="row">
          {btn('导出 ZIP', 'export-pack', { disabled: item.running }, 'primary')}
        </div>
      </section>
    )
  }
  const type = currentFileType()
  if (!type) return null
  const name = resourceNames[type]
  return (
    <>
      {type === 'mod' && item.loader === 'vanilla' ? (
        <div class="instance-vanilla-banner">
          <div class="instance-vanilla-banner-copy">
            <strong>当前实例为原版（Minecraft {item.version}）</strong>
            <span class="muted small">
              {installingLoaderJob
                ? `正在安装模组加载器…${installingLoaderJob.detail ? '（' + installingLoaderJob.detail + '）' : ''}`
                : '直接在此为当前实例安装模组加载器（不会更改实例名称或存档）：'}
            </span>
          </div>
          <div class="instance-vanilla-banner-actions">
            {installingLoaderJob ? pixelLoader('正在安装模组加载器', true) : quickLoaderActions}
          </div>
        </div>
      ) : null}
      <div class="instance-files-toolbar">
        {searchBox(
          <input
            type="search"
            aria-label={'搜索已安装' + (type === 'mod' ? ' ' : '') + text(name)}
            data-field="fileQuery"
            value={text(ui.fileQuery)}
            placeholder={'搜索已安装' + (type === 'mod' ? ' ' : '') + text(name)}
          />,
          { grow: true, label: '搜索已安装' + (type === 'mod' ? ' ' : '') + text(name) },
        )}
        <div class="instance-files-actions">
          {folder('打开文件夹', type)}
          {btn('添加' + (type === 'mod' ? ' ' : '') + name, 'add-files', { 'data-type': type, disabled: item.running }, 'primary')}
        </div>
      </div>
      <InstalledMods
        key={item.id + ':' + type}
        instance={item.id}
        type={type as 'mod' | 'resourcepack' | 'shader'}
        files={ui.files}
        query={ui.fileQuery}
        status={ui.filesStatus}
        locked={!!item.running}
      />
    </>
  )
}

function accountRows(manage = true, mode?: Account['type']) {
  return state.accounts
    .filter((item) => !mode || item.type === mode)
    .map((item) => {
      const current = item.id === state.account
      const profile = (
        <>
          {accountAvatar(item)}
          <span class="grow account-details">
            <b class="summary" data-account-name="">
              {text(item.name)}
            </b>
            <span class="summary muted small">{text(accountNames[item.type])}</span>
          </span>
        </>
      )
      if (manage)
        return (
          <div class="list-row">
            <div class="row grow">{profile}</div>
            <div class="row wrap">
              {' '}
              {current ? pill('当前', true) : btn('切换', 'use-account', { 'data-id': item.id })}{' '}
              {btn('移除', 'delete-account', { 'data-id': item.id }, 'ghost danger')}
            </div>
          </div>
        )
      return (
        <button
          key={item.id}
          type="button"
          class="account-choice row"
          data-action="use-account"
          data-id={text(item.id)}
          aria-pressed={current}
        >
          {profile}{' '}
          {current ? <span class="account-active-badge" aria-hidden="true">当前</span> : ''}
        </button>
      )
    })
}

function accountAvatar(item?: Account) {
  const texture = item?.skin?.replace(
    /^http:\/\/textures\.minecraft\.net\//i,
    'https://textures.minecraft.net/',
  )
  const skin =
    item?.type === 'offline'
      ? 'steve.png'
      : /^https:\/\/textures\.minecraft\.net\/texture\/[a-z0-9]+$/i.test(texture || '')
        ? text(texture)
        : ''
  const fallback = item ? <span class="pixel-face" /> : '+'
  return (
    <span class="skin-face avatar" aria-hidden="true">
      <span class="skin-art">
        {fallback}{' '}
        {skin ? (
          <>
            <img src={skin} alt={''} />
            <img class="skin-hat" src={skin} alt={''} />
          </>
        ) : (
          ''
        )}
      </span>
    </span>
  )
}

function microsoftPending() {
  return ['starting', 'waiting', 'verifying', 'saving'].includes(state.login?.status ?? '')
}

function microsoftCard() {
  const login = state.login
  const status = login?.status
  const messages: Partial<Record<NonNullable<LauncherState['login']>['status'], string>> = {
    starting: '正在准备 Microsoft 授权…',
    verifying: '正在验证游戏账号…',
    saving: '正在保存账号…',
    cancelled: '本次授权已取消',
  }
  const actions = { 'data-id': login?.id }
  if (microsoftPending()) {
    return (
      <div class="stack" role="status">
        {status && messages[status] ? (
          <div>{pixelLoader(messages[status], true)}</div>
        ) : (
          <p class="muted">请在系统浏览器完成 Microsoft 授权。</p>
        )}{' '}
        {status !== 'saving' ? btn('取消授权', 'cancel-microsoft', actions, 'ghost') : ''}
      </div>
    )
  }
  return (
    <div class="stack">
      {' '}
      {status === 'failed' ? (
        <p class="notice-error" role="alert">
          {text(login?.error)}
        </p>
      ) : status === 'cancelled' ? (
        <p class="muted" role="status">
          {messages[status]}
        </p>
      ) : (
        ''
      )}{' '}
      {btn('Microsoft 登录', 'sign-in-microsoft', {}, 'primary')}
    </div>
  )
}

function viewAccounts() {
  return [
    heading('账号', 'home'),
    <section class="card narrow list">{state.accounts.length ? accountRows() : empty('暂无账号')}</section>,
  ]
}

function viewAccountPanel(inline = false) {
  const active = account()
  const adding = !active || ui.addingAccount
  const mode = adding ? 'microsoft' : active?.type
  const pending = microsoftPending()
  const modeAccounts = state.accounts.filter((item) => item.type === mode)
  const plusIcon = pxIcon('plus')
  return (
    <>
      {!inline ? (
        <button
          type="button"
          class="ghost account-close"
          data-action="close-accounts"
          aria-label="关闭账号卡片"
        >
          ×
        </button>
      ) : null}
      <div class="account-card-bar">
        <div class="account-line-tabs" data-mode={mode || 'microsoft'} role="group" aria-label="账号类型">
          {[
            ['microsoft', '正版'],
            ['offline', '离线'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              class={id === mode ? 'account-line-tab is-active' : 'account-line-tab'}
              data-action="account-mode"
              data-id={id}
              aria-pressed={id === mode}
              disabled={pending}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === 'microsoft' && active && !adding ? (
          <div class="account-bar-actions">
            {btn('管理', 'manage-accounts', {}, 'ghost account-bar-manage')}
            {modeAccounts.length <= 1 ? (
              <button
                type="button"
                class="ghost account-bar-plus"
                data-action="add-account"
                aria-label="添加账号"
                title="添加 Microsoft 账号"
                disabled={pending}
              >
                {plusIcon}
              </button>
            ) : (
              ''
            )}
          </div>
        ) : (
          ''
        )}
      </div>
      {adding ? (
        <section class="account-add">
          {!pending && !state.login?.error ? (
            <p class="muted small account-add-hint">使用 Microsoft 账号登录以同步正版皮肤并进入正版服务器。</p>
          ) : (
            ''
          )}
          {microsoftCard()}{' '}
          {active && !pending ? btn('返回当前账号', 'cancel-add-account', {}, 'ghost account-cancel-add') : ''}{' '}
        </section>
      ) : (
        <div class="account-hero">
          {accountAvatar(active)}
          <div class="account-hero-info">
            {mode === 'offline' ? (
              <>
                <input
                  class="offline-name"
                  id={inline ? 'home-offline-name' : 'offline-name'}
                  data-player-name={text(active?.id)}
                  aria-label="离线玩家名"
                  title="点击编辑离线玩家名，按 Enter 保存"
                  placeholder="输入离线玩家名"
                  value={text(active?.name)}
                  maxlength="16"
                  autocomplete="off"
                  spellcheck="false"
                />
                <div class="account-hero-meta">
                  <span class="account-type-pill is-offline">离线</span>
                </div>
              </>
            ) : (
              <>
                <b class="account-hero-name" title={text(active?.name)}>{text(active?.name)}</b>
                <div class="account-hero-meta">
                  <span class="account-type-pill">正版</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {!adding && mode === 'microsoft' && modeAccounts.length > 1 ? (
        <section class="account-avatar-dock" aria-label="快捷切换账号">
          <div class="account-dock-list">
            {modeAccounts.map((item) => {
              const current = item.id === active?.id
              return (
                <button
                  key={item.id}
                  type="button"
                  class={current ? 'account-dock-slot is-active' : 'account-dock-slot'}
                  data-action="use-account"
                  data-id={text(item.id)}
                  aria-pressed={current}
                  title={item.name + (current ? '（当前）' : ' · 点击切换')}
                >
                  {accountAvatar(item)}
                </button>
              )
            })}
            <button
              type="button"
              class="account-dock-add"
              data-action="add-account"
              aria-label="添加账号"
              title="添加 Microsoft 账号"
              disabled={pending}
            >
              {plusIcon}
            </button>
          </div>
          <span class="muted small account-dock-hint">点头像切号</span>
        </section>
      ) : (
        ''
      )}
    </>
  )
}

function packPreviewBody(previews: PackPreview[]) {
  const formats: Record<string, string> = {
    launcher: '启动器实例',
    modrinth: 'Modrinth',
    curseforge: 'CurseForge',
    hmcl: 'HMCL',
    manual: '游戏目录',
  }
  const multi = previews.filter((pack) => pack.id).length > 1
  return (
    <div class="pack-preview-list stack">
      {previews.map((pack) => {
        if (pack.error)
          return (
            <article class="pack-item">
              <b class="summary">{text(pack.label)}</b>
              <p class="small notice-error">{text(pack.error)}</p>
            </article>
          )
        const id = pack.id
        const meta = [
          formats[pack.format],
          pack.verified ? '已核实来源' : '本地文件',
          pack.release && '发行版 ' + pack.release,
          pack.version,
          [loaderNames[pack.loader], pack.loaderVersion].filter(Boolean).join(' '),
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <article class="pack-item stack" data-pack={text(id)}>
            <div class="row">
              {multi ? (
                <input
                  type="checkbox"
                  name={'use-' + text(id)}
                  checked
                  aria-label={text('导入 ' + pack.name)}
                />
              ) : (
                ''
              )}{' '}
              <div class="grow">
                <b class="summary">{text(pack.name)}</b>
                <p class="small muted">{text(meta)}</p>
              </div>
            </div>{' '}
            {pack.targets.length ? (
              <label class="field">
                导入方式
                {select(
                  [
                    ['new', '新建独立实例'],
                    ...pack.targets.map((item) => [item.id, '更新 ' + item.name + ' · ' + item.version]),
                  ],
                  'new',
                  { name: 'target-' + id, 'data-pack-target': id },
                )}
              </label>
            ) : (
              ''
            )}{' '}
            <div data-new-name="">
              {textInput('版本名称', 'pack-name-' + id, {
                name: 'name-' + id,
                value: pack.suggested,
                maxlength: 60,
              })}{' '}
              {pack.conflict ? <p class="small muted">已有同名实例，已建议一个新名称。</p> : ''}
            </div>
            <div data-update-review="" hidden>
              <p class="small muted" data-version-change="" />{' '}
              {pack.verified ? (
                ''
              ) : (
                <label class="row small">
                  <input type="checkbox" name={'verify-' + text(id)} />
                  来源未核实，我确认是此实例的新版整合包
                </label>
              )}
            </div>
            <p class="notice-error small" data-pack-error="" hidden />
          </article>
        )
      })}
    </div>
  )
}

const gameBlockIcon = (snapshot = false) =>
  <span class={snapshot ? 'game-block-icon command-block' : 'game-block-icon'} aria-hidden="true" />
const retroBlockIcon = () => (
  <svg viewBox="0 0 32 32" class="retro-block-svg" aria-hidden="true">
    <path d="M16 3 L28 9.5 L16 16 L4 9.5 Z" fill="#9ca3af" stroke="#374151" stroke-width="1.3" stroke-linejoin="round" />
    <path d="M4 9.5 L16 16 V29 L4 22.5 Z" fill="#6b7280" stroke="#374151" stroke-width="1.3" stroke-linejoin="round" />
    <path d="M28 9.5 L16 16 V29 L28 22.5 Z" fill="#4b5563" stroke="#374151" stroke-width="1.3" stroke-linejoin="round" />
    <path d="M10 9 L14 11 M18 8 L22 10 M13 12.5 L18 10.5" stroke="#d1d5db" stroke-width="1.4" stroke-linecap="square" />
    <path d="M7 15 L12 17.5 M8 20 L13 22.5 M19 19 L25 16 M20 24 L25 21.5" stroke="#374151" stroke-width="1.3" stroke-linecap="square" />
  </svg>
)
const versionIcon = (type: VersionType) =>
  type === 'release' ? gameBlockIcon(false) : type === 'snapshot' ? gameBlockIcon(true) : retroBlockIcon()
const loaderIconFiles: Partial<Record<keyof typeof loaderNames, { src: string; pixel?: boolean }>> = {
  fabric: { src: 'loaders/fabric.png', pixel: true },
  forge: { src: 'loaders/forge.png' },
  neoforge: { src: 'loaders/neoforge.png', pixel: true },
  optifine: { src: 'loaders/optifine.png', pixel: true },
  quilt: { src: 'loaders/quilt.png' },
}
function loaderIcon(loader: keyof typeof loaderNames) {
  if (loader === 'vanilla') return gameBlockIcon()
  const info = loaderIconFiles[loader]
  if (!info) return gameBlockIcon()
  return <img src={info.src} alt="" class={info.pixel ? 'loader-img is-pixel' : 'loader-img'} draggable={false} />
}
type MetricIconName =
  | 'version'
  | 'downloads'
  | 'updated'
  | 'source'
  | 'mod'
  | 'modpack'
  | 'datapack'
  | 'resourcepack'
  | 'shader'
  | 'crash'
  | 'clean'
  | 'backup'
  | 'log'
const catalogueCategories: Record<ResourceType, ReadonlyArray<[string, string]>> = {
  mod: [
    ['', '全部分类'],
    ['technology', '科技'],
    ['magic', '魔法'],
    ['adventure', '冒险'],
    ['optimization', '性能优化'],
    ['utility', '实用'],
    ['worldgen', '世界元素'],
    ['decoration', '装饰'],
    ['equipment', '装备'],
    ['mobs', '生物'],
    ['food', '食物'],
    ['storage', '仓储'],
    ['transportation', '运输'],
    ['game-mechanics', '机制'],
    ['library', '前置库'],
    ['social', '服务器'],
  ],
  modpack: [
    ['', '全部分类'],
    ['adventure', '冒险'],
    ['technology', '科技'],
    ['magic', '魔法'],
    ['quests', '任务'],
    ['challenging', '硬核'],
    ['combat', '战斗'],
    ['multiplayer', '多人'],
    ['lightweight', '轻量'],
    ['optimization', '性能优化'],
    ['kitchen-sink', '水槽包'],
  ],
  resourcepack: [
    ['', '全部分类'],
    ['vanilla-like', '原版风'],
    ['realistic', '写实风'],
    ['simplistic', '简洁风'],
    ['tweaks', '改良'],
    ['modded', '兼容 Mod'],
    ['fonts', '含字体'],
    ['gui', '含界面'],
    ['audio', '含音效'],
  ],
  shader: [
    ['', '全部分类'],
    ['realistic', '写实风'],
    ['fantasy', '幻想风'],
    ['vanilla-like', '原版风'],
    ['semi-realistic', '半写实'],
    ['cartoon', '卡通风'],
    ['colored-lighting', '彩色光照'],
    ['path-tracing', '光追'],
    ['pbr', 'PBR 材质'],
  ],
  datapack: [
    ['', '全部分类'],
    ['adventure', '冒险'],
    ['technology', '科技'],
    ['magic', '魔法'],
    ['worldgen', '世界元素'],
    ['utility', '实用'],
    ['library', '前置库'],
    ['food', '食物'],
    ['mobs', '生物'],
  ],
}
const cataloguePlaceholders: Record<ResourceType, string> = {
  mod: '搜索 Mod（支持中文名，如 机械动力、钠）',
  modpack: '搜索整合包（支持中文名，如 天空工厂）',
  datapack: '搜索数据包（支持中文名）',
  resourcepack: '搜索资源包（如 清新动画、Faithful）',
  shader: '搜索光影（如 互补光影、BSL）',
}
const categoryNames: Record<string, string> = {
  adventure: '冒险',
  challenging: '硬核',
  combat: '战斗',
  decoration: '装饰',
  equipment: '装备',
  exploration: '探索',
  fantasy: '幻想风',
  food: '食物',
  lightweight: '轻量',
  magic: '魔法',
  management: '管理',
  multiplayer: '多人',
  optimization: '性能优化',
  quests: '任务',
  technology: '科技',
  utility: '实用',
  worldgen: '世界元素',
  library: '前置库',
  mobs: '生物',
  storage: '仓储',
  transportation: '运输',
  social: '服务器',
  'game-mechanics': '机制',
  'kitchen-sink': '水槽包',
  'vanilla-like': '原版风',
  realistic: '写实风',
  'semi-realistic': '半写实',
  cartoon: '卡通风',
  simplistic: '简洁风',
  tweaks: '改良',
  modded: '兼容 Mod',
  'colored-lighting': '彩色光照',
  'path-tracing': '光追',
  pbr: 'PBR 材质',
}
export const catalogueLoaders: Record<string, string> = {
  ...loaderNames,
  iris: 'Iris',
  canvas: 'Canvas',
  liteloader: 'LiteLoader',
  rift: 'Rift',
}

function outlineIcon(name: MetricIconName) {
  return pxIcon(name)
}

function instanceArt(item: Instance, home = false) {
  const type = ui.manifest?.versions.find(({ id }) => id === item.version)?.type
  const fallback = item.pack ? outlineIcon('modpack') : gameBlockIcon(type === 'snapshot')
  return (
    <span
      class={'library-art' + text(home ? ' hero-cover' : '')}
      aria-hidden="true"
      {...attr({
        'data-art-id': item.id,
        'data-art-version': item.pack?.release || item.version,
      })}
    >
      {fallback}
    </span>
  )
}

function formattedTime(value: string | undefined, format: Intl.DateTimeFormat) {
  const date = new Date(value || NaN)
  return value && Number.isFinite(date.getTime()) ? (
    <time datetime={date.toISOString()}>{text(format.format(date))}</time>
  ) : (
    ''
  )
}

const versionFilterTabs: ReadonlyArray<[VersionFilter, string]> = [
  ['all', '全部'],
  ['release', '正式版'],
  ['snapshot', '预览版'],
  ['old', '远古版'],
]

function matchesVersionFilter(version: GameVersion, filter: VersionFilter) {
  if (filter === 'all') return true
  if (filter === 'release') return version.type === 'release'
  if (filter === 'snapshot') return version.type === 'snapshot'
  return version.type === 'old_beta' || version.type === 'old_alpha'
}

function versionTypeOrder(type: VersionType) {
  if (type === 'release') return 0
  if (type === 'snapshot') return 1
  if (type === 'old_beta') return 2
  return 3
}

function versionGroupName(version: GameVersion, pinned: boolean, searching: boolean) {
  if (!searching && ui.versionFilter === 'all' && pinned) return '最新版本'
  if (searching) {
    if (version.type === 'release') return '正式版'
    if (version.type === 'snapshot') return '预览 / 快照'
    if (version.type === 'old_beta') return 'Beta 远古测试版'
    return 'Alpha 远古早期版'
  }
  if (version.type === 'release') {
    const oneDot = /^1\.(\d+)/.exec(version.id)
    if (oneDot) return `1.${oneDot[1]} 系列`
    const yearSeries = /^(\d{2})\./.exec(version.id)
    if (yearSeries) return `${yearSeries[1]}.x 系列`
    return '正式版'
  }
  if (version.type === 'snapshot') {
    const year = new Date(version.releaseTime || NaN).getFullYear()
    return Number.isFinite(year) ? `${year} 预览 / 快照` : '预览 / 快照'
  }
  return version.type === 'old_beta' ? 'Beta 远古测试版' : 'Alpha 远古早期版'
}

function gameDownloadRow(version: GameVersion) {
  const { id, type, releaseTime } = version
  const latest = ui.manifest?.latest
  const isLatestRelease = id === latest?.release
  const isLatestSnapshot = id === latest?.snapshot
  const badgeText = isLatestRelease
    ? '最新正式'
    : isLatestSnapshot
      ? '最新预览'
      : type === 'release'
        ? '正式版'
        : type === 'snapshot'
          ? '预览版'
          : type === 'old_beta'
            ? 'Beta'
            : 'Alpha'
  const badgeClass = isLatestRelease
    ? 'version-badge is-latest'
    : isLatestSnapshot
      ? 'version-badge is-preview'
      : type === 'release'
        ? 'version-badge is-release'
        : type === 'snapshot'
          ? 'version-badge is-snapshot'
          : 'version-badge is-old'
  const time = formattedTime(releaseTime, downloadDate)
  return (
    <button
      key={id}
      type="button"
      class="row download-row"
      data-action="choose-version"
      data-id={text(id)}
      aria-pressed={id === ui.version}
    >
      <span class="download-thumb" aria-hidden="true">
        {versionIcon(type)}
      </span>
      <span class="download-copy">
        <span class="version-row-head">
          <strong class="download-title">{text(id)}</strong>
          <span class={badgeClass}>{badgeText}</span>
        </span>
        <span class="game-meta">{time || typeNames[type]}</span>
      </span>
    </button>
  )
}

function pickerVersions(filter: VersionFilter = ui.versionFilter) {
  const query = ui.versionQuery.trim().toLowerCase()
  if (!ui.manifest) return []
  const { latest, versions } = ui.manifest
  const filtered = versions.filter((v) => matchesVersionFilter(v, filter))
  if (query) {
    return filtered
      .filter((v) => v.id.toLowerCase().includes(query))
      .sort((a, b) => versionTypeOrder(a.type) - versionTypeOrder(b.type))
  }
  if (filter === 'all') {
    const pinned = [...new Set([latest.release, latest.snapshot])]
      .map((id) => filtered.find((version) => version.id === id))
      .filter((version): version is GameVersion => !!version)
    return [
      ...pinned,
      ...filtered
        .filter((v) => !pinned.includes(v))
        .sort((a, b) => versionTypeOrder(a.type) - versionTypeOrder(b.type)),
    ]
  }
  if (filter === 'old') {
    return [...filtered].sort((a, b) => versionTypeOrder(a.type) - versionTypeOrder(b.type))
  }
  return filtered
}

function autoName() {
  const mc = ui.version.trim()
  if (!mc) return ''
  let base = mc
  if (ui.loader !== 'vanilla') {
    const rawVer = (ui.loaderVersion || ui.loaderVersions?.[0]?.id || '').trim()
    const beforePlus = rawVer.split('+')[0].trim()
    if (ui.loader === 'fabric') {
      base = beforePlus ? `${mc}-Fabric ${beforePlus}` : `${mc}-Fabric`
    } else if (ui.loader === 'quilt') {
      base = beforePlus ? `${mc}-Quilt ${beforePlus}` : `${mc}-Quilt`
    } else if (ui.loader === 'neoforge') {
      const cleanNeo = beforePlus.replace(new RegExp('^' + mc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-'), '')
      base = cleanNeo ? `${mc}-NeoForge_${cleanNeo}` : `${mc}-NeoForge`
    } else if (ui.loader === 'forge') {
      const cleanForge = rawVer.replace(new RegExp('^' + mc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-'), '')
      base = cleanForge ? `${mc}-Forge_${cleanForge}` : `${mc}-Forge`
    } else if (ui.loader === 'optifine') {
      const cleanOf = rawVer
        .replace(new RegExp('^' + mc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[_\\s-]+'), '')
        .replace(/\s+/g, '_')
      base = cleanOf ? `${mc}-OptiFine_${cleanOf}` : `${mc}-OptiFine`
    } else {
      base = `${mc}-${loaderNames[ui.loader]}`
    }
  }
  const existing = new Set((state?.instances || []).map((item) => item.name.trim().toLowerCase()))
  if (!existing.has(base.toLowerCase())) return base
  for (let i = 2; i < 100; i++) {
    const cand = `${base} (${i})`
    if (!existing.has(cand.toLowerCase())) return cand
  }
  return base
}

function viewDownload(page: string) {
  return subpage(
    heading('下载'),
    <nav class="tabs subpage-menu" aria-label="下载分类">
      {pageTab('原版游戏', 'download-auto', page === 'auto', gameBlockIcon())}
      <div class="subpage-menu-group" role="group" aria-labelledby="community-resources-title">
        <span id="community-resources-title" class="subpage-menu-label">社区资源</span>
        {(Object.keys(resourceNames) as ResourceType[]).map((type) =>
          pageTab(resourceNames[type], 'download-' + type, page === type, outlineIcon(type))
        )}
      </div>
    </nav>,
    page === 'auto' ? viewVanillaInstall() : viewCatalogue(page as ResourceType),
  )
}

function viewVanillaInstall() {
  if (!ui.manifest)
    return (
      <section class="card">
        {ui.manifestError
          ? empty(ui.manifestError, '', btn('重新加载', 'refresh-manifest'))
          : <div class="empty">{pixelLoader('正在获取 Minecraft 版本')}</div>}
      </section>
    )
  const list = pickerVersions()
  const searching = !!ui.versionQuery.trim()
  const latestIds = new Set([ui.manifest.latest.release, ui.manifest.latest.snapshot])
  const allVersions = ui.manifest.versions
  const counts: Record<VersionFilter, number> = {
    all: allVersions.length,
    release: allVersions.filter((v) => v.type === 'release').length,
    snapshot: allVersions.filter((v) => v.type === 'snapshot').length,
    old: allVersions.filter((v) => v.type === 'old_beta' || v.type === 'old_alpha').length,
  }
  const visibleRows: VNodeChild[] = []
  let currentGroup = ''
  for (const version of list.slice(0, ui.versionLimit)) {
    const group = versionGroupName(version, latestIds.has(version.id), searching)
    if (group !== currentGroup) {
      currentGroup = group
      visibleRows.push(
        <div
          key={'group:' + group}
          class={group === '最新版本' ? 'version-group-head is-pinned' : 'version-group-head'}
          role="presentation"
        >
          <span class="version-group-dot" aria-hidden="true" />
          <span class="version-group-label">{group}</span>
        </div>,
      )
    }
    visibleRows.push(gameDownloadRow(version))
  }
  const allSearchCount = !list.length && searching && ui.versionFilter !== 'all' ? pickerVersions('all').length : 0
  return (
    <div class="two-col">
      <section class="card section">
        <h2>选择游戏版本</h2>
        <div class="field">
          {searchBox(
            <input
              data-field="versionQuery"
              aria-label="搜索游戏版本"
              type="search"
              value={text(ui.versionQuery)}
              placeholder="搜索版本号，如 1.21、26.3"
            />,
            { label: '搜索游戏版本' },
          )}
        </div>
        <div class="version-filter-tabs" role="tablist" aria-label="游戏版本分类">
          {versionFilterTabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              class="version-filter-tab"
              data-action="choose-version-filter"
              data-id={id}
              aria-selected={ui.versionFilter === id}
              aria-pressed={ui.versionFilter === id}
            >
              <span>{label}</span>
              <span class="version-filter-count">{counts[id]}</span>
            </button>
          ))}
        </div>
        <div class="version-picker" aria-label="Minecraft 版本列表">
          {visibleRows}{' '}
          {list.length > ui.versionLimit ? <div class="version-more" aria-hidden="true" /> : ''}
          {list.length
            ? ''
            : empty(
                '没有匹配的版本',
                allSearchCount ? `其他分类中有 ${allSearchCount} 个匹配结果` : '',
                allSearchCount ? btn('查看全部版本', 'choose-version-filter', { 'data-id': 'all' }) : '',
              )}
        </div>
      </section>
      <section class="card section">
        <form data-form="install" class="stack">
          {' '}
          {textInput('版本名称', 'install-name', {
            name: 'name',
            'data-field': 'installName',
            value: ui.installName ?? autoName(),
            maxlength: 60,
            required: true,
          })}{' '}
          <div class="field">
            <span id="loader-label">模组加载器</span>
            <div class="loader-grid" role="group" aria-labelledby="loader-label">
              {(Object.keys(loaderNames) as Array<keyof typeof loaderNames>).map((id) => (
                <button
                  key={id}
                  type="button"
                  class="loader-option"
                  data-action="choose-loader"
                  data-id={id}
                  aria-pressed={ui.loader === id}
                >
                  <span class="loader-option-icon" aria-hidden="true">
                    {loaderIcon(id)}
                  </span>
                  <strong class="loader-option-name">{loaderNames[id]}</strong>
                </button>
              ))}
            </div>
          </div>{' '}
          {ui.loader !== 'vanilla' ? (
            <div class="field">
              <label for="loader-version">加载器版本</label>
              {select(
                ui.loaderVersions?.length
                  ? ui.loaderVersions.map((option) => [
                      option.id,
                      option.id + (option.stable ? '' : ' · 预览'),
                    ])
                  : [
                      [
                        '',
                        ui.loaderError ||
                          (ui.loaderVersions
                            ? ui.loader === 'optifine'
                              ? '当前版本暂无兼容的 OptiFine'
                              : '没有兼容的版本'
                            : '正在查询加载器…'),
                      ],
                    ],
                ui.loaderVersion,
                { id: 'loader-version', 'data-field': 'loaderVersion', disabled: !ui.loaderVersions?.length },
              )}{' '}
              {ui.loaderError ? btn('重试', 'refresh-loaders') : ''}
              {ui.loader === 'optifine' ? (
                <div class="optifine-local-bar">
                  <div class="row wrap">
                    {btn(ui.optifine ? '更换本地 JAR' : '选择本地 JAR', 'choose-optifine')}
                    {ui.optifine ? btn('改用在线版本', 'clear-optifine', {}, 'ghost') : ''}
                    {btn('OptiFine 官网', 'external', { 'data-key': 'optifine' }, 'ghost')}
                  </div>
                  {ui.optifine ? (
                    <p class="muted small">已选本地安装包：{text(ui.optifine)}</p>
                  ) : !ui.loaderVersions?.length && ui.loaderVersions !== null ? (
                    <p class="muted small">该 Minecraft 版本暂未发布在线 OptiFine，可切换 1.21.4 / 1.20.4 等版本或选择本地 JAR。</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            ''
          )}{' '}
          <div class="row">
            <button
              type="submit"
              class="primary"
              disabled={
                !ui.version ||
                (ui.loader === 'optifine'
                  ? !ui.loaderVersion && !ui.optifine
                  : ui.loader !== 'vanilla' && !ui.loaderVersion)
              }
            >
              开始安装
            </button>
          </div>
          <p class="notice-error form-error" role="alert" hidden />
        </form>
      </section>
    </div>
  )
}

function metric(icon: MetricIconName, label: string, markup: VNodeChild) {
  return (
    <span
      class="download-metric"
      data-metric={icon}
      {...attr(icon === 'version' ? { 'aria-label': label } : { title: label })}
    >
      {outlineIcon(icon)}
      {markup}
    </span>
  )
}

function projectVersionSpecs(version: ResourceVersion) {
  const gamesText = version.games?.length ? version.games.slice(0, 3).join(' / ') : '—'
  const fullGames = version.games?.join(', ') || ''
  const downloadsText =
    version.downloads !== undefined && Number.isFinite(version.downloads)
      ? compactNumber.format(version.downloads)
      : '—'
  const fullDownloads =
    version.downloads !== undefined && Number.isFinite(version.downloads)
      ? `${fullNumber.format(version.downloads)} 次下载`
      : ''
  const dateObj = new Date(version.updated || NaN)
  const dateText = version.updated && Number.isFinite(dateObj.getTime()) ? catalogueDate.format(dateObj) : '—'
  const sourceText = version.source || '—'
  return (
    <div class="pd-spec-grid" aria-label="版本信息">
      <div class="pd-spec-cell" title={fullGames ? `支持版本：${fullGames}` : undefined}>
        <span class="pd-spec-label">支持版本</span>
        <strong class="pd-spec-value">{gamesText}</strong>
      </div>
      <div class="pd-spec-cell" title={fullDownloads || undefined}>
        <span class="pd-spec-label">下载次数</span>
        <strong class="pd-spec-value">{downloadsText}</strong>
      </div>
      <div class="pd-spec-cell">
        <span class="pd-spec-label">发布日期</span>
        <strong class="pd-spec-value">{dateText}</strong>
      </div>
      <div class="pd-spec-cell">
        <span class="pd-spec-label">来源平台</span>
        <strong class="pd-spec-value">{sourceText}</strong>
      </div>
    </div>
  )
}

function downloadMetrics({ games, downloads, updated, source }: ResourceMetrics, compatible = '') {
  return [
    compatible
      ? metric('version', '支持的游戏版本与加载器', <span>{compatible}</span>)
      : games?.length
        ? metric('version', '支持的游戏版本', <span>{games.slice(0, 3).join(' / ')}</span>)
        : null,
    downloads !== undefined && Number.isFinite(downloads)
      ? metric(
          'downloads',
          `${fullNumber.format(downloads)} 次下载`,
          <span aria-label={fullNumber.format(downloads) + ' 次下载'}>
            {compactNumber.format(downloads)}
          </span>,
        )
      : null,
    updated ? metric('updated', '更新日期', formattedTime(updated, catalogueDate)) : null,
    metric('source', '来源', <span>{text(source)}</span>),
  ]
}

function releaseFamilies(versions: string[]) {
  const families = versions.flatMap((version) => {
    const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version)
    if (!match) return []
    const [, major, minor] = match
    return (major === '1' && Number(minor) > 0) || Number(major) >= 25
      ? [major + '.' + minor]
      : []
  })
  return [...new Set(families)].sort((a, b) => versionCollator.compare(b, a))
}

function adjacentReleaseFamilies(newer: string, older: string, order: Map<string, number>) {
  if (order.size) {
    const index = order.get(newer)
    return index !== undefined && order.get(older) === index + 1
  }
  if (newer === '26.1' && older === '1.21') return true
  const [newerMajor, newerMinor] = newer.split('.').map(Number)
  const [olderMajor, olderMinor] = older.split('.').map(Number)
  return newerMajor === olderMajor && newerMinor === olderMinor + 1
}

function compatibilityVersions(games: string[], releaseOrder: Map<string, number>) {
  const families = releaseFamilies(games)
  if (!families.length) {
    const snapshot = /^(?:\d{2}w\d{2}[a-z]|\d+\.\d+(?:\.\d+)?-(?:pre|rc|snapshot)-?\d+)$/i
    return games.some((version) => snapshot.test(version)) ? '仅快照版本' : games.slice(0, 3).join(', ')
  }

  const legacy = (family: string) => versionCollator.compare(family, '1.10') < 0
  const legacyOnly = legacy(families[0])
  const ranges = []
  for (let i = 0; i < families.length; ) {
    const first = i
    const newest = families[i++]
    if (legacy(newest) && !legacyOnly) break
    let oldest = newest
    while (i < families.length && adjacentReleaseFamilies(oldest, families[i], releaseOrder)) {
      oldest = families[i++]
    }

    if (newest === oldest) {
      ranges.push(newest)
      continue
    }
    if (releaseOrder.get(newest) === 0) ranges.push(oldest + '+')
    else if (legacy(oldest)) ranges.push(newest + '-')
    else if (i - first === 2) ranges.push(newest, oldest)
    else ranges.push(newest + '~' + oldest)
    if (legacy(oldest)) break
  }
  return ranges.join(', ')
}

export const versionTypeLabels: Record<string, [string, string]> = {
  release: ['正式', 'is-release'],
  beta: ['测试', 'is-beta'],
  alpha: ['预览', 'is-alpha'],
}

export function effectiveResourceVersionType(item: ResourceVersion): 'release' | 'beta' | 'alpha' {
  const probe = `${item.number || ''} ${item.name || ''}`.toLowerCase()
  if (/(?:^|[-_.+\s])alpha(?:\d|[-_.+\s]|$)/.test(probe)) return 'alpha'
  if (/(?:^|[-_.+\s])(?:beta|rc|pre|snapshot|dev)(?:\d|[-_.+\s]|$)/.test(probe)) {
    return item.type === 'alpha' ? 'alpha' : 'beta'
  }
  return item.type === 'alpha' || item.type === 'beta' ? item.type : 'release'
}

export function displayResourceVersionName(item: ResourceVersion): string {
  const rawName = (item.name || '').trim().replace(/\.(?:jar|zip|mrpack)$/i, '')
  const rawNum = (item.number || '').trim().replace(/\.(?:jar|zip|mrpack)$/i, '')
  if (rawName && rawName !== rawNum && rawName.length <= 52 && !/^[0-9a-f]{16,}$/i.test(rawName)) {
    return rawName
  }
  return rawNum || rawName
}

const drawerLoaderIcons: Record<string, { src: string; pixel?: boolean }> = {
  fabric: { src: 'loaders/fabric.png', pixel: true },
  forge: { src: 'loaders/forge.png' },
  neoforge: { src: 'loaders/neoforge.png', pixel: true },
  optifine: { src: 'loaders/optifine.png', pixel: true },
  quilt: { src: 'loaders/quilt.png', pixel: true },
  iris: { src: 'loaders/iris.png' },
}

function instanceOptionIcon(item: Instance) {
  if (item.loader !== 'vanilla' && drawerLoaderIcons[item.loader]) return drawerLoaderIcons[item.loader]
  const type = ui.manifest?.versions.find(({ id }) => id === item.version)?.type
  return { src: type === 'snapshot' ? 'game-blocks/command-block.png' : 'game-blocks/grass-block.png', pixel: true }
}

function renderCatalogueDrawer(
  drawer: CatalogueDrawerState,
  type: ResourceType,
  browsingVersion: string,
) {
  const { project, alternate } = drawer
  const requiresInstance = type !== 'modpack'
  const instances = state.instances
  const targetInstance = requiresInstance ? instances.find((item) => item.id === drawer.instanceId) : undefined
  const mrProject = project.platform === 'modrinth' ? project : alternate?.platform === 'modrinth' ? alternate : null
  const cfProject = project.platform === 'curseforge' ? project : alternate?.platform === 'curseforge' ? alternate : null
  const game = targetInstance?.version || browsingVersion
  const modLoaderOrder = ['fabric', 'neoforge', 'forge', 'quilt'] as const
  const projectLoaders = modLoaderOrder.filter(
    (ld) => (project.categories || []).includes(ld) || (alternate?.categories || []).includes(ld),
  )
  const isVanillaForMod = type === 'mod' && Boolean(targetInstance && targetInstance.loader === 'vanilla')
  const isLoaderMismatch =
    type === 'mod' &&
    Boolean(
      targetInstance &&
        targetInstance.loader !== 'vanilla' &&
        projectLoaders.length &&
        !(projectLoaders as readonly string[]).includes(targetInstance.loader),
    )
  const suggestedLoaders: readonly (typeof modLoaderOrder)[number][] = projectLoaders.length
    ? projectLoaders
    : ['fabric', 'neoforge', 'forge']

  return (
    <div class="catalogue-drawer">
      <div class="cd-top">
        <div class="cd-controls">
          {requiresInstance ? (
            instances.length ? (
              <>
                <div class="cd-select-wrap">
                  <span class="cd-label">安装到</span>
                  <select
                    class="cd-instance-select"
                    data-field="drawerInstance"
                    aria-label="目标实例"
                    value={drawer.instanceId}
                  >
                    <button type="button">{h('selectedcontent')}</button>
                    {instances.map((item) => {
                      const icon = instanceOptionIcon(item)
                      const label = `${item.name} · ${item.version}${item.loader !== 'vanilla' ? ' ' + loaderNames[item.loader] : ''}`
                      return (
                        <option key={item.id} value={item.id} selected={item.id === drawer.instanceId}>
                          <img
                            src={icon.src}
                            class={icon.pixel ? 'cd-opt-icon is-pixel' : 'cd-opt-icon'}
                            alt=""
                          />
                          <span class="cd-opt-text">{label}</span>
                        </option>
                      )
                    })}
                  </select>
                </div>
                {type === 'datapack' ? (
                  <div class="cd-select-wrap">
                    <span class="cd-label">位置</span>
                    {drawer.worldsLoading ? (
                      <span class="muted small">{pixelLoader('读取存档中', true)}</span>
                    ) : (
                      select(
                        [
                          ...drawer.worlds.map((w): [string, string] => [w.id, `存档 · ${w.name}`]),
                          ['__instance__', drawer.worlds.length ? '实例 datapacks 目录' : '实例 datapacks 目录（暂无存档）'],
                        ],
                        drawer.worldId || '__instance__',
                        { 'data-field': 'drawerWorld', 'aria-label': '安装位置' },
                      )
                    )}
                  </div>
                ) : null}
              </>
            ) : (
              <div class="cd-no-instance">
                <span class="muted small">还没有已安装的游戏实例</span>
                {routeButton('安装游戏', 'download-auto', 'secondary cd-mini-btn')}
              </div>
            )
          ) : (
            <div class="cd-pack-summary">
              <span class="cd-count">
                {drawer.loading ? '正在查询版本…' : drawer.versions.length ? `共 ${drawer.versions.length} 个可用版本` : '暂无兼容版本'}
              </span>
              {game ? <span class="pd-env-chip is-version">{game}</span> : null}
            </div>
          )}
          {mrProject && cfProject ? (
            <div class="cd-source-switch" role="group" aria-label="切换下载源">
              <button
                type="button"
                class="cd-source-btn"
                aria-pressed={drawer.sourcePlatform === 'modrinth'}
                data-action="switch-drawer-platform"
                data-platform="modrinth"
              >
                Modrinth
              </button>
              <button
                type="button"
                class="cd-source-btn"
                aria-pressed={drawer.sourcePlatform === 'curseforge'}
                data-action="switch-drawer-platform"
                data-platform="curseforge"
              >
                CurseForge
              </button>
            </div>
          ) : null}
        </div>
        <div class="cd-links">
          {mrProject ? (
            <button
              type="button"
              class="secondary cd-link-btn"
              data-action="open-project-page"
              data-platform="modrinth"
              data-type={type}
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
              data-type={type}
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

      <div class="cd-body">
        {drawer.loading ? (
          <div class="cd-state" role="status">
            {pixelLoader('正在查询兼容版本', true)}
            <span class="muted small">正在查询兼容版本…</span>
          </div>
        ) : drawer.error ? (
        <div class="cd-state is-error" role="alert">
          <span class="notice-error small">版本查询失败：{text(drawer.error)}</span>
          {btn('重试', 'reload-project-drawer', {}, 'secondary cd-mini-btn')}
        </div>
      ) : !drawer.versions.length ? (
        isVanillaForMod && targetInstance ? (() => {
          const loaderJob = state.jobs.find(
            (j) =>
              j.key === 'repair/' + targetInstance.id &&
              (j.status === 'queued' || j.status === 'running' || j.status === 'paused'),
          )
          if (loaderJob) {
            return (
              <div class="cd-state" role="status">
                {pixelLoader('正在安装模组加载器', true)}
                <span class="muted small">
                  正在为「{text(targetInstance.name)}」安装模组加载器，完成后自动加载兼容版本…
                </span>
              </div>
            )
          }
          return (
            <div class="cd-state cd-state-action">
              <span class="cd-state-title">
                实例「{text(targetInstance.name)}」(Minecraft {targetInstance.version}) 未安装模组加载器
              </span>
              <span class="muted small">
                原版游戏无法直接加载 Mod，可直接为当前实例安装兼容的模组加载器：
              </span>
              <div class="cd-state-actions">
                {suggestedLoaders.map((ld, idx) => (
                  <button
                    key={ld}
                    type="button"
                    class={idx === 0 ? 'primary cd-install-loader-btn' : 'secondary cd-install-loader-btn'}
                    data-action="install-instance-loader"
                    data-id={targetInstance.id}
                    data-loader={ld}
                  >
                    安装 {loaderNames[ld]}
                  </button>
                ))}
              </div>
            </div>
          )
        })() : isLoaderMismatch && targetInstance ? (
          <div class="cd-state cd-state-action">
            <span class="cd-state-title">
              当前实例加载器不兼容（{loaderNames[targetInstance.loader]}）
            </span>
            <span class="muted small">
              此模组仅支持 {projectLoaders.map((ld) => loaderNames[ld]).join(' / ')}，无法安装到「{text(targetInstance.name)}」，请切换到对应加载器的实例。
            </span>
          </div>
        ) : (
          <div class="cd-state">
            <span class="muted small">
              {game
                ? `没有找到支持 Minecraft ${game}${
                    targetInstance && type === 'mod' && targetInstance.loader !== 'vanilla'
                      ? ` (${loaderNames[targetInstance.loader]})`
                      : ''
                  } 的兼容文件。`
                : '没有找到符合当前条件的兼容文件。'}
            </span>
          </div>
        )
      ) : (
        <>
          {drawer.depsLoading || drawer.dependencies.length ? (() => {
            const depBadgeCount =
              drawer.dependencies.length ||
              new Set(
                drawer.versions
                  .slice(0, 20)
                  .flatMap((v) => v.dependencies || [])
                  .filter((depId) => depId && depId !== drawer.versionSource.id),
              ).size
            return (
            <div class="cd-deps">
              <div class="cd-section-head">
                <div class="cd-section-title-group">
                  <span class="cd-section-title">前置资源</span>
                  {depBadgeCount ? <span class="cd-dep-pill">{depBadgeCount} 项前置</span> : null}
                </div>
              </div>
              {drawer.depsLoading && !drawer.dependencies.length ? (
                <div class="cd-deps-loading" role="status">
                  {pixelLoader('正在读取前置资源', true)}
                  <span class="muted small">正在读取前置资源…</span>
                </div>
              ) : (
                <div class="cd-dep-list">
                  {drawer.dependencies.map((dep) => {
                    const depType = dep.type || 'mod'
                    const depKey = dep.platform + ':' + dep.id
                    const depStatus = drawer.depInstalled?.[depKey]
                    const isInstalledEnabled = Boolean(depStatus?.installed && depStatus.enabled)
                    const isInstalledDisabled = Boolean(depStatus?.installed && !depStatus.enabled)
                    const isPickerOpen = drawer.depPicker?.key === depKey
                    const installedVerNorm = (depStatus?.version || '').trim().replace(/^v/i, '').toLowerCase()
                    const depTags = (dep.tags || [])
                      .filter((tag) => !Object.hasOwn(catalogueLoaders, tag))
                      .map((tag) => categoryNames[tag] || tag)
                      .filter((tag, i, list) => Boolean(tag) && list.indexOf(tag) === i)
                      .slice(0, 2)
                    return (
                      <div key={depKey} class={isPickerOpen ? 'cd-dep-wrap is-picker-open' : 'cd-dep-wrap'}>
                        <div class="cd-dep-card">
                          <span
                            class="download-thumb catalogue-thumb cd-dep-thumb"
                            aria-hidden="true"
                            {...attr({ 'data-art-url': dep.icon || undefined })}
                          >
                            {outlineIcon(depType)}
                          </span>
                          <div class="cd-dep-copy">
                            <div class="download-title-row">
                              <strong class="cd-dep-title">{text(dep.title)}</strong>
                              {dep.rawTitle ? <span class="download-subtitle">{text(dep.rawTitle)}</span> : null}
                              {targetInstance && drawer.depInstalled ? (
                                isInstalledEnabled ? (
                                  <span
                                    class="cd-dep-status is-installed"
                                    title={depStatus?.file ? `已安装：${depStatus.file}` : '当前实例已安装此前置'}
                                  >
                                    <span>已安装</span>
                                    {depStatus?.version ? (
                                      <span class="cd-dep-status-ver">
                                        {depStatus.version.startsWith('v') ? depStatus.version : 'v' + depStatus.version}
                                      </span>
                                    ) : null}
                                  </span>
                                ) : isInstalledDisabled ? (
                                  <span
                                    class="cd-dep-status is-disabled"
                                    title={depStatus?.file ? `已禁用：${depStatus.file}` : '当前实例中此前置已禁用'}
                                  >
                                    <span>已禁用</span>
                                    {depStatus?.version ? (
                                      <span class="cd-dep-status-ver">
                                        {depStatus.version.startsWith('v') ? depStatus.version : 'v' + depStatus.version}
                                      </span>
                                    ) : null}
                                  </span>
                                ) : (
                                  <span class="cd-dep-status is-missing">未安装</span>
                                )
                              ) : null}
                            </div>
                            <div class="project-description">
                              {depTags.length ? (
                                <span class="project-tags">
                                  {depTags.map((tag) => (
                                    <span class="project-tag">{text(tag)}</span>
                                  ))}
                                </span>
                              ) : null}
                              <span class="ellipsis" title={text(dep.description)}>
                                {text(dep.description)}
                              </span>
                            </div>
                            <div class="cd-dep-meta">
                              {dep.downloads !== undefined && Number.isFinite(dep.downloads) ? (
                                <span>↓ {compactNumber.format(dep.downloads)}</span>
                              ) : null}
                              <span>{text(dep.source)}</span>
                            </div>
                          </div>
                          <div class="cd-dep-links">
                            {dep.platform === 'modrinth' || dep.slug ? (
                              <button
                                type="button"
                                class="secondary cd-mini-btn"
                                data-action="open-project-page"
                                data-platform={dep.platform}
                                data-type={depType}
                                data-slug={dep.slug || ''}
                                data-id={dep.id}
                                title={`打开 ${dep.source} 页面`}
                              >
                                {dep.source} ↗
                              </button>
                            ) : null}
                            {dep.wikiUrl ? (
                              <button
                                type="button"
                                class="secondary cd-mini-btn is-wiki"
                                data-action="open-wiki"
                                data-url={dep.wikiUrl}
                                title="在浏览器打开 MC 百科词条"
                              >
                                MC 百科 ↗
                              </button>
                            ) : null}
                            {targetInstance && isInstalledDisabled && depStatus?.file ? (
                              <button
                                type="button"
                                class="primary cd-dl-btn"
                                data-action="enable-drawer-dependency"
                                data-id={dep.id}
                                data-platform={dep.platform}
                                data-type={depType}
                                data-file={depStatus.file}
                                title={`重新启用 ${depStatus.file}`}
                              >
                                启用
                              </button>
                            ) : null}
                            {targetInstance ? (
                              <button
                                type="button"
                                class={
                                  isPickerOpen || isInstalledEnabled || isInstalledDisabled
                                    ? 'secondary cd-dl-btn'
                                    : 'primary cd-dl-btn'
                                }
                                data-action="toggle-dep-versions"
                                data-id={dep.id}
                                data-platform={dep.platform}
                                data-type={depType}
                                aria-expanded={isPickerOpen}
                                title={
                                  isPickerOpen
                                    ? '收起版本列表'
                                    : isInstalledEnabled || isInstalledDisabled
                                      ? `选择「${dep.title}」版本替换当前文件`
                                      : `选择「${dep.title}」要安装的版本`
                                }
                              >
                                {isPickerOpen ? '收起' : isInstalledEnabled || isInstalledDisabled ? '选择版本' : '选择版本'}
                              </button>
                            ) : null}
                          </div>
                        </div>
                        {isPickerOpen && drawer.depPicker ? (
                          <div class="cd-dep-picker" role="region" aria-label={`${dep.title} 可用版本`}>
                            {drawer.depPicker.loading ? (
                              <div class="cd-deps-loading" role="status">
                                {pixelLoader('正在查询兼容版本', true)}
                                <span class="muted small">正在查询兼容版本…</span>
                              </div>
                            ) : drawer.depPicker.error ? (
                              <div class="cd-dep-picker-empty">
                                <span class="notice-error small">版本查询失败：{text(drawer.depPicker.error)}</span>
                              </div>
                            ) : !drawer.depPicker.versions.length ? (
                              <div class="cd-dep-picker-empty">
                                <span class="muted small">
                                  没有找到支持 Minecraft {targetInstance?.version || game} 的兼容版本。
                                </span>
                              </div>
                            ) : (
                              <div class="cd-dep-picker-list" role="list">
                                {(() => {
                                  const sortedDepVersions = [...drawer.depPicker.versions].sort(
                                    (a, b) => (Date.parse(b.updated || '') || 0) - (Date.parse(a.updated || '') || 0),
                                  )
                                  const latestRelId = sortedDepVersions.find(
                                    (v) => effectiveResourceVersionType(v) === 'release',
                                  )?.id
                                  const latestTestId = sortedDepVersions.find(
                                    (v) => effectiveResourceVersionType(v) !== 'release',
                                  )?.id
                                  return sortedDepVersions.slice(0, 20).map((ver) => {
                                    const effType = effectiveResourceVersionType(ver)
                                    const isLatestRel = ver.id === latestRelId
                                    const isLatestTest = !isLatestRel && ver.id === latestTestId
                                    const [baseLabel, baseClass] = versionTypeLabels[effType] || ['正式', 'is-release']
                                    const vLabel = isLatestRel ? '最新正式' : isLatestTest ? '最新测试' : baseLabel
                                    const vClass = isLatestRel
                                      ? 'is-release is-latest-release'
                                      : isLatestTest
                                        ? 'is-beta is-latest-test'
                                        : baseClass
                                    const verDisplay = displayResourceVersionName(ver)
                                    const verNumNorm = (ver.number || '').trim().replace(/^v/i, '').toLowerCase()
                                    const isCurrentVer =
                                      Boolean(installedVerNorm) &&
                                      Boolean(verNumNorm) &&
                                      (verNumNorm === installedVerNorm ||
                                        verNumNorm.startsWith(installedVerNorm + '+') ||
                                        installedVerNorm.startsWith(verNumNorm + '+') ||
                                        (depStatus?.file || '').toLowerCase().includes(verNumNorm))
                                    const verDateObj = new Date(ver.updated || NaN)
                                    const verDate =
                                      ver.updated && Number.isFinite(verDateObj.getTime())
                                        ? catalogueDate.format(verDateObj)
                                        : ''
                                    const verLoaders = (ver.loaders || [])
                                      .map((l) => catalogueLoaders[l] || l)
                                      .filter((v, i, a) => a.indexOf(v) === i)
                                      .slice(0, 3)
                                      .join(' / ')
                                    return (
                                      <div key={ver.id} class="cd-version-row" role="listitem">
                                        <div class="cd-version-main">
                                          <span class={'cd-type-badge ' + vClass}>{vLabel}</span>
                                          <strong class="cd-version-name" title={text(ver.number || ver.name)}>
                                            {text(verDisplay)}
                                          </strong>
                                          {isCurrentVer ? (
                                            <span class="cd-dep-status is-installed">当前</span>
                                          ) : null}
                                          <span class="cd-version-meta">
                                            {verLoaders ? <span>{verLoaders}</span> : null}
                                            {verDate ? <span>{verDate}</span> : null}
                                            <span>{text(ver.source)}</span>
                                          </span>
                                        </div>
                                        <div class="cd-version-action">
                                          {ver.downloadable ? (
                                            <button
                                              type="button"
                                              class={isCurrentVer ? 'secondary cd-dl-btn' : 'primary cd-dl-btn'}
                                              data-action="download-drawer-dependency"
                                              data-id={dep.id}
                                              data-platform={dep.platform}
                                              data-type={depType}
                                              data-version-id={ver.id}
                                            >
                                              {isCurrentVer
                                                ? '重装'
                                                : isInstalledEnabled || isInstalledDisabled
                                                  ? '替换'
                                                  : '下载'}
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              class="secondary cd-mini-btn"
                                              data-action="open-project-file"
                                              data-id={dep.id}
                                              data-file-id={ver.id}
                                            >
                                              前往官网 ↗
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    )
                                  })
                                })()}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
              <div class="cd-section-head cd-versions-head">
                <span class="cd-section-title">版本列表</span>
              </div>
            </div>
            )
          })() : null}
          <div class="cd-versions" role="list" aria-label="可用版本列表">
            {(() => {
              const sortedDrawerVersions = [...drawer.versions].sort(
                (a, b) => (Date.parse(b.updated || '') || 0) - (Date.parse(a.updated || '') || 0),
              )
              const latestReleaseId = sortedDrawerVersions.find(
                (v) => effectiveResourceVersionType(v) === 'release',
              )?.id
              const latestTestId = sortedDrawerVersions.find(
                (v) => effectiveResourceVersionType(v) !== 'release',
              )?.id
              return sortedDrawerVersions.slice(0, 40).map((item) => {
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
                const games =
                  game && item.games.includes(game)
                    ? [game, ...item.games.filter((v) => v !== game)]
                    : item.games
                const gamesText = games.slice(0, 4).join(' / ') + (games.length > 4 ? ` +${games.length - 4}` : '')
                const loaderText = (item.loaders || [])
                  .map((l) => catalogueLoaders[l] || l)
                  .filter((v, i, a) => a.indexOf(v) === i)
                  .slice(0, 3)
                  .join(' / ')
                const dateObj = new Date(item.updated || NaN)
                const dateText = item.updated && Number.isFinite(dateObj.getTime()) ? catalogueDate.format(dateObj) : ''
                const cannotDownload = requiresInstance && (!targetInstance || (type === 'datapack' && !drawer.worldId))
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
                          data-action="download-drawer-version"
                          data-version-id={item.id}
                          disabled={cannotDownload}
                        >
                          {type === 'modpack' ? '安装' : '下载'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          class="secondary cd-dl-btn"
                          data-action="open-project-file"
                          data-id={drawer.versionSource.id}
                          data-file-id={item.id}
                        >
                          官网下载 ↗
                        </button>
                      )}
                    </div>
                  </div>
                )
              })
            })()}
          </div>
        </>
      )}
      </div>
    </div>
  )
}

function catalogueRow(
  project: ResourceProject,
  type: ResourceType,
  releaseOrder: Map<string, number>,
  entry: CatalogueEntry,
) {
  const { icon, description, rawDescription, title, rawTitle } = project
  const projectKey = `${project.platform}:${project.id}`
  const isExpanded = entry.drawer?.key === projectKey
  const tags = (project.tags || [])
    .filter((tag) => !Object.hasOwn(catalogueLoaders, tag))
    .map((tag) => categoryNames[tag] || tag)
    .filter((tag, index, list) => Boolean(tag) && list.indexOf(tag) === index)
    .slice(0, 3)
  const loaders = (project.categories || [])
    .filter((tag) => Object.hasOwn(catalogueLoaders, tag))
    .map((tag) => catalogueLoaders[tag])
    .slice(0, 2)
  const versions = compatibilityVersions(project.games || [], releaseOrder)
  const compatible = type === 'datapack' ? versions : [loaders.join(' / '), versions].filter(Boolean).join(' ')
  const fullTitle = rawTitle ? `${title} (${rawTitle})` : title
  const descTooltip = rawDescription && description ? `${description}\n\n原文：${rawDescription}` : description
  return (
    <div key={projectKey} class={isExpanded ? 'catalogue-item is-expanded' : 'catalogue-item'}>
      <button
        type="button"
        class="list-row download-row"
        aria-expanded={isExpanded}
        data-action="toggle-project-drawer"
        data-id={projectKey}
      >
        <span
          class="download-thumb catalogue-thumb"
          aria-hidden="true"
          {...attr({ 'data-art-url': icon || undefined })}
        >
          {outlineIcon(type)}
        </span>
        <div class="download-copy">
          <div class="download-title-row" title={text(fullTitle)}>
            <strong class="download-title">{text(title)}</strong>
            {rawTitle ? <span class="download-subtitle">{text(rawTitle)}</span> : null}
          </div>
          <div class="project-description">
            {tags.length ? (
              <span class="project-tags">
                {tags.map((tag) => (
                  <span class="project-tag">{text(tag)}</span>
                ))}
              </span>
            ) : null}
            <span class="ellipsis" title={text(descTooltip)}>
              {text(description)}
            </span>
          </div>
          <div class="project-meta">{downloadMetrics(project, compatible)}</div>
        </div>
        <span class="catalogue-chevron" aria-hidden="true">
          {pxIcon('chevronDown')}
        </span>
      </button>
      <div class="cd-shell" {...attr({ inert: !isExpanded })}>
        <div class="cd-shell-inner">
          {isExpanded && entry.drawer ? renderCatalogueDrawer(entry.drawer, type, entry.version) : null}
        </div>
      </div>
    </div>
  )
}

let catalogueManifest: GameManifest | null = null
let catalogueReleaseOrder = new Map<string, number>()
function catalogueRows(entry: CatalogueEntry, type: ResourceType) {
  if (catalogueManifest !== ui.manifest) {
    catalogueManifest = ui.manifest
    const releases =
      catalogueManifest?.versions.filter(({ type }) => type === 'release').map(({ id }) => id) || []
    catalogueReleaseOrder = new Map(releaseFamilies(releases).map((family, index) => [family, index]))
  }
  return entry.projects.map((project) => catalogueRow(project, type, catalogueReleaseOrder, entry))
}

function catalogueStatus(entry: CatalogueEntry) {
  if (entry.loading || !entry.started) {
    return pixelLoader(entry.results.size ? '正在加载更多' : '正在查询资源', Boolean(entry.results.size))
  }
  const failed = nextCatalogueSources(entry, true)
  if (failed.length) {
    const names = failed.map(([platform]) => catalogueSourceNames[platform]).join('、')
    const details = failed
      .map(([platform, source]) => catalogueSourceNames[platform] + ' ' + source.error)
      .join('\n')
    return (
      <>
        <span title={text(details)}>{names} 暂时无法查询</span>
        {btn('重试', 'refresh-projects')}
      </>
    )
  }
  return entry.results.size ? '' : '没有搜索结果'
}

const catalogueSortOptions: ReadonlyArray<[string, string]> = [
  ['', '综合排序'],
  ['downloads', '最多下载'],
  ['updated', '最近更新'],
  ['newest', '最新发布'],
  ['follows', '最多关注'],
]

const modLoaderChips: ReadonlyArray<{ id: string; label: string; icon?: string; pixel?: boolean }> = [
  { id: '', label: '全部' },
  { id: 'fabric', label: 'Fabric', icon: 'loaders/fabric.png', pixel: true },
  { id: 'forge', label: 'Forge', icon: 'loaders/forge.png' },
  { id: 'neoforge', label: 'NeoForge', icon: 'loaders/neoforge.png', pixel: true },
  { id: 'quilt', label: 'Quilt', icon: 'loaders/quilt.png', pixel: true },
]

const shaderLoaderChips: ReadonlyArray<{ id: string; label: string; icon?: string; pixel?: boolean }> = [
  { id: '', label: '全部' },
  { id: 'iris', label: 'Iris', icon: 'loaders/iris.png' },
  { id: 'optifine', label: 'OptiFine', icon: 'loaders/optifine.png', pixel: true },
]

const resourceResolutionChips: ReadonlyArray<{ id: string; label: string }> = [
  { id: '', label: '全部' },
  { id: '16x', label: '16x' },
  { id: '32x', label: '32x' },
  { id: '64x', label: '64x' },
  { id: '128x', label: '128x' },
  { id: '256x', label: '256x' },
  { id: '512x+', label: '超高清' },
]

const cataloguePlatformChips: ReadonlyArray<{ id: '' | 'modrinth' | 'curseforge'; label: string }> = [
  { id: '', label: '全部平台' },
  { id: 'modrinth', label: 'Modrinth' },
  { id: 'curseforge', label: 'CurseForge' },
]

const catalogueVersionChips: ReadonlyArray<{ id: string; label: string }> = [
  { id: '', label: '全部' },
  { id: '26.3', label: '26.3' },
  { id: '1.21.11', label: '1.21.11' },
  { id: '1.21.1', label: '1.21.1' },
  { id: '1.20.6', label: '1.20.6' },
  { id: '1.20.1', label: '1.20.1' },
  { id: '1.19.4', label: '1.19.4' },
  { id: '1.18.2', label: '1.18.2' },
  { id: '1.16.5', label: '1.16.5' },
  { id: '1.12.2', label: '1.12.2' },
  { id: '1.8.9', label: '1.8.9' },
  { id: '1.7.10', label: '1.7.10' },
]

const resolutionIdSet = new Set(['16x', '32x', '64x', '128x', '256x', '512x+'])

function viewCatalogueFilterDeck(type: ResourceType, entry: CatalogueEntry, draft: string) {
  const categories = (catalogueCategories[type] || []).slice(1)
  const activeResolution = type === 'resourcepack' ? entry.categories.find((id) => resolutionIdSet.has(id)) || '' : ''
  const activeTagCount =
    type === 'resourcepack'
      ? entry.categories.filter((id) => !resolutionIdSet.has(id)).length
      : entry.categories.length
  const loaderChips =
    type === 'mod' || type === 'modpack' ? modLoaderChips : type === 'shader' ? shaderLoaderChips : null
  const primaryLabel = type === 'shader' ? '引擎' : type === 'resourcepack' ? '分辨率' : '加载器'
  const categoryLabel = type === 'resourcepack' || type === 'shader' ? '风格' : '分类'

  const platformControls = (
    <div class="mp-filter-right">
      <div class="mp-platform-switch" role="group" aria-label="按平台筛选">
        {cataloguePlatformChips.map((chip) => (
          <button
            key={chip.id || 'all'}
            type="button"
            class="mp-platform-btn"
            aria-pressed={entry.platform === chip.id}
            data-action="set-modpack-platform"
            data-id={chip.id}
          >
            {chip.label}
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <section class="card modpack-filter-deck" aria-label={resourceNames[type] + '筛选'}>
      {loaderChips || type === 'resourcepack' ? (
        <div class="mp-filter-row mp-filter-top">
          <div class="mp-filter-group">
            <span class="mp-filter-label">{primaryLabel}</span>
            <div class="mp-chip-list" role="group" aria-label={'按' + primaryLabel + '筛选'}>
              {loaderChips
                ? loaderChips.map((chip) => {
                    const active = entry.loader === chip.id
                    return (
                      <button
                        key={chip.id || 'all'}
                        type="button"
                        class="mp-chip"
                        aria-pressed={active}
                        data-action="set-modpack-loader"
                        data-id={chip.id}
                      >
                        {chip.icon ? (
                          <img
                            src={chip.icon}
                            width={15}
                            height={15}
                            decoding="sync"
                            class={chip.pixel ? 'mp-chip-img is-pixel' : 'mp-chip-img'}
                            alt=""
                            draggable={false}
                          />
                        ) : null}
                        <span>{chip.label}</span>
                      </button>
                    )
                  })
                : resourceResolutionChips.map((chip) => (
                    <button
                      key={chip.id || 'all'}
                      type="button"
                      class="mp-chip"
                      aria-pressed={activeResolution === chip.id}
                      data-action="set-catalogue-resolution"
                      data-id={chip.id}
                    >
                      <span>{chip.label}</span>
                    </button>
                  ))}
            </div>
          </div>
          {platformControls}
        </div>
      ) : null}
      <div class={loaderChips || type === 'resourcepack' ? 'mp-filter-row' : 'mp-filter-row mp-filter-top'}>
        <div class="mp-filter-group">
          <span class="mp-filter-label">
            {categoryLabel}
            {activeTagCount ? <em class="mp-filter-count">{activeTagCount}</em> : null}
          </span>
          <div class="mp-chip-list" role="group" aria-label={'按' + categoryLabel + '多选筛选'}>
            {categories.map(([id, label]) => {
              const active = entry.categories.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  class="mp-chip"
                  aria-pressed={active}
                  data-action="toggle-modpack-category"
                  data-id={id}
                >
                  <span>{label}</span>
                </button>
              )
            })}
          </div>
        </div>
        {!loaderChips && type !== 'resourcepack' ? platformControls : null}
      </div>
      <div class="mp-filter-row">
        <div class="mp-filter-group">
          <span class="mp-filter-label">版本</span>
          <div class="mp-chip-list" role="group" aria-label="按游戏版本筛选">
            {catalogueVersionChips.map((chip) => (
              <button
                key={chip.id || 'all'}
                type="button"
                class="mp-chip"
                aria-pressed={entry.version === chip.id}
                data-action="set-catalogue-version"
                data-id={chip.id}
              >
                <span>{chip.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div class="mp-filter-row">
        <div class="mp-filter-group">
          <span class="mp-filter-label">排序</span>
          <div class="mp-chip-list" role="group" aria-label="排序方式">
            {catalogueSortOptions.map(([id, label]) => (
              <button
                key={id || 'default'}
                type="button"
                class="mp-chip"
                aria-pressed={entry.sort === id}
                data-action="set-catalogue-sort"
                data-id={id}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <form class="mp-filter-footer download-filters" data-form="search">
        {searchBox(
          <input
            type="search"
            aria-label={'搜索' + text(resourceNames[type])}
            name="query"
            data-field="projectQuery"
            maxlength="100"
            value={text(draft)}
            placeholder={cataloguePlaceholders[type] || '搜索' + text(resourceNames[type])}
          />,
          { submit: true, grow: true, label: '搜索' },
        )}
        <button type="button" class="primary mp-reset-btn" data-action="reset-modpack-filters">
          重置筛选
        </button>
      </form>
    </section>
  )
}

function viewCatalogue(type: ResourceType) {
  const tab = catalogueTabs.get(ui.route)
  if (!tab) return null
  const { draft, entry } = tab
  return (
    <>
      {viewCatalogueFilterDeck(type, entry, draft)}
      <section id="catalogue-results" class="card list download-list" hidden={!entry.results.size}>
        <div id="catalogue-rows" />
      </section>
      <div id="catalogue-status" class="muted" role="status">
        {catalogueStatus(entry)}
      </div>
    </>
  )
}

function viewLaunchSettings(s: LaunchSettings) {
  const choice = (key: keyof LaunchSettings, options: Options) =>
    select(options, s[key], { id: key, 'data-setting': key })
  const dimension = (key: 'windowWidth' | 'windowHeight', label: string) => (
    <input
      {...attr({
        id: key,
        'data-setting': key,
        'aria-label': label,
        type: 'number',
        value: s[key],
        min: 100,
        max: 8192,
        step: 1,
      })}
    />
  )
  const info = ui.launchInfo
  const gib = (mib: number) => (mib / 1024).toFixed(1) + ' GB'
  const memoryNote = info
    ? `可用 ${gib(info.available)}，总计 ${gib(info.total)}。自动分配会在启动时重新计算。`
    : '自动分配会根据实际可用内存和实例类型计算。'
  return (
    <div class="narrow stack">
      <section class="card">
        <h2>Java 与内存</h2> {javaPicker()}{' '}
        {field(
          '内存分配',
          'memoryMode',
          choice('memoryMode', [
            ['auto', '自动配置'],
            ['manual', '自定义'],
          ]),
          memoryNote,
        )}{' '}
        {s.memoryMode === 'manual'
          ? field('最大内存', 'memory', memorySlider(s.memory))
          : info
            ? infoField('当前推荐', <div class="form-static-value">{gib(info.recommended)}</div>)
            : ''}{' '}
      </section>
      <section class="card">
        <h2>启动选项</h2>{' '}
        {field(
          '游戏窗口',
          'windowMode',
          choice('windowMode', [
            ['default', '默认大小'],
            ['custom', '自定义尺寸'],
            ['launcher', '与启动器内容区一致'],
            ['fullscreen', '全屏'],
          ]),
        )}{' '}
        {s.windowMode === 'custom'
          ? field(
              '窗口尺寸',
              'windowWidth',
              <div class="row window-dimensions">
                {dimension('windowWidth', '窗口宽度')}
                <span>×</span>
                {dimension('windowHeight', '窗口高度')}
                <span>像素</span>
              </div>,
            )
          : ''}{' '}
        {field(
          '启动器可见性',
          'launchVisibility',
          choice('launchVisibility', [
            ['keep', '保持显示'],
            ['minimize', '游戏启动后最小化'],
            ['hide', '游戏启动后隐藏，退出时恢复'],
          ]),
        )}{' '}
        {field(
          '新版本默认隔离',
          'defaultIsolation',
          choice('defaultIsolation', [
            ['all', '隔离所有版本'],
            ['modded', '隔离可安装 Mod 的版本'],
            ['preview', '隔离非正式版'],
            ['modded-preview', '隔离可安装 Mod 的版本与非正式版'],
            ['shared', '使用共享目录'],
          ]),
          '应用到以后手动安装的版本。整合包使用独立目录。',
        )}{' '}
      </section>
      <section class="card">
        <h2>高级参数</h2>{' '}
        {field(
          '游戏进程优先级',
          'launchPriority',
          choice('launchPriority', [
            ['low', '低于正常'],
            ['normal', '正常'],
            ['high', '高于正常'],
          ]),
        )}{' '}
        {field(
          '额外 JVM 参数',
          'jvm',
          <input
            id="jvm"
            data-setting="jvm"
            value={text(s.jvm)}
            maxlength="2000"
            placeholder="-Dname=value"
          />,
          '实例设有自己的 JVM 参数时，优先使用实例设置。包含空格的值用双引号括起。',
        )}{' '}
        {field(
          '额外游戏参数',
          'gameArgs',
          <input id="gameArgs" data-setting="gameArgs" value={text(s.gameArgs)} maxlength="2000" />,
        )}{' '}
      </section>
    </div>
  )
}

function viewSettings(page: string) {
  return subpage(heading('设置'), tabs(settingTabs, 'settings-', page), viewSettingsContent(page))
}

function viewSettingsContent(page: string) {
  const s = state.settings
  if (page === 'launch') return viewLaunchSettings(s)
  if (page === 'dirs') return viewGameDirs()
  if (page === 'keys') return <KeybindsView keybinds={state.keybinds} />
  if (page === 'multiplayer') return viewMultiplayer()
  if (page === 'tools' || page === 'about') return viewSettingTools(page)
  const choice = (key: keyof LaunchSettings, options: Options) =>
    select(options, s[key], { id: key, 'data-setting': key })
  const check = (key: keyof LaunchSettings) => (
    <input type="checkbox" id={key} data-setting={key} checked={Boolean(s[key])} />
  )
  const range = (key: keyof LaunchSettings, unit: string, max = 16) => {
    const num = Number(s[key])
    return (
      <div class="row">
        <input
          type="range"
          id={key}
          data-setting={key}
          min="1"
          max={max}
          value={num}
          style={`--range-pct:${rangePct(num, 1, max)}`}
        />
        <output for={key}>
          {s[key]} {unit}
        </output>
      </div>
    )
  }
  const groups = {
    personal: [
      [
        [
          field(
            '大屏壁纸模式',
            'bigScreen',
            check('bigScreen'),
            '开启后主页以全屏动态壁纸呈现，支持同步 Steam Wallpaper 与本地视频/图片。',
          ),
          field(
            '游戏时暂停动态壁纸',
            'wallpaperPauseOnGame',
            <input
              type="checkbox"
              id="wallpaperPauseOnGame"
              data-setting="wallpaperPauseOnGame"
              checked={s.wallpaperPauseOnGame !== false}
              disabled={!s.bigScreen}
            />,
            '启动游戏后自动暂停后台动态视频壁纸渲染，释放显卡与 CPU 资源。',
          ),
          field(
            '导航栏位置',
            'navPosition',
            select(
              [
                ['top', '顶部栏（居中）'],
                ['bottom', '底部悬浮'],
              ],
              s.navPosition === 'bottom' ? 'bottom' : 'top',
              { id: 'navPosition', 'data-setting': 'navPosition' },
            ),
            '置于顶部栏可释放底部浏览空间，也可随时切回底部悬浮栏。',
          ),
          field(
            '主题',
            'theme',
            choice('theme', [
              ['system', '跟随系统'],
              ['light', '浅色'],
              ['dark', '深色'],
            ]),
          ),
          field(
            '背景',
            'background',
            <div class="row">
              {choice('background', [
                ['glass', '点阵'],
                ['solid', '纯色'],
                ['image', '自定义图片'],
              ])}
              {s.background === 'image' ? btn('选择图片', 'choose-background') : ''}
            </div>,
          ),
          field(
            '点阵动效',
            'bgMotion',
            select(
              [
                ['drs', 'DRS 像素速度线'],
                ['matrix', '黑客帝国数字雨'],
                ['aero', 'F1 风洞气动流线'],
                ['dual', '双频遥测扫光'],
                ['warp', '直道透视星速'],
                ['static', '静态点阵'],
              ],
              ['drs', 'matrix', 'aero', 'dual', 'warp', 'static'].includes(s.bgMotion || '') ? s.bgMotion : 'drs',
              { id: 'bgMotion', 'data-setting': 'bgMotion', disabled: s.background !== 'glass' },
            ),
            '点阵动效在窗口失焦或系统开启减少动效时会自动暂停。',
          ),
        ],
        field(
          '强调色',
          'accent-papaya',
          <div class="accent-swatches" role="group" aria-label="强调色">
            {Object.entries({
              papaya: ['荧光橙', '#ff921a'],
              blue: ['荧光蓝', '#2ef2ff'],
              green: ['荧光绿', '#bfff00'],
              pink: ['荧光粉', '#ff55be'],
            }).map(([key, [label, color]]) => {
              const active = s.accent === key || (key === 'papaya' && s.accent === 'orange')
              return (
                <button
                  type="button"
                  class={'swatch team-swatch' + text(active ? ' active' : '')}
                  id={'accent-' + text(key)}
                  aria-label={label}
                  title={label}
                  aria-pressed={active}
                  data-action="accent"
                  data-id={key}
                  style={'--sample:' + text(color)}
                >
                  <i aria-hidden="true" />
                  <span>{label}</span>
                </button>
              )
            })}
            <label
              class={'swatch team-swatch custom-color-swatch' + text(/^#[0-9a-f]{6}$/i.test(s.accent) ? ' active' : '')}
              title="自定义颜色"
            >
              <input
                type="color"
                id="accent-custom"
                aria-label="自定义强调色"
                data-setting="accent"
                value={/^#[0-9a-f]{6}$/i.test(s.accent) ? s.accent : '#ff921a'}
              />
              <i
                aria-hidden="true"
                style={'--sample:' + text(/^#[0-9a-f]{6}$/i.test(s.accent) ? s.accent : 'conic-gradient(#ff921a, #bfff00, #2ef2ff, #ff55be, #ff921a)')}
              />
              <span>{/^#[0-9a-f]{6}$/i.test(s.accent) ? s.accent.toUpperCase() : '调色盘'}</span>
            </label>
          </div>,
          '覆盖全站强调色、按钮投影与背景点阵速度线配色。',
        ),
      ],
    ],
    other: [
      [
        [
          [
            field(
              '下载源',
              'source',
              choice('source', [
                ['official', '官方源'],
                ['mirror', 'BMCLAPI 镜像'],
              ]),
            ),
            field('下载线程', 'threads', range('threads', '路', 64), '适用于整合包和 Minecraft 游戏文件。'),
          ],
          field('自动检查更新', 'checkUpdates', check('checkUpdates')),
        ],
        infoField('启动器日志', <div class="row">{btn('打开', 'log')}</div>),
      ],
      infoField('重置所有设置', <div class="row">{btn('重置', 'reset-settings', {}, 'ghost danger')}</div>),
    ],
  }
  const titles: Record<string, string> = {
    personal: '外观与界面',
    other: '下载与系统',
  }
  return (
    <section class="card narrow">
      {titles[page] ? <h2>{titles[page]}</h2> : ''}
      {groups[page as keyof typeof groups]}
    </section>
  )
}

function tile(title: string, detail: string, icon: MetricIconName, action: string, attrs?: Attributes) {
  return (
    <button type="button" class="card tile" {...attr({ 'data-action': action, ...attrs })}>
      <span class="tile-icon" aria-hidden="true">
        {outlineIcon(icon)}
      </span>
      <h2>{text(title)}</h2>
      <span class="muted">{text(detail)}</span>
    </button>
  )
}

function viewGameDirs() {
  const dirs = state.gameDirs || []
  const hints = state.gameDirHints || []
  const root = state.settings.installRoot || ''
  const rootLabel = dirs.find((dir) => dir.path === root)?.label
  return (
    <div class="stack">
      <section class="card game-dirs-card">
        <h2>默认安装目录</h2>
        <p class="summary muted small">
          设置后，下载新版本或整合包将默认安装到该目录；留空则在每次安装时手动选择。
        </p>
        {row(
          '当前目录',
          root ? (
            <>
              {text(rootLabel ? `${rootLabel} · ` : '')}
              {text(root)}
            </>
          ) : (
            '未设置 · 每次安装时选择'
          ),
          <>
            {btn('更改', 'pick-install-root')}
            {root ? btn('清除', 'clear-install-root', {}, 'ghost') : ''}
          </>,
        )}
      </section>
      <section class="card game-dirs-card">
        <h2>游戏目录</h2>
        <p class="summary muted small">
          读取 PCL2、HMCL、Prism、Modrinth 等已有游戏目录，可直接在这里启动。启动器不会移动或删除这些目录里的文件。
        </p>
        {dirs.length ? '' : <p class="summary muted small">还没有添加外部游戏目录。</p>}
        {dirs.map((dir) => (
          <div class="list-row" key={dir.id}>
            <div class="row grow">
              <div class="grow">
                <b class="summary">{text(dir.label)}</b>
                <div class="summary muted small">{text(dir.path)}</div>
                <div class={'summary small ' + (dir.error ? 'notice-error' : 'muted')}>
                  {dir.error
                    ? text(dir.error)
                    : text(`${dir.count} 个版本` + (dir.roots > 1 ? ` · 含 ${dir.roots} 个子目录` : ''))}
                </div>
              </div>
            </div>
            <div class="row wrap">
              {btn('打开目录', 'open-game-dir', { 'data-id': dir.id })}
              {btn('重命名', 'rename-game-dir', { 'data-id': dir.id, 'data-label': dir.label })}
              {btn('移除', 'remove-game-dir', { 'data-id': dir.id, 'data-label': dir.label }, 'ghost danger')}
            </div>
          </div>
        ))}
        <div class="row wrap">
          {btn('添加游戏目录', 'add-game-dir', {}, 'primary')}
          {btn('重新扫描', 'rescan-game-dirs')}
          {btn('检测常见位置', 'detect-game-dirs')}
        </div>
      </section>
      {hints.length ? (
        <section class="card game-dirs-card">
          <h2>检测到其他启动器目录</h2>
          <p class="summary muted small">
            {text(`发现 ${hints.length} 个可能的游戏目录，挂载后即可直接在 PIZZA 中启动。`)}
          </p>
          {hints.map((hint) => (
            <div class="list-row" key={hint.path}>
              <div class="row grow">
                <div class="grow">
                  <b class="summary">{text(hint.label)}</b>
                  <div class="summary muted small">{text(hint.path)}</div>
                  <div class="summary muted small">
                    {text(
                      `未挂载 · ${hint.count} 个版本` + (hint.roots > 1 ? ` · 含 ${hint.roots} 个子目录` : ''),
                    )}
                  </div>
                </div>
              </div>
              <div class="row wrap">
                {btn('挂载', 'mount-game-dir', { 'data-dir': hint.path, 'data-label': hint.label })}
              </div>
            </div>
          ))}
          <div class="row wrap">
            {hints.length > 1 ? btn('全部挂载', 'mount-all-game-dirs') : ''}
            {btn('不再提示', 'dismiss-game-dir-hints', {}, 'ghost')}
          </div>
        </section>
      ) : (
        ''
      )}
    </div>
  )
}

function viewSettingTools(page: string) {
  if (page === 'tools')
    return (
      <div class="tile-grid">
        {' '}
        {tile('崩溃分析', '检查选中实例的游戏日志', 'crash', 'crash')}{' '}
        {tile('清理缓存', '清理下载清单和整合包缓存', 'clean', 'clear-cache')}{' '}
        {tile('备份存档', '将选中实例的存档保存为 ZIP', 'backup', 'backup')}{' '}
        {tile('日志', '查看启动器运行日志', 'log', 'log')}{' '}
      </div>
    )
  if (page === 'about') {
    const update = state.updateInfo
    const status = update?.status || 'idle'
    const progress = Math.max(0, Math.min(100, Math.round(update?.progress ?? 0)))
    const speed = update?.bytesPerSecond ? `${bytes(update.bytesPerSecond)}/s` : ''
    let versionSub = 'v' + state.version
    if (status === 'checking') versionSub += ' · 正在检查更新…'
    else if (status === 'downloading') versionSub += ` · 正在下载 v${update?.version || ''}（${progress}%${speed ? ' · ' + speed : ''}）`
    else if (status === 'downloaded') versionSub += ` · v${update?.version || ''} 已就绪，重启即可自动替换`
    else if (status === 'available' && update?.version) versionSub += ` · 发现新版本 v${update.version}`
    else if (status === 'up-to-date') versionSub += ' · 已是最新版本'
    else if (status === 'error' && update?.error) versionSub += ` · ${update.error}`

    const versionActions = [
      status === 'downloaded'
        ? btn('立即重启', 'update-install', {}, 'primary')
        : status === 'downloading'
          ? btn(`下载中 ${progress}%`, 'update-download', { disabled: true })
          : status === 'available'
            ? [
                update?.canAutoInstall
                  ? btn('立即更新', 'update-download', {}, 'primary')
                  : btn('前往下载', 'external', { 'data-key': 'update' }, 'primary'),
                update?.releaseNotes ? btn('更新日志', 'update-notes') : '',
              ]
            : btn(status === 'checking' ? '检查中…' : '检查更新', 'update', { disabled: status === 'checking' }),
      status === 'available' ? btn('重新检查', 'update') : '',
    ]
    return (
      <section class="card narrow about-card">
        <h2>关于启动器</h2>
        {' '}
        {row(
          'PIZZA',
          'Minecraft Java 版桌面启动器',
          '',
          <span class="about-brand-icon" aria-hidden="true">
            <svg class="brand-matrix" viewBox={brandLogo.viewBox} fill="none" aria-hidden="true">
              <path class="brand-pizza-backing" d={brandLogo.backing} />
              <path class="brand-pizza-outline" d={brandLogo.outline} />
              <path class="brand-pizza-crust" d={brandLogo.crust} />
              <path class="brand-matrix-core" d={brandLogo.pepperoni} />
            </svg>
          </span>,
        )}{' '}
        {row('版本与更新', versionSub, versionActions)}{' '}
        {row('更新说明', '查看近期版本的新功能与体验优化', btn('查看', 'show-changelog'))}{' '}
        {status === 'downloading' || status === 'downloaded' ? (
          <div class="about-update-progress">
            <div class="ht-bar" aria-hidden="true">
              <div
                class={`ht-bar-fill${status === 'downloaded' ? ' is-done' : ''}`}
                style={`width:${status === 'downloaded' ? 100 : progress}%`}
              />
            </div>
            <div class="about-update-meta muted small">
              <span>{update?.activeSource || 'GitHub Releases'}</span>
              <span>
                {status === 'downloaded'
                  ? '下载完成，等待重启安装'
                  : `${progress}%${speed ? ' · ' + speed : ''}`}
              </span>
            </div>
          </div>
        ) : (
          ''
        )}{' '}
        {row('项目主页', 'GitHub', btn('打开', 'external', { 'data-key': 'github' }))}{' '}
        {row('第三方开源许可', 'Tauri、Vue 与启动器依赖', btn('查看', 'licenses'))}{' '}
        {row('帮助文档', 'Minecraft 帮助中心', btn('打开', 'external', { 'data-key': 'help' }))}{' '}
      </section>
    )
  }
}

function formatTrafficGb(rawBytes: number) {
  if (!Number.isFinite(rawBytes) || rawBytes <= 0) return '0 MB'
  const gb = rawBytes / (1024 ** 3)
  if (gb >= 1) return `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`
  return `${Math.max(1, Math.round(rawBytes / (1024 ** 2)))} MB`
}

function viewMultiplayer() {
  const room = ui.room || { host: [], local: [] }
  const hosted = room.host.find((item) => item.instance === visibleSelectedId()) || room.host[0]
  const ip = room.local.includes(ui.localAddress) ? ui.localAddress : room.local[0] || ''
  const code = hosted && ip ? ip + ':' + hosted.port : ''
  const sk = ui.sakura
  const skState = sk?.state || 'idle'
  const isDownloading = Boolean(sk?.downloading || skState === 'downloading')
  const isStarting = skState === 'starting'
  const isRunning = skState === 'running'
  const isTunnelLive = isRunning || isStarting
  const current = selected()
  const activeTab = ui.mpTab

  const tcpTunnels = (sk?.tunnels || []).filter((t) => t.tunnelType === 'tcp')
  const userLevel = sk?.user?.groupLevel ?? 0
  const unverified = Boolean(sk?.user && sk.user.realname === 0)
  const rawCreatable = (sk?.nodes || []).filter((n) => n.allowCreate && !n.offline)
  const usableNodes = rawCreatable.filter((n) => n.vip <= userLevel && (!unverified || !n.mainland))
  const creatableNodes = usableNodes.length ? usableNodes : rawCreatable
  const selectedTunnel = tcpTunnels.find((t) => t.id === ui.sakuraSelectedTunnel) || tcpTunnels[0]
  const effectivePort = ui.sakuraLocalPort || (hosted ? String(hosted.port) : String(selectedTunnel?.localPort || 25565))
  const showCreateBox = ui.sakuraCreating || (Boolean(sk?.hasToken && sk?.user) && tcpTunnels.length === 0)

  const engineTag = isDownloading
    ? `正在下载 frpc ${sk?.downloadProgress ?? 0}%`
    : sk?.installed
      ? `frpc ${sk.frpcVersion || 'SakuraFrp'}`
      : 'SakuraFrp · 首次启动自动下载 frpc'

  const mpTabs: ReadonlyArray<['host' | 'guest' | 'lan', string, boolean]> = [
    ['host', '开启樱花穿透', isTunnelLive],
    ['guest', '加入好友房间', false],
    ['lan', '局域网直连', Boolean(code)],
  ]

  return (
    <div class="mp-cockpit">
      <div class="card mp-status-bar">
        <div class="mp-status-left">
          <span
            class={
              'mp-status-dot' +
              (isRunning || sk?.installed ? ' is-ok' : isDownloading || isStarting ? ' is-busy' : '')
            }
            aria-hidden="true"
          />
          <strong class="mp-status-title">樱花联机 · SakuraFrp</strong>
          <span class="mp-engine-tag">{text(engineTag)}</span>
        </div>
        <div class="mp-status-right">
          {sk?.hasToken && sk.user ? (
            <>
              <span class="sk-user-chip">
                <strong>{text(sk.user.name)}</strong>
                <span class="muted">· {text(sk.user.groupName)}</span>
                {sk.user.trafficRemain > 0 ? (
                  <span class="muted mono">· 剩 {formatTrafficGb(sk.user.trafficRemain)}</span>
                ) : null}
              </span>
              {btn('刷新', 'sakura-refresh', { disabled: ui.sakuraBusy }, 'ghost')}
              {btn('解绑', 'sakura-logout', { disabled: ui.sakuraBusy }, 'ghost danger')}
            </>
          ) : (
            <>
              <span class="muted">公网地址直连 ·</span>
              <strong>好友免装任何客户端</strong>
            </>
          )}
        </div>
      </div>

      <section class="card mp-cockpit-card">
        <div class="mp-seg-tabs" role="tablist" aria-label="联机模式">
          {mpTabs.map(([id, label, live]) => (
            <button
              type="button"
              role="tab"
              class={'mp-seg-tab' + (activeTab === id ? ' is-active' : '')}
              aria-selected={activeTab === id}
              data-action="mp-tab"
              data-id={id}
            >
              {live ? <span class="mp-seg-dot" aria-hidden="true" /> : null}
              <span>{label}</span>
            </button>
          ))}
        </div>

        {activeTab === 'host' ? (
          <div class="mp-tab-panel">
            <div class="mp-panel-head">
              <h2>作为房主开启樱花穿透</h2>
              <p class="muted small">
                绑定自己的 SakuraFrp 访问密钥，将本地 Minecraft 局域网端口映射为公网地址；退出启动器自动清理 frpc 进程。
              </p>
            </div>

            {!sk?.hasToken ? (
              <form data-form="sakura-login" class="mp-guest-form">
                <ol class="mp-steps">
                  <li>
                    <span class="mp-step-num">1</span>
                    <span>登录樱花官网 →「用户信息」复制<strong>访问密钥（Token）</strong></span>
                  </li>
                  <li>
                    <span class="mp-step-num">2</span>
                    <span>粘贴到下方绑定（仅经 Windows DPAPI 加密存于本机）</span>
                  </li>
                  <li>
                    <span class="mp-step-num">3</span>
                    <span>选择或一键新建 TCP 隧道即可开启公网联机</span>
                  </li>
                </ol>

                <div class="mp-input-wrap">
                  <input
                    id="sakura-token"
                    name="token"
                    type="password"
                    class="mono mp-room-input"
                    value={text(ui.sakuraTokenDraft)}
                    data-field="sakuraTokenDraft"
                    placeholder="粘贴 SakuraFrp 访问密钥（Token）"
                    disabled={ui.sakuraBusy}
                    required
                  />
                  <button
                    type="button"
                    class="mp-paste-btn"
                    data-action="paste-sakura-token"
                    disabled={ui.sakuraBusy}
                  >
                    粘贴
                  </button>
                </div>

                {sk?.error ? <p class="small notice-error" role="alert">{text(sk.error)}</p> : null}
                <p class="notice-error form-error" role="alert" hidden />

                <div class="mp-actions">
                  <button type="submit" class="primary" disabled={ui.sakuraBusy}>
                    {ui.sakuraBusy ? pixelLoader('验证中', true) : '绑定访问密钥'}
                  </button>
                  {btn('去樱花面板获取密钥 ↗', 'sakura-open-panel', {}, 'secondary')}
                </div>
              </form>
            ) : isTunnelLive ? (
              <>
                <div class={'mp-state-box ' + (isRunning ? 'is-live' : 'is-accent')}>
                  <div class="mp-state-head">
                    <span class="mp-state-label">
                      <span class={'mp-pulse-dot ' + (isRunning ? 'is-ok' : 'is-accent')} aria-hidden="true" />
                      {isRunning
                        ? `穿透已就绪 · ${sk.activeTunnelName || 'TCP 隧道'}`
                        : `正在连接樱花节点 · ${sk.activeNodeName || '请稍候'}…`}
                    </span>
                    <span class="mp-state-mono">
                      {text(`${sk.activeNodeName || 'SakuraFrp'} · 127.0.0.1:${sk.localPort || effectivePort}`)}
                    </span>
                  </div>

                  {sk.publicAddress ? (
                    <div class="mp-code-row">
                      <input
                        class="grow mono mp-code-input"
                        id="sakura-public-addr"
                        value={text(sk.publicAddress)}
                        readonly
                      />
                      {btn('复制联机地址', 'copy', { 'data-text': sk.publicAddress }, 'primary')}
                    </div>
                  ) : null}

                  <p class="small muted mp-state-desc">
                    请确保已在游戏单人存档中按 <kbd class="mp-kbd">ESC</kbd> → <strong>「对局域网开放」</strong>（端口{' '}
                    <span class="mono">{text(sk.localPort || effectivePort)}</span>）。好友无需装樱花，直接输入上方地址即可进服。
                  </p>

                  {sk.logs.length ? (
                    <div class="sk-logs-wrap">
                      <button type="button" class="ghost sk-logs-toggle" data-action="sakura-toggle-logs">
                        {ui.sakuraShowLogs ? '收起运行日志' : `查看 frpc 运行日志（${sk.logs.length} 条）`}
                      </button>
                      {ui.sakuraShowLogs ? (
                        <pre class="sk-logs mono">{text(sk.logs.join('\n'))}</pre>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {sk.error ? <p class="small notice-error" role="alert">{text(sk.error)}</p> : null}

                <div class="mp-actions">
                  {btn(
                    current?.running ? '游戏运行中' : '启动当前实例',
                    'launch',
                    { disabled: !current || current.running || state.launching },
                    'secondary',
                  )}
                  {btn('停止穿透', 'sakura-stop', { disabled: ui.sakuraBusy }, 'ghost danger')}
                </div>
              </>
            ) : (
              <>
                {sk.user?.banned ? (
                  <p class="small notice-error" role="alert">{text(sk.user.banned)}</p>
                ) : null}
                {unverified ? (
                  <p class="small muted">
                    当前樱花账号尚未完成实名认证，暂无法使用中国内地节点；可先选海外节点，或前往樱花面板完成实名认证。
                  </p>
                ) : null}

                <div class="sk-port-bar">
                  <div class="sk-port-left">
                    <label for="sakura-local-port" class="sk-section-label">本地游戏端口</label>
                    <input
                      id="sakura-local-port"
                      type="number"
                      min="1"
                      max="65535"
                      class="mono sk-port-input"
                      value={text(effectivePort)}
                      data-field="sakuraLocalPort"
                      placeholder="25565"
                    />
                  </div>
                  <div class="sk-port-right">
                    {hosted ? (
                      <button
                        type="button"
                        class="secondary sk-lan-detect"
                        data-action="sakura-use-lan-port"
                        data-port={String(hosted.port)}
                      >
                        <span class="mp-pulse-dot is-ok" aria-hidden="true" />
                        <span>检测到局域网端口 {hosted.port} · 点击填入</span>
                      </button>
                    ) : (
                      <span class="small muted">启动游戏点「对局域网开放」后将自动侦测端口</span>
                    )}
                  </div>
                </div>

                <div class="sk-section-head">
                  <span class="sk-section-label">
                    选择 TCP 隧道{tcpTunnels.length ? `（${tcpTunnels.length} 条）` : ''}
                  </span>
                  <div class="row">
                    {btn(showCreateBox && tcpTunnels.length ? '收起新建' : '+ 新建隧道', 'sakura-toggle-create', { disabled: ui.sakuraBusy }, 'secondary')}
                  </div>
                </div>

                {showCreateBox ? (
                  <form data-form="sakura-create-tunnel" class="sk-create-box">
                    <div class="sk-create-grid">
                      <div class="field">
                        <label for="sakura-new-node">穿透节点</label>
                        {select(
                          creatableNodes.length
                            ? creatableNodes.map((n) => [
                                String(n.id),
                                `${n.name}${n.vip > userLevel ? ` [需VIP${n.vip}]` : ''}${n.allowGame ? ' [公开多线]' : n.mainland ? ' [内地]' : ' [海外]'}${n.load > 0 ? ` · 负载 ${Math.round(n.load)}%` : ''}`,
                              ])
                            : [['0', '暂无可创建节点（请刷新或前往官网）']],
                          String(ui.sakuraNewNodeId || creatableNodes[0]?.id || 0),
                          { id: 'sakura-new-node', name: 'nodeId', 'data-field': 'sakuraNewNodeId' },
                        )}
                      </div>
                      <div class="field">
                        <label for="sakura-new-name">隧道名称</label>
                        <input
                          id="sakura-new-name"
                          name="name"
                          value={text(ui.sakuraNewName)}
                          data-field="sakuraNewName"
                          placeholder="pizza-mc（仅英文/数字/-）"
                          maxlength="24"
                        />
                      </div>
                    </div>
                    <input type="hidden" name="localPort" value={text(effectivePort)} />
                    <p class="small muted sk-rule-note">
                      仅限熟人联机；若对外公开招募玩家，请务必选择标注「公开多线」的节点以遵守樱花使用规则。
                    </p>
                    <p class="notice-error form-error" role="alert" hidden />
                    <div class="row wrap">
                      <button type="submit" class="secondary" disabled={ui.sakuraBusy || !creatableNodes.length}>
                        {ui.sakuraBusy ? pixelLoader('创建中', true) : '创建 TCP 隧道'}
                      </button>
                    </div>
                  </form>
                ) : null}

                {tcpTunnels.length ? (
                  <div class="sk-tunnel-list" role="radiogroup" aria-label="SakuraFrp TCP 隧道">
                    {tcpTunnels.map((t) => {
                      const picked = selectedTunnel?.id === t.id
                      return (
                        <div class={'sk-tunnel-row' + (picked ? ' is-selected' : '')} key={t.id}>
                          <button
                            type="button"
                            class="sk-tunnel-pick"
                            data-action="sakura-pick-tunnel"
                            data-id={String(t.id)}
                            aria-pressed={picked}
                          >
                            <span class="sk-radio-dot" aria-hidden="true" />
                            <span class="sk-tunnel-main">
                              <span class="sk-tunnel-title">
                                <strong>{text(t.name || `隧道 #${t.id}`)}</strong>
                                <span class="sk-node-tag">{text(t.nodeName)}</span>
                                {t.mcAutoDetect ? <span class="sk-node-tag">自动侦测 MC</span> : null}
                                {t.online ? <span class="sk-online-tag">在线</span> : null}
                              </span>
                              <span class="sk-tunnel-meta mono muted">
                                {text(t.remoteAddress || `远程 ${t.remote}`)} · 本地 :{t.localPort}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            class="ghost danger sk-tunnel-del"
                            data-action="sakura-delete-tunnel"
                            data-id={String(t.id)}
                            data-name={t.name}
                            disabled={ui.sakuraBusy || t.lockDelete}
                            title={t.lockDelete ? '该隧道已锁定删除' : '删除隧道'}
                          >
                            删除
                          </button>
                        </div>
                      )
                    })}
                  </div>
                ) : !ui.sakuraBusy ? (
                  <p class="small muted">账号下还没有可用的 TCP 隧道，请在上方选择一个节点快速创建。</p>
                ) : null}

                {sk.error ? <p class="small notice-error" role="alert">{text(sk.error)}</p> : null}

                {sk.logs.length && skState === 'error' ? (
                  <div class="sk-logs-wrap">
                    <button type="button" class="ghost sk-logs-toggle" data-action="sakura-toggle-logs">
                      {ui.sakuraShowLogs ? '收起错误日志' : `查看 frpc 日志（${sk.logs.length} 条）`}
                    </button>
                    {ui.sakuraShowLogs ? <pre class="sk-logs mono">{text(sk.logs.join('\n'))}</pre> : null}
                  </div>
                ) : null}

                <div class="mp-actions">
                  <button
                    type="button"
                    class="primary mp-cta-full"
                    data-action="sakura-start"
                    data-id={String(selectedTunnel?.id || 0)}
                    disabled={ui.sakuraBusy || isDownloading || !selectedTunnel}
                  >
                    {isDownloading
                      ? pixelLoader(`下载 frpc 中 ${sk.downloadProgress ?? 0}%`, true)
                      : ui.sakuraBusy
                        ? pixelLoader('启动中', true)
                        : '开启穿透房间'}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : activeTab === 'guest' ? (
          <div class="mp-tab-panel">
            <div class="mp-panel-head">
              <h2>输入地址加入好友房间</h2>
              <p class="muted small">
                好友开启樱花穿透后，你无需注册或下载任何客户端，直接粘贴对方分享的公网地址即可直连进服。
              </p>
            </div>

            <form data-form="join" class="mp-guest-form">
              <div class="mp-input-wrap">
                <input
                  id="sakura-join-addr"
                  name="address"
                  class="mono mp-room-input"
                  value={text(ui.joinAddress)}
                  data-field="joinAddress"
                  placeholder="例如 cn-hb-sy-1.natfrp.cloud:45678"
                  required
                />
                <button type="button" class="mp-paste-btn" data-action="paste-join-address">
                  粘贴
                </button>
              </div>

              {current ? (
                <div class="mp-instance-bar">
                  <span class="muted">将使用实例</span>
                  <span class="mp-instance-picked">
                    <strong>{text(current.name)}</strong>
                    <span class="home-server-version">{text(current.version)}</span>
                  </span>
                </div>
              ) : (
                <div class="mp-instance-bar">
                  <span class="muted">尚未选择游戏实例，请先前往首页或下载页安装实例</span>
                </div>
              )}

              {ui.roomStatus ? (
                <p class="small muted">
                  {ui.roomStatus === '正在检测 TCP 连接…'
                    ? pixelLoader('正在检测 TCP 连接', true)
                    : text(ui.roomStatus)}
                </p>
              ) : null}
              <p class="notice-error form-error" role="alert" hidden />

              <div class="mp-actions">
                <button
                  type="submit"
                  class="primary mp-cta-full"
                  disabled={!current || current.running || state.launching}
                >
                  {current?.running ? '游戏运行中' : '一键启动并进服'}
                </button>
                {btn('检测连接', 'probe', { disabled: !ui.joinAddress.trim() }, 'secondary')}
              </div>
            </form>
          </div>
        ) : (
          <div class="mp-tab-panel">
            <div class="mp-panel-head">
              <h2>同局域网直连</h2>
              <p class="muted small">同一路由器或已有虚拟局域网时，直接通过本机 IP 与端口互通。</p>
            </div>
            <div class="mp-lan-grid">
              <div class="mp-lan-col">
                <h3>本机局域网广播</h3>
                <p class="muted small">启动实例并在游戏内点「对局域网开放」，会自动识别端口并生成可分享地址。</p>
                {room.local.length > 1 ? (
                  <div class="field">
                    <label for="room-interface">局域网网卡</label>
                    {select(
                      room.local.map((address) => [address, address]),
                      ip,
                      { id: 'room-interface', 'data-field': 'localAddress' },
                    )}
                  </div>
                ) : null}
                <div class="field">
                  <label for="room-code">局域网地址</label>
                  <div class="row">
                    <input class="grow mono" id="room-code" value={text(code)} placeholder="等待游戏开放局域网" readonly />
                    {btn('复制', 'copy', { 'data-text': code, disabled: !code })}
                  </div>
                </div>
              </div>

              <form data-form="join" class="mp-lan-col">
                <h3>直连 IP / 端口</h3>
                {textInput('服务器或局域网地址', 'join-address', {
                  name: 'address',
                  value: ui.joinAddress,
                  'data-field': 'joinAddress',
                  placeholder: '192.168.1.10:25565',
                  required: true,
                })}
                <div class="row wrap">
                  {btn('检测连接', 'probe')}
                  <button
                    type="submit"
                    class="primary"
                    disabled={!current || current.running || state.launching}
                  >
                    启动并加入
                  </button>
                </div>
                <p class="small muted">
                  {ui.roomStatus === '正在检测 TCP 连接…'
                    ? pixelLoader('正在检测 TCP 连接', true)
                    : text(ui.roomStatus || (room.local.length ? `本机 IP：${ip}` : '暂无可用的局域网接口'))}
                </p>
                <p class="notice-error form-error" role="alert" hidden />
              </form>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

function view(
  openModpack: (project: ResourceProject) => void,
  setHomeExplore: (expanded: boolean) => void = () => {},
) {
  const route = ui.route
  if (route === 'home') return viewHome(openModpack, setHomeExplore)
  if (route === 'news') return <section class="news-page">{heading('社区新闻', 'home')}<NewsFeed /></section>
  if (route === 'instances') return viewInstances()
  if (route === 'accounts') return viewAccounts()
  if (route.startsWith('instance-')) return viewInstance(route.slice(9))
  if (route.startsWith('download-')) return viewDownload(route.slice(9))
  if (route.startsWith('settings-')) return viewSettings(route.slice(9))
  return viewHome(openModpack, setHomeExplore)
}

export {
  account,
  accountAvatar,
  btn,
  catalogueRows,
  catalogueStatus,
  currentInstance,
  downloadMetrics,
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
  view,
  viewAccountPanel,
}
