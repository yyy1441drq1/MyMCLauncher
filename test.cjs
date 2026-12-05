const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: sleep } = require('node:timers/promises')
const { inside, archive, unpack, zipJson, atomicWrite, download, hashFile, withDownloadLimit, moveDir } = require('./files')
const { archiveArtwork, instanceArtwork, modIds, readModMetadata, projectIconCache } = require('./artwork')
const { modProjectArtwork } = require('./mod-artwork')
const { createNewsCache, newsArticleUrl } = require('./news')
const { splitArguments, serverAddress, Game, javaInstaller, downloadBatch } = require('./game')
const { launchDefaults, migrateLaunchSettings, automaticMemory, launchMemory, launchResolution, defaultIsolation } = require('./launch-settings')
const { Jobs, JobInterrupted } = require('./jobs')
const { inspectPack, cursePackFiles, curseFile } = require('./pack-plan')
const { LocalPacks } = require('./local-packs')
const { browserAuthorization } = require('./microsoft-browser')
const { getPack, importPack, listVersions, findPackUpdates, supplyPackFiles, installProject, recoverResourceInstalls, projectArtwork } = require('./content')
const { installForgeArchive } = require('./forge-archive')
const { resolveDataRoot } = require('./data-root')
const { detectGameDir, scanRoot, knownGameDirCandidates, countVersions, probeWritable, rootUsesSharedData } = require('./game-dirs')
const { MinecraftFolder } = require('@xmcl/core')
const { createHash, verify } = require('node:crypto')

test('news filters for Java, separates update notes, and keeps cached sources through a partial outage', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-news-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'news.json')
  const observed = []
  let offline = false
  const fetcher = async (value) => {
    const url = new URL(value)
    observed.push(url.pathname)
    if (url.pathname === '/v2/news.json') {
      const entry = {
        title: 'An official article', date: '2026-11-24', text: '<p>A &amp; B</p><script>bad()</script>',
        readMoreLink: 'https://www.minecraft.net/en-us/article/test?OCID=Launcher',
        newsPageImage: { url: '/v2/images/test.jpg' }, newsType: ['Java'],
      }
      return Response.json({ entries: [
        { ...entry, title: 'Bedrock only', newsType: ['Bedrock'] },
        entry,
        { ...entry, title: 'Duplicate' },
        { ...entry, readMoreLink: 'https://example.test/article/test' },
      ] })
    }
    if (url.pathname === '/v2/javaPatchNotes.json') {
      return Response.json({ entries: [ {
        title: 'Java preview', version: '26.4-pre-2', type: 'snapshot',
        date: '2026-11-27T10:00:38.000Z', shortText: 'Summary',
        contentPath: 'javaPatchNotes/26-4-pre-release-2.json',
      } ] })
    }
    if (url.pathname === '/v2/javaPatchNotes/26-4-pre-release-2.json') {
      return Response.json({ body: '<h2>Changes</h2><p>Fixes &amp; improvements</p>' })
    }
    if (offline) throw Error('source offline')
    return new Response('<rss><channel><item><title><![CDATA[Modrinth update]]></title>' +
      '<description><![CDATA[<p>Community &amp; servers.</p>]]></description>' +
      '<link>https://modrinth.com/news/article/community/</link>' +
      '<pubDate>Mon, 23 Nov 2026 12:00:00 GMT</pubDate></item></channel></rss>')
  }
  const client = createNewsCache(file, fetcher)
  assert.deepEqual((await client.get()).items, [])
  const [first, second] = await Promise.all([client.refresh(), client.refresh()])
  assert.deepEqual(second, first)
  assert.equal(observed.length, 3)
  assert.deepEqual(first.items.map(({ title }) => title), ['Java preview', 'An official article', 'Modrinth update'])
  assert.equal(first.items[0].type, 'preview')
  assert.equal(first.items[1].summary, 'A & B')
  assert.equal(first.items[1].image, 'https://launchercontent.mojang.com/v2/images/test.jpg')
  assert.equal(first.items[1].link, 'https://www.minecraft.net/en-us/article/test')
  assert.equal(first.items[2].summary, 'Community & servers.')
  assert.match(await client.patchNotes('26.4-pre-2'), /Fixes & improvements/)
  assert.equal(await client.patchNotes('../../other'), '')
  assert.equal(newsArticleUrl('https://minecraft.net@other.test/article/test'), '')
  assert.equal(newsArticleUrl('https://modrinth.com/news/../account'), '')

  offline = true
  const reopened = createNewsCache(file, fetcher)
  assert.deepEqual((await reopened.get()).items, first.items)
  assert.deepEqual((await reopened.refresh()).items, first.items)
  assert.equal(observed.length, 4)
  const refreshed = await reopened.refresh(true)
  assert.deepEqual(refreshed.unavailable, ['modrinth'])
  assert.deepEqual(refreshed.items, first.items)
  assert.deepEqual((await createNewsCache(file, fetcher).get()).items, first.items)
})
const { makeSkinLibrary, littleSkinSearch, littleSkinPageCount, serveOfflineSkin, skinSize, mojangSkinUrl } = require('./skin-library')
const { readServers, changeServers, queryServerStatus } = require('./server-list')
const { latestWorld, recentDestination } = require('./home-play')
const { searchPublicServers, publicServerDetails } = require('./public-servers')

test('recent play uses the actual save folder and rejects missing or out-of-directory saves', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-home-play-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const nbt = require('nbtify')
  const world = path.join(root, 'saves', 'World 3')
  const log = path.join(root, 'recent.json')
  await fs.mkdir(world, { recursive: true })
  await fs.writeFile(path.join(world, 'level.dat'), await nbt.write({ Data: { LevelName: '樱花山谷' } }, { compression: 'gzip' }))
  const time = Date.parse('2026-11-26T03:00:00Z')
  const entry = { type: 'singleplayer', id: 'World 3', name: '樱花山谷', lastPlayedTime: new Date(time).toISOString() }
  await fs.writeFile(log, JSON.stringify([entry]))
  assert.deepEqual(await recentDestination(log, root, serverAddress),
    { kind: 'world', target: 'World 3', title: '樱花山谷', time })
  assert.equal((await latestWorld(root)).title, '樱花山谷')
  await fs.writeFile(log, JSON.stringify({ ...entry, id: '../World 3' }))
  assert.equal(await recentDestination(log, root, serverAddress), null)
  await fs.writeFile(log, JSON.stringify([{ ...entry, type: 'multiplayer', id: 'mc.example:25566', name: '山谷联机服' }]))
  assert.deepEqual(await recentDestination(log, root, serverAddress),
    { kind: 'server', target: 'mc.example:25566', title: '山谷联机服', time })
})

test('public server discovery reads declared compatibility and the exact required modpack version', async (t) => {
  const server = { project_id: 'server123', name: '精灵联机', minecraft_java_server: {
    address: 'mc.example:25566', content: { kind: 'modpack', project_id: 'pack123', version_id: 'version123', project_name: '精灵整合包' },
  } }
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.pathname === '/v3/search') {
      assert.equal(url.searchParams.get('new_filters'), 'project_types = minecraft_java_server AND game_versions IN ["1.21.1"] AND categories IN ["smp"]')
      return Response.json({ hits: [server], total_hits: 1 })
    }
    if (url.pathname === '/v3/project/server123') return Response.json(server)
    if (url.pathname === '/v2/version/version123') return Response.json({
      id: 'version123', project_id: 'pack123', name: '1.4.2', game_versions: ['1.21.1'],
      loaders: ['fabric'], files: [{ filename: 'pack.mrpack' }],
    })
    throw Error('Unexpected test request ' + url.pathname)
  })
  const list = await searchPublicServers({ query: '精灵', version: '1.21.1', category: 'smp' })
  assert.equal(list.next, null)
  assert.equal(list.results[0].pack.version, 'version123')
  const details = await publicServerDetails('server123')
  assert.equal(details.version, '1.21.1')
  assert.equal(details.loader, 'fabric')
  assert.equal(details.release, '1.4.2')
})

test('public server details fall back to latest published mrpack or project metadata when bound version is 404', async (t) => {
  const staleServer = {
    project_id: 'srvStale', name: 'Stale Pack Server', game_versions: ['26.3'], mrpack_loaders: ['fabric'],
    minecraft_java_server: { address: 'play.stale.test', content: { kind: 'modpack', project_id: 'srvStale', version_id: 'missing1', project_name: 'StalePack' } },
  }
  const hiddenServer = {
    project_id: 'srvHidden', name: 'Hidden Pack Server', game_versions: ['26.3'], mrpack_loaders: ['neoforge'],
    minecraft_java_server: { address: 'play.hidden.test', content: { kind: 'modpack', project_id: 'srvHidden', version_id: 'missing2', project_name: 'HiddenPack' } },
  }
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.pathname === '/v3/project/srvStale') return Response.json(staleServer)
    if (url.pathname === '/v3/project/srvHidden') return Response.json(hiddenServer)
    if (url.pathname.endsWith('/v2/version/missing1') || url.pathname.endsWith('/v2/version/missing2')) {
      return new Response('', { status: 404 })
    }
    if (url.pathname.endsWith('/v2/project/srvStale/version')) {
      return Response.json([
        { id: 'synth1', name: '__synthetic', files: [], game_versions: [], loaders: [] },
        { id: 'pub2', name: '2.1.9', version_type: 'release', game_versions: ['26.3'], loaders: ['fabric'], files: [{ filename: 'stale.mrpack' }] },
      ])
    }
    if (url.pathname.endsWith('/v2/project/srvHidden/version')) {
      return Response.json([{ id: 'synth2', name: '__synthetic', files: [], game_versions: [], loaders: [] }])
    }
    throw Error('Unexpected test request ' + url.href)
  })
  const stale = await publicServerDetails('srvStale')
  assert.equal(stale.pack.version, 'pub2')
  assert.equal(stale.version, '26.3')
  assert.equal(stale.loader, 'fabric')
  assert.equal(stale.release, '2.1.9')
  assert.equal(stale.packUnavailable, undefined)

  const hidden = await publicServerDetails('srvHidden')
  assert.equal(hidden.version, '26.3')
  assert.equal(hidden.loader, 'neoforge')
  assert.ok(hidden.packUnavailable)
})

test('server list edits preserve Minecraft NBT fields and reject stale edits', async (t) => {
  const nbt = require('nbtify')
  const { gzipSync, gunzipSync } = require('node:zlib')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-server-list-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'servers.dat')
  const root = {
    custom: 'root value',
    servers: [{ name: '旧服务器', ip: '127.0.0.1:25565', hidden: new nbt.Int8(1) }],
  }
  await fs.writeFile(file, gzipSync(await nbt.write(root)))
  const initial = await readServers(dir)
  const added = await changeServers(dir, { revision: initial.revision, action: 'add', name: '生存服 🧪',
    address: '[::1]:25566', resources: 'always' })
  await assert.rejects(changeServers(dir, { revision: initial.revision, action: 'remove', index: 0 }), /已更新/)
  const moved = await changeServers(dir, { revision: added.revision, action: 'move', index: 1, direction: -1 })
  assert.deepEqual(moved.servers.map(({ name, address, resources }) => ({ name, address, resources })), [
    { name: '生存服 🧪', address: '[::1]:25566', resources: 'always' },
    { name: '旧服务器', address: '127.0.0.1:25565', resources: 'ask' },
  ])
  await changeServers(dir, { revision: moved.revision, action: 'edit', index: 1,
    name: '旧服改名', address: '127.0.0.1:25565', resources: 'never' })
  const bytes = gunzipSync(await fs.readFile(file))
  const { data: changedRoot } = await nbt.read(bytes)
  assert.ok(bytes.includes(Buffer.from('eda0beedb7aa', 'hex')), 'Java modified UTF-8 serializes the emoji as two surrogate code units')
  assert.equal(changedRoot.servers[0].name, '生存服 🧪')
  assert.equal(changedRoot.custom, 'root value')
  assert.deepEqual(changedRoot.servers[1].hidden, new nbt.Int8(1))
  assert.deepEqual(changedRoot.servers[1].acceptTextures, new nbt.Int8(0))
})

test('Minecraft status requests read Java player counts and tolerate unavailable status', async (t) => {
  const net = require('node:net')
  const json = Buffer.from(JSON.stringify({ players: { online: 4, max: 16 } }))
  let connected = 0
  const host = net.createServer((socket) => {
    const connection = ++connected
    socket.once('data', () => {
      if (connection === 1) socket.end(Buffer.concat([Buffer.from([json.length + 2, 0, json.length]), json]))
      else socket.end(Buffer.from([1, 1]))
    })
  })
  t.after(() => new Promise((resolve) => host.close(resolve)))
  await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve))
  const address = '127.0.0.1:' + host.address().port
  assert.deepEqual(await queryServerStatus(address), { online: 4, max: 16 })
  assert.equal(await queryServerStatus(address), null)
})

test('Minecraft status requests extract clean MOTD name and 64x64 favicon', async (t) => {
  const net = require('node:net')
  const png64 = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png64, 0)
  png64.writeUInt32BE(64, 16)
  png64.writeUInt32BE(64, 20)
  const favicon = 'data:image/png;base64,' + png64.toString('base64')
  const json = Buffer.from(JSON.stringify({
    players: { online: 27, max: 50 },
    description: { text: '§b§lMinecraft 26.1.2 - ', extra: [{ text: 'IsletopiaServer\n§7欢迎游玩' }] },
    favicon,
  }))
  const host = net.createServer((socket) => {
    socket.once('data', () => {
      const length = (value) => {
        const out = []
        while (value >= 128) { out.push((value & 127) | 128); value >>>= 7 }
        return Buffer.from([...out, value])
      }
      const body = Buffer.concat([Buffer.from([0]), length(json.length), json])
      socket.end(Buffer.concat([length(body.length), body]))
    })
  })
  t.after(() => new Promise((resolve) => host.close(resolve)))
  await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve))
  const address = '127.0.0.1:' + host.address().port
  const status = await queryServerStatus(address)
  assert.equal(status?.online, 27)
  assert.equal(status?.max, 50)
  assert.equal(status?.name, 'IsletopiaServer')
  assert.equal(status?.icon, favicon)
})

test('LittleSkin finds the actual page count and jumps to the short last page', async (t) => {
  const requested = []
  const total = 35 * 20 + 3
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    const page = Number(url.searchParams.get('page'))
    assert.equal(url.searchParams.get('keyword'), '角色')
    requested.push(page)
    const data = Array.from({ length: Math.max(0, Math.min(20, total - (page - 1) * 20)) }, (_, index) => ({
      tid: (page - 1) * 20 + index + 1, public: true, type: index % 2 ? 'alex' : 'steve',
      hd: page === 2 && index === 0,
    }))
    return Response.json({ data, next_page_url: page * 20 < total ? 'next' : null })
  })
  const first = await littleSkinSearch(' 角色 ', 1)
  assert.equal(first.items.length, 48)
  assert.equal(first.totalPages, null)
  assert.equal(first.items[20].hd, true)
  assert.equal(first.next, true)
  assert.equal(await littleSkinPageCount('角色'), 15)
  assert.ok(requested.length < 24)
  const previous = requested.length
  assert.equal(await littleSkinPageCount('角色'), 15)
  assert.equal(requested.length, previous)
  const last = await littleSkinSearch('角色', 15)
  assert.deepEqual(last.items.map(({ id }) => id),
    Array.from({ length: 31 }, (_, index) => String(673 + index)))
  assert.equal(last.totalPages, 15)
  assert.equal(last.next, false)
  assert.deepEqual(await littleSkinSearch('角色', 110), last)
  const second = await littleSkinSearch('角色', 2)
  assert.equal(second.items.length, 48)
  assert.equal(second.items[0].id, '49')
  assert.equal(second.next, true)
  assert.deepEqual(await littleSkinSearch('角色', 1), { ...first, totalPages: 15 })
})

