import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeDashboardStats } from '../utils/dashboardStats.ts'
import { buildExpirySections, collectExpiryItems, countByLocationType } from '../utils/expiryCountUtils.ts'
import { getCombinedStatus } from '../types/index.ts'
import { stockedOrAll } from '../utils/statusUtils.ts'

const TODAY = '2026-12-28'
const locations = [
  { id: 'wh', name: 'Kho', type: 'warehouse' },
  { id: 'mk', name: 'Market', type: 'market' },
]
const zones = [
  { id: 'z1', name: 'A', location_id: 'wh' },
  { id: 'z2', name: 'B', location_id: 'mk' },
]
const product = (id, extra = {}) => ({ id, name: id, warning_days: 7, is_archived: false, ...extra })
const products = [product('p1'), product('p2', { ignore_expiry_warning: true }), product('p3', { is_archived: true })]
const lot = (id, expiry_date, quantity_boxes = 2, extra = {}) => ({
  id,
  product_id: 'p1',
  zone_id: 'z1',
  tier: 1,
  quantity_boxes,
  expiry_date,
  ...extra,
})
const lots = [
  lot('overdue', '2026-12-27'),
  lot('today', '2026-12-28'),
  lot('seven', '2027-01-04'),
  lot('eight', '2027-01-05'),
  lot('empty-overdue', '2026-12-01', 0),
  lot('empty-today', '2026-12-28', 0),
  lot('undated', null),
  lot('market', '2026-12-28', 1, { zone_id: 'z2' }),
  lot('ignored', '2026-12-01', 5, { product_id: 'p2' }),
  lot('archived', '2026-12-01', 5, { product_id: 'p3' }),
]

test('dashboard and alert screen count the same lots as a hand count', () => {
  const stats = computeDashboardStats(products, lots, 2, null, null, TODAY)
  assert.deepEqual(
    [stats.expiredLots, stats.todayLots, stats.warningLots, stats.expiryPie.ok, stats.expiryPie.noExpiry],
    [1, 2, 1, 1, 1],
  )

  const items = collectExpiryItems(lots, products, locations, zones, TODAY)
  const count = (status) => items.filter((i) => i.status === status).length
  assert.deepEqual([count('expired'), count('today'), count('soon'), count('ok')], [1, 2, 1, 1])

  const sections = buildExpirySections(items, TODAY)
  assert.deepEqual(sections.expired.map((i) => i.entryId), ['overdue'])
  assert.deepEqual(sections.today.map((i) => i.entryId).sort(), ['market', 'today'])
  assert.deepEqual(countByLocationType(sections.today), { warehouse: 1, market: 1 })
  const listed = Object.values(sections).flat().map((i) => i.entryId)
  assert.equal(new Set(listed).size, listed.length, 'no lot in two sections')
})

test('a soon lot dated after this month is still on the alert screen', () => {
  const items = collectExpiryItems([lot('january', '2027-01-15')], [product('p1', { warning_days: 30 })], locations, zones, TODAY)
  assert.deepEqual(buildExpirySections(items, TODAY).later.map((i) => i.entryId), ['january'])
})

test('colors: an empty lot is out of stock only, opted-out products show no expiry state', () => {
  assert.equal(getCombinedStatus(5, '2026-12-27', 3, 1, 7, false, TODAY), 'expired')
  assert.equal(getCombinedStatus(5, '2026-12-28', 3, 1, 7, false, TODAY), 'today')
  assert.equal(getCombinedStatus(5, '2026-12-29', 3, 1, 7, false, TODAY), 'warning')
  assert.equal(getCombinedStatus(5, '2026-12-01', 3, 1, 7, true, TODAY), 'ok')
  assert.equal(getCombinedStatus(0, '2030-01-01', 3, 1, 7, false, TODAY), 'expired')
})

test('an emptied lot does not color a product that still has stock', () => {
  const full = lot('full', '2030-01-01', 20)
  const empty = lot('empty', TODAY, 0)
  assert.deepEqual(stockedOrAll([empty, full]).map((l) => l.id), ['full'])
  assert.deepEqual(stockedOrAll([empty]).map((l) => l.id), ['empty'])
})
