import type { SkinAccount } from './skin-types'
import type { Task } from './tasks'

export type VersionType = 'release' | 'snapshot' | 'old_alpha' | 'old_beta'
export type VersionFilter = 'all' | 'release' | 'snapshot' | 'old'
export type Loader = 'vanilla' | 'fabric' | 'forge' | 'neoforge' | 'optifine' | 'quilt'
export type ResourceType = 'mod' | 'modpack' | 'datapack' | 'resourcepack' | 'shader'
export type ResourceSite = 'modrinth' | 'curseforge'
export type CatalogueSort = '' | 'downloads' | 'updated' | 'newest' | 'follows'

export interface GameVersion {
  id: string
  type: VersionType
  releaseTime: string
}

export interface GameManifest {
  latest: { release: string; snapshot: string }
  versions: GameVersion[]
}

export interface Instance {
  id: string
  name: string
  version: string
  loader: Loader
  loaderVersion?: string
  javaMajor?: number
  java?: string
  memory?: number
  isolation?: boolean
  jvm?: string
  gameArgs?: string
  joinServer?: string
  directory: string
  running?: boolean
  stopping?: boolean
  played?: string
  recentPlay?: Omit<RecentPlay, 'instance'>
  playtimeMs?: number
  playStartedAt?: number | null
  pack?: { release?: string; format: string; platform?: string; project?: string; releaseId?: string }
  packBackup?: { release?: string; version: string; created: string }
  packUpdate?: { versionId: string; number: string }
  packRecoveryNeeded?: boolean
  external?: boolean
  dirId?: string
  dirLabel?: string
}

export interface GameDir {
  id: string
  path: string
  label: string
  error?: string
  kind?: 'root' | 'parent' | 'empty'
  shared?: boolean
  count: number
  roots: number
}

export interface GameDirHint {
  path: string
  label: string
  count: number
  roots: number
}

export interface RecentPlay {
  kind: 'world' | 'server'
  target: string
  title: string
  time: number
  instance: string
}

export type NewsSource = 'mojang' | 'java' | 'modrinth'

export interface NewsItem {
  id: string
  source: NewsSource
  title: string
  time: number
  summary: string
  image: string
  link: string
  type?: 'release' | 'snapshot' | 'preview' | 'candidate'
  patch?: string
  body?: string
}

export interface NewsSnapshot {
  items: NewsItem[]
  unavailable: NewsSource[]
}

export interface PublicServer {
  id: string
  slug?: string
  url?: string
  address: string
  kind: 'vanilla' | 'modpack'
  name: string
  summary: string
  icon: string
  online: number | null
  max: number | null
  games: string[]
  recommended: string
  pack: { project: string; version: string; name: string } | null
}

export interface PublicServerDetails extends PublicServer {
  version: string
  loader: Loader | ''
  release: string
  packUnavailable?: string
}

export interface LaunchSettings {
  theme: 'light' | 'dark' | 'system'
  accent: string
  background: 'glass' | 'solid' | 'image'
  bgMotion?: string
  navPosition?: 'top' | 'bottom'
  onboardingDone?: boolean
  lastSeenVersion?: string
  homeTitle: string
  source: string
  threads: number
  checkUpdates: boolean
  updateFeed: string
  java: string
  installRoot?: string
  memoryMode: 'auto' | 'manual'
  memory: number
  windowMode: string
  windowWidth: number
  windowHeight: number
  launchVisibility: string
  defaultIsolation: string
  launchPriority: string
  jvm: string
  gameArgs: string
  bigScreen?: boolean
  wallpaperPauseOnGame?: boolean
}

export interface WallpaperPropertyOption {
  label: string
  value: string
}

export interface WallpaperPropertyDef {
  key: string
  propType:
    | 'slider'
    | 'bool'
    | 'combo'
    | 'color'
    | 'textinput'
    | 'file'
    | 'scenetexture'
    | 'text'
    | 'group'
    | string
  text: string
  value: unknown
  order: number
  min?: number | null
  max?: number | null
  step?: number | null
  precision?: number | null
  fraction?: boolean
  condition?: string
  options?: WallpaperPropertyOption[]
}

export type WallpaperSettingsMap = Record<string, unknown>

export interface WallpaperItem {
  id: string
  title: string
  source: 'we' | 'local' | string
  kind: 'video' | 'image' | 'web' | 'scene' | string
  filePath: string
  previewPath: string
  mediaUrl: string
  previewUrl: string
  workshopId: string
  supportsAudioProcessing?: boolean
  properties?: WallpaperPropertyDef[]
}

