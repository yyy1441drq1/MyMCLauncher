const fs = require('node:fs/promises')
const path = require('node:path')
const { archive, atomicWrite, download, exists, filename, hashFile, httpsUrl, inside, json, moveDir, readJson, unpack, zipJson } = require('./files')
const { defaultIsolation } = require('./launch-settings')
const { randomUUID } = require('node:crypto')
const { inspectPack, curseFile, cursePackFiles, runtimeFiles, overrideKey, packFiles } = require('./pack-plan')
const { archiveArtwork, instanceArtwork, modIds } = require('./artwork')
const { downloadBatch } = require('./game')
const { isJobPause } = require('./jobs')
const { worldFile } = require('./home-play')
const { modrinthJson, modrinthFileSources, curseForgeJson, curseFileRecord, curseDownload, curseId,
  curseLoaders, curseLoaderNames, forgeCdn } = require('./resource-api')
const { expandChineseQuery, localizeProjects, normalizeCurseTags, normalizeModrinthTags,
  resolveCategoryFilter } = require('./resource-i18n')

const directories = { mod: 'mods', resourcepack: 'resourcepacks', shader: 'shaderpacks' }
const curseClasses = { mod: 6, modpack: 4471, datapack: 6945, resourcepack: 12, shader: 6552 }
const cataloguePageSize = 12
const exportFolders = ['mods', 'resourcepacks', 'shaderpacks', 'config', 'defaultconfigs', 'kubejs', 'scripts']

function projectId(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw Error('项目 ID 无效')
  return value
}

const modrinthCdnIcon = /^https:\/\/cdn\.modrinth\.com\/data\//
const animatedExt = /\.(?:gif|webp)$/i

function pickCurseLogo(logo) {
  const thumb = logo?.thumbnailUrl || ''
  const full = logo?.url || ''
  if (/_animated\.(?:gif|webp)$/i.test(thumb) && forgeCdn.test(thumb)) return thumb
  if (animatedExt.test(full) && forgeCdn.test(full)) return full
  return forgeCdn.test(thumb) ? thumb : forgeCdn.test(full) ? full : ''
}

async function fetchModrinthAnimatedIcons(ids) {
  const map = new Map()
  if (!Array.isArray(ids) || !ids.length) return map
  try {
    const params = new URLSearchParams({ ids: JSON.stringify(ids) })
    const rows = await json(`https://api.modrinth.com/v3/projects?${params}`, { timeout: 2500 })
    if (!Array.isArray(rows)) return map
    for (const row of rows) {
      const raw = row?.raw_icon_url
      if (row?.id && typeof raw === 'string' && modrinthCdnIcon.test(raw) && animatedExt.test(raw) && !/_96\.webp$/i.test(raw)) {
        map.set(row.id, raw)
      }
    }
  } catch {
    // Non-critical enhancement: fall back to standard icon_url
  }
  return map
}

async function projectArtwork({ platform, project }) {
  if (platform === 'modrinth') {
    const id = projectId(project)
    const [v2, rawMap] = await Promise.all([
      modrinthJson('/project/' + id, (row) => row?.id === id),
      fetchModrinthAnimatedIcons([id]),
    ])
    return [...new Set([rawMap.get(id), v2.icon_url].filter((url) => typeof url === 'string' && modrinthCdnIcon.test(url)))]
  }
  if (platform === 'curseforge') {
    const id = curseId(project)
    const { data } = await curseForgeJson('/mods/' + id, (row) => String(row?.data?.id) === id)
    const preferred = pickCurseLogo(data.logo)
    return [...new Set([preferred, data.logo?.thumbnailUrl, data.logo?.url].filter((url) => forgeCdn.test(url)))]
  }
  return []
}

const modrinthSorts = { downloads: 'downloads', updated: 'updated', newest: 'newest', follows: 'follows' }
const curseSorts = { downloads: '6', updated: '3', newest: '11', follows: '2' }

async function search({ type, query, version, loader, category, categories, sort, offset, platform = 'modrinth' }) {
  if (!Object.hasOwn(curseClasses, type)) throw Error('项目分类无效')
  const rawQuery = String(query || '').trim().slice(0, 100)
  const categoryKeys = [...new Set(
    (Array.isArray(categories) ? categories : String(category || '').split(','))
      .map((item) => String(item || '').trim())
      .filter(Boolean),
  )].slice(0, 10)
  const sortKey = Object.hasOwn(modrinthSorts, sort) ? sort : ''
  offset = Math.max(0, Math.trunc(Number(offset)) || 0)
  const expanded = expandChineseQuery(type, rawQuery, platform)
  const apiQuery = expanded.query
  if (platform === 'curseforge') {
    if (offset >= 10000) return { total: 10000, consumed: 0, results: [] }
    const cfCategories = categoryKeys.map((key) => resolveCategoryFilter(type, key, 'curseforge'))
    if (cfCategories.some((id) => id === null)) return { total: 0, consumed: 0, results: [] }
    const sortField = sortKey ? curseSorts[sortKey] : (apiQuery ? '2' : '6')
    const params = new URLSearchParams({ gameId: '432', classId: curseClasses[type], sortField,
      sortOrder: 'desc', index: offset, pageSize: Math.min(cataloguePageSize, 10000 - offset) })
    if (apiQuery) params.set('searchFilter', apiQuery)
    if (version) params.set('gameVersion', version)
    if (cfCategories.length === 1) params.set('categoryId', String(cfCategories[0]))
    else if (cfCategories.length > 1) params.set('categoryIds', JSON.stringify(cfCategories))
    if (type !== 'datapack' && Object.hasOwn(curseLoaders, loader)) params.set('modLoaderType', curseLoaders[loader])
    const { data, pagination } = await curseForgeJson(`/mods/search?${params}`,
      (result) => Array.isArray(result?.data) && Number.isInteger(result.pagination?.totalCount))
    const rawResults = data.filter((project) => project.classId === curseClasses[type] &&
      !(type === 'resourcepack' && project.categories?.some(({ id }) => id === 5193))).map((project) => {
      const index = project.latestFilesIndexes || []
      const available = (project.latestFiles || []).filter((file) => file.isAvailable !== false)
      const loaders = index.map(({ modLoader }) => curseLoaderNames.find((name) => curseLoaders[name] === modLoader)).filter(Boolean)
      const logo = pickCurseLogo(project.logo)
      return {
        id: curseId(project.id), title: project.name, description: project.summary, downloads: project.downloadCount, slug: project.slug,
        icon: logo, updated: project.dateModified, published: project.dateReleased, platform, source: 'CurseForge',
        games: [...new Set([...index.map(({ gameVersion }) => gameVersion), ...available.flatMap(curseGameVersions)].filter(Boolean))],
        tags: normalizeCurseTags(project.categories, type),
        categories: [...new Set(loaders)],
      }
    })
    const results = await localizeProjects(rawResults, { type, platform, rawQuery })
    return { total: Math.min(10000, pagination.totalCount), consumed: data.length, results }
  }
  if (platform !== 'modrinth') throw Error('资源来源无效')
  const mrCategories = categoryKeys.map((key) => resolveCategoryFilter(type, key, 'modrinth'))
  if (mrCategories.some((slug) => slug === null)) return { total: 0, consumed: 0, results: [] }
  const facets = [[`project_type:${type}`]]
  if (version) facets.push([`versions:${version}`])
  for (const slug of mrCategories) facets.push([`categories:${slug}`])
  if (loader && loader !== 'vanilla' && type !== 'datapack') facets.push([`categories:${loader}`])
  const index = sortKey ? modrinthSorts[sortKey] : (apiQuery ? 'relevance' : 'downloads')
  const params = new URLSearchParams({ query: apiQuery, facets: JSON.stringify(facets),
    limit: cataloguePageSize, offset, index })
  const data = await modrinthJson(`/search?${params}`,
    (result) => Array.isArray(result?.hits) && Number.isInteger(result.total_hits))
  const rawResults = data.hits.map((p) => ({
    id: p.project_id, title: p.title, description: p.description, downloads: p.downloads, slug: p.slug,
    icon: /^https:\/\/cdn\.modrinth\.com\/data\//.test(p.icon_url) ? p.icon_url : '',
    updated: p.date_modified, published: p.date_created, games: p.versions,
    tags: normalizeModrinthTags(p.display_categories || p.categories, type),
    categories: p.categories, platform, source: 'Modrinth',
    ...(type === 'modpack' ? {
      gallery: [...new Set([p.featured_gallery, ...(Array.isArray(p.gallery) ? p.gallery : [])])]
        .filter((url) => typeof url === 'string' && url.startsWith('https://cdn.modrinth.com/data/' + p.project_id + '/images/'))
        .slice(0, 3),
      follows: p.follows,
    } : {}),
  }))
  const [results, animatedIcons] = await Promise.all([
    localizeProjects(rawResults, { type, platform, rawQuery }),
    fetchModrinthAnimatedIcons(rawResults.map((item) => item.id)),
  ])
  for (const item of results) {
    const anim = animatedIcons.get(item.id)
    if (anim) item.icon = anim
  }
  return { total: data.total_hits, consumed: data.hits.length, results }
}

