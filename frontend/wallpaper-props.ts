import type { WallpaperItem, WallpaperPropertyDef, WallpaperSettingsMap } from './launcher-types'

export type WallpaperAlignmentKey = 'cover' | 'center' | 'stretch' | 'free'

export interface EffectiveBuiltinSettings {
  muted: boolean
  volume: number // 0..100
  rate: number // 10..200 (%)
  alignment: WallpaperAlignmentKey
  alignmentposition: number // 0..100
  alignmentx: number // 0..100
  alignmenty: number // 0..100
  alignmentz: number // 50..300 (%)
  alignmentfliph: boolean
  cameraparallax: boolean
  audioprocessing: boolean
  wec_e: boolean
  wec_brs: number // 0..100 (50 = neutral)
  wec_con: number // 0..100 (50 = neutral)
  wec_sa: number // 0..100 (50 = neutral)
  wec_hue: number // 0..100 (50 = neutral)
}

export const DEFAULT_BUILTIN_SETTINGS: EffectiveBuiltinSettings = {
  muted: true,
  volume: 50,
  rate: 100,
  alignment: 'cover',
  alignmentposition: 50,
  alignmentx: 50,
  alignmenty: 50,
  alignmentz: 100,
  alignmentfliph: false,
  cameraparallax: true,
  audioprocessing: true,
  wec_e: false,
  wec_brs: 50,
  wec_con: 50,
  wec_sa: 50,
  wec_hue: 50,
}

export const ALIGNMENT_OPTIONS: ReadonlyArray<{ key: WallpaperAlignmentKey; label: string; weCode: number }> = [
  { key: 'cover', label: '填充', weCode: 0 },
  { key: 'center', label: '居中', weCode: 1 },
  { key: 'stretch', label: '拉伸', weCode: 2 },
  { key: 'free', label: '自由', weCode: 4 },
]

function asNum(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function asBool(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val
  if (typeof val === 'number') return val !== 0
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase()
    if (low === 'true' || low === '1') return true
    if (low === 'false' || low === '0') return false
  }
  return fallback
}

function asAlignment(val: unknown): WallpaperAlignmentKey {
  if (val === 'cover' || val === 'center' || val === 'stretch' || val === 'free') return val
  if (val === 1 || val === '1') return 'center'
  if (val === 2 || val === '2') return 'stretch'
  if (val === 4 || val === '4' || val === 3 || val === '3') return 'free'
  return 'cover'
}

export function resolveBuiltinSettings(saved?: WallpaperSettingsMap): EffectiveBuiltinSettings {
  const s = saved || {}
  const volRaw = s.volume
  const volume = asNum(volRaw, DEFAULT_BUILTIN_SETTINGS.volume, 0, 100)
  // Default muted unless user explicitly toggled muted=false or raised volume
  const muted = s.muted !== undefined ? asBool(s.muted, true) : volRaw !== undefined ? volume <= 0 : true
  return {
    muted,
    volume,
    rate: asNum(s.rate, DEFAULT_BUILTIN_SETTINGS.rate, 10, 200),
    alignment: asAlignment(s.alignment),
    alignmentposition: asNum(s.alignmentposition, DEFAULT_BUILTIN_SETTINGS.alignmentposition, 0, 100),
    alignmentx: asNum(s.alignmentx, DEFAULT_BUILTIN_SETTINGS.alignmentx, 0, 100),
    alignmenty: asNum(s.alignmenty, DEFAULT_BUILTIN_SETTINGS.alignmenty, 0, 100),
    alignmentz: asNum(s.alignmentz, DEFAULT_BUILTIN_SETTINGS.alignmentz, 50, 300),
    alignmentfliph: asBool(s.alignmentfliph, DEFAULT_BUILTIN_SETTINGS.alignmentfliph),
    cameraparallax: asBool(s.cameraparallax, DEFAULT_BUILTIN_SETTINGS.cameraparallax),
    audioprocessing: asBool(s.audioprocessing, DEFAULT_BUILTIN_SETTINGS.audioprocessing),
    wec_e: asBool(s.wec_e, DEFAULT_BUILTIN_SETTINGS.wec_e),
    wec_brs: asNum(s.wec_brs, DEFAULT_BUILTIN_SETTINGS.wec_brs, 0, 100),
    wec_con: asNum(s.wec_con, DEFAULT_BUILTIN_SETTINGS.wec_con, 0, 100),
    wec_sa: asNum(s.wec_sa, DEFAULT_BUILTIN_SETTINGS.wec_sa, 0, 100),
    wec_hue: asNum(s.wec_hue, DEFAULT_BUILTIN_SETTINGS.wec_hue, 0, 100),
  }
}