test('LittleSkin favorites use the upstream ranking and randomized pages are stable and disjoint', async (t) => {
  const requested = new Set()
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    const sort = url.searchParams.get('sort')
    const page = Number(url.searchParams.get('page'))
    requested.add(sort)
    const data = Array.from({ length: page <= 6 ? 20 : 0 }, (_, index) => ({
      tid: (sort === 'likes' ? 200 : 0) + (page - 1) * 20 + index + 1, public: true, type: 'steve',
    }))
    return Response.json({ data, next_page_url: page < 6 ? 'next' : null })
  })
  const favorites = await littleSkinSearch('排序测试', 1, 'favorites')
  const latest = await littleSkinSearch('排序测试', 1, 'latest')
  assert.deepEqual(requested, new Set(['likes', 'time']))
  assert.equal(favorites.items[0].id, '201')
  assert.equal(latest.items[0].id, '1')
  const first = await littleSkinSearch('排序测试', 1, 'random')
  const second = await littleSkinSearch('排序测试', 2, 'random')
  assert.notDeepEqual(first.items, latest.items)
  assert.equal(new Set([...first.items, ...second.items].map(({ id }) => id)).size, 96)
  assert.deepEqual((await littleSkinSearch('排序测试', 1, 'random')).items, first.items)
})

test('an offline skin supplies a signed slim profile and its original PNG on loopback', async () => {
  const bytes = await fs.readFile(path.join(__dirname, 'steve.png'))
  assert.equal(skinSize(bytes), 64)
  assert.throws(() => skinSize(bytes.subarray(0, 20)), /PNG/)
  const profile = { id: 'af018055-631e-4fc8-a9cd-6838c9bf2db6', name: 'Steve' }
  const id = profile.id.replaceAll('-', '')
  const service = await serveOfflineSkin(profile, { bytes }, 'slim')
  try {
    assert.equal(new URL(service.server).hostname, '127.0.0.1')
    const meta = await (await fetch(service.server)).json()
    const profileUrl = service.server + '/sessionserver/session/minecraft/profile/'
    const packed = await (await fetch(profileUrl + id)).json()
    const [{ value, signature }] = packed.properties
    assert.ok(verify('RSA-SHA1', Buffer.from(value), meta.signaturePublickey, Buffer.from(signature, 'base64')))
    const { profileName, textures: { SKIN } } = JSON.parse(Buffer.from(value, 'base64'))
    assert.equal(profileName, profile.name)
    assert.equal(SKIN.metadata.model, 'slim')
    assert.deepEqual(Buffer.from(await (await fetch(SKIN.url)).arrayBuffer()), bytes)
    assert.equal((await fetch(profileUrl + '00000000000000000000000000000000')).status, 404)
  } finally {
    service.close()
  }
})

test('microsoft skin sync validates Mojang texture URLs, normalizes http to https, and saves deduplicated skins', async (t) => {
  assert.equal(
    mojangSkinUrl('http://textures.minecraft.net/texture/AbCd1234'),
    'https://textures.minecraft.net/texture/AbCd1234',
  )
  assert.equal(mojangSkinUrl('https://evil.example.com/texture/abcd'), '')
  assert.equal(mojangSkinUrl('https://textures.minecraft.net/texture/bad/path'), '')
  assert.equal(mojangSkinUrl(''), '')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-msa-skin-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = await fs.readFile(path.join(__dirname, 'steve.png'))
  const fetched = []
  const previousFetch = global.fetch
  t.after(() => { global.fetch = previousFetch })
  global.fetch = async (url, options) => {
    fetched.push({ url: String(url), redirect: options?.redirect })
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } })
  }
  const fakeNativeImage = {
    createFromBuffer: () => ({
      isEmpty: () => false,
      crop: () => ({ toBitmap: () => Buffer.alloc(8 * 8 * 4, 255) }),
    }),
    createFromBitmap: () => ({ toDataURL: () => 'data:image/png;base64,ZmFrZQ==' }),
  }
  const library = makeSkinLibrary(root, fakeNativeImage)
  await assert.rejects(() => library.remote({ source: 'microsoft', url: 'https://example.com/skin.png' }), /正版皮肤地址无效/)
  const texture = await library.remote({
    source: 'microsoft',
    url: 'http://textures.minecraft.net/texture/0123456789abcdef',
    name: 'faaantasy',
    model: 'slim',
  })
  assert.equal(fetched.length, 1)
  assert.equal(fetched[0].url, 'https://textures.minecraft.net/texture/0123456789abcdef')
  assert.equal(fetched[0].redirect, 'error')
  assert.equal(texture.name, 'faaantasy')
  assert.equal(texture.model, 'slim')
  const first = await library.save(texture, { name: 'faaantasy', model: 'slim', source: 'microsoft' })
  const second = await library.save(texture, { name: 'faaantasy', model: 'slim', source: 'microsoft' })
  assert.equal(first.source, 'microsoft')
  assert.equal(first.name, 'faaantasy')
  assert.equal(first.model, 'slim')
  assert.equal(first.id, second.id)
  assert.deepEqual(await fs.readFile(path.join(root, 'skins', first.id + '.png')), bytes)
})

test('launch preferences migrate old profiles and preserve instance overrides', () => {
  const saved = { ...launchDefaults, ...migrateLaunchSettings({ memory: 5, fullscreen: true, closeAfterLaunch: true }) }
  assert.equal(saved.memoryMode, 'manual')
  assert.equal(saved.launchVisibility, 'hide')
  assert.equal(launchMemory(saved, { memory: 0 }), 5120)
  assert.equal(launchMemory(saved, { memory: 2 }), 2048)
  assert.deepEqual(launchResolution(saved), { fullscreen: true })
  assert.equal(migrateLaunchSettings().memoryMode, 'auto')
  assert.deepEqual(launchResolution({ windowMode: 'custom', windowWidth: 960, windowHeight: 540 }), { width: 960, height: 540 })
  assert.deepEqual(launchResolution({ windowMode: 'launcher' }, [1100, 680]), { width: 1100, height: 680 })
  assert.equal(launchResolution({ windowMode: 'launcher' }, [1100]), undefined)
  assert.equal(automaticMemory({ loader: 'vanilla' }, 16384, 12288), 3072)
  assert.equal(automaticMemory({ loader: 'forge' }, 16384, 2048), 1536)
  assert.equal(defaultIsolation('modded-preview', 'vanilla', 'release'), false)
  assert.equal(defaultIsolation('modded-preview', 'vanilla', 'snapshot'), true)
  assert.equal(defaultIsolation('modded-preview', 'fabric', 'release'), true)
  assert.equal(defaultIsolation('shared', 'fabric', 'snapshot'), false)
})

test('project icons share an in-flight request and can be loaded from disk offline', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-project-icons-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const image = await fs.readFile(path.join(__dirname, 'steve.png'))
  const url = 'https://cdn.modrinth.com/data/example/icon.png'
  let calls = 0
  let offline = false
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    if (offline) throw Error('network unavailable')
    await sleep(30)
    return new Response(image)
  })
  const read = projectIconCache(folder)
  const expected = 'data:image/png;base64,' + image.toString('base64')
  assert.deepEqual(await Promise.all([read(url), read(url)]), [expected, expected])
  offline = true
  assert.equal(await projectIconCache(folder)(url), expected)
  assert.equal(await read('https://example.test/img.png'), '')
  assert.equal(calls, 1)
})

test('Modrinth banners fall back to another image in the same gallery and then use the disk cache', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-modrinth-gallery-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const image = await fs.readFile(path.join(__dirname, 'steve.png'))
  const root = 'https://cdn.modrinth.com/data/example/images/'
  const sources = [root + 'alternate.webp', 'https://cdn.modrinth.com/data/other/images/cover.png', 'https://example.test/cover.png']
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url.href)
    return url.href === sources[0] ? new Response(image) : new Response('', { status: 404 })
  })
  const expected = 'data:image/png;base64,' + image.toString('base64')
  assert.equal(await projectIconCache(folder).gallery(root + 'featured.webp', sources), expected)
  assert(calls.includes(root + 'featured.webp'))
  assert(calls.includes(sources[0]))
  assert(!calls.includes(sources[1]))
  assert(!calls.includes(sources[2]))
  const count = calls.length
  assert.equal(await projectIconCache(folder).gallery(root + 'featured.webp', sources), expected)
  assert.equal(calls.length, count)
})

test('installed mod icons use exact batched matches and stay available offline after disabling a mod', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-installed-mod-icons-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const image = await fs.readFile(path.join(__dirname, 'steve.png'))
  const dataUri = 'data:image/png;base64,' + image.toString('base64')
  const readers = await Promise.all(['registry icon from Modrinth', 'known-forge\npayload with spaces', 'unknown altered jar']
    .map(async (data, index) => {
      const file = path.join(folder, 'item-' + index + '.jar')
      await fs.writeFile(file, data)
      return { file, stat: await fs.stat(file), hash: createHash('sha1').update(data).digest('hex') }
    }))
  const [modrinth, forge, unknown] = readers
  const versionCalls = []
  const fingerprintCalls = []
  const modrinthDelay = Promise.withResolvers()
  const modrinthIcon = 'https://cdn.modrinth.com/data/test/icon.png'
  let modrinthImageRequests = 0
  let offline = false
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    if (offline) assert.fail('cached icons should not go online')
    if (url.pathname.endsWith('/version_files')) {
      versionCalls.push(JSON.parse(body))
      return Response.json({
        [modrinth.hash]: { project_id: 'AbCd1234', files: [{ hashes: { sha1: modrinth.hash } }] },
        [unknown.hash]: { project_id: 'Wrong123', files: [{ hashes: { sha1: forge.hash } }] },
      })
    }
    if (url.pathname.endsWith('/projects')) {
      assert.deepEqual(JSON.parse(url.searchParams.get('ids')), ['AbCd1234'])
      await modrinthDelay.promise
      return Response.json([{ id: 'AbCd1234', icon_url: modrinthIcon }])
    }
    if (url.pathname.endsWith('/fingerprints/432')) {
      fingerprintCalls.push(JSON.parse(body))
      return Response.json({ data: { exactMatches: [
        { file: { modId: 42, fileFingerprint: 1977892136, hashes: [{ algo: 1, value: forge.hash }] } },
        { file: { modId: 99, fileFingerprint: 2647461791, hashes: [{ algo: 1, value: forge.hash }] } },
      ] } })
    }
    if (url.pathname.endsWith('/mods')) {
      assert.deepEqual(JSON.parse(body).modIds, [42])
      return Response.json({ data: [{ id: 42, logo: { thumbnailUrl: 'https://media.forgecdn.net/avatars/test/icon.png' } }] })
    }
    assert.ok(url.hostname === 'cdn.modrinth.com' || url.hostname === 'media.forgecdn.net')
    if (url.href === modrinthIcon) modrinthImageRequests++
    return new Response(image)
  })
  const iconCache = path.join(folder, 'cache')
  const create = () => modProjectArtwork(projectIconCache(iconCache))
  // An icon already seen in the download list can be reused from the same disk cache.
  assert.equal(await projectIconCache(iconCache)(modrinthIcon), dataUri)
  const resolveArtwork = create()
  const requests = readers.map(({ file, stat }) => resolveArtwork(file, stat))
  try {
    const fast = await Promise.race([requests[1], sleep(800, '', { ref: false })])
    assert.equal(fast, dataUri, 'CurseForge icon waited for the Modrinth metadata')
  } finally {
    modrinthDelay.resolve()
  }
  assert.deepEqual(await Promise.all(requests), [dataUri, dataUri, ''])
  assert.equal(modrinthImageRequests, 1)
  assert.equal(versionCalls.length, 1)
  assert.deepEqual(new Set(versionCalls[0].hashes), new Set(readers.map(({ hash }) => hash)))
  assert.equal(versionCalls[0].algorithm, 'sha1')
  assert.equal(fingerprintCalls.length, 1)
  assert.deepEqual(new Set(fingerprintCalls[0].fingerprints), new Set([162059043, 1977892136, 2647461791]))
  offline = true
  const cached = create()
  assert.equal(await cached(modrinth.file, modrinth.stat), dataUri)
  const disabled = forge.file + '.disabled'
  await fs.rename(forge.file, disabled)
  assert.equal(await cached(disabled, await fs.stat(disabled)), dataUri)
})

test('a CurseForge cover prefers its thumbnail and survives an unavailable project API', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-project-covers-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const image = await fs.readFile(path.join(__dirname, 'steve.png'))
  const pack = { platform: 'curseforge', project: '285109' }
  const full = 'https://media.forgecdn.net/avatars/468/243/cover.png'
  const thumbnail = 'https://media.forgecdn.net/avatars/thumbnails/468/243/256/256/cover.png'
  const visited = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    visited.push(url.href)
    if (url.pathname.endsWith('/mods/285109')) {
      return Response.json({ data: { id: 285109, logo: { url: full, thumbnailUrl: thumbnail } } })
    }
    assert.equal(url.href, thumbnail)
    return new Response(image)
  })
  const key = pack.platform + '/' + pack.project
  const cached = await projectIconCache(folder)(key, () => projectArtwork(pack))
  assert.equal(cached, 'data:image/png;base64,' + image.toString('base64'))
  assert.equal(await projectIconCache(folder)(key, () => assert.fail('unexpected project metadata request')), cached)
  assert.equal(visited.length, 2)
  assert.equal(visited.at(-1), thumbnail)
})

function slowFullResponse(bytes) {
  let offset = 0
  return new Response(new ReadableStream({
    async pull(controller) {
      if (offset === 1) await sleep(760)
      const end = offset < 2 ? offset + 1 : bytes.length
      controller.enqueue(bytes.subarray(offset, end))
      offset = end
      if (offset === bytes.length) controller.close()
    },
  }))
}

test('resource packs install Mod dependencies in mods and leave the instance intact on failure', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-resource-transaction-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const gamePath = path.join(root, 'instance')
  const verify = async (dir) => fs.readdir(path.join(gamePath, dir)).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const jarFile = path.join(root, 'dep.jar')
  await archive(jarFile, {}, { 'fabric.mod.json': JSON.stringify({ id: 'dep_mod' }) })
  const files = { 'dep.jar': await fs.readFile(jarFile), 'root.zip': Buffer.from('resource pack') }
  const versions = {
    rootv: { id: 'rootv', project_id: 'rootp', game_versions: ['1.21.1'], loaders: ['minecraft'],
      dependencies: [{ dependency_type: 'required', project_id: 'depp', version_id: 'depv' }], file: 'root.zip' },
    depv: { id: 'depv', project_id: 'depp', game_versions: ['1.21.1'], loaders: ['fabric'], file: 'dep.jar' },
  }
  let blocked = true
  t.mock.method(globalThis, 'fetch', async (url) => {
    const route = url.pathname
    if (route.endsWith('/project/depp')) return Response.json({ id: 'depp', project_type: 'mod' })
    const row = versions[route.split('/').pop()]
    if (row) {
      const bytes = files[row.file]
      return Response.json({ ...row, files: [{ filename: row.file, url: 'https://cdn.modrinth.com/data/test/' + row.file,
        size: bytes.length, hashes: { sha512: createHash('sha512').update(bytes).digest('hex') } }] })
    }
    const name = route.split('/').pop()
    if (blocked && name === 'root.zip') return new Response(null, { status: 404 })
    if (files[name]) return new Response(files[name])
    throw Error('Unexpected request ' + route)
  })
  const game = { cache: path.join(root, 'cache'), gamePath: () => gamePath, settings: () => ({ source: 'official' }) }
  const instance = { version: '1.21.1', loader: 'fabric' }
  const job = { checkpoint: async () => {}, transfer: (_name, run) => run(new AbortController().signal) }
  const data = { id: 'rootp', versionId: 'rootv', type: 'resourcepack' }
  await assert.rejects(installProject(game, instance, data, job), /404/)
  assert.deepEqual(await verify('mods'), [])
  blocked = false
  await installProject(game, instance, data, job)
  assert.deepEqual(await verify('mods'), ['dep.jar'])
  assert.deepEqual(await verify('resourcepacks'), ['root.zip'])
  await fs.rename(path.join(gamePath, 'mods', 'dep.jar'), path.join(gamePath, 'mods', 'dep.jar.disabled'))
  await archive(jarFile + '.new', {}, { 'fabric.mod.json': JSON.stringify({ id: 'dep_mod', version: '2' }) })
  files['dep-2.jar'] = await fs.readFile(jarFile + '.new')
  versions.depv2 = { ...versions.depv, id: 'depv2', file: 'dep-2.jar' }
  await installProject(game, instance, { id: 'depp', versionId: 'depv2', type: 'mod' }, job)
  assert.deepEqual(await verify('mods'), ['dep-2.jar.disabled'])
  await installProject(game, instance, { id: 'depp', versionId: 'depv2', type: 'mod' }, job)
  assert.deepEqual(await verify('mods'), ['dep-2.jar.disabled'])
})

