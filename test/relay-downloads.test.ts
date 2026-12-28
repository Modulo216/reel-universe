import assert from 'node:assert/strict'
import { test } from 'vitest'
import { needsFastDownloadRefresh, normalizedDownloadPercent } from '../src/relay-downloads.ts'

test('uses ten-second refresh only for active incomplete statuses', () => {
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 0.5 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 0.999999 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 1, remainingSize: 1 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 3, percentDone: 0.2 }]), true)
  assert.equal(needsFastDownloadRefresh([{ status: 0, percentDone: 0.5 }]), false)
  assert.equal(needsFastDownloadRefresh([{ status: 4, percentDone: 1 }]), false)
})

test('normalizes display percentages', () => {
  assert.equal(normalizedDownloadPercent(0.625), 62.5)
  assert.equal(normalizedDownloadPercent(-1), 0)
  assert.equal(normalizedDownloadPercent(2), 100)
})
