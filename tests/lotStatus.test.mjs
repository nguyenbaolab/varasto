import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  addDaysISO,
  daysUntilExpiry,
  getExpiryStatus,
  newerProduct,
  parseIsoDate,
  todayISO,
  trackedExpiryStatus,
} from '../utils/lotStatus.ts'

const originalTZ = process.env.TZ
afterEach(() => {
  if (originalTZ === undefined) delete process.env.TZ
  else process.env.TZ = originalTZ
})

const TODAY = '2026-12-28'
const status = (date, days = 7) => getExpiryStatus(date, days, TODAY)

test('yesterday is overdue, today is its own state, tomorrow is soon', () => {
  assert.equal(status('2026-12-27'), 'expired')
  assert.equal(status('2026-12-28'), 'today')
  assert.equal(status('2026-12-29'), 'soon')
})

test('the product threshold is inclusive', () => {
  assert.equal(status('2027-01-04', 7), 'soon')
  assert.equal(status('2027-01-05', 7), 'ok')
  assert.equal(status('2027-01-27', 30), 'soon')
  assert.equal(status('2027-01-28', 30), 'ok')
})

test('no date, or a date that does not exist, is "none"', () => {
  assert.equal(status(null), 'none')
  assert.equal(status(undefined), 'none')
  assert.equal(status(''), 'none')
  assert.equal(status('2027-02-31'), 'none')
  assert.equal(parseIsoDate('2028-02-29').day, 29)
  assert.equal(parseIsoDate('2027-02-29'), null)
})

test('empty lots, archived and opted-out products are not tracked at all', () => {
  const lot = { quantity_boxes: 2, expiry_date: '2026-12-01' }
  assert.equal(trackedExpiryStatus(lot, { warning_days: 7 }, TODAY), 'expired')
  assert.equal(trackedExpiryStatus({ ...lot, quantity_boxes: 0 }, {}, TODAY), null)
  assert.equal(trackedExpiryStatus(lot, { ignore_expiry_warning: true }, TODAY), null)
  assert.equal(trackedExpiryStatus(lot, { is_archived: true }, TODAY), null)
  assert.equal(trackedExpiryStatus(lot, undefined, TODAY), null)
})

test('the threshold comes from the product, 30 days when unset', () => {
  const lot = { quantity_boxes: 1, expiry_date: '2027-01-20' }
  assert.equal(trackedExpiryStatus(lot, { warning_days: 7 }, TODAY), 'ok')
  assert.equal(trackedExpiryStatus(lot, { warning_days: 60 }, TODAY), 'soon')
  assert.equal(trackedExpiryStatus(lot, {}, TODAY), 'soon')
})

// The same instant is a different calendar day depending on where the phone is.
for (const [zone, instant, today] of [
  ['Europe/Helsinki', '2026-12-28T21:59:00Z', '2026-12-28'], // 23:59 local
  ['Europe/Helsinki', '2026-12-28T22:01:00Z', '2026-12-29'], // 00:01 local, still the 28th in UTC
  ['Europe/Helsinki', '2026-06-30T21:30:00Z', '2026-07-01'], // summer time, UTC+3
  ['UTC', '2026-12-28T23:59:00Z', '2026-12-28'],
  ['Pacific/Kiritimati', '2026-12-28T11:00:00Z', '2026-12-29'], // UTC+14
  ['Pacific/Pago_Pago', '2026-12-28T05:00:00Z', '2026-12-27'], // UTC-11
  ['Asia/Ho_Chi_Minh', '2026-12-28T17:30:00Z', '2026-12-29'],
]) {
  test(`today in ${zone} at ${instant} is ${today}`, () => {
    process.env.TZ = zone
    assert.equal(todayISO(new Date(instant)), today)
    assert.equal(getExpiryStatus(today, 7, todayISO(new Date(instant))), 'today')
    assert.equal(getExpiryStatus(addDaysISO(today, -1), 7, todayISO(new Date(instant))), 'expired')
    assert.equal(getExpiryStatus(addDaysISO(today, 1), 7, todayISO(new Date(instant))), 'soon')
  })
}

test('daylight saving days still count as one day', () => {
  process.env.TZ = 'Europe/Helsinki'
  // Clocks move on 29 March and 25 October 2026.
  assert.equal(daysUntilExpiry('2026-03-30', '2026-03-28'), 2)
  assert.equal(daysUntilExpiry('2026-10-26', '2026-10-24'), 2)
  assert.equal(addDaysISO('2026-03-28', 1), '2026-03-29')
  assert.equal(addDaysISO('2026-03-29', 1), '2026-03-30')
  assert.equal(addDaysISO('2026-10-25', 1), '2026-10-26')
  assert.equal(todayISO(new Date('2026-03-28T22:00:00Z')), '2026-03-29') // 00:00 local
  assert.equal(todayISO(new Date('2026-10-24T21:00:00Z')), '2026-10-25') // 00:00 local
  assert.equal(addDaysISO('2026-12-31', 1), '2027-01-01')
})

test('the product row updated last wins', () => {
  const old = { warning_days: 30, updated_at: '2026-01-01T00:00:00+00:00' }
  const fresh = { warning_days: 5, updated_at: '2026-02-01T00:00:00+00:00' }
  assert.equal(newerProduct(old, fresh), fresh)
  assert.equal(newerProduct(fresh, old), fresh)
  assert.equal(newerProduct(undefined, old), old)
  assert.equal(newerProduct(old, undefined), old)
})
