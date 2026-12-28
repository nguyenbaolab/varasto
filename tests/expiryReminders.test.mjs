import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { planExpiryReminders } from '../utils/expiryReminders.ts'

const originalTZ = process.env.TZ
afterEach(() => {
  if (originalTZ === undefined) delete process.env.TZ
  else process.env.TZ = originalTZ
})

const item = (expiryDate, warningDays = 7, locationType = 'warehouse') => ({
  expiryDate,
  warningDays,
  locationType,
})
/** Monday 2026-12-28, 09:00 on the phone. */
const monday = () => new Date(2026, 11, 28, 9, 0)
const plan = (items, options = {}) =>
  planExpiryReminders(items, { now: monday(), hour: 11, minute: 30, ...options })
const on = (reminders, id) => reminders.find((r) => r.id === `expiry-${id}`)?.body

test('no lots left means no reminder at all', () => {
  assert.deepEqual(plan([]), [])
})

test('each day is worked out for that day, not repeated', () => {
  const reminders = plan([item('2026-12-30'), item('2027-01-10', 3, 'market')])
  assert.match(on(reminders, '2026-12-28'), /^Sắp hết hạn: 1 lô \(kho\)$/m)
  assert.match(on(reminders, '2026-12-30'), /^Hết hạn hôm nay: 1 lô \(kho\)$/m)
  assert.doesNotMatch(on(reminders, '2026-12-30'), /Sắp hết hạn|Quá hạn/)
  assert.match(on(reminders, '2026-12-31'), /^Quá hạn: 1 lô \(kho\)$/m)
  assert.match(on(reminders, '2027-01-07'), /^Sắp hết hạn: 1 lô \(siêu thị\)$/m)
  assert.match(on(reminders, '2027-01-06'), /^Quá hạn: 1 lô \(kho\)$/m)
  assert.doesNotMatch(on(reminders, '2027-01-06'), /siêu thị/)
  assert.match(on(reminders, '2027-01-11'), /^Quá hạn: 1 lô \(kho\) · 1 lô \(siêu thị\)$/m)
  assert.match(on(reminders, '2027-01-11'), /Theo dữ liệu ngày 28\/12\.$/)
})

test('one notification per day, Monday and the 1st add a line instead of another alert', () => {
  const reminders = plan([item('2027-01-02'), item('2027-01-20')])
  assert.equal(new Set(reminders.map((r) => r.id)).size, reminders.length)
  assert.equal(new Set(reminders.map((r) => r.date.toDateString())).size, reminders.length)
  assert.match(on(reminders, '2026-12-28'), /Trong 7 ngày tới: 1 lô/)
  assert.doesNotMatch(on(reminders, '2026-12-29'), /Trong 7 ngày/)
  assert.match(on(reminders, '2027-01-01'), /Hết hạn trong tháng này: 2 lô/)
})

test('days with nothing to say are skipped', () => {
  const reminders = plan([item('2027-01-12', 2)])
  assert.equal(on(reminders, '2026-12-29'), undefined)
  assert.match(on(reminders, '2027-01-10'), /Sắp hết hạn/)
})

test('a time already past today starts tomorrow', () => {
  const late = plan([item('2026-12-28')], { now: new Date(2026, 11, 28, 11, 30) })
  assert.equal(on(late, '2026-12-28'), undefined)
  assert.match(on(late, '2026-12-29'), /Quá hạn/)
})

test('the horizon ends with a request to open the app', () => {
  const reminders = plan([item('2027-06-01')], { days: 30 })
  const last = reminders.at(-1)
  assert.equal(last.id, 'expiry-stale')
  assert.deepEqual([last.date.getFullYear(), last.date.getMonth(), last.date.getDate()], [2027, 0, 27])
  assert.ok(reminders.length <= 31)
})

test('fires at the same wall clock time across the clock change', () => {
  process.env.TZ = 'Europe/Helsinki'
  const reminders = planExpiryReminders([item('2026-03-01')], {
    now: new Date(2026, 2, 27, 9, 0),
    hour: 8,
    minute: 0,
    days: 5,
  })
  assert.equal(reminders.at(0).date.getDate(), 28)
  assert.ok(reminders.every((r) => r.date.getHours() === 8 && r.date.getMinutes() === 0))
  assert.equal(reminders[1].date.toISOString(), '2026-03-29T05:00:00.000Z')
})