function curseGameVersions(file) {
  return (file.gameVersions || []).filter((version) => /^(?:\d|[ab]\d)/i.test(version))
}

function curseVersion(row) {
  const file = curseDownload(row)
  return {
    id: curseId(row.id), project_id: curseId(row.modId), name: row.displayName,
    version_number: row.displayName || row.fileName, version_type: ({ 1: 'release', 2: 'beta', 3: 'alpha' })[row.releaseType],
    game_versions: curseGameVersions(row), loaders: (row.gameVersions || []).map((name) => name.toLowerCase())
      .filter((name) => Object.hasOwn(curseLoaders, name)),
    downloads: row.downloadCount, date_published: row.fileDate, files: file ? [file] : [],
    available: row.isAvailable === true,
    dependencies: (row.dependencies || []).filter(({ relationType }) => relationType === 3)
      .map(({ modId }) => ({ project_id: curseId(modId), dependency_type: 'required' })),
  }
}

async function projectVersions(id, type, version, loader, platform, includeWebsiteFiles = false, fullPackList = false) {
  if (platform === 'curseforge') {
    if (type === 'mod' && loader && !Object.hasOwn(curseLoaders, loader)) return []
    const project = curseId(id)
    async function query(useVersionFilter) {
      const params = new URLSearchParams({ pageSize: '50' })
      if (useVersionFilter) params.set('gameVersion', version)
      if (type === 'mod' && loader) params.set('modLoaderType', curseLoaders[loader])
      const matches = new Map()
      for (let offset = 0; offset < (fullPackList ? 10000 : 500); offset += 50) {
        params.set('index', offset)
        const { data, pagination } = await curseForgeJson(`/mods/${project}/files?${params}`,
          (result) => Array.isArray(result?.data) && Number.isInteger(result.pagination?.totalCount))
        for (const row of data.map(curseVersion)) {
          if (row.project_id === project && (row.files.length || (includeWebsiteFiles && row.available)) &&
              (!version || row.game_versions.includes(version)) &&
              (type !== 'mod' || !loader || row.loaders.includes(loader))) matches.set(row.id, row)
        }
        if (data.length < 50 || offset + data.length >= pagination.totalCount || (!fullPackList && matches.size >= 100)) break
      }
      return [...matches.values()]
    }
    const matches = await query(Boolean(version))
    return !matches.length && version && ['datapack', 'resourcepack', 'shader'].includes(type) ? query(false) : matches
  }
  if (platform !== 'modrinth') throw Error('资源来源无效')
  const queryModrinth = async (filterVersion) => {
    const params = new URLSearchParams()
    if (filterVersion && version) params.set('game_versions', JSON.stringify([version]))
    if (type === 'datapack') params.set('loaders', JSON.stringify(['datapack']))
    else if (loader && type === 'mod') params.set('loaders', JSON.stringify([loader]))
    const list = await modrinthJson(`/project/${projectId(id)}/version?${params}`, Array.isArray)
    return list.filter((item) => item.files?.length && (type !== 'datapack' || item.loaders?.includes('datapack')))
  }
  const matches = await queryModrinth(Boolean(version))
  return !matches.length && version && ['datapack', 'resourcepack', 'shader'].includes(type)
    ? queryModrinth(false)
    : matches
}

const ignoredDependencyIds = new Set([
  'P7dR8mSH', '306612', // Fabric API
  'qvIfYCYJ', '634179', // Quilted Fabric API (QFAPI) / QSL
  '9CJED7xi', '400281', // Legacy Fabric API
  'Aqlf1Shp', '889079', // Forgified Fabric API
])
const ignoredDependencySlugs = new Set(['fabric-api', 'qsl', 'quilted-fabric-api', 'legacy-fabric-api', 'forgified-fabric-api'])

async function listVersions({ id, type, version, loader, platform = 'modrinth', linked = false, installed }) {
  const rows = await projectVersions(id, type, version, loader, platform, true, linked && type === 'modpack')
  if (linked && installed && !rows.some((row) => row.id === installed)) {
    const current = await getVersion(platform, id, installed).catch(() => null)
    if (current?.project_id === id) rows.push(current)
  }
  const sorted = sortedByDate(rows)
  return (linked ? sorted : sorted.slice(0, 100)).map((row) => {
    const dependencies = [...new Set(
      (row.dependencies || [])
        .filter((dep) => dep?.dependency_type === 'required' && dep.project_id)
        .map((dep) => String(dep.project_id))
        .filter((depId) => !ignoredDependencyIds.has(depId)),
    )]
    return {
      id: row.id, name: row.name, number: row.version_number, type: row.version_type,
      games: row.game_versions, loaders: row.loaders, downloads: row.downloads,
      downloadable: Boolean(row.files?.length),
      updated: row.date_published, source: platform === 'curseforge' ? 'CurseForge' : 'Modrinth',
      ...(dependencies.length ? { dependencies } : {}),
    }
  })
}