export interface WallpaperLibrary {
  items: WallpaperItem[]
  steamDetected: boolean
  weDetected: boolean
  currentWeId: string | null
  selectedId: string
  settings?: Record<string, WallpaperSettingsMap>
}

export type Account = SkinAccount & { clientId?: string }
export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'error'
export type UpdateInfo = {
  configured: boolean
  status?: UpdateStatus
  available?: boolean
  canAutoInstall?: boolean
  version?: string
  releaseDate?: string
  releaseNotes?: string
  url?: string
  feed?: string
  activeSource?: string
  progress?: number
  bytesPerSecond?: number
  transferred?: number
  total?: number
  error?: string
  changed?: boolean
}
export interface KeybindOverride {
  value: string
  defaultValue?: string
  modified?: boolean
  label?: string
  enLabel?: string
  source?: string
  enSource?: string
  modId?: string
  aliases?: string[]
  isMod?: boolean
  clearedBy?: string | null
}

export interface KeybindIssue {
  id: string
  keyId: string
  label: string
  boundValue: string
  instanceId: string
  instanceName: string
  candidateKey?: string | null
  similarity?: number | null
  candidateValue?: string | null
}

export interface KeybindSyncSummary {
  syncedAt: string
  instances: number
  applied: number
  unboundConflicts: number
  issuesFound: number
}

export interface KeybindConfig {
  enabled: boolean
  syncFromGame?: boolean
  autoUnbindConflicts?: boolean
  overrides: Record<string, KeybindOverride>
  issues: KeybindIssue[]
  ignoredPerInstance?: Record<string, string[]>
  lastSync?: KeybindSyncSummary | null
}

export interface ScannedModKey {
  keyId: string
  label: string
  enLabel?: string
  source: string
  enSource?: string
  modId?: string
  value: string
  instanceId: string
  instanceName: string
}

export interface LauncherState {
  instances: Instance[]
  gameDirs?: GameDir[]
  gameDirHints?: GameDirHint[]
  selected: string | null
  accounts: Account[]
  account: string | null
  settings: LaunchSettings
  keybinds?: KeybindConfig
  dailyPlaytime?: Record<string, number>
  jobs: Task[]
  paused: boolean
  sequence: number
  launching: boolean
  version: string
  windowMaximized: boolean | null
  updateInfo?: UpdateInfo | null
  login?: {
    id: string
    status: 'starting' | 'waiting' | 'verifying' | 'saving' | 'done' | 'failed' | 'cancelled'
    error?: string
  } | null
}

export interface ResourceMetrics {
  games?: string[]
  downloads?: number
  updated?: string
  source: string
}
export interface ResourceProject extends ResourceMetrics {
  id: string
  platform: ResourceSite
  type?: ResourceType
  title: string
  rawTitle?: string
  abbr?: string
  wikiUrl?: string
  slug?: string
  description?: string
  rawDescription?: string
  icon?: string
  published?: string
  gallery?: string[]
  follows?: number
  tags: string[]
  categories?: string[]
}
export interface ResourceVersion extends ResourceMetrics {
  id: string
  name?: string
  number: string
  type: string
  games: string[]
  downloadable: boolean
  updated?: string
  loaders?: string[]
  dependencies?: string[]
  changelog?: string
}
export interface ProjectGalleryItem {
  url: string
  title?: string
  description?: string
  featured?: boolean
}
export interface ProjectDetail {
  id: string
  slug: string
  title: string
  description: string
  body: string
  downloads: number
  followers: number
  published: string
  updated: string
  clientSide: string
  serverSide: string
  license: string
  loaders: string[]
  gameVersions: string[]
  categories: string[]
  sourceUrl: string
  issuesUrl: string
  wikiUrl: string
  discordUrl: string
  author: string
  gallery: ProjectGalleryItem[]
}

