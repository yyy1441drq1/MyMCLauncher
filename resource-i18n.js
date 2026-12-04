const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

const mirror = 'https://mod.mcimirror.top'
const translateTimeoutMs = 2500
const maxTranslateCache = 4000
const translateCache = new Map()

const cjkPattern = /[\u3400-\u9fff\uf900-\ufaff]/
const stopWords = new Set(['the', 'of', 'mod', 'mods', 'and', 'for', 'with', 'in', 'on', 'to', 'by', 'from', 'minecraft', 'mc', 'edition', 'reborn', 'reforged', 'fabric', 'forge', 'neoforge', 'quilt'])

// Curated category filter options for each resource tab:
// id -> { label, modrinth (slug), curseforge (categoryId) }
const categoryFilters = {
  mod: [
    { id: 'technology', label: '科技', modrinth: 'technology', curseforge: 412 },
    { id: 'magic', label: '魔法', modrinth: 'magic', curseforge: 419 },
    { id: 'adventure', label: '冒险', modrinth: 'adventure', curseforge: 422 },
    { id: 'optimization', label: '性能优化', modrinth: 'optimization', curseforge: 6814 },
    { id: 'utility', label: '实用', modrinth: 'utility', curseforge: 5191 },
    { id: 'worldgen', label: '世界元素', modrinth: 'worldgen', curseforge: 406 },
    { id: 'decoration', label: '装饰', modrinth: 'decoration', curseforge: 424 },
    { id: 'equipment', label: '装备', modrinth: 'equipment', curseforge: 434 },
    { id: 'mobs', label: '生物', modrinth: 'mobs', curseforge: 411 },
    { id: 'food', label: '食物', modrinth: 'food', curseforge: 436 },
    { id: 'storage', label: '仓储', modrinth: 'storage', curseforge: 420 },
    { id: 'transportation', label: '运输', modrinth: 'transportation', curseforge: 414 },
    { id: 'game-mechanics', label: '机制', modrinth: 'game-mechanics', curseforge: 4773 },
    { id: 'library', label: '前置库', modrinth: 'library', curseforge: 421 },
    { id: 'social', label: '服务器', modrinth: 'social', curseforge: 435 },
  ],
  modpack: [
    { id: 'adventure', label: '冒险', modrinth: 'adventure', curseforge: 4475 },
    { id: 'technology', label: '科技', modrinth: 'technology', curseforge: 4472 },
    { id: 'magic', label: '魔法', modrinth: 'magic', curseforge: 4473 },
    { id: 'quests', label: '任务', modrinth: 'quests', curseforge: 4478 },
    { id: 'challenging', label: '硬核', modrinth: 'challenging', curseforge: 4479 },
    { id: 'combat', label: '战斗', modrinth: 'combat', curseforge: 4483 },
    { id: 'multiplayer', label: '多人', modrinth: 'multiplayer', curseforge: 4484 },
    { id: 'lightweight', label: '轻量', modrinth: 'lightweight', curseforge: 4481 },
    { id: 'optimization', label: '性能优化', modrinth: 'optimization', curseforge: 5128 },
    { id: 'kitchen-sink', label: '水槽包', modrinth: 'kitchen-sink', curseforge: 4482 },
  ],
  resourcepack: [
    { id: 'vanilla-like', label: '原版风', modrinth: 'vanilla-like', curseforge: 403 },
    { id: 'realistic', label: '写实风', modrinth: 'realistic', curseforge: 400 },
    { id: 'simplistic', label: '简洁风', modrinth: 'simplistic', curseforge: 393 },
    { id: 'tweaks', label: '改良', modrinth: 'tweaks', curseforge: 404 },
    { id: 'modded', label: '兼容 Mod', modrinth: 'modded', curseforge: 4465 },
    { id: '16x', label: '16x', modrinth: '16x', curseforge: 393 },
    { id: '32x', label: '32x', modrinth: '32x', curseforge: 394 },
    { id: '64x', label: '64x', modrinth: '64x', curseforge: 395 },
    { id: '128x', label: '128x', modrinth: '128x', curseforge: 396 },
    { id: '256x', label: '256x', modrinth: '256x', curseforge: 397 },
    { id: '512x+', label: '超高清', modrinth: '512x+', curseforge: 398 },
    { id: 'fonts', label: '含字体', modrinth: 'fonts', curseforge: 5244 },
    { id: 'gui', label: '含界面', modrinth: 'gui', curseforge: null },
    { id: 'audio', label: '含音效', modrinth: 'audio', curseforge: null },
  ],
  shader: [
    { id: 'realistic', label: '写实风', modrinth: 'realistic', curseforge: 6553 },
    { id: 'fantasy', label: '幻想风', modrinth: 'fantasy', curseforge: 6554 },
    { id: 'vanilla-like', label: '原版风', modrinth: 'vanilla-like', curseforge: 6555 },
    { id: 'semi-realistic', label: '半写实', modrinth: 'semi-realistic', curseforge: 6553 },
    { id: 'cartoon', label: '卡通风', modrinth: 'cartoon', curseforge: 6554 },
    { id: 'colored-lighting', label: '彩色光照', modrinth: 'colored-lighting', curseforge: null },
    { id: 'path-tracing', label: '光追', modrinth: 'path-tracing', curseforge: null },
    { id: 'pbr', label: 'PBR 材质', modrinth: 'pbr', curseforge: null },
  ],
  datapack: [
    { id: 'adventure', label: '冒险', modrinth: 'adventure', curseforge: 6948 },
    { id: 'technology', label: '科技', modrinth: 'technology', curseforge: 6951 },
    { id: 'magic', label: '魔法', modrinth: 'magic', curseforge: 6952 },
    { id: 'worldgen', label: '世界元素', modrinth: 'worldgen', curseforge: 6949 },
    { id: 'utility', label: '实用', modrinth: 'utility', curseforge: 6953 },
    { id: 'library', label: '前置库', modrinth: 'library', curseforge: 6950 },
    { id: 'food', label: '食物', modrinth: 'food', curseforge: null },
    { id: 'mobs', label: '生物', modrinth: 'mobs', curseforge: null },
  ],
}

