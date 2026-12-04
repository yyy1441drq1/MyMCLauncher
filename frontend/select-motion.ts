import { followValue } from 'motion-v'

const mouseHover = matchMedia('(any-hover: hover) and (any-pointer: fine)')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const SEARCH_BOX_SELECTOR = '.search-box, .skin-online-toolbar .skin-source-form'
const outlines = new WeakMap<HTMLElement, ReturnType<typeof followValue<number>>>()

function resolveHoverTarget(target: EventTarget | null): HTMLElement | null {
  if (target instanceof HTMLSelectElement) return target
  if (target instanceof HTMLElement && target.matches(SEARCH_BOX_SELECTOR)) return target
  return null
}

function isHoverTargetEnabled(target: HTMLElement): boolean {
  if (target instanceof HTMLSelectElement) return target.matches(':enabled')
  return Boolean(target.querySelector('input:enabled'))
}

function animateOutline(event: PointerEvent) {
  const target = resolveHoverTarget(event.target)
  if (!target || event.pointerType === 'touch') return
  const entering = event.type === 'pointerenter'
  if (entering && (!mouseHover.matches || !isHoverTargetEnabled(target))) return

  let outline = outlines.get(target)
  if (!outline) {
    if (!entering) return
    outline = followValue<number>(0, { type: 'spring', stiffness: 475, damping: 25, mass: .75, restDelta: .002 })
    outline.on('change', (value) => {
      if (value >= .002) target.style.setProperty('--select-hover-outline', value * 100 + '%')
      else target.style.removeProperty('--select-hover-outline')
    })
    outlines.set(target, outline)
  }

  const end = entering ? 1 : 0
  if (reducedMotion.matches) outline.jump(end)
  else outline.set(end)
}

reducedMotion.addEventListener('change', () => {
  if (!reducedMotion.matches) return
  for (const target of document.querySelectorAll<HTMLElement>('select, ' + SEARCH_BOX_SELECTOR)) {
    outlines.get(target)?.jump(mouseHover.matches && isHoverTargetEnabled(target) && target.matches(':hover') ? 1 : 0)
  }
})

document.addEventListener('pointerenter', animateOutline, { capture: true, passive: true })
document.addEventListener('pointerleave', animateOutline, { capture: true, passive: true })

function keepRoomBelowPicker(event: MouseEvent | KeyboardEvent) {
  if (event instanceof KeyboardEvent && ![' ', 'Enter', 'ArrowDown', 'ArrowUp', 'F4'].includes(event.key)) return
  const select = event.target instanceof Element ? event.target.closest('select:enabled') : null
  if (!select || innerHeight - select.getBoundingClientRect().bottom >= 96) return
  requestAnimationFrame(() => {
    if (select.matches(':open')) select.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  })
}

document.addEventListener('click', keepRoomBelowPicker)
document.addEventListener('keydown', keepRoomBelowPicker)