export type PackRelease = Pick<ResourceVersion, 'id' | 'number' | 'games' | 'loaders' | 'updated'> & {
  changelog: string
  format: 'html' | 'markdown'
}
export interface InstalledDepStatus {
  installed: boolean
  enabled: boolean
  version: string
  file: string
}
export interface DepVersionPickerState {
  key: string
  loading: boolean
  error: string
  versions: ResourceVersion[]
  requestId: number
}
export interface CatalogueDrawerState {
  key: string
  project: ResourceProject
  alternate?: ResourceProject
  instanceId: string
  worldId: string
  worlds: { id: string; name: string }[]
  worldsLoading: boolean
  worldsError: string
  versions: ResourceVersion[]
  dependencies: ResourceProject[]
  depInstalled: Record<string, InstalledDepStatus> | null
  depPicker: DepVersionPickerState | null
  depsLoading: boolean
  versionSource: ResourceProject
  loading: boolean
  error: string
  requestId: number
  sourcePlatform: ResourceSite
}
export interface CatalogueEntry {
  query: string
  version: string
  category: string
  categories: string[]
  loader: string
  sort: CatalogueSort
  platform: '' | ResourceSite
  results: Map<string, ResourceProject>
  alternateProjects: Map<ResourceProject, ResourceProject>
  projects: ResourceProject[]
  drawer?: CatalogueDrawerState | null
  scroll: number
  started: boolean
  loading: boolean
  sources: Record<ResourceSite, { offset: number; total: number | null; error: string }>
}
export interface CatalogueTab {
  draft: string
  cache: Map<string, CatalogueEntry>
  entry: CatalogueEntry
}

export interface PackPreview {
  id?: string
  error?: string
  label?: string
  name: string
  suggested: string
  format: string
  verified: boolean
  release?: string
  version: string
  loader: Loader
  loaderVersion?: string
  conflict?: boolean
  targets: { id: string; name: string; version: string; loader: Loader; release?: string }[]
}
export interface LocalMod {
  id: string
  title: string
  name?: string
  cnTitle?: string
  version: string
  description: string
  loader?: string
}
export interface InstalledFile {
  name: string
  enabled: boolean
  size: number
  mtimeMs: number
  mods?: LocalMod[]
}
export interface JavaRuntime {
  location: string
  version: string
  managed: boolean
}
export interface LaunchInfo {
  total: number
  available: number
  limit: number
  recommended: number
}
export interface RoomInfo {
  host: { instance: string; port: number }[]
  local: string[]
}
export interface SakuraUser {
  id: number
  name: string
  groupName: string
  groupLevel: number
  speed: string
  tunnelsLimit: number
  realname: number
  trafficUsed: number
  trafficRemain: number
  banned?: string | null
}
export interface SakuraNode {
  id: number
  name: string
  host: string
  description: string
  vip: number
  flag: number
  allowCreate: boolean
  allowGame: boolean
  mainland: boolean
  offline: boolean
  load: number
}
export interface SakuraTunnel {
  id: number
  name: string
  tunnelType: string
  nodeId: number
  nodeName: string
  nodeHost: string
  localIp: string
  localPort: number
  remote: string
  remoteAddress: string
  online: boolean
  status: number
  statusReason: string
  note: string
  extra: string
  mcAutoDetect: boolean
  lockEdit: boolean
  lockDelete: boolean
}
export interface SakuraState {
  installed: boolean
  frpcVersion: string
  hasToken: boolean
  downloading: boolean
  downloadProgress?: number | null
  state: string
  running: boolean
  activeTunnelId?: number | null
  activeTunnelName?: string | null
  activeNodeName?: string | null
  localPort?: number | null
  publicAddress?: string | null
  user?: SakuraUser | null
  tunnels: SakuraTunnel[]
  nodes: SakuraNode[]
  logs: string[]
  error?: string | null
}
export interface SavedServer {
  index: number
  name: string
  address: string
  icon: string
  resources: 'ask' | 'always' | 'never'
}
export interface ServerList {
  revision: string
  servers: SavedServer[]
}
export interface ServerGroup extends ServerList {
  id: string
  name: string
  version: string
  loader: Loader
  locked: boolean
  error?: string
}
export interface ServerStatus {
  online: number
  max: number | null
  name?: string
  icon?: string
}
export interface JobProgress extends Partial<Pick<Task, 'progress' | 'detail' | 'speed' | 'remaining' | 'transfer'>> {
  id: string
  sequence: number
  steps: (Partial<NonNullable<Task['steps']>[number]> & { index: number })[]
}