// CurseForge numeric categoryId -> Chinese tag (empty string = hide noisy meta tag)
const curseCategoryById = {
  // Mod (classId 6)
  406: '世界元素',
  407: '生物群系',
  408: '矿物/资源',
  409: '天然结构',
  410: '维度',
  411: '生物',
  412: '科技',
  413: '加工',
  414: '运输',
  415: '物流',
  416: '农业',
  417: '能源',
  418: '基因',
  419: '魔法',
  420: '仓储',
  421: '前置库',
  422: '冒险',
  423: '信息显示',
  424: '装饰',
  425: '', // Miscellaneous
  426: '附属',
  427: '热力附属',
  428: '匠魂附属',
  429: '工业附属',
  430: '神秘附属',
  432: '建筑附属',
  433: '林业附属',
  434: '装备',
  435: '服务器',
  436: '食物',
  4485: '血魔法附属',
  4545: '应用能源附属',
  4558: '红石',
  4671: '', // Twitch Integration
  4773: '魔改',
  4843: '自动化',
  4906: '', // MCreator
  5191: '实用',
  5232: '星系附属',
  5299: '教育',
  5314: 'KubeJS',
  6145: '空岛',
  6484: '机械动力附属',
  6814: '性能优化',
  6821: '漏洞修复',
  6954: '动态联合附属',
  7669: '暮色森林附属',
  8937: '', // ModJam
  9026: '创造',
  9049: '精致存储附属',
  10754: '农夫乐事附属',
  10775: '恐怖',
  // Modpack (classId 4471)
  4472: '科技',
  4473: '魔法',
  4474: '科幻',
  4475: '冒险',
  4476: '探索',
  4477: '小游戏',
  4478: '任务',
  4479: '硬核',
  4480: '地图向',
  4481: '轻量',
  4482: '大型',
  4483: '战斗',
  4484: '多人',
  4487: 'FTB',
  4736: '空岛',
  5128: '原版改良',
  7418: '恐怖',
  9243: '专家',
  10683: 'RLCraft',
  // Resource Pack (classId 12)
  393: '16x',
  394: '32x',
  395: '64x',
  396: '128x',
  397: '256x',
  398: '超高清',
  399: '蒸汽朋克',
  400: '写实风',
  401: '现代风',
  402: '中世纪',
  403: '原版风',
  404: '动态效果',
  405: '', // Miscellaneous
  4465: '兼容 Mod',
  5193: '', // Data Packs marker
  5244: '含字体',
  8939: '', // ModJam
  // Shader (classId 6552)
  6553: '写实风',
  6554: '幻想风',
  6555: '原版风',
  // Datapack (classId 6945)
  6946: '兼容 Mod',
  6947: '', // Miscellaneous
  6948: '冒险',
  6949: '幻想',
  6950: '前置库',
  6951: '科技',
  6952: '魔法',
  6953: '实用',
  8938: '', // ModJam
}

