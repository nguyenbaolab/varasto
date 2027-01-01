// Completing a picking list must never deduct the same line twice.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import { useWarehouseStore } from '../stores/warehouseStore.ts'

const store = () => useWarehouseStore.getState()

const line = (id, lot, quantity_boxes, is_picked = true) => ({
  id,
  picking_list_id: 'list1',
  inventory_entry_id: lot,
  quantity_boxes,
  is_picked,
})

/** «ok» has enough stock for its line, «low» does not. */
const order = () => ({
  inventory_entries: [
    { id: 'ok', quantity_boxes: 10 },
    { id: 'low', quantity_boxes: 1 },
  ],
  picking_lists: [{ id: 'list1', title: 'Order', status: 'in_progress' }],
  picking_list_items: [line('a', 'ok', 4), line('b', 'low', 3), line('c', 'ok', 1, false)],
})

const stock = (tables) => Object.fromEntries(tables.inventory_entries.map((e) => [e.id, e.quantity_boxes]))
const listOf = (tables, lineId) =>
  tables.picking_lists.find((l) => l.id === tables.picking_list_items.find((i) => i.id === lineId).picking_list_id)

function open(tables, options) {
  globalThis.__supabase = { from: fakeDb(tables, options).from }
  useWarehouseStore.setState({
    pickingLists: structuredClone(tables.picking_lists),
    pickingListItems: structuredClone(tables.picking_list_items),
  })
}

beforeEach(() => useWarehouseStore.setState({ expiryEntries: [], inventoryEntries: [] }))

test('a full run deducts once and completes the same list', async () => {
  const tables = order()
  tables.inventory_entries[1].quantity_boxes = 5
  open(tables)
  assert.deepEqual(await store().completePicking('list1'), { success: true, deducted: 2, failed: [] })
  assert.deepEqual(stock(tables), { ok: 6, low: 2 })
  assert.equal(tables.picking_lists.length, 1)
  assert.equal(tables.picking_lists[0].status, 'completed')
})

test('retrying after a partial run deducts only what was not deducted', async () => {
  const tables = order()
  open(tables)
  const first = await store().completePicking('list1')
  assert.equal(first.deducted, 1)
  assert.equal(first.movedTo, 'Order (đã trừ)')
  assert.equal(first.closed, false)
  assert.equal(listOf(tables, 'a').status, 'completed')
  assert.equal(listOf(tables, 'b').status, 'in_progress')
  assert.equal(listOf(tables, 'c').id, 'list1', 'an unpicked line stays')

  await store().completePicking('list1')
  assert.deepEqual(stock(tables), { ok: 6, low: 1 })

  tables.inventory_entries[1].quantity_boxes = 3
  assert.equal((await store().completePicking('list1')).success, true)
  assert.deepEqual(stock(tables), { ok: 6, low: 0 })
})

test('a screen with old lines does not deduct what another device already did', async () => {
  const tables = order()
  open(tables)
  const stale = {
    pickingLists: store().pickingLists,
    pickingListItems: store().pickingListItems,
  }
  await store().completePicking('list1')
  useWarehouseStore.setState(stale)
  await store().completePicking('list1')
  assert.deepEqual(stock(tables), { ok: 6, low: 1 })
})

test('a list already completed elsewhere is not deducted', async () => {
  const tables = order()
  open(tables)
  tables.picking_lists[0].status = 'completed'
  const result = await store().completePicking('list1')
  assert.equal(result.deducted, 0)
  assert.deepEqual(stock(tables), { ok: 10, low: 1 })
})

test('two completions at the same time deduct once', async () => {
  const tables = order()
  open(tables)
  await Promise.all([store().completePicking('list1'), store().completePicking('list1')])
  assert.deepEqual(stock(tables), { ok: 6, low: 1 })
})

test('when stock cannot be read nothing changes and the list stays open', async () => {
  const tables = order()
  open(tables, { failRequest: (r) => r.table === 'inventory_entries' })
  const result = await store().completePicking('list1')
  assert.equal(result.deducted, 0)
  assert.deepEqual(stock(tables), { ok: 10, low: 1 })
  assert.equal(tables.picking_lists[0].status, 'in_progress')
})

test('a write without a reply is not offered for retry', async () => {
  const tables = order()
  let calls = 0
  // Request 1 on the lots is the read, 2 the write of lot «ok».
  open(tables, { failRequest: (r) => r.table === 'inventory_entries' && ++calls === 2 })
  const result = await store().completePicking('list1')
  assert.match(result.failed.join(), /chưa rõ/)
  assert.equal(listOf(tables, 'a').title, 'Order (cần kiểm tra)')
  assert.equal(listOf(tables, 'b').status, 'in_progress')
})

test('if the deducted lines cannot be moved the list stays closed', async () => {
  const tables = order()
  // The second request on picking_lists creates the list for the deducted lines.
  let calls = 0
  open(tables, { failRequest: (r) => r.table === 'picking_lists' && ++calls === 2 })
  const result = await store().completePicking('list1')
  assert.equal(result.closed, true)
  assert.equal(tables.picking_lists[0].status, 'completed')
  await store().completePicking('list1')
  assert.deepEqual(stock(tables), { ok: 6, low: 1 })
})

test('a lost reply never reopens a list another device completed', async () => {
  const tables = order()
  open(tables, { failRequest: (r) => r.table === 'picking_lists' && r.number === 1 })
  Object.assign(tables.picking_lists[0], { status: 'completed', completed_at: '2027-01-01T00:00:00.000Z' })
  await store().completePicking('list1')
  assert.equal(tables.picking_lists[0].status, 'completed')
  assert.deepEqual(stock(tables), { ok: 10, low: 1 })
})