test('data packs use the data pack variant and install into only the chosen world', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-datapack-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = path.join(root, 'game')
  const world = path.join(directory, 'saves', 'Test World')
  await fs.mkdir(world, { recursive: true })
  await fs.writeFile(path.join(world, 'level.dat'), '')
  const zip = path.join(root, 'test.zip')
  await archive(zip, {}, { 'pack.mcmeta': JSON.stringify({ pack: { pack_format: 48, description: 'Test' } }) })
  const bytes = await fs.readFile(zip)
  const version = {
    id: 'packv', project_id: 'packp', game_versions: ['1.21.1'], loaders: ['datapack'],
    files: [{ filename: 'test.zip', url: 'https://cdn.modrinth.com/data/packp/test.zip',
      size: bytes.length, hashes: { sha512: createHash('sha512').update(bytes).digest('hex') } }],
  }
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.pathname === '/v2/project/packp/version') {
      assert.equal(url.searchParams.get('loaders'), '["datapack"]')
      return Response.json([version, { ...version, id: 'modv', loaders: ['fabric'] }])
    }
    if (url.pathname === '/v2/version/packv') return Response.json(version)
    if (url.pathname === '/data/packp/test.zip') return new Response(bytes)
    throw Error('Unexpected request ' + url.pathname)
  })
  const game = { cache: path.join(root, 'cache'), gamePath: () => directory, settings: () => ({ source: 'official' }) }
  const instance = { version: '1.21.1', loader: 'fabric' }
  const job = { checkpoint: async () => {}, transfer: (_name, run) => run(new AbortController().signal) }
  const data = { id: 'packp', versionId: 'packv', type: 'datapack', world: 'Test World' }
  assert.deepEqual((await listVersions({ ...data, version: instance.version, loader: instance.loader })).map(({ id }) => id), ['packv'])
  await assert.rejects(installProject(game, instance, { ...data, world: '..' }, job), /文件路径无效/)
  await installProject(game, instance, data, job)
  assert.deepEqual(await fs.readFile(path.join(world, 'datapacks', 'test.zip')), bytes)
  assert.deepEqual(await fs.readdir(directory), ['saves'])
  await installProject(game, instance, { ...data, world: '__instance__' }, job)
  assert.deepEqual(await fs.readFile(path.join(directory, 'datapacks', 'test.zip')), bytes)
})

test('simultaneous file downloads share an eight-connection limit', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-connections-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const data = Buffer.alloc(4000, 71)
  let active = 0
  let maximum = 0
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    assert.equal(headers.Range, undefined)
    active++
    maximum = Math.max(maximum, active)
    return new Response(new ReadableStream({ async start(controller) {
      await sleep(25)
      active--
      controller.enqueue(data)
      controller.close()
    } }))
  })
  await withDownloadLimit(8, () => Promise.all(Array.from({ length: 12 }, (_, index) =>
    download('https://example.test/example.jar', path.join(root, String(index)), {
      size: data.length, hash: createHash('sha512').update(data).digest('hex'), rangeParts: 4,
    }))))
  assert.equal(maximum, 8)
  assert.deepEqual(await fs.readFile(path.join(root, '11')), data)
})

test('a stalled piece retries from disk while successful pieces are kept', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-ranged-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('abcdefghijklmnopqrstuvwx')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    const range = headers?.Range
    requests.push(range)
    if (!range) return slowFullResponse(bytes)
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number)
    const body = range === 'bytes=6-11'
      ? new ReadableStream({ start(controller) { controller.enqueue(bytes.subarray(6, 8)) } })
      : bytes.subarray(start, end + 1)
    return new Response(body, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` } })
  })
  const file = path.join(root, 'pack.zip')
  await download('https://example.test/pack.zip', file, {
    size: bytes.length, rangeParts: 4, stallTimeout: 1200, hash: createHash('sha512').update(bytes).digest('hex'),
  })
  assert.equal(requests[0], undefined)
  assert.deepEqual(requests.slice(1).toSorted(), ['bytes=12-17', 'bytes=18-23', 'bytes=6-11', 'bytes=8-11'])
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('a source that cannot finish a ranged file gets an ordinary GET fallback', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-ranged-full-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('abcdefghijklmnopqrstuvwx')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    const range = headers?.Range
    requests.push(range)
    if (!range) return requests.length === 1 ? slowFullResponse(bytes) : new Response(bytes)
    return new Response(null, { status: 416 })
  })
  const file = path.join(root, 'pack.zip')
  await download('https://example.test/pack.zip', file, {
    size: bytes.length, rangeParts: 4, hash: createHash('sha512').update(bytes).digest('hex'),
  })
  assert.equal(requests[0], undefined)
  assert.ok(requests.slice(1, -1).every(Boolean) && requests.length > 2)
  assert.equal(requests.at(-1), undefined)
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('a file keeps resuming after repeated interruptions while bytes reach disk', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-ranged-keep-progress-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const block = 32 * 1024
  const bytes = Buffer.concat(Array.from({ length: 16 }, (_, n) => Buffer.alloc(block, n)))
  let fullRequests = 0
  const offsets = new Set()
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    if (!headers.Range) {
      fullRequests++
      if (fullRequests === 1) return slowFullResponse(bytes)
      return new Response(null, { status: 503 })
    }
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number)
    offsets.add(start)
    return new Response(bytes.subarray(start, Math.min(start + block, end + 1)), {
      status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` },
    })
  })
  const file = path.join(root, 'pack.zip')
  await download('https://example.test/pack.zip', file, {
    size: bytes.length, rangeParts: 4, hash: createHash('sha512').update(bytes).digest('hex'),
  })
  assert.equal(fullRequests, 1)
  for (let i = 4; i < 16; i++) assert.ok(offsets.has(i * block))
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('a slow transfer can split after it has already passed an earlier boundary', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-late-download-split-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const body = Buffer.from('abcdefghijklmnopqrstuvwx')
  const ranges = []
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    if (!headers.Range) return new Response(new ReadableStream({
      async start(stream) {
        stream.enqueue(body.subarray(0, 8))
        await sleep(760)
        stream.enqueue(body.subarray(8, 9))
        stream.enqueue(body.subarray(9))
        stream.close()
      },
    }))
    ranges.push(headers.Range)
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number)
    return new Response(body.subarray(start, end + 1), {
      status: 206, headers: { 'content-range': `bytes ${start}-${end}/${body.length}` },
    })
  })
  const target = path.join(root, 'pack.zip')
  await download('https://cdn.example.test/pack.zip', target, {
    size: body.length, hash: createHash('sha512').update(body).digest('hex'), rangeParts: 4,
  })
  assert.deepEqual(ranges.toSorted(), ['bytes=12-17', 'bytes=18-23'])
  assert.deepEqual(await fs.readFile(target), body)
})

test('a batch finishes waiting files before retrying the files that hit network errors', async () => {
  const callOrder = []
  const job = { transfer: (_, run) => run(new AbortController().signal, () => {}) }
  await downloadBatch(job, '下载', [{ name: 'first' }, { name: 'second' }], 1, async ({ name }) => {
    callOrder.push(name)
    if (callOrder.length === 1) throw Object.assign(Error('temporarily unavailable'), { status: 503 })
  })
  assert.deepEqual(callOrder, ['first', 'second', 'first'])
})

test('a failed whole-file fallback leaves the saved ranges ready for the next attempt', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-ranged-preserve-fallback-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('abcdefghijklmnopqrstuvwx')
  const requests = []
  let restored = false
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    const range = headers.Range
    requests.push(range)
    if (!range) return requests.length === 1 ? slowFullResponse(bytes) : new Response(bytes.subarray(0, 1))
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number)
    if (!restored && ![6, 12, 18].includes(start)) return new Response(null, { status: 503 })
    return new Response(bytes.subarray(start, restored ? end + 1 : start + 2), {
      status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` },
    })
  })
  const file = path.join(root, 'pack.zip')
  const url = 'https://example.test/pack.zip'
  const options = { size: bytes.length, rangeParts: 4, hash: createHash('sha512').update(bytes).digest('hex') }
  await assert.rejects(download(url, file, options))
  assert.equal(requests.at(-1), undefined)
  restored = true
  requests.length = 0
  await download(url, file, options)
  assert.deepEqual(requests.toSorted(), ['bytes=14-17', 'bytes=20-23', 'bytes=8-11'])
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('a stalled opening GET switches to another source before requesting ranges', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-ranged-no-data-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('abcdefghijklmnopqrstuvwx')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    requests.push([url.hostname, headers.Range])
    return url.hostname === 'official.example.test' ? new Response(new ReadableStream()) : new Response(bytes)
  })
  const file = path.join(root, 'pack.zip')
  await download(['https://official.example.test/pack.zip', 'https://mirror.example.test/pack.zip'], file, {
    size: bytes.length, rangeParts: 4, stallTimeout: 50, hash: createHash('sha512').update(bytes).digest('hex'),
  })
  assert.deepEqual(requests, [['official.example.test', undefined], ['mirror.example.test', undefined]])
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('only a missing range changes CDN and the remaining bytes keep their offset', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-ranged-cdn-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('abcdefghijklmnopqrstuvwx')
  const secondary = []
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const range = headers?.Range
    if (!range) return slowFullResponse(bytes)
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number)
    if (url.hostname === 'mirror.example.test') secondary.push(range)
    const body = url.hostname === 'official.example.test' && range === 'bytes=6-11'
      ? bytes.subarray(6, 8) : bytes.subarray(start, end + 1)
    return new Response(body, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` } })
  })
  const file = path.join(root, 'pack.zip')
  await download(['https://official.example.test/pack.zip', 'https://mirror.example.test/pack.zip'], file, {
    size: bytes.length, rangeParts: 4, hash: createHash('sha512').update(bytes).digest('hex'),
  })
  assert.deepEqual(secondary, ['bytes=8-11'])
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('single-connection fallback tries every candidate until the file verifies', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-ranged-cdn-full-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('abcdefghijklmnopqrstuvwx')
  const fullRequests = []
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    if (headers?.Range) return new Response(null, { status: 503 })
    fullRequests.push(url.hostname)
    return url.hostname === 'official.example.test' ? new Response(Buffer.alloc(bytes.length))
      : new Response(bytes)
  })
  const file = path.join(root, 'pack.zip')
  await download(['https://official.example.test/pack.zip', 'https://mirror.example.test/pack.zip'], file, {
    size: bytes.length, rangeParts: 4, hash: createHash('sha512').update(bytes).digest('hex'),
  })
  assert.deepEqual(fullRequests, ['official.example.test', 'mirror.example.test'])
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('online pack download passes all CDN candidates to the segment scheduler', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-online-cdn-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bytes = Buffer.alloc(16 * 1024 ** 2, 37)
  const hash = createHash('sha1').update(bytes).digest('hex')
  const chunk = bytes.length / 4
  const backup = []
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    if (url.pathname.endsWith('/mods/19/files/3200400')) {
      return Response.json({ data: { id: 3200400, modId: 19, fileName: 'fixture.zip', fileLength: bytes.length,
        fileDate: '2026-01-01', gameVersions: ['1.21.1'], releaseType: 1, isAvailable: true,
        hashes: [{ algo: 1, value: hash }], downloadUrl: 'https://edge.forgecdn.net/files/3200/400/fixture.zip' } })
    }
    if (!headers.Range) return slowFullResponse(bytes)
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number)
    const primary = url.hostname === 'mod.mcimirror.top'
    if (!primary) backup.push([url.hostname, start, end])
    const body = primary && start === chunk ? bytes.subarray(start, start + 2) : bytes.subarray(start, end + 1)
    return new Response(body, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` } })
  })
  const game = { cache: root, settings: () => ({ source: 'mirror' }) }
  const job = { transfer: (_label, run) => run(new AbortController().signal) }
  const output = await getPack(game, { platform: 'curseforge', id: '19', versionId: '3200400' }, job)
  assert.deepEqual(backup, [['mediafilez.forgecdn.net', chunk + 2, chunk * 2 - 1]])
  assert.equal(createHash('sha1').update(await fs.readFile(output)).digest('hex'), hash)
})

test('Forge identity excludes the Mod IDs it depends on', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-forge-identity-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const jar = path.join(root, 'neo.jar')
  await archive(jar, {}, { 'META-INF/neoforge.mods.toml': [
    '[[mods]]', 'modId="actual_mod"', '[[dependencies.actual_mod]]', 'modId="minecraft"',
    '[[dependencies.actual_mod]]', 'modId="neoforge"',
  ].join('\n') })
  assert.deepEqual(await modIds(jar), ['actual_mod'])
})

test('interrupted resource replacement restores the prior file on restart', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-resource-recovery-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const stage = path.join(root, '.mc-resources-ABC123')
  await fs.mkdir(stage)
  await fs.mkdir(path.join(root, 'mods'))
  await fs.writeFile(path.join(stage, 'old-0'), 'previous')
  await fs.writeFile(path.join(stage, '0'), 'replacement')
  await fs.link(path.join(stage, '0'), path.join(root, 'mods', 'new.jar'))
  await fs.writeFile(path.join(stage, 'transaction.json'), JSON.stringify({
    backups: [{ original: 'mods/old.jar.disabled', backup: 'old-0' }],
    placements: [{ source: '0', target: 'mods/new.jar' }],
  }))
  await recoverResourceInstalls(root)
  assert.deepEqual(await fs.readdir(path.join(root, 'mods')), ['old.jar.disabled'])
  assert.equal(await fs.readFile(path.join(root, 'mods', 'old.jar.disabled'), 'utf8'), 'previous')
})

test('CurseForge retries a 502 and checks file metadata when the server version filter returns empty', async (t) => {
  let calls = 0
  const record = { id: 21, modId: 17, displayName: 'compatible', fileName: 'compatible.zip', fileLength: 50,
    isAvailable: true, downloadUrl: null, gameVersions: ['1.21.1'], releaseType: 1 }
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (++calls === 1) return new Response(null, { status: 502 })
    const data = url.searchParams.has('gameVersion') ? [] : [record]
    return Response.json({ data, pagination: { totalCount: data.length } })
  })
  const rows = await listVersions({ id: '17', type: 'resourcepack', version: '1.21.1',
    loader: 'neoforge', platform: 'curseforge' })
  assert.equal(calls, 3)
  assert.equal(rows[0].id, '21')
  assert.equal(rows[0].downloadable, false)
})

test('resource versions sort strictly newest to oldest across release and preview builds', async (t) => {
  const row = (name, date, type) => ({ id: name, version_number: name,
    version_type: type, date_published: date, game_versions: ['1.21.1'], files: [{}] })
  t.mock.method(globalThis, 'fetch', () => Response.json([
    row('early', '2025-02-01', 'release'), row('alpha', '2025-05-01', 'alpha'), row('stable', '2025-04-01', 'release'),
  ]))
  assert.deepEqual((await listVersions({ id: 'projectid', version: '1.21.1', type: 'resourcepack' }))
    .map((item) => item.id), ['alpha', 'stable', 'early'])
})

test('startup checks report newer stable packs once per project and ignore other loaders', async (t) => {
  const releases = [
    ['up-to-date', '2025-06-10', 'release', 'fabric'],
    ['different-loader', '2025-06-13', 'release', 'neoforge'],
    ['preview', '2025-06-12', 'beta', 'fabric'],
    ['old', '2025-06-02', 'release', 'fabric'],
    ['different-project', '2025-06-14', 'release', 'fabric', 'unrelated'],
    ['newer-installed-beta', '2025-06-11', 'beta', 'fabric'],
  ].map(([id, date_published, version_type, loader, project_id = 'm-pack']) => ({
    id, date_published, version_type, loaders: [loader], project_id,
    version_number: id, files: [{}],
  }))
  const curse = (id, fileDate, downloadUrl) => ({
    id, modId: 123, fileDate, downloadUrl, isAvailable: true, releaseType: 1, gameVersions: ['Forge'],
    fileName: 'pack.zip', hashes: [{ algo: 1, value: 'a'.repeat(40) }],
  })
  let modrinthLists = 0
  const errors = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const pathname = new URL(url).pathname
    if (pathname.endsWith('/project/m-pack/version')) {
      modrinthLists++
      return Response.json(releases)
    }
    if (pathname.endsWith('/version/older-outside-list')) {
      return Response.json({ ...releases[3], id: 'older-outside-list', date_published: '2025-01-01' })
    }
    if (pathname.endsWith('/mods/123/files')) {
      return Response.json({ data: [
        curse(21, '2025-05-01', 'https://edge.forgecdn.net/files/10/21/pack.zip'),
        curse(23, '2025-06-02', 'https://edge.forgecdn.net/files/10/23/pack.zip'),
        curse(24, '2025-06-11', null),
      ], pagination: { totalCount: 3 } })
    }
    return new Response(null, { status: 404 })
  })
  const instance = (id, releaseId, platform = 'modrinth', project = 'm-pack', loader = 'fabric') => ({
    id, loader, pack: { platform, project, releaseId },
  })
  const found = await findPackUpdates([
    instance('first', 'old'), instance('second', 'older-outside-list'), instance('latest', 'up-to-date'),
    instance('beta', 'newer-installed-beta'), instance('offline', 'old', 'local'),
    instance('unknown', 'missing'), instance('cf', '21', 'curseforge', '123', 'forge'),
    instance('unavailable', '21', 'curseforge', '999', 'forge'),
  ], (platform, project) => errors.push([platform, project]))
  assert.deepEqual(found.map(({ id, versionId }) => [id, versionId]),
    [['first', 'up-to-date'], ['second', 'up-to-date'], ['cf', '23']])
  assert.equal(modrinthLists, 1)
  assert.deepEqual(errors, [['curseforge', '999']])
})

test('Minecraft metadata retries after all manifest sources temporarily fail', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-version-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const requests = new Map()
  const version = { id: '1.12.2', sha1: '1'.repeat(40), url: 'https://example.test/1.12.2.json' }
  t.mock.method(globalThis, 'fetch', async (url) => {
    const attempts = (requests.get(url.hostname) ?? 0) + 1
    requests.set(url.hostname, attempts)
    if (attempts === 1) return new Response(null, { status: 503 })
    return Response.json({ versions: [version], latest: { release: version.id } })
  })
  const game = new Game(root, () => ({ source: 'official' }))
  assert.deepEqual(await game.metadata(version.id), version)
  assert.equal(requests.get('piston-meta.mojang.com'), 2)
  assert.ok(requests.size > 1)
  assert.ok((await fs.stat(path.join(root, 'cache', 'versions.json'))).size > 0)
})

test('paused file continues from its saved byte offset', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-resumed-file-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'artifact.jar')
  const bytes = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    const range = headers?.Range
    requests.push(range)
    if (!range) return new Response(new ReadableStream({
      start(controller) { controller.enqueue(bytes.subarray(0, 10)) },
    }))
    const start = Number(/^bytes=(\d+)-/.exec(range)[1])
    return new Response(bytes.subarray(start), { status: 206,
      headers: { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` } })
  })
  const options = { size: bytes.length, hash: createHash('sha512').update(bytes).digest('hex') }
  const controller = new AbortController()
  const paused = new JobInterrupted('paused')
  const attempt = assert.rejects(download('https://example.test/example.jar', file,
    { ...options, signal: controller.signal }), (error) => error === paused)
  const until = Date.now() + 1500
  while (Date.now() < until) {
    const [partial] = await fs.readdir(root)
    if (partial && (await fs.stat(path.join(root, partial))).size === 10) break
    await sleep(5)
  }
  controller.abort(paused)
  await attempt
  await download('https://example.test/example.jar', file, options)
  assert.deepEqual(requests, [undefined, 'bytes=10-35'])
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('an installer without a known size can resume after a sibling transfer fails', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-installer-unknown-size-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'forge-installer.jar')
  const url = 'https://example.test/forge-installer.jar'
  const bytes = Buffer.from('12345678')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    requests.push(headers.Range)
    if (!headers.Range) return new Response(bytes.subarray(0, 3), { headers: { 'content-length': '8' } })
    assert.equal(headers.Range, 'bytes=3-')
    return new Response(bytes.subarray(3), { status: 206, headers: { 'content-range': 'bytes 3-7/8' } })
  })
  const options = { hash: createHash('sha1').update(bytes).digest('hex'), algorithm: 'sha1' }
  const controller = new AbortController()
  const interrupted = Error('另一个安装文件下载失败')
  await assert.rejects(download(url, file, { ...options, signal: controller.signal,
    onProgress: () => controller.abort(interrupted),
  }), (error) => error === interrupted)
  await download(url, file, options)
  assert.deepEqual(requests, [undefined, 'bytes=3-'])
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('a bad source cannot pin the length of an installer without a known size', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-installer-bad-length-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'forge-installer.jar')
  const bytes = Buffer.from('correct installer')
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.hostname === 'primary.test') return new Response('bad', { headers: { 'content-length': '3' } })
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
  })
  await download(['https://primary.test/forge.jar', 'https://backup.test/forge.jar'], file, {
    hash: createHash('sha1').update(bytes).digest('hex'), algorithm: 'sha1',
  })
  assert.deepEqual(await fs.readFile(file), bytes)
})

