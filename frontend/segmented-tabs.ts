/**
 * Universal Sliding Pill Engine for all horizontal segmented controls.
 * Drives each container's ::before thumb via CSS variables (--seg-x/y/w/h)
 * so Vue and TSX VDOM patches never destroy the sliding thumb and every
 * segmented switch across the entire launcher shares identical spring physics.
 */
const SEG_SELECTOR = [
  '.home-mode-switch',
  '.home-side-tabs',
  '.account-line-tabs',
  '.version-filter-tabs',
  '.cd-source-switch',
  '.mp-platform-switch',
  '.mp-seg-tabs',
  '.se-seg',
  '.mod-library-filters',
  '.skin-sort',
  '.news-mode-switch',
  '.kb-filter-tabs',
  '.discover-tabs',
  '.mr-detail-tabs',
].join(', ')

const ACTIVE_BTN_SELECTOR =
  ':scope > button:is(.is-active, .active, [aria-pressed="true"], [aria-selected="true"])'

let started = false
let scheduled = false
const observed = new WeakSet<HTMLElement>()
let resizeObserver: ResizeObserver | undefined

function syncOne(container: HTMLElement) {
  const active = container.querySelector<HTMLElement>(ACTIVE_BTN_SELECTOR)
  if (!active || active.offsetWidth <= 0 || active.offsetHeight <= 0) return

  const x = active.offsetLeft
  const y = active.offsetTop
  const w = active.offsetWidth
  const h = active.offsetHeight

  const prevX = container.style.getPropertyValue('--seg-x')
  const prevY = container.style.getPropertyValue('--seg-y')
  const prevW = container.style.getPropertyValue('--seg-w')
  const prevH = container.style.getPropertyValue('--seg-h')

  const nextX = `${x}px`
  const nextY = `${y}px`
  const nextW = `${w}px`
  const nextH = `${h}px`

  if (prevX !== nextX) container.style.setProperty('--seg-x', nextX)
  if (prevY !== nextY) container.style.setProperty('--seg-y', nextY)
  if (prevW !== nextW) container.style.setProperty('--seg-w', nextW)
  if (prevH !== nextH) container.style.setProperty('--seg-h', nextH)

  if (!container.dataset.segReady) {
    container.dataset.segReady = '0'
    requestAnimationFrame(() => {
      if (container.isConnected && container.dataset.segReady === '0') {
        container.dataset.segReady = '1'
      }
    })
  }
}

export function syncAllSegmentedControls() {
  const containers = document.querySelectorAll<HTMLElement>(SEG_SELECTOR)
  for (const el of containers) {
    if (resizeObserver && !observed.has(el)) {
      observed.add(el)
      resizeObserver.observe(el)
    }
    syncOne(el)
  }
}

function scheduleSync() {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    syncAllSegmentedControls()
  })
}

export function startSegmentedControls() {
  if (started) return
  started = true

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target instanceof HTMLElement) syncOne(entry.target)
      }
    })
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes') {
        const target = m.target
        if (
          target instanceof HTMLElement &&
          (target.matches(SEG_SELECTOR) || target.parentElement?.matches(SEG_SELECTOR))
        ) {
          scheduleSync()
          return
        }
      } else if (m.addedNodes.length || m.removedNodes.length) {
        scheduleSync()
        return
      }
    }
  })

  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-pressed', 'aria-selected', 'class', 'data-mode', 'hidden', 'style'],
  })

  window.addEventListener('resize', scheduleSync, { passive: true })
  if (document.fonts?.ready) {
    void document.fonts.ready.then(scheduleSync)
  }
  scheduleSync()
}