// Modrinth category slugs (and fallback lowercase names) -> Chinese tag
const modrinthCategoryNames = {
  // Common / Mod / Datapack
  adventure: '冒险',
  cursed: '恶搞',
  decoration: '装饰',
  economy: '经济',
  equipment: '装备',
  food: '食物',
  'game-mechanics': '机制',
  library: '前置库',
  magic: '魔法',
  management: '管理',
  minigame: '小游戏',
  mobs: '生物',
  optimization: '性能优化',
  social: '服务器',
  storage: '仓储',
  technology: '科技',
  transportation: '运输',
  utility: '实用',
  worldgen: '世界元素',
  // Modpack
  challenging: '硬核',
  combat: '战斗',
  'kitchen-sink': '水槽包',
  kitchen_sink: '水槽包',
  lightweight: '轻量',
  multiplayer: '多人',
  quests: '任务',
  // Resource Pack
  '8x-': '极简',
  '16x': '16x',
  '32x': '32x',
  '48x': '48x',
  '64x': '64x',
  '128x': '128x',
  '256x': '256x',
  '512x+': '超高清',
  audio: '含音效',
  blocks: '方块',
  entities: '实体',
  environment: '环境',
  fonts: '含字体',
  gui: '含界面',
  items: '物品',
  locale: '含语言',
  modded: '兼容 Mod',
  models: '含模型',
  realistic: '写实风',
  simplistic: '简洁风',
  themed: '主题风',
  tweaks: '改良',
  'vanilla-like': '原版风',
  'core-shaders': '着色器',
  // Shader
  atmosphere: '大气散射',
  bloom: '泛光',
  cartoon: '卡通风',
  'colored-lighting': '彩色光照',
  fantasy: '幻想风',
  foliage: '树叶晃动',
  'path-tracing': '光追',
  pbr: 'PBR 材质',
  reflections: '反射',
  shadows: '阴影',
  'semi-realistic': '半写实',
  // Shader performance tiers (kept concise; lower priority than visual style)
  potato: '极低配',
  low: '低配',
  medium: '中配',
  high: '高配',
  screenshot: '截图级',
  // CurseForge string fallbacks
  'map and information': '信息显示',
  'armor, tools, and weapons': '装备',
  'adventure and rpg': '冒险',
  'utility & qol': '实用',
  'api and library': '前置库',
  'server utility': '服务器',
  'world gen': '世界元素',
  'player transport': '运输',
  'energy, fluid, and item transport': '物流',
  'ores and resources': '矿物/资源',
  'photo realistic': '写实风',
  'small / light': '轻量',
  'extra large': '大型',
  'combat / pvp': '战斗',
  'vanilla+': '原版改良',
  'mod support': '兼容 Mod',
  'font packs': '含字体',
  '512x and higher': '超高清',
  traditional: '原版风',
  modern: '现代风',
  medieval: '中世纪',
  steampunk: '蒸汽朋克',
  animated: '动态效果',
  cosmetic: '装饰',
  performance: '性能优化',
  automation: '自动化',
  redstone: '红石',
  energy: '能源',
  farming: '农业',
  biomes: '生物群系',
  dimensions: '维度',
  structures: '天然结构',
  exploration: '探索',
  hardcore: '硬核',
  skyblock: '空岛',
  horror: '恐怖',
  'sci-fi': '科幻',
  vanilla: '原版风',
  miscellaneous: '',
}

const loaderTagSlugs = new Set([
  'fabric', 'forge', 'neoforge', 'quilt', 'liteloader', 'rift', 'modloader',
  'optifine', 'iris', 'canvas', 'minecraft', 'datapack', 'bukkit', 'spigot', 'paper', 'purpur', 'sponge', 'folia', 'bungeecord', 'velocity', 'waterfall',
])