test('queue restores history, priority and required pack choices across restart', { timeout: 2000 }, async () => {
  const queue = new Jobs()
  const completed = []
  const run = (name) => (job) => {
    if (name === 'pack') job.choosePackFiles([{ id: 4, label: 'mods/extra.jar' }])
    completed.push(name)
  }
  const put = (name) => queue.add(name, run(name), name, undefined, undefined, { name })
  const previous = put('completed')
  await sleep(10)
  const pack = put('pack')
  await sleep(10)
  queue.pause(true)
  const one = put('queued 1')
  const two = put('queued 2')
  queue.prioritize(two)
  const restored = new Jobs()
  restored.restore(JSON.parse(JSON.stringify(queue.journal())), ({ name }) => ({ run: run(name) }))
  assert.equal(restored.snapshot().find((item) => item.id === previous).status, 'done')
  assert.equal(restored.snapshot().find((item) => item.id === two).priority, true)
  assert.equal(restored.snapshot().find((item) => item.id === pack).packOptions[0].id, 4)
  restored.selectPackFiles(pack, [4])
  restored.pause(false)
  await sleep(20)
  assert.equal(restored.snapshot().find((item) => item.id === one).status, 'done')
  assert.deepEqual(completed, ['completed', 'queued 2', 'pack', 'queued 1'])
})

test('an optional pack file is installed only after the user selects it', { timeout: 3500 }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-optional-pack-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const game = new Game(root, () => ({ threads: 2, source: 'official' }), () => {}, () => {})
  game.install = async ({ version }) => ({ profile: version })
  const zip = path.join(root, 'options.mrpack')
  const bytes = Buffer.from('optional example Mod')
  await archive(zip, {}, { 'modrinth.index.json': JSON.stringify({
    formatVersion: 1, game: 'minecraft', name: 'Optional fixture', versionId: '1',
    dependencies: { minecraft: '1.21.1' },
    files: [{ path: 'mods/extra.jar', env: { client: 'optional' }, fileSize: bytes.length,
      downloads: ['https://cdn.modrinth.com/data/fixture/extra.jar'],
      hashes: { sha512: createHash('sha512').update(bytes).digest('hex') } }],
  }) })
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response(bytes))
  const queue = new Jobs(() => 2)
  const waiting = Promise.withResolvers()
  const done = Promise.withResolvers()
  queue.onChange = () => {
    const view = queue.snapshot()[0]
    if (view.status === 'paused') waiting.resolve(view.packOptions)
    if (view.status === 'done') done.resolve()
    if (view.status === 'failed') done.reject(Error(view.detail))
  }
  let instance
  const id = queue.add('fixture', (job) => importPack(game, zip, job, (value) => { instance = value; return value.id }))
  assert.deepEqual(await waiting.promise, [{ id: 0, label: 'mods/extra.jar' }])
  assert.equal(fetch.mock.callCount(), 0)
  queue.selectPackFiles(id, [0])
  await done.promise
  assert.deepEqual(await fs.readFile(path.join(game.gamePath(instance), 'mods', 'extra.jar')), bytes)
})

test('local pack reuses a renamed Mod by size and hash and preserves the packaged disabled state', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-local-pack-reuse-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const external = path.join(root, 'existing')
  await fs.mkdir(path.join(external, 'mods'), { recursive: true })
  const contents = Buffer.from('exact cached mod')
  await fs.writeFile(path.join(external, 'mods', 'different-name.jar'), contents)
  const zip = path.join(root, 'pack.mrpack')
  await archive(zip, {}, { 'modrinth.index.json': JSON.stringify({
    formatVersion: 1, game: 'minecraft', name: 'Reuse', versionId: '1', dependencies: { minecraft: '1.21.1' },
    files: [{ path: 'mods/original.jar.disabled', fileSize: contents.length, downloads: ['https://cdn.modrinth.com/data/test/original.jar'],
      hashes: { sha512: createHash('sha512').update(contents).digest('hex') } }],
  }) })
  const game = new Game(root, () => ({ source: 'official', threads: 2 }), () => {}, () => {})
  game.install = async ({ version }) => ({ profile: version })
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('Local reuse must not need the CDN') })
  const queue = new Jobs(() => 2)
  const done = Promise.withResolvers()
  queue.onChange = () => {
    const job = queue.snapshot()[0]
    if (job.status === 'failed') done.reject(Error(job.detail))
  }
  queue.add('cache reuse', (job) => importPack(game, zip, job, (instance) => done.resolve(instance), { reuseRoots: [external] }))
  const instance = await done.promise
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await fs.readFile(path.join(game.gamePath(instance), 'mods', 'original.jar.disabled')), contents)
  assert.deepEqual(await fs.readFile(path.join(external, 'mods', 'different-name.jar')), contents)
})

test('cancelling the installer exits a silent child and releases the next task', { timeout: 3000 }, async () => {
  const jobs = new Jobs()
  const running = Promise.withResolvers()
  const advanced = Promise.withResolvers()
  let child
  const id = jobs.add('silent installer', (job) => javaInstaller(job, 'installer', ({ spawn }) => ({
    startAndWait: () => new Promise((resolve, reject) => {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'])
      child.once('spawn', running.resolve)
      child.once('close', resolve)
      child.once('error', reject)
    }),
  })))
  try {
    await running.promise
    jobs.add('next', () => advanced.resolve(child.signalCode || child.exitCode))
    await jobs.cancel(id)
    assert.notEqual(await advanced.promise, null)
    assert.equal(jobs.snapshot().find((item) => item.id === id).status, 'cancelled')
  } finally {
    child?.kill()
  }
})

test('file destinations stay inside an instance', () => {
  const root = path.join(os.tmpdir(), 'test-instance')
  assert.equal(inside(root, 'mods/example.jar'), path.join(root, 'mods', 'example.jar'))
  for (const name of ['../out', 'mods/../../out', '/out', 'C:/out', 'mods\\..\\out', 'mods//a', 'nul.txt', 'a./b']) {
    assert.throws(() => inside(root, name), /路径无效/)
  }
})

test('server addresses and quoted JVM options', () => {
  assert.deepEqual(serverAddress('192.168.1.5:55400'), {
    ip: '192.168.1.5', port: 55400, address: '192.168.1.5:55400',
  })
  assert.equal(serverAddress('[::1]:25565').ip, '::1')
  assert.equal(serverAddress('localhost').port, 25565)
  assert.throws(() => serverAddress('example.test:70000'))
  assert.throws(() => serverAddress('https://example.test'))
  assert.deepEqual(splitArguments('-XX:+UseG1GC -Dpath="C:\\Game Path"'), ['-XX:+UseG1GC', '-Dpath=C:\\Game Path'])
  assert.throws(() => splitArguments('-Dpath="broken'))
})

test('archive round trip and atomic replacement', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-launcher-'))
  t.after(() => fs.rm(temp, { force: true, recursive: true }))
  const local = path.join(temp, 'configs')
  await atomicWrite(path.join(local, 'test.txt'), 'old')
  await atomicWrite(path.join(local, 'test.txt'), 'new')
  const zip = path.join(temp, 'test.zip')
  await archive(zip, { 'overrides/config': local }, { 'mc-launcher.json': '{"format":1}' })
  assert.deepEqual(await zipJson(zip, 'mc-launcher.json'), { format: 1 })
  await unpack(zip, (entry) => entry.startsWith('overrides/') ? inside(temp, entry) : null)
  assert.equal(await fs.readFile(path.join(temp, 'overrides', 'config', 'test.txt'), 'utf8'), 'new')
})

test('ranged downloads verify the assembled file and fall back when the server ignores ranges', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-download-ranges-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const content = Buffer.from('abcdefghijklmnopqrstuvwx')
  const options = { size: content.length, hash: createHash('sha512').update(content).digest('hex'), rangeParts: 4 }
  let responseMode = 'ranged'
  const requested = []
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    requested.push(headers.Range)
    if (!headers.Range && requested.length === 1) return slowFullResponse(content)
    if (responseMode === 'full') return new Response(content)
    if (!headers.Range) return new Response(Buffer.alloc(content.length))
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range)
    const body = Buffer.from(content.subarray(Number(first), Number(last) + 1))
    if (responseMode === 'corrupt' && first === '6') body.fill(0)
    return new Response(body, { status: 206, headers: { 'content-range': 'bytes ' + first + '-' + last + '/' + content.length } })
  })
  const url = 'https://cdn.modrinth.com/data/test.jar'
  const segmented = path.join(root, 'mod.jar')
  await download(url, segmented, options)
  assert.deepEqual(await fs.readFile(segmented), content)
  assert.equal(requested[0], undefined)
  assert.deepEqual(requested.slice(1).sort(), ['bytes=12-17', 'bytes=18-23', 'bytes=6-11'])
  requested.length = 0
  responseMode = 'full'
  const fallback = path.join(root, 'fallback.jar')
  await download(url, fallback, options)
  assert.deepEqual(await fs.readFile(fallback), content)
  assert.ok(requested.some(Boolean))
  requested.length = 0
  responseMode = 'corrupt'
  await assert.rejects(download(url, path.join(root, 'invalid.jar'), options), /下载文件校验失败/)
  assert.equal(requested.at(-1), undefined)
  assert.deepEqual((await fs.readdir(root)).sort(), ['fallback.jar', 'mod.jar'])
})

test('library artwork reads loader manifests and pack images, and ignores invalid images', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-artwork-'))
  t.after(() => fs.rm(temp, { force: true, recursive: true }))
  const png = await fs.readFile(path.join(__dirname, 'steve.png'))
  const expected = 'data:image/png;base64,' + png.toString('base64')
  const cases = [
    ['mod', { 'fabric.mod.json': '{"icon":{"64":"assets/icon.png","128":"assets/large.png"}}', 'assets/icon.png': png }],
    ['mod', { 'quilt.mod.json': '{"quilt_loader":{"metadata":{"icon":"assets/icon.png"}}}', 'assets/icon.png': png }],
    ['mod', { 'META-INF/mods.toml': '[[mods]]\nlogoFile = "assets/icon.png"', 'assets/icon.png': png }],
    ['mod', { 'mcmod.info': '[{"logoFile":"/assets/icon.png"}]', 'assets/icon.png': png }],
    ['resourcepack', { 'wrapped/pack.png': png }],
    ['modpack', { 'instance.png': png }],
  ]
  for (const [index, [type, entries]] of cases.entries()) {
    const file = path.join(temp, index + '.zip')
    await archive(file, {}, entries)
    assert.equal(await archiveArtwork(file, type), expected)
  }
  const invalid = path.join(temp, 'invalid.jar')
  await archive(invalid, {}, { 'logo.png': '<svg></svg>' })
  assert.equal(await archiveArtwork(invalid, 'mod'), '')
  await fs.writeFile(path.join(temp, 'instance.png'), png)
  assert.equal(await instanceArtwork(temp), expected)
  const icon = Buffer.concat([png, Buffer.from('icon')])
  await fs.writeFile(path.join(temp, 'icon.png'), icon)
  assert.equal(await instanceArtwork(temp), 'data:image/png;base64,' + icon.toString('base64'))
})

test('PCL pack covers load from an existing instance and from pack overrides', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pcl-cover-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const png = await fs.readFile(path.join(__dirname, 'steve.png'))
  const logo = Buffer.concat([png, Buffer.alloc(1024 * 1024)])
  const expected = 'data:image/png;base64,' + logo.toString('base64')
  await fs.mkdir(path.join(temp, 'PCL'))
  await fs.writeFile(path.join(temp, 'PCL', 'Logo.png'), logo)
  assert.equal(await instanceArtwork(temp), expected)
  const file = path.join(temp, 'pack.mrpack')
  await archive(file, {}, { 'overrides/PCL/Logo.png': logo })
  assert.equal(await archiveArtwork(file, 'modpack'), expected)
})

