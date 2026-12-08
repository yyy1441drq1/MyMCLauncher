import type { LaunchSettings } from './launcher-types'

interface PizzaCell {
  x: number
  y: number
  l: 'backing' | 'crust' | 'outline' | 'accent'
}

// Authentic 9x9 PIZZA pixel slice cells (exact match to brandLogo in icons.ts)
const PIZZA_CELLS: readonly PizzaCell[] = [
  // Obsidian core
  { x: 2, y: 1, l: 'backing' }, { x: 3, y: 2, l: 'backing' }, { x: 4, y: 2, l: 'backing' },
  { x: 2, y: 3, l: 'backing' }, { x: 4, y: 3, l: 'backing' }, { x: 5, y: 3, l: 'backing' },
  { x: 2, y: 4, l: 'backing' }, { x: 3, y: 4, l: 'backing' }, { x: 4, y: 4, l: 'backing' },
  { x: 5, y: 4, l: 'backing' }, { x: 6, y: 4, l: 'backing' },
  { x: 2, y: 5, l: 'backing' }, { x: 4, y: 5, l: 'backing' }, { x: 6, y: 5, l: 'backing' },
  { x: 1, y: 6, l: 'backing' }, { x: 2, y: 6, l: 'backing' }, { x: 3, y: 6, l: 'backing' },
  { x: 4, y: 6, l: 'backing' }, { x: 5, y: 6, l: 'backing' }, { x: 7, y: 6, l: 'backing' },
  { x: 1, y: 7, l: 'backing' }, { x: 2, y: 7, l: 'backing' },
  // Silver crust
  { x: 2, y: 0, l: 'crust' }, { x: 3, y: 0, l: 'crust' }, { x: 4, y: 0, l: 'crust' },
  { x: 3, y: 1, l: 'crust' }, { x: 4, y: 1, l: 'crust' }, { x: 5, y: 1, l: 'crust' },
  { x: 5, y: 2, l: 'crust' }, { x: 6, y: 2, l: 'crust' },
  { x: 6, y: 3, l: 'crust' }, { x: 7, y: 3, l: 'crust' },
  { x: 7, y: 4, l: 'crust' }, { x: 8, y: 4, l: 'crust' },
  { x: 7, y: 5, l: 'crust' }, { x: 8, y: 5, l: 'crust' },
  { x: 8, y: 6, l: 'crust' },
  // White V outline
  { x: 2, y: 2, l: 'outline' },
  { x: 1, y: 3, l: 'outline' }, { x: 1, y: 4, l: 'outline' }, { x: 1, y: 5, l: 'outline' },
  { x: 0, y: 6, l: 'outline' }, { x: 6, y: 6, l: 'outline' },
  { x: 0, y: 7, l: 'outline' }, { x: 3, y: 7, l: 'outline' }, { x: 4, y: 7, l: 'outline' }, { x: 5, y: 7, l: 'outline' },
  { x: 0, y: 8, l: 'outline' }, { x: 1, y: 8, l: 'outline' }, { x: 2, y: 8, l: 'outline' },
  // 3 Accent pepperoni pixels
  { x: 3, y: 3, l: 'accent' }, { x: 3, y: 5, l: 'accent' }, { x: 5, y: 5, l: 'accent' },
]

const ACCENT_PRESETS: ReadonlyArray<{ id: string; label: string; color: string }> = [
  { id: 'papaya', label: '荧光橙', color: '#ff921a' },
  { id: 'blue', label: '荧光蓝', color: '#2ef2ff' },
  { id: 'green', label: '荧光绿', color: '#bfff00' },
  { id: 'pink', label: '荧光粉', color: '#ff55be' },
]

const MOTION_CHOICES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'drs', label: 'DRS 像素速度线' },
  { id: 'aero', label: 'F1 风洞气动流线' },
  { id: 'dual', label: '双频遥测扫光' },
  { id: 'warp', label: '直道透视星速' },
  { id: 'matrix', label: '黑客帝国数字雨' },
  { id: 'static', label: '静态点阵' },
  { id: 'solid', label: '纯色无点阵' },
]

