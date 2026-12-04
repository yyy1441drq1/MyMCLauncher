export type BgMotionMode = 'drs' | 'matrix' | 'aero' | 'dual' | 'warp' | 'static'

interface MatrixDrop {
  col: number
  head: number
  speed: number
  len: number
  alpha: number
  glyphs: string[]
  mutateClock: number
}

const MATRIX_KATAKANA = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ'
const MATRIX_OTHER = '0123456789:・."=*+-<>¦'
const MATRIX_GLYPHS = MATRIX_KATAKANA + MATRIX_OTHER
const randomGlyph = () => MATRIX_GLYPHS[Math.floor(Math.random() * MATRIX_GLYPHS.length)]
const isKatakana = (ch: string) => ch >= 'ｱ' && ch <= 'ﾝ'

interface Streak {
  row: number
  x: number
  len: number
  speed: number
  accent: boolean
  alpha: number
}

interface WarpStar {
  angle: number
  dist: number
  speed: number
  accent: boolean
}

const GAP = 18

function parseCssColorToRgb(color: string, fallback: string): string {
  const probe = color.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(probe)
  if (hex) {
    const raw = hex[1]
    if (raw.length === 3) {
      const r = parseInt(raw[0] + raw[0], 16)
      const g = parseInt(raw[1] + raw[1], 16)
      const b = parseInt(raw[2] + raw[2], 16)
      return `${r}, ${g}, ${b}`
    }
    const r = parseInt(raw.slice(0, 2), 16)
    const g = parseInt(raw.slice(2, 4), 16)
    const b = parseInt(raw.slice(4, 6), 16)
    return `${r}, ${g}, ${b}`
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(probe)
  if (rgb) return `${rgb[1]}, ${rgb[2]}, ${rgb[3]}`
  return fallback
}

export function createDotMatrix(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return { configure: () => {}, destroy: () => {} }

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let mode: BgMotionMode = 'drs'
  let active = true
  let frame = 0
  let width = 0
  let height = 0
  let cols = 0
  let rows = 0
  let dpr = 1
  let last = performance.now()
  let elapsed = 0
  let isDark = false
  let accentRGB = '255, 98, 0'
  let accentTextRGB = '224, 82, 0'

  const mouse = { x: -999, y: -999, active: false }
  let streaks: Streak[] = []
  let warpStars: WarpStar[] = []
  let matrixDrops: MatrixDrop[] = []

  function spawnMatrixDrop(col: number, randomStart: boolean): MatrixDrop {
    const len = 8 + Math.floor(Math.random() * 13)
    return {
      col,
      head: randomStart
        ? Math.random() * (Math.max(1, rows) + len) - len * 0.5
        : -2 - Math.random() * Math.max(8, rows * 0.45),
      speed: 5 + Math.random() * 8,
      len,
      alpha: 0.46 + Math.random() * 0.44,
      glyphs: Array.from({ length: len }, randomGlyph),
      mutateClock: Math.random() * 0.12,
    }
  }

  function readThemeTokens() {
    const rootStyle = getComputedStyle(document.documentElement)
    isDark = document.documentElement.dataset.theme === 'dark'
    const rawAccent = rootStyle.getPropertyValue('--accent') || '#ff921a'
    const rawAccentText = rootStyle.getPropertyValue('--accent-text') || rawAccent
    accentRGB = parseCssColorToRgb(rawAccent, '255, 146, 26')
    accentTextRGB = parseCssColorToRgb(rawAccentText, accentRGB)
  }

  function spawnWarpStar(randomDist = false): WarpStar {
    const angle = Math.random() * Math.PI * 2
    const maxD = Math.max(width, height) * 0.6
    const dist = randomDist ? Math.random() * maxD : 18 + Math.random() * 44
    return {
      angle,
      dist,
      speed: 70 + Math.random() * 170,
      accent: Math.random() < 0.55,
    }
  }

  function seedParticles() {
    streaks = Array.from({ length: 18 }, () => ({
      row: Math.floor(Math.random() * Math.max(1, rows)),
      x: Math.random() * Math.max(1, width),
      len: 4 + Math.floor(Math.random() * 8),
      speed: 190 + Math.random() * 280,
      accent: Math.random() < 0.65,
      alpha: 0.32 + Math.random() * 0.45,
    }))
    warpStars = Array.from({ length: 110 }, () => spawnWarpStar(true))
    const dropCols: number[] = []
    for (let c = 0; c < cols; c++) {
      if (Math.random() < 0.62) dropCols.push(c)
    }
    matrixDrops = dropCols.map((c) => spawnMatrixDrop(c, true))
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    width = window.innerWidth
    height = window.innerHeight
    canvas.width = Math.max(1, Math.floor(width * dpr))
    canvas.height = Math.max(1, Math.floor(height * dpr))
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
    cols = Math.ceil(width / GAP) + 1
    rows = Math.ceil(height / GAP) + 1
    seedParticles()
    if (mode === 'static' || reducedMotion.matches) drawStatic()
  }

  function drawBaseDots(baseRGB: string, baseAlpha: number) {
    ctx!.fillStyle = `rgba(${baseRGB}, ${baseAlpha})`
    for (let r = 0; r < rows; r++) {
      const y = r * GAP + 9
      for (let c = 0; c < cols; c++) {
        ctx!.fillRect(c * GAP + 8, y - 1, 2, 2)
      }
    }
  }

  function drawStatic() {
    readThemeTokens()
    ctx!.clearRect(0, 0, width, height)
    if (!active) return
    const baseRGB = isDark ? '255, 255, 255' : '0, 0, 0'
    const baseAlpha = isDark ? 0.095 : 0.085
    drawBaseDots(baseRGB, baseAlpha)
  }

  function tick(now: number) {
    frame = 0
    if (!active || mode === 'static' || reducedMotion.matches || document.hidden) return

    const dt = Math.min((now - last) / 1000, 0.05)
    last = now
    elapsed += dt

    const baseRGB = isDark ? '255, 255, 255' : '0, 0, 0'
    const baseAlpha = isDark ? 0.095 : 0.085
    ctx!.clearRect(0, 0, width, height)

    if (mode === 'drs') {
      drawBaseDots(baseRGB, baseAlpha)
      for (const s of streaks) {
        s.x += s.speed * dt
        if (s.x - s.len * GAP > width + 40) {
          s.x = -30 - Math.random() * 140
          s.row = Math.floor(Math.random() * Math.max(1, rows))
          s.len = 4 + Math.floor(Math.random() * 8)
          s.speed = 190 + Math.random() * 280
          s.accent = Math.random() < 0.65
        }
        const y = s.row * GAP + 9
        const headCol = Math.floor(s.x / GAP)
        for (let i = 0; i < s.len; i++) {
          const col = headCol - i
          if (col < 0 || col >= cols) continue
          const x = col * GAP + 9
          const fade = 1 - i / s.len
          const a = fade * fade * s.alpha
          ctx!.fillStyle = i === 0
            ? `rgba(${baseRGB}, ${Math.min(0.95, a + 0.3)})`
            : s.accent
              ? `rgba(${accentRGB}, ${a})`
              : `rgba(${baseRGB}, ${a * 0.55})`
          const sz = i === 0 ? 3.5 : i < 3 ? 2.5 : 2
          ctx!.fillRect(x - sz / 2, y - sz / 2, sz, sz)
        }
      }
    } else if (mode === 'matrix') {
      drawBaseDots(baseRGB, baseAlpha * 0.42)
      ctx!.font = '700 12px Consolas, "MS Gothic", Inter, monospace'
      ctx!.textAlign = 'center'
      ctx!.textBaseline = 'middle'
      for (let idx = 0; idx < matrixDrops.length; idx++) {
        const drop = matrixDrops[idx]
        drop.head += drop.speed * dt
        drop.mutateClock -= dt
        if (drop.mutateClock <= 0) {
          drop.mutateClock = 0.05 + Math.random() * 0.1
          const slot = Math.floor(Math.random() * drop.glyphs.length)
          drop.glyphs[slot] = randomGlyph()
        }
        const headRow = Math.floor(drop.head)
        if (headRow - drop.len > rows + 2) {
          matrixDrops[idx] = spawnMatrixDrop(drop.col, false)
          continue
        }
        const x = drop.col * GAP + 9
        for (let i = 0; i < drop.len; i++) {
          const r = headRow - i
          if (r < 0 || r >= rows) continue
          const y = r * GAP + 9
          const fade = 1 - i / drop.len
          let a = isDark
            ? (i === 1 ? Math.min(0.95, drop.alpha + 0.16) : fade * fade * drop.alpha)
            : (i === 1 ? drop.alpha * 0.56 : fade * fade * drop.alpha * 0.44)
          if (mouse.active) {
            const dist = Math.hypot(x - mouse.x, y - mouse.y)
            if (dist < 96) {
              const boost = (1 - dist / 96) * (isDark ? 0.45 : 0.28)
              a = Math.min(isDark ? 0.98 : 0.82, a + boost)
              if (Math.random() < 0.14) drop.glyphs[i] = randomGlyph()
            }
          }
          const ch = drop.glyphs[i]
          const mirror = isKatakana(ch)
          ctx!.save()
          if (i === 0) {
            if (isDark) {
              ctx!.shadowColor = `rgba(${accentRGB}, 0.9)`
              ctx!.shadowBlur = 8
              ctx!.fillStyle = `rgba(245, 255, 245, ${Math.min(0.98, a + 0.4)})`
            } else {
              ctx!.shadowColor = `rgba(${accentRGB}, 0.35)`
              ctx!.shadowBlur = 5
              ctx!.fillStyle = `rgba(${accentTextRGB}, ${Math.min(0.76, drop.alpha * 0.78)})`
            }
          } else {
            ctx!.fillStyle = isDark
              ? `rgba(${accentRGB}, ${a})`
              : `rgba(${accentTextRGB}, ${a})`
          }
          if (mirror) {
            ctx!.translate(x, y)
            ctx!.scale(-1, 1)
            ctx!.fillText(ch, 0, 0)
          } else {
            ctx!.fillText(ch, x, y)
          }
          ctx!.restore()
        }
      }
    } else if (mode === 'aero') {
      for (let r = 0; r < rows; r++) {
        const y = r * GAP + 9
        for (let c = 0; c < cols; c++) {
          const x = c * GAP + 9
          let deflect = 0
          let wake = 0
          if (mouse.active) {
            const dx = x - mouse.x
            const dy = y - mouse.y
            const d = Math.hypot(dx, dy)
            if (d < 125) {
              const f = 1 - d / 125
              deflect = (dy >= 0 ? 1 : -1) * f * f * 22
              wake = f * f * 0.72
            } else if (dx > 0 && dx < 240 && Math.abs(dy) < 52) {
              const wf = (1 - dx / 240) * (1 - Math.abs(dy) / 52)
              wake = wf * 0.5
            }
          }
          const waveY = Math.sin(x * 0.012 - elapsed * 6) * 14 + deflect
          const band = Math.abs((((y + waveY) % 72) + 72) % 72 - 36)
          let boost = wake
          let useAccent = wake > 0.16
          let sz = 1.8
          if (band < 11) {
            const p = (Math.sin(x * 0.008 - elapsed * 9 + r * 0.3) + 1) * 0.5
            const f = (1 - band / 11) * p
            if (f > 0.24) {
              boost = Math.max(boost, f * 0.8)
              if (p > 0.58) useAccent = true
              sz = 2 + f * 1.6
            }
          }
          ctx!.fillStyle = useAccent
            ? `rgba(${accentRGB}, ${Math.min(1, baseAlpha + boost)})`
            : `rgba(${baseRGB}, ${Math.min(0.8, baseAlpha + boost)})`
          ctx!.fillRect(x - sz / 2, y - sz / 2, sz, sz)
        }
      }
    } else if (mode === 'dual') {
      const w1 = ((elapsed * 0.48) % 1.9) - 0.45
      const w2 = 1.45 - ((elapsed * 0.34 + 0.6) % 1.9)
      for (let r = 0; r < rows; r++) {
        const y = r * GAP + 9
        const ny = y / Math.max(1, height)
        for (let c = 0; c < cols; c++) {
          const x = c * GAP + 9
          const nx = x / Math.max(1, width)
          const d1 = Math.abs(nx * 0.78 + ny * 0.22 - w1)
          const d2 = Math.abs(nx * 0.68 - ny * 0.32 + 0.25 - w2)
          const f1 = d1 < 0.1 ? Math.pow(1 - d1 / 0.1, 2) : 0
          const f2 = d2 < 0.09 ? Math.pow(1 - d2 / 0.09, 2) : 0
          const sz = 1.8 + Math.max(f1, f2) * 1.9
          ctx!.fillStyle = f1 > 0.12
            ? `rgba(${accentRGB}, ${Math.min(1, baseAlpha + f1 * 0.88)})`
            : `rgba(${baseRGB}, ${Math.min(0.75, baseAlpha + f2 * 0.5)})`
          ctx!.fillRect(x - sz / 2, y - sz / 2, sz, sz)
        }
      }
    } else if (mode === 'warp') {
      drawBaseDots(baseRGB, baseAlpha * 0.8)
      const cx = width * 0.5
      const cy = height * 0.48
      const maxD = Math.hypot(cx, cy)
      for (let i = 0; i < warpStars.length; i++) {
        const st = warpStars[i]
        const accel = 1 + (st.dist / Math.max(1, maxD)) * 4.2
        st.dist += st.speed * accel * dt
        if (st.dist > maxD + 40) {
          warpStars[i] = spawnWarpStar(false)
          continue
        }
        const progress = st.dist / Math.max(1, maxD)
        const alpha = Math.min(0.92, Math.max(0, (progress - 0.14) * 1.3))
        if (alpha <= 0.02) continue
        const x = cx + Math.cos(st.angle) * st.dist
        const y = cy + Math.sin(st.angle) * st.dist
        const gx = Math.round((x - 9) / GAP) * GAP + 9
        const gy = Math.round((y - 9) / GAP) * GAP + 9
        const sz = progress > 0.65 ? 4 : progress > 0.35 ? 3 : 2
        ctx!.fillStyle = st.accent
          ? `rgba(${accentRGB}, ${alpha})`
          : `rgba(${baseRGB}, ${alpha * 0.75})`
        ctx!.fillRect(gx - sz / 2, gy - sz / 2, sz, sz)
      }
    }

    frame = requestAnimationFrame(tick)
  }

  function start() {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    readThemeTokens()
    if (!active) {
      ctx!.clearRect(0, 0, width, height)
      return
    }
    if (mode === 'static' || reducedMotion.matches) {
      drawStatic()
      return
    }
    if (!document.hidden) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  const onMove = (e: PointerEvent) => {
    mouse.x = e.clientX
    mouse.y = e.clientY
    mouse.active = true
  }
  const onLeave = () => { mouse.active = false }
  const onVisibility = () => {
    if (document.hidden) {
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
    } else {
      start()
    }
  }

  window.addEventListener('resize', resize)
  window.addEventListener('pointermove', onMove, { passive: true })
  window.addEventListener('pointerleave', onLeave)
  document.addEventListener('visibilitychange', onVisibility)
  reducedMotion.addEventListener('change', start)
  resize()

  return {
    configure(nextMode: string | undefined, enabled: boolean) {
      const valid: BgMotionMode[] = ['drs', 'matrix', 'aero', 'dual', 'warp', 'static']
      mode = valid.includes(nextMode as BgMotionMode) ? (nextMode as BgMotionMode) : 'drs'
      active = enabled
      start()
    },
    destroy() {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerleave', onLeave)
      document.removeEventListener('visibilitychange', onVisibility)
      reducedMotion.removeEventListener('change', start)
    },
  }
}
