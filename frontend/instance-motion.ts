import { followValue } from 'motion-v'

const depths = new WeakMap<HTMLElement, ReturnType<typeof followValue<number>>>()

export function setInstancePress(button: HTMLElement, pressed: boolean) {
  const content = button.querySelector<HTMLElement>('.instance-content')
  if (!content?.isConnected) return
  let depth = depths.get(content)
  if (!depth) {
    if (!pressed) return
    depth = followValue<number>(0, { type: 'spring', stiffness: 475, damping: 21, mass: .75 })
    depth.on('change', (value) => {
      content.style.transform = value
        ? `translateY(${2 * value}px) scale(${1 - .015 * value})`
        : ''
    })
    depths.set(content, depth)
  }
  depth.set(pressed ? 1 : 0)
}
