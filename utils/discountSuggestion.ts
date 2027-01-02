/**
 * What the app suggests doing with a lot that is close to its date. It only ever
 * suggests: nothing here writes, and the screens save only what the user confirms.
 */

import {
  DEFAULT_WARNING_DAYS,
  daysUntilExpiry,
  getExpiryStatus,
  todayISO,
  type ExpiryProduct,
} from './lotStatus'
import { tr } from './i18n'

/** Lots with `maxDays` or fewer days left (and more than the level below) get `percent`. */
export type DiscountLevel = { maxDays: number; percent: number }

/** First estimates; the user can change them in Settings. */
export const DEFAULT_DISCOUNT_LEVELS: readonly DiscountLevel[] = [
  { maxDays: 2, percent: 50 },
  { maxDays: 7, percent: 30 },
  { maxDays: 14, percent: 20 },
]

export const MAX_LEVEL_DAYS = 365

export type DiscountSuggestion =
  /** Overdue: never discounted, it has to leave the shelf. */
  | { kind: 'remove' }
  /** Still in a warehouse: take it to the shop floor first. */
  | { kind: 'bringToFloor'; percent: number }
  | { kind: 'discount'; percent: number }
  /** Already discounted, and now due for more. */
  | { kind: 'deepen'; percent: number; currentPercent: number }

export type DiscountFields = {
  is_price_reduced?: boolean | null
  discount_percent?: number | null
}

export type DiscountLot = DiscountFields & {
  quantity_boxes: number
  expiry_date?: string | null
}

export function discountLevelFor(
  days: number,
  levels: readonly DiscountLevel[] = DEFAULT_DISCOUNT_LEVELS,
): DiscountLevel | null {
  if (days < 0) return null
  return [...levels].sort((a, b) => a.maxDays - b.maxDays).find((level) => days <= level.maxDays) ?? null
}

/** The % a lot is on now, or null when it is not discounted or no % was entered. */
export function currentDiscountPercent(lot: DiscountFields): number | null {
  const percent = Number(lot.discount_percent)
  return lot.is_price_reduced && Number.isFinite(percent) && percent > 0 ? percent : null
}

export function suggestDiscount({
  lot,
  product,
  locationType,
  levels = DEFAULT_DISCOUNT_LEVELS,
  today = todayISO(),
}: {
  lot: DiscountLot
  product: ExpiryProduct | null | undefined
  locationType: 'warehouse' | 'market' | null | undefined
  levels?: readonly DiscountLevel[]
  today?: string
}): DiscountSuggestion | null {
  if (!(lot.quantity_boxes > 0)) return null
  if (!product || product.is_archived || product.ignore_expiry_warning) return null
  const days = daysUntilExpiry(lot.expiry_date, today)
  if (days === null) return null
  if (days < 0) return { kind: 'remove' }

  const level = discountLevelFor(days, levels)
  if (!level) return null
  // A product with a shorter warning threshold is only suggested once it is inside it.
  const warningDays = product.warning_days ?? DEFAULT_WARNING_DAYS
  if (getExpiryStatus(lot.expiry_date, warningDays, today) === 'ok') return null
  if (!locationType) return null

  const current = currentDiscountPercent(lot)
  if (locationType === 'warehouse') {
    return { kind: 'bringToFloor', percent: Math.max(level.percent, current ?? 0) }
  }
  if (current === null) return { kind: 'discount', percent: level.percent }
  if (current >= level.percent) return null
  return { kind: 'deepen', percent: level.percent, currentPercent: current }
}

/** Null when the levels can be saved, otherwise what is wrong (shown to the user). */
export function discountLevelsError(levels: readonly DiscountLevel[]): string | null {
  if (levels.length !== DEFAULT_DISCOUNT_LEVELS.length) return tr('Cần đủ 3 mức.')
  let previous = -1
  for (const [index, { maxDays, percent }] of levels.entries()) {
    const name = tr('Mức {v}', { v: index + 1 })
    if (!Number.isInteger(maxDays) || maxDays < 0 || maxDays > MAX_LEVEL_DAYS) {
      return tr('{name}: số ngày phải là số nguyên từ 0 đến {MAX_LEVEL_DAYS}.', { name, MAX_LEVEL_DAYS })
    }
    if (maxDays <= previous) return tr('{name}: số ngày phải lớn hơn mức trước, các mốc không được chồng nhau.', { name })
    if (!Number.isInteger(percent) || percent < 1 || percent > 99) {
      return tr('{name}: % giảm phải là số nguyên từ 1 đến 99.', { name })
    }
    previous = maxDays
  }
  return null
}

export type DiscountLevelDraft = { maxDays: string; percent: string }

export type DiscountLevelsInput =
  | { levels: DiscountLevel[]; error: null }
  | { levels: null; error: string }

/** Reads what was typed in Settings. Only plain digits count as a number. */
export function parseDiscountLevels(drafts: readonly DiscountLevelDraft[]): DiscountLevelsInput {
  const read = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN)
  const levels = drafts.map((draft) => ({ maxDays: read(draft.maxDays), percent: read(draft.percent) }))
  const error = discountLevelsError(levels)
  return error ? { levels: null, error } : { levels, error: null }
}

/** `0–2 ngày`, `3–7 ngày`, … — the days each level covers. */
export function discountLevelRanges(levels: readonly DiscountLevel[]): string[] {
  return levels.map((level, index) => {
    const from = index === 0 ? 0 : levels[index - 1].maxDays + 1
    return from === level.maxDays ? tr('{from} ngày', { from }) : tr('{from}–{maxDays} ngày', { from, maxDays: level.maxDays })
  })
}
