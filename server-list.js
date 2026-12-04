const fs = require('node:fs/promises')
const path = require('node:path')
const net = require('node:net')
const { Resolver } = require('node:dns/promises')
const { createHash } = require('node:crypto')
const { gunzip, gzip } = require('node:zlib')
const { promisify } = require('node:util')
const nbt = require('nbtify')
const { atomicWrite } = require('./files')
const { serverAddress } = require('./game')

const unzip = promisify(gunzip)
const zip = promisify(gzip)
const fileLimit = 8 * 1024 * 1024
const packetLimit = 128 * 1024
const pngMagic = Buffer.from('89504e470d0a1a0a', 'hex')
const javaNbt = { rootName: true, endian: 'big', compression: null, bedrockLevel: false }

async function readServerFile(directory) {
  const filename = path.join(directory, 'servers.dat')
  const handle = await fs.open(filename, 'r').catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!handle) return { filename, revision: 'missing', compressed: false, root: new nbt.NBTData({ servers: [] }) }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > fileLimit) throw Error('servers.dat 超过大小限制或不是文件')
    const buffer = await handle.readFile()
    if (buffer.length > fileLimit) throw Error('servers.dat 超过大小限制')
    const compressed = buffer[0] === 0x1f && buffer[1] === 0x8b
    const content = compressed ? await unzip(buffer, { maxOutputLength: fileLimit }) : buffer
    const revision = createHash('sha256').update(buffer).digest('hex')
    const root = await nbt.read(content, javaNbt)
    const servers = root.data.servers
    if (!Array.isArray(servers) || (servers.length && servers[nbt.TAG_TYPE] !== nbt.TAG.COMPOUND)) {
      throw Error('无法识别 servers.dat 的服务器列表')
    }
    return { filename, revision, compressed, root }
  } finally {
    await handle.close()
  }
}

function iconSource(tag) {
  if (typeof tag !== 'string' || tag.length > 65536) return ''
  const payload = tag.replace(/^data:image\/png;base64,/, '')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return ''
  const data = Buffer.from(payload, 'base64')
  if (data.length < 24 || !data.subarray(0, 8).equals(pngMagic) ||
      data.readUInt32BE(16) !== 64 || data.readUInt32BE(20) !== 64) return ''
  return 'data:image/png;base64,' + data.toString('base64')
}

function serverView({ revision, root }) {
  return {
    revision,
    servers: root.data.servers.map((row, index) => ({
      index,
      name: typeof row.name === 'string' ? row.name : '',
      address: typeof row.ip === 'string' ? row.ip : '',
      icon: iconSource(row.icon),
      resources: row.acceptTextures instanceof nbt.Int8 ? (Number(row.acceptTextures) ? 'always' : 'never') : 'ask',
    })),
  }
}

const readServers = async (directory) => serverView(await readServerFile(directory))