test('pause aborts an active transfer and resumes the same task', async () => {
  const jobs = new Jobs()
  let attempts = 0
  const waitFor = async (predicate) => {
    for (let i = 0; i < 60; i++) {
      if (predicate()) return
      await sleep(15)
    }
    assert.fail('task did not reach the expected state')
  }
  jobs.add('First', (job) => job.transfer('download', async (signal) => {
    attempts += 1
    if (attempts === 1) await sleep(1500, undefined, { signal })
  }), 'one')
  jobs.add('Second', async () => assert.equal(attempts, 2), 'two')
  await waitFor(() => attempts === 1)
  await jobs.pause(true)
  await waitFor(() => jobs.snapshot().some((item) => item.status === 'paused'))
  assert.equal(attempts, 1)
  await jobs.pause(false)
  await waitFor(() => jobs.snapshot().every((item) => item.status === 'done'))
  assert.equal(attempts, 2)
})

test('parallel pack stages both pause and resume', { timeout: 2000 }, async () => {
  const jobs = new Jobs()
  const started = Promise.withResolvers()
  const aborted = Promise.withResolvers()
  const finished = Promise.withResolvers()
  let attempts = 0
  let cancellations = 0
  jobs.onChange = () => {
    if (jobs.snapshot()[0].status === 'done') finished.resolve()
  }
  jobs.add('Pack', (job) => {
    const stages = job.stages([['Pack files', 1], ['Game files', 1]])
    return Promise.all(stages.map((stage) => stage((step) => step.transfer('Download', async (signal) => {
      attempts++
      if (attempts > 2) return
      if (attempts === 2) started.resolve()
      try {
        await sleep(1000, undefined, { signal })
      } catch (error) {
        if (++cancellations === 2) aborted.resolve()
        throw error
      }
    }))))
  })
  await started.promise
  jobs.pause(true)
  await aborted.promise
  assert.equal(jobs.snapshot()[0].status, 'paused')
  jobs.pause(false)
  await finished.promise
  assert.equal(attempts, 4)
  assert.ok(jobs.snapshot()[0].steps.every((step) => step.status === 'done'))
})

test('stage meters publish progress separately and stop publishing after cancellation', { timeout: 2000 }, async () => {
  const jobs = new Jobs()
  const tick = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const progress = []
  const states = []
  jobs.onProgress = (view, index) => {
    progress.push([index, view.steps[index].progress, view.remaining, view.transfer])
    tick.resolve()
  }
  jobs.onChange = () => {
    const { status } = jobs.snapshot()[0]
    states.push(status)
    if (status === 'cancelled') finished.resolve()
  }
  const id = jobs.add('Pack', (job) => {
    const [stage] = job.stages([['Files', 4]])
    return stage((step) => step.transfer('Download', async (signal, meter) => {
      meter(1, 4, { remaining: 3 })
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      meter(2, 4, { remaining: 2 })
      signal.throwIfAborted()
    }))
  })
  await tick.promise
  await jobs.cancel(id)
  await finished.promise
  assert.deepEqual(progress, [[0, 25, 3, { bytes: 1, total: 4 }]])
  assert.ok(states.includes('cancelling'))
  assert.equal(states.at(-1), 'cancelled')
})

test('individual pause releases the queue, priority picks the next job, and cancellation is isolated', { timeout: 2000 }, async () => {
  const jobs = new Jobs()
  const firstStarted = Promise.withResolvers()
  const preferredDone = Promise.withResolvers()
  const otherStarted = Promise.withResolvers()
  const order = []
  let firstAttempts = 0
  const first = jobs.add('first', (job) => job.transfer('download', async (signal) => {
    if (++firstAttempts !== 1) return
    firstStarted.resolve()
    await sleep(300, undefined, { signal })
  }))
  await firstStarted.promise
  let disposed = false
  const cancelled = jobs.add('cancel this', () => assert.fail('cancelled queued job started'), null, null,
    () => { disposed = true })
  jobs.add('other', () => { order.push('other'); otherStarted.resolve() })
  const preferred = jobs.add('preferred', () => {
    assert.equal(jobs.snapshot().find((item) => item.id === first).status, 'paused')
    order.push('preferred')
    preferredDone.resolve()
  })
  try {
    await jobs.cancel(cancelled)
    assert.equal(disposed, true)
    jobs.prioritize(preferred)
    jobs.pauseTask(first)
    await preferredDone.promise
    await otherStarted.promise
    assert.deepEqual(order, ['preferred', 'other'])
    assert.equal(firstAttempts, 1)
    jobs.resumeTask(first)
    while (jobs.snapshot().find((item) => item.id === first).status !== 'done') await sleep(10)
    assert.equal(firstAttempts, 2)
    assert.equal(jobs.snapshot().find((item) => item.id === cancelled).status, 'cancelled')
  } finally {
    await jobs.cancel?.(first)
  }
})

test('cancelling a running job aborts its transfer and waits for cleanup', { timeout: 2000 }, async () => {
  const jobs = new Jobs()
  const started = Promise.withResolvers()
  const finished = Promise.withResolvers()
  let cleaned = false
  const first = jobs.add('remove', async (job) => {
    try {
      await job.transfer('download', async (signal) => {
        started.resolve()
        await sleep(1000, undefined, { signal })
      })
    } finally {
      await sleep(10)
      cleaned = true
    }
  })
  await started.promise
  jobs.add('next', () => {
    finished.resolve({ cleaned, status: jobs.snapshot().find((item) => item.id === first).status })
  })
  await jobs.cancel(first)
  assert.deepEqual(await finished.promise, { cleaned: true, status: 'cancelled' })
})

test('a stalled file transfer stops and removes the incomplete file', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-stall-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Uint8Array.from([1, 2, 3])) },
  })))
  await assert.rejects(download('https://files.example.com/test.jar', path.join(root, 'test.jar'), { stallTimeout: 25 }),
    /响应停滞/)
  assert.deepEqual(await fs.readdir(root), [])
})

test('CurseForge pack file lookups reuse a single batch and fetch omitted records individually', async (t) => {
  const calls = []
  const file = (id, modId) => ({
    id, modId, fileName: `${id}.jar`, hashes: [{ algo: 1, value: 'a'.repeat(40) }],
    downloadUrl: `https://edge.forgecdn.net/files/1/${id}.jar`,
  })
  t.mock.method(globalThis, 'fetch', async (input, request) => {
    const route = new URL(input).pathname
    calls.push(route)
    if (route.endsWith('/mods/files')) {
      assert.equal(request.method, 'POST')
      assert.deepEqual(JSON.parse(request.body), { fileIds: [10, 20] })
      return Response.json({ data: [file(10, 1)] })
    }
    assert.ok(route.endsWith('/mods/2/files/20'))
    return Response.json({ data: file(20, 2) })
  })
  const requests = [{ projectID: 1, fileID: 10 }, { projectID: 2, fileID: 20 }]
  const { signal } = new AbortController()
  const batch = await cursePackFiles(requests, signal)
  const results = await Promise.all(requests.map((item) => curseFile(item, signal, batch)))
  assert.deepEqual(results.map((row) => row.path), ['mods/10.jar', 'mods/20.jar'])
  assert.equal(calls.length, 2)
})

test('an available CurseForge pack file without an API URL gets a CDN fallback', async () => {
  const file = { id: 4436007, modId: 42, isAvailable: true, fileName: 'Mod + build.jar',
    downloadUrl: null, fileLength: 14, hashes: [{ algo: 1, value: 'a'.repeat(40) }] }
  const item = { projectID: file.modId, fileID: file.id }
  const { signal } = new AbortController()
  const result = await curseFile(item, signal, new Map([[file.id, file]]))
  assert.equal(result.downloads[0], 'https://mediafilez.forgecdn.net/files/4436/7/Mod%20%2B%20build.jar')
  assert.equal(result.hash, 'a'.repeat(40))
  assert.equal(result.fileSize, 14)
  assert.equal(result.manual.fileID, file.id)
  const unavailable = await curseFile(item, signal, new Map([[file.id, { ...file, isAvailable: false }]]))
  assert.deepEqual(unavailable.downloads, [])
})

test('Forge archives with no processors install the verified embedded jar and profile', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-forge-archive-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const embedded = path.join(root, 'forge.jar')
  await archive(embedded, {}, { 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\n' })
  const body = await fs.readFile(embedded)
  const artifact = '1.12.2-14.23.5.2860'
  const relative = `net/minecraftforge/forge/${artifact}/forge-${artifact}.jar`
  const file = path.join(root, 'installer.jar')
  const id = '1.12.2-forge-14.23.5.2860'
  const version = { id, inheritsFrom: '1.12.2', libraries: [{ name: 'net.minecraftforge:forge:' + artifact,
    downloads: { artifact: { path: relative, sha1: createHash('sha1').update(body).digest('hex'), size: body.length } } }] }
  const folder = MinecraftFolder.from(root)
  const checkpoint = async () => {}
  const fixture = (processors) => archive(file, {}, {
    'install_profile.json': JSON.stringify({ minecraft: '1.12.2', json: '/version.json', processors }),
    'version.json': JSON.stringify(version),
    ['maven/' + relative]: body,
  })
  await fixture([{ jar: 'example:processor:1' }])
  assert.equal(await installForgeArchive(file, folder, '1.12.2', artifact, checkpoint), undefined)
  await fixture([])
  assert.equal(await installForgeArchive(file, folder, '1.12.2', artifact, checkpoint), id)
  assert.deepEqual(await fs.readFile(folder.getLibraryByPath(relative)), body)
  assert.deepEqual(JSON.parse(await fs.readFile(folder.getVersionJson(id), 'utf8')), version)
})

test('an invalid CDN fallback requires the exact local file and can finish after importing it', { timeout: 3000 }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-restricted-pack-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const body = Buffer.from('the correct local jar')
  const hash = createHash('sha1').update(body).digest('hex')
  const input = path.join(root, 'pack.zip')
  const local = path.join(root, 'manual.jar')
  await archive(input, {}, { 'overrides/config/config.txt': 'sample' })
  const file = { id: 4436020, modId: 10, fileName: 'manual.jar', fileLength: body.length,
    hashes: [{ algo: 1, value: hash }], downloadUrl: null, isAvailable: true }
  const cdnHits = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const request = new URL(url)
    if (request.pathname.endsWith('/mods/files')) return Response.json({ data: [file] })
    assert.equal(request.pathname, '/files/4436/20/manual.jar')
    cdnHits.push(request.hostname)
    return new Response(Buffer.alloc(body.length))
  })
  const game = { cache: path.join(root, 'cache'), newInstance: () => ({ id: 'pack-test' }),
    instanceRoot: (id) => path.join(root, id), settings: () => ({ threads: 8 }),
    install: async () => ({ profile: 'test' }),
  }
  const jobs = new Jobs()
  const plan = { format: 'curseforge', spec: { name: 'Test' }, release: '1',
    prefixes: ['overrides/'], files: [{ projectID: 10, fileID: file.id, required: true }] }
  const finished = (statuses) => {
    const result = Promise.withResolvers()
    jobs.onChange = () => {
      const item = jobs.snapshot()[0]
      if (statuses.includes(item.status)) result.resolve(item)
    }
    return result.promise
  }
  const failure = finished(['failed'])
  let installed
  jobs.add('pack', (job) => importPack(game, input, job, (instance) => { installed = instance }, { plan }))
  const first = await failure
  assert.equal(first.missingFiles[0].name, 'manual.jar')
  assert.deepEqual(cdnHits, ['mediafilez.forgecdn.net', 'edge.forgecdn.net', 'mod.mcimirror.top'])
  assert.equal(installed, undefined)
  await fs.writeFile(local, Buffer.alloc(body.length))
  assert.deepEqual(await supplyPackFiles(game.cache, first.missingFiles, [local]), first.missingFiles)
  await fs.writeFile(local, body)
  assert.deepEqual(await supplyPackFiles(game.cache, first.missingFiles, [local]), [])
  const completed = finished(['done', 'failed'])
  jobs.retry(first.id)
  const result = await completed
  assert.equal(result.status, 'done', result.detail)
  assert.ok(result.steps.every(({ status }) => status === 'done'))
  assert.deepEqual(await fs.readFile(path.join(game.instanceRoot(installed.id), 'mods', 'manual.jar')), body)
  assert.equal(await fs.readFile(path.join(game.instanceRoot(installed.id), 'config', 'config.txt'), 'utf8'), 'sample')
})

test('online packs download game and pack files together within the thread limit', { timeout: 2000 }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-online-pack-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const input = path.join(root, 'pack.zip')
  await archive(input, {}, { 'info.json': '{}' })
  const body = Buffer.from('pack file')
  const hash = createHash('sha512').update(body).digest('hex')
  let gameRunning = false
  let overlapped = false
  let installerThreads
  const domains = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    domains.push(new URL(url).hostname)
    if (domains.length === 1) return new Response('', { status: 503 })
    overlapped = gameRunning
    return new Response(body)
  })
  const jobs = new Jobs(() => 8)
  const done = Promise.withResolvers()
  jobs.onChange = () => {
    if (['done', 'failed'].includes(jobs.snapshot()[0]?.status)) done.resolve(jobs.snapshot()[0])
  }
  jobs.add('online', (job) => importPack({
    cache: path.join(root, 'cache'), newInstance: () => ({ id: 'test' }),
    instanceRoot: (id) => path.join(root, id), settings: () => ({ threads: 8 }),
    install: async (_spec, step) => {
      installerThreads = step.threads
      gameRunning = true
      await sleep(150)
      gameRunning = false
      return {}
    },
  }, input, job, async () => {}, { plan: {
    format: 'modrinth', spec: { name: 'Test' }, release: '1', prefixes: [],
    files: [{ path: 'mods/example.jar', downloads: ['https://mediafilez.forgecdn.net/files/1234/567/test.jar'],
      hashes: { sha512: hash }, fileSize: body.length }],
  } }))
  const result = await done.promise
  assert.equal(result.status, 'done', result.detail)
  assert.equal(overlapped, true)
  assert.equal(installerThreads, 8)
  assert.deepEqual(domains, ['mediafilez.forgecdn.net', 'mod.mcimirror.top'])
})

test('instances default to separate directories and can share one', () => {
  const game = new Game('root', () => ({}), () => {}, () => {})
  const a = game.newInstance({ name: '生存世界', version: '1.21.4', loader: 'fabric' })
  const b = game.newInstance({ name: '测试', version: '1.21.4', loader: 'fabric' })
  assert.notEqual(game.gamePath(a), game.gamePath(b))
  assert.equal(game.gamePath({ ...a, isolation: false }), game.gamePath({ ...b, isolation: false }))
})

test('an instance can live in an imported directory with either isolation mode', () => {
  const game = new Game('root', () => ({}), () => {}, () => {})
  const dirPath = path.resolve('imported-root')
  const a = game.newInstance({ name: '装进导入目录', version: '1.21.4', dirPath, dirId: 'dir-1' })
  assert.equal(a.dirPath, dirPath)
  assert.equal(a.dirId, 'dir-1')
  assert.equal(game.baseRoot(a), dirPath)
  assert.equal(game.gamePath({ ...a, profile: '1.21.4' }), path.join(dirPath, 'versions', '1.21.4'))
  assert.equal(game.gamePath({ ...a, profile: '1.21.4', isolation: false }), dirPath)
  const b = game.newInstance({ name: '默认位置', version: '1.21.4' })
  assert.equal(b.dirPath, undefined)
  assert.equal(game.gamePath({ ...b, profile: '1.21.4' }), game.instanceRoot(b.id))
  assert.throws(() => game.newInstance({ name: '相对路径', version: '1.21.4', dirPath: 'relative/dir' }), /绝对路径/)
  assert.throws(() => game.gamePath({ ...a, profile: '..' }), /版本目录无效/)
})