export function resolveCustomPropertyValues(
  wp: WallpaperItem | null | undefined,
  saved?: WallpaperSettingsMap,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const defs = wp?.properties || []
  for (const def of defs) {
    if (saved && Object.prototype.hasOwnProperty.call(saved, def.key) && saved[def.key] !== undefined) {
      out[def.key] = saved[def.key]
    } else {
      out[def.key] = def.value
    }
  }
  return out
}

/**
 * Resolve the effective `#rrggbb` hex for the user's Settings -> Personalization accent
 * (preset key or custom `#rrggbb`) so untouched wallpapers always default to the current accent.
 */
export function resolveThemeAccentHex(accent: string, isDark: boolean): string {
  const trimmed = (accent || '').trim()
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase()
  switch (trimmed) {
    case 'blue':
      return '#2ef2ff'
    case 'green':
      return '#bfff00'
    case 'pink':
      return '#ff55be'
    case 'gray':
      return isDark ? '#b6babd' : '#525866'
    case 'papaya':
    case 'orange':
    default:
      return '#ff921a'
  }
}

/**
 * Convert Wallpaper Engine `"r g b"` (0..1 float triplet) to `#rrggbb`.
 */
export function weColorToHex(val: unknown): string {
  if (typeof val !== 'string') return '#ffffff'
  const trimmed = val.trim()
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase()
  const parts = trimmed.split(/\s+/).map(Number)
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
    const toByte = (n: number) => {
      const scaled = n <= 1 ? Math.round(n * 255) : Math.round(n)
      return Math.max(0, Math.min(255, scaled)).toString(16).padStart(2, '0')
    }
    return `#${toByte(parts[0])}${toByte(parts[1])}${toByte(parts[2])}`
  }
  return '#ffffff'
}

/**
 * Convert `#rrggbb` back to Wallpaper Engine `"r g b"` (0..1 floats).
 */
