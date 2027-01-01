// An old screen cannot reopen a picking list, and failed lot saves are reported.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import { useWarehouseStore } from '../stores/warehouseStore.ts'

const store = () => useWarehouseStore.getState()

function use(tables, options) {
  const db = fakeDb(tables, options)
  globalThis.__supabase = { from: db.from }
  return db
}

beforeEach(() => useWarehouseStore.setState({ inventoryEntries: [], expiryEntries: [], pickingLists: [] }))

const list = (status) => ({ picking_lists: [{ id: 'list1', status }], picking_list_items: [] })

test('a list is started and reverted from the status it has', async () => {
  const tables = list('draft')
  use(tables)
  assert.deepEqual(await store().startPicking('list1'), { status: 'saved' })
  assert.equal(tables.picking_lists[0].status, 'in_progress')
  assert.deepEqual(await store().revertPickingToDraft('list1'), { status: 'saved' })
  assert.equal(tables.picking_lists[0].status, 'draft')
})

test('an old screen cannot reopen a completed list', async () => {
  const tables = list('completed')
  use(tables)
  useWarehouseStore.setState({ pickingLists: [{ id: 'list1', status: 'in_progress' }] })
  assert.deepEqual(await store().revertPickingToDraft('list1'), { status: 'changed' })
  assert.deepEqual(await store().startPicking('list1'), { status: 'changed' })
  assert.equal(tables.picking_lists[0].status, 'completed')
  assert.equal(store().pickingLists[0].status, 'completed', 'the screen is refreshed')
})

test('a failed status change is reported', async () => {
  use(list('draft'), { failRequest: () => true })
  assert.deepEqual(await store().startPicking('list1'), { status: 'error' })
})

test('a failed add is reported and shows no lot', async () => {
  use({ inventory_entries: [] }, { failRequest: () => ({ message: 'Failed to fetch' }) })
  const { error } = await store().addInventoryEntry({ quantity_boxes: 1 })
  assert.match(error, /kết nối/)
  assert.equal(store().inventoryEntries.length, 0)
})

test('a failed or rowless edit is reported and leaves the screen as it was', async () => {
  const shown = [{ id: 'lot1', notes: 'old' }]
  useWarehouseStore.setState({ inventoryEntries: shown })
  use({ inventory_entries: [{ id: 'lot1', notes: 'old' }] }, { failRequest: () => true })
  assert.ok((await store().updateInventoryEntry('lot1', { notes: 'new' })).error)
  use({ inventory_entries: [] })
  assert.ok((await store().updateInventoryEntry('lot1', { notes: 'new' })).error)
  assert.equal(store().inventoryEntries[0].notes, 'old')
})

test('a saved add and edit report no error', async () => {
  use({ inventory_entries: [] })
  assert.deepEqual(await store().addInventoryEntry({ id: 'lot1', quantity_boxes: 1 }), { error: null })
  assert.deepEqual(await store().updateInventoryEntry('lot1', { notes: 'x' }), { error: null })
})
