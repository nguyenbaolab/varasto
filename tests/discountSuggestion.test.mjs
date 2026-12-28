import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_DISCOUNT_LEVELS,
  discountLevelRanges,
  discountLevelsError,
  parseDiscountLevels,
  suggestDiscount,
} from '../utils/discountSuggestion.ts'
import { initialPercentText, parsePercentInput, sameDiscount } from '../utils/discountEdit.ts'
import { addDaysISO } from '../utils/lotStatus.ts'
import { useDiscountSettingsStore, DISCOUNT_LEVELS_KEY } from '../stores/discountSettingsStore.ts'
import { stored } from './mocks/async-storage.mjs'

const TODAY = '2026-12-28'
const product = { warning_days: 30 }
const lot = (days, extra) => ({ quantity_boxes: 4, expiry_date: addDaysISO(TODAY, days), ...extra })
const suggest = (input, options = {}) =>
  suggestDiscount({ lot: input, product, locationType: 'market', today: TODAY, ...options })

test('default levels at their exact boundaries', () => {
  const expected = [
    [15, null],
    [14, { kind: 'discount', percent: 20 }],
    [8, { kind: 'discount', percent: 20 }],
    [7, { kind: 'discount', percent: 30 }],
    [3, { kind: 'discount', percent: 30 }],
    [2, { kind: 'discount', percent: 50 }],
    [0, { kind: 'discount', percent: 50 }],
    [-1, { kind: 'remove' }],
  ]
  for (const [days, suggestion] of expected) assert.deepEqual(suggest(lot(days)), suggestion, `${days} days`)
})

test('a discounted lot is only suggested a deeper discount, never a lower or equal one', () => {
  const on = (percent) => ({ is_price_reduced: true, discount_percent: percent })
  assert.deepEqual(suggest(lot(5, on(20))), { kind: 'deepen', percent: 30, currentPercent: 20 })
  assert.deepEqual(suggest(lot(1, on(30))), { kind: 'deepen', percent: 50, currentPercent: 30 })
  assert.equal(suggest(lot(5, on(30))), null)
  assert.equal(suggest(lot(10, on(40))), null)
  // Marked discounted without a number: the level is still worth proposing.
  assert.deepEqual(suggest(lot(5, on(null))), { kind: 'discount', percent: 30 })
  // A % left over on a lot that is no longer discounted does not count.
  assert.deepEqual(suggest(lot(5, { is_price_reduced: false, discount_percent: 60 })), {
    kind: 'discount',
    percent: 30,
  })
})

test('nothing is suggested for an empty lot, a muted or archived product, or a lot without a date', () => {
  assert.equal(suggest(lot(1, { quantity_boxes: 0 })), null)
  assert.equal(suggest(lot(-3, { quantity_boxes: 0 })), null)
  assert.equal(suggest(lot(1), { product: { ...product, ignore_expiry_warning: true } }), null)
  assert.equal(suggest(lot(-3), { product: { ...product, ignore_expiry_warning: true } }), null)
  assert.equal(suggest(lot(1), { product: { ...product, is_archived: true } }), null)
  assert.equal(suggest(lot(1), { product: null }), null)
  assert.equal(suggest({ quantity_boxes: 4, expiry_date: null }), null)
})

test('a warehouse lot is to be brought to the shop floor first', () => {
  assert.deepEqual(suggest(lot(10), { locationType: 'warehouse' }), { kind: 'bringToFloor', percent: 20 })
  assert.deepEqual(suggest(lot(10, { is_price_reduced: true, discount_percent: 40 }), { locationType: 'warehouse' }), {
    kind: 'bringToFloor',
    percent: 40,
  })
  assert.deepEqual(suggest(lot(-1), { locationType: 'warehouse' }), { kind: 'remove' })
  assert.equal(suggest(lot(20), { locationType: 'warehouse' }), null)
  assert.equal(suggest(lot(5), { locationType: null }), null)
})

