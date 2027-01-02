/** What the shared discount box reads and writes. */

import { currentDiscountPercent, type DiscountFields, type DiscountSuggestion } from './discountSuggestion'
import { tr } from './i18n'

export type DiscountValue = { is_price_reduced: boolean; discount_percent: number | null }

export type PercentInput = { percent: number | null; error: null } | { percent: null; error: string }

/** Empty means "discounted, no % noted". */
export function parsePercentInput(raw: string): PercentInput {
  const text = raw.trim().replace(',', '.')
  if (!text) return { percent: null, error: null }
  const value = /^\d{1,3}(\.\d{1,2})?$/.test(text) ? Number(text) : NaN
  if (!(value >= 0 && value <= 100)) return { percent: null, error: tr('Nhập % giảm từ 0 đến 100.') }
  return { percent: value, error: null }
}

/** The box opens with the suggested % when there is one, else what the lot is on. */
export function initialPercentText(lot: DiscountFields, suggestion?: DiscountSuggestion | null): string {
  const current = currentDiscountPercent(lot)
  const suggested = suggestion && suggestion.kind !== 'remove' ? suggestion.percent : null
  const value = suggested !== null && suggested > (current ?? 0) ? suggested : current
  return value === null ? '' : String(value)
}

export function discountValueOf(lot: DiscountFields): DiscountValue {
  return {
    is_price_reduced: lot.is_price_reduced === true,
    discount_percent: lot.discount_percent == null ? null : Number(lot.discount_percent),
  }
}

export function sameDiscount(a: DiscountFields, b: DiscountFields): boolean {
  const left = discountValueOf(a)
  const right = discountValueOf(b)
  return left.is_price_reduced === right.is_price_reduced && left.discount_percent === right.discount_percent
}

export function describeDiscount(lot: DiscountFields): string {
  if (!lot.is_price_reduced) return tr('chưa giảm giá')
  const percent = currentDiscountPercent(lot)
  return percent === null ? tr('đã giảm giá') : tr('giảm {percent}%', { percent })
}
