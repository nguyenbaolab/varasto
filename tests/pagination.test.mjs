import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchAllRows } from '../utils/fetchAllRows.ts'
import { useWarehouseStore } from '../stores/warehouseStore.ts'
import { fakeDb, makeId, makeLots } from './helpers/fakeDb.mjs'

const load = (db) => fetchAllRows((count) => db.from('lots').select('*', count))
const ids = (rows) => rows.map((row) => row.id)
const sorted = (rows) => ids(rows).sort((a, b) => a.localeCompare(b))

for (const [total, requests] of [
  [0, 1],
  [999, 1],
  [1000, 2],
  [1001, 2],
  [1500, 2],
]) {
  test(`${total} lots: all of them, once, in a stable order`, async () => {
    const lots = makeLots(total)
    const db = fakeDb({ lots })
    const result = await load(db)
    assert.equal(result.error, null)
    assert.equal(result.data.length, total)
    assert.deepEqual(ids(result.data), sorted(lots))
    assert.equal(new Set(ids(result.data)).size, total)
    assert.equal(db.requests.length, requests)
  })
}

test('a server row limit below the page size does not truncate the result', async () => {
  const lots = makeLots(1500)
  const result = await load(fakeDb({ lots }, { maxRows: 400 }))
  assert.deepEqual(ids(result.data), sorted(lots))
})

test('an error on a later page returns no rows at all', async () => {
  const db = fakeDb({ lots: makeLots(1500) }, { failRequest: (r) => r.number === 2 })
  const result = await load(db)
  assert.equal(result.data, null)
  assert.equal(result.error.message, 'boom')
})

test('a thrown error is reported, not propagated', async () => {
  const result = await fetchAllRows(() => {
    throw new Error('offline')
  })
  assert.equal(result.data, null)
  assert.equal(result.error.message, 'offline')
})

test('rows added or removed while loading neither duplicate nor hide other rows', async () => {
  const lots = makeLots(1500)
  const before = sorted(lots)
  const db = fakeDb(
    { lots },
    {
      onRequest(request, tables) {
        if (request.number !== 2) return
        // Delete a row from the first page and insert one that sorts before everything.
        tables.lots = tables.lots.filter((row) => row.id !== before[10])
        tables.lots.unshift({ id: 'lot-000000-new' })
      },
    },
  )
  const result = await load(db)
  assert.deepEqual(ids(result.data), before)
})

// ---- the app store on top of it ----

const store = () => useWarehouseStore.getState()

for (const total of [0, 999, 1000, 1001, 1500]) {
  test(`store loads ${total} lots for every lot list`, async () => {
    const lots = makeLots(total)
    globalThis.__supabase = fakeDb({ inventory_entries: lots })
    await store().fetchAllInventoryEntries()
    await store().fetchProductsScreenEntries()
    await store().fetchLowStockEntries()
    await store().fetchExpiryEntries()
    assert.equal(store().inventoryEntries.length, total)
    assert.equal(store().productsScreenEntries.length, total)
    assert.equal(store().lowStockEntries.length, total)
    assert.equal(store().expiryEntries.length, lots.filter((lot) => lot.expiry_date).length)
  })
}

test('store keeps the previous list and reports when a later page fails', async () => {
  globalThis.__supabase = fakeDb({ inventory_entries: makeLots(10) })
  await store().fetchAllInventoryEntries()
  const errorsBefore = store().loadErrorSeq

  for (const [name, action, field] of [
    ['all', () => store().fetchAllInventoryEntries(), 'inventoryEntries'],
    ['products screen', () => store().fetchProductsScreenEntries(), 'productsScreenEntries'],
    ['low stock', () => store().fetchLowStockEntries(), 'lowStockEntries'],
    ['expiry', () => store().fetchExpiryEntries(), 'expiryEntries'],
    ['discounted', () => store().fetchDiscountedEntries(), 'discountedEntries'],
  ]) {
    useWarehouseStore.setState({ [field]: [{ id: 'previous' }] })
    globalThis.__supabase = fakeDb(
      { inventory_entries: makeLots(1500).map((lot) => ({ ...lot, is_price_reduced: true })) },
      { failRequest: (r) => r.number === 2 },
    )
    const result = await action()
    assert.ok(result.error, name)
    assert.deepEqual(ids(store()[field]), ['previous'], name)
  }
  assert.equal(store().loadErrorSeq, errorsBefore + 5)
})

test('store loads more than 1000 products, sorted by name', async () => {
  const products = Array.from({ length: 1200 }, (_, i) => ({
    id: makeId('product', i),
    name: `Item ${String(1200 - i).padStart(4, '0')}`,
    is_archived: false,
    is_discontinued: false,
    image_url: null,
  }))
  globalThis.__supabase = fakeDb({ products })
  assert.equal((await store().fetchProducts()).error, null)
  assert.equal(store().products.length, 1200)
  assert.equal(store().products[0].name, 'Item 0001')
  await store().fetchProductsPage({ page: 0 })
  assert.equal(store().productsPage.length, 1200)
  assert.equal(store().productsTotalCount, 1200)

  globalThis.__supabase = fakeDb({ products }, { failRequest: (r) => r.number === 2 })
  assert.ok((await store().fetchProducts()).error)
  assert.equal(store().products.length, 1200)
})
