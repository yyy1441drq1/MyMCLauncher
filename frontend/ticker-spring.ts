/**
 * Motion-style RK4 2nd-order physical spring controller for Home Instance Ticker circles.
 * Parameters match the "A · Motion (Framer Motion)" preset:
 *   stiffness: 460, damping: 17, mass: 0.85
 * Uses event delegation + automatic idle RAF sleep (0% idle CPU).
 */

interface SpringState {
  s: number
  vs: number
  ts: number
  ty: number
  vty: number
  tty: number
  ico: number
  vIco: number
  tIco: number
  hovered: boolean
  pressed: boolean
}

const STIFFNESS = 460
const DAMPING = 17
const MASS = 0.85
const EPS_POS = 0.0005
const EPS_VEL = 0.001

const SELECTOR = '.home-instance-ticker .home-instance-option'

function stepSpring(pos: number, vel: number, target: number, dt: number): [number, number] {
  // Semi-implicit / RK2 midpoint integration for rock-solid stability
  const a1 = (-STIFFNESS * (pos - target) - DAMPING * vel) / MASS
  const vMid = vel + a1 * (dt * 0.5)
  const pMid = pos + vel * (dt * 0.5)
  const a2 = (-STIFFNESS * (pMid - target) - DAMPING * vMid) / MASS
  const nextVel = vel + a2 * dt
  const nextPos = pos + vMid * dt
  return [nextPos, nextVel]
}

export function attachTickerSprings(container: HTMLElement) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const states = new Map<HTMLElement, SpringState>()
  let rafId = 0
  let lastTs = 0

  function getState(el: HTMLElement): SpringState {
    let st = states.get(el)
    if (!st) {
      st = {
        s: 1,
        vs: 0,
        ts: 1,
        ty: 0,
        vty: 0,
        tty: 0,
        ico: 1,
        vIco: 0,
        tIco: 1,
        hovered: false,
        pressed: false,
      }
      states.set(el, st)
    }
    return st
  }

  function applyTargets(st: SpringState) {
    if (st.pressed) {
      st.ts = 0.82
      st.tty = 1.5
      st.tIco = 0.9
    } else if (st.hovered) {
      st.ts = 1.15
      st.tty = -1.5
      st.tIco = 1.1
    } else {
      st.ts = 1
      st.tty = 0
      st.tIco = 1
    }
  }

  function wake() {
    if (rafId || reducedMotion.matches) return
    lastTs = performance.now()
    rafId = requestAnimationFrame(tick)
  }

  function tick(now: number) {
    rafId = 0
    const dt = Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000))
    lastTs = now

    let anyActive = false
    for (const [el, st] of states.entries()) {
      if (!el.isConnected) {
        states.delete(el)
        continue
      }

      ;[st.s, st.vs] = stepSpring(st.s, st.vs, st.ts, dt)
      ;[st.ty, st.vty] = stepSpring(st.ty, st.vty, st.tty, dt)
      ;[st.ico, st.vIco] = stepSpring(st.ico, st.vIco, st.tIco, dt)

      const settled =
        Math.abs(st.s - st.ts) < EPS_POS &&
        Math.abs(st.vs) < EPS_VEL &&
        Math.abs(st.ty - st.tty) < EPS_POS &&
        Math.abs(st.vty) < EPS_VEL &&
        Math.abs(st.ico - st.tIco) < EPS_POS &&
        Math.abs(st.vIco) < EPS_VEL

      if (settled) {
        st.s = st.ts
        st.vs = 0
        st.ty = st.tty
        st.vty = 0
        st.ico = st.tIco
        st.vIco = 0
        if (!st.hovered && !st.pressed && st.s === 1 && st.ty === 0 && st.ico === 1) {
          el.style.transform = ''
          const art = el.querySelector<HTMLElement>('.ticker-art-wrap > .library-art')
          if (art) art.style.transform = ''
          states.delete(el)
          continue
        }
      } else {
        anyActive = true
      }

      el.style.transform = `translate3d(0, ${st.ty.toFixed(2)}px, 0) scale(${st.s.toFixed(4)})`
      const art = el.querySelector<HTMLElement>('.ticker-art-wrap > .library-art')
      if (art) art.style.transform = `scale(${st.ico.toFixed(4)}) translateZ(0)`
    }

    if (anyActive) {
      rafId = requestAnimationFrame(tick)
    }
  }

  function findOption(target: EventTarget | null): HTMLElement | null {
    return target instanceof Element ? target.closest<HTMLElement>(SELECTOR) : null
  }

  const onPointerOver = (e: PointerEvent) => {
    const el = findOption(e.target)
    if (!el || el.contains(e.relatedTarget as Node | null)) return
    const st = getState(el)
    st.hovered = true
    applyTargets(st)
    wake()
  }

  const onPointerOut = (e: PointerEvent) => {
    const el = findOption(e.target)
    if (!el || el.contains(e.relatedTarget as Node | null)) return
    const st = getState(el)
    st.hovered = false
    st.pressed = false
    applyTargets(st)
    wake()
  }

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    const el = findOption(e.target)
    if (!el || (el as HTMLButtonElement).disabled) return
    const st = getState(el)
    st.pressed = true
    applyTargets(st)
    wake()
  }

  const onPointerUp = (e: PointerEvent) => {
    const el = findOption(e.target)
    if (el) {
      const st = getState(el)
      if (st.pressed) {
        st.pressed = false
        // Natural Motion spring release velocity kick
        st.vs += 3.8
        st.vIco += 3.2
        applyTargets(st)
        wake()
      }
    }
    // Release any other pressed option if pointer moved off before up
    for (const st of states.values()) {
      if (st.pressed) {
        st.pressed = false
        applyTargets(st)
        wake()
      }
    }
  }

  const onFocusIn = (e: FocusEvent) => {
    const el = findOption(e.target)
    if (!el || !el.matches(':focus-visible')) return
    const st = getState(el)
    st.hovered = true
    applyTargets(st)
    wake()
  }

  const onFocusOut = (e: FocusEvent) => {
    const el = findOption(e.target)
    if (!el) return
    const st = getState(el)
    if (!el.matches(':hover')) {
      st.hovered = false
      st.pressed = false
      applyTargets(st)
      wake()
    }
  }

  container.addEventListener('pointerover', onPointerOver)
  container.addEventListener('pointerout', onPointerOut)
  container.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  container.addEventListener('focusin', onFocusIn)
  container.addEventListener('focusout', onFocusOut)

  return () => {
    if (rafId) cancelAnimationFrame(rafId)
    container.removeEventListener('pointerover', onPointerOver)
    container.removeEventListener('pointerout', onPointerOut)
    container.removeEventListener('pointerdown', onPointerDown)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    container.removeEventListener('focusin', onFocusIn)
    container.removeEventListener('focusout', onFocusOut)
    states.clear()
  }
}