async function projectDependencies({ ids, platform = 'modrinth' }) {
  const unique = [...new Set(
    (Array.isArray(ids) ? ids : [])
      .map((id) => String(id || '').trim())
      .filter((id) => Boolean(id) && !ignoredDependencyIds.has(id)),
  )].slice(0, 12)
  if (!unique.length) return []
  if (platform === 'curseforge') {
    const modIds = unique.filter((id) => /^\d+$/.test(id)).map(Number)
    if (!modIds.length) return []
    const { data } = await curseForgeJson('/mods', (result) => Array.isArray(result?.data), undefined,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modIds }) })
    const raw = data
      .filter((project) => !ignoredDependencyIds.has(String(project.id)) && !ignoredDependencySlugs.has(String(project.slug || '').toLowerCase()))
      .map((project) => {
        const depType = Object.entries(curseClasses).find(([, cid]) => cid === project.classId)?.[0] || 'mod'
        return {
          id: curseId(project.id), title: project.name, description: project.summary, downloads: project.downloadCount,
          slug: project.slug, icon: pickCurseLogo(project.logo), updated: project.dateModified,
          platform: 'curseforge', source: 'CurseForge', type: depType,
          tags: normalizeCurseTags(project.categories, depType),
          categories: [],
        }
      })
    return localizeProjects(raw, { type: 'mod', platform: 'curseforge' })
  }
  if (platform !== 'modrinth') return []
  const cleanIds = unique.filter((id) => /^[\w-]{1,64}$/.test(id))
  if (!cleanIds.length) return []
  const params = new URLSearchParams({ ids: JSON.stringify(cleanIds) })
  const list = await modrinthJson(`/projects?${params}`, Array.isArray)
  const raw = list
    .filter((p) => !ignoredDependencyIds.has(String(p.id)) && !ignoredDependencySlugs.has(String(p.slug || '').toLowerCase()))
    .map((p) => {
      const depType = Object.hasOwn(curseClasses, p.project_type) ? p.project_type : 'mod'
      return {
        id: p.id, title: p.title, description: p.description, downloads: p.downloads, slug: p.slug,
        icon: modrinthCdnIcon.test(p.icon_url) ? p.icon_url : '', updated: p.updated,
        platform: 'modrinth', source: 'Modrinth', type: depType,
        tags: normalizeModrinthTags(p.categories, depType),
        categories: p.categories || [],
      }
    })
  const [localized, animatedIcons] = await Promise.all([
    localizeProjects(raw, { type: 'mod', platform: 'modrinth' }),
    fetchModrinthAnimatedIcons(raw.map((item) => item.id)),
  ])
  for (const item of localized) {
    const anim = animatedIcons.get(item.id)
    if (anim) item.icon = anim
  }
  return localized
}

const alternateCache = new Map()
function matchIdentityKey(value) {
  return String(value || '')
    .replace(/[\u2122\u00ae\u00a9]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

async function projectAlternate({ id, platform, slug, title, rawTitle, type }) {
  if (!Object.hasOwn(curseClasses, type)) return null
  if (platform !== 'modrinth' && platform !== 'curseforge') return null
  const cacheKey = `${type}:${platform}:${id}`
  if (alternateCache.has(cacheKey)) return alternateCache.get(cacheKey)
  const cleanSlug = String(slug || '').trim()
  const baseTitle = String(rawTitle || title || '').trim()
  const slugKey = matchIdentityKey(cleanSlug)
  const titleKey = matchIdentityKey(baseTitle)
  let found = null
  try {
    if (platform === 'curseforge') {
      let mr = null
      if (/^[\w-]{1,64}$/.test(cleanSlug)) {
        const direct = await modrinthJson(`/project/${encodeURIComponent(cleanSlug)}`, (p) => Boolean(p?.id)).catch(() => null)
        if (direct && (direct.project_type === type || (type === 'datapack' && direct.project_type === 'mod' && direct.loaders?.includes('datapack')))) {
          mr = direct
        }
      }
      if (!mr && baseTitle) {
        const params = new URLSearchParams({
          query: baseTitle.slice(0, 80),
          facets: JSON.stringify([[`project_type:${type}`]]),
          limit: '5',
        })
        const data = await modrinthJson(`/search?${params}`, (r) => Array.isArray(r?.hits)).catch(() => null)
        const hit = data?.hits?.find((h) => {
          const hs = matchIdentityKey(h.slug)
          const ht = matchIdentityKey(h.title)
          return (slugKey && hs === slugKey) || (titleKey && ht === titleKey)
        })
        if (hit) {
          mr = {
            id: hit.project_id,
            title: hit.title,
            description: hit.description,
            downloads: hit.downloads,
            slug: hit.slug,
            icon_url: hit.icon_url,
            updated: hit.date_modified,
            published: hit.date_created,
            game_versions: hit.versions || [],
            categories: hit.categories || [],
            loaders: hit.categories || [],
          }
        }
      }
      if (mr) {
        found = {
          id: mr.id,
          title: mr.title,
          description: mr.description,
          downloads: mr.downloads || 0,
          slug: mr.slug,
          icon: modrinthCdnIcon.test(mr.icon_url) ? mr.icon_url : '',
          updated: mr.updated || '',
          published: mr.published || '',
          games: mr.game_versions || [],
          tags: normalizeModrinthTags(mr.categories, type),
          categories: [...new Set([...(mr.categories || []), ...(mr.loaders || [])])],
          platform: 'modrinth',
          source: 'Modrinth',
        }
      }
    } else {
      let cf = null
      if (cleanSlug) {
        const params = new URLSearchParams({ gameId: '432', classId: curseClasses[type], slug: cleanSlug, pageSize: '5' })
        const data = await curseForgeJson(`/mods/search?${params}`, (r) => Array.isArray(r?.data)).catch(() => null)
        cf = data?.data?.find((p) => p.classId === curseClasses[type] && String(p.slug || '').toLowerCase() === cleanSlug.toLowerCase()) || null
      }
      if (!cf && baseTitle) {
        const params = new URLSearchParams({ gameId: '432', classId: curseClasses[type], searchFilter: baseTitle.slice(0, 80), pageSize: '5' })
        const data = await curseForgeJson(`/mods/search?${params}`, (r) => Array.isArray(r?.data)).catch(() => null)
        cf = data?.data?.find((p) => {
          if (p.classId !== curseClasses[type]) return false
          const ps = matchIdentityKey(p.slug)
          const pt = matchIdentityKey(p.name)
          return (slugKey && ps === slugKey) || (titleKey && pt === titleKey)
        }) || null
      }
      if (cf) {
        const index = cf.latestFilesIndexes || []
        const available = (cf.latestFiles || []).filter((file) => file.isAvailable !== false)
        const loaders = index.map(({ modLoader }) => curseLoaderNames.find((name) => curseLoaders[name] === modLoader)).filter(Boolean)
        found = {
          id: curseId(cf.id),
          title: cf.name,
          description: cf.summary,
          downloads: cf.downloadCount || 0,
          slug: cf.slug,
          icon: pickCurseLogo(cf.logo),
          updated: cf.dateModified || '',
          published: cf.dateReleased || '',
          games: [...new Set([...index.map(({ gameVersion }) => gameVersion), ...available.flatMap(curseGameVersions)].filter(Boolean))],
          tags: normalizeCurseTags(cf.categories, type),
          categories: [...new Set(loaders)],
          platform: 'curseforge',
          source: 'CurseForge',
        }
      }
    }
  } catch {
    found = null
  }
  if (alternateCache.size >= 500) alternateCache.clear()
  alternateCache.set(cacheKey, found)
  return found
}

async function projectAlternates({ type, projects }) {
  if (!Object.hasOwn(curseClasses, type) || !Array.isArray(projects) || !projects.length) return {}
  const items = projects.slice(0, 50)
  const out = {}
  const cfToMr = []
  const mrToCf = []
  for (const item of items) {
    if (!item?.id || (item.platform !== 'modrinth' && item.platform !== 'curseforge')) continue
    const key = `${item.platform}:${item.id}`
    const cacheKey = `${type}:${key}`
    if (alternateCache.has(cacheKey)) {
      const cached = alternateCache.get(cacheKey)
      if (cached) out[key] = cached
      continue
    }
    if (item.platform === 'curseforge') cfToMr.push(item)
    else mrToCf.push(item)
  }

  const mrBatchPromise = (async () => {
    const slugEntries = cfToMr
      .map((item) => ({ item, slug: String(item.slug || '').trim() }))
      .filter(({ slug }) => /^[\w-]{1,64}$/.test(slug))
    if (!slugEntries.length) return
    const slugs = [...new Set(slugEntries.map((e) => e.slug))]
    const params = new URLSearchParams({ ids: JSON.stringify(slugs) })
    const list = await modrinthJson(`/projects?${params}`, Array.isArray).catch(() => [])
    const bySlug = new Map()
    for (const mr of list) {
      if (!mr?.id || !mr?.slug) continue
      const compatible =
        mr.project_type === type ||
        (type === 'datapack' && mr.project_type === 'mod' && Array.isArray(mr.loaders) && mr.loaders.includes('datapack'))
      if (!compatible) continue
      bySlug.set(String(mr.slug).toLowerCase(), {
        id: mr.id,
        title: mr.title,
        description: mr.description,
        downloads: mr.downloads || 0,
        slug: mr.slug,
        icon: modrinthCdnIcon.test(mr.icon_url) ? mr.icon_url : '',
        updated: mr.updated || '',
        published: mr.published || '',
        games: mr.game_versions || [],
        tags: normalizeModrinthTags(mr.categories, type),
        categories: [...new Set([...(mr.categories || []), ...(mr.loaders || [])])],
        platform: 'modrinth',
        source: 'Modrinth',
      })
    }
    for (const { item, slug } of slugEntries) {
      const key = `${item.platform}:${item.id}`
      const cacheKey = `${type}:${key}`
      const hit = bySlug.get(slug.toLowerCase()) || null
      if (alternateCache.size >= 500) alternateCache.clear()
      alternateCache.set(cacheKey, hit)
      if (hit) out[key] = hit
    }
  })()

  const cfBatchPromise = (async () => {
    const queue = mrToCf.filter((item) => String(item.slug || '').trim())
    const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
      while (queue.length) {
        const item = queue.shift()
        const cleanSlug = String(item.slug || '').trim()
        const key = `${item.platform}:${item.id}`
        const cacheKey = `${type}:${key}`
        const params = new URLSearchParams({ gameId: '432', classId: curseClasses[type], slug: cleanSlug, pageSize: '5' })
        const data = await curseForgeJson(`/mods/search?${params}`, (r) => Array.isArray(r?.data)).catch(() => null)
        const cf = data?.data?.find(
          (p) => p.classId === curseClasses[type] && String(p.slug || '').toLowerCase() === cleanSlug.toLowerCase(),
        ) || null
        let hit = null
        if (cf) {
          const index = cf.latestFilesIndexes || []
          const available = (cf.latestFiles || []).filter((file) => file.isAvailable !== false)
          const loaders = index.map(({ modLoader }) => curseLoaderNames.find((name) => curseLoaders[name] === modLoader)).filter(Boolean)
          hit = {
            id: curseId(cf.id),
            title: cf.name,
            description: cf.summary,
            downloads: cf.downloadCount || 0,
            slug: cf.slug,
            icon: pickCurseLogo(cf.logo),
            updated: cf.dateModified || '',
            published: cf.dateReleased || '',
            games: [...new Set([...index.map(({ gameVersion }) => gameVersion), ...available.flatMap(curseGameVersions)].filter(Boolean))],
            tags: normalizeCurseTags(cf.categories, type),
            categories: [...new Set(loaders)],
            platform: 'curseforge',
            source: 'CurseForge',
          }
        }
        if (alternateCache.size >= 500) alternateCache.clear()
        alternateCache.set(cacheKey, hit)
        if (hit) out[key] = hit
      }
    })
    await Promise.all(workers)
  })()

  await Promise.all([mrBatchPromise, cfBatchPromise])
  return out
}

