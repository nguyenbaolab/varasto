// Changing or removing a picture: the old file may go only after the row is saved.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import { fakeBucket } from './helpers/fakeBucket.mjs'
import { uploadNoteImage, uploadProductImage } from '../utils/imageUtils.ts'
import { useWarehouseStore } from '../stores/warehouseStore.ts'

const BASE = 'https://example.test/storage/v1/object/public/product-images/'
const store = () => useWarehouseStore.getState()

const KINDS = [
  {
    name: 'note',
    table: 'internal_notes',
    id: 'n1',
    base: 'notes/n1',
    neighbour: 'notes/n10.jpg',
    upload: (uri) => uploadNoteImage('n1', uri),
    save: (url) => store().updateInternalNote('n1', 'text', url),
    remove: () => store().updateInternalNote('n1', 'text', null),
    destroy: () => store().deleteInternalNote('n1'),
  },
  {
    name: 'product',
    table: 'products',
    id: 'p1',
    base: 'p1',
    neighbour: 'p10.jpg',
    upload: (uri) => uploadProductImage('p1', uri),
    save: (url) => store().updateProductImage('p1', url),
    remove: () => store().removeProductImage('p1'),
    destroy: () => store().deleteProduct('p1'),
  },
]

let bucket
let tables
let db

/** `update` breaks every save: 'rejected' returns an error, 'skipped' changes no row. */
function connect({ update } = {}) {
  db = fakeDb(tables)
  const from = (table) => {
    const builder = db.from(table)
    const save = builder.update
    if (update === 'skipped') builder.update = (patch) => save(patch).in('id', [])
    if (update === 'rejected') {
      builder.update = () => {
        const failed = {
          eq: () => failed,
          select: () => failed,
          single: () => failed,
          then: (resolve, reject) =>
            Promise.resolve({ data: null, error: { message: 'boom' } }).then(resolve, reject),
        }
        return failed
      }
    }
    return builder
  }
  globalThis.__supabase = {
    from,
    storage: { from: () => bucket },
    auth: {
      getSession: async () => ({ data: { session: {} } }),
      getUser: async () => ({ data: { user: null } }),
    },
  }
}

/** Saving reports failure by returning an error (notes) or by throwing (products). */
async function failed(save) {
  try {
    return Boolean((await save)?.error)
  } catch {
    return true
  }
}

function seed(kind) {
  const url = `${BASE}${kind.base}.jpg?v=1`
  const thumb = `thumbs/${kind.base}_1.jpg`
  bucket = fakeBucket({
    [`${kind.base}.jpg`]: 'old',
    [thumb]: 'old small',
    [kind.neighbour]: 'other record',
  })
  tables = {
    [kind.table]: [{ id: kind.id, name: 'x', reason: 'text', image_url: url }],
    inventory_entries: [],
  }
  useWarehouseStore.setState({
    internalNotes: kind.name === 'note' ? [{ ...tables[kind.table][0] }] : [],
    products: kind.name === 'product' ? [{ ...tables[kind.table][0] }] : [],
    productsPage: [],
    inventoryEntries: [],
  })
  connect()
  return { url, oldFiles: [`${kind.base}.jpg`, thumb] }
}

const row = (kind) => tables[kind.table][0]
const assertKept = (files) => {
  for (const file of files) assert.ok(bucket.files.has(file), `${file} was removed`)
  assert.equal(bucket.files.get(files[0]), 'old', 'the old picture was overwritten')
}

beforeEach(() => {
  globalThis.__manipulator = { width: 3000, height: 3000 }
})

for (const kind of KINDS) {
  test(`${kind.name}: a replaced picture goes after the new one is saved`, async () => {
    seed(kind)
    const url = await kind.upload('new')
    assert.equal(await failed(kind.save(url)), false)
    assert.equal(row(kind).image_url, url)
    const [path, version] = url.slice(BASE.length).split('?v=')
    assert.deepEqual(
      bucket.names(),
      [kind.neighbour, path, `thumbs/${path.replace('.jpg', '')}_${version}.jpg`].sort(),
    )
  })

  test(`${kind.name}: replacing twice leaves only the latest picture`, async () => {
    seed(kind)
    await kind.save(await kind.upload('second'))
    await kind.save(await kind.upload('third'))
    assert.equal(bucket.names().length, 3)
  })

  test(`${kind.name}: a removed picture goes after the row is saved`, async () => {
    seed(kind)
    assert.equal(await failed(kind.remove()), false)
    assert.equal(row(kind).image_url, null)
    assert.deepEqual(bucket.names(), [kind.neighbour])
  })

  for (const update of ['rejected', 'skipped']) {
    test(`${kind.name}: replace with a ${update} save keeps the old picture`, async () => {
      const { url, oldFiles } = seed(kind)
      connect({ update })
      const next = await kind.upload('new')
      assert.equal(await failed(kind.save(next)), true)
      assert.equal(row(kind).image_url, url)
      assertKept(oldFiles)
    })

    test(`${kind.name}: remove with a ${update} save keeps the picture`, async () => {
      const { url, oldFiles } = seed(kind)
      connect({ update })
      assert.equal(await failed(kind.remove()), true)
      assert.equal(row(kind).image_url, url)
      assertKept(oldFiles)
      assert.deepEqual(bucket.calls.remove, [])
    })
  }

  test(`${kind.name}: deleting it also removes pictures left by failed saves`, async () => {
    seed(kind)
    connect({ update: 'rejected' })
    await failed(kind.save(await kind.upload('never saved')))
    connect()
    assert.equal(await failed(kind.destroy()), false)
    assert.deepEqual(bucket.names(), [kind.neighbour])
  })
}

test('editing only the text reads and removes no picture', async () => {
  const { oldFiles } = seed(KINDS[0])
  assert.equal(await failed(store().updateInternalNote('n1', 'new text')), false)
  assert.equal(db.requests.length, 1)
  assert.deepEqual(bucket.calls.remove, [])
  assertKept(oldFiles)
})

test('a file that belongs to another record is never removed', async () => {
  seed(KINDS[0])
  bucket.files.set('p1.jpg', 'product photo')
  row(KINDS[0]).image_url = `${BASE}p1.jpg?v=1`
  assert.equal(await failed(store().updateInternalNote('n1', 'text', null)), false)
  assert.ok(bucket.files.has('p1.jpg'))
})

test('a picture that cannot be removed does not fail the save', async () => {
  seed(KINDS[1])
  bucket = fakeBucket({ 'p1.jpg': 'old' }, { failRemove: true })
  connect()
  assert.equal(await failed(store().removeProductImage('p1')), false)
  assert.equal(row(KINDS[1]).image_url, null)
})
