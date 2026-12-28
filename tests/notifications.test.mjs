import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { AppState } from 'react-native'
import { pending } from 'expo-notifications'
import {
  bootstrapExpiryNotifications,
  cancelAllNotifications,
  startExpiryReminderRefresh,
} from '../lib/notifications.ts'
import { isExpiryDataWrite, watchExpiryWrites, onExpiryDataWrite } from '../utils/dataWrites.ts'
import { useWarehouseStore } from '../stores/warehouseStore.ts'
import { addDaysISO, todayISO } from '../utils/lotStatus.ts'
import { fakeDb } from './helpers/fakeDb.mjs'

const lot = (quantity_boxes) => ({
  id: 'lot-1',
  product_id: 'p1',
  zone_id: 'z1',
  tier: 1,
  quantity_boxes,
  expiry_date: addDaysISO(todayISO(), 2),
})
let session = { user: {} }

function setup({ quantity = 4, enabled = true } = {}) {
  const db = fakeDb({
    app_settings: [{ id: 's', notification_enabled: enabled, notification_time: '23:59' }],
    products: [{ id: 'p1', name: 'Milk', warning_days: 7, is_archived: false }],
    inventory_entries: [lot(quantity)],
    locations: [{ id: 'wh', name: 'Kho', type: 'warehouse' }],
    zones: [{ id: 'z1', name: 'A', location_id: 'wh' }],
  })
  db.auth = { getSession: async () => ({ data: { session } }) }
  globalThis.__supabase = db
  return db
}

beforeEach(() => {
  session = { user: {} }
  pending.clear()
  useWarehouseStore.getState().resetLoadCache()
})
afterEach(async () => {
  await cancelAllNotifications()
})

test('schedules dated reminders, and rescheduling never doubles them', async () => {
  setup()
  await Promise.all([
    bootstrapExpiryNotifications(),
    bootstrapExpiryNotifications(),
    bootstrapExpiryNotifications(),
  ])
  const first = [...pending.keys()]
  assert.equal(pending.get(`expiry-${todayISO()}`).trigger.type, 'date')
  assert.ok(first.includes('expiry-stale'))
  await bootstrapExpiryNotifications()
  assert.deepEqual([...pending.keys()], first)
})

test('nothing left in stock, or reminders switched off: the old schedule is removed', async () => {
  setup()
  await bootstrapExpiryNotifications()
  assert.ok(pending.size > 0)
  setup({ quantity: 0 })
  await bootstrapExpiryNotifications()
  assert.equal(pending.size, 0)

  setup()
  await bootstrapExpiryNotifications()
  setup({ enabled: false })
  await bootstrapExpiryNotifications()
  assert.equal(pending.size, 0)
})

test('signing out during a run leaves nothing scheduled', async () => {
  setup()
  const run = bootstrapExpiryNotifications()
  await cancelAllNotifications()
  await run
  assert.equal(pending.size, 0)
})

test('without a session the existing schedule is left alone', async () => {
  setup()
  await bootstrapExpiryNotifications()
  const before = pending.size
  setup({ quantity: 0 }) // row level security answers with nothing
  session = null
  await bootstrapExpiryNotifications()
  assert.equal(pending.size, before)
})

test('a save reschedules once after a pause, or at once when the app is left', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  setup()
  const stop = startExpiryReminderRefresh()
  const write = watchExpiryWrites(async () => ({ ok: true }))
  const settle = async () => {
    for (let i = 0; i < 100; i++) await new Promise((resolve) => setImmediate(resolve))
  }

  await write('https://x.test/rest/v1/inventory_entries?id=eq.1', { method: 'PATCH' })
  await write('https://x.test/rest/v1/inventory_entries?id=eq.2', { method: 'PATCH' })
  t.mock.timers.tick(59_000)
  await settle()
  assert.equal(pending.size, 0)
  t.mock.timers.tick(1_000)
  await settle()
  assert.ok(pending.size > 0)

  pending.clear()
  await write('https://x.test/rest/v1/products?id=eq.p1', { method: 'PATCH' })
  AppState.emit('background')
  await settle()
  assert.ok(pending.size > 0)
  stop()
})

test('only successful writes to lot, product, zone or location rows count', async () => {
  const url = (path) => `https://x.test${path}`
  assert.ok(isExpiryDataWrite(url('/rest/v1/inventory_entries'), 'post'))
  assert.ok(isExpiryDataWrite(url('/rest/v1/zones?id=eq.1'), 'DELETE'))
  assert.ok(!isExpiryDataWrite(url('/rest/v1/inventory_entries?select=*'), 'GET'))
  assert.ok(!isExpiryDataWrite(url('/rest/v1/inventory_entries'), 'HEAD'))
  assert.ok(!isExpiryDataWrite(url('/rest/v1/products_archive'), 'POST'))
  assert.ok(!isExpiryDataWrite(url('/auth/v1/token'), 'POST'))

  let writes = 0
  const stop = onExpiryDataWrite(() => writes++)
  await watchExpiryWrites(async () => ({ ok: false }))(url('/rest/v1/products'), { method: 'PATCH' })
  assert.equal(writes, 0)
  await watchExpiryWrites(async () => ({ ok: true }))(url('/rest/v1/products'), { method: 'PATCH' })
  stop()
  assert.equal(writes, 1)
})