export function hexToWeColor(hex: string): string {
  const clean = hex.replace(/^#/, '').trim()
  if (!/^[0-9a-f]{6}$/i.test(clean)) return '1 1 1'
  const r = (parseInt(clean.slice(0, 2), 16) / 255).toFixed(4).replace(/\.?0+$/, '') || '0'
  const g = (parseInt(clean.slice(2, 4), 16) / 255).toFixed(4).replace(/\.?0+$/, '') || '0'
  const b = (parseInt(clean.slice(4, 6), 16) / 255).toFixed(4).replace(/\.?0+$/, '') || '0'
  return `${r} ${g} ${b}`
}

/**
 * Build the Wallpaper Engine `-control applyProperties` JSON payload for a Scene/Web wallpaper.
 */
export function buildWeApplyPayload(
  wp: WallpaperItem | null | undefined,
  saved?: WallpaperSettingsMap,
): Record<string, unknown> {
  const b = resolveBuiltinSettings(saved)
  const alignMeta = ALIGNMENT_OPTIONS.find((o) => o.key === b.alignment) || ALIGNMENT_OPTIONS[0]
  const payload: Record<string, unknown> = {
    volume: b.muted ? 0 : Math.round(b.volume),
    rate: Math.round(b.rate),
    alignment: alignMeta.weCode,
    alignmentposition: Math.round(b.alignmentposition),
    alignmentx: Math.round(b.alignmentx),
    alignmenty: Math.round(b.alignmenty),
    alignmentz: Math.round(b.alignmentz),
    alignmentfliph: b.alignmentfliph,
    cameraparallax: b.cameraparallax,
    wec_e: b.wec_e,
    wec_brs: Math.round(b.wec_brs),
    wec_con: Math.round(b.wec_con),
    wec_sa: Math.round(b.wec_sa),
    wec_hue: Math.round(b.wec_hue),
  }
  if (wp?.supportsAudioProcessing) {
    payload.audioprocessing = b.audioprocessing
  }
  const defs = wp?.properties || []
  for (const def of defs) {
    if (def.propType === 'text' || def.propType === 'group') continue
    if (saved && Object.prototype.hasOwnProperty.call(saved, def.key) && saved[def.key] !== undefined) {
      payload[def.key] = saved[def.key]
    } else if (def.value !== null && def.value !== undefined) {
      payload[def.key] = def.value
    }
  }
  return payload
}

/**
 * Build inline CSS styles for HTML5 `<video>` / `<img>` wallpapers matching WE controls.
 */
export function buildMediaStageStyle(saved?: WallpaperSettingsMap): Record<string, string> {
  const b = resolveBuiltinSettings(saved)
  const style: Record<string, string> = {}

  if (b.alignment === 'stretch') {
    style.objectFit = 'fill'
    style.objectPosition = '50% 50%'
  } else if (b.alignment === 'center') {
    style.objectFit = 'contain'
    style.objectPosition = `${b.alignmentposition}% 50%`
  } else if (b.alignment === 'free') {
    style.objectFit = 'cover'
    style.objectPosition = `${b.alignmentx}% ${b.alignmenty}%`
  } else {
    style.objectFit = 'cover'
    style.objectPosition = `${b.alignmentposition}% 50%`
  }

  const transforms: string[] = []
  if (b.alignment === 'free' && Math.abs(b.alignmentz - 100) > 0.5) {
    const scale = b.alignmentz / 100
    transforms.push(`scale(${scale.toFixed(3)})`)
  }
  if (b.alignmentfliph) {
    transforms.push('scaleX(-1)')
  }
  if (transforms.length) {
    style.transform = transforms.join(' ')
  }

  if (b.wec_e) {
    const brs = 0.25 + (b.wec_brs / 50) * 0.75 // 50 -> 1.0, 0 -> 0.25, 100 -> 1.75
    const con = 0.25 + (b.wec_con / 50) * 0.75
    const sat = (b.wec_sa / 50) * 1.0 // 0 -> 0, 50 -> 1, 100 -> 2
    const hue = Math.round(((b.wec_hue - 50) / 50) * 180)
    style.filter = `brightness(${brs.toFixed(3)}) contrast(${con.toFixed(3)}) saturate(${sat.toFixed(3)}) hue-rotate(${hue}deg)`
  }

  return style
}

/**
 * Convert ONLY the user's changed patch keys into Wallpaper Engine `-control applyProperties` payload.
 * Never blasts 80+ untouched default keys when dragging a single slider (prevents IPC lag/crashes).
 */
export function buildWeDeltaPayload(
  patch: Record<string, unknown>,
  mergedSaved?: WallpaperSettingsMap,
): Record<string, unknown> {
  const b = resolveBuiltinSettings(mergedSaved)
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(patch)) {
    if (key === 'themeAccent') continue
    if (key === 'muted' || key === 'volume') {
      out.volume = b.muted ? 0 : Math.round(b.volume)
    } else if (key === 'alignment') {
      const alignMeta = ALIGNMENT_OPTIONS.find((o) => o.key === b.alignment) || ALIGNMENT_OPTIONS[0]
      out.alignment = alignMeta.weCode
    } else if (
      key === 'rate' ||
      key === 'alignmentposition' ||
      key === 'alignmentx' ||
      key === 'alignmenty' ||
      key === 'alignmentz' ||
      key === 'wec_brs' ||
      key === 'wec_con' ||
      key === 'wec_sa' ||
      key === 'wec_hue'
    ) {
      out[key] = Math.round(Number(val))
    } else if (val !== null && val !== undefined) {
      out[key] = val
    }
  }
  return out
}

/**
 * Convert the user's saved overrides for initial `openWeStage` application, ALWAYS including
 * effective `volume` (`0` when muted by default) so Wallpaper Engine's unmuted stage default
 * never leaks audio before the user manually toggles mute.
 */
export function buildWeSavedOverridesPayload(
  saved?: WallpaperSettingsMap,
): Record<string, unknown> {
  const b = resolveBuiltinSettings(saved)
  const payload = saved && Object.keys(saved).length ? buildWeDeltaPayload(saved, saved) : {}
  payload.volume = b.muted ? 0 : Math.round(b.volume)
  return payload
}

export function buildDefaultResetPayload(wp: WallpaperItem | null | undefined): Record<string, unknown> {
  return buildWeApplyPayload(wp, {})
}

// ============================================================================
// Safe Recursive-Descent Evaluator for Wallpaper Engine `condition` strings
// Example: `barCustomColour.value==false && ((spotifyEnabled.value==true && ...))`
// ============================================================================

type Token =
  | { t: 'op'; v: string }
  | { t: 'lp' }
  | { t: 'rp' }
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'id'; v: string }

function tokenizeCondition(expr: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < expr.length) {
    const ch = expr[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    const two = expr.slice(i, i + 2)
    if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ t: 'op', v: two })
      i += 2
      continue
    }
    if (ch === '!' || ch === '<' || ch === '>') {
      tokens.push({ t: 'op', v: ch })
      i++
      continue
    }
    if (ch === '(') {
      tokens.push({ t: 'lp' })
      i++
      continue
    }
    if (ch === ')') {
      tokens.push({ t: 'rp' })
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      const q = ch
      i++
      let s = ''
      while (i < expr.length && expr[i] !== q) {
        s += expr[i++]
      }
      if (i < expr.length) i++
      tokens.push({ t: 'str', v: s })
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(expr[i + 1] || ''))) {
      let n = ch
      i++
      while (i < expr.length && /[0-9.]/.test(expr[i])) n += expr[i++]
      tokens.push({ t: 'num', v: Number(n) })
      continue
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      let id = ch
      i++
      while (i < expr.length && /[a-zA-Z0-9_$.]/.test(expr[i])) id += expr[i++]
      if (id === 'true') tokens.push({ t: 'bool', v: true })
      else if (id === 'false') tokens.push({ t: 'bool', v: false })
      else tokens.push({ t: 'id', v: id })
      continue
    }
    i++
  }
  return tokens
}

