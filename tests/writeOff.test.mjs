// Writing off stock, the loss report, and quantity writes that must not undo a write-off.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import {
  classifyWriteOffError,
  monthRange,
  newRequestId,
  parseWriteOffQuantity,
  summarizeWriteOffs,
} from '../utils/writeOff.ts'
import { todayLotActions } from '../utils/todayActions.ts'
import { isExpiryDataWrite } from '../utils/dataWrites.ts'
import { useWarehouseStore } from '../stores/warehouseStore.ts'
import { useWriteOffStore } from '../stores/writeOffStore.ts'

const store = () => useWarehouseStore.getState()
const availability = () => useWriteOffStore.getState().availability

beforeEach(() => {
  useWriteOffStore.getState().reset()
  useWarehouseStore.setState({
    inventoryEntries: [],
    expiryEntries: [],
    discountedEntries: [],
    productsScreenEntries: [],
    lowStockEntries: [],
    pickingListItems: [],
    pickingLists: [],
  })
})

const lot = (quantity_boxes, extra = {}) => ({
  id: 'lot1',
  zone_id: 'z1',
  quantity_boxes,
  updated_at: '2027-01-01T00:00:00Z',
  ...extra,
})

function use(tables, options, rpc) {
  const db = fakeDb(tables, options)
  globalThis.__supabase = { from: db.from, rpc }
  return db
}

const pickingList = () => ({
  picking_lists: [{ id: 'list1', title: 'Order', status: 'in_progress' }],
  picking_list_items: [
    { id: 'i1', picking_list_id: 'list1', inventory_entry_id: 'lot1', quantity_boxes: 4, is_picked: true },
  ],
})

const input = { requestId: 'r1', lotId: 'lot1', quantity: 2, reason: 'damaged', shown: { zone_id: 'z1', quantity_boxes: 5 } }

test('request ids are version 4 uuids and differ', () => {
  const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const a = newRequestId()
  assert.match(a, pattern)
  assert.match(newRequestId(() => 0.999999), pattern)
  assert.notEqual(a, newRequestId())
})

test('only a whole number from 1 to the stock is accepted', () => {
  for (const text of ['', ' ', '0', '-1', '1.5', 'abc', '6']) {
    assert.ok(parseWriteOffQuantity(text, 5).error, `«${text}»`)
  }
  assert.equal(parseWriteOffQuantity(' 5 ', 5).quantity, 5)
})

test('a reply without an error code is an unknown outcome', () => {
  assert.equal(classifyWriteOffError({ message: 'Network request failed', code: '' }), 'unknown')
  assert.equal(classifyWriteOffError({ code: '42501' }), 'forbidden')
  assert.equal(classifyWriteOffError({ code: 'PGRST202' }), 'missing')
  assert.equal(classifyWriteOffError({ code: '42883' }), 'missing')
  assert.equal(classifyWriteOffError({ code: '22023' }), 'error')
})

test('the report groups by reason and product and never adds boxes to items', () => {
  const row = (product_id, product_name, unit, quantity, reason, created_at = '2027-01-02') => ({
    product_id,
    product_name,
    unit,
    quantity,
    reason,
    created_at,
  })
  const report = summarizeWriteOffs([
    row('p1', 'Old name', 'box', 2, 'expired'),
    row('p1', 'New name', 'item', 3, 'damaged', '2027-01-09'),
    row(null, 'Gone', 'box', 1, 'expired'),
    row(null, 'Gone', 'box', 4, 'lost'),
  ])
  assert.deepEqual(report.total, { boxes: 7, items: 3 })
  assert.deepEqual(
    report.byReason.map((r) => [r.reason, r.boxes, r.items]),
    [['expired', 3, 0], ['damaged', 0, 3], ['lost', 4, 0]],
  )
  assert.deepEqual(
    report.byProduct.map((p) => [p.name, p.boxes, p.items]),
    [['Gone', 5, 0], ['New name', 2, 3]],
  )
})

test('a month runs from its first local midnight to the next one', () => {
  const { from, to } = monthRange(2026, 11)
  assert.equal(from, new Date(2026, 11, 1).toISOString())
  assert.equal(to, new Date(2027, 0, 1).toISOString())
})

test('only that month is loaded, past the server row limit', async () => {
  const at = (month, day) => new Date(2027, month, day).toISOString()
  const rows = Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, created_at: at(0, i + 1) }))
  use({ stock_write_offs: [...rows, { id: 'x', created_at: at(1, 1) }] }, { maxRows: 2 })
  const { data, error } = await store().fetchWriteOffs(2027, 0)
  assert.equal(error, null)
  assert.deepEqual(data.map((r) => r.id), ['w0', 'w1', 'w2', 'w3', 'w4'])
})

test('a missing table turns the feature off; a network failure decides nothing', async () => {
  let error = { message: 'Network request failed', code: '' }
  use({ stock_write_offs: [] }, { failRequest: () => error })
  await useWriteOffStore.getState().check()
  assert.equal(availability(), 'unknown')
  error = { code: 'PGRST205' }
  await useWriteOffStore.getState().check()
  assert.equal(availability(), 'missing')
  error = null
  await useWriteOffStore.getState().check()
  assert.equal(availability(), 'missing')
  await useWriteOffStore.getState().check(true)
  assert.equal(availability(), 'available')
  store().resetLoadCache()
  assert.equal(availability(), 'unknown')
})