test('installing into an imported directory writes there and reuses the launcher runtime cache', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-install-target-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const game = new Game(folder, () => ({ source: 'official', threads: 2 }), () => {}, () => {})
  const dirPath = path.join(folder, 'imported')
  const clientBytes = Buffer.from('client jar bytes')
  const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex')
  const indexBytes = Buffer.from(JSON.stringify({ objects: {} }))
  const versionJson = {
    id: '1.20.1', mainClass: 'net.minecraft.client.main.Main', arguments: { game: [], jvm: [] }, assets: '1.20',
    downloads: { client: { url: 'https://piston-data.mojang.com/v1/objects/client/1.20.1.jar',
      sha1: sha1(clientBytes), size: clientBytes.length } },
    libraries: [], assetIndex: { id: '1.20', url: 'https://piston-data.mojang.com/v1/objects/index/1.20.json',
      sha1: sha1(indexBytes), size: indexBytes.length },
    javaVersion: { majorVersion: 8 },
  }
  const versionBytes = Buffer.from(JSON.stringify(versionJson))
  const manifest = { latest: { release: '1.20.1', snapshot: '1.20.1' },
    versions: [{ id: '1.20.1', type: 'release', url: 'https://piston-meta.mojang.com/v1/packages/1.20.1.json' }] }
  // 启动器 runtime 里已有客户端 jar，安装应直接复用而不是重新下载
  const cachedJar = path.join(game.runtime, 'versions', '1.20.1', '1.20.1.jar')
  await fs.mkdir(path.dirname(cachedJar), { recursive: true })
  await fs.writeFile(cachedJar, clientBytes)
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const text = String(url)
    urls.push(text)
    if (text.endsWith('version_manifest_v2.json')) return new Response(JSON.stringify(manifest))
    if (text.endsWith('1.20.1.json')) return new Response(versionBytes)
    if (text.endsWith('1.20.json')) return new Response(indexBytes)
    throw Error('unexpected fetch ' + text)
  })
  t.mock.method(game, 'resolveJava', async () => path.join(folder, 'java', 'javaw.exe'))
  const job = { transfer: (label, run) => run(new AbortController().signal, () => {}), update: () => {} }
  const installed = await game.install({ name: 'x', version: '1.20.1', loader: 'vanilla', dirPath }, job)
  assert.equal(installed.profile, '1.20.1')
  assert.equal(installed.versionType, 'release')
  assert.deepEqual(await fs.readFile(path.join(dirPath, 'versions', '1.20.1', '1.20.1.jar')), clientBytes)
  assert.deepEqual(await fs.readFile(path.join(dirPath, 'versions', '1.20.1', '1.20.1.json')), versionBytes)
  assert.deepEqual(await fs.readFile(path.join(dirPath, 'assets', 'indexes', '1.20.json')), indexBytes)
  assert.ok(urls.every((url) => !url.endsWith('client/1.20.1.jar')), 'client jar should come from the runtime cache')
  assert.deepEqual(job.reuseRuntimes, [game.runtime])
})

test('parallel pack extraction keeps client overrides when paths also appear in downloads', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pack-overrides-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const input = path.join(root, 'pack.mrpack')
  await archive(input, {}, {
    'modrinth.index.json': JSON.stringify({ game: 'minecraft', formatVersion: 1, name: 'Test',
      dependencies: { minecraft: '1.21.1' }, files: [{ path: 'mods/example.jar', downloads: [] }] }),
    'overrides/mods/example.jar': 'server',
    'client-overrides/mods/example.jar': 'client',
  })
  const jobs = new Jobs()
  const done = Promise.withResolvers()
  jobs.onChange = () => {
    const [result] = jobs.snapshot()
    if (['done', 'failed'].includes(result?.status)) done.resolve(result)
  }
  jobs.add('overrides', (job) => importPack({
    cache: path.join(root, 'cache'), newInstance: () => ({ id: 'game' }),
    instanceRoot: (id) => path.join(root, id), settings: () => ({ threads: 8 }), install: async () => ({}),
  }, input, job, () => {}))
  const result = await done.promise
  assert.equal(result.status, 'done', result.detail)
  assert.equal(await fs.readFile(path.join(root, 'game/mods/example.jar'), 'utf8'), 'client')
})

test('CurseForge shows compatible website-only versions without offering direct download', async (t) => {
  const base = { modId: 453763, fileName: 'animation.zip', isAvailable: true, releaseType: 1,
    gameVersions: ['1.21.1'], hashes: [{ algo: 1, value: 'a'.repeat(40) }] }
  const data = [
    { ...base, id: 10001, downloadUrl: null },
    { ...base, id: 10002, downloadUrl: 'https://edge.forgecdn.net/files/10/2/animation.zip' },
    { ...base, id: 10003, downloadUrl: null, gameVersions: ['1.20.1'] },
    { ...base, id: 10004, downloadUrl: null, isAvailable: false },
  ]
  t.mock.method(globalThis, 'fetch', async (url) => {
    const params = new URL(url).searchParams
    assert.equal(params.get('gameVersion'), '1.21.1')
    assert.equal(params.has('modLoaderType'), false)
    return new Response(JSON.stringify({ data, pagination: { totalCount: data.length } }))
  })
  const rows = await listVersions({ id: '453763', type: 'resourcepack', version: '1.21.1', loader: 'neoforge', platform: 'curseforge' })
  assert.deepEqual(rows.map(({ id, downloadable }) => [id, downloadable]), [['10001', false], ['10002', true]])
})

test('installed Mod metadata reads mod names and versions from each supported loader', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-local-mod-metadata-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const fixtures = [
    ['fabric.mod.json', JSON.stringify({ id: 'fabric_mod', name: 'Fabric Mod', version: '1.2', description: 'Description' }),
      ['fabric_mod', 'Fabric Mod', 'Fabric']],
    ['quilt.mod.json', JSON.stringify({ quilt_loader: { id: 'quilt_mod', version: '1.2', metadata: { name: 'Quilt Mod' } } }),
      ['quilt_mod', 'Quilt Mod', 'Quilt']],
    ['META-INF/neoforge.mods.toml',
      '[[mods]] # main module\nmodId = "neo_mod"\ndisplayName = "NeoForge Mod"\nversion = "1.2"\n[[dependencies.neo_mod]]\nmodId = "minecraft"',
      ['neo_mod', 'NeoForge Mod', 'NeoForge']],
    ['META-INF/mods.toml', "[[mods]]\nmodId='forge_mod'\ndisplayName='Forge Mod'\nversion='1.2'",
      ['forge_mod', 'Forge Mod', 'Forge']],
    ['mcmod.info', JSON.stringify({ modList: [{ modid: 'old_mod', name: 'Old Forge Mod', version: '1.2' }] }),
      ['old_mod', 'Old Forge Mod', 'Forge']],
  ]
  for (let i = 0; i < fixtures.length; i++) {
    const [entry, contents, expected] = fixtures[i]
    const file = path.join(root, i + '.jar.disabled')
    await archive(file, {}, { [entry]: contents })
    const modules = await readModMetadata(file)
    assert.deepEqual(modules.map(({ id, title, loader, version }) => [id, title, loader, version]), [[...expected, '1.2']])
    assert.deepEqual(await modIds(file), [expected[0]])
  }
  const invalid = path.join(root, 'broken.jar')
  await fs.writeFile(invalid, 'not a JAR')
  assert.deepEqual(await readModMetadata(invalid), [])
})

test('local pack descriptions match the archive and never accept a bundled Java path', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pack-preview-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const hmcl = path.join(temp, '我的整合包.zip')
  await archive(hmcl, {}, {
    'modpack.json': JSON.stringify({ name: '生存档', version: '1.2' }),
    'minecraft/pack.json': JSON.stringify({ jar: { id: '1.21.4' }, libraries: [{ name: 'net.fabricmc:fabric-loader:0.20.1' }] }),
  })
  const detected = await inspectPack(hmcl, '未命名')
  assert.equal(detected.format, 'hmcl')
  assert.deepEqual([detected.spec.name, detected.spec.version, detected.spec.loaderVersion, detected.release],
    ['生存档', '1.21.4', '0.20.1', '1.2'])
  const bundle = path.join(temp, '实例.zip')
  await archive(bundle, {}, { 'mc-launcher.json': JSON.stringify({
    format: 1, instance: { name: '生存档', version: '1.21.4', loader: 'fabric', java: 'bogus.exe' },
  }) })
  assert.equal((await inspectPack(bundle, '实例')).spec.java, undefined)
  const game = new Game(temp, () => ({}), () => {}, () => {})
  const local = new LocalPacks(game, () => [{ id: 'existing', name: '生存档', loader: 'fabric' }])
  const [ready] = await local.inspect([hmcl, hmcl])
  assert.equal(ready.suggested, '生存档 (2)')
  const [again] = await local.inspect([hmcl])
  assert.equal(ready.id, again.id)
  await fs.appendFile(hmcl, 'new bytes')
  await assert.rejects(local.verify(local.previews.get(ready.id)), /已变化/)
})

test('pack updates preserve unchanged upstream edits and track a renamed disabled Mod', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pack-update-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const game = new Game(temp, () => ({}), () => {}, () => {})
  const local = new LocalPacks(game, () => [])
  const write = async (id, relative, value) => {
    const file = path.join(game.instanceRoot(id), relative)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, value)
    return createHash('sha256').update(value).digest('hex')
  }
  const before = {
    'config/user.toml': await write('reference', 'user', 'original'),
    'mods/old.jar': await write('reference', 'mod', 'old jar'),
    'config/deleted.toml': await write('reference', 'deleted', 'original'),
  }
  await write('existing', 'config/user.toml', 'player setting')
  await write('existing', 'mods/my-name.jar.disabled', 'old jar')
  await write('existing', 'saves/world/level.dat', 'world data')
  const after = {
    'config/user.toml': await write('incoming', 'config/user.toml', 'original'),
    'mods/new.jar': await write('incoming', 'mods/new.jar', 'new jar'),
    'config/deleted.toml': await write('incoming', 'config/deleted.toml', 'original'),
  }
  const target = { id: 'existing', pack: { managed: before, owners: { 'mods/old.jar': 'curseforge:955' } } }
  const incoming = { id: 'incoming', pack: { managed: after, owners: { 'mods/new.jar': 'curseforge:955' } } }
  await local.updateInstance(target, incoming, { checkpoint: async () => {}, update() {} }, async () => {})
  const root = game.instanceRoot(target.id)
  assert.equal(await fs.readFile(path.join(root, 'config/user.toml'), 'utf8'), 'player setting')
  assert.deepEqual(await fs.readdir(path.join(root, 'config')), ['user.toml'])
  assert.deepEqual(await fs.readdir(path.join(root, 'mods')), ['new.jar.disabled'])
  assert.equal(await fs.readFile(path.join(root, 'mods/new.jar.disabled'), 'utf8'), 'new jar')
  assert.equal(await fs.readFile(path.join(root, 'saves/world/level.dat'), 'utf8'), 'world data')
})

test('a pack update waits for conflict choices across a restart and can restore the previous instance', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pack-restore-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const game = new Game(temp, () => ({}), () => {}, () => {})
  const current = game.instanceRoot('live')
  const source = game.instanceRoot('incoming')
  await fs.mkdir(current, { recursive: true })
  await fs.mkdir(source, { recursive: true })
  const oldFile = path.join(current, 'settings.ini')
  const newFile = path.join(source, 'settings.ini')
  await fs.writeFile(oldFile, 'upstream old')
  const oldHash = await hashFile(oldFile, 'sha256')
  await fs.writeFile(oldFile, 'player adjusted')
  await fs.writeFile(newFile, 'upstream new')
  let active = { id: 'live', version: '1.21.10', pack: { release: '1', managed: { 'settings.ini': oldHash } } }
  const incoming = {
    id: 'incoming', version: '1.21.11',
    pack: { release: '2', managed: { 'settings.ini': await hashFile(newFile, 'sha256') } },
  }
  const local = new LocalPacks(game, () => [active])
  const save = async (revision) => { active = { ...active, ...revision } }
  const run = (job) => local.updateInstance(active, incoming, job, save)
  const waitFor = async (predicate) => {
    for (let i = 0; i < 200 && !predicate(); i++) await sleep(10)
    assert.ok(predicate(), 'update task did not reach the expected state')
  }
  const jobs = new Jobs()
  const id = jobs.add('update', run, 'update/live', { action: 'update' }, undefined, { kind: 'update' })
  await waitFor(() => jobs.snapshot().some((job) => job.id === id && job.status === 'paused' && job.packReview))
  const journal = JSON.parse(JSON.stringify(jobs.journal()))
  const restarted = new Jobs()
  restarted.restore(journal, () => ({ run }))
  const plan = restarted.snapshot()[0].packReview
  assert.deepEqual(plan.entries, [{ name: 'settings.ini', action: 'conflict', removes: false }])
  assert.throws(() => restarted.confirmPackUpdate(id, 'stale', []), /计划已变化/)
  assert.equal(await fs.readFile(oldFile, 'utf8'), 'player adjusted')
  restarted.confirmPackUpdate(id, plan.revision, ['settings.ini'])
  await waitFor(() => restarted.snapshot().some((job) => job.id === id && job.status === 'done'))
  assert.equal(await fs.readFile(oldFile, 'utf8'), 'upstream new')
  assert.equal(active.pack.release, '2')

  await fs.writeFile(oldFile, 'after upgrade')
  await local.restoreInstance(active, 'restored', { checkpoint: async () => {}, update() {} }, save)
  assert.equal(await fs.readFile(oldFile, 'utf8'), 'player adjusted')
  assert.equal(active.pack.release, '1')
  await local.restoreInstance(active, 'forward', { checkpoint: async () => {}, update() {} }, save)
  assert.equal(await fs.readFile(oldFile, 'utf8'), 'after upgrade')
  assert.equal(active.pack.release, '2')
})

test('a killed pack update recovers the correct instance before and after metadata is persisted', async (t) => {
  const { spawnSync } = require('node:child_process')
  const program = [
    "const fs = require('node:fs/promises')",
    "const path = require('node:path')",
    "const { LocalPacks } = require('./local-packs')",
    "const { hashFile } = require('./files')",
    "const [root, phase] = process.argv.slice(1)",
    "const game = { root, instanceRoot: (id) => path.join(root, 'instances', id) };",
    "(async () => {",
    " const file = (id) => path.join(game.instanceRoot(id), 'config.txt')",
    " const pack = async (id) => ({ managed: { 'config.txt': await hashFile(file(id), 'sha256') } })",
    " const old = { id: 'old', pack: await pack('old') }",
    " const next = { id: 'new', pack: await pack('new') }",
    " const local = new LocalPacks(game, () => [old])",
    " await local.updateInstance(old, next, { checkpoint: async () => {}, update() {} }, async (replacement) => {",
    "   if (phase === 'saved') await fs.writeFile(path.join(root, 'saved.json'), JSON.stringify({ ...old, ...replacement }))",
    "   process.kill(process.pid, 'SIGKILL')",
    " })",
    "})().catch(e => { console.error(e); process.exitCode = 1 })",
  ].join('\n')
  for (const phase of ['not-saved', 'saved']) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pack-killed-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const game = new Game(root, () => ({}), () => {}, () => {})
    for (const id of ['old', 'new']) {
      await fs.mkdir(game.instanceRoot(id), { recursive: true })
      await fs.writeFile(path.join(game.instanceRoot(id), 'config.txt'), id)
    }
    const child = spawnSync(process.execPath, ['-e', program, root, phase], { cwd: __dirname, encoding: 'utf8', timeout: 5000 })
    if (process.platform === 'win32') assert.equal(child.status, 1, child.stderr)
    else assert.equal(child.signal, 'SIGKILL', child.stderr)
    assert.equal(child.stderr, '')
    assert.equal(await fs.readFile(path.join(game.instanceRoot('old'), 'config.txt'), 'utf8'), 'new')
    const saved = phase === 'saved'
    const installed = saved
      ? JSON.parse(await fs.readFile(path.join(root, 'saved.json'), 'utf8')) : { id: 'old', pack: {} }
    const recovered = new LocalPacks(game, () => [installed])
    await recovered.recoverUpdates((_, error) => { throw error })
    assert.equal(await fs.readFile(path.join(game.instanceRoot('old'), 'config.txt'), 'utf8'), saved ? 'new' : 'old')
    assert.deepEqual(await fs.readdir(path.join(root, 'pack-transactions')), [])
    if (saved) assert.equal(await fs.readFile(path.join(game.instanceRoot(installed.packBackup.id), 'config.txt'), 'utf8'), 'old')
  }
})