const shaderTierSlugs = new Set(['potato', 'low', 'medium', 'high', 'screenshot'])
const shaderStyleSlugs = new Set(['realistic', 'semi-realistic', 'fantasy', 'vanilla-like', 'cartoon', 'path-tracing', 'colored-lighting', 'pbr'])
const rpResolutionSlugs = new Set(['8x-', '16x', '32x', '48x', '64x', '128x', '256x', '512x+'])

// Popular shader & resourcepack Chinese alias dictionary (not covered by mod/modpack CSV)
const extraChineseAliases = {
  shader: [
    { cn: ['互补光影', '互补', '重塑', '未绑定'], en: 'Complementary' },
    { cn: ['BSL光影', 'BSL'], en: 'BSL' },
    { cn: ['光子光影', '光子'], en: 'Photon' },
    { cn: ['光影', '写实光影'], en: 'Realistic' },
    { cn: ['极乐光影', '极乐'], en: 'Bliss' },
    { cn: ['迭代光影', '迭代'], en: 'Iteration' },
    { cn: ['香草光影', '原版光影', '微光'], en: 'Vanilla' },
    { cn: ['卡通光影', '卡通'], en: 'Cartoon' },
    { cn: ['低配光影', '低配', '土豆'], en: 'MakeUp Ultra Fast' },
    { cn: ['光追', '光线追踪', '路径追踪'], en: 'Path Tracing' },
    { cn: ['水反', '反射'], en: 'Reflections' },
    { cn: ['星光', '星空'], en: 'AstraLex' },
    { cn: ['虚幻', '幻梦'], en: 'Solas' },
    { cn: ['怀旧光影', '怀旧'], en: 'Nostalgia' },
    { cn: ['超快光影', '化妆'], en: 'MakeUp' },
    { cn: ['柔软体素', '体素'], en: 'Soft Voxels' },
    { cn: ['微型光影', '迷你光影'], en: 'Miniature' },
    { cn: ['幻影光影', '幻影'], en: 'Insanity' },
  ],
  resourcepack: [
    { cn: ['清新动画', '鲜活动画', '生物动画'], en: 'Fresh Animations' },
    { cn: ['忠实', '高清原版', '原版高清'], en: 'Faithful' },
    { cn: ['裸骨', '宣传片材质', '官方预告片'], en: 'Bare Bones' },
    { cn: ['方格', '方块纹理'], en: 'Stay True' },
    { cn: ['真实', '写实', '逼真'], en: 'Realistic' },
    { cn: ['连接纹理', '玻璃连接', '无缝玻璃'], en: 'Connected' },
    { cn: ['暗黑界面', '深色界面', '深色UI'], en: 'Dark Mode' },
    { cn: ['低火', '低火焰'], en: 'Low Fire' },
    { cn: ['短剑', 'PVP材质'], en: 'PvP' },
    { cn: ['3D物品', '3D方块', '立体'], en: '3D' },
    { cn: ['发光矿石', '矿石发光'], en: 'Glowing Ores' },
    { cn: ['高清字体', '中文字体', '字体'], en: 'Font' },
    { cn: ['原版改良', '原版优化', '保持真实'], en: 'Vanilla Tweaks' },
    { cn: ['中世纪', '复古'], en: 'Medieval' },
    { cn: ['现代', '现代建筑'], en: 'Modern' },
    { cn: ['简洁', '极简', '塑料'], en: 'Simplistic' },
    { cn: ['汉化', '中文语言', '语言包'], en: 'Chinese' },
    { cn: ['音乐', '音效'], en: 'Sound' },
  ],
}

function unescapeField(value) {
  return value ? value.replaceAll('\\c', ',').trim() : ''
}

