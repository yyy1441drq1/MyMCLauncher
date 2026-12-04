const { parse } = require('node-html-parser')
const { atomicWrite, checked, httpsUrl, readJson } = require('./files')

const mojang = 'https://launchercontent.mojang.com'
const updatePage = 'https://www.minecraft.net/en-us/updates'
const feeds = {
  mojang: mojang + '/v2/news.json',
  java: mojang + '/v2/javaPatchNotes.json',
  modrinth: 'https://modrinth.com/news/feed/rss.xml',
}
const freshFor = 30 * 60 * 1000

function trustedUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = httpsUrl(new URL(value, base))
    return url.port ? null : url
  } catch {
    return null
  }
}

function newsArticleUrl(value) {
  const url = trustedUrl(value)
  if (!url) return ''
  if (['minecraft.net', 'www.minecraft.net'].includes(url.hostname) &&
      (/^\/(?:[a-z]{2}-[a-z]{2}\/)?article\/[\w-]+\/?$/i.test(url.pathname) ||
        url.href === updatePage)) {
    url.searchParams.delete('OCID')
    return url.href
  }
  if (url.hostname === 'modrinth.com' && /^\/news\/article\/[\w-]+\/?$/.test(url.pathname)) return url.href
  return ''
}

function newsImageUrl(value) {
  const url = trustedUrl(value, mojang)
  return url?.origin === mojang && url.pathname.startsWith('/v2/images/') ? url.href : ''
}

function patchPath(value) {
  return typeof value === 'string' && /^javaPatchNotes\/[\w-]+\.json$/.test(value) ? value : ''
}

function plainText(value, max = Infinity) {
  if (typeof value !== 'string') return ''
  const doc = parse(value.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1'))
  for (const node of doc.querySelectorAll('script, style')) node.remove()
  return doc.structuredText.trim().slice(0, max)
}

function rows(source, data) {
  if (source === 'modrinth') {
    const rss = parse(data, { lowerCaseTagName: true, voidTag: { tags: [] } })
    return rss.querySelectorAll('item').map((item) => {
      const field = (tag) => item.querySelector(tag)?.innerHTML
      return { title: field('title'), summary: field('description'), date: field('pubdate'), link: plainText(field('link')) }
    })
  }
  const entries = JSON.parse(data).entries
  if (!Array.isArray(entries)) return []
  if (source === 'mojang') {
    return entries.filter((item) => Array.isArray(item.newsType) &&
      item.newsType.some((tag) => typeof tag === 'string' && tag.toLowerCase() === 'java'))
      .map((item) => ({
        title: item.title, summary: item.text, date: item.date, link: item.readMoreLink,
        image: item.newsPageImage?.url || item.playPageImage?.url,
      }))
  }
  return entries.map((item) => ({
    title: item.title, summary: item.shortText, date: item.date, link: updatePage,
    image: item.image?.url, patch: patchPath(item.contentPath), version: item.version,
    type: item.type === 'release' ? 'release' : /-pre-?\d/i.test(item.version) ? 'preview'
      : /-rc-?\d/i.test(item.version) ? 'candidate' : 'snapshot',
  }))
}

function parseFeed(source, raw) {
  const items = new Map()
  for (const row of rows(source, raw)) {
    const title = plainText(row.title, 200)
    const link = newsArticleUrl(row.link)
    const time = Date.parse(row.date)
    const id = source === 'java' ? row.version : link
    if (!title || !link || !Number.isFinite(time) || typeof id !== 'string' || !id) continue
    if (items.has(id)) continue
    items.set(id, {
      id, source, title, time, link,
      summary: plainText(row.summary, 440),
      image: newsImageUrl(row.image),
      ...(source === 'java' ? { type: row.type, patch: row.patch } : {}),
    })
  }
  return [...items.values()].sort((a, b) => b.time - a.time).slice(0, 30)
}

async function fetchText(url, fetcher) {
  const options = { timeout: 6000, redirect: 'error' }
  const response = await fetcher(url, options).catch((error) => {
    if (error.code !== 'DOWNLOAD_CONNECTION') throw error
    return fetcher(url, options)
  })
  const maxSize = 2 * 1024 * 1024
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxSize) throw Error('新闻内容超出大小限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function createNewsCache(cacheFile, fetcher = checked) {
  const sources = Object.keys(feeds)
  const initial = readJson(cacheFile).then((raw) =>
    raw?.version === 1 && raw.sources && typeof raw.sources === 'object' ? raw.sources : {}).catch(() => ({}))
  let saved
  let unavailable = []
  let pending

  function snapshot() {
    return {
      items: sources.flatMap((key) => saved[key]?.items ?? []).sort((a, b) => b.time - a.time),
      unavailable,
    }
  }

  async function get() {
    saved ??= await initial
    return snapshot()
  }

  async function refresh(force = false) {
    if (pending) return pending
    pending = (async () => {
      await get()
      const stale = sources.filter((key) => force || Date.now() - (saved[key]?.time ?? 0) >= freshFor)
      if (!stale.length) return snapshot()
      const results = await Promise.allSettled(stale.map(async (source) => {
        const items = parseFeed(source, await fetchText(feeds[source], fetcher))
        if (!items.length) throw Error('新闻源没有可显示的内容')
        saved[source] = { items, time: Date.now() }
      }))
      const attempted = new Set(stale)
      unavailable = unavailable.filter((key) => !attempted.has(key))
      for (const [index, result] of results.entries()) {
        if (result.status === 'rejected') unavailable.push(stale[index])
      }
      if (results.some((result) => result.status === 'fulfilled')) {
        await atomicWrite(cacheFile, JSON.stringify({ version: 1, sources: saved })).catch(() => {})
      }
      return snapshot()
    })().finally(() => { pending = undefined })
    return pending
  }

  async function patchNotes(id) {
    await get()
    const row = saved.java?.items?.find((item) => item.id === id)
    const file = patchPath(row?.patch)
    if (!file) return ''
    const body = JSON.parse(await fetchText(mojang + '/v2/' + file, fetcher))
    return plainText(body.body ?? body.text)
  }

  return { get, refresh, patchNotes }
}

module.exports = { createNewsCache, newsArticleUrl, newsImageUrl, parseFeed }
