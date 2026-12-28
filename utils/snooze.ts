/**
 * "Vẫn ổn": hides one lot on the Today screen until the next day, on this phone
 * only. It comes back earlier if the lot itself changes state.
 */

import type { ExpiryStatus } from './lotStatus'

export type Snooze = { day: string; signature: string }
export type SnoozeMap = Record<string, Snooze>

type SnoozedLot = {
  expiry_date?: string | null
  zone_id?: string | null
  is_price_reduced?: boolean | null
  discount_percent?: number | null
}

/** Quantity is left out on purpose: selling one box does not make the lot news again. */
export function lotSignature(lot: SnoozedLot, status: ExpiryStatus | null): string {
  return [
    status ?? 'none',
    lot.expiry_date ?? '',
    lot.zone_id ?? '',
    lot.is_price_reduced ? 1 : 0,
    lot.discount_percent ?? '',
  ].join('|')
}

export function isSnoozed(map: SnoozeMap, lotId: string, signature: string, today: string): boolean {
  const snooze = map[lotId]
  return !!snooze && snooze.day === today && snooze.signature === signature
}

/** Drops the entries from earlier days so the stored list stays small. */
export function pruneSnoozes(map: SnoozeMap, today: string): SnoozeMap {
  return Object.fromEntries(Object.entries(map).filter(([, snooze]) => snooze.day === today))
}

export function parseSnoozes(raw: string | null): SnoozeMap {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value as SnoozeMap).filter(
        ([, snooze]) => typeof snooze?.day === 'string' && typeof snooze?.signature === 'string',
      ),
    )
  } catch {
    return {}
  }
}