function normalizeLookupKey(value) {
  return String(value || '').replace(/[™®©]/g, '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function splitAliases(text) {
  if (!text) return []
  return text.split('/').map((item) => item.trim()).filter(Boolean)
}

function loadDataset(gzFilename, isModpack) {
  const fullPath = path.join(__dirname, 'data', gzFilename)
  const byCfSlug = new Map()
  const byMrSlug = new Map()
  const byEnNorm = new Map()
  const entries = []

  if (!fs.existsSync(fullPath)) {
    return { byCfSlug, byMrSlug, byEnNorm, entries }
  }

  const raw = zlib.gunzipSync(fs.readFileSync(fullPath)).toString('utf8')
  const lines = raw.split(/\r?\n/)

  for (const line of lines) {
    if (!line || line[0] === '#') continue
    const cols = line.split(',')
    if (cols.length < 6) continue

    const wikiId = Number(cols[0]) || 0
    const cfSlug = unescapeField(cols[1]).toLowerCase()
    const mrSlug = unescapeField(cols[2]).toLowerCase()
    const cnRaw = unescapeField(cols[3])
    const enName = unescapeField(cols[4])
    const abbr = unescapeField(cols[5])

    // Skip rows with no Chinese name (unless they have a wikiId + slug for MC百科 link)
    const hasCn = cjkPattern.test(cnRaw)
    const cnName = hasCn ? cnRaw : ''
    if (!cnName && !wikiId) continue

    const entry = {
      wikiId,
      isModpack,
      cfSlug,
      mrSlug,
      cnName,
      cnPrimary: cnName ? splitAliases(cnName)[0] : '',
      cnAliases: cnName ? splitAliases(cnName).map((s) => s.toLowerCase()) : [],
      enName,
      abbr,
      abbrLower: abbr.toLowerCase(),
    }
    entries.push(entry)

    if (cfSlug && (!byCfSlug.has(cfSlug) || (cnName && !byCfSlug.get(cfSlug).cnName))) {
      byCfSlug.set(cfSlug, entry)
    }
    if (mrSlug && (!byMrSlug.has(mrSlug) || (cnName && !byMrSlug.get(mrSlug).cnName))) {
      byMrSlug.set(mrSlug, entry)
    }
    if (enName && cnName) {
      const enKey = normalizeLookupKey(enName)
      if (enKey.length >= 4) {
        // Only keep unambiguous exact English title fallback
        if (!byEnNorm.has(enKey)) byEnNorm.set(enKey, entry)
        else if (byEnNorm.get(enKey) !== null) byEnNorm.set(enKey, null)
      }
    }
  }

  return { byCfSlug, byMrSlug, byEnNorm, entries }
}

let cachedModDb = null
let cachedPackDb = null

function getDataset(type) {
  if (type === 'modpack') {
    if (!cachedPackDb) cachedPackDb = loadDataset('modpack.csv.gz', true)
    return cachedPackDb
  }
  if (type === 'mod' || type === 'datapack') {
    if (!cachedModDb) cachedModDb = loadDataset('mod.csv.gz', false)
    return cachedModDb
  }
  return null
}

function lookupProjectEntry(type, platform, slug, rawTitle) {
  const db = getDataset(type)
  if (!db) return null
  const cleanSlug = String(slug || '').trim().toLowerCase()
  if (cleanSlug) {
    const primary = platform === 'curseforge' ? db.byCfSlug.get(cleanSlug) : db.byMrSlug.get(cleanSlug)
    if (primary) return primary
    const secondary = platform === 'curseforge' ? db.byMrSlug.get(cleanSlug) : db.byCfSlug.get(cleanSlug)
    if (secondary) return secondary
  }
  const titleKey = normalizeLookupKey(rawTitle)
  if (titleKey.length >= 4) {
    const byTitle = db.byEnNorm.get(titleKey)
    if (byTitle) return byTitle
  }
  return null
}

function wikiUrlFor(entry) {
  if (!entry || !entry.wikiId) return ''
  return entry.isModpack
    ? `https://www.mcmod.cn/modpack/${entry.wikiId}.html`
    : `https://www.mcmod.cn/class/${entry.wikiId}.html`
}

// Layer 1: Normalize & localize tags for both Modrinth and CurseForge
function normalizeCurseTags(categories, type) {
  if (!Array.isArray(categories)) return []
  const seen = new Set()
  const out = []
  for (const cat of categories) {
    if (!cat || cat.isClass) continue
    let label = ''
    if (Object.hasOwn(curseCategoryById, cat.id)) {
      label = curseCategoryById[cat.id]
    } else if (cat.name) {
      const lower = String(cat.name).trim().toLowerCase()
      if (loaderTagSlugs.has(lower)) continue
      label = Object.hasOwn(modrinthCategoryNames, lower) ? modrinthCategoryNames[lower] : ''
    }
    if (!label || seen.has(label)) continue
    seen.add(label)
    out.push(label)
    if (out.length >= 3) break
  }
  return out
}

function normalizeModrinthTags(categories, type) {
  if (!Array.isArray(categories)) return []
  const cleaned = categories
    .map((raw) => String(raw || '').trim().toLowerCase())
    .filter((slug) => slug && !loaderTagSlugs.has(slug))

  // Prioritize the most informative tags per resource type (similar to PCL2's tag curation)
  const priority = (slug) => {
    if (type === 'shader') {
      if (shaderStyleSlugs.has(slug)) return 0
      if (!shaderTierSlugs.has(slug)) return 1
      return 2
    }
    if (type === 'resourcepack') {
      if (rpResolutionSlugs.has(slug)) return 0
      if (['vanilla-like', 'realistic', 'simplistic', 'tweaks', 'themed', 'modded'].includes(slug)) return 1
      return 2
    }
    return 0
  }

  const ordered = [...cleaned].sort((a, b) => priority(a) - priority(b))
  const seen = new Set()
  const out = []
  for (const slug of ordered) {
    // On resourcepacks, skip redundant 'decoration'/'mobs'/'equipment' if style/resolution tags already exist
    if (type === 'resourcepack' && out.length >= 2 && ['decoration', 'mobs', 'equipment', 'blocks', 'items'].includes(slug)) continue
    // On shaders, skip performance tier tags once we already have 2 visual tags
    if (type === 'shader' && out.length >= 2 && shaderTierSlugs.has(slug)) continue
    const label = Object.hasOwn(modrinthCategoryNames, slug) ? modrinthCategoryNames[slug] : ''
    if (!label || seen.has(label)) continue
    seen.add(label)
    out.push(label)
    if (out.length >= 3) break
  }
  return out
}

function resolveCategoryFilter(type, categoryId, platform) {
  if (!categoryId) return null
  const list = categoryFilters[type]
  if (!list) return null
  const item = list.find((row) => row.id === categoryId)
  if (!item) return null
  return platform === 'curseforge' ? item.curseforge : item.modrinth
}

// Layer 3: Chinese search keyword expansion (inspired by PCL2's weighted English keyword extraction)
function isChineseQuery(query) {
  return cjkPattern.test(String(query || ''))
}

function scoreChineseEntry(entry, rawLower, tokens) {
  let score = 0
  for (const alias of entry.cnAliases) {
    if (alias === rawLower) {
      score = Math.max(score, 100000)
      break
    }
    if (alias.startsWith(rawLower)) score = Math.max(score, 600 + rawLower.length * 10 - alias.length)
    else if (alias.includes(rawLower)) score = Math.max(score, 260 + rawLower.length * 8 - alias.length * 0.5)
    else if (rawLower.includes(alias) && alias.length >= 2) score = Math.max(score, 180 + alias.length * 12)
  }

  if (score === 0 && entry.abbrLower && entry.abbrLower === rawLower) {
    score = 90000
  }

  // Multi-token match (e.g. "机械 动力" or "暮色 森林")
  if (score === 0 && tokens.length > 1 && entry.cnName) {
    const cnLower = entry.cnName.toLowerCase()
    const matched = tokens.filter((t) => cnLower.includes(t))
    if (matched.length === tokens.length) score = 200 + matched.join('').length * 6
    else if (matched.length > 0 && matched.join('').length >= 2) score = 50 * (matched.length / tokens.length)
  }

  // Subsequence fuzzy match for short Chinese queries (e.g. "植魔" -> "植物魔法")
  if (score === 0 && rawLower.length >= 2 && rawLower.length <= 6 && entry.cnName) {
    for (const alias of entry.cnAliases) {
      let pos = 0
      let ok = true
      for (const ch of rawLower) {
        const next = alias.indexOf(ch, pos)
        if (next < 0) {
          ok = false
          break
        }
        pos = next + 1
      }
      if (ok) {
        score = Math.max(score, 90 - Math.min(40, alias.length * 2))
      }
    }
  }

  return score
}

function extractEnglishWords(entry) {
  const raw = [
    entry.enName,
    entry.cfSlug ? entry.cfSlug.replaceAll('-', ' ') : '',
    entry.mrSlug ? entry.mrSlug.replaceAll('-', ' ') : '',
  ].join(' ')
  const words = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !stopWords.has(w) && !/^\d+$/.test(w))
  return [...new Set(words)]
}