function sortedByDate(rows) {
  return rows.toSorted((a, b) => (Date.parse(b.date_published) || 0) - (Date.parse(a.date_published) || 0))
}

function sortedVersions(rows) {
  return rows.toSorted((a, b) =>
    Number(b.version_type === 'release') - Number(a.version_type === 'release') ||
    (Date.parse(b.date_published) || 0) - (Date.parse(a.date_published) || 0))
}

function selectFile(version, platform) {
  const primary = version.files?.find((v) => v.primary) || version.files?.[0]
  const algorithm = platform === 'curseforge' ? 'sha1' : 'sha512'
  const digest = primary?.hashes?.[algorithm]
  if (!digest || !new RegExp(algorithm === 'sha1' ? '^[a-f0-9]{40}$' : '^[a-f0-9]{128}$', 'i').test(digest) ||
      !primary.url) throw Error('项目下载文件缺少校验信息')
  return primary
}

async function getFile(job, stage, file, target, preferMirror, overwrite = false) {
  const algorithm = file.hashes.sha512 ? 'sha512' : 'sha1'
  return job.transfer(stage, async (signal, onProgress) => {
    if (await exists(target) && (!file.size || (await fs.stat(target)).size === file.size) &&
        await hashFile(target, algorithm) === file.hashes[algorithm].toLowerCase()) return
    const sources = algorithm === 'sha1' ? curseSources(file.downloads, preferMirror)
      : modrinthFileSources(file.url, preferMirror)
    try {
      await download(sources, target, {
        hash: file.hashes[algorithm], algorithm, size: file.size, signal, onProgress, overwrite,
      })
    } catch (error) {
      signal.throwIfAborted()
      if (error.code === 'EEXIST') throw Error(`目标已有同名文件：${path.basename(target)}`)
      throw Error(`${file.filename}：${error.message}`, { cause: error })
    }
  })
}

function curseSources(urls, preferMirror) {
  const isMirror = (url) => new URL(url).hostname === 'mod.mcimirror.top'
  return urls.toSorted((a, b) => Number(isMirror(a) !== preferMirror) - Number(isMirror(b) !== preferMirror))
}

async function getVersion(platform, project, version) {
  if (platform === 'curseforge') return curseVersion(await curseFileRecord(project, version))
  if (platform !== 'modrinth') throw Error('资源来源无效')
  return modrinthJson(`/version/${projectId(version)}`, (row) => row?.id === version && Array.isArray(row.files))
}