test('an update that runs out of space or encounters a locked file leaves the previous instance intact', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pack-failure-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const game = new Game(root, () => ({}), () => {}, () => {})
  const create = async (id, data) => {
    const directory = game.instanceRoot(id)
    await fs.mkdir(directory, { recursive: true })
    const file = path.join(directory, 'old.toml')
    await fs.writeFile(file, data)
    return { id, pack: { managed: { 'old.toml': await hashFile(file, 'sha256') } } }
  }
  const old = await create('old', 'old data')
  let incoming = await create('incoming', 'new data')
  const local = new LocalPacks(game, () => [old])
  const job = { checkpoint: async () => {}, update() {} }
  const save = () => assert.fail('a failed update must not persist the new instance')
  const disk = t.mock.method(fs, 'statfs', async () => ({ bavail: 0n, bsize: 4096n }))
  await assert.rejects(local.updateInstance(old, incoming, job, save), /磁盘空间不足/)
  disk.mock.restore()
  const rename = fs.rename
  const current = game.instanceRoot('old')
  const locked = t.mock.method(fs, 'rename', async (source, destination) => {
    if (source === current) throw Object.assign(Error('locked file'), { code: 'EPERM' })
    return rename(source, destination)
  })
  incoming = await create('incoming', 'new data')
  await assert.rejects(local.updateInstance(old, incoming, job, save), /locked file/)
  locked.mock.restore()
  assert.equal(await fs.readFile(path.join(current, 'old.toml'), 'utf8'), 'old data')
  assert.deepEqual(await fs.readdir(path.join(root, 'pack-transactions')), [])
})

test('browser authorization rejects mismatched state and closes after cancellation', async () => {
  const controller = new AbortController()
  try {
    const login = await browserAuthorization('test-app', 'test-scope', 'https://login.microsoftonline.com/authorize', controller.signal)
    const provider = new URL(login.url)
    const callback = new URL(login.redirect)
    callback.hostname = '127.0.0.1'
    callback.searchParams.set('state', 'wrong')
    callback.searchParams.set('code', 'fake-code')
    assert.equal(provider.searchParams.get('code_challenge_method'), 'S256')
    assert.equal((await fetch(callback)).status, 400)
    controller.abort()
    await assert.rejects(login.response, { name: 'AbortError' })
    await assert.rejects(fetch(callback))
  } finally {
    controller.abort()
  }
})

test('resource localization normalizes tags, expands Chinese queries, and enriches titles/descriptions', async (t) => {
  const {
    expandChineseQuery,
    isValidWikiUrl,
    localizeProjects,
    normalizeCurseTags,
    normalizeModrinthTags,
    resolveCategoryFilter,
  } = require('./resource-i18n')

  assert.deepEqual(
    normalizeCurseTags(
      [
        { id: 425, name: 'Miscellaneous' },
        { id: 412, name: 'Technology' },
        { id: 421, name: 'API and Library' },
        { id: 6814, name: 'Performance' },
      ],
      'mod',
    ),
    ['科技', '前置库', '性能优化'],
  )
  assert.deepEqual(
    normalizeModrinthTags(['high', 'low', 'realistic', 'colored-lighting', 'bloom', 'iris'], 'shader'),
    ['写实风', '彩色光照', '泛光'],
  )
  assert.deepEqual(
    normalizeModrinthTags(['blocks', 'decoration', '16x', 'vanilla-like', 'modded'], 'resourcepack'),
    ['16x', '原版风', '兼容 Mod'],
  )
  assert.equal(resolveCategoryFilter('mod', 'technology', 'curseforge'), 412)
  assert.equal(resolveCategoryFilter('mod', 'technology', 'modrinth'), 'technology')
  assert.equal(resolveCategoryFilter('shader', 'path-tracing', 'curseforge'), null)

  assert.equal(expandChineseQuery('mod', '机械动力', 'modrinth').query, 'Create')
  assert.equal(expandChineseQuery('mod', '钠', 'curseforge').query, 'Sodium')
  assert.equal(expandChineseQuery('modpack', '天空工厂4', 'curseforge').query, 'SkyFactory 4')
  assert.equal(expandChineseQuery('shader', '互补光影', 'modrinth').query, 'Complementary')
  assert.equal(expandChineseQuery('resourcepack', '清新动画', 'modrinth').query, 'Fresh Animations')

  assert.equal(isValidWikiUrl('https://www.mcmod.cn/class/2021.html'), true)
  assert.equal(isValidWikiUrl('https://www.mcmod.cn/modpack/16.html'), true)
  assert.equal(isValidWikiUrl('https://evil.example/class/2021.html'), false)
  assert.equal(isValidWikiUrl('https://www.mcmod.cn/class/2021.html?x=1'), false)

  const mockedFetch = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([
    { project_id: 'AANobbMI', translated: '一个高性能渲染引擎优化模组', original: 'A modern rendering engine' },
  ]), { status: 200, headers: { 'content-type': 'application/json' } }))

  const localized = await localizeProjects(
    [
      { id: 'AANobbMI', slug: 'sodium', title: 'Sodium', description: 'A modern rendering engine', downloads: 9999999 },
      { id: 'unmatched', slug: 'create', title: 'Create', description: 'Building Tools and Aesthetic Technology', downloads: 5000000 },
    ],
    { type: 'mod', platform: 'modrinth', rawQuery: '钠' },
  )
  assert.equal(mockedFetch.mock.callCount(), 1)
  assert.equal(localized[0].title, '钠')
  assert.equal(localized[0].rawTitle, 'Sodium')
  assert.equal(localized[0].description, '一个高性能渲染引擎优化模组')
  assert.equal(localized[0].rawDescription, 'A modern rendering engine')
  assert.equal(localized[0].wikiUrl, 'https://www.mcmod.cn/class/2785.html')
  assert.equal(localized[1].title, '机械动力')
  assert.equal(localized[1].rawTitle, 'Create')
})

test('weighted job progress aggregates parallel branches into monotonic overall percentage', async () => {
  const jobs = new Jobs()
  const history = []
  jobs.onChange = () => {
    const row = jobs.snapshot()[0]
    if (row && row.status === 'running') history.push(row.progress)
  }
  jobs.onProgress = (view) => {
    if (view.status === 'running') history.push(view.progress)
  }
  const done = new Promise((resolve, reject) => {
    jobs.add('安装测试', async (job) => {
      const w = job.weighted({ a: 25, b: 50, c: 25 })
      const a = w.branch('a')
      const b = w.branch('b')
      const c = w.branch('c')
      await a.transfer('阶段 A', async (_s, meter) => {
        meter(50, 100)
      })
      w.done('a')
      await Promise.all([
        b.transfer('阶段 B', async (_s, meter) => {
          meter(50, 100)
        }).then(() => w.done('b')),
        c.transfer('阶段 C', async (_s, meter) => {
          meter(100, 100)
        }).then(() => w.done('c')),
      ])
      resolve()
    })
    setTimeout(() => reject(new Error('timeout')), 3000).unref()
  })
  await done
  assert.ok(history.length >= 3)
  assert.ok(history.every((p) => typeof p === 'number' && p >= 0 && p <= 100))
  for (let i = 1; i < history.length; i++) {
    assert.ok(history[i] >= history[i - 1], `progress moved backwards: ${history.join(', ')}`)
  }
  assert.equal(history.at(-1), 100)
})

test('modpack search forwards multi-category intersection, loader, and sort to Modrinth and CurseForge', async (t) => {
  const { search } = require('./content')
  const seen = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.hostname === 'mod.mcimirror.top' && url.pathname.startsWith('/translate/')) {
      return Response.json([])
    }
    seen.push(url)
    if (url.pathname.endsWith('/search')) {
      if (url.pathname.includes('/mods/search')) {
        return Response.json({
          data: [{
            id: 901, classId: 4471, name: 'Tech Quest Pack', summary: 'A pack', downloadCount: 1200,
            slug: 'tech-quest', dateModified: '2026-11-28T00:00:00Z', dateReleased: '2026-11-01T00:00:00Z',
            categories: [{ id: 4472 }, { id: 4478 }], latestFilesIndexes: [{ gameVersion: '1.21.1', modLoader: 6 }],
          }],
          pagination: { totalCount: 1 },
        })
      }
      return Response.json({
        hits: [{
          project_id: 'mp901', title: 'Tech Quest Pack', description: 'A pack', downloads: 1200, slug: 'tech-quest',
          date_modified: '2026-11-28T00:00:00Z', date_created: '2026-11-01T00:00:00Z',
          versions: ['1.21.1'], display_categories: ['technology', 'quests'], categories: ['technology', 'quests', 'neoforge'],
          follows: 88,
        }],
        total_hits: 1,
      })
    }
    throw Error('Unexpected fetch ' + url.href)
  })
  const mr = await search({
    type: 'modpack', platform: 'modrinth', query: '', version: '1.21.1',
    categories: ['technology', 'quests'], loader: 'neoforge', sort: 'updated',
  })
  assert.equal(mr.results.length, 1)
  const mrUrl = seen.find((u) => !u.pathname.includes('/mods/search'))
  assert.equal(mrUrl.searchParams.get('index'), 'updated')
  assert.deepEqual(JSON.parse(mrUrl.searchParams.get('facets')), [
    ['project_type:modpack'],
    ['versions:1.21.1'],
    ['categories:technology'],
    ['categories:quests'],
    ['categories:neoforge'],
  ])

  const cf = await search({
    type: 'modpack', platform: 'curseforge', query: '', version: '1.21.1',
    categories: ['technology', 'quests'], loader: 'neoforge', sort: 'newest',
  })
  assert.equal(cf.results.length, 1)
  const cfUrl = seen.find((u) => u.pathname.includes('/mods/search'))
  assert.equal(cfUrl.searchParams.get('sortField'), '11')
  assert.equal(cfUrl.searchParams.get('modLoaderType'), '6')
  assert.equal(cfUrl.searchParams.get('categoryIds'), '[4472,4478]')
  assert.equal(cf.results[0].published, '2026-11-01T00:00:00Z')
})

test('listVersions exposes required dependencies and projectDependencies batch-resolves them', async (t) => {
  const { listVersions, projectDependencies } = require('./content')
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.hostname === 'mod.mcimirror.top' && url.pathname.startsWith('/translate/')) return Response.json([])
    if (url.pathname.endsWith('/project/jei1/version')) {
      return Response.json([{
        id: 'ver1', name: '31.24.0', version_number: '31.24.0', version_type: 'beta',
        game_versions: ['26.3'], loaders: ['neoforge'], downloads: 355,
        date_published: '2026-11-29T00:00:00Z', files: [{ filename: 'jei.jar' }],
        dependencies: [
          { project_id: 'mezz1', dependency_type: 'required' },
          { project_id: 'P7dR8mSH', dependency_type: 'required' },
          { project_id: 'opt1', dependency_type: 'optional' },
        ],
      }])
    }
    if (url.pathname.endsWith('/projects')) {
      if (url.hostname === 'api.modrinth.com' && url.pathname.startsWith('/v3/')) return Response.json([])
      return Response.json([{
        id: 'mezz1', title: 'MezzConfig', description: 'Simple configuration library', downloads: 3950000,
        slug: 'mezzconfig', icon_url: 'https://cdn.modrinth.com/data/mezz1/icon.png',
        updated: '2026-11-28T00:00:00Z', project_type: 'mod', categories: ['library'],
      }])
    }
    throw Error('Unexpected fetch ' + url.href)
  })
  const versions = await listVersions({ id: 'jei1', type: 'mod', version: '26.3', loader: 'neoforge', platform: 'modrinth' })
  assert.deepEqual(versions[0].dependencies, ['mezz1'])
  const deps = await projectDependencies({ ids: versions[0].dependencies, platform: 'modrinth' })
  assert.equal(deps.length, 1)
  assert.equal(deps[0].title, 'MezzConfig')
  assert.equal(deps[0].tags[0], '前置库')
})

test('projectAlternate discovers Modrinth counterpart for CurseForge-only search hit', async (t) => {
  const { projectAlternate } = require('./content')
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/project/placebo')) {
      return Response.json({
        id: 'tCkE8p2N',
        slug: 'placebo',
        title: 'Placebo',
        description: 'Library mod',
        downloads: 2027677,
        project_type: 'mod',
        icon_url: 'https://cdn.modrinth.com/data/tCkE8p2N/icon.png',
        updated: '2026-10-13T00:00:00Z',
        published: '2023-01-01T00:00:00Z',
        game_versions: ['1.21.1'],
        categories: ['library'],
        loaders: ['neoforge', 'forge'],
      })
    }
    throw Error('Unexpected fetch ' + url.href)
  })
  const alt = await projectAlternate({
    id: '283644',
    platform: 'curseforge',
    slug: 'placebo',
    title: 'Placebo',
    type: 'mod',
  })
  assert.ok(alt)
  assert.equal(alt.platform, 'modrinth')
  assert.equal(alt.id, 'tCkE8p2N')
  assert.equal(alt.slug, 'placebo')
  assert.ok(alt.categories.includes('neoforge'))
})

test('projectAlternates batch-resolves CurseForge slugs on Modrinth in one request', async (t) => {
  const { projectAlternates } = require('./content')
  let modrinthCalls = 0
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/projects')) {
      modrinthCalls += 1
      return Response.json([{
        id: 'mr123',
        slug: 'batch-demo-mod',
        title: 'Batch Demo Mod',
        description: 'Demo',
        downloads: 12000,
        project_type: 'mod',
        icon_url: 'https://cdn.modrinth.com/data/mr123/icon.png',
        updated: '2026-11-01T00:00:00Z',
        published: '2025-01-01T00:00:00Z',
        game_versions: ['1.21.1'],
        categories: ['utility'],
        loaders: ['fabric'],
      }])
    }
    throw Error('Unexpected fetch ' + url.href)
  })
  const map = await projectAlternates({
    type: 'mod',
    projects: [
      { id: '900001', platform: 'curseforge', slug: 'batch-demo-mod', title: 'Batch Demo Mod' },
      { id: '900002', platform: 'curseforge', slug: 'no-such-mod-xyz', title: 'No Such Mod' },
    ],
  })
  assert.equal(modrinthCalls, 1)
  assert.equal(map['curseforge:900001']?.id, 'mr123')
  assert.equal(map['curseforge:900002'], undefined)
})

test('app-updater parses portable manifests and builds mirror/custom feed chains', () => {
  const { parsePortableManifest, buildUpdateFeeds, compareSemver } = require('./app-updater')
  const official = buildUpdateFeeds('', 'official')
  assert.equal(official.length, 3)
  assert.ok(official[0].manifestUrl.endsWith('/update-portable.json'))
  assert.ok(official[0].baseUrl.startsWith('https://github.com/yyy1441drq1/MyMCLauncher/'))

  const mirror = buildUpdateFeeds('', 'mirror')
  assert.ok(mirror[0].baseUrl.includes('ghfast.top'))
  assert.ok(mirror[mirror.length - 1].baseUrl.startsWith('https://github.com/'))

  const customDir = buildUpdateFeeds('https://dl.example.com/pizza/update-portable.json')
  assert.equal(customDir[0].manifestUrl, 'https://dl.example.com/pizza/update-portable.json')

  const manifest = parsePortableManifest(JSON.stringify({
    version: '0.2.0',
    file: 'PIZZA-Windows-x64.exe',
    sha256: 'a'.repeat(64),
    size: 12345678,
    releaseDate: '2026-12-02T06:00:00.000Z',
  }), official[0])
  assert.equal(manifest?.version, '0.2.0')
  assert.equal(manifest?.file, 'PIZZA-Windows-x64.exe')
  assert.equal(manifest?.sha256, 'a'.repeat(64))
  assert.equal(manifest?.supportsSelfReplace, true)
  assert.equal(parsePortableManifest('<html>404</html>', official[0]), null)
  assert.ok(compareSemver('0.2.0', '0.1.1') > 0)
  assert.ok(compareSemver('0.2.0', '0.2.0-beta.1') > 0)
})

