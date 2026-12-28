export type ViewName = 'radar' | 'relay' | 'library'
export type Direction = 'left' | 'up' | 'right' | 'down'

export const arrowDirections: Partial<Record<number, Direction>> = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
}

export function moveViewTab(direction: 'left' | 'right') {
  const tabs = [...document.querySelectorAll<HTMLElement>('[data-view-nav]')]
  const index = tabs.findIndex((tab) => tab === document.activeElement)
  const offset = direction === 'left' ? -1 : 1
  tabs[index + offset]?.focus({ preventScroll: true })
}
