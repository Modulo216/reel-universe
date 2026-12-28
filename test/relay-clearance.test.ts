import assert from 'node:assert/strict'
import { test } from 'vitest'
import { evaluateRemovalClearance } from '../server/relay.ts'

const thresholds = { seedDays: 14, ratio: 1 }

test('clears a promoted torrent after fourteen seeded days', () => {
  const clearance = evaluateRemovalClearance({ secondsSeeding: 14 * 86_400, uploadRatio: 0.4 }, 'promoted', thresholds)

  assert.deepEqual(clearance, {
    eligible: true,
    seedTimeMet: true,
    ratioMet: false,
    reason: 'seed-time',
  })
})

test('clears a promoted torrent at a ratio of one', () => {
  const clearance = evaluateRemovalClearance({ secondsSeeding: 86_400, uploadRatio: 1 }, 'promoted', thresholds)

  assert.equal(clearance.eligible, true)
  assert.equal(clearance.reason, 'ratio')
})

test('does not clear a promoted torrent before either threshold', () => {
  const clearance = evaluateRemovalClearance({ secondsSeeding: (14 * 86_400) - 1, uploadRatio: 0.999 }, 'promoted', thresholds)

  assert.equal(clearance.eligible, false)
  assert.equal(clearance.reason, null)
})

test('never clears partially or unpromoted torrent data', () => {
  for (const promotionState of ['ready', 'partial', 'blocked', 'empty'] as const) {
    const clearance = evaluateRemovalClearance({ secondsSeeding: 30 * 86_400, uploadRatio: 3 }, promotionState, thresholds)
    assert.equal(clearance.eligible, false)
  }
})

test('supports custom seed-time and ratio thresholds', () => {
  const clearance = evaluateRemovalClearance(
    { secondsSeeding: 7 * 86_400, uploadRatio: 0.5 },
    'promoted',
    { seedDays: 7, ratio: 2 },
  )

  assert.equal(clearance.eligible, true)
  assert.equal(clearance.reason, 'seed-time')
})
