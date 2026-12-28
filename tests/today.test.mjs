import { test } from 'node:test'
import assert from 'node:assert/strict'
import { todayLotActions } from '../utils/todayActions.ts'
import { canWriteRole, isAdminRole } from '../utils/access.ts'
import { buildLowStockCards, daysLeftLabel, inScope, scopedZoneIds, zoneTypes } from '../utils/todayData.ts'

const ids = (result) => result.actions.map((a) => a.id)
const labels = (result) => result.actions.map((a) => a.label)
const suggestions = [
  null,
  { kind: 'remove' },
  { kind: 'bringToFloor', percent: 30 },
  { kind: 'discount', percent: 30 },
  { kind: 'deepen', percent: 50, currentPercent: 30 },
]

test('a guest only looks: no button on any lot, but still the warning', () => {
  for (const suggestion of suggestions) {
    for (const reduced of [false, true]) {
      const result = todayLotActions({ canWrite: canWriteRole('guest'), suggestion, reduced })
      assert.deepEqual(result.actions, [])
    }
  }
  assert.equal(todayLotActions({ canWrite: false, suggestion: { kind: 'remove' }, reduced: false }).note, '⚠️ Lấy khỏi kệ')
})

test('every other role gets the actions, and only admins the admin screens', () => {
  for (const [role, admin] of [['super_admin', true], ['admin', true], ['staff', false], ['guest', false]]) {
    assert.equal(canWriteRole(role), role !== 'guest', role)
    assert.equal(isAdminRole(role), admin, role)
  }
  // A profile that has not loaded behaves as before the change.
  assert.equal(canWriteRole(undefined), true)
  assert.equal(isAdminRole(undefined), false)
})

test('buttons follow the suggestion', () => {
  const actions = (suggestion, reduced = false) => todayLotActions({ canWrite: true, suggestion, reduced })
  assert.deepEqual(labels(actions({ kind: 'discount', percent: 30 })), ['Giảm 30%', 'Vẫn ổn'])
  assert.deepEqual(labels(actions({ kind: 'deepen', percent: 50, currentPercent: 30 }, true)), [
    'Giảm thêm lên 50%',
    'Vẫn ổn',
  ])
  assert.deepEqual(ids(actions({ kind: 'bringToFloor', percent: 20 })), ['move', 'discount', 'ok'])
  assert.deepEqual(labels(actions(null)), ['Giảm giá', 'Vẫn ổn'])
  assert.deepEqual(labels(actions(null, true)), ['Sửa giảm giá', 'Vẫn ổn'])
  assert.deepEqual(labels(actions({ kind: 'remove' })), ['Vẫn ổn'])
  assert.deepEqual(labels(actions({ kind: 'remove' }, true)), ['Sửa giảm giá', 'Vẫn ổn'])
})

test('the place filter narrows lots by zone', () => {
  const locations = [{ id: 'w', type: 'warehouse' }, { id: 'm', type: 'market' }]
  const zones = [{ id: 'z1', location_id: 'w' }, { id: 'z2', location_id: 'w' }, { id: 'z3', location_id: 'm' }]
  const lots = [{ zone_id: 'z1' }, { zone_id: 'z3' }]
  const scope = (mode, locationId = null, zoneId = null) =>
    inScope(lots, scopedZoneIds({ mode, locationId, zoneId }, locations, zones)).map((l) => l.zone_id)
  assert.deepEqual(scope('all'), ['z1', 'z3'])
  assert.deepEqual(scope('market'), ['z3'])
  assert.deepEqual(scope('all', 'w'), ['z1'])
  assert.deepEqual(scope('warehouse', 'w', 'z2'), [])
  assert.equal(zoneTypes(locations, zones).get('z3'), 'market')
})

test('low stock: muted, discontinued and archived products stay out', () => {
  const product = (id, extra) => ({ id, name: id, low_warning_boxes: 3, ...extra })
  const lot = (product_id, quantity_boxes, zone_id = 'w') => ({ product_id, quantity_boxes, zone_id })
  const cards = buildLowStockCards(
    [lot('empty', 0), lot('low', 1), lot('low', 2, 'm'), lot('plenty', 4), lot('off', 0), lot('muted', 0), lot('old', 0)],
    [
      product('empty'),
      product('low'),
      product('plenty'),
      product('off', { is_discontinued: true }),
      product('muted', { ignore_stock_warning: true }),
      product('old', { is_archived: true }),
    ],
    new Map([['w', 'warehouse'], ['m', 'market']]),
  )
  assert.deepEqual(cards.map((c) => [c.productId, c.warehouseBoxes, c.marketBoxes]), [
    ['empty', 0, 0],
    ['low', 1, 2],
  ])
  assert.deepEqual([-2, 0, 5].map(daysLeftLabel), ['Quá hạn 2 ngày', 'Hết hạn hôm nay', 'Còn 5 ngày'])
})