async function findPackUpdates(instances, onError = () => {}) {
  const projects = new Map()
  for (const instance of instances) {
    const pack = instance.pack
    if (!pack?.project || !pack.releaseId || !['modrinth', 'curseforge'].includes(pack.platform)) continue
    const key = pack.platform + ':' + pack.project
    if (!projects.has(key)) projects.set(key, [])
    projects.get(key).push(instance)
  }
  async function check(group) {
    const { project, platform } = group[0].pack
    try {
      const rows = await projectVersions(project, 'modpack', undefined, undefined, platform, true)
      const matching = rows.filter((row) => row.project_id === project)
      const published = new Map(matching.map((row) => [row.id, row]))
      const stable = sortedVersions(matching.filter((row) =>
        row.version_type === 'release' && row.files?.length && Number.isFinite(Date.parse(row.date_published))))
      if (!stable.length) return []
      const updates = []
      for (const { id, loader, pack: { releaseId } } of group) {
        if (!published.has(releaseId)) {
          const installed = await getVersion(platform, project, releaseId).catch(() => null)
          published.set(releaseId, installed?.project_id === project ? installed : null)
        }
        const date = Date.parse(published.get(releaseId)?.date_published)
        if (!Number.isFinite(date)) continue
        const target = stable.find((row) => row.id !== releaseId && Date.parse(row.date_published) > date &&
          (!row.loaders?.length || row.loaders.includes(loader)))
        if (target) updates.push({ id, platform, project, releaseId, versionId: target.id,
          number: target.version_number || target.name || target.id })
      }
      return updates
    } catch (error) {
      onError(platform, project, error)
      return []
    }
  }
  const groups = [...projects.values()]
  const result = []
  for (let i = 0; i < groups.length; i += 4) {
    result.push(...(await Promise.all(groups.slice(i, i + 4).map(check))).flat())
  }
  return result
}

async function packRelease({ platform, project, version }) {
  const row = await getVersion(platform, project, version)
  if (row.project_id !== project) throw Error('整合包版本与项目不匹配')
  const changelog = platform === 'curseforge'
    ? await curseForgeJson(`/mods/${curseId(project)}/files/${curseId(version)}/changelog`,
      (value) => typeof value?.data === 'string').then((value) => value.data).catch(() => null)
    : row.changelog
  return { id: row.id, number: row.version_number, games: row.game_versions || [], loaders: row.loaders || [],
    updated: row.date_published, changelog: String(changelog || '').slice(0, 40000),
    format: platform === 'curseforge' ? 'html' : 'markdown' }
}

async function installProject(game, instance, data, job) {
  if (data.type !== 'datapack' && !Object.hasOwn(directories, data.type)) throw Error('项目分类无效')
  const platform = data.platform || 'modrinth'
  const root = game.gamePath(instance)
  if (data.type === 'datapack') await dataPackDirectory(root, data.world, true)
  const version = await getVersion(platform, data.id, data.versionId)
  const plan = new Map()
  const types = new Map([[data.id, data.type]])
  async function projectType(id, version) {
    if (types.has(id)) return types.get(id)
    let type
    if (version?.loaders?.includes('datapack')) type = 'datapack'
    else if (platform === 'curseforge') {
      const { data: project } = await curseForgeJson('/mods/' + curseId(id), (value) => String(value.data?.id) === id)
      type = Object.keys(curseClasses).find((kind) => curseClasses[kind] === project.classId)
    } else {
      type = (await modrinthJson('/project/' + projectId(id), (value) => value?.id === id)).project_type
    }
    if (type !== 'datapack' && !Object.hasOwn(directories, type)) throw Error(`不支持的必需前置类型（${id}）`)
    types.set(id, type)
    return type
  }
  async function collect(row, project, type) {
    if (row.project_id !== project ||
        (type === 'mod' && (!row.game_versions.includes(instance.version) || !row.loaders.includes(instance.loader))) ||
        (type === 'datapack' && platform === 'modrinth' && !row.loaders?.includes('datapack'))) {
      throw Error(`文件与目标实例的游戏版本或加载器不匹配（${row.name || project}）`)
    }
    const previous = plan.get(project)
    if (previous) {
      if (previous.version !== row.id) throw Error(`同一项目需要不同版本（${row.name || project}）`)
      return
    }
    if (plan.size >= 60) throw Error('项目依赖过多，请手动安装')
    const file = selectFile(row, platform)
    const name = filename(file.filename)
    const expected = type === 'mod' ? '.jar' : '.zip'
    if (!name.toLowerCase().endsWith(expected)) throw Error(`此分类需要 ${expected} 文件`)
    if (type === 'datapack' && !data.world) throw Error(`必需数据包需要选择存档（${row.name || project}）`)
    plan.set(project, { version: row.id, label: row.name || name, type, name, file })
    for (const dep of row.dependencies || []) {
      if (dep.dependency_type !== 'required') continue
      await job.checkpoint()
      const exact = dep.version_id && await getVersion(platform, dep.project_id, dep.version_id)
      const id = dep.project_id || exact?.project_id
      if (!id) throw Error('必需前置缺少项目 ID')
      const dependencyType = await projectType(id, exact)
      if (!exact && plan.has(id)) continue
      const available = exact || sortedVersions(
        await projectVersions(id, dependencyType, instance.version, instance.loader, platform))[0]
      if (!available) throw Error(`缺少兼容的必需依赖（${dep.project_id}）`)
      await collect(available, id, dependencyType)
    }
  }
  await collect(version, data.id, data.type)
  await fs.mkdir(root, { recursive: true })
  await recoverResourceInstalls(root)
  const stage = await fs.mkdtemp(path.join(root, '.mc-resources-'))
  try {
    const entries = [...plan.values()].reverse()
    for (const [index, entry] of entries.entries()) {
      await job.checkpoint()
      const { file, label } = entry
      const hash = file.hashes.sha512 || file.hashes.sha1
      const cached = inside(game.cache, `resource-files/${hash.toLowerCase()}`)
      entry.source = inside(stage, String(index))
      await getFile(job, `下载 ${label}`, file, cached, game.settings().source === 'mirror', true)
      await fs.copyFile(cached, entry.source)
      entry.ids = entry.type === 'mod' ? await modIds(entry.source) : []
      if (entry.type === 'datapack' && !(await zipJson(entry.source, 'pack.mcmeta'))?.pack) {
        throw Error(`数据包缺少根目录中的 pack.mcmeta：${entry.name}`)
      }
    }
    await commitResources(root, stage, entries, job, data.world)
  } finally {
    await rollbackResources(root, stage)
  }
}

async function dataPackDirectory(root, world, requireWorld = false) {
  if (world === '__instance__') {
    const directory = inside(root, 'datapacks')
    const stat = await fs.lstat(directory).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (stat && !stat.isDirectory()) throw Error('数据包目标包含无效目录或链接')
    return directory
  }
  const parts = ['saves', filename(world), 'datapacks']
  let directory = root
  for (const [index, part] of parts.entries()) {
    directory = inside(directory, part)
    const stat = await fs.lstat(directory).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (stat && !stat.isDirectory()) throw Error('数据包目标包含无效目录或链接')
    if (!stat && index < 2) {
      if (requireWorld) throw Error('所选存档已不存在')
      return null
    }
  }
  if (requireWorld && !await worldFile(root, world)) throw Error('所选存档已不存在')
  return directory
}

async function recoverResourceInstalls(root) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\.mc-resources-[A-Za-z0-9]{6}$/.test(entry.name)) continue
    const stage = inside(root, entry.name)
    if (await exists(path.join(stage, 'transaction.json'))) await rollbackResources(root, stage)
  }
}