function expandChineseQuery(type, query, platform) {
  const trimmed = String(query || '').trim()
  if (!trimmed || !isChineseQuery(trimmed)) return { query: trimmed, translated: false, matchedEntries: [] }

  const rawLower = trimmed.toLowerCase()

  // Shaders & Resource Packs: use curated alias table
  if (type === 'shader' || type === 'resourcepack') {
    const list = extraChineseAliases[type] || []
    for (const item of list) {
      if (item.cn.some((alias) => {
        const al = alias.toLowerCase()
        return al === rawLower || rawLower.includes(al) || al.includes(rawLower)
      })) {
        return { query: item.en, translated: true, matchedEntries: [] }
      }
    }
    return { query: trimmed, translated: false, matchedEntries: [] }
  }

  const db = getDataset(type)
  if (!db || !db.entries.length) return { query: trimmed, translated: false, matchedEntries: [] }

  const tokens = rawLower.split(/\s+/).filter(Boolean)
  const scored = []
  for (const entry of db.entries) {
    const score = scoreChineseEntry(entry, rawLower, tokens)
    if (score > 0) scored.push({ entry, score })
  }

  if (!scored.length) return { query: trimmed, translated: false, matchedEntries: [] }
  scored.sort((a, b) => b.score - a.score)
  const top = scored.slice(0, 30)

  // Prefer the exact match's clean English name or slug when there is an exact hit
  const exactHits = top.filter((item) => item.score >= 90000)
  if (exactHits.length) {
    const best =
      exactHits.find((item) => item.entry.cfSlug && item.entry.mrSlug) ||
      exactHits.find((item) => (platform === 'curseforge' ? item.entry.cfSlug : item.entry.mrSlug)) ||
      exactHits[0]
    const enPhrase = best.entry.enName || (best.entry.cfSlug || best.entry.mrSlug).replaceAll('-', ' ')
    if (enPhrase) {
      return { query: enPhrase.trim(), translated: true, matchedEntries: exactHits.map((x) => x.entry) }
    }
  }

  // Weighted word extraction: keep only dominant English words so neither Modrinth nor CurseForge gets diluted by addon noise
  const wordWeights = new Map()
  for (const { entry, score } of top) {
    for (const word of extractEnglishWords(entry)) {
      wordWeights.set(word, (wordWeights.get(word) || 0) + score)
    }
  }
  const rankedWords = [...wordWeights.entries()].sort((a, b) => b[1] - a[1])
  if (rankedWords.length) {
    const peak = rankedWords[0][1]
    const dominant = rankedWords.filter(([, weight]) => weight >= peak * 0.45).map(([w]) => w)
    const chosen = (dominant.length ? dominant : [rankedWords[0][0]]).slice(0, platform === 'curseforge' ? 2 : 3).join(' ')
    return { query: chosen || trimmed, translated: Boolean(chosen), matchedEntries: top.map((x) => x.entry) }
  }

  const fallbackEntry = top.find((item) => item.entry.enName) || top[0]
  const fallbackPhrase = fallbackEntry.entry.enName || (fallbackEntry.entry.cfSlug || fallbackEntry.entry.mrSlug).replaceAll('-', ' ')
  return { query: fallbackPhrase || trimmed, translated: Boolean(fallbackPhrase), matchedEntries: top.map((x) => x.entry) }
}

