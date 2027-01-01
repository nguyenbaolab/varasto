// Emptying a lot note or barcode has to reach the server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './helpers/fakeDb.mjs'
import { buildLotPatch } from '../utils/lotPatch.ts'
import { useWarehouseStore } from '../stores/warehouseStore.ts'

const draft = {
  quantity: 3,
  expiryIso: null,
  notes: '',
  barcode: '',
  isSpecial: false,
  locationType: 'warehouse',
}

test('an emptied note is sent to the server as null', async () => {
  const tables = { inventory_entries: [{ id: 'lot1', notes: 'old note' }] }
  const db = fakeDb(tables)
  globalThis.__supabase = { from: db.from }

  await useWarehouseStore.getState().updateInventoryEntry('lot1', buildLotPatch({ ...draft, notes: '  ' }))

  // The request body is JSON, which drops undefined fields.
  const sent = JSON.parse(JSON.stringify(db.writes[0].patch))
  assert.equal(sent.notes, null)
})

test('an emptied barcode is sent to the server as null', async () => {
  const tables = { inventory_entries: [{ id: 'lot1', barcode: '6400000000000' }] }
  const db = fakeDb(tables)
  globalThis.__supabase = { from: db.from }

  await useWarehouseStore.getState().updateInventoryEntry('lot1', buildLotPatch({ ...draft, barcode: ' ' }))

  const sent = JSON.parse(JSON.stringify(db.writes[0].patch))
  assert.equal(sent.barcode, null)
})

test('a written note and barcode are trimmed', () => {
  const patch = buildLotPatch({ ...draft, notes: ' top shelf ', barcode: ' 123 ' })
  assert.equal(patch.notes, 'top shelf')
  assert.equal(patch.barcode, '123')
})
