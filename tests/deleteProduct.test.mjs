import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import { fakeBucket } from './helpers/fakeBucket.mjs'
import { useWarehouseStore } from '../stores/warehouseStore.ts'

const IMAGES = ['p1.jpg', 'thumbs/p1_1.jpg']

let bucket
let tables

function useDb({ signedIn = true, ...options } = {}) {
  const db = fakeDb(tables, options)
  globalThis.__supabase = {
    from: db.from,
    storage: { from: () => bucket },
    auth: { getSession: async () => ({ data: { session: signedIn ? {} : null } }) },
  }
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

test('a delete that removes no row while the product remains keeps the image', async () => {
  // Row level security skips the row instead of returning an error.
  const db = useDb()
  globalThis.__supabase.from = (table) => {
    const builder = db.from(table)
    builder.delete = () => builder.in('id', [])
    return builder
  }
  await assert.rejects(remove())
  assertNothingRemoved()
})

test('a product already deleted elsewhere is removed from the list with its image', async () => {
  tables.products = []
  useDb()
  await remove()
  assert.deepEqual(bucket.names(), [])
  assert.deepEqual(listed(), [])
})

test('deleting again after a lost answer succeeds', async () => {
  // The server removed the row, but the app only saw an error.
  const db = useDb()
  let lost = true
  globalThis.__supabase.from = (table) => {
    const builder = db.from(table)
    const remove = builder.delete
    builder.delete = () => {
      remove()
      if (lost) {
        lost = false
        const then = builder.then
        builder.then = (resolve, reject) =>
          then(() => ({ data: null, error: { message: 'Network request failed' } })).then(resolve, reject)
      }
      return builder
    }
    return builder
  }
  await assert.rejects(remove())
  assert.deepEqual(bucket.names(), IMAGES)
  await remove()
  assert.deepEqual(bucket.names(), [])
  assert.deepEqual(listed(), [])
})

test('a delete that removes no row and cannot be confirmed keeps the image', async () => {
  tables.products = []
  useDb({ failRequest: (request) => request.table === 'products' && request.number > 2 })
  await assert.rejects(remove())
  assert.deepEqual(bucket.calls.remove, [])
  assert.deepEqual(listed(), ['p1'])
})

test('an empty answer without a session does not count as deleted', async () => {
  tables.products = []
  useDb({ signedIn: false })
  await assert.rejects(remove())
  assert.deepEqual(bucket.calls.remove, [])
  assert.deepEqual(listed(), ['p1'])
})

test('the pictures of notes deleted with the product are removed, other notes keep theirs', async () => {
  bucket = fakeBucket({
    'p1.jpg': 'photo',
    'notes/n1-5.jpg': 'note',
    'thumbs/notes/n1-5_5.jpg': 'small',
    'notes/n2-6.jpg': 'moved',
    'notes/n3-7.jpg': 'other',
  })
  tables.internal_notes = [
    { id: 'n1', product_id: 'p1' },
    { id: 'n2', product_id: 'p1' },
    { id: 'n3', product_id: 'p2' },
  ]
  useWarehouseStore.setState({ internalNotes: [...tables.internal_notes] })
  const db = useDb()
  globalThis.__supabase.from = (table) => {
    const builder = db.from(table)
    const remove = builder.delete
    builder.delete = () => {
      // n2 was moved to another product meanwhile; the server cascades to the rest.
      tables.internal_notes[1].product_id = 'p2'
      tables.internal_notes = tables.internal_notes.filter((note) => note.product_id !== 'p1')
      return remove()
    }
    return builder
  }
  await remove()
  assert.deepEqual(bucket.names(), ['notes/n2-6.jpg', 'notes/n3-7.jpg'])
})

test('an image that cannot be removed does not fail the delete', async () => {
  bucket = fakeBucket({ 'p1.jpg': 'photo' }, { failRemove: true })
  useDb()
  await remove()
  assert.equal(tables.products.length, 0)
  assert.deepEqual(listed(), [])
})
