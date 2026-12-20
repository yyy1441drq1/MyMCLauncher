import type { WallpaperItem } from './launcher-types'

export type BuiltinSceneId =
  | 'builtin:pixel-obsidian'
  | 'builtin:pixel-citadel'
  | 'builtin:matrix-rain'
  | 'builtin:glitch-deconstruct'

export const BUILTIN_WALLPAPERS: WallpaperItem[] = [
  {
    id: 'builtin:pixel-obsidian',
    title: '曜石星环',
    source: 'builtin',
    kind: 'canvas',
    filePath: '',
    previewPath: '',
    mediaUrl: 'builtin:pixel-obsidian',
    previewUrl: 'wallpapers/thumb-pixel-obsidian.webp',
    workshopId: '',
  },
  {
    id: 'builtin:pixel-citadel',
    title: '手术白体素',
    source: 'builtin',
    kind: 'canvas',
    filePath: '',
    previewPath: '',
    mediaUrl: 'builtin:pixel-citadel',
    previewUrl: 'wallpapers/thumb-pixel-citadel.webp',
    workshopId: '',
  },
  {
    id: 'builtin:matrix-rain',
    title: '深层代码矩阵',
    source: 'builtin',
    kind: 'canvas',
    filePath: '',
    previewPath: '',
    mediaUrl: 'builtin:matrix-rain',
    previewUrl: 'wallpapers/thumb-matrix-rain.webp',
    workshopId: '',
  },
  {
    id: 'builtin:glitch-deconstruct',
    title: '碎城解构',
    source: 'builtin',
    kind: 'canvas',
    filePath: '',
    previewPath: '',
    mediaUrl: 'builtin:glitch-deconstruct',
    previewUrl: 'wallpapers/thumb-glitch-deconstruct.webp',
    workshopId: '',
  },
]

export function isBuiltinCanvasWallpaper(wp: WallpaperItem | null | undefined): boolean {
  return Boolean(wp && wp.source === 'builtin' && wp.kind === 'canvas')
}

export interface BuiltinCanvasOptions {
  /** Playback speed multiplier (1.0 = 100%, range 0.1..2.0) */
  speed: number
  /** Whether animation loop should be paused (window hidden / game running / modal blur) */
  paused: boolean
  /** Optional custom `#rrggbb` accent override when user customizes wallpaper themeAccent */
  customAccentHex: string | null
}

type RGB = [number, number, number]

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
]

function bayerPass(x: number, y: number, level: number): boolean {
  return level > (BAYER4[(y | 0) & 3][(x | 0) & 3] + 0.5) / 16.0
}

