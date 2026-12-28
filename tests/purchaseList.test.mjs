import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useWarehouseStore } from '../stores/warehouseStore.ts'
import { runExclusive } from '../utils/runExclusive.ts'
import { fakeDb } from './helpers/fakeDb.mjs'

const store = () => useWarehouseStore.getState()
const draft = { id: 'draft', title: 'Draft', status: 'draft', created_at: '1' }

function use(lists = [], options) {
  const tables = { order_lists: [...lists], order_items: [] }
  globalThis.__supabase = fakeDb(tables, options)
  useWarehouseStore.setState({ orderLists: [], orderItems: [] })
  return tables
}

/** What one tap on «Thêm vào danh sách nhập» does when there is at most one draft. */
async function tap(productId) {
  const lists = await store().openDraftOrderLists()
  return lists ? store().addProductToOrderList(lists[0].id, productId, productId) : 'error'
}

const products = (tables) => tables.order_items.map((item) => item.product_id)

test('two taps with no draft make one list with one line', async () => {
  const tables = use()
  assert.deepEqual(await Promise.all([tap('milk'), tap('milk')]), ['added', 'added'])
  assert.equal(tables.order_lists.length, 1)
  assert.deepEqual(products(tables), ['milk'])
})

test('two taps with a draft make one line', async () => {
  const tables = use([draft])
  await Promise.all([tap('milk'), tap('milk')])
  assert.equal(tables.order_lists.length, 1)
  assert.deepEqual(products(tables), ['milk'])
  assert.equal(await tap('milk'), 'exists')
})

test('two different products with no draft share one new list', async () => {
  const tables = use()
  assert.deepEqual(await Promise.all([tap('milk'), tap('oats')]), ['added', 'added'])
  assert.equal(tables.order_lists.length, 1)
  assert.deepEqual(products(tables).sort(), ['milk', 'oats'])
  for (const item of tables.order_items) assert.equal(item.order_list_id, tables.order_lists[0].id)
})

test('a failed list or line can be tried again', async () => {
  let broken = 'order_lists'
  const tables = use([], { failRequest: (request) => request.table === broken })
  assert.deepEqual(await Promise.all([tap('milk'), tap('oats')]), ['error', 'error'])
  broken = 'order_items'
  assert.equal(await tap('milk'), 'error')
  broken = null
  assert.equal(await tap('milk'), 'added')
  assert.equal(tables.order_lists.length, 1)
  assert.deepEqual(products(tables), ['milk'])
})

test('a run that throws is not kept', async () => {
  let offline = true
  use([], {
    onRequest: () => {
      if (offline) throw new Error('offline')
    },
  })
  await assert.rejects(store().openDraftOrderLists())
  await assert.rejects(store().addProductToOrderList('draft', 'milk', 'milk'))
  offline = false
  assert.equal(await tap('milk'), 'added')
})

test('a button stays locked while its add runs and opens again after a failure', async () => {
  const busy = new Set()
  const seen = []
  const onChange = (keys) => seen.push([...keys])
  let runs = 0
  let fail
  const first = runExclusive(busy, 'milk', () => {
    runs += 1
    return new Promise((_, reject) => {
      fail = reject
    })
  }, onChange)
  await runExclusive(busy, 'milk', async () => {
    runs += 1
  }, onChange)
  assert.equal(runs, 1)
  assert.deepEqual(seen, [['milk']])

  fail(new Error('boom'))
  await assert.rejects(first)
  assert.deepEqual(seen.at(-1), [])
  await runExclusive(busy, 'milk', async () => {
    runs += 1
  }, onChange)
  assert.equal(runs, 2)
})
