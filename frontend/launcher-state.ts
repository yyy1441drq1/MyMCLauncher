import type {
  CatalogueEntry,
  CatalogueTab,
  GameManifest,
  InstalledFile,
  JavaRuntime,
  LauncherState,
  LaunchInfo,
  Loader,
  ResourceProject,
  ResourceSite,
  ResourceType,
  RoomInfo,
  SakuraState,
  VersionFilter,
} from './launcher-types'

export let state: LauncherState
export function replaceSnapshot(snapshot: LauncherState) {
  state = snapshot
}

export let pendingInstanceSelection: { id: string } | null = null
export function setPendingInstanceSelection(selection: { id: string } | null) {
  pendingInstanceSelection = selection
}

export const catalogueSourceNames = { modrinth: 'Modrinth', curseforge: 'CurseForge' }
export const catalogueTabs = new Map<string, CatalogueTab>()
const projectLoaders = new Set(['fabric', 'forge', 'neoforge', 'quilt', 'liteloader', 'rift'])
const cleanTitle = (value?: string | null, type?: ResourceType) => {
  let s = (value ?? '').replace(/[™®©]/g, '').normalize('NFKC').toLowerCase()
  // Strip trailing loader tags like "(Fabric/Forge/NeoForge)" or "[FORGE]"
  s = s.replace(/\s*[\(\[][^)\]]*(?:fabric|forge|neoforge|quilt)[^)\]]*[\)\]]/gi, '')
  if (type === 'shader') s = s.replace(/\bshaders?\b/g, '')
  return s.replace(/[^\p{L}\p{N}]/gu, '')
}
const cleanSlug = (value?: string | null, type?: ResourceType) => {
  let s = (value ?? '').replace(/[™®©]/g, '').normalize('NFKC').toLowerCase()
  if (type === 'shader') s = s.replace(/-?shaders?$/g, '')
  return s.replace(/[^\p{L}\p{N}]/gu, '')
}
const gameFamilies = (project: ResourceProject) =>
  new Set(project.games?.filter(Boolean).map((version) => /^1\.\d+|^\d{2}\.\d+/.exec(version)?.[0] ?? version))

export function samePublishedProject(a: ResourceProject, b: ResourceProject, type: ResourceType) {
  if (a.platform === b.platform) return false
  if (a.wikiUrl && b.wikiUrl && a.wikiUrl === b.wikiUrl) return true

  const titleA = cleanTitle(a.rawTitle || a.title, type)
  const titleB = cleanTitle(b.rawTitle || b.title, type)
  const slugA = cleanSlug(a.slug, type)
  const slugB = cleanSlug(b.slug, type)
  const sameTitle = !!titleA && titleA === titleB
  const sameSlug = !!slugA && slugA === slugB
  if (!sameTitle && !sameSlug) return false

  const aLoaders = (a.categories ?? []).filter((name) => projectLoaders.has(name))
  const bLoaders = (b.categories ?? []).filter((name) => projectLoaders.has(name))
  if (aLoaders.length && bLoaders.length && !aLoaders.some((name) => bLoaders.includes(name))) return false
  const aGames = gameFamilies(a)
  const bGames = gameFamilies(b)
  if (type !== 'shader' && aGames.size && bGames.size && ![...aGames].some((game) => bGames.has(game))) return false

  if (sameTitle && sameSlug) return true
  if (sameTitle && titleA.length >= 5) return true
  if (sameSlug && slugA.length >= 5) return true

  const description = cleanTitle(a.rawDescription || a.description)
  if (description.length >= 24 && description === cleanTitle(b.rawDescription || b.description)) return true
  const daysApart = Math.abs(Date.parse(a.updated ?? '') - Date.parse(b.updated ?? '')) / 86_400_000
  return daysApart <= 7
}

const cjkQueryPattern = /[\u3400-\u9fff\uf900-\ufaff]/

function chineseMatchScore(project: ResourceProject, rawQuery: string) {
  const q = rawQuery.trim().toLowerCase()
  const title = (project.title || '').toLowerCase()
  const rawTitle = (project.rawTitle || '').toLowerCase()
  const desc = (project.description || '').toLowerCase()
  const aliases = title.split('/').map((s) => s.trim()).filter(Boolean)

  let sim = 0
  if (aliases.some((a) => a === q)) sim = 10
  else if (aliases.some((a) => a.startsWith(q))) sim = 4
  else if (title.includes(q)) sim = 2.2
  else if (rawTitle.includes(q)) sim = 1.6
  else if (desc.includes(q)) sim = 0.8
  else {
    const chars = [...q].filter((c) => cjkQueryPattern.test(c))
    if (chars.length) sim = (chars.filter((c) => title.includes(c)).length / chars.length) * 0.9
  }
  const dlWeight = Math.log10(Math.max(1, project.downloads ?? 1)) / 9
  const wikiBonus = project.wikiUrl ? 0.25 : 0
  return sim + dlWeight + wikiBonus
}