async function rollbackResources(root, stage) {
  const marker = path.join(stage, 'transaction.json')
  if (await exists(marker)) {
    const { placements, backups } = await readJson(marker)
    const destination = async (relative) => {
      const parts = relative.split('/')
      if (parts.length === 4 && parts[0] === 'saves' && parts[2] === 'datapacks') {
        const parent = await dataPackDirectory(root, parts[1])
        return parent ? inside(parent, parts[3]) : null
      }
      if (parts.length === 2 && parts[0] === 'datapacks') {
        return inside(root, relative)
      }
      if (parts.length !== 2 || !Object.values(directories).includes(parts[0])) throw Error('资源恢复路径无效')
      return inside(root, relative)
    }
    for (const { source, target } of placements) {
      const expected = await fs.stat(inside(stage, source))
      const file = await destination(target)
      if (!file) continue
      const actual = await fs.lstat(file).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (actual?.isFile() && actual.ino === expected.ino && actual.dev === expected.dev) {
        await fs.rm(file, { force: true })
      }
    }
    for (const { original, backup } of backups) {
      const copy = inside(stage, backup)
      if (await exists(copy)) {
        const target = await destination(original)
        if (target) await fs.rename(copy, target)
      }
    }
  }
  await fs.rm(stage, { recursive: true, force: true })
}

async function commitResources(root, stage, entries, job, world) {
  const datapacks = entries.some(({ type }) => type === 'datapack') ? await dataPackDirectory(root, world, true) : null
  const directory = path.join(root, 'mods')
  const names = await fs.readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const installed = []
  if (entries.some((entry) => entry.type === 'mod')) {
    for (const name of names) {
      if (!name.isFile() || !/\.jar(?:\.disabled)?$/i.test(name.name)) continue
      const file = inside(directory, name.name)
      installed.push({ file, disabled: /\.disabled$/i.test(name.name), ids: await modIds(file) })
    }
  }
  const handled = new Set()
  const targets = new Set()
  const changes = []
  for (const entry of entries) {
    if (entry.ids.some((id) => handled.has(id))) throw Error(`必需文件间存在重复的 Mod ID：${entry.name}`)
    entry.ids.forEach((id) => handled.add(id))
    const replaced = installed.filter((item) => item.ids.some((id) => entry.ids.includes(id)))
    if (replaced.some((item) => item.ids.some((id) => !entry.ids.includes(id)))) {
      throw Error(`旧文件还提供其他 Mod，无法自动替换：${entry.name}`)
    }
    const parent = entry.type === 'datapack' ? datapacks : path.join(root, directories[entry.type])
    const disabled = replaced.length && replaced.every((item) => item.disabled)
    const target = inside(parent, entry.name + (disabled ? '.disabled' : ''))
    const old = new Set(replaced.map((item) => item.file))
    const key = target.toLowerCase()
    if (targets.has(key)) throw Error(`必需文件重名：${entry.name}`)
    targets.add(key)
    for (const candidate of [inside(parent, entry.name), inside(parent, entry.name + '.disabled')]) {
      if (!await exists(candidate) || [...old].some((file) => file.toLowerCase() === candidate.toLowerCase())) continue
      const algorithm = entry.file.hashes.sha512 ? 'sha512' : 'sha1'
      if (candidate === target && await hashFile(candidate, algorithm) === entry.file.hashes[algorithm].toLowerCase()) continue
      throw Error(`目标已有同名文件：${path.basename(candidate)}`)
    }
    const unchanged = await exists(target) && !old.size
    if (!unchanged) changes.push({ ...entry, target, old })
  }
  await job.checkpoint()
  const relative = (file) => path.relative(root, file).split(path.sep).join('/')
  const backups = [...new Set(changes.flatMap((entry) => [...entry.old]))].map((file, index) => ({
    original: relative(file), backup: 'old-' + index,
  }))
  const placements = changes.map((entry) => ({ source: path.basename(entry.source), target: relative(entry.target) }))
  const marker = path.join(stage, 'transaction.json')
  await atomicWrite(marker, JSON.stringify({ backups, placements }))
  for (const { original, backup } of backups) {
    await fs.rename(inside(root, original), inside(stage, backup))
  }
  for (const change of changes) {
    await fs.mkdir(path.dirname(change.target), { recursive: true })
    await fs.link(change.source, change.target)
  }
  await fs.unlink(marker)
}

async function getPack(game, data, job) {
  const platform = data.platform || 'modrinth'
  const row = await getVersion(platform, data.id, data.versionId)
  if (row.project_id !== data.id) throw Error('整合包版本与项目不匹配')
  const file = selectFile(row, platform)
  const extension = platform === 'curseforge' ? '.zip' : '.mrpack'
  if (!file.filename.toLowerCase().endsWith(extension)) throw Error(`整合包需要 ${extension} 文件`)
  const target = path.join(game.cache, 'packs', filename(row.id) + extension)
  await getFile(job, `下载 ${row.name}`, file, target, game.settings().source === 'mirror', true)
  return target
}

const packCacheFile = (cache, algorithm, hash) => inside(cache, `pack-files/${algorithm}/${hash.toLowerCase()}`)

async function cachedPackFile(file, hash, size) {
  const stat = await fs.stat(file).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error))
  return stat?.isFile() && (!size || stat.size === size) && await hashFile(file, 'sha1') === hash.toLowerCase()
}

async function copyInstalledPackFile(roots, entry, output, hash, signal, directories) {
  const tryCopy = async (source) => {
    signal.throwIfAborted()
    const info = await fs.lstat(source).catch(() => null)
    if (!info?.isFile() || (entry.fileSize && info.size !== entry.fileSize)) return false
    await fs.mkdir(path.dirname(output), { recursive: true })
    const copied = await fs.copyFile(source, output).then(() => true, () => false)
    if (!copied) return false
    if (await hashFile(output, entry.algorithm) === hash) return true
    await fs.rm(output, { force: true })
    return false
  }
  const scanned = new Set()
  for (const root of roots) {
    const exact = inside(root, entry.path)
    const alternate = /\.disabled$/i.test(exact) ? exact.slice(0, -'.disabled'.length) : exact + '.disabled'
    for (const file of [exact, alternate]) {
      scanned.add(file.toLowerCase())
      if (await tryCopy(file)) return true
    }
  }
  if (!entry.fileSize) return false
  for (const root of roots) {
    const directory = path.dirname(inside(root, entry.path))
    if (!directories.has(directory)) {
      directories.set(directory, (async () => {
        const indexed = new Map()
        const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
        await Promise.all(entries.filter((file) => file.isFile()).map(async ({ name }) => {
          const file = inside(directory, name)
          const stat = await fs.lstat(file).catch(() => null)
          if (!stat?.isFile()) return
          if (!indexed.has(stat.size)) indexed.set(stat.size, [])
          indexed.get(stat.size).push(file)
        }))
        return indexed
      })())
    }
    const files = (await directories.get(directory)).get(entry.fileSize) || []
    for (const file of files) {
      if (scanned.has(file.toLowerCase())) continue
      scanned.add(file.toLowerCase())
      if (await tryCopy(file)) return true
    }
  }
  return false
}

function packFileSources(url, preferMirror) {
  if (!forgeCdn.test(url)) return modrinthFileSources(url, preferMirror)
  const source = httpsUrl(url)
  const forge = ['mediafilez', 'edge', 'media']
    .map((host) => 'https://' + host + '.forgecdn.net' + source.pathname + source.search)
  const mirror = 'https://mod.mcimirror.top' + source.pathname + source.search
  const [primary, ...alternates] = forge
  return preferMirror ? [mirror, primary, ...alternates] : [primary, mirror, ...alternates]
}

