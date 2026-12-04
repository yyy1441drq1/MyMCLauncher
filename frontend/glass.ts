// Displacement maps are generated locally for the two glass treatments.
const glassMouse = matchMedia(
  '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)',
)
const glassRimButton = '.hero .hero-actions button:is(.primary,.secondary):not(.danger,.stop-game)'
let heroLensReady = false

document.addEventListener('pointermove', (event) => {
  if (!glassMouse.matches || event.pointerType !== 'mouse') return
  if (!(event.target instanceof Element)) return
  const button = event.target.closest<HTMLButtonElement>(glassRimButton)
  if (!button || button.disabled) return
  const { left, top, width, height } = button.getBoundingClientRect()
  const percent = (offset: number, size: number) =>
    Math.max(0, Math.min(100, (offset / size) * 100)).toFixed(1) + '%'
  button.style.setProperty('--button-light-x', percent(event.clientX - left, width))
  button.style.setProperty('--button-light-y', percent(event.clientY - top, height))
  button.style.setProperty('--button-light-level', '100%')
})
document.addEventListener(
  'pointerleave',
  (event) => {
    if (event.target instanceof HTMLElement && event.target.matches(glassRimButton))
      event.target.style.removeProperty('--button-light-level')
  },
  true,
)
glassMouse.addEventListener('change', () => {
  for (const button of document.querySelectorAll<HTMLButtonElement>(glassRimButton))
    button.style.removeProperty('--button-light-level')
})

function glassDisplacementImage(
  width: number,
  height: number,
  scale: number,
  rimWidth: number,
  rimShift: number,
  magnification = 0,
) {
  const canvas = document.createElement('canvas')
  const resolution = 2
  canvas.width = width * resolution
  canvas.height = height * resolution
  const context = canvas.getContext('2d')
  if (!context) return ''
  const map = context.createImageData(canvas.width, canvas.height)
  const radius = Math.min(width, height) / 2
  for (let y = 0, index = 0; y < map.height; y++) {
    const dy = (y + 0.5) / resolution - height / 2
    for (let x = 0; x < map.width; x++, index += 4) {
      const px = (x + 0.5) / resolution
      const dx = px - Math.max(radius, Math.min(width - radius, px))
      const distance = Math.hypot(dx, dy)
      const t = Math.max(0, Math.min(1, 1 - (radius - distance) / rimWidth))
      const rim = t * t * (3 - 2 * t)
      const bevel = distance ? (rimShift * rim) / distance : 0
      const zoom = magnification * (1 - rim)
      map.data[index] = 255 * (0.5 - (dx * bevel + (px - width / 2) * zoom) / scale)
      map.data[index + 1] = 255 * (0.5 - (dy * (bevel + zoom)) / scale)
      map.data[index + 3] = 255
    }
  }
  context.putImageData(map, 0, 0)
  return canvas.toDataURL()
}

export function bindNavigationGlass(nav: HTMLElement) {
  const surface = nav.querySelector<HTMLElement>('.glass-surface')
  const edge = surface?.querySelector<HTMLElement>('.glass-edge')
  const filter = document.getElementById('nav-refraction')
  const image = filter?.querySelector('feImage')
  if (!surface || !edge || !filter || !image) return
  if (CSS.supports('backdrop-filter', 'url(#nav-refraction)')) {
    let width = 0
    let height = 0
    const observer = new ResizeObserver(() => {
      const nextWidth = edge.clientWidth
      const nextHeight = edge.clientHeight
      if (!nextWidth || !nextHeight || (nextWidth === width && nextHeight === height)) return
      width = nextWidth
      height = nextHeight
      const data = glassDisplacementImage(width, height, 4, 5, 1.8)
      if (!data) return
      for (const element of [filter, image]) {
        element.setAttribute('width', String(width))
        element.setAttribute('height', String(height))
      }
      image.setAttribute('href', data)
      edge.dataset.refract = ''
    })
    observer.observe(edge)
  }

  let frame = 0
  let pointerX = 0
  let pointerY = 0
  const reset = () => {
    cancelAnimationFrame(frame)
    frame = 0
    surface.style.removeProperty('--reflection-angle')
    surface.style.removeProperty('--reflection-stop')
  }
  nav.addEventListener('pointermove', (event) => {
    if (!glassMouse.matches || event.pointerType !== 'mouse') return
    if (event.target instanceof Element && event.target.closest('button[aria-current="page"]')) {
      reset()
      return
    }
    pointerX = event.clientX
    pointerY = event.clientY
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const rect = nav.getBoundingClientRect()
      const x = Math.max(-1, Math.min(1, ((pointerX - rect.left) / rect.width) * 2 - 1))
      const y = Math.max(-1, Math.min(1, ((pointerY - rect.top) / rect.height) * 2 - 1))
      surface.style.setProperty('--reflection-angle', 143 + x * 42 + 'deg')
      surface.style.setProperty('--reflection-stop', 56 + y * 12 + '%')
    })
  })
  nav.addEventListener('pointerleave', reset)
  glassMouse.addEventListener('change', reset)
}

export function bindHeroGlass(page: HTMLElement) {
  const buttons = page.querySelectorAll('.hero .hero-actions button.secondary')
  if (!buttons.length) return
  if (!heroLensReady && CSS.supports('filter', 'url(#hero-button-refraction)')) {
    const map = glassDisplacementImage(184, 54, 5, 9, 2.35, 0.022)
    const image = document.querySelector('#hero-button-refraction feImage')
    if (map && image) {
      image.setAttribute('href', map)
      heroLensReady = true
    }
  }
  for (const button of buttons) button.toggleAttribute('data-lens', heroLensReady)
}
