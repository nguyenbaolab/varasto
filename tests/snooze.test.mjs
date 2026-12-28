import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isSnoozed, lotSignature, parseSnoozes, pruneSnoozes } from '../utils/snooze.ts'
import { todayISO } from '../utils/lotStatus.ts'
import { useSnoozeStore, SNOOZE_KEY } from '../stores/snoozeStore.ts'
import { stored } from './mocks/async-storage.mjs'

const lot = { expiry_date: '2027-01-02', zone_id: 'z1', is_price_reduced: false, discount_percent: null }

test('hidden for the rest of the day, back after midnight', () => {
  const before = todayISO(new Date(2026, 11, 28, 23, 59, 59))
  const after = todayISO(new Date(2026, 11, 29, 0, 0, 1))
  const signature = lotSignature(lot, 'soon')
  const map = { a: { day: before, signature } }
  assert.equal(isSnoozed(map, 'a', signature, before), true)
  assert.equal(isSnoozed(map, 'a', signature, after), false)
  assert.equal(isSnoozed(map, 'b', signature, before), false)
  assert.deepEqual(pruneSnoozes(map, after), {})
})

test('comes back the same day when the lot changes state, not when one box sells', () => {
  const signature = lotSignature(lot, 'soon')
  assert.equal(lotSignature({ ...lot, quantity_boxes: 1 }, 'soon'), signature)
  for (const changed of [
    lotSignature(lot, 'today'),
    lotSignature({ ...lot, expiry_date: '2027-01-03' }, 'soon'),
    lotSignature({ ...lot, zone_id: 'z2' }, 'soon'),
    lotSignature({ ...lot, is_price_reduced: true }, 'soon'),
    lotSignature({ ...lot, discount_percent: 30 }, 'soon'),
  ]) {
    assert.notEqual(changed, signature)
  }
})

test('kept on the phone across restarts, old days dropped', async () => {
  stored.clear()
  const today = todayISO()
  stored.set(SNOOZE_KEY, JSON.stringify({ old: { day: '2000-01-01', signature: 's' }, a: { day: today, signature: 's' } }))
  await useSnoozeStore.getState().loadSnoozes()
  assert.deepEqual(Object.keys(useSnoozeStore.getState().snoozes), ['a'])
  await useSnoozeStore.getState().snooze('b', 't')
  assert.deepEqual(Object.keys(parseSnoozes(stored.get(SNOOZE_KEY))).sort(), ['a', 'b'])
  await useSnoozeStore.getState().clearSnoozes()
  assert.equal(stored.size, 0)
  assert.deepEqual(parseSnoozes('[1]'), {})
  assert.deepEqual(parseSnoozes('{bad'), {})
})