test('app-updater downloads via mirror fallback, verifies SHA-256, and self-replaces on Chinese path', async () => {
  const crypto = require('node:crypto')
  const { spawnSync } = require('node:child_process')
  const { createAppUpdater } = require('./app-updater')

  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'pizza-updater-'))
  const cnDir = path.join(tmpBase, '中文测试 文件夹')
  await fs.mkdir(cnDir, { recursive: true })
  const targetExe = path.join(cnDir, 'PIZZA-Windows-x64.exe')
  await fs.writeFile(targetExe, Buffer.from('MZ-OLD-VERSION-011'))

  const nextPayload = Buffer.concat([Buffer.from('MZ'), Buffer.from('NEW-PORTABLE-VERSION-020')])
  const nextSha = crypto.createHash('sha256').update(nextPayload).digest('hex')
  const manifestText = JSON.stringify({
    version: '0.2.0',
    file: 'PIZZA-Windows-x64.exe',
    sha256: nextSha,
    size: nextPayload.length,
    releaseDate: '2026-12-02T06:00:00.000Z',
  })

  try {
    const fakeFetch = async (url) => {
      const href = String(url)
      if (href.includes('api.github.com')) {
        return new Response(JSON.stringify({ tag_name: 'v0.2.0', body: '- 单文件原地自动更新' }), { status: 200 })
      }
      if (href.startsWith('https://github.com/')) {
        throw Error('ETIMEDOUT')
      }
      if (href.includes('ghfast.top')) {
        if (href.endsWith('.json')) return new Response('<html>502 Bad Gateway</html>', { status: 200 })
        return new Response('<html>502</html>', { status: 200, headers: { 'content-type': 'text/html' } })
      }
      if (href.includes('gh-proxy.com')) {
        if (href.endsWith('.json')) return new Response(manifestText, { status: 200 })
        if (href.endsWith('.exe')) {
          return new Response(nextPayload, {
            status: 200,
            headers: { 'content-type': 'application/octet-stream', 'content-length': String(nextPayload.length) },
          })
        }
      }
      return new Response('not found', { status: 404 })
    }

    const snapshots = []
    let ranReplace = false
    const updater = createAppUpdater({
      app: { isPackaged: true, getVersion: () => '0.1.1', quit: () => {} },
      getSettings: () => ({ updateFeed: '', source: 'official' }),
      getPortableExePath: () => targetExe,
      log: () => {},
      onChange: (next) => snapshots.push(next),
      fetchImpl: fakeFetch,
      spawnImpl: (cmd, args) => {
        if (process.platform === 'win32') {
          const res = spawnSync(cmd, args, { windowsHide: true, timeout: 15000 })
          assert.equal(res.status, 0)
          ranReplace = true
        }
        return { unref() {} }
      },
    })

    const checked = await updater.check()
    assert.equal(checked.status, 'available')
    assert.equal(checked.canAutoInstall, true)
    assert.equal(checked.activeSource, 'GitHub 国内加速 (gh-proxy)')
    assert.match(checked.releaseNotes, /单文件原地自动更新/)

    const downloaded = await updater.download()
    assert.equal(downloaded.status, 'downloaded')
    assert.equal(downloaded.progress, 100)

    updater.install({ launchAfter: false, quitApp: false })
    if (process.platform === 'win32') {
      assert.equal(ranReplace, true)
      const replaced = await fs.readFile(targetExe)
      assert.ok(replaced.equals(nextPayload))
    }
    assert.ok(snapshots.some((item) => item.status === 'downloading'))
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true })
  }
})

test('data root prefers portable exe directory but keeps legacy AppData for existing users', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-data-root-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const appData = path.join(folder, 'appdata')
  const exeDir = path.join(folder, 'game')
  await fs.mkdir(appData, { recursive: true })
  await fs.mkdir(exeDir, { recursive: true })
  const legacy = path.join(appData, 'MC Launcher')
  const candidate = path.join(exeDir, 'MC Launcher')
  const base = { packaged: true, portableExeFile: path.join(exeDir, 'PIZZA.exe'), execPath: path.join(exeDir, 'PIZZA.exe'), appData }

  assert.equal(resolveDataRoot({ ...base, override: path.join(folder, 'custom') }), path.join(folder, 'custom'))
  assert.equal(resolveDataRoot({ ...base, packaged: false }), legacy)
  assert.equal(resolveDataRoot(base), candidate)

  await fs.mkdir(legacy, { recursive: true })
  await fs.writeFile(path.join(legacy, 'launcher.json'), '{}')
  assert.equal(resolveDataRoot(base), legacy)

  await fs.mkdir(candidate, { recursive: true })
  assert.equal(resolveDataRoot(base), candidate)

  assert.equal(resolveDataRoot({ ...base, portableExeFile: path.join(folder, 'missing', 'PIZZA.exe'), execPath: '' }), legacy)
})

test('game directories from other launchers are detected and read without copying files', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-game-dirs-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const pcl = path.join(folder, 'PCL')
  const root = path.join(pcl, '.minecraft')
  const versions = path.join(root, 'versions')
  const isolated = path.join(versions, '1.20.1-Fabric 0.16.9')
  const shared = path.join(versions, '1.8.9')
  const broken = path.join(versions, '1.21.4-Forge 54.0.4')
  for (const dir of [isolated, path.join(isolated, 'mods'), shared, broken]) {
    await fs.mkdir(dir, { recursive: true })
  }
  await fs.writeFile(path.join(root, 'launcher_profiles.json'), '{}')
  await fs.writeFile(path.join(isolated, '1.20.1-Fabric 0.16.9.json'), JSON.stringify({
    id: '1.20.1-Fabric 0.16.9', clientVersion: '1.20.1', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
    libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.9' }],
  }))
  await fs.writeFile(path.join(shared, '1.8.9.json'), JSON.stringify({ id: '1.8.9', mainClass: 'net.minecraft.client.main.Main' }))
  await fs.writeFile(path.join(broken, '1.21.4-Forge 54.0.4.json'), JSON.stringify({ id: '1.21.4-Forge 54.0.4' }))
  await fs.writeFile(path.join(broken, '.pclignore'), '')

  assert.deepEqual(await detectGameDir(root), { kind: 'root', roots: [root] })
  assert.deepEqual(await detectGameDir(pcl), { kind: 'parent', roots: [root] })
  await fs.mkdir(path.join(folder, 'notes'), { recursive: true })
  assert.equal(await detectGameDir(path.join(folder, 'notes')), null)

  const found = await scanRoot(root)
  assert.deepEqual(found.map((item) => item.versionId), ['1.20.1-Fabric 0.16.9', '1.8.9'])
  assert.deepEqual(found[0], {
    versionId: '1.20.1-Fabric 0.16.9', name: '1.20.1-Fabric 0.16.9', version: '1.20.1',
    loader: 'fabric', loaderVersion: '0.16.9', isolated: true,
  })
  assert.equal(found[1].isolated, false)
  assert.equal(found[1].loader, 'vanilla')

  // 加载器档案继承原版档案时，版本号取被继承的原版
  const loaderOnly = path.join(versions, 'fabric-loader-0.16.9-1.20.1')
  await fs.mkdir(loaderOnly, { recursive: true })
  await fs.writeFile(path.join(loaderOnly, 'fabric-loader-0.16.9-1.20.1.json'), JSON.stringify({
    id: 'fabric-loader-0.16.9-1.20.1', inheritsFrom: '1.20.1',
    libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.9' }],
  }))
  const vanilla = path.join(versions, '1.20.1')
  await fs.mkdir(vanilla, { recursive: true })
  await fs.writeFile(path.join(vanilla, '1.20.1.json'), JSON.stringify({ id: '1.20.1', mainClass: 'net.minecraft.client.main.Main' }))
  const merged = await scanRoot(root)
  assert.deepEqual(merged.map((item) => item.versionId), ['1.20.1-Fabric 0.16.9', '1.8.9', 'fabric-loader-0.16.9-1.20.1'])
  const child = merged.find((item) => item.versionId === 'fabric-loader-0.16.9-1.20.1')
  assert.equal(child.version, '1.20.1')
  assert.equal(child.loader, 'fabric')
  assert.equal(child.loaderVersion, '0.16.9')

  // Prism 风格：instances/<名称>/.minecraft
  const prism = path.join(folder, 'Prism', 'instances', 'PACK')
  await fs.mkdir(path.join(prism, '.minecraft', 'versions', '1.20.1'), { recursive: true })
  await fs.writeFile(path.join(prism, '.minecraft', 'options.txt'), '')
  await fs.writeFile(path.join(prism, '.minecraft', 'versions', '1.20.1', '1.20.1.json'), JSON.stringify({ id: '1.20.1' }))
  assert.deepEqual(await detectGameDir(path.join(folder, 'Prism', 'instances')), { kind: 'parent', roots: [path.join(prism, '.minecraft')] })

  // 启动器的元数据缓存长得像游戏目录，不能误认
  const meta = path.join(folder, 'Modrinth', 'meta')
  await fs.mkdir(path.join(meta, 'versions', '1.20.1'), { recursive: true })
  await fs.mkdir(path.join(meta, 'libraries'), { recursive: true })
  await fs.writeFile(path.join(meta, 'versions', '1.20.1', '1.20.1.json'), JSON.stringify({ id: '1.20.1' }))
  assert.equal(await detectGameDir(path.join(folder, 'Modrinth')), null)
})

test('game directory discovery only probes the defaults other launchers use', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-dir-hints-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const desktop = path.join(folder, 'Desktop')
  const list = knownGameDirCandidates({
    appData: path.join(folder, 'Roaming'),
    localAppData: path.join(folder, 'Local'),
    home: folder,
    desktop,
    downloads: path.join(folder, 'Downloads'),
    shortcuts: [path.join(desktop, 'Plain Craft Launcher 2.exe'), path.join(folder, 'PCL', 'PCL.exe')],
  })
  const paths = list.map((item) => item.path)
  for (const expected of [
    path.join(folder, 'Roaming', '.minecraft'),
    path.join(folder, 'Roaming', 'PrismLauncher', 'instances'),
    path.join(folder, 'Local', 'PrismLauncher', 'instances'),
    path.join(folder, 'Roaming', 'ModrinthApp', 'projects'),
    path.join(desktop, '.minecraft'),
    path.join(folder, 'PCL', '.minecraft'),
  ]) assert.ok(paths.includes(expected), `missing hint ${expected}`)
  const keys = paths.map((value) => value.toLowerCase())
  assert.equal(new Set(keys).size, keys.length)
  assert.ok(list.every((item) => item.label))
  assert.equal(await countVersions(path.join(folder, 'empty')), 0)
  await fs.mkdir(path.join(folder, 'real', 'versions', '1.20.1'), { recursive: true })
  await fs.mkdir(path.join(folder, 'real', 'versions', '.cache'), { recursive: true })
  assert.equal(await countVersions(path.join(folder, 'real')), 1)
})

test('an external directory is topped up without replacing files another launcher owns', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-verify-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const game = new Game(folder, () => ({ source: 'official', threads: 2 }), () => {}, () => {})
  const dirPath = path.join(folder, 'foreign')
  const profile = '1.20.1-Fabric 0.16.9'
  const versionDir = path.join(dirPath, 'versions', profile)
  const missingLibrary = path.join(dirPath, 'libraries', 'net', 'fabricmc', 'missing', '1', 'missing-1.jar')
  const keptLibrary = path.join(dirPath, 'libraries', 'net', 'fabricmc', 'kept', '1', 'kept-1.jar')
  const ownedJar = Buffer.from('merged jar owned by another launcher')
  const ownedLibrary = Buffer.from('kept!')
  const zipFile = path.join(folder, 'fixture.zip')
  await archive(zipFile, {}, { 'fabric.mod.json': '{"id":"missing"}' })
  const missingBytes = await fs.readFile(zipFile)
  await fs.mkdir(versionDir, { recursive: true })
  await fs.mkdir(path.dirname(keptLibrary), { recursive: true })
  await fs.writeFile(path.join(versionDir, profile + '.jar'), ownedJar)
  await fs.writeFile(keptLibrary, ownedLibrary)
  const library = (artifact, version, file, url) => ({
    name: `net.fabricmc:${artifact}:${version}`,
    download: { path: `net/fabricmc/${artifact}/${version}/${file}`, url,
      sha1: createHash('sha1').update(file === 'missing-1.jar' ? missingBytes : ownedLibrary).digest('hex'),
      size: file === 'missing-1.jar' ? missingBytes.length : ownedLibrary.length },
  })
  await fs.writeFile(path.join(versionDir, profile + '.json'), JSON.stringify({
    id: profile,
    mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
    arguments: { game: [], jvm: [] },
    downloads: { client: { url: 'https://example.test/client.jar', sha1: '0'.repeat(40), size: ownedJar.length } },
    libraries: [
      library('missing', '1', 'missing-1.jar', 'https://libraries.minecraft.net/net/fabricmc/missing/1/missing-1.jar'),
      library('kept', '1', 'kept-1.jar', 'https://libraries.minecraft.net/net/fabricmc/kept/1/kept-1.jar'),
    ],
  }))
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(String(url))
    return new Response(String(url).endsWith('missing-1.jar') ? missingBytes : Buffer.from('unexpected bytes'))
  })
  const job = { transfer: (label, run) => run(new AbortController().signal, () => {}), update: () => {} }
  const result = await game.verify({ id: 'ext-1', external: true, dirPath, profile, isolation: true }, job)
  assert.deepEqual(urls, ['https://libraries.minecraft.net/net/fabricmc/missing/1/missing-1.jar'])
  assert.deepEqual(result, { repaired: 1, kept: 2 })
  assert.deepEqual(await fs.readFile(missingLibrary), missingBytes)
  assert.deepEqual(await fs.readFile(keptLibrary), ownedLibrary)
  assert.deepEqual(await fs.readFile(path.join(versionDir, profile + '.jar')), ownedJar)
})

test('write probe reports real directory conditions and shared-root convention follows marker folders', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-probe-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  assert.deepEqual(await probeWritable(folder), { writable: true })
  assert.equal((await probeWritable(path.join(folder, 'missing'))).writable, false)
  const file = path.join(folder, 'file.txt')
  await fs.writeFile(file, 'x')
  assert.equal((await probeWritable(file)).writable, false)
  assert.equal(await rootUsesSharedData(folder), false)
  await fs.mkdir(path.join(folder, 'saves'))
  assert.equal(await rootUsesSharedData(folder), true)
})

test('moveDir relocates a staged folder and falls back to copy across devices', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-move-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const source = path.join(folder, 'stage')
  await fs.mkdir(path.join(source, 'mods'), { recursive: true })
  await fs.writeFile(path.join(source, 'mods', 'a.jar'), 'bytes')
  const destination = path.join(folder, 'versions', '1.20.1')
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await moveDir(source, destination)
  assert.equal(await fs.readFile(path.join(destination, 'mods', 'a.jar'), 'utf8'), 'bytes')
  assert.equal(await fs.stat(source).then(() => true, () => false), false)
  const exdev = Error('cross-device')
  exdev.code = 'EXDEV'
  const source2 = path.join(folder, 'stage2')
  await fs.mkdir(source2)
  await fs.writeFile(path.join(source2, 'b.txt'), 'copy path')
  const rename = t.mock.method(fs, 'rename', async () => { throw exdev })
  const destination2 = path.join(folder, 'elsewhere')
  await moveDir(source2, destination2)
  assert.equal(rename.mock.callCount(), 1)
  assert.equal(await fs.readFile(path.join(destination2, 'b.txt'), 'utf8'), 'copy path')
  assert.equal(await fs.stat(source2).then(() => true, () => false), false)
})

test('a modpack installed into an imported directory lands there and refuses same-name targets', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mc-pack-dir-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const input = path.join(root, 'pack.mrpack')
  await archive(input, {}, {
    'modrinth.index.json': JSON.stringify({ formatVersion: 1, game: 'minecraft', name: '导入包', versionId: '1',
      dependencies: { minecraft: '1.20.1' }, files: [] }),
    'overrides/mods/example.jar': 'mod bytes',
  })
  const game = new Game(root, () => ({ source: 'official', threads: 2 }), () => {}, () => {})
  game.install = async ({ version }) => ({ profile: version, versionType: 'release' })
  const dirPath = path.join(root, 'imported')
  const run = (instanceId) => {
    const queue = new Jobs(() => 2)
    const done = Promise.withResolvers()
    queue.onChange = () => {
      const view = queue.snapshot()[0]
      if (view.status === 'done') done.resolve(view)
      if (view.status === 'failed') done.resolve(view)
    }
    let instance
    queue.add('pack', (job) => importPack(game, input, job, (value) => { instance = value; return value.id },
      { dirPath, dirId: 'dir-1', instanceId }))
    return done.promise.then((view) => ({ view, instance }))
  }
  const ok = await run('pack-own-1')
  assert.equal(ok.view.status, 'done', ok.view.detail)
  assert.equal(ok.instance.isolation, true)
  assert.equal(await fs.readFile(path.join(dirPath, 'versions', '1.20.1', 'mods', 'example.jar'), 'utf8'), 'mod bytes')
  assert.equal(await fs.stat(path.join(root, 'instances', 'pack-own-1')).then(() => true, () => false), false)
  const shared = await run('pack-own-shared')
  assert.equal(shared.view.status, 'failed')
  assert.match(shared.view.detail, /同名版本文件夹/)
  assert.equal(await fs.readFile(path.join(dirPath, 'versions', '1.20.1', 'mods', 'example.jar'), 'utf8'), 'mod bytes')
  assert.equal(await fs.stat(path.join(root, 'instances', 'pack-own-shared')).then(() => true, () => false), false)
})