export function addCatalogueProjects(entry: CatalogueEntry, projects: ResourceProject[], type: ResourceType) {
  for (const project of projects) {
    const key = project.platform + ':' + project.id
    if (entry.results.has(key)) continue
    entry.results.set(key, project)
    const index = entry.projects.findIndex((row) => !entry.alternateProjects.has(row) && samePublishedProject(row, project, type))
    if (index < 0) {
      entry.projects.push(project)
      continue
    }
    const previous = entry.projects[index]
    const preferred = project.platform === 'modrinth' ? project : previous
    const secondary = preferred === project ? previous : project
    // Preserve Chinese metadata if one source matched MC百科 or MCIM translation and the other did not
    if (!preferred.rawTitle && secondary.rawTitle) {
      preferred.title = secondary.title
      preferred.rawTitle = secondary.rawTitle
    }
    if (!preferred.wikiUrl && secondary.wikiUrl) preferred.wikiUrl = secondary.wikiUrl
    if (!preferred.rawDescription && secondary.rawDescription) {
      preferred.description = secondary.description
      preferred.rawDescription = secondary.rawDescription
    }
    if (!preferred.tags.length && secondary.tags.length) preferred.tags = secondary.tags
    const isAnimatedIcon = (url?: string) =>
      Boolean(url && (/_animated\.(?:gif|webp)$/i.test(url) || (/\.(?:gif|webp)$/i.test(url) && !/_96\.webp$/i.test(url))))
    if ((!preferred.icon && secondary.icon) || (!isAnimatedIcon(preferred.icon) && isAnimatedIcon(secondary.icon))) {
      preferred.icon = secondary.icon
    }
    if ((secondary.downloads ?? 0) > (preferred.downloads ?? 0)) preferred.downloads = secondary.downloads
    if ((Date.parse(secondary.updated ?? '') || 0) > (Date.parse(preferred.updated ?? '') || 0)) {
      preferred.updated = secondary.updated
    }
    preferred.source = 'Modrinth / CurseForge'
    entry.projects[index] = preferred
    entry.alternateProjects.set(preferred, secondary)
  }
  if (entry.projects.length > 1) {
    if (entry.sort === 'downloads') {
      entry.projects.sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0))
    } else if (entry.sort === 'updated') {
      entry.projects.sort((a, b) => (Date.parse(b.updated ?? '') || 0) - (Date.parse(a.updated ?? '') || 0))
    } else if (entry.sort === 'newest') {
      entry.projects.sort((a, b) => (Date.parse(b.published ?? b.updated ?? '') || 0) - (Date.parse(a.published ?? a.updated ?? '') || 0))
    } else if (entry.query && cjkQueryPattern.test(entry.query)) {
      const q = entry.query
      entry.projects.sort((a, b) => chineseMatchScore(b, q) - chineseMatchScore(a, q))
    }
  }
}

export const ui = {
  route: 'home',
  homeExplore: false,
  homeAccountOpen: false,
  instance: null as string | null,
  instanceBack: 'instances' as 'home' | 'instances',
  homeInstancesScroll: 0,
  instanceQuery: '',
  files: [] as InstalledFile[],
  filesStatus: '',
  fileQuery: '',
  addingAccount: false,
  manifest: null as GameManifest | null,
  manifestError: '',
  version: '',
  versionQuery: '',
  versionFilter: 'all' as VersionFilter,
  versionLimit: 30,
  pickerScroll: 0,
  installScroll: 0,
  loader: 'vanilla' as Loader,
  loaderVersion: '',
  loaderVersions: null as { id: string; stable: boolean }[] | null,
  loaderError: '',
  installName: null as string | null,
  optifine: '',
  localAddress: '',
  room: null as RoomInfo | null,
  joinAddress: '',
  roomStatus: '',
  sakura: null as SakuraState | null,
  sakuraTokenDraft: '',
  sakuraBusy: false,
  sakuraSelectedTunnel: 0,
  sakuraLocalPort: '',
  sakuraCreating: false,
  sakuraNewNodeId: 0,
  sakuraNewName: '',
  sakuraShowLogs: false,
  mpTab: 'host' as 'host' | 'guest' | 'lan',
  packTasks: [] as string[],
  packReturn: 'home',
  tasksReturn: 'home',
  javaRuntimes: null as JavaRuntime[] | null,
  javaStatus: '',
  launchInfo: null as LaunchInfo | null,
  homeStats: {} as Record<string, { mods: number; enabledMods: number; worlds: number }>,
}

export const visibleSelectedId = () => pendingInstanceSelection?.id ?? state.selected

const instanceLibraryRoutes: Partial<Record<string, 'mod' | 'resourcepack' | 'shader'>> = {
  'instance-mods': 'mod',
  'instance-resources': 'resourcepack',
  'instance-shaders': 'shader',
}
export const currentFileType = () => instanceLibraryRoutes[ui.route]

export function nextCatalogueSources(entry: CatalogueEntry, retry = false) {
  const sources = (Object.entries(entry.sources) as [ResourceSite, CatalogueEntry['sources'][ResourceSite]][]).filter(
    ([platform]) => !entry.platform || platform === entry.platform,
  )
  return sources.filter(([, source]) =>
    retry ? !!source.error : !source.error && (source.total == null || source.offset < source.total),
  )
}
