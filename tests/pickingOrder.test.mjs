import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allStockOverdue, sortLotsForPicking, suggestLotForPicking } from '../utils/pickingOrder.ts'

const TODAY = '2026-12-28'
const lot = (id, expiry_date, quantity_boxes = 3) => ({ id, expiry_date, quantity_boxes })
const lots = [
  lot('none', null),
  lot('later', '2027-03-01'),
  lot('old', '2026-12-01'),
  lot('today', '2026-12-28'),
  lot('soon', '2027-01-04'),
]

test('dated lots that are not past come first, then undated, then overdue', () => {
  assert.deepEqual(
    sortLotsForPicking(lots, TODAY).map((l) => l.id),
    ['today', 'soon', 'later', 'none', 'old'],
  )
})

test('the earliest lot that is not overdue is suggested; today still counts', () => {
  assert.equal(suggestLotForPicking(lots, new Set(), TODAY).id, 'today')
  assert.equal(suggestLotForPicking(lots, new Set(['today']), TODAY).id, 'soon')
})

test('empty lots are never suggested', () => {
  const stock = [lot('empty', '2026-12-29', 0), lot('full', '2027-02-01')]
  assert.equal(suggestLotForPicking(stock, new Set(), TODAY).id, 'full')
})

test('an undated lot is suggested only when no dated lot can be', () => {
  assert.equal(suggestLotForPicking([lot('none', null), lot('old', '2026-01-01')], new Set(), TODAY).id, 'none')
})

test('when every stocked lot is overdue nothing is suggested', () => {
  const overdue = [lot('a', '2026-12-27'), lot('b', '2026-11-01'), lot('empty', '2027-01-01', 0)]
  assert.equal(suggestLotForPicking(overdue, new Set(), TODAY), null)
  assert.equal(allStockOverdue(overdue, TODAY), true)
  assert.equal(allStockOverdue(lots, TODAY), false)
  assert.equal(allStockOverdue([], TODAY), false)
})