function hexToRgb(hex: string): RGB | null {
  const clean = hex.replace(/^#/, '').trim()
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const u = Math.max(0, Math.min(1, t))
  return [
    Math.round(a[0] + (b[0] - a[0]) * u),
    Math.round(a[1] + (b[1] - a[1]) * u),
    Math.round(a[2] + (b[2] - a[2]) * u),
  ]
}

function rgbStr(c: RGB, alpha = 1): string {
  return alpha >= 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${alpha.toFixed(3)})`
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface SceneRenderer {
  resize(w: number, h: number): void
  render(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    timeSec: number,
    dtSec: number,
    opts: BuiltinCanvasOptions,
  ): void
  dispose(): void
}

// ============================================================================
// SCENE 1: 曜石星环 (480×270 Authentic Hi-Bit Pixel Art, 60fps)
// ============================================================================
function createPixelObsidianScene(): SceneRenderer {
  const PW = 480
  const PH = 270
  const off = document.createElement('canvas')
  off.width = PW
  off.height = PH
  const octx = off.getContext('2d')!
  const frameImg = octx.createImageData(PW, PH)
  const frameData = frameImg.data
  const bgBuf = new Uint8ClampedArray(PW * PH * 4)

  let cachedAccentKey = ''
  let LIME_HI: RGB = [226, 255, 118]
  let LIME: RGB = [196, 255, 0]
  let LIME_MD: RGB = [118, 166, 12]
  let LIME_DK: RGB = [36, 56, 14]

  const BG: RGB = [7, 8, 12]
  const DARK: RGB = [14, 17, 25]
  const MID: RGB = [28, 35, 48]
  const LITE: RGB = [78, 92, 114]
  const WHT: RGB = [238, 243, 248]
  const CYAN_HI: RGB = [175, 252, 255]
  const CYAN: RGB = [46, 242, 255]
  const CYAN_DK: RGB = [12, 82, 108]

  const stars: Array<{ x: number; y: number; phase: number; bright: boolean }> = []
  for (let y = 0; y < PH; y++) {
    for (let x = 0; x < PW; x++) {
      const dist = Math.hypot((x - 240) * 0.85, y - 132)
      const h = (((x * 374761393 + y * 668265263) ^ 0x5bf03635) >>> 0)
      if ((h & 2047) === 0 && dist > 95) {
        stars.push({ x, y, phase: (h & 255) * 0.04, bright: Boolean(h & 4096) })
      }
    }
  }

  function rebuildStaticBg(accentHex: string | null) {
    const key = accentHex || 'default'
    if (key === cachedAccentKey) return
    cachedAccentKey = key
    const custom = accentHex ? hexToRgb(accentHex) : null
    if (custom) {
      LIME = custom
      LIME_HI = mixRgb(custom, [255, 255, 255], 0.48)
      LIME_MD = mixRgb(custom, [10, 14, 20], 0.36)
      LIME_DK = mixRgb(custom, [8, 10, 16], 0.78)
    } else {
      LIME_HI = [226, 255, 118]
      LIME = [196, 255, 0]
      LIME_MD = [118, 166, 12]
      LIME_DK = [36, 56, 14]
    }
    const cx = 240
    const cy = 132
    const slashDark = mixRgb(LIME_DK, BG, 0.52)
    const slashEdge = mixRgb(LIME_DK, BG, 0.32)
    for (let y = 0; y < PH; y++) {
      for (let x = 0; x < PW; x++) {
        let col = BG
        const dist = Math.hypot((x - cx) * 0.85, y - cy)
        const glow = Math.max(0, 1 - dist / 195)
        if (bayerPass(x, y, glow * 0.55)) col = DARK
        const diag = (x - cx) * 0.62 + (y - cy) * 0.92
        if (Math.abs(diag) < 28) {
          if (Math.abs(diag) < 22) {
            col = bayerPass(x, y, 0.25 + glow * 0.4) ? LIME_DK : slashDark
          } else if (bayerPass(x, y, 0.5)) {
            col = slashEdge
          }
        }
        const i = (y * PW + x) * 4
        bgBuf[i] = col[0]
        bgBuf[i + 1] = col[1]
        bgBuf[i + 2] = col[2]
        bgBuf[i + 3] = 255
      }
    }
  }

  const setPx = (x: number, y: number, r: number, gr: number, b: number) => {
    const ix = x | 0
    const iy = y | 0
    if (ix < 0 || ix >= PW || iy < 0 || iy >= PH) return
    const i = (iy * PW + ix) * 4
    frameData[i] = r
    frameData[i + 1] = gr
    frameData[i + 2] = b
    frameData[i + 3] = 255
  }

  function drawPixelCube(
    ox: number,
    oy: number,
    rad: number,
    topC: RGB,
    leftC: RGB,
    rightC: RGB,
    hiEdge: RGB | null,
  ) {
    const iox = Math.round(ox)
    const ioy = Math.round(oy)
    const dx = Math.round(rad * 1.15)
    const dy = Math.round(rad * 0.6)
    const h = Math.round(rad * 1.1)
    const slope = dy / dx
    for (let py = ioy - dy - h; py <= ioy + dy + h; py++) {
      if (py < 0 || py >= PH) continue
      const ry = py - ioy
      for (let px = iox - dx; px <= iox + dx; px++) {
        if (px < 0 || px >= PW) continue
        const rx = px - iox
        const ty = ry + dy
        const td = Math.abs(rx) / dx + Math.abs(ty) / dy
        if (td <= 1.0) {
          const c = td > 0.86 && hiEdge ? hiEdge : topC
          setPx(px, py, c[0], c[1], c[2])
          continue
        }
        if (rx <= 0 && rx >= -dx) {
          const y0 = (rx + dx) * slope - dy
          if (ry >= y0 && ry <= y0 + h) {
            if (bayerPass(px, py, 0.35)) {
              setPx(px, py, leftC[0], leftC[1], leftC[2])
            } else {
              setPx(px, py, (leftC[0] * 0.85) | 0, (leftC[1] * 0.85) | 0, (leftC[2] * 0.85) | 0)
            }
          }
        } else if (rx > 0 && rx <= dx) {
          const y0 = (dx - rx) * slope - dy
          if (ry >= y0 && ry <= y0 + h) {
            setPx(px, py, rightC[0], rightC[1], rightC[2])
          }
        }
      }
    }
  }

  const tilt = -0.32
  const ct = Math.cos(tilt)
  const st = Math.sin(tilt)

  function renderRings(frontHalf: boolean, cx: number, cy: number, ringPhase: number) {
    const yMin = Math.max(0, Math.floor(cy - 98))
    const yMax = Math.min(PH - 1, Math.ceil(cy + 98))
    const xMin = Math.max(0, Math.floor(cx - 192))
    const xMax = Math.min(PW - 1, Math.ceil(cx + 192))
    for (let y = yMin; y <= yMax; y++) {
      const ry = y - cy
      for (let x = xMin; x <= xMax; x++) {
        const rx = x - cx
        const rotY = rx * st + ry * ct
        const isFront = rotY > 0
        if (isFront !== frontHalf) continue
        const ux = rx * ct - ry * st
        const uy = rotY * 3.15
        const rad = Math.hypot(ux, uy)
        if (rad < 108 || rad > 186) continue
        const inOuter = rad >= 166 && rad <= 184
        const inMain = rad >= 122 && rad <= 156
        const inInner = rad >= 109 && rad <= 115
        if (!inOuter && !inMain && !inInner) continue
        const ang = Math.atan2(uy, ux)
        const lit = 0.5 + 0.5 * Math.cos(ang + 1.2 - ringPhase)
        let col: RGB | null = null
        if (inOuter) {
          if (rad > 180 || bayerPass(x, y, lit * 0.85)) col = lit > 0.65 ? LIME_HI : LIME
          else col = LIME_MD
        } else if (inMain) {
          const band = Math.sin(rad * 0.85 + ringPhase * 0.4) * 0.5 + 0.5
          if (rad > 151) col = WHT
          else if (band > 0.65 && bayerPass(x, y, lit * 0.9)) col = CYAN
          else if (bayerPass(x, y, band * 0.75 * (0.3 + lit * 0.7))) col = lit > 0.55 ? LITE : MID
          else if (bayerPass(x, y, 0.35)) col = DARK
        } else if (inInner) {
          if (bayerPass(x, y, 0.75)) col = CYAN_HI
        }
        if (col) setPx(x, y, col[0], col[1], col[2])
      }
    }
  }

  return {
    resize() {},
    render(ctx, w, h, timeSec, _dt, opts) {
      rebuildStaticBg(opts.customAccentHex)
      frameData.set(bgBuf)

      const cx = 240
      const cy = Math.round(132 + Math.sin(timeSec * 0.85) * 1.6)

      for (const s of stars) {
        const tw = 0.55 + 0.45 * Math.sin(timeSec * 1.8 + s.phase)
        if (tw > 0.32) {
          const c = s.bright && tw > 0.68 ? WHT : LITE
          setPx(s.x, s.y, c[0], c[1], c[2])
        }
      }

      const ringPhase = timeSec * 0.42
      const spin = timeSec * 0.24
      const corePulse = 0.88 + 0.12 * Math.sin(timeSec * 2.4)

      const satDefs = [
        { a0: 2.65, rx: 144, ry: 48, spd: 0.24, rad: 13, bob: 5, c1: LIME_HI, c2: LIME, c3: LIME_MD, hi: WHT as RGB | null },
        { a0: 0.42, rx: 148, ry: 50, spd: 0.2, rad: 16, bob: 4, c1: WHT, c2: LITE, c3: MID, hi: null },
        { a0: -0.78, rx: 132, ry: 66, spd: -0.28, rad: 9, bob: 6, c1: CYAN_HI, c2: CYAN, c3: CYAN_DK, hi: WHT as RGB | null },
        { a0: 1.98, rx: 122, ry: 62, spd: 0.31, rad: 8, bob: 4, c1: LITE, c2: MID, c3: DARK, hi: CYAN as RGB | null },
      ]
      const sats = satDefs.map((s) => {
        const ang = s.a0 + timeSec * s.spd
        const ex = Math.cos(ang) * s.rx
        const ez = Math.sin(ang)
        const sx = cx + ex * ct - ez * s.ry * st
        const sy = cy + ex * st + ez * s.ry * ct + Math.sin(timeSec * 1.4 + s.a0) * s.bob
        return { ...s, sx, sy, ez }
      })

      for (const s of sats) {
        if (s.ez < 0) drawPixelCube(s.sx, s.sy, s.rad, s.c1, s.c2, s.c3, s.hi)
      }

      renderRings(false, cx, cy, ringPhase)

      const R = 82
      const lx = -0.58
      const ly = -0.52
      const lz = 0.63
      const invR = 1 / R
      const yMin = Math.max(0, cy - R - 1)
      const yMax = Math.min(PH - 1, cy + R + 1)
      const xMin = Math.max(0, cx - R - 1)
      const xMax = Math.min(PW - 1, cx + R + 1)

      for (let y = yMin; y <= yMax; y++) {
        const ny = (y - cy) * invR
        const ny2 = ny * ny
        for (let x = xMin; x <= xMax; x++) {
          const nx = (x - cx) * invR
          const r2 = nx * nx + ny2
          if (r2 > 1.0) continue
          const nz = Math.sqrt(1.0 - r2)

          const splitY = ny * 0.94 + nx * 0.28
          const inSplit = Math.abs(splitY) < 0.085

          let col: RGB
          if (inSplit) {
            const coreGlow = (1.0 - Math.abs(splitY) / 0.085) * corePulse
            col = coreGlow > 0.62 ? LIME_HI : coreGlow > 0.28 ? LIME : LIME_MD
          } else {
            const ndotl = Math.max(0, nx * lx + ny * ly + nz * lz)
            const rim = Math.pow(1.0 - nz, 2.5)
            if (rim > 0.62 && ndotl > 0.08) {
              col = bayerPass(x, y, rim) ? (nx < 0 ? LIME_HI : CYAN_HI) : LIME
            } else if (rim > 0.72) {
              col = bayerPass(x, y, 0.7) ? CYAN : CYAN_DK
            } else {
              const lat = Math.asin(Math.max(-1, Math.min(1, ny * 0.92 - nz * 0.38)))
              const lon = Math.atan2(nx, nz * 0.92 + ny * 0.38) + 0.55 + spin
              const terrain =
                Math.sin(lon * 3.0 + Math.cos(lat * 3.8)) * Math.cos(lat * 3.2 - 0.4) +
                0.52 * Math.sin(lon * 6.5 - lat * 5.2) +
                0.24 * Math.cos(lon * 13.0 + lat * 9.0)
              if (terrain > 0.22) {
                const shade = ndotl * 1.15
                if (shade > 0.78) col = bayerPass(x, y, (shade - 0.78) * 4) ? WHT : LIME_HI
                else if (shade > 0.45) col = bayerPass(x, y, (shade - 0.45) * 3) ? LIME : LIME_MD
                else if (shade > 0.16) col = bayerPass(x, y, (shade - 0.16) * 3.4) ? LIME_MD : LIME_DK
                else col = bayerPass(x, y, shade * 5) ? LIME_DK : DARK
              } else {
                const spec = Math.pow(Math.max(0, nx * -0.35 + ny * -0.35 + nz * 0.87), 16.0)
                const shade = ndotl + spec * 0.55
                if (shade > 0.72) col = bayerPass(x, y, (shade - 0.72) * 3.5) ? LITE : MID
                else if (shade > 0.34) col = bayerPass(x, y, (shade - 0.34) * 2.6) ? MID : DARK
                else if (shade > 0.1) col = bayerPass(x, y, (shade - 0.1) * 4.0) ? DARK : BG
                else col = BG
              }
            }
          }
          setPx(x, y, col[0], col[1], col[2])
        }
      }

      renderRings(true, cx, cy, ringPhase)

      for (const s of sats) {
        if (s.ez >= 0) drawPixelCube(s.sx, s.sy, s.rad, s.c1, s.c2, s.c3, s.hi)
      }

      const arcRot = Math.sin(timeSec * 0.45) * 0.18
      for (let a = 0; a < 720; a++) {
        const deg = a * 0.5
        if ((deg > 212 && deg < 282) || (deg > 28 && deg < 72)) {
          const rad = (a / 720) * Math.PI * 2 + arcRot
          const rr = 114
          const c = deg > 180 ? LIME : CYAN
          for (let t = 0; t < 2; t++) {
            setPx(Math.round(cx + Math.cos(rad) * (rr + t)), Math.round(cy + Math.sin(rad) * (rr + t)), c[0], c[1], c[2])
          }
        }
      }

      octx.putImageData(frameImg, 0, 0)
      ctx.imageSmoothingEnabled = false
      const scale = Math.max(w / PW, h / PH)
      const dw = Math.ceil(PW * scale)
      const dh = Math.ceil(PH * scale)
      const dx = Math.floor((w - dw) * 0.5)
      const dy = Math.floor((h - dh) * 0.5)
      ctx.drawImage(off, dx, dy, dw, dh)
    },
    dispose() {},
  }
}

// ============================================================================
// SCENE 2: 手术白体素 (480×270 Light Hi-Bit Pixel Art, 60fps)
// ============================================================================
function createPixelCitadelScene(): SceneRenderer {
  const PW = 480
  const PH = 270
  const off = document.createElement('canvas')
  off.width = PW
  off.height = PH
  const octx = off.getContext('2d')!
  const frameImg = octx.createImageData(PW, PH)
  const frameData = frameImg.data
  const bgBuf = new Uint8ClampedArray(PW * PH * 4)

  const BG: RGB = [239, 241, 245]
  const BG_SH: RGB = [221, 226, 234]
  const BG_DK: RGB = [192, 199, 211]
  const INK: RGB = [11, 13, 18]
  const INK_MD: RGB = [34, 39, 50]
  const INK_HI: RGB = [68, 76, 92]
  const WHT: RGB = [255, 255, 255]
  const CYN: RGB = [0, 194, 232]

  let cachedAccentKey = ''
  let ORG: RGB = [255, 77, 0]
  let ORG_HI: RGB = [255, 134, 62]
  let ORG_DK: RGB = [184, 46, 0]

  function rebuildStaticBg(accentHex: string | null) {
    const key = accentHex || 'default'
    if (key === cachedAccentKey) return
    cachedAccentKey = key
    const custom = accentHex ? hexToRgb(accentHex) : null
    if (custom) {
      ORG = custom
      ORG_HI = mixRgb(custom, [255, 255, 255], 0.34)
      ORG_DK = mixRgb(custom, [12, 14, 18], 0.34)
    } else {
      ORG = [255, 77, 0]
      ORG_HI = [255, 134, 62]
      ORG_DK = [184, 46, 0]
    }

    const cx = 240
    const cy = 136
    for (let y = 0; y < PH; y++) {
      for (let x = 0; x < PW; x++) {
        let col = BG
        const diagVal = (x * 0.55 + y * 0.95) / 480
        if (diagVal > 0.85 && bayerPass(x, y, (diagVal - 0.85) * 1.1)) col = BG_SH
        if (diagVal < 0.28 && bayerPass(x, y, (0.28 - diagVal) * 1.1)) col = BG_SH

        const slash = (x - cx) * 0.92 + (y - cy) * 0.48
        if (slash > -32 && slash < 28 && y > 18 && y < PH - 18) {
          col = ORG
        } else if (slash >= 28 && slash < 38 && y > 18 && y < PH - 18) {
          if (bayerPass(x, y, 1 - (slash - 28) / 10)) col = ORG
        }

        const rad = Math.hypot(x - cx, y - cy)
        if (rad > 106 && rad < 110) {
          const ang = Math.atan2(y - cy, x - cx)
          if ((ang > -2.5 && ang < -0.6) || (ang > 0.45 && ang < 2.15)) {
            col = INK
          }
        }
        if (rad > 122 && rad < 124 && ((x + y) & 3) < 2) {
          col = BG_DK
        }

        const i = (y * PW + x) * 4
        bgBuf[i] = col[0]
        bgBuf[i + 1] = col[1]
        bgBuf[i + 2] = col[2]
        bgBuf[i + 3] = 255
      }
    }
  }

  interface VoxelDef {
    gx: number
    gy: number
    gz: number
    kind: 'obsidian' | 'orange' | 'cyan' | 'ceramic'
    floating?: boolean
    phase?: number
  }
  const baseVoxels: VoxelDef[] = []
  for (let gx = -3; gx <= 3; gx++) {
    for (let gz = -3; gz <= 3; gz++) {
      for (let gy = -2; gy <= 4; gy++) {
        const m = Math.abs(gx) + Math.abs(gz) + Math.abs(gy)
        const body = Math.abs(gx) <= 2 && Math.abs(gz) <= 2 && gy >= -1 && gy <= 2 && m <= 4
        const crown = Math.abs(gx) <= 1 && Math.abs(gz) <= 1 && gy === 3 && Math.abs(gx) + Math.abs(gz) <= 1
        const tip = gx === 0 && gz === 0 && gy === 4
        const base = Math.abs(gx) <= 2 && Math.abs(gz) <= 2 && gy === -2 && Math.abs(gx) + Math.abs(gz) <= 2
        const cut = (gx === 1 && gz === 1 && gy >= 1) || (gx === -2 && gz === 0 && gy === 1)
        if ((body || crown || tip || base) && !cut) {
          let kind: VoxelDef['kind'] = 'obsidian'
          if (gy === 0 && (Math.abs(gx) === 2 || Math.abs(gz) === 2)) kind = 'orange'
          else if (tip) kind = 'orange'
          else if ((gx === -1 && gz === 1 && gy === 2) || (gx === 2 && gz === -1 && gy === 1)) kind = 'cyan'
          else if (((gx + gz + gy) & 1) === 0 && gy >= 1) kind = 'ceramic'
          baseVoxels.push({ gx, gy, gz, kind })
        }
      }
    }
  }
  const floaters: VoxelDef[] = [
    { gx: -4.4, gy: 2.8, gz: -1.4, kind: 'orange', floating: true, phase: 0.3 },
    { gx: 4.3, gy: -0.6, gz: 1.5, kind: 'obsidian', floating: true, phase: 1.7 },
    { gx: 2.9, gy: 3.8, gz: -2.8, kind: 'ceramic', floating: true, phase: 2.9 },
    { gx: -3.2, gy: -1.8, gz: 3.6, kind: 'cyan', floating: true, phase: 4.1 },
    { gx: -1.6, gy: 4.5, gz: -3.4, kind: 'obsidian', floating: true, phase: 5.2 },
  ]
  const allVoxels = [...baseVoxels, ...floaters]
  allVoxels.sort((a, b) => a.gx + a.gz + a.gy * 0.01 - (b.gx + b.gz + b.gy * 0.01))

  const setPx = (x: number, y: number, r: number, gr: number, b: number) => {
    const ix = x | 0
    const iy = y | 0
    if (ix < 0 || ix >= PW || iy < 0 || iy >= PH) return
    const i = (iy * PW + ix) * 4
    frameData[i] = r
    frameData[i + 1] = gr
    frameData[i + 2] = b
    frameData[i + 3] = 255
  }

  function drawPixelVoxel(
    ox: number,
    oy: number,
    gx: number,
    gy: number,
    gz: number,
    s: number,
    topC: RGB,
    leftC: RGB,
    rightC: RGB,
    hiEdge: RGB,
  ) {
    const sx = Math.round(ox + (gx - gz) * s * 0.866)
    const sy = Math.round(oy + (gx + gz) * s * 0.5 - gy * s)
    const dx = Math.round(s * 0.866)
    const dy = Math.round(s * 0.5)
    const h = Math.round(s)
    const slope = dy / dx

    for (let py = sy - h; py <= sy + h; py++) {
      if (py < 0 || py >= PH) continue
      const ry = py - sy
      for (let px = sx - dx; px <= sx + dx; px++) {
        if (px < 0 || px >= PW) continue
        const rx = px - sx
        const ty = ry + dy
        const td = Math.abs(rx) / dx + Math.abs(ty) / dy
        if (td <= 1.0) {
          let c = topC
          if (td > 0.87) c = hiEdge
          else if (bayerPass(px, py, 0.25) && topC === INK_HI) c = INK_MD
          setPx(px, py, c[0], c[1], c[2])
          continue
        }
        if (rx <= 0 && rx >= -dx) {
          const y0 = (rx + dx) * slope - dy
          if (ry >= y0 && ry <= y0 + h) {
            const onEdge = rx === -dx || rx === 0 || Math.abs(ry - y0) < 1
            if (onEdge) {
              setPx(px, py, hiEdge[0], hiEdge[1], hiEdge[2])
            } else if (bayerPass(px, py, ((ry - y0) / h) * 0.45)) {
              setPx(px, py, Math.max(0, leftC[0] - 14), Math.max(0, leftC[1] - 14), Math.max(0, leftC[2] - 14))
            } else {
              setPx(px, py, leftC[0], leftC[1], leftC[2])
            }
          }
        } else if (rx > 0 && rx <= dx) {
          const y0 = (dx - rx) * slope - dy
          if (ry >= y0 && ry <= y0 + h) {
            const onEdge = rx === dx || Math.abs(ry - y0) < 1
            const c = onEdge ? hiEdge : rightC
            setPx(px, py, c[0], c[1], c[2])
          }
        }
      }
    }
  }

  return {
    resize() {},
    render(ctx, w, h, timeSec, _dt, opts) {
      rebuildStaticBg(opts.customAccentHex)
      frameData.set(bgBuf)

      const cx = 240
      const breath = Math.sin(timeSec * 1.15)
      const cy = Math.round(136 + breath * 3.2)

      const shRad = 54 - breath * 3.5
      const shCy = 136 + 94
      for (let y = shCy - 24; y <= shCy + 24; y++) {
        if (y < 0 || y >= PH) continue
        for (let x = cx - 96; x <= cx + 96; x++) {
          if (x < 0 || x >= PW) continue
          const shDist = Math.hypot((x - cx) * 0.58, (y - shCy) * 2.4)
          if (shDist < shRad && bayerPass(x, y, (1 - shDist / shRad) * 0.65)) {
            const idx = (y * PW + x) * 4
            const isSlash = frameData[idx] === ORG[0] && frameData[idx + 1] === ORG[1] && frameData[idx + 2] === ORG[2]
            const c = isSlash ? ORG_DK : BG_DK
            frameData[idx] = c[0]
            frameData[idx + 1] = c[1]
            frameData[idx + 2] = c[2]
          }
        }
      }

      const VS = 18
      const laserGy = 0.25 + Math.sin(timeSec * 0.85) * 0.72
      const drawOne = (v: VoxelDef) => {
        const extraY = v.floating ? Math.sin(timeSec * 1.6 + (v.phase || 0)) * 0.34 : 0
        const extraX = v.floating ? Math.cos(timeSec * 0.9 + (v.phase || 0)) * 0.14 : 0
        const gy = v.gy + extraY
        const gx = v.gx + extraX
        if (v.kind === 'orange') drawPixelVoxel(cx, cy + 10, gx, gy, v.gz, VS, ORG_HI, ORG, ORG_DK, WHT)
        else if (v.kind === 'cyan')
          drawPixelVoxel(cx, cy + 10, gx, gy, v.gz, VS, [152, 244, 255], CYN, [0, 122, 158], WHT)
        else if (v.kind === 'ceramic') drawPixelVoxel(cx, cy + 10, gx, gy, v.gz, VS, WHT, BG_SH, BG_DK, INK_HI)
        else drawPixelVoxel(cx, cy + 10, gx, gy, v.gz, VS, INK_HI, INK_MD, INK, [96, 108, 128])
      }

      for (const v of allVoxels) {
        if (v.gy < laserGy) drawOne(v)
      }

      const pRad = 4.6 * VS
      const pxDx = pRad * 0.866
      const pxDy = pRad * 0.5
      const py0 = Math.round(cy + 10 - laserGy * VS)
      for (let y = Math.floor(py0 - pxDy); y <= Math.ceil(py0 + pxDy); y++) {
        if (y < 0 || y >= PH) continue
        for (let x = Math.floor(cx - pxDx); x <= Math.ceil(cx + pxDx); x++) {
          if (x < 0 || x >= PW) continue
          const dd = Math.abs(x - cx) / pxDx + Math.abs(y - py0) / pxDy
          if (dd <= 1.0) {
            if (dd > 0.945) setPx(x, y, ORG[0], ORG[1], ORG[2])
            else if (bayerPass(x, y, 0.24)) setPx(x, y, ORG_HI[0], ORG_HI[1], ORG_HI[2])
          }
        }
      }

      for (const v of allVoxels) {
        if (v.gy >= laserGy) drawOne(v)
      }

      octx.putImageData(frameImg, 0, 0)
      ctx.imageSmoothingEnabled = false
      const scale = Math.max(w / PW, h / PH)
      const dw = Math.ceil(PW * scale)
      const dh = Math.ceil(PH * scale)
      const dx = Math.floor((w - dw) * 0.5)
      const dy = Math.floor((h - dh) * 0.5)
      ctx.drawImage(off, dx, dy, dw, dh)
    },
    dispose() {},
  }
}

// ============================================================================
// SCENE 3: 深层代码矩阵 (Clean 3-Layer Matrix Code Rain, 60fps — ZERO pixels/dots/lines!)
// ============================================================================
function createMatrixRainScene(): SceneRenderer {
  const GLYPHS =
    'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン0123456789ABCDEF'

  interface MatrixStream {
    xNorm: number
    y: number
    speed: number
    trailLen: number
    chars: string[]
    mutateAcc: number
  }
  interface MatrixLayer {
    size: number
    alpha: number
    glow: number
    streams: MatrixStream[]
  }

  let width = 1920
  let height = 1080
  let layers: MatrixLayer[] = []

  function initLayers(w: number, h: number) {
    width = Math.max(320, w)
    height = Math.max(200, h)
    const specs = [
      { size: 11, stepX: 16, alpha: 0.24, glow: 0, speedMin: 34, speedMax: 62, seed: 1011 },
      { size: 17, stepX: 28, alpha: 0.56, glow: 7, speedMin: 64, speedMax: 112, seed: 2022 },
      { size: 25, stepX: 50, alpha: 0.96, glow: 14, speedMin: 108, speedMax: 176, seed: 3033 },
    ]
    layers = specs.map((sp) => {
      const rng = mulberry32(sp.seed)
      const count = Math.ceil(width / sp.stepX) + 4
      const streams: MatrixStream[] = []
      for (let i = -2; i < count - 2; i++) {
        const trailLen = Math.floor(12 + rng() * 24)
        const chars: string[] = []
        for (let k = 0; k < trailLen; k++) {
          chars.push(GLYPHS[Math.floor(rng() * GLYPHS.length)])
        }
        streams.push({
          xNorm: (i * sp.stepX + (rng() - 0.5) * sp.stepX * 0.42) / width,
          y: rng() * (height + 340) - 120,
          speed: sp.speedMin + rng() * (sp.speedMax - sp.speedMin),
          trailLen,
          chars,
          mutateAcc: rng(),
        })
      }
      return { size: sp.size, alpha: sp.alpha, glow: sp.glow, streams }
    })
  }

  initLayers(1920, 1080)

  return {
    resize(w, h) {
      if (Math.abs(w - width) > 48 || Math.abs(h - height) > 48) {
        initLayers(w, h)
      }
    },
    render(ctx, w, h, _timeSec, dtSec, opts) {
      const custom = opts.customAccentHex ? hexToRgb(opts.customAccentHex) : null
      const baseCol: RGB = custom || [0, 255, 102]
      const headCol: RGB = custom ? mixRgb(custom, [255, 255, 255], 0.78) : [237, 255, 244]
      const midHeadCol: RGB = custom ? mixRgb(custom, [255, 255, 255], 0.56) : [215, 255, 230]
      const ambCol: RGB = custom ? mixRgb(custom, [2, 6, 4], 0.72) : [0, 62, 28]
      const bgCol: RGB = custom ? mixRgb(custom, [2, 4, 6], 0.96) : [2, 6, 4]

      ctx.imageSmoothingEnabled = true
      ctx.fillStyle = rgbStr(bgCol)
      ctx.fillRect(0, 0, w, h)

      const rad = ctx.createRadialGradient(w * 0.5, h * 0.48, 40, w * 0.5, h * 0.48, Math.max(w, h) * 0.52)
      rad.addColorStop(0, rgbStr(ambCol, 0.24))
      rad.addColorStop(1, rgbStr(bgCol, 0))
      ctx.fillStyle = rad
      ctx.fillRect(0, 0, w, h)

      const stepDt = Math.min(0.05, Math.max(0, dtSec))
      ctx.textBaseline = 'top'

      for (const L of layers) {
        ctx.font = `700 ${L.size}px "Consolas", "MS Gothic", monospace`
        const stepY = L.size + 4
        const shadowHex = rgbStr(baseCol)

        for (const st of L.streams) {
          st.y += st.speed * stepDt
          st.mutateAcc += stepDt * 7.5
          if (st.mutateAcc >= 1) {
            st.mutateAcc = 0
            const idx = Math.floor(Math.random() * st.chars.length)
            st.chars[idx] = GLYPHS[Math.floor(Math.random() * GLYPHS.length)]
            if (Math.random() > 0.65) {
              st.chars[0] = GLYPHS[Math.floor(Math.random() * GLYPHS.length)]
            }
          }
          const maxTailH = st.trailLen * stepY
          if (st.y - maxTailH > h + 40) {
            st.y = -40 - Math.random() * 180
          }

          const x = Math.floor(st.xNorm * w)
          if (x < -40 || x > w + 40) continue

          for (let k = 0; k < st.trailLen; k++) {
            const y = Math.floor(st.y - k * stepY)
            if (y < -36 || y > h + 12) continue
            const u = k / st.trailLen
            const fade = Math.pow(1 - u, 1.55) * L.alpha
            if (k === 0) {
              if (L.glow > 0) {
                ctx.shadowColor = shadowHex
                ctx.shadowBlur = L.glow
              }
              ctx.fillStyle =
                L.size >= 24 ? rgbStr(headCol) : rgbStr(midHeadCol, Math.min(1, L.alpha + 0.28))
            } else {
              ctx.shadowBlur = k < 3 ? L.glow * 0.4 : 0
              const brightness = 0.68 + (1 - u) * 0.32
              ctx.fillStyle = `rgba(${Math.round(baseCol[0] * brightness)},${Math.round(baseCol[1] * brightness)},${Math.round(baseCol[2] * brightness)},${fade.toFixed(3)})`
            }
            ctx.fillText(st.chars[k], x, y)
          }
          ctx.shadowBlur = 0
        }
      }
    },
    dispose() {},
  }
}

// ============================================================================
// SCENE 4: 碎城解构 (Flagship V4 4A + True Multi-Technique 60fps Live Glitch VFX!)
// Real RGB channel tears, MPEG datamosh pixel-stretches, VRAM block teleportation,
// 1px interlace comb shears, Sobel wireframe & solarized X-ray shader peels,
// unstable HDMI scan-wave distortion & organic multi-rhythm signal crash beats!
// ============================================================================
function createGlitchDeconstructScene(onAssetReady: () => void): SceneRenderer {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  let loaded = false
  let notified = false

  // Pre-baked offscreen glitch texture buffers (960x540 -> ultra-fast <20ms one-time bake, silky 60fps!)
  // Plus a private 1280x720 work canvas so the DOM <canvas> only ever receives ONE atomic drawImage blit per frame
  // (completely prevents WebView2 Skia/DirectComposition backdrop-filter flicker on overlapping glass pills!).
  const BW = 960
  const BH = 540
  const WW = 1280
  const WH = 720
  const workCanvas = document.createElement('canvas')
  workCanvas.width = WW
  workCanvas.height = WH
  const wctx = workCanvas.getContext('2d')!
  let cyanBuf: HTMLCanvasElement | null = null
  let magBuf: HTMLCanvasElement | null = null
  let xrayBuf: HTMLCanvasElement | null = null
  let wireBuf: HTMLCanvasElement | null = null

  function bakeGlitchBuffers(sourceImg: HTMLImageElement) {
    const tmp = document.createElement('canvas')
    tmp.width = BW
    tmp.height = BH
    const tctx = tmp.getContext('2d')!
    tctx.drawImage(sourceImg, 0, 0, BW, BH)
    const src = tctx.getImageData(0, 0, BW, BH).data

    const mk = () => {
      const c = document.createElement('canvas')
      c.width = BW
      c.height = BH
      const cx = c.getContext('2d')!
      return { c, cx, id: cx.createImageData(BW, BH) }
    }

    const cy = mk()
    const mg = mk()
    const xr = mk()
    const wr = mk()
    const lum = new Float32Array(BW * BH)

    for (let i = 0, p = 0; i < src.length; i += 4, p++) {
      const r = src[i]
      const g = src[i + 1]
      const b = src[i + 2]
      const l = 0.299 * r + 0.587 * g + 0.114 * b
      lum[p] = l

      // Cyan channel tear buffer
      if (l > 22) {
        cy.id.data[i] = 10
        cy.id.data[i + 1] = Math.min(255, g * 1.25 + 24)
        cy.id.data[i + 2] = Math.min(255, b * 1.38 + 38)
        cy.id.data[i + 3] = Math.min(255, Math.floor((l - 22) * 1.55))
      }
      // Magenta/Crimson channel tear buffer
      if (l > 22) {
        mg.id.data[i] = Math.min(255, r * 1.42 + 44)
        mg.id.data[i + 1] = Math.min(255, g * 0.22)
        mg.id.data[i + 2] = Math.min(255, b * 1.22 + 32)
        mg.id.data[i + 3] = Math.min(255, Math.floor((l - 22) * 1.55))
      }
      // High-contrast Solarized X-Ray Negative buffer (corrupted GPU shader pass!)
      if (l > 20) {
        const n = (l - 20) / 235
        const wave = Math.sin(n * Math.PI * 1.6)
        xr.id.data[i] = Math.min(255, Math.max(0, (255 - r) * 0.35 + wave * 120))
        xr.id.data[i + 1] = Math.min(255, Math.max(0, (255 - g) * 0.78 + wave * 190))
        xr.id.data[i + 2] = Math.min(255, Math.max(0, (255 - b) * 0.96 + wave * 235))
        xr.id.data[i + 3] = 255
      } else {
        xr.id.data[i] = 4
        xr.id.data[i + 1] = 6
        xr.id.data[i + 2] = 14
        xr.id.data[i + 3] = 255
      }
    }

    // Fast Sobel architectural wireframe skeleton buffer
    const wd = wr.id.data
    for (let y = 1; y < BH - 1; y++) {
      const row = y * BW
      for (let x = 1; x < BW - 1; x++) {
        const idx = row + x
        const gx = -lum[idx - BW - 1] + lum[idx - BW + 1] - 2 * lum[idx - 1] + 2 * lum[idx + 1] - lum[idx + BW - 1] + lum[idx + BW + 1]
        const gy = -lum[idx - BW - 1] - 2 * lum[idx - BW] - lum[idx - BW + 1] + lum[idx + BW - 1] + 2 * lum[idx + BW] + lum[idx + BW + 1]
        const mag = Math.sqrt(gx * gx + gy * gy)
        const o = idx * 4
        if (mag > 26) {
          const s = Math.min(1, (mag - 26) / 130)
          const hot = s > 0.65
          wd[o] = hot ? 235 : 32
          wd[o + 1] = hot ? 252 : Math.round(235 * s)
          wd[o + 2] = Math.round(255 * s)
          wd[o + 3] = 255
        } else {
          wd[o] = 5
          wd[o + 1] = 8
          wd[o + 2] = 16
          wd[o + 3] = 240
        }
      }
    }

    cy.cx.putImageData(cy.id, 0, 0)
    mg.cx.putImageData(mg.id, 0, 0)
    xr.cx.putImageData(xr.id, 0, 0)
    wr.cx.putImageData(wr.id, 0, 0)
    cyanBuf = cy.c
    magBuf = mg.c
    xrayBuf = xr.c
    wireBuf = wr.c
  }

  img.onload = () => {
    loaded = true
    bakeGlitchBuffers(img)
    if (!notified) {
      notified = true
      onAssetReady()
    }
  }
  img.onerror = () => {
    if (!notified) {
      notified = true
      onAssetReady()
    }
  }
  img.src = 'wallpapers/glitch-deconstruct.webp'

  // Architectural focal zones where real glitches concentrate (left shard, central spire, oblique prism, right echo)
  const zones = [
    { x: 0.14, y: 0.26, w: 0.24, h: 0.56 },
    { x: 0.36, y: 0.16, w: 0.32, h: 0.68 },
    { x: 0.58, y: 0.22, w: 0.28, h: 0.62 },
    { x: 0.22, y: 0.66, w: 0.58, h: 0.24 },
  ]

  // Continuous living glitch envelope generator: organic aperiodic micro-twitches + medium tears + dramatic double-crash shocks!
  function evaluateGlitchEnvelopes(t: number) {
    // 1. Frequent micro-twitch (short crisp 140ms pulse every ~0.78s, variable seed)
    const microPeriod = 0.78
    const microIdx = Math.floor(t / microPeriod)
    const microLocal = (t % microPeriod) / microPeriod
    const microRng = mulberry32(microIdx * 3571 + 17)
    const microActive = microRng() > 0.28 && microLocal < 0.22
    const microEnv = microActive ? Math.sin((microLocal / 0.22) * Math.PI) : 0

    // 2. Medium architectural glitch tear (280ms datamosh + wireframe peel + interlace comb every ~1.85s)
    const medPeriod = 1.85
    const medIdx = Math.floor(t / medPeriod)
    const medLocal = (t % medPeriod) / medPeriod
    const medEnv = medLocal < 0.18 ? Math.sin((medLocal / 0.18) * Math.PI) : 0

    // 3. Dramatic double-stutter "GPU signal crash" (two sharp shockwaves separated by 95ms every ~4.1s!)
    const heavyPeriod = 4.1
    const heavyIdx = Math.floor(t / heavyPeriod)
    const heavyLocal = t % heavyPeriod
    let heavyEnv = 0
    if (heavyLocal < 0.24) {
      heavyEnv = Math.sin((heavyLocal / 0.24) * Math.PI)
    } else if (heavyLocal > 0.33 && heavyLocal < 0.55) {
      heavyEnv = Math.sin(((heavyLocal - 0.33) / 0.22) * Math.PI) * 0.85
    }

    return { microIdx, microEnv, medIdx, medEnv, heavyIdx, heavyEnv }
  }

  return {
    resize() {},
    render(ctx, w, h, timeSec, _dt, opts) {
      if (!loaded || !img.naturalWidth || !img.naturalHeight) {
        ctx.fillStyle = '#04050a'
        ctx.fillRect(0, 0, w, h)
        return
      }

      const accentRgb = opts.customAccentHex ? hexToRgb(opts.customAccentHex) : null
      const cyanCol: RGB = accentRgb || [46, 242, 255]
      const magCol: RGB = [255, 59, 154]

      // Render ALL multi-layer glitch VFX onto private offscreen 1280x720 workCanvas
      wctx.globalCompositeOperation = 'source-over'
      wctx.globalAlpha = 1
      wctx.imageSmoothingEnabled = true
      wctx.fillStyle = '#04050a'
      wctx.fillRect(0, 0, WW, WH)

      const dw = WW
      const dh = WH
      const sw = img.naturalWidth
      const sh = img.naturalHeight

      const { microIdx, microEnv, medIdx, medEnv, heavyIdx, heavyEnv } = evaluateGlitchEnvelopes(timeSec)

      const drawSlice = (
        srcEl: CanvasImageSource,
        srcW: number,
        srcH: number,
        nx: number,
        ny: number,
        nw: number,
        nh: number,
        shiftX: number,
        shiftY: number,
        dstScaleW = 1,
        dstScaleH = 1,
      ) => {
        const sx = Math.max(0, Math.min(srcW - 1, nx * srcW))
        const sy = Math.max(0, Math.min(srcH - 1, ny * srcH))
        const cw = Math.max(1, Math.min(srcW - sx, nw * srcW))
        const ch = Math.max(1, Math.min(srcH - sy, nh * srcH))
        const dx = nx * dw + shiftX
        const dy = ny * dh + shiftY
        wctx.drawImage(srcEl, sx, sy, cw, ch, dx, dy, nw * dw * dstScaleW, nh * dh * dstScaleH)
      }

      // LAYER 1: Base 4A Artwork + Living Unstable HDMI Scan-Wave Horizontal Jitter
      const shakeX = heavyEnv > 0.15 ? Math.sin(timeSec * 95) * 7 * heavyEnv : 0
      wctx.drawImage(img, shakeX, 0, dw, dh)

      for (let b = 0; b < 2; b++) {
        const bandY = ((timeSec * (0.14 + b * 0.09) + b * 0.53) % 1.15) - 0.08
        const bandH = 0.032 + b * 0.022
        const strips = 6
        for (let k = 0; k < strips; k++) {
          const u = k / strips
          const wave = Math.sin(u * Math.PI) * Math.sin(timeSec * 24 + k * 1.9 + b * 4)
          const shift = wave * (5 + heavyEnv * 14)
          drawSlice(img, sw, sh, 0, bandY + (k / strips) * bandH, 1, bandH / strips, shift, 0)
        }
      }

      // LAYER 2: Real-Time RGB Chromatic Channel Splitting
      if (cyanBuf && magBuf) {
        const rgbStrength = Math.max(0.28 + 0.12 * Math.sin(timeSec * 5.2), microEnv * 0.85, medEnv * 0.95, heavyEnv)
        const rgbSplitPx = 3 + microEnv * 9 + medEnv * 14 + heavyEnv * 22
        const z = zones[(microIdx + medIdx) % zones.length]
        wctx.save()
        wctx.globalCompositeOperation = 'screen'
        wctx.globalAlpha = Math.min(0.88, 0.36 + rgbStrength * 0.52)
        drawSlice(cyanBuf, BW, BH, z.x, z.y, z.w, z.h, -rgbSplitPx, heavyEnv > 0.2 ? -2 : 0)
        drawSlice(magBuf, BW, BH, z.x, z.y, z.w, z.h, rgbSplitPx, heavyEnv > 0.2 ? 2 : 0)

        if (heavyEnv > 0.12) {
          wctx.globalAlpha = 0.72 * heavyEnv
          wctx.drawImage(cyanBuf, -rgbSplitPx * 0.85, 0, dw, dh)
          wctx.drawImage(magBuf, rgbSplitPx * 0.85, 0, dw, dh)
        }
        wctx.restore()
      }

      // LAYER 3: Micro-Twitch (Frequent 0.78s Stepped Slice Tears + Sleek Horizontal VRAM Strip Jumps!)
      if (microEnv > 0.06) {
        const qStep = Math.floor(timeSec * 18)
        const rng = mulberry32(microIdx * 4099 + qStep * 97)
        const z = zones[microIdx % zones.length]

        const nSlices = 5 + Math.floor(rng() * 4)
        for (let i = 0; i < nSlices; i++) {
          const ny = z.y + rng() * z.h
          const nh = (rng() > 0.65 ? 0.015 : 0.005) * (0.6 + rng() * 1.2)
          const nx = Math.max(0, z.x + (rng() - 0.25) * z.w * 0.5)
          const nw = Math.min(1 - nx, z.w * (0.55 + rng() * 0.8))
          const shift = (rng() - 0.5) * 62 * microEnv
          drawSlice(img, sw, sh, nx, ny, nw, nh, shift, 0)
        }

        // Sleek wide-thin VRAM signal strips (no clunky fat squares!)
        const nBlocks = 4 + Math.floor(rng() * 3)
        for (let i = 0; i < nBlocks; i++) {
          const bw = 0.05 + rng() * 0.12
          const bh = 0.008 + rng() * 0.022
          const srcX = 0.16 + rng() * 0.64
          const srcY = 0.24 + rng() * 0.56
          const dstX = (z.x + rng() * z.w) * dw
          const dstY = (z.y + rng() * z.h) * dh
          const pickWire = wireBuf && rng() > 0.62
          const pickXray = xrayBuf && !pickWire && rng() > 0.7
          const srcEl = pickWire ? wireBuf! : pickXray ? xrayBuf! : img
          const sW = pickWire || pickXray ? BW : sw
          const sH = pickWire || pickXray ? BH : sh
          wctx.drawImage(srcEl, srcX * sW, srcY * sH, bw * sW, bh * sH, dstX, dstY, bw * dw, bh * dh)
        }
      }

      // LAYER 4: Medium Architectural Tear (MPEG Datamosh Pixel-Stretch + Sleek Wireframe/X-Ray Ribbons + Interlace Comb!)
      if (medEnv > 0.06) {
        const qStep = Math.floor(timeSec * 14)
        const rng = mulberry32(medIdx * 7919 + qStep * 53)
        const z = zones[(medIdx * 3 + 1) % zones.length]

        const nSmears = 3 + Math.floor(rng() * 3)
        for (let i = 0; i < nSmears; i++) {
          const syNorm = z.y + rng() * z.h * 0.85
          const shNorm = 0.016 + rng() * 0.048
          const sxNorm = Math.max(0.12, Math.min(0.84, z.x + rng() * z.w))
          const stretchW = (0.08 + rng() * 0.22) * dw * medEnv
          const dir = rng() > 0.5 ? 1 : -1
          const dstX = sxNorm * dw + (dir < 0 ? -stretchW : 0)
          wctx.drawImage(
            img,
            sxNorm * sw,
            syNorm * sh,
            Math.max(2, sw * 0.002),
            shNorm * sh,
            dstX,
            syNorm * dh,
            stretchW,
            shNorm * dh,
          )
        }

        // 1px Interlace Field-Comb Shear
        const combY = z.y + rng() * (z.h * 0.65)
        const combH = 0.055 + rng() * 0.075
        const combX = Math.max(0.08, z.x - 0.05)
        const combW = Math.min(0.92 - combX, z.w + 0.12)
        const yPx0 = Math.floor(combY * dh)
        const yPx1 = Math.floor((combY + combH) * dh)
        const shearPx = (18 + rng() * 24) * medEnv
        for (let y = yPx0; y < yPx1; y += 3) {
          const ny = y / dh
          if (ny < 0 || ny >= 1) continue
          const dir = (((y - yPx0) / 3) | 0) % 2 === 0 ? 1 : -1
          wctx.drawImage(
            img,
            combX * sw,
            ny * sh,
            combW * sw,
            Math.max(1, (2 / dh) * sh),
            combX * dw + dir * shearPx,
            y,
            combW * dw,
            2,
          )
        }

        // Sleek horizontal/slender vertical Shader-Skin Peels (NO chunky squares!)
        if (wireBuf && xrayBuf) {
          const nPeels = 3
          for (let i = 0; i < nPeels; i++) {
            const vertical = i === 2
            const px = z.x + rng() * z.w * 0.72
            const py = z.y + rng() * z.h * 0.76
            const pw = vertical ? 0.022 + rng() * 0.036 : 0.14 + rng() * 0.24
            const ph = vertical ? 0.12 + rng() * 0.18 : 0.012 + rng() * 0.028
            const useXray = i === 0 && rng() > 0.42
            const shift = (rng() - 0.5) * 34 * medEnv
            drawSlice(useXray ? xrayBuf : wireBuf, BW, BH, px, py, pw, ph, shift, 0)
            wctx.fillStyle = rgbStr(useXray ? [255, 255, 255] : cyanCol, 0.76 * medEnv)
            wctx.fillRect(px * dw + shift, py * dh, pw * dw, 1.2)
          }
        }
      }

      // LAYER 5: Dramatic Double-Stutter "Signal Crash" Shock (Full Architectural Fracture!)
      if (heavyEnv > 0.08) {
        const qStep = Math.floor(timeSec * 20)
        const rng = mulberry32(heavyIdx * 104729 + qStep * 131)

        const bandCount = 8 + Math.floor(rng() * 5)
        for (let i = 0; i < bandCount; i++) {
          const ny = 0.12 + rng() * 0.76
          const nh = 0.007 + rng() * 0.036
          const shift = (rng() - 0.5) * 115 * heavyEnv
          const mode = rng()
          if (xrayBuf && mode > 0.78) {
            drawSlice(xrayBuf, BW, BH, 0.04, ny, 0.92, nh, shift, 0)
          } else if (wireBuf && mode > 0.54) {
            drawSlice(wireBuf, BW, BH, 0.06, ny, 0.88, nh, shift, 0)
          } else {
            drawSlice(img, sw, sh, 0, ny, 1, nh, shift, 0)
          }
          if (cyanBuf && magBuf && rng() > 0.42) {
            wctx.save()
            wctx.globalCompositeOperation = 'screen'
            wctx.globalAlpha = 0.72 * heavyEnv
            drawSlice(rng() > 0.5 ? cyanBuf : magBuf, BW, BH, 0.06, ny, 0.88, nh, shift * 1.45, 0)
            wctx.restore()
          }
        }

        for (let v = 0; v < 3; v++) {
          const vxNorm = 0.24 + rng() * 0.52
          const vwNorm = 0.012 + rng() * 0.032
          const vyNorm = 0.24 + rng() * 0.42
          const stretchH = (0.10 + rng() * 0.22) * dh * heavyEnv
          const dir = rng() > 0.5 ? 1 : -1
          wctx.drawImage(
            img,
            vxNorm * sw,
            vyNorm * sh,
            vwNorm * sw,
            Math.max(2, sh * 0.003),
            vxNorm * dw,
            vyNorm * dh + (dir < 0 ? -stretchH : 0),
            vwNorm * dw,
            stretchH,
          )
        }

        const nPkts = 10
        for (let k = 0; k < nPkts; k++) {
          const px = (0.12 + rng() * 0.76) * dw
          const py = (0.18 + rng() * 0.68) * dh
          const pw = 12 + rng() * 76
          const ph = rng() > 0.72 ? 3 : 1.5
          wctx.fillStyle = rgbStr(rng() > 0.5 ? cyanCol : rng() > 0.35 ? magCol : [245, 252, 255], 0.85 * heavyEnv)
          wctx.fillRect(px, py, pw, ph)
        }
      }

      // SINGLE ATOMIC BLIT onto the DOM <canvas> (cover-fit cleanly, ZERO backdrop-filter race!)
      const outScale = Math.max(w / WW, h / WH)
      const outW = Math.ceil(WW * outScale)
      const outH = Math.ceil(WH * outScale)
      const outX = Math.floor((w - outW) * 0.5)
      const outY = Math.floor((h - outH) * 0.5)
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(workCanvas, outX, outY, outW, outH)
    },
    dispose() {
      img.onload = null
      img.onerror = null
      cyanBuf = null
      magBuf = null
      xrayBuf = null
      wireBuf = null
    },
  }
}

export class BuiltinWallpaperController {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private sceneId: BuiltinSceneId
  private renderer: SceneRenderer
  private opts: BuiltinCanvasOptions
  private onReady?: () => void
  private raf = 0
  private lastTs = 0
  private elapsed = 0
  private disposed = false
  private resizeObs: ResizeObserver | null = null
  private readyNotified = false

  constructor(
    canvas: HTMLCanvasElement,
    sceneId: BuiltinSceneId,
    opts: BuiltinCanvasOptions,
    onReady?: () => void,
  ) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Failed to initialize 2D context for built-in wallpaper')
    this.ctx = ctx
    this.sceneId = sceneId
    this.opts = { ...opts }
    this.onReady = onReady

    this.renderer = this.createScene(sceneId)
    this.syncSize()

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.syncSize())
      this.resizeObs.observe(canvas)
    }

    this.paintFrame(0)
    if (sceneId !== 'builtin:glitch-deconstruct') {
      this.notifyReadyOnce()
    }
    this.ensureLoop()
  }

  private createScene(id: BuiltinSceneId): SceneRenderer {
    switch (id) {
      case 'builtin:pixel-obsidian':
        return createPixelObsidianScene()
      case 'builtin:pixel-citadel':
        return createPixelCitadelScene()
      case 'builtin:matrix-rain':
        return createMatrixRainScene()
      case 'builtin:glitch-deconstruct':
        return createGlitchDeconstructScene(() => {
          if (this.disposed) return
          this.paintFrame(0)
          this.notifyReadyOnce()
        })
    }
  }

  private notifyReadyOnce() {
    if (this.readyNotified || this.disposed) return
    this.readyNotified = true
    this.onReady?.()
  }

  private syncSize() {
    if (this.disposed) return
    const rect = this.canvas.getBoundingClientRect()
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const rawW = Math.max(320, Math.round((rect.width || window.innerWidth || 1280) * dpr))
    const rawH = Math.max(200, Math.round((rect.height || window.innerHeight || 720) * dpr))
    const cap = rawW > 1920 ? 1920 / rawW : 1
    const w = Math.max(320, Math.round(rawW * cap))
    const h = Math.max(200, Math.round(rawH * cap))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
      this.renderer.resize(w, h)
      this.paintFrame(0)
    }
  }

  public updateOptions(next: BuiltinCanvasOptions) {
    const accentChanged = next.customAccentHex !== this.opts.customAccentHex
    const wasPaused = this.opts.paused
    this.opts = { ...next }
    if (accentChanged) {
      this.paintFrame(0)
    }
    if (wasPaused && !this.opts.paused) {
      this.lastTs = 0
      this.ensureLoop()
    } else if (!wasPaused && this.opts.paused && this.raf) {
      cancelAnimationFrame(this.raf)
      this.raf = 0
    }
  }

  private paintFrame(dtSec: number) {
    if (this.disposed) return
    const w = this.canvas.width
    const h = this.canvas.height
    if (w < 2 || h < 2) return
    this.renderer.render(this.ctx, w, h, this.elapsed, dtSec, this.opts)
  }

  private tick = (ts: number) => {
    if (this.disposed || this.opts.paused) {
      this.raf = 0
      return
    }
    if (!this.lastTs) this.lastTs = ts
    const rawDt = Math.min(0.05, Math.max(0, (ts - this.lastTs) / 1000))
    this.lastTs = ts
    const speed = Math.max(0.1, Math.min(2.0, this.opts.speed))
    const dt = rawDt * speed
    this.elapsed += dt

    this.paintFrame(dt)
    this.raf = requestAnimationFrame(this.tick)
  }

  private ensureLoop() {
    if (this.disposed || this.opts.paused || this.raf) return
    this.lastTs = 0
    this.raf = requestAnimationFrame(this.tick)
  }

  public dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.raf) {
      cancelAnimationFrame(this.raf)
      this.raf = 0
    }
    if (this.resizeObs) {
      this.resizeObs.disconnect()
      this.resizeObs = null
    }
    this.renderer.dispose()
  }
}