// Local relevance re-ranking after Chinese search (similar to PCL2's score = similarity + log10(downloads) + wiki bonus)
function rankChineseResults(results, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase()
  if (!q || !isChineseQuery(q) || results.length <= 1) return results

  const scoreItem = (project) => {
    const title = String(project.title || '').toLowerCase()
    const rawTitle = String(project.rawTitle || '').toLowerCase()
    const desc = String(project.description || '').toLowerCase()
    const aliases = splitAliases(title)

    let sim = 0
    if (aliases.some((a) => a === q)) sim = 10
    else if (aliases.some((a) => a.startsWith(q))) sim = 4
    else if (title.includes(q)) sim = 2.2
    else if (rawTitle.includes(q)) sim = 1.6
    else if (desc.includes(q)) sim = 0.8
    else {
      // Partial character overlap in Chinese title
      const chars = [...q].filter((c) => cjkPattern.test(c))
      if (chars.length) {
        const hit = chars.filter((c) => title.includes(c)).length
        sim = (hit / chars.length) * 0.9
      }
    }

    const dlWeight = Math.log10(Math.max(1, Number(project.downloads) || 1)) / 9
    const wikiBonus = project.wikiUrl ? 0.25 : 0
    return sim + dlWeight + wikiBonus
  }

  return [...results].sort((a, b) => scoreItem(b) - scoreItem(a))
}