function flattenChatText(node, depth = 0) {
  if (depth > 8 || node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((item) => flattenChatText(item, depth + 1)).join('')
  if (typeof node === 'object') {
    const head = typeof node.text === 'string' ? node.text : ''
    const extra = Array.isArray(node.extra) ? flattenChatText(node.extra, depth + 1) : ''
    return head + extra
  }
  return ''
}

const VERSION_RANGE = 'v?\\d+\\.\\d+(?:\\.\\d+|\\.x|\\+)?(?:\\s*[-~–—/到至]\\s*v?\\d+\\.\\d+(?:\\.\\d+|\\.x|\\+)?)?'
const PLATFORM_PREFIX = '(?:(?:minecraft|mc|java(?:\\s+edition)?|bedrock|folia|paper|purpur|spigot|fabric|forge|neoforge|vanilla)\\s*)'
const LEADING_BRACKET_VER = new RegExp(`^[\\[\\(【<《]\\s*${PLATFORM_PREFIX}?${VERSION_RANGE}\\s*[\\]\\)】>》]\\s*[-–—|·•:：/»«★☆]*\\s*`, 'i')
const LEADING_BARE_VER = new RegExp(`^${PLATFORM_PREFIX}?${VERSION_RANGE}(?:\\s*[-–—|·•:：/»«]+\\s*|\\s+)`, 'i')
const LEADING_BARE_BRAND = /^(?:minecraft|mc)(?:\s+java(?:\s+edition)?)?\s*[-–—|·•:：/»«]+\s*/i
const TRAILING_VER = new RegExp(`\\s*(?:[\\[\\(【<《]\\s*${PLATFORM_PREFIX}?${VERSION_RANGE}\\s*[\\]\\)】>》]|[-–—|·•:：/]+\\s*${PLATFORM_PREFIX}?${VERSION_RANGE})\\s*$`, 'i')

function cleanServerTitle(raw) {
  let text = String(raw || '').trim()
  let prev = ''
  while (text && text !== prev) {
    prev = text
    text = text
      .replace(LEADING_BRACKET_VER, '')
      .replace(LEADING_BARE_VER, '')
      .replace(LEADING_BARE_BRAND, '')
      .replace(TRAILING_VER, '')
      .replace(/^[-–—|·•:：/»«★☆\s]+|[-–—|·•:：/»«★☆\s]+$/g, '')
      .trim()
  }
  return text
}

function extractServerName(description) {
  const plain = flattenChatText(description).replace(/§[0-9a-fk-orx]/gi, '')
  const lines = plain
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const chosen = lines.find((line) => /[A-Za-z0-9\u4e00-\u9fff]/.test(line)) || lines[0] || ''
  const cleaned = cleanServerTitle(chosen)
  return (cleaned || chosen).slice(0, 60).trim()
}

async function changeServers(directory, { revision, action, index, direction, name, address, icon, resources }) {
  const file = await readServerFile(directory)
  if (revision !== file.revision) throw Error('游戏服务器列表已更新，请刷新后重试')
  const rows = file.root.data.servers
  if (action !== 'add' && (!Number.isInteger(index) || index < 0 || index >= rows.length)) throw Error('服务器条目已变化')
  if (action === 'add' || action === 'edit') {
    if (typeof address !== 'string' || !address.trim() || address.length > 300) throw Error('请输入有效的服务器地址')
    const target = serverAddress(address).address
    const rawName = typeof name === 'string' ? name.trim() : ''
    const label = rawName || target.slice(0, 60)
    if (!label || label.length > 60) throw Error('请输入 1–60 字的服务器名称')
    if (!['ask', 'always', 'never'].includes(resources)) throw Error('服务器资源包选项无效')
    const row = action === 'add' ? {} : rows[index]
    row.name = label
    row.ip = target
    const validIcon = iconSource(icon)
    if (validIcon && (action === 'add' || !row.icon)) {
      row.icon = validIcon.replace(/^data:image\/png;base64,/, '')
    }
    if (resources === 'ask') delete row.acceptTextures
    else row.acceptTextures = new nbt.Int8(resources === 'always' ? 1 : 0)
    if (action === 'add') rows.push(row)
  } else if (action === 'remove') {
    rows.splice(index, 1)
  } else if (action === 'move') {
    const next = index + direction
    if (![1, -1].includes(direction) || next < 0 || next >= rows.length) throw Error('无法移动到该位置')
    const item = rows[index]
    rows[index] = rows[next]
    rows[next] = item
  } else throw Error('未知的服务器操作')
  rows[nbt.TAG_TYPE] = nbt.TAG.COMPOUND
  const content = await nbt.write(file.root)
  if (content.length > fileLimit) throw Error('服务器列表超过大小限制')
  const buffer = file.compressed ? await zip(content) : content
  if ((await readServerFile(directory)).revision !== file.revision) throw Error('游戏服务器列表已更新，请刷新后重试')
  await atomicWrite(file.filename, buffer)
  file.revision = createHash('sha256').update(buffer).digest('hex')
  return serverView(file)
}

function varInt(value) {
  const bytes = []
  while (value >= 128) {
    bytes.push((value & 127) | 128)
    value >>>= 7
  }
  return Buffer.from([...bytes, value])
}

function readVarInt(buffer, offset) {
  let value = 0
  for (let i = 0; i < 5 && offset + i < buffer.length; i++) {
    const byte = buffer[offset + i]
    value += (byte & 127) * 2 ** (i * 7)
    if (!(byte & 128)) return { value, offset: offset + i + 1 }
  }
  if (buffer.length >= offset + 5) throw Error('服务器响应格式无效')
  return null
}

async function resolveStatusEndpoint({ ip, port }) {
  if (port !== 25565 || net.isIP(ip) || !ip.includes('.')) return { host: ip, port }
  const resolver = new Resolver({ timeout: 1200, tries: 1 })
  const records = await resolver.resolveSrv('_minecraft._tcp.' + ip).catch(() => [])
  const record = records.sort((a, b) => a.priority - b.priority)[0]
  return record?.name && record.port ? { host: record.name, port: record.port } : { host: ip, port }
}

async function queryServerStatus(address) {
  if (typeof address !== 'string' || !address.trim() || address.length > 300) return null
  const target = serverAddress(address)
  const endpoint = await resolveStatusEndpoint(target)
  const host = Buffer.from(target.ip)
  const port = Buffer.alloc(2)
  port.writeUInt16BE(endpoint.port)
  const handshake = Buffer.concat([Buffer.from([0]), varInt(763), varInt(host.length), host, port, Buffer.from([1])])
  return new Promise((resolve) => {
    const socket = net.createConnection(endpoint)
    let response = Buffer.alloc(0)
    let completed = false
    const finish = (status = null) => {
      if (completed) return
      completed = true
      clearTimeout(timer)
      socket.destroy()
      resolve(status)
    }
    const timer = setTimeout(finish, 3500)
    socket.on('error', () => finish())
    socket.on('close', () => finish())
    socket.once('connect', () => socket.write(Buffer.concat([varInt(handshake.length), handshake, Buffer.from([1, 0])])))
    socket.on('data', (chunk) => {
      if (response.length + chunk.length > packetLimit) return finish()
      response = Buffer.concat([response, chunk])
      try {
        const frame = readVarInt(response, 0)
        if (!frame) return
        const end = frame.offset + frame.value
        if (frame.value < 2 || end > packetLimit) return finish()
        if (response.length < end) return
        const packet = response.subarray(0, end)
        const type = readVarInt(packet, frame.offset)
        if (type?.value !== 0) return finish()
        const length = readVarInt(packet, type.offset)
        if (!length || length.offset + length.value !== end) return finish()
        const payload = JSON.parse(packet.toString('utf8', length.offset))
        const players = payload?.players
        if (!Number.isSafeInteger(players?.online) || players.online < 0) return finish()
        const max = Number.isSafeInteger(players.max) && players.max >= players.online ? players.max : null
        const result = { online: players.online, max }
        const name = extractServerName(payload?.description)
        if (name) result.name = name
        const icon = iconSource(payload?.favicon)
        if (icon) result.icon = icon
        finish(result)
      } catch { finish() }
    })
  })
}

module.exports = { readServers, changeServers, queryServerStatus }
