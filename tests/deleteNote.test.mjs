import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import { fakeBucket } from './helpers/fakeBucket.mjs'
import { useWarehouseStore } from '../stores/warehouseStore.ts'

const IMAGES = ['notes/n1.jpg', 'thumbs/notes/n1_1.jpg']
const NOTE = { id: 'n1', reason: 'broken box', image_url: 'https://example.test/notes/n1.jpg?v=1' }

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
  bucket = fakeBucket({ 'notes/n1.jpg': 'photo', 'thumbs/notes/n1_1.jpg': 'small' })
  tables = { internal_notes: [{ ...NOTE }] }
  useWarehouseStore.setState({ internalNotes: [{ ...NOTE }] })
})

const remove = () => useWarehouseStore.getState().deleteInternalNote('n1')
const listed = () => useWarehouseStore.getState().internalNotes.map((n) => n.id)

function assertNothingRemoved() {
  assert.deepEqual(bucket.names(), IMAGES)
  assert.deepEqual(bucket.calls.remove, [])
  assert.deepEqual(listed(), ['n1'])
}

test('a deleted note loses its image and thumbnail, after the row is gone', async () => {
  const db = useDb()
  const bucketRemove = bucket.remove
  const rowsAtRemoval = []
  bucket.remove = (paths) => {
    rowsAtRemoval.push(tables.internal_notes.length)
    return bucketRemove(paths)
  }
  assert.deepEqual(await remove(), { error: null })
  assert.deepEqual(db.writes, [{ table: 'internal_notes', type: 'delete', ids: ['n1'] }])
  assert.deepEqual(rowsAtRemoval, [0, 0])
  assert.deepEqual(bucket.names(), [])
  assert.deepEqual(listed(), [])
})

test('a delete the server rejects keeps the image', async () => {
  useDb({ failRequest: () => true })
  assert.ok((await remove()).error)
  assertNothingRemoved()
})

test('a delete that removes no row while the note remains keeps the image', async () => {
  // Row level security skips the row instead of returning an error.
  const db = useDb()
  globalThis.__supabase.from = (table) => {
    const builder = db.from(table)
    builder.delete = () => builder.in('id', [])
    return builder
  }
  assert.ok((await remove()).error)
  assert.equal(tables.internal_notes.length, 1)
  assertNothingRemoved()
})

test('a note that was already deleted is removed from the list with its image', async () => {
  tables.internal_notes = []
  useDb()
  assert.deepEqual(await remove(), { error: null })
  assert.deepEqual(bucket.names(), [])
  assert.deepEqual(listed(), [])
})

test('an empty answer without a session does not count as deleted', async () => {
  tables.internal_notes = []
  useDb({ signedIn: false })
  assert.ok((await remove()).error)
  assertNothingRemoved()
})

test('an image that cannot be removed does not fail the delete', async () => {
  bucket = fakeBucket({ 'notes/n1.jpg': 'photo' }, { failRemove: true })
  useDb()
  assert.deepEqual(await remove(), { error: null })
  assert.deepEqual(listed(), [])
})
