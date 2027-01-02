import { tr } from './i18n'
/**
 * The single place that decides what a lot's expiry date means. Screens, counts,
 * picking and reminders all use it, so they cannot disagree.
 *
 * Dates are calendar days (`YYYY-MM-DD`) and "today" is the phone's own day.
 * Day arithmetic is done on the calendar parts, so it is not affected by the
 * time zone or by daylight saving changes.
 */

/** `today` = expires today, which is not overdue yet. */
export type ExpiryStatus = 'expired' | 'today' | 'soon' | 'ok' | 'none'

export const DEFAULT_WARNING_DAYS = 30

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Calendar day of `date` in the phone's time zone (never via `toISOString`, which is UTC). */
export function toLocalISODate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function todayISO(now: Date = new Date()): string {
  return toLocalISODate(now)
}

export type CalendarDate = { year: number; month: number; day: number }

/** Parts of a stored date, or null when it is not a real calendar day. */
export function parseIsoDate(iso?: string | null): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso?.trim() ?? '')
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return { year, month, day }
}

function dayNumber({ year, month, day }: CalendarDate): number {
  return Date.UTC(year, month - 1, day) / MS_PER_DAY
}

export function addDaysISO(iso: string, days: number): string {
  const parts = parseIsoDate(iso)
  if (!parts) return iso
  return new Date((dayNumber(parts) + days) * MS_PER_DAY).toISOString().slice(0, 10)
}

/** Whole days from today to the expiry date (negative once overdue); null without a date. */
export function daysUntilExpiry(expiryDate?: string | null, today: string = todayISO()): number | null {
  const expiry = parseIsoDate(expiryDate)
  const from = parseIsoDate(today)
  if (!expiry || !from) return null
  return dayNumber(expiry) - dayNumber(from)
}

export function getExpiryStatus(
  expiryDate?: string | null,
  warningDays: number = DEFAULT_WARNING_DAYS,
  today: string = todayISO(),
): ExpiryStatus {
  const days = daysUntilExpiry(expiryDate, today)
  if (days === null) return 'none'
  if (days < 0) return 'expired'
  if (days === 0) return 'today'
  return days <= Math.max(1, warningDays) ? 'soon' : 'ok'
}

export type ExpiryProduct = {
  is_archived?: boolean
  ignore_expiry_warning?: boolean
  warning_days?: number | null
}

export type ExpiryLot = {
  quantity_boxes: number
  expiry_date?: string | null
}

/**
 * The state a lot is counted and warned under, using the product's own threshold.
 * Null when the lot takes no part at all: nothing left in it, or the product is
 * archived or has its expiry warning turned off.
 */
export function trackedExpiryStatus(
  lot: ExpiryLot,
  product: ExpiryProduct | null | undefined,
  today: string = todayISO(),
): ExpiryStatus | null {
  if (!(lot.quantity_boxes > 0)) return null
  if (!product || product.is_archived || product.ignore_expiry_warning) return null
  return getExpiryStatus(lot.expiry_date, product.warning_days ?? DEFAULT_WARNING_DAYS, today)
}

/** The states that are worth warning about. */
export type AlertStatus = 'expired' | 'today' | 'soon'

export function isAlertStatus(status: ExpiryStatus | null): status is AlertStatus {
  return status === 'expired' || status === 'today' || status === 'soon'
}

export const EXPIRY_STATUS_LABELS: Record<ExpiryStatus, string> = {
  get expired() { return tr('Quá hạn') },
  get today() { return tr('Hết hạn hôm nay') },
  get soon() { return tr('Sắp hết hạn') },
  get ok() { return tr('Còn hạn') },
  get none() { return tr('Không có hạn') },
}

type VersionedProduct = ExpiryProduct & { updated_at?: string }

/**
 * A lot carries the product row it was loaded with and the store keeps its own
 * list; use whichever was updated last so a changed threshold shows everywhere.
 */
export function newerProduct<T extends VersionedProduct>(
  listed: T | null | undefined,
  embedded: T | null | undefined,
): T | undefined {
  if (!listed) return embedded ?? undefined
  if (!embedded) return listed
  return Date.parse(embedded.updated_at ?? '') > Date.parse(listed.updated_at ?? '') ? embedded : listed
}