test('a write-off calls the database function and takes the new quantity', async () => {
  const tables = { inventory_entries: [lot(5)] }
  const calls = []
  const db = use(tables, {}, async (name, args) => {
    calls.push([name, args])
    tables.inventory_entries[0].quantity_boxes = 3
    return { data: { status: 'saved', quantity: 3 }, error: null }
  })
  useWarehouseStore.setState({ expiryEntries: [lot(5)], lowStockEntries: [lot(5)] })

  assert.deepEqual(await store().writeOffLot(input), { status: 'saved' })
  assert.deepEqual(calls, [[
    'write_off_lot',
    {
      p_request_id: 'r1',
      p_lot_id: 'lot1',
      p_quantity: 2,
      p_reason: 'damaged',
      p_expected_quantity: 5,
      p_expected_zone_id: 'z1',
    },
  ]])
  assert.equal(store().expiryEntries[0].quantity_boxes, 3)
  assert.equal(store().lowStockEntries[0].quantity_boxes, 3)
  assert.equal(db.writes.length, 0, 'the app never changes stock itself')
})

test('duplicate counts as saved; conflict reports what is left, or that the lot moved', async () => {
  const tables = { inventory_entries: [lot(4)] }
  let status = 'duplicate'
  use(tables, {}, async () => ({ data: { status, quantity: 4 }, error: null }))
  assert.deepEqual(await store().writeOffLot(input), { status: 'saved' })
  status = 'conflict'
  assert.deepEqual(await store().writeOffLot(input), { status: 'conflict', quantity: 4 })
  tables.inventory_entries[0].zone_id = 'z2'
  assert.deepEqual(await store().writeOffLot(input), { status: 'moved' })
})

test('a deleted lot leaves the lists', async () => {
  use({ inventory_entries: [] }, {}, async () => ({ data: { status: 'gone', quantity: null }, error: null }))
  useWarehouseStore.setState({ expiryEntries: [lot(5)] })
  assert.deepEqual(await store().writeOffLot(input), { status: 'gone' })
  assert.equal(store().expiryEntries.length, 0)
})

test('a missing function turns the feature off and changes no stock', async () => {
  const db = use({ inventory_entries: [lot(5)] }, {}, async () => ({ data: null, error: { code: 'PGRST202' } }))
  assert.deepEqual(await store().writeOffLot(input), { status: 'missing' })
  assert.equal(availability(), 'missing')
  assert.equal(db.writes.length, 0)
})

test('completing a picking list keeps a write-off made after its read', async () => {
  const tables = {
    inventory_entries: [lot(10)],
    ...pickingList(),
  }
  let reads = 0
  use(tables, {
    onRequest: (request) => {
      // Between the first read and the write, someone writes off 3.
      if (request.table === 'inventory_entries' && ++reads === 2) tables.inventory_entries[0].quantity_boxes = 7
    },
  })
  useWarehouseStore.setState({ pickingListItems: pickingList().picking_list_items })
  const result = await store().completePicking('list1')
  assert.deepEqual(result, { success: true, deducted: 1, failed: [] })
  assert.equal(tables.inventory_entries[0].quantity_boxes, 3)
})

test('completing a picking list refuses when the write-off left too little', async () => {
  const tables = { inventory_entries: [lot(10)], ...pickingList() }
  let reads = 0
  use(tables, {
    onRequest: (request) => {
      if (request.table === 'inventory_entries' && ++reads === 2) tables.inventory_entries[0].quantity_boxes = 1
    },
  })
  useWarehouseStore.setState({ pickingListItems: pickingList().picking_list_items })
  const result = await store().completePicking('list1')
  assert.equal(result.success, false)
  assert.match(result.failed[0], /còn 1, cần 4/)
  assert.equal(tables.inventory_entries[0].quantity_boxes, 1)
})

test('an edited quantity is saved only over the quantity it was edited from', async () => {
  const tables = { inventory_entries: [lot(3)] }
  use(tables)
  const stale = await store().updateLotIfQuantity('lot1', { quantity_boxes: 9 }, 5)
  assert.deepEqual(stale, { status: 'conflict' })
  assert.equal(tables.inventory_entries[0].quantity_boxes, 3)
  const fresh = await store().updateLotIfQuantity('lot1', { quantity_boxes: 9 }, 3)
  assert.deepEqual(fresh, { status: 'saved' })
  assert.equal(tables.inventory_entries[0].quantity_boxes, 9)
  assert.deepEqual(await store().updateLotIfQuantity('none', { quantity_boxes: 1 }, 1), { status: 'gone' })
})

test('adding to a lot adds to what it holds now', async () => {
  const tables = { inventory_entries: [lot(2)] }
  use(tables)
  assert.deepEqual(await store().addToLot('lot1', 4), { status: 'saved', quantity: 6 })
  assert.equal(tables.inventory_entries[0].quantity_boxes, 6)
})

test('«Huỷ hàng» is offered only to writers, and only when the database has it', () => {
  const ids = (options) => todayLotActions({ suggestion: null, reduced: false, ...options }).actions.map((a) => a.id)
  assert.ok(ids({ canWrite: true, writeOff: true }).includes('writeOff'))
  assert.ok(!ids({ canWrite: true }).includes('writeOff'))
  assert.deepEqual(ids({ canWrite: false, writeOff: true }), [])
})

test('a write-off reschedules expiry reminders', () => {
  assert.equal(isExpiryDataWrite('https://x/rest/v1/rpc/write_off_lot', 'POST'), true)
  assert.equal(isExpiryDataWrite('https://x/rest/v1/rpc/update_my_last_login', 'POST'), false)
})