// Layer 2: Batch description translation via MCIM (fail-silent + LRU cache)
function rememberTranslation(key, text) {
  translateCache.delete(key)
  translateCache.set(key, text)
  if (translateCache.size > maxTranslateCache) {
    translateCache.delete(translateCache.keys().next().value)
  }
}

async function fetchMcimTranslations(platform, ids, signal) {
  if (!ids.length) return new Map()
  const result = new Map()
  const missing = []

  for (const id of ids) {
    const cacheKey = `${platform}:${id}`
    if (translateCache.has(cacheKey)) {
      const cached = translateCache.get(cacheKey)
      if (cached) result.set(String(id), cached)
    } else {
      missing.push(id)
    }
  }

  if (!missing.length) return result

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), translateTimeoutMs)
  const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal

  try {
    const endpoint = platform === 'curseforge' ? '/translate/curseforge' : '/translate/modrinth'
    const payload = platform === 'curseforge'
      ? { modids: missing.map((id) => Number(id)).filter((n) => Number.isSafeInteger(n) && n > 0) }
      : { project_ids: missing.map((id) => String(id)) }
    if ((platform === 'curseforge' && !payload.modids.length) || (platform !== 'curseforge' && !payload.project_ids.length)) {
      return result
    }

    const response = await fetch(mirror + endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: combined,
    })

    if (!response.ok) return result
    const rows = await response.json()
    if (!Array.isArray(rows)) return result

    const returned = new Set()
    for (const row of rows) {
      const id = String(platform === 'curseforge' ? row?.modid : row?.project_id || '')
      const translated = typeof row?.translated === 'string' ? row.translated.trim() : ''
      if (!id) continue
      returned.add(id)
      rememberTranslation(`${platform}:${id}`, translated)
      if (translated) result.set(id, translated)
    }
    // Remember misses as empty string to avoid repeatedly querying un-translated IDs
    for (const id of missing) {
      const sid = String(id)
      if (!returned.has(sid)) rememberTranslation(`${platform}:${sid}`, '')
    }
  } catch {
    // Translation is strictly best-effort; never fail resource search
  } finally {
    clearTimeout(timer)
  }

  return result
}

// Enrich a page of search results with all 3 localization layers
async function localizeProjects(results, { type, platform, rawQuery = '', signal } = {}) {
  if (!Array.isArray(results) || !results.length) return []

  const translations = await fetchMcimTranslations(
    platform,
    results.map((item) => item.id),
    signal,
  )

  const enriched = results.map((project) => {
    const rawTitle = String(project.title || '')
    const rawDescription = String(project.description || '')
    const entry = lookupProjectEntry(type, platform, project.slug, rawTitle)

    const cnTitle = entry?.cnPrimary || ''
    const title = cnTitle || rawTitle
    const wikiUrl = wikiUrlFor(entry)
    const translatedDesc = translations.get(String(project.id)) || ''
    // Use translated description only if original isn't already Chinese
    const description = translatedDesc && !cjkPattern.test(rawDescription) ? translatedDesc : rawDescription

    return {
      ...project,
      title,
      rawTitle: cnTitle && cnTitle !== rawTitle ? rawTitle : undefined,
      abbr: entry?.abbr || undefined,
      wikiUrl: wikiUrl || undefined,
      description,
      rawDescription: description !== rawDescription ? rawDescription : undefined,
    }
  })

  return rawQuery ? rankChineseResults(enriched, rawQuery) : enriched
}

function isValidWikiUrl(url) {
  return typeof url === 'string' && /^https:\/\/www\.mcmod\.cn\/(?:class|modpack)\/[1-9]\d{0,7}\.html$/.test(url)
}

module.exports = {
  categoryFilters,
  expandChineseQuery,
  isChineseQuery,
  isValidWikiUrl,
  localizeProjects,
  lookupProjectEntry,
  normalizeCurseTags,
  normalizeModrinthTags,
  resolveCategoryFilter,
}
