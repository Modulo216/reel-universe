export type ViewName = 'radar' | 'relay' | 'library'
export type Direction = 'left' | 'up' | 'right' | 'down'

export const arrowDirections: Partial<Record<number, Direction>> = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
}

export const headerNavigationSelector = '[data-view-nav], [data-about-button]'

export function moveHeaderFocus(direction: 'left' | 'right') {
  const controls = [...document.querySelectorAll<HTMLElement>(headerNavigationSelector)]
  const index = controls.findIndex((control) => control === document.activeElement)
  const offset = direction === 'left' ? -1 : 1
  controls[index + offset]?.focus({ preventScroll: true })
}