function parseAccentRgb(): [number, number, number] {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  const hex = /^#([0-9a-f]{6})$/i.exec(raw)
  if (hex) {
    const n = parseInt(hex[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(raw)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  return [255, 146, 26]
}

export interface BootGameDirHint {
  path: string
  label: string
  count: number
  roots: number
}

export interface BootExperienceOptions {
  getSettings: () => LaunchSettings | undefined
  saveSetting: (key: string, value: unknown) => Promise<void>
  previewCustomAccent: (hex: string) => void
  onOverlayChange?: (mode: 'splash' | 'onboarding' | null) => void
  getGameDirHints?: () => Promise<BootGameDirHint[]>
  mountGameDirs?: (items: BootGameDirHint[]) => Promise<void>
  pickInstallRoot?: () => Promise<unknown>
}

export interface BootExperience {
  markStateReady: (needsOnboarding: boolean) => void
  openOnboarding: () => void
  forceFinishSplash: () => void
}

export function createBootExperience(options: BootExperienceOptions): BootExperience {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let splashEl: HTMLElement | null = null
  let onboardEl: HTMLElement | null = null
  let splashTimers: ReturnType<typeof setTimeout>[] = []
  let fxFrame = 0
  let fxActive = false
  let stateReady = false
  let animDone = false
  let wantsOnboarding = false
  let splashDismissed = false
  let wizStep = 0
  let dirHints: BootGameDirHint[] = []
  let importChoice: 'yes' | 'no' = 'yes'

  const stepCount = () => 4

  function escapeHtml(value: string) {
    return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  }

  const normPath = (value: string) => value.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()

  function setOverlayMode(mode: 'splash' | 'onboarding' | null) {
    if (mode) document.documentElement.dataset.bootOverlay = mode
    else delete document.documentElement.dataset.bootOverlay
    options.onOverlayChange?.(mode)
  }

  function clearSplashTimers() {
    for (const t of splashTimers) clearTimeout(t)
    splashTimers = []
  }

  function at(ms: number, fn: () => void) {
    splashTimers.push(setTimeout(fn, ms))
  }

  function cleanupSplash() {
    clearSplashTimers()
    fxActive = false
    if (fxFrame) {
      cancelAnimationFrame(fxFrame)
      fxFrame = 0
    }
    if (splashEl) {
      splashEl.remove()
      splashEl = null
    }
  }

  function maybeExitSplash() {
    if (splashDismissed || !stateReady || !animDone) return
    splashDismissed = true
    const el = splashEl
    if (!el) {
      if (wantsOnboarding) openOnboarding()
      else setOverlayMode(null)
      return
    }
    el.classList.add('is-exiting')
    const exitDelay = reducedMotion.matches ? 60 : wantsOnboarding ? 260 : 140
    setTimeout(() => {
      cleanupSplash()
      if (wantsOnboarding) openOnboarding()
      else setOverlayMode(null)
    }, exitDelay)
  }

  function mountSplash() {
    setOverlayMode('splash')
    const section = document.createElement('section')
    section.id = 'app-boot-splash'
    section.className = 'app-boot-splash'
    section.setAttribute('role', 'status')
    section.setAttribute('aria-label', '正在启动 PIZZA')

    section.innerHTML = `
      <canvas class="boot-splash-fx" aria-hidden="true"></canvas>
      <div class="boot-splash-center">
        <div class="boot-logo-wrap">
          <div class="boot-logo-glow" aria-hidden="true"></div>
          <svg class="boot-pizza-svg" viewBox="0 0 9 9" fill="none" aria-hidden="true"></svg>
        </div>
        <div class="boot-wordmark" aria-hidden="true">
          <span class="boot-letter">P</span>
          <span class="boot-letter">I</span>
          <span class="boot-letter">Z</span>
          <span class="boot-letter">Z</span>
          <span class="boot-letter">A</span>
          <span class="boot-cursor"></span>
        </div>
        <div class="boot-rail-wrap">
          <div class="boot-rail"><div class="boot-rail-fill"></div></div>
          <div class="boot-status">初始化像素内核...</div>
        </div>
      </div>
    `
    document.body.appendChild(section)
    splashEl = section

    const svg = section.querySelector<SVGSVGElement>('.boot-pizza-svg')!
    const layerColor: Record<PizzaCell['l'], string> = {
      backing: 'var(--boot-pizza-backing)',
      crust: 'var(--boot-pizza-crust)',
      outline: 'var(--boot-pizza-outline)',
      accent: 'var(--accent)',
    }
    const cellEls: SVGRectElement[] = []
    PIZZA_CELLS.forEach((cell, idx) => {
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      rect.setAttribute('x', String(cell.x))
      rect.setAttribute('y', String(cell.y))
      rect.setAttribute('width', '1.04')
      rect.setAttribute('height', '1.04')
      rect.setAttribute('fill', layerColor[cell.l])
      rect.classList.add('boot-pizza-cell')
      rect.dataset.layer = cell.l
      rect.dataset.diag = String(cell.x + cell.y)
      rect.dataset.idx = String(idx)
      svg.appendChild(rect)
      cellEls.push(rect)
    })

    const glow = section.querySelector<HTMLElement>('.boot-logo-glow')!
    const cursor = section.querySelector<HTMLElement>('.boot-cursor')!
    const rail = section.querySelector<HTMLElement>('.boot-rail-fill')!
    const status = section.querySelector<HTMLElement>('.boot-status')!
    const letters = Array.from(section.querySelectorAll<HTMLElement>('.boot-letter'))

    // Subtle 18px dot-matrix center wake ripple canvas
    const fxCanvas = section.querySelector<HTMLCanvasElement>('.boot-splash-fx')!
    const fxCtx = fxCanvas.getContext('2d')
    const startMs = performance.now()

    function resizeFx() {
      if (!fxCtx) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.max(1, window.innerWidth)
      const h = Math.max(1, window.innerHeight)
      fxCanvas.width = Math.floor(w * dpr)
      fxCanvas.height = Math.floor(h * dpr)
      fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    function drawFx(now: number) {
      if (!fxActive || !fxCtx) return
      const w = window.innerWidth
      const h = window.innerHeight
      const t = (now - startMs) / 1000
      fxCtx.clearRect(0, 0, w, h)

      const isDark = document.documentElement.dataset.theme === 'dark'
      const baseRGB = isDark ? '255,255,255' : '0,0,0'
      const [ar, ag, ab] = parseAccentRgb()
      const GAP = 18
      const cx = w / 2
      const cy = h / 2 - 22
      const radius = t * 560
      const band = 92
      const fadeOut = Math.max(0, 1 - t * 0.7)

      for (let y = 9; y < h; y += GAP) {
        for (let x = 9; x < w; x += GAP) {
          const d = Math.hypot(x - cx, y - cy)
          const wake = reducedMotion.matches ? 0 : Math.max(0, 1 - Math.abs(d - radius) / band)
          if (wake > 0.04 && fadeOut > 0.02) {
            const a = wake * wake * fadeOut * (isDark ? 0.62 : 0.44)
            const sz = 2 + wake * 2.2
            fxCtx.fillStyle = `rgba(${ar},${ag},${ab},${a})`
            fxCtx.fillRect(x - sz / 2, y - sz / 2, sz, sz)
          } else {
            fxCtx.fillStyle = `rgba(${baseRGB},${isDark ? 0.08 : 0.07})`
            fxCtx.fillRect(x - 1, y - 1, 2, 2)
          }
        }
      }

      if (t < 2.2 && fxActive) fxFrame = requestAnimationFrame(drawFx)
    }

    resizeFx()
    fxActive = true
    fxFrame = requestAnimationFrame(drawFx)

    if (reducedMotion.matches) {
      cellEls.forEach((c) => c.classList.add('is-in'))
      letters.forEach((l) => l.classList.add('is-in'))
      glow.classList.add('is-on')
      rail.style.width = '100%'
      status.textContent = 'READY · 准备就绪'
      at(220, () => {
        animDone = true
        maybeExitSplash()
      })
      return
    }

    // S1 Pixel Matrix Assembly timeline (~1.18s crisp & snappy)
    at(30, () => {
      rail.style.width = '24%'
    })
    cellEls.forEach((cell) => {
      const layer = cell.dataset.layer
      const diag = Number(cell.dataset.diag || 0)
      let delay = 55 + diag * 22
      if (layer === 'accent') delay = 380 + (Number(cell.dataset.idx || 0) % 3) * 65
      at(delay, () => cell.classList.add('is-in'))
    })
    at(440, () => {
      glow.classList.add('is-on')
      rail.style.width = '66%'
      status.textContent = '加载实例与主题外观...'
      cursor.classList.add('is-blink')
    })
    letters.forEach((letter, i) => {
      at(470 + i * 48, () => letter.classList.add('is-in'))
    })
    at(900, () => {
      rail.style.width = '100%'
      status.textContent = 'READY · 准备就绪'
    })
    at(1180, () => {
      animDone = true
      maybeExitSplash()
    })
  }

  // =========================================================================
  // L2: Centered 4-Step Appearance Onboarding Wizard
  // =========================================================================
  function currentMotionSelection(s: LaunchSettings): string {
    if (s.background === 'solid') return 'solid'
    return s.bgMotion || 'drs'
  }

  function rootBlock() {
    const root = String(options.getSettings()?.installRoot || '')
    const item = (value: string, title: string, sub: string) => `
      <button type="button" class="ob-dir-item${normPath(value) === normPath(root) ? ' is-active' : ''}" data-ob-root="${escapeHtml(value)}">
        <span class="ob-dir-text"><strong>${escapeHtml(title)}</strong><small title="${escapeHtml(sub)}">${escapeHtml(sub)}</small></span>
      </button>`
    const rows = [item('', 'PIZZA 默认目录', '存放在 %APPDATA%\\Pizza Launcher，不占用桌面')]
    for (const hint of dirHints) rows.push(item(hint.path, `${hint.label} · ${hint.count} 个版本`, hint.path))
    if (root && !dirHints.some((hint) => normPath(hint.path) === normPath(root))) {
      const base = root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || root
      rows.push(item(root, `已选择 ${base}`, root))
    }
    rows.push(`
      <button type="button" class="ob-dir-item" data-ob-root="__pick">
        <span class="ob-dir-text"><strong>浏览其他文件夹…</strong><small>选择后自动登记并设为默认</small></span>
      </button>`)
    return `
      <div class="ob-root">
        <strong class="ob-root-title">默认安装目录</strong>
        <p class="ob-root-sub">新建的版本默认装到这里，之后可在「设置 → 工具箱 → 游戏目录」更改。</p>
        <div class="ob-dir-list ob-root-list">${rows.join('')}</div>
      </div>`
  }

  function renderWizardContent() {
    if (!onboardEl) return
    const s = options.getSettings()
    if (!s) return

    const stepNum = onboardEl.querySelector<HTMLElement>('.ob-step-num')!
    const stepTotal = onboardEl.querySelector<HTMLElement>('.ob-step-total')!
    const bars = onboardEl.querySelector<HTMLElement>('.ob-step-bars')!
    const body = onboardEl.querySelector<HTMLElement>('.ob-wiz-body')!
    const prevBtn = onboardEl.querySelector<HTMLButtonElement>('[data-ob-prev]')!
    const nextBtn = onboardEl.querySelector<HTMLButtonElement>('[data-ob-next]')!

    stepNum.textContent = String(wizStep + 1)
    stepTotal.textContent = String(stepCount())
    bars.innerHTML = Array.from({ length: stepCount() }, (_, idx) =>
      `<span class="ob-step-bar${idx <= wizStep ? ' is-done' : ''}"></span>`).join('')
    prevBtn.style.visibility = wizStep === 0 ? 'hidden' : 'visible'
    nextBtn.textContent = wizStep === stepCount() - 1 ? '完成并进入 PIZZA →' : '下一步 →'

    const isCustomAccent = /^#[0-9a-f]{6}$/i.test(s.accent)
    const activeAccent = s.accent === 'orange' ? 'papaya' : s.accent
    const customHex = isCustomAccent ? s.accent : '#7c5cff'
    const navPos = s.navPosition === 'bottom' ? 'bottom' : 'top'
    const motionVal = currentMotionSelection(s)

    if (wizStep === 0) {
      body.innerHTML = `
        <div class="ob-head">
          <h2>选择明暗主题与强调色</h2>
          <p>点击即可实时预览背景、按钮与点阵的配色质感，之后随时可在设置修改。</p>
        </div>
        <div class="ob-sections">
          <div class="ob-field">
            <div class="ob-label">外观主题</div>
            <div class="ob-theme-cards">
              <button type="button" class="ob-theme-card ${s.theme === 'light' ? 'is-active' : ''}" data-ob-theme="light">
                <div class="ob-theme-mini light"><span class="ob-mini-bar"></span><span class="ob-mini-pill"></span></div>
                <span>浅色</span>
              </button>
              <button type="button" class="ob-theme-card ${s.theme === 'dark' ? 'is-active' : ''}" data-ob-theme="dark">
                <div class="ob-theme-mini dark"><span class="ob-mini-bar"></span><span class="ob-mini-pill"></span></div>
                <span>深色</span>
              </button>
              <button type="button" class="ob-theme-card ${s.theme === 'system' ? 'is-active' : ''}" data-ob-theme="system">
                <div class="ob-theme-mini system"><span class="ob-mini-bar"></span><span class="ob-mini-pill"></span></div>
                <span>跟随系统</span>
              </button>
            </div>
          </div>
          <div class="ob-field">
            <div class="ob-label">品牌强调色</div>
            <div class="ob-accent-grid">
              ${ACCENT_PRESETS.map(
                (item) => `
                  <button type="button" class="ob-accent-pill ${activeAccent === item.id ? 'is-active' : ''}" data-ob-accent="${item.id}">
                    <i class="ob-accent-dot" style="background:${item.color}"></i>
                    <span>${item.label}</span>
                  </button>
                `,
              ).join('')}
              <label class="ob-accent-pill ob-custom-picker ${isCustomAccent ? 'is-active' : ''}" title="自定义强调色">
                <i class="ob-accent-dot" style="background:${isCustomAccent ? customHex : 'conic-gradient(#ff921a,#bfff00,#2ef2ff,#ff55be,#ff921a)'}"></i>
                <span>${isCustomAccent ? customHex.toUpperCase() : '自定义'}</span>
                <input type="color" data-ob-custom-accent value="${customHex}" aria-label="自定义强调色" />
              </label>
            </div>
          </div>
        </div>
      `
    } else if (wizStep === 1) {
      body.innerHTML = `
        <div class="ob-head">
          <h2>挑一个顺手的导航栏位置</h2>
          <p>底部悬浮适合快捷切换，顶部居中可释放更多下方浏览空间。</p>
        </div>
        <div class="ob-nav-cards">
          <button type="button" class="ob-nav-card ${navPos === 'bottom' ? 'is-active' : ''}" data-ob-nav="bottom">
            <div class="ob-nav-wire is-bottom" aria-hidden="true"></div>
            <div class="ob-nav-txt">
              <strong>底部悬浮</strong>
              <small>现代悬浮胶囊导航</small>
            </div>
          </button>
          <button type="button" class="ob-nav-card ${navPos === 'top' ? 'is-active' : ''}" data-ob-nav="top">
            <div class="ob-nav-wire is-top" aria-hidden="true"></div>
            <div class="ob-nav-txt">
              <strong>顶部居中</strong>
              <small>释放底部浏览视野</small>
            </div>
          </button>
        </div>
      `
    } else if (wizStep === 2) {
      body.innerHTML = `
        <div class="ob-head">
          <h2>选择背景点阵动效</h2>
          <p>低功耗实时绘制，窗口失焦或开启系统减少动效时自动暂停。</p>
        </div>
        <div class="ob-motion-chips">
          ${MOTION_CHOICES.map(
            (m) => `
              <button type="button" class="ob-motion-chip ${motionVal === m.id ? 'is-active' : ''}" data-ob-motion="${m.id}">
                ${m.label}
              </button>
            `,
          ).join('')}
        </div>
      `
    } else if (dirHints.length) {
      body.innerHTML = `
        <div class="ob-head">
          <h2>检测到 ${dirHints.length} 个已有游戏目录</h2>
          <p>添加后可直接启动，不复制也不删除你的文件。</p>
        </div>
        <div class="ob-sections">
          <div class="ob-dir-list">
            ${dirHints.map(
              (hint) => `
                <div class="ob-dir-item is-static">
                  <span class="ob-dir-text">
                    <strong>${escapeHtml(hint.label)} · ${hint.count} 个版本</strong>
                    <small title="${escapeHtml(hint.path)}">${escapeHtml(hint.path)}</small>
                  </span>
                </div>
              `,
            ).join('')}
          </div>
          <div class="ob-nav-cards">
            <button type="button" class="ob-nav-card ${importChoice === 'yes' ? 'is-active' : ''}" data-ob-import="yes">
              <div class="ob-nav-txt"><strong>现在添加</strong><small>立即出现在「版本选择」</small></div>
            </button>
            <button type="button" class="ob-nav-card ${importChoice === 'no' ? 'is-active' : ''}" data-ob-import="no">
              <div class="ob-nav-txt"><strong>以后再说</strong><small>可在设置里随时添加</small></div>
            </button>
          </div>
        </div>
        ${rootBlock()}
      `
    } else {
      body.innerHTML = `
        <div class="ob-head">
          <h2>未检测到已有游戏目录</h2>
          <p>之后可以在「设置 → 工具箱 → 游戏目录」里添加。</p>
        </div>
        ${rootBlock()}
      `
    }
  }

  function closeOnboarding(persistDone: boolean) {
    if (persistDone) {
      void options.saveSetting('onboardingDone', true).catch(() => {})
    }
    const el = onboardEl
    if (!el) {
      setOverlayMode(null)
      return
    }
    el.classList.add('is-exiting')
    setTimeout(() => {
      el.remove()
      if (onboardEl === el) onboardEl = null
      setOverlayMode(null)
    }, reducedMotion.matches ? 60 : 280)
  }

  function openOnboarding() {
    if (onboardEl) return
    wizStep = 0
    setOverlayMode('onboarding')

    const section = document.createElement('section')
    section.id = 'app-onboarding'
    section.className = 'app-onboarding'
    section.setAttribute('role', 'dialog')
    section.setAttribute('aria-modal', 'true')
    section.setAttribute('aria-label', '首次自定义外观引导')

    section.innerHTML = `
      <div class="ob-wizard-card">
        <div class="ob-top-row">
          <span class="ob-eyebrow"><i aria-hidden="true"></i>STEP <span class="ob-step-num">1</span> / <span class="ob-step-total">4</span></span>
          <button type="button" class="ob-ghost-btn" data-ob-skip>跳过设置</button>
        </div>
        <div class="ob-step-bars" aria-hidden="true">
          <span class="ob-step-bar is-done"></span>
          <span class="ob-step-bar"></span>
          <span class="ob-step-bar"></span>
          <span class="ob-step-bar"></span>
        </div>
        <div class="ob-wiz-body"></div>
        <div class="ob-footer">
          <button type="button" class="ob-ghost-btn" data-ob-prev style="visibility:hidden">← 上一步</button>
          <button type="button" class="primary ob-next-btn" data-ob-next>下一步 →</button>
        </div>
      </div>
    `

    section.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null
      if (!target) return

      const themeBtn = target.closest<HTMLElement>('[data-ob-theme]')
      if (themeBtn?.dataset.obTheme) {
        void options.saveSetting('theme', themeBtn.dataset.obTheme).then(() => renderWizardContent())
        return
      }

      const accentBtn = target.closest<HTMLElement>('[data-ob-accent]')
      if (accentBtn?.dataset.obAccent) {
        void options.saveSetting('accent', accentBtn.dataset.obAccent).then(() => renderWizardContent())
        return
      }

      const navBtn = target.closest<HTMLElement>('[data-ob-nav]')
      if (navBtn?.dataset.obNav) {
        void options.saveSetting('navPosition', navBtn.dataset.obNav).then(() => renderWizardContent())
        return
      }

      const motionBtn = target.closest<HTMLElement>('[data-ob-motion]')
      if (motionBtn?.dataset.obMotion) {
        const val = motionBtn.dataset.obMotion
        if (val === 'solid') {
          void options.saveSetting('background', 'solid').then(() => renderWizardContent())
        } else {
          void options
            .saveSetting('background', 'glass')
            .then(() => options.saveSetting('bgMotion', val))
            .then(() => renderWizardContent())
        }
        return
      }

      const importBtn = target.closest<HTMLElement>('[data-ob-import]')
      if (importBtn?.dataset.obImport === 'yes' || importBtn?.dataset.obImport === 'no') {
        importChoice = importBtn.dataset.obImport
        renderWizardContent()
        return
      }

      const rootBtn = target.closest<HTMLElement>('[data-ob-root]')
      if (rootBtn) {
        const value = rootBtn.dataset.obRoot || ''
        if (value === '__pick') {
          void Promise.resolve(options.pickInstallRoot?.()).then(() => renderWizardContent()).catch(() => {})
          return
        }
        const hint = dirHints.find((entry) => normPath(entry.path) === normPath(value))
        const mount = hint && options.mountGameDirs ? options.mountGameDirs([hint]) : undefined
        void Promise.resolve(mount)
          .then(() => options.saveSetting('installRoot', value))
          .then(() => renderWizardContent())
          .catch(() => {})
        return
      }

      if (target.closest('[data-ob-skip]')) {
        closeOnboarding(true)
        return
      }
      if (target.closest('[data-ob-prev]')) {
        if (wizStep > 0) {
          wizStep -= 1
          renderWizardContent()
        }
        return
      }
      if (target.closest('[data-ob-next]')) {
        if (wizStep < stepCount() - 1) {
          wizStep += 1
          renderWizardContent()
        } else if (importChoice === 'yes' && dirHints.length && options.mountGameDirs) {
          void options.mountGameDirs(dirHints).then(() => closeOnboarding(true), () => closeOnboarding(true))
        } else closeOnboarding(true)
      }
    })

    section.addEventListener('input', (event) => {
      const input = event.target
      if (input instanceof HTMLInputElement && input.matches('[data-ob-custom-accent]')) {
        const color = input.value.toLowerCase()
        if (/^#[0-9a-f]{6}$/i.test(color)) {
          options.previewCustomAccent(color)
          const label = input.closest('.ob-custom-picker')
          const dot = label?.querySelector<HTMLElement>('.ob-accent-dot')
          const span = label?.querySelector('span')
          if (dot) dot.style.background = color
          if (span) span.textContent = color.toUpperCase()
        }
      }
    })

    section.addEventListener('change', (event) => {
      const input = event.target
      if (input instanceof HTMLInputElement && input.matches('[data-ob-custom-accent]')) {
        const color = input.value.toLowerCase()
        if (/^#[0-9a-f]{6}$/i.test(color)) {
          void options.saveSetting('accent', color).then(() => renderWizardContent())
        }
      }
    })

    document.body.appendChild(section)
    onboardEl = section
    renderWizardContent()
    requestAnimationFrame(() => section.classList.add('is-visible'))
    void options.getGameDirHints?.().then((list) => {
      dirHints = list
      if (onboardEl === section) renderWizardContent()
    }).catch(() => {})
  }

  mountSplash()

  return {
    markStateReady(needsOnboarding: boolean) {
      stateReady = true
      wantsOnboarding = needsOnboarding
      if (!needsOnboarding) {
        // Returning users get an instant cold start without waiting for the 1.2s splash sequence
        animDone = true
        const rail = splashEl?.querySelector<HTMLElement>('.boot-rail-fill')
        if (rail) rail.style.width = '100%'
      }
      maybeExitSplash()
    },
    openOnboarding() {
      cleanupSplash()
      splashDismissed = true
      openOnboarding()
    },
    forceFinishSplash() {
      animDone = true
      stateReady = true
      maybeExitSplash()
    },
  }
}
