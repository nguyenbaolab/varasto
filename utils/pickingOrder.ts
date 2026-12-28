/** Which lot to take first: earliest date that is not past (FEFO). */

import { getExpiryStatus, todayISO } from './lotStatus'

type PickableLot = {
  id: string
  quantity_boxes: number
  expiry_date?: string | null
}

/** Dated and not past, then undated, then overdue. */
function pickGroup(expiryDate: string | null | undefined, today: string): number {
  const status = getExpiryStatus(expiryDate, 1, today)
  if (status === 'expired') return 2
  return status === 'none' ? 1 : 0
}

export function sortLotsForPicking<T extends PickableLot>(
  lots: T[],
  today: string = todayISO(),
  tieBreak: (a: T, b: T) => number = () => 0,
): T[] {
  return [...lots].sort(
    (a, b) =>
      pickGroup(a.expiry_date, today) - pickGroup(b.expiry_date, today) ||
      (a.expiry_date ?? '').localeCompare(b.expiry_date ?? '') ||
      tieBreak(a, b),
  )
}

export function isOverdueLot(lot: { expiry_date?: string | null }, today: string = todayISO()): boolean {
  return getExpiryStatus(lot.expiry_date, 1, today) === 'expired'
}

/**
 * The lot to tick in advance: first in picking order that still has stock, is not
 * overdue and is not already on the list. Null when there is none, so an overdue
 * lot is only ever taken because someone chose it.
 */
export function suggestLotForPicking<T extends PickableLot>(
  lots: T[],
  excludeIds: ReadonlySet<string> = new Set(),
  today: string = todayISO(),
): T | null {
  return (
    sortLotsForPicking(lots, today).find(
      (lot) => lot.quantity_boxes > 0 && !excludeIds.has(lot.id) && !isOverdueLot(lot, today),
    ) ?? null
  )
}

/** True when there is stock but every bit of it is past its date. */
export function allStockOverdue(lots: PickableLot[], today: string = todayISO()): boolean {
  const stocked = lots.filter((lot) => lot.quantity_boxes > 0)
  return stocked.length > 0 && stocked.every((lot) => isOverdueLot(lot, today))
}