async function supplyPackFiles(cache, expected, chosen) {
  const remaining = new Map(expected.map((file) => [file.hash, file]))
  for (const source of chosen) {
    const stat = await fs.stat(source)
    if (!stat.isFile() || ![...remaining.values()].some((file) => !file.size || file.size === stat.size)) continue
    const digest = await hashFile(source, 'sha1')
    const file = remaining.get(digest)
    if (!file || (file.size && stat.size !== file.size)) continue
    const target = packCacheFile(cache, 'sha1', digest)
    const temp = target + '.' + randomUUID() + '.part'
    await fs.mkdir(path.dirname(target), { recursive: true })
    try {
      await fs.copyFile(source, temp)
      if (!await cachedPackFile(temp, file.hash, file.size)) throw Error(`文件已变化：${file.name}`)
      await fs.rename(temp, target)
      remaining.delete(digest)
    } finally {
      await fs.rm(temp, { force: true })
    }
  }
  return expected.filter((file) => remaining.has(file.hash))
}

function packFileOwner(format, item) {
  if (format === 'curseforge' && Number.isSafeInteger(item.projectID)) return 'curseforge:' + item.projectID
  if (format === 'modrinth') {
    for (const url of item.downloads || []) {
      const match = /^https:\/\/cdn\.modrinth\.com\/data\/([a-z\d]+)\/versions\/[a-z\d]+\//i.exec(url)
      if (match) return 'modrinth:' + match[1]
    }
  }
  return undefined
}

const optionalFileKey = (format, item) => packFileOwner(format, item) || item.path || String(item.fileID)

async function downloadPackFiles(game, target, format, entries, job, threads, reuseRoots, overrides, owners) {
  if (!entries.length) return
  const preferMirror = game.settings().source === 'mirror'
  const files = format === 'curseforge'
    ? await job.transfer('获取 Mod 下载信息', async (signal) => {
      const records = await cursePackFiles(entries, signal)
      const resolved = []
      for (const item of entries) {
        signal.throwIfAborted()
        try {
          resolved.push({ ...await curseFile(item, signal, records), owner: packFileOwner(format, item) })
        } catch (error) {
          signal.throwIfAborted()
          const name = records.get(item.fileID)?.fileName || `项目 ${item.projectID}，文件 ${item.fileID}`
          throw Error(`CurseForge · ${name}：${error.message}`, { cause: error })
        }
      }
      return resolved
    }) : entries.map((item) => ({ ...item, hash: item.hashes?.sha512, algorithm: 'sha512', owner: packFileOwner(format, item) }))
  const missing = new Map()
  const ready = []
  for (const entry of files) {
    await job.checkpoint()
    if (typeof entry.path === 'string' && overrides?.has(overrideKey(entry.path))) continue
    if (entry.owner) owners[entry.path] = entry.owner
    ready.push({ ...entry, size: entry.fileSize })
  }
  const pending = new Map()
  const outputs = new Map()
  const localDirectories = new Map()
  await downloadBatch(job, '下载整合包文件', ready, threads, async (entry, signal, meter, index) => {
    const output = inside(target, entry.path)
    const pattern = entry.algorithm === 'sha1' ? /^[0-9a-f]{40}$/i : /^[0-9a-f]{128}$/i
    if (!Array.isArray(entry.downloads) || (!entry.downloads.length && !entry.manual) || !pattern.test(entry.hash)) {
      throw Error('整合包文件缺少下载地址或校验值')
    }
    const hash = entry.hash.toLowerCase()
    const key = output.toLowerCase()
    const previous = outputs.get(key)
    if (previous && previous.index !== index) {
      if (previous.hash !== hash) throw Error(`整合包包含冲突文件：${entry.path}`)
      return
    }
    outputs.set(key, { index, hash })
    if (reuseRoots.length && await copyInstalledPackFile(reuseRoots, entry, output, hash, signal, localDirectories)) return
    const cache = packCacheFile(game.cache, entry.algorithm, hash)
    let ready = pending.get(cache)
    if (!ready) {
      ready = (async () => {
        if (entry.manual && await cachedPackFile(cache, hash, entry.fileSize)) return true
        const candidates = format === 'modrinth' ? [...new Set(entry.downloads.flatMap((url) =>
          packFileSources(url, preferMirror)))] : curseSources(entry.downloads, preferMirror)
        const sources = []
        let invalidSource
        for (const candidate of candidates) {
          try {
            const url = httpsUrl(candidate)
            if (format === 'modrinth' && !forgeCdn.test(url.toString()) &&
                !['cdn.modrinth.com', 'mod.mcimirror.top', 'github.com', 'raw.githubusercontent.com', 'gitlab.com'].includes(url.hostname)) {
              throw Error(`整合包下载域名不受支持：${url.hostname}`)
            }
            sources.push(url.toString())
          } catch (error) {
            invalidSource = error
          }
        }
        try {
          if (!sources.length && invalidSource) throw invalidSource
          await download(sources, cache, {
            signal, onProgress: meter, size: entry.fileSize, hash,
            algorithm: entry.algorithm,
          })
          return true
        } catch (error) {
          signal.throwIfAborted()
          if (entry.manual) return false
          throw Error(`${entry.path}：${error.message}`, { cause: error })
        }
      })().finally(() => pending.delete(cache))
      pending.set(cache, ready)
    }
    const available = await ready
    signal.throwIfAborted()
    if (!available) {
      if (!entry.manual) throw Error(`${entry.path}：没有可用的下载源`)
      missing.set(entry.manual.fileID, entry.manual)
      return
    }
    await fs.mkdir(path.dirname(output), { recursive: true })
    await fs.copyFile(cache, output)
  })
  if (missing.size) throw Object.assign(Error(`${missing.size} 个必需文件未能下载并通过校验，可以重试或导入原文件`),
    { missingFiles: [...missing.values()] })
}

const stagedPack = (game, id) => inside(path.join(game.root, 'pack-staging'), id + '.json')

async function discardPackStage(game, id) {
  const record = stagedPack(game, id)
  if (!await exists(record)) return
  await fs.rm(game.instanceRoot(id), { recursive: true, force: true })
  await fs.rm(record, { force: true })
}

