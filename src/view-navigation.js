export function moveViewTab(direction) {
  const tabs = [...document.querySelectorAll('[data-view-nav]')]
  const index = tabs.indexOf(document.activeElement)
  const offset = direction === 'left' ? -1 : 1
  tabs[index + offset]?.focus({ preventScroll: true })
}
