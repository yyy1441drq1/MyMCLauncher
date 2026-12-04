const { json } = require('./files')
const { modrinthJson } = require('./resource-api')
const { serverAddress, loaders } = require('./game')

const endpoint = 'https://api.modrinth.com/v3'
const pageSize = 16
const categories = ['smp', 'pvp', 'skyblock', 'minigames', 'technical']
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/
const versionPattern = /^[a-zA-Z0-9._+-]{1,45}$/

function projectId(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw Error('服务器项目无效')
  return value
}

function serverProject(row) {
  const server = row?.minecraft_java_server
  const content = server?.content
  const id = row?.id || row?.project_id
  if (!idPattern.test(id || '') || !server?.address || !['vanilla', 'modpack'].includes(content?.kind)) return null
  let address
  try { address = serverAddress(server.address).address } catch { return null }
  const games = (content.kind === 'vanilla' ? content.supported_game_versions : row.game_versions) || []
  if (content.kind === 'modpack' && (!idPattern.test(content.project_id || '') || !idPattern.test(content.version_id || ''))) return null
  const ping = server.ping?.data
  const slug = idPattern.test(row.slug || '') ? row.slug : id
  const rawIcon = typeof row.raw_icon_url === 'string' && /^https:\/\/cdn\.modrinth\.com\/data\//.test(row.raw_icon_url) &&
    /\.(?:gif|webp)$/i.test(row.raw_icon_url) && !/_96\.webp$/i.test(row.raw_icon_url) ? row.raw_icon_url : ''
  return {
    id, slug, url: 'https://modrinth.com/server/' + slug,
    address, kind: content.kind, name: String(row.name || row.title || id).slice(0, 120),
    summary: String(row.summary || '').slice(0, 390),
    icon: rawIcon || (/^https:\/\/cdn\.modrinth\.com\/data\//.test(row.icon_url) ? row.icon_url : ''),
    online: Number.isInteger(ping?.players_online) && ping.players_online >= 0 ? ping.players_online : null,
    max: Number.isInteger(ping?.players_max) && ping.players_max > 0 ? ping.players_max : null,
    games: Array.isArray(games) ? games.filter((game) => versionPattern.test(game)).slice(0, 150) : [],
    recommended: versionPattern.test(content.recommended_game_version || '') ? content.recommended_game_version : '',
    pack: content.kind === 'modpack' ? {
      project: content.project_id, version: content.version_id, name: String(content.project_name || '').slice(0, 120),
    } : null,
  }
}

async function searchPublicServers({ query, version, category, offset } = {}) {
  const filters = ['project_types = minecraft_java_server']
  if (typeof version === 'string' && versionPattern.test(version)) filters.push('game_versions IN [' + JSON.stringify(version) + ']')
  if (categories.includes(category)) filters.push('categories IN [' + JSON.stringify(category) + ']')
  offset = Number.isSafeInteger(offset) ? Math.min(10000, Math.max(0, offset)) : 0
  const key = typeof query === 'string' ? query.trim().slice(0, 100) : ''
  const params = new URLSearchParams({
    limit: pageSize, offset, query: key, index: key ? 'relevance' : 'minecraft_java_server.verified_plays_2w',
    new_filters: filters.join(' AND '),
  })
  const data = await json(endpoint + '/search?' + params, { timeout: 10000 })
  if (!Array.isArray(data?.hits) || !Number.isSafeInteger(data.total_hits)) throw Error('公开服目录返回了无效数据')
  return { results: data.hits.map(serverProject).filter(Boolean), next: data.hits.length && offset + data.hits.length < data.total_hits
    ? offset + data.hits.length : null }
}

function isNotFound(error) {
  const causes = error?.cause?.errors
  return error?.status === 404 || (Array.isArray(causes) && causes.length > 0 && causes.every((e) => e?.status === 404))
}

function validPackEntry(row) {
  if (!row || !Array.isArray(row.files) || !row.files.some((file) => /\.mrpack$/i.test(file.filename || ''))) return null
  const version = row.game_versions?.find((candidate) => versionPattern.test(candidate))
  const loader = row.loaders?.find((candidate) => loaders.includes(candidate))
  if (!version || !loader) return null
  return { row, version, loader }
}

function pickPackVersion(rows) {
  if (!Array.isArray(rows)) return null
  const candidates = rows.map(validPackEntry).filter(Boolean)
  return candidates.find(({ row }) => row.version_type === 'release') || candidates[0] || null
}

async function publicServerDetails(id) {
  const raw = await json(endpoint + '/project/' + projectId(id), { timeout: 10000 })
  const server = serverProject(raw)
  if (!server || server.id !== id) throw Error('该服务器已从目录下架')
  if (!server.pack) {
    const version = server.recommended || server.games[0]
    if (!version) throw Error('服主尚未提供兼容的游戏版本')
    return { ...server, version, loader: 'vanilla', release: '' }
  }
  let resolved = null
  try {
    const exact = await modrinthJson('/version/' + server.pack.version, (row) =>
      row?.id === server.pack.version && row.project_id === server.pack.project && Array.isArray(row.files))
    resolved = validPackEntry(exact)
    if (!resolved) {
      if (!exact.files.some((file) => /\.mrpack$/i.test(file.filename || ''))) throw Error('该服务器没有可用的客户端整合包')
      throw Error('该服务器整合包没有声明受支持的游戏版本和加载器')
    }
  } catch (error) {
    if (!isNotFound(error)) throw error
    let list = null
    try {
      list = await modrinthJson('/project/' + server.pack.project + '/version', Array.isArray)
    } catch (listError) {
      if (!isNotFound(listError)) throw listError
    }
    resolved = pickPackVersion(list)
    if (!resolved) {
      const version = server.games[0] || ''
      const loader = (Array.isArray(raw?.mrpack_loaders) ? raw.mrpack_loaders.find((item) => loaders.includes(item)) : '') || ''
      return {
        ...server,
        version,
        loader,
        release: '',
        packUnavailable: '该整合包暂未对第三方启动器开放下载，请前往服务器网页查看或获取',
      }
    }
  }
  const { row: pack, version, loader } = resolved
  const nextPack = pack.id === server.pack.version ? server.pack : { ...server.pack, version: pack.id }
  return { ...server, pack: nextPack, version, loader, release: String(pack.name || pack.version_number || '').slice(0, 120) }
}

function isPublicServerUrl(url) {
  return typeof url === 'string' && /^https:\/\/modrinth\.com\/server\/[a-zA-Z0-9_-]{1,64}$/.test(url)
}

module.exports = { searchPublicServers, publicServerDetails, isPublicServerUrl }
