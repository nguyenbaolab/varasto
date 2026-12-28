import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { checkExpiryInput, isoExpiryToDisplay, monthGrid, parseDisplayDateToIso } from '../utils/dateUtils.ts'

const originalTZ = process.env.TZ
afterEach(() => {
  if (originalTZ === undefined) delete process.env.TZ
  else process.env.TZ = originalTZ
})

const NOW = new Date(2026, 11, 28)
const read = (raw) => checkExpiryInput(raw, NOW)

test('typed dates keep their day, whatever the time zone', () => {
  for (const zone of ['Europe/Helsinki', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
    process.env.TZ = zone
    assert.equal(read('29/03/2026').iso, '2026-03-29')
    assert.equal(read('31/12/2026').iso, '2026-12-31')
    assert.equal(isoExpiryToDisplay(read('01/01/2027').iso), '01/01/2027')
  }
})

test('other separators, single digits and month/year', () => {
  assert.equal(read('5.3.2027').iso, '2027-03-05')
  assert.equal(read('05-03-2027').iso, '2027-03-05')
  assert.equal(read('03/2027').iso, '2027-03-01')
  assert.equal(read(' 30/12/2026 ').iso, '2026-12-30')
})

test('an empty field means no expiry date', () => {
  assert.deepEqual(read('  '), { iso: null, error: null })
})

test('wrong dates are refused with a reason', () => {
  for (const [raw, reason] of [
    ['31/02/2027', /không tồn tại/],
    ['29/02/2027', /không tồn tại/],
    ['00/05/2027', /không tồn tại/],
    ['10/13/2027', /Tháng 13/],
    ['01/01/0027', /Năm 27/],
    ['01/01/1926', /Năm 1926/],
    ['01/01/2206', /Năm 2206/],
    ['13/2027', /Tháng 13/],
    ['1/1/27', /DD\/MM\/YYYY/],
    ['01/02.2027', /DD\/MM\/YYYY/],
    ['mai', /DD\/MM\/YYYY/],
  ]) {
    const result = read(raw)
    assert.equal(result.iso, null, raw)
    assert.match(result.error, reason, raw)
  }
  assert.equal(parseDisplayDateToIso('31/02/2027'), undefined)
})

test('the calendar grid starts on Monday and holds every day once', () => {
  const february = monthGrid(2028, 2)
  assert.deepEqual(february[0], [null, 1, 2, 3, 4, 5, 6])
  assert.equal(february.flat().filter(Boolean).length, 29)
  assert.ok(february.every((week) => week.length === 7))
  assert.equal(monthGrid(2027, 3)[0][0], 1) // 1 March 2027 is a Monday
})
