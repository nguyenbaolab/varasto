import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { useWarehouseStore } from '../stores/warehouseStore.ts'
import { createRefreshGate } from '../utils/refreshGate.ts'
import { fakeDb, makeId, makeLots } from './helpers/fakeDb.mjs'

const store = () => useWarehouseStore.getState()
const products = Array.from({ length: 600 }, (_, i) => ({
  id: makeId('product', i),
  name: `Item ${i}`,
  is_archived: false,
  is_discontinued: i % 20 === 0,
  image_url: null,
}))
let db
beforeEach(() => {
  db = fakeDb({ products, inventory_entries: makeLots(600) })
  globalThis.__supabase = db
  store().resetLoadCache()
})
const requestsFor = (table) => db.requests.filter((r) => r.table === table).length

test('every screen asking for products at startup shares one load', async () => {
  const splash = store().fetchProducts()
  await Promise.all([splash, store().ensureProducts(), store().ensureProducts()])
  await store().ensureProducts()
  await store().ensureProducts()
  assert.equal(requestsFor('products'), 1)
})

test('a forced fetch and a new session still go to the server', async () => {
  await store().fetchProducts()
  await store().fetchProducts()
  assert.equal(requestsFor('products'), 2)
  store().resetLoadCache()
  await store().ensureProducts()
  assert.equal(requestsFor('products'), 3)
})

test('a failed load is not remembered as fresh', async () => {
  const failing = fakeDb({ products }, { failRequest: () => true })
  globalThis.__supabase = failing
  assert.ok((await store().ensureProducts()).error)
  globalThis.__supabase = db
  assert.equal((await store().ensureProducts()).error, null)
  assert.equal(requestsFor('products'), 1)
})

test('concurrent expiry and low stock loads share one query each', async () => {
  await Promise.all([
    store().fetchExpiryEntries(),
    store().fetchExpiryEntries(),
    store().fetchLowStockEntries(),
    store().fetchLowStockEntries(),
  ])
  assert.equal(requestsFor('inventory_entries'), 2)
})

test('discontinued products load lots with one query, not one per zone', async () => {
  useWarehouseStore.setState({
    zones: Array.from({ length: 10 }, (_, i) => ({ id: `zone-${i}` })),
    inventoryEntries: [],
  })
  await store().refreshDiscontinuedContext()
  assert.equal(requestsFor('inventory_entries'), 1)
  assert.equal(requestsFor('products'), 1)
  assert.equal(store().inventoryEntries.length, 600)
})

test('realtime reloads only a focused screen, once per burst', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let reloads = 0
  const gate = createRefreshGate(() => reloads++, 2000)

  gate.notify()
  t.mock.timers.tick(10_000)
  assert.equal(reloads, 0, 'hidden screen')

  gate.setFocused(true)
  t.mock.timers.tick(2000)
  assert.equal(reloads, 1, 'applies the missed change on focus')

  gate.notify()
  gate.notify()
  gate.notify()
  t.mock.timers.tick(2000)
  assert.equal(reloads, 2, 'one reload per burst')

  gate.setFocused(false)
  gate.setFocused(true)
  t.mock.timers.tick(10_000)
  assert.equal(reloads, 2, 'nothing changed, nothing reloads')

  gate.notify()
  gate.setFocused(false)
  t.mock.timers.tick(10_000)
  assert.equal(reloads, 2, 'left before the debounce ran out')
  gate.setFocused(true)
  gate.clear()
  t.mock.timers.tick(10_000)
  assert.equal(reloads, 2, 'covered by the screen\'s own load')
})
