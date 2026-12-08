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
export interface LauncherState {
  instances: Instance[]
  gameDirs?: GameDir[]
  gameDirHints?: GameDirHint[]
  selected: string | null
  accounts: Account[]
  account: string | null
  settings: LaunchSettings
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
  version: string
  description: string
  loader: string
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
export interface TerracottaProfile {
  name: string
  kind: string
  vendor: string
}
export interface TerracottaState {
  installed: boolean
  version: string
  running: boolean
  downloading: boolean
  downloadProgress?: number | null
  state: string
  room?: string | null
  guestUrl?: string | null
  difficulty?: string | null
  profiles: TerracottaProfile[]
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
  projectDependencies: ResourceProject[]
  checkInstalledDeps: Record<string, InstalledDepStatus>
  projectAlternate: ResourceProject | null
  projectAlternates: Record<string, ResourceProject>
  projectIcon: string
  cachedNews: NewsSnapshot
  refreshNews: NewsSnapshot
  newsPatchNotes: string
  fileArtwork: string
  instanceArtwork: string
  taskArtwork: string
  files: InstalledFile[]
  modMetadata: Pick<InstalledFile, 'name' | 'mtimeMs' | 'size' | 'mods'>[]
  instanceWorlds: { id: string; name: string }[]
  roomInfo: RoomInfo
  terracottaState: TerracottaState
  terracottaHost: TerracottaState
  terracottaGuest: TerracottaState
  terracottaStop: TerracottaState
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
