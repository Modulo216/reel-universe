import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { handleDialogTab, keepFocusInDialog } from '../src/view-navigation.ts'

function focusFixture(onTestFinished) {
  const document = { activeElement: null }
  vi.stubGlobal('document', document)
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }))
  onTestFinished(() => vi.unstubAllGlobals())

  function control(disabled = false) {
    const element = {
      isConnected: true,
      tabIndex: 0,
      matches: () => disabled,
      getClientRects: () => [{ width: 1, height: 1 }],
      focus: () => { document.activeElement = element },
    }
    return element
  }

  function tab(dialog, shiftKey = false) {
    const event = { key: 'Tab', shiftKey, preventDefault: vi.fn() }
    assert.equal(handleDialogTab(event, dialog), true)
    assert.equal(event.preventDefault.mock.calls.length, 1)
  }

  return { document, control, tab }
}

test('Tab and Shift+Tab wrap around enabled controls in the active dialog', ({ onTestFinished }) => {
  const { document, control, tab } = focusFixture(onTestFinished)
  const first = control()
  const last = control()
  const dialog = { querySelectorAll: () => [first, control(true), last] }

  first.focus()
  tab(dialog, true)
  assert.equal(document.activeElement, last)
  tab(dialog)
  assert.equal(document.activeElement, first)
  tab(dialog)
  assert.equal(document.activeElement, last)
})

test('Focus returns to the dialog when controls are disabled and to a control when available', ({ onTestFinished }) => {
  const { document, control, tab } = focusFixture(onTestFinished)
  const button = control()
  const dialog = control()
  let buttons = [control(true)]
  dialog.querySelectorAll = () => buttons
  dialog.contains = (element) => element === dialog || buttons.includes(element)

  control().focus()
  keepFocusInDialog(dialog)
  assert.equal(document.activeElement, dialog)
  tab(dialog)
  assert.equal(document.activeElement, dialog)
  buttons = [button]
  keepFocusInDialog(dialog)
  assert.equal(document.activeElement, button)
})