function looseEq(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    return asBool(a, false) === asBool(b, false)
  }
  const na = Number(a)
  const nb = Number(b)
  if (a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb)) {
    return na === nb
  }
  return String(a ?? '') === String(b ?? '')
}

export function evaluatePropertyCondition(
  condition: string | undefined,
  values: Record<string, unknown>,
): boolean {
  if (!condition || !condition.trim()) return true
  try {
    const tokens = tokenizeCondition(condition)
    if (!tokens.length) return true
    let pos = 0

    const peek = () => tokens[pos]
    const consume = () => tokens[pos++]

    const parseOr = (): unknown => {
      let left = parseAnd()
      while (peek()?.t === 'op' && (peek() as { t: 'op'; v: string }).v === '||') {
        consume()
        const right = parseAnd()
        left = Boolean(left) || Boolean(right)
      }
      return left
    }

    const parseAnd = (): unknown => {
      let left = parseCmp()
      while (peek()?.t === 'op' && (peek() as { t: 'op'; v: string }).v === '&&') {
        consume()
        const right = parseCmp()
        left = Boolean(left) && Boolean(right)
      }
      return left
    }

    const parseCmp = (): unknown => {
      let left = parseUnary()
      while (
        peek()?.t === 'op' &&
        ['==', '!=', '<', '<=', '>', '>='].includes((peek() as { t: 'op'; v: string }).v)
      ) {
        const op = (consume() as { t: 'op'; v: string }).v
        const right = parseUnary()
        if (op === '==') left = looseEq(left, right)
        else if (op === '!=') left = !looseEq(left, right)
        else {
          const a = Number(left)
          const b = Number(right)
          if (op === '<') left = a < b
          else if (op === '<=') left = a <= b
          else if (op === '>') left = a > b
          else if (op === '>=') left = a >= b
        }
      }
      return left
    }

    const parseUnary = (): unknown => {
      if (peek()?.t === 'op' && (peek() as { t: 'op'; v: string }).v === '!') {
        consume()
        return !Boolean(parseUnary())
      }
      return parsePrimary()
    }

    const parsePrimary = (): unknown => {
      const tok = consume()
      if (!tok) return true
      if (tok.t === 'lp') {
        const val = parseOr()
        if (peek()?.t === 'rp') consume()
        return val
      }
      if (tok.t === 'bool' || tok.t === 'num' || tok.t === 'str') return tok.v
      if (tok.t === 'id') {
        const key = tok.v.endsWith('.value') ? tok.v.slice(0, -'.value'.length) : tok.v
        return values[key]
      }
      return true
    }

    return Boolean(parseOr())
  } catch {
    return true
  }
}

export function visibleCustomProperties(
  wp: WallpaperItem | null | undefined,
  saved?: WallpaperSettingsMap,
): WallpaperPropertyDef[] {
  const defs = wp?.properties || []
  if (!defs.length) return []
  const merged = resolveCustomPropertyValues(wp, saved)
  return defs.filter((d) => evaluatePropertyCondition(d.condition, merged))
}

export function formatSliderStep(def: WallpaperPropertyDef): number {
  if (def.step && def.step > 0) return def.step
  if (def.fraction) {
    const p = typeof def.precision === 'number' ? def.precision : 2
    return Math.pow(10, -Math.min(4, Math.max(1, p)))
  }
  const min = def.min ?? 0
  const max = def.max ?? 100
  if (Math.abs(max - min) <= 2) return 0.01
  if (Math.abs(max - min) <= 10) return 0.1
  return 1
}

export function formatSliderDisplay(val: unknown, def: WallpaperPropertyDef): string {
  const n = Number(val)
  if (!Number.isFinite(n)) return '0'
  const step = formatSliderStep(def)
  if (step >= 1 && !def.fraction) return String(Math.round(n))
  const decimals = typeof def.precision === 'number' ? Math.min(3, def.precision) : step < 0.05 ? 2 : 1
  return n.toFixed(decimals).replace(/\.?0+$/, '') || '0'
}
