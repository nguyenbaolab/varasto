import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { useWarehouseStore } from '../stores/warehouseStore.ts'
import { fakeDb } from './helpers/fakeDb.mjs'

const store = () => useWarehouseStore.getState()
const row = (extra) => ({
  id: 'lot-1',
  product_id: 'p1',
  zone_id: 'z1',
  quantity_boxes: 4,
  is_price_reduced: false,
  discount_percent: null,
  updated_at: 'a',
  ...extra,
})
const NOT_REDUCED = { is_price_reduced: false, discount_percent: null }
const at = (percent) => ({ is_price_reduced: true, discount_percent: percent })
let tables
let db
function use(extra, options) {
  tables = { inventory_entries: extra === null ? [] : [row(extra)] }
  db = fakeDb(tables, options)
  globalThis.__supabase = db
}
beforeEach(() => {
  useWarehouseStore.setState({
    inventoryEntries: [],
    expiryEntries: [row()],
    discountedEntries: [],
    productsScreenEntries: [row()],
  })
})

test('a confirmed discount is written once and shows in every loaded list', async () => {
  use()
  const result = await store().saveDiscount('lot-1', at(30), NOT_REDUCED)
  assert.equal(result.status, 'saved')
  assert.equal(db.writes.length, 1)
  assert.deepEqual(db.writes[0].patch, at(30))
  assert.equal(store().expiryEntries[0].discount_percent, 30)
  assert.equal(store().productsScreenEntries[0].discount_percent, 30)
  assert.deepEqual(store().discountedEntries.map((lot) => lot.id), ['lot-1'])
})

test('a deeper discount replaces the lower one, and removing it leaves the discounted list', async () => {
  use(at(20))
  assert.equal((await store().saveDiscount('lot-1', at(50), at(20))).status, 'saved')
  assert.equal(tables.inventory_entries[0].discount_percent, 50)
  assert.equal((await store().saveDiscount('lot-1', NOT_REDUCED, at(50))).status, 'saved')
  assert.deepEqual(store().discountedEntries, [])
})

test('a % changed by someone else is not overwritten', async () => {
  use(at(40))
  const result = await store().saveDiscount('lot-1', at(30), NOT_REDUCED)
  assert.equal(result.status, 'conflict')
  assert.equal(result.current.discount_percent, 40)
  assert.equal(db.writes.length, 0)
  assert.equal(store().expiryEntries[0].discount_percent, 40)
})

test('a change between the check and the write is not overwritten either', async () => {
  use(undefined, {
    onRequest: (request, data) => {
      // Someone else saves right after our first read.
      if (request.number === 2) data.inventory_entries[0] = row(at(45))
    },
  })
  const result = await store().saveDiscount('lot-1', at(30), NOT_REDUCED)
  assert.equal(result.status, 'conflict')
  assert.equal(tables.inventory_entries[0].discount_percent, 45)
})

test('a lot that just ran out or was deleted gets no write', async () => {
  use({ quantity_boxes: 0 })
  assert.equal((await store().saveDiscount('lot-1', at(30), NOT_REDUCED)).status, 'empty')
  assert.equal(store().expiryEntries[0].quantity_boxes, 0)
  assert.equal(db.writes.length, 0)

  use(null)
  assert.equal((await store().saveDiscount('lot-1', at(30), NOT_REDUCED)).status, 'gone')
  assert.equal(db.writes.length, 0)
  assert.deepEqual(store().expiryEntries, [])
})

test('a failed read or write is reported, not swallowed', async () => {
  use(undefined, { failRequest: (request) => request.number === 1 })
  assert.equal((await store().saveDiscount('lot-1', at(30), NOT_REDUCED)).status, 'error')
  assert.equal(db.writes.length, 0)
  use(undefined, { failRequest: (request) => request.number === 2 })
  assert.equal((await store().saveDiscount('lot-1', at(30), NOT_REDUCED)).status, 'error')
  assert.equal(store().expiryEntries[0].discount_percent, null)
})

const inWarehouse = { zone_id: 'z1', quantity_boxes: 4 }

test('moving a lot to the shop floor writes the typed piece count in one write', async () => {
  use()
  const result = await store().moveLotToMarket('lot-1', { zone_id: 'shop', tier: 2 }, 48, inWarehouse)
  assert.equal(result.status, 'saved')
  assert.deepEqual(db.writes.map((w) => w.patch), [{ zone_id: 'shop', tier: 2, quantity_boxes: 48 }])
  assert.equal(store().expiryEntries[0].zone_id, 'shop')
})

test('a lot that changed, ran out or has no piece count is not moved', async () => {
  for (const [extra, units, status] of [
    [{ quantity_boxes: 3 }, 48, 'conflict'],
    [{ zone_id: 'z2' }, 48, 'conflict'],
    [{ quantity_boxes: 0 }, 48, 'empty'],
    [null, 48, 'gone'],
    [undefined, 0, 'error'],
    [undefined, 1.5, 'error'],
  ]) {
    use(extra)
    const result = await store().moveLotToMarket('lot-1', { zone_id: 'shop', tier: 1 }, units, inWarehouse)
    assert.equal(result.status, status)
    assert.equal(db.writes.length, 0)
  }
})

test('adding to the purchase list uses a draft list and never duplicates a product', async () => {
  tables = {
    order_lists: [
      { id: 'done', status: 'placed', created_at: '1' },
      { id: 'draft', status: 'draft', created_at: '2' },
    ],
    order_items: [],
  }
  db = fakeDb(tables)
  globalThis.__supabase = db
  assert.deepEqual((await store().findDraftOrderLists()).map((list) => list.id), ['draft'])
  assert.equal(await store().addProductToOrderList('draft', 'p1', 'Milk'), 'added')
  assert.equal(await store().addProductToOrderList('draft', 'p1', 'Milk'), 'exists')
  assert.equal(tables.order_items.length, 1)
  assert.equal(tables.order_items[0].quantity_boxes, 1)
  assert.equal(tables.order_items[0].product_name, 'Milk')
  globalThis.__supabase = fakeDb(tables, { failRequest: () => true })
  assert.equal(await store().findDraftOrderLists(), null)
  assert.equal(await store().addProductToOrderList('draft', 'p2', 'Oats'), 'error')
})