interface LauncherResults {
  state: LauncherState
  manifest: GameManifest
  loaderVersions: { id: string; stable: boolean }[]
  projectSearch: { results: ResourceProject[]; total: number; consumed: number }
  projectVersions: ResourceVersion[]
  projectDetail: ProjectDetail
  openExternalUrl: { ok: boolean }
  projectDependencies: ResourceProject[]
  checkInstalledDeps: Record<string, InstalledDepStatus>
  projectAlternate: ResourceProject | null
  projectAlternates: Record<string, ResourceProject>
  projectIcon: string
  cachedNews: NewsSnapshot
  refreshNews: NewsSnapshot
  newsPatchNotes: string
  newsPatchNotesHtml: string
  fileArtwork: string
  instanceArtwork: string
  taskArtwork: string
  files: InstalledFile[]
  modMetadata: Pick<InstalledFile, 'name' | 'mtimeMs' | 'size' | 'mods'>[]
  instanceWorlds: { id: string; name: string }[]
  roomInfo: RoomInfo
  sakuraState: SakuraState
  sakuraLogin: SakuraState
  sakuraLogout: SakuraState
  sakuraRefresh: SakuraState
  sakuraCreateTunnel: SakuraState
  sakuraDeleteTunnel: SakuraState
  sakuraStart: SakuraState
  sakuraStop: SakuraState
  recentPlay: RecentPlay | null
  searchPublicServers: { results: PublicServer[]; next: number | null }
  publicServerDetails: PublicServerDetails
  installPublicServer: string
  serverOverview: ServerGroup[]
  editInstanceServers: ServerList
  serverStatus: ServerStatus | null
  launchInfo: LaunchInfo
  listJava: JavaRuntime[]
  downloadProject: string
  installLoader: string
  packVersions: ResourceVersion[]
  packRelease: PackRelease
  changePackVersion: string
  restorePack: string
  pickPacks: PackPreview[]
  importPacks: { id: string; error?: string; task?: string }[]
  supplyPackFiles: { task?: string; remaining: string[] }
  pickOptifine: string | null
  retry: string | null
  pickJava: boolean
  pickBackground: boolean
  background: string
  addFiles: number
  exportPack: boolean
  backup: boolean
  clearCache: { clearedBytes: number }
  addGameDir: GameDir | null
  rescanGameDirs: GameDir[]
  probeGameDir: { writable: boolean; error?: string }
  pickInstallDir: GameDir | null
  pickInstallRoot: GameDir | null
  removeGameDir: GameDir[]
  detectGameDirs: GameDirHint[]
  mountGameDirs: GameDir[]
  launcherLog: { log: string; path: string }
  probe: boolean
  crashReport: { finding: string; log: string; hasGameLog?: boolean }
  update: UpdateInfo
  updateDownload: UpdateInfo
  updateInstall: { installing: boolean }
  keybindsConfig: KeybindConfig
  keybindsSet: { keybinds: KeybindConfig; cleared: string[] }
  keybindsKeepOnly: { keybinds: KeybindConfig; cleared: string[] }
  keybindsRestore: KeybindConfig
  keybindsResetAll: KeybindConfig
  keybindsSyncAll: { keybinds: KeybindConfig; summary: KeybindSyncSummary }
  keybindsAutoImportMods: { keybinds: KeybindConfig; added: number; refreshed: number; total: number }
  keybindsScanMods: ScannedModKey[]
  keybindsImportMods: { keybinds: KeybindConfig; added: number; cleared: string[] }
  keybindsResolveIssue: { keybinds: KeybindConfig; message: string }
  wallpapersList: WallpaperLibrary
  wallpaperSelect: { selectedId: string }
  wallpaperSyncWe: { library: WallpaperLibrary; message: string }
  wallpaperImportLocal: { library: WallpaperLibrary; message: string } | null
  wallpaperDeleteLocal: WallpaperLibrary
  wallpaperUpdateSettings: { id: string; values: WallpaperSettingsMap }
  wallpaperPickPropertyFile: { path: string } | null
  weStageOpen: { active: boolean }
  weStageSnapshot: { dataUrl: string | null }
  weStageClose: { active: boolean }
}

export type LauncherCall = <K extends string>(
  action: K,
  payload?: object,
) => Promise<K extends keyof LauncherResults ? LauncherResults[K] : void>

export interface LauncherBridge {
  call: LauncherCall
  inspectDroppedPacks(files: File[]): Promise<PackPreview[]>
  onState(update: (next: LauncherState) => void): void
  onJobProgress(update: (next: JobProgress) => void): void
  onNotice(update: (notice: { title: string; detail?: string; error?: boolean }) => void): void
}