async function importPack(game, file, job, commit, {
  plan, name, source, local = false, reuseRoots = [], instanceId, optionalDefaults = [], updating = false,
  dirPath, dirId, isolationMode, sharedConvention = false,
} = {}) {
  const stageFile = updating ? stagedPack(game, instanceId) : null
  async function applyPrepared(candidate, step) {
    let keep = false
    try {
      return await commit(candidate, step)
    } catch (error) {
      keep = isJobPause(error)
      throw error
    } finally {
      if (!keep && stageFile) await discardPackStage(game, instanceId)
    }
  }
  if (stageFile && await exists(stageFile)) {
    const candidate = await readJson(stageFile).catch(() => null)
    const candidateRoot = game.instanceRoot(instanceId)
    const validSource = candidate?.id === instanceId && candidate.pack?.managed &&
      candidate.pack.platform === (source?.platform || 'local') &&
      candidate.pack.project === source?.project && candidate.pack.releaseId === source?.releaseId
    if (validSource && await exists(candidateRoot)) {
      job.update('复核已暂存的整合包')
      const actual = await packFiles(candidateRoot, job.checkpoint)
      const expected = Object.entries(candidate.pack.managed)
      if (Object.keys(actual).length === expected.length && expected.every(([key, hash]) => actual[key] === hash)) {
        const [finish] = job.stages([['应用整合包变更']])
        return finish((step) => applyPrepared(candidate, step))
      }
    }
    await discardPackStage(game, instanceId)
  }
  plan ||= await inspectPack(file, path.parse(file).name)
  const { format, release, prefixes, files, overrides } = plan
  if (source?.platform === 'curseforge' && !local && format !== 'curseforge') throw Error('此文件不是 CurseForge 整合包')
  const spec = { ...plan.spec, name: name || plan.spec.name, ...(dirPath ? { dirPath, dirId } : {}) }
  if (!local && game.runtimeFolders) {
    let versionName
    try { versionName = filename(plan.spec.name) } catch { /* Display names need not be valid paths. */ }
    if (versionName) reuseRoots = [...new Set([...reuseRoots, ...game.runtimeFolders()
      .map((root) => inside(root, 'versions/' + versionName))])]
  }
  const instance = game.newInstance(spec)
  if (instanceId) instance.id = instanceId
  const target = game.instanceRoot(instance.id)
  const optional = files.flatMap((item, id) =>
    item.env?.client !== 'unsupported' &&
    (item.required === false || item.env?.client === 'optional') ? [{ id, item }] : [])
  let selection = job.packSelection || []
  const selectedBefore = new Set(optionalDefaults)
  if (optional.length && !job.packSelection && job.choosePackFiles) {
    const records = format === 'curseforge' ? await job.transfer('读取可选文件', (signal) =>
      cursePackFiles(optional.map(({ item }) => item), signal)) : new Map()
    selection = job.choosePackFiles(optional.map(({ item, id }) => ({
      id, label: item.path || records.get(item.fileID)?.fileName || `CurseForge 文件 ${item.fileID}`,
      ...(selectedBefore.has(optionalFileKey(format, item)) && { selected: true }),
    })))
  }
  const chosen = new Set(selection)
  const selectedOptional = optional.filter(({ id }) => chosen.has(id)).map(({ item }) => optionalFileKey(format, item))
  const owners = Object.create(null)
  const entries = files.filter((item, id) => item.env?.client !== 'unsupported' &&
    ((item.required !== false && item.env?.client !== 'optional') || chosen.has(id)))
    .map((item) => ({ ...item, size: item.fileSize }))
    .sort((a, b) => (b.size || 0) - (a.size || 0))
  const [prepare, fetchPack, installGame, extract, finish] = job.stages([
    ['准备实例'], ['补齐整合包文件', entries.length], ['安装 Minecraft 与加载器'], ['解压整合包'], ['校验并写入实例'],
  ])
  const threads = game.settings().threads
  const reuseRuntimes = reuseRoots.filter((root) => path.basename(path.dirname(root)).toLowerCase() === 'versions')
    .map((root) => path.resolve(root, '..', '..'))
  const stopOnFailure = (work) => work.catch((error) => {
    job.fail?.(error)
    throw error
  })
  const preparePack = async (budget) => {
    const downloadFiles = () => fetchPack((step) =>
      downloadPackFiles(game, target, format, entries, step, budget, reuseRoots, overrides, owners))
    const extractFiles = () => extract(async (step) => {
      step.update('解压实例文件')
      if (overrides) {
        const entries = new Map([...overrides.values()].map(({ entry, relative }) => [entry, relative]))
        await unpack(file, (name) => entries.has(name) ? inside(target, entries.get(name)) : null, step.checkpoint)
        return
      }
      for (const prefix of prefixes) {
        await unpack(file, (name) => {
          const relative = name.startsWith(prefix) ? name.slice(prefix.length) : ''
          if (!relative || runtimeFiles.test(relative) || (format === 'hmcl' && relative === 'pack.json')) return null
          return inside(target, relative)
        }, step.checkpoint)
      }
    })
    if (overrides) {
      const results = await Promise.allSettled([downloadFiles(), extractFiles()].map(stopOnFailure))
      const failure = results.find((result) => result.status === 'rejected')
      if (failure) throw failure.reason
    } else {
      await downloadFiles()
      await extractFiles()
    }
  }
  try {
    await prepare(() => fs.mkdir(target, { recursive: true }))
    let installed
    if (threads > 1) {
      const results = await Promise.allSettled([
        installGame((step) => game.install(spec, { ...step, threads, reuseRuntimes })),
        preparePack(threads),
      ].map(stopOnFailure))
      const failure = results.find((result) => result.status === 'rejected')
      if (failure) throw failure.reason
      installed = results[0].value
    } else {
      installed = await installGame((step) => game.install(spec, { ...step, reuseRuntimes }))
      await preparePack(threads)
    }
    return await finish(async (step) => {
      step.update('核对整合包文件')
      const managed = await packFiles(target, step.checkpoint)
      const cover = await instanceArtwork(target) ? '' : await archiveArtwork(file, 'modpack')
      await step.checkpoint()
      const candidate = { ...instance, ...installed,
        pack: { format, release, title: plan.spec.name, ...(source || { platform: 'local' }), managed, owners, selectedOptional,
          ...(cover ? { cover } : {}) },
        memory: Number.isInteger(spec.memory) && spec.memory >= 1 && spec.memory <= 16 ? spec.memory : 0 }
      if (dirPath) {
        // 暂存始终在数据根；只有最终成品整体搬进导入目录，失败时不会碰目标
        candidate.isolation = isolationMode
          ? defaultIsolation(isolationMode, candidate.loader, installed.versionType)
          : !sharedConvention
        const destination = game.gamePath(candidate)
        if (await exists(destination)) throw Error('目标目录已存在同名版本文件夹，请更换名称或先移除该版本')
        await fs.mkdir(path.dirname(destination), { recursive: true })
        await moveDir(target, destination)
      }
      if (stageFile) await atomicWrite(stageFile, JSON.stringify(candidate))
      return applyPrepared(candidate, step)
    })
  } catch (error) {
    if (!(stageFile && isJobPause(error) && await exists(stageFile))) {
      await fs.rm(target, { recursive: true, force: true })
    }
    throw error
  }
}

async function exportInstance(game, instance, output, includeSaves) {
  if (instance.loader === 'optifine') throw Error('OptiFine 实例可单独备份存档。请从官网获取安装包后重建实例。')
  const { name, version, loader, loaderVersion, memory } = instance
  const home = game.gamePath(instance)
  const folders = includeSaves ? [...exportFolders, 'saves'] : exportFolders
  const manifest = JSON.stringify({ format: 1, instance: { name, version, loader, loaderVersion, memory } }, null, 2)
  await archive(output, Object.fromEntries(folders.map((folder) => [
    'overrides/' + folder, path.join(home, folder),
  ])), { 'mc-launcher.json': manifest })
}

module.exports = { search, listVersions, projectDependencies, projectAlternate, projectAlternates, findPackUpdates, packRelease, projectArtwork, installProject, getPack, inspectPack, importPack, discardPackStage,
  exportInstance, supplyPackFiles, recoverResourceInstalls }