test('a product with a shorter warning threshold is suggested only inside it', () => {
  const short = { product: { warning_days: 5 } }
  assert.equal(suggest(lot(10), short), null)
  assert.equal(suggest(lot(6), short), null)
  assert.deepEqual(suggest(lot(5), short), { kind: 'discount', percent: 30 })
  assert.deepEqual(suggest(lot(0), { product: { warning_days: 0 } }), { kind: 'discount', percent: 50 })
})

test('edited levels are the ones used', () => {
  const levels = [
    { maxDays: 1, percent: 70 },
    { maxDays: 5, percent: 40 },
    { maxDays: 20, percent: 10 },
  ]
  assert.deepEqual(suggest(lot(20), { levels }), { kind: 'discount', percent: 10 })
  assert.deepEqual(suggest(lot(5), { levels }), { kind: 'discount', percent: 40 })
  assert.equal(suggest(lot(21), { levels }), null)
  assert.deepEqual(discountLevelRanges(levels), ['0–1 ngày', '2–5 ngày', '6–20 ngày'])
})

test('levels that overlap or have a % outside 1–99 are refused', () => {
  const draft = (rows) => rows.map(([maxDays, percent]) => ({ maxDays, percent }))
  assert.equal(discountLevelsError(DEFAULT_DISCOUNT_LEVELS), null)
  assert.deepEqual(parseDiscountLevels(draft([['2', '50'], ['7', '30'], ['14', '20']])).levels, DEFAULT_DISCOUNT_LEVELS)
  for (const rows of [
    [['7', '50'], ['7', '30'], ['14', '20']],
    [['8', '50'], ['7', '30'], ['14', '20']],
    [['2', '0'], ['7', '30'], ['14', '20']],
    [['2', '100'], ['7', '30'], ['14', '20']],
    [['2', '50'], ['7', '30.5'], ['14', '20']],
    [['', '50'], ['7', '30'], ['14', '20']],
    [['-1', '50'], ['7', '30'], ['14', '20']],
    [['2', '50'], ['7', '30'], ['366', '20']],
  ]) {
    const result = parseDiscountLevels(draft(rows))
    assert.equal(result.levels, null, JSON.stringify(rows))
    assert.ok(result.error)
  }
})

test('levels are saved on the phone, bad ones are not, and reset restores the defaults', async () => {
  stored.clear()
  const store = useDiscountSettingsStore
  const levels = [
    { maxDays: 1, percent: 60 },
    { maxDays: 4, percent: 40 },
    { maxDays: 9, percent: 15 },
  ]
  assert.ok(await store.getState().saveLevels([levels[1], levels[0], levels[2]]))
  assert.equal(stored.size, 0)
  assert.equal(await store.getState().saveLevels(levels), null)
  store.setState({ levels: DEFAULT_DISCOUNT_LEVELS })
  await store.getState().loadLevels()
  assert.deepEqual(store.getState().levels, levels)
  stored.set(DISCOUNT_LEVELS_KEY, 'not json')
  await store.getState().loadLevels()
  assert.deepEqual(store.getState().levels, DEFAULT_DISCOUNT_LEVELS)
  await store.getState().resetLevels()
  assert.equal(stored.size, 0)
})

test('the discount box opens with the suggestion only when it is higher', () => {
  const on = { is_price_reduced: true, discount_percent: 40 }
  assert.equal(initialPercentText(lot(5), { kind: 'discount', percent: 30 }), '30')
  assert.equal(initialPercentText(lot(5, on), { kind: 'bringToFloor', percent: 30 }), '40')
  assert.equal(initialPercentText(lot(5, on), null), '40')
  assert.equal(initialPercentText(lot(-1), { kind: 'remove' }), '')
  assert.deepEqual(parsePercentInput(' 25 '), { percent: 25, error: null })
  assert.deepEqual(parsePercentInput('12,5'), { percent: 12.5, error: null })
  assert.deepEqual(parsePercentInput(''), { percent: null, error: null })
  for (const bad of ['101', '-5', 'abc', '5%']) assert.ok(parsePercentInput(bad).error, bad)
  assert.ok(sameDiscount({ is_price_reduced: false }, { is_price_reduced: null, discount_percent: null }))
  assert.ok(!sameDiscount(on, { ...on, discount_percent: 30 }))
})
