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

export function canFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  return Boolean(element?.isConnected && !element.matches(':disabled, [aria-disabled="true"]') &&
    element.getClientRects().length && getComputedStyle(element).visibility === 'visible')
}

function dialogControls(dialog: HTMLElement) {
  return [...dialog.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')]
    .filter((control) => control.tabIndex >= 0 && canFocus(control))
}

export function keepFocusInDialog(dialog: HTMLElement | null) {
  const current = document.activeElement
  if (!dialog || (dialog.contains(current) && current !== dialog)) return
  const target = dialogControls(dialog)[0] || dialog
  if (target !== current) target.focus()
}

export function handleDialogTab(event: KeyboardEvent, dialog: HTMLElement | null) {
  if (event.key !== 'Tab' || !dialog) return false
  event.preventDefault()
  const controls = dialogControls(dialog)
  const index = controls.findIndex((control) => control === document.activeElement)
  const step = event.shiftKey ? -1 : 1
  const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (index + step + controls.length) % controls.length
  const target = controls[next] || dialog
  target.focus()
  return true
}
