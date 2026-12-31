import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import { fakeBucket } from './helpers/fakeBucket.mjs'
import { useWarehouseStore } from '../stores/warehouseStore.ts'

const IMAGES = ['p1.jpg', 'thumbs/p1_1.jpg']

let bucket
let tables

function useDb(options) {
  const db = fakeDb(tables, options)
  globalThis.__supabase = { from: db.from, storage: { from: () => bucket } }
  return db
}

beforeEach(() => {
  bucket = fakeBucket({ 'p1.jpg': 'photo', 'thumbs/p1_1.jpg': 'small' })
  tables = { products: [{ id: 'p1', name: 'Milk' }], inventory_entries: [] }
  useWarehouseStore.setState({ products: [...tables.products], inventoryEntries: [] })
})

const remove = () => useWarehouseStore.getState().deleteProduct('p1')
const listed = () => useWarehouseStore.getState().products.map((p) => p.id)

function assertNothingRemoved() {
  assert.deepEqual(bucket.names(), IMAGES)
  assert.deepEqual(bucket.calls.remove, [])
  assert.equal(tables.products.length, 1)
  assert.deepEqual(listed(), ['p1'])
}

test('a product with stock is refused and keeps its image and thumbnail', async () => {
  tables.inventory_entries.push({ id: 'lot1', product_id: 'p1' })
  const db = useDb()
  await assert.rejects(remove())
  assert.deepEqual(db.writes, [])
  assertNothingRemoved()
})

test('a deleted product loses its image and thumbnail, after the row is gone', async () => {
  const db = useDb()
  const bucketRemove = bucket.remove
  const rowsAtRemoval = []
  bucket.remove = (paths) => {
    rowsAtRemoval.push(tables.products.length)
    return bucketRemove(paths)
  }
  await remove()
  assert.deepEqual(db.writes, [{ table: 'products', type: 'delete', ids: ['p1'] }])
  assert.deepEqual(rowsAtRemoval, [0, 0])
  assert.deepEqual(bucket.names(), [])
  assert.deepEqual(listed(), [])
})

test('a failed stock check deletes nothing', async () => {
  const db = useDb({ failRequest: (request) => request.table === 'inventory_entries' })
  await assert.rejects(remove())
  assert.deepEqual(db.writes, [])
  assertNothingRemoved()
})

test('a delete the server rejects keeps the image', async () => {
  useDb({ failRequest: (request) => request.table === 'products' })
  await assert.rejects(remove())
  assertNothingRemoved()
})

test('a delete that removes no row keeps the image', async () => {
  // Row level security hides the row instead of returning an error.
  const db = fakeDb({ products: [], inventory_entries: [] })
  globalThis.__supabase = { from: db.from, storage: { from: () => bucket } }
  await assert.rejects(remove())
  assertNothingRemoved()
})

test('an image that cannot be removed does not fail the delete', async () => {
  bucket = fakeBucket({ 'p1.jpg': 'photo' }, { failRemove: true })
  useDb()
  await remove()
  assert.equal(tables.products.length, 0)
  assert.deepEqual(listed(), [])
})
