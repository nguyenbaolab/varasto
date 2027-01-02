import { parseIsoDate } from './lotStatus'
import { tr } from './i18n'

/** ISO YYYY-MM-DD → DD/MM/YYYY cho ô edit (rỗng nếu không có hạn). */
export function isoExpiryToDisplay(iso?: string | null): string {
  if (!iso?.trim()) return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (!match) return ''
  return `${match[3]}/${match[2]}/${match[1]}`
}

/** A year outside this window is treated as a typing mistake. */
export function expiryYearRange(now: Date = new Date()): { min: number; max: number } {
  const year = now.getFullYear()
  return { min: year - 10, max: year + 30 }
}

/** `iso` is null for an empty field (no expiry date). */
export type ExpiryInput = { iso: string | null; error: null } | { iso: null; error: string }

/**
 * Reads a typed expiry date: DD/MM/YYYY, or MM/YYYY meaning the 1st of the month.
 * `.` and `-` work as separators too. The stored value is built from the typed
 * numbers, never through a Date in some time zone, so it cannot shift by a day.
 */
export function checkExpiryInput(raw: string, now: Date = new Date()): ExpiryInput {
  const value = raw.trim()
  if (!value) return { iso: null, error: null }

  const full = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(value)
  const monthYear = /^(\d{1,2})[/.-](\d{4})$/.exec(value)
  if (!full && !monthYear) {
    return { iso: null, error: tr('Nhập hạn dạng DD/MM/YYYY hoặc MM/YYYY.') }
  }

  const day = full ? Number(full[1]) : 1
  const month = Number(full ? full[3] : monthYear![1])
  const year = Number(full ? full[4] : monthYear![2])

  if (month < 1 || month > 12) {
    return { iso: null, error: tr('Tháng {month} không tồn tại.', { month }) }
  }
  const { min, max } = expiryYearRange(now)
  if (year < min || year > max) {
    return { iso: null, error: tr('Năm {year} không hợp lý (từ {min} đến {max}).', { year, min, max }) }
  }
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  if (!parseIsoDate(iso)) {
    return { iso: null, error: tr('Ngày {day}/{month}/{year} không tồn tại.', { day, month, year }) }
  }
  return { iso, error: null }
}

/** DD/MM/YYYY hoặc MM/YYYY → YYYY-MM-DD; rỗng → undefined; không hợp lệ → undefined. */
export function parseDisplayDateToIso(raw: string): string | undefined {
  return checkExpiryInput(raw).iso ?? undefined
}

export function isValidDisplayDate(display: string): boolean {
  return checkExpiryInput(display).error === null
}

/** Weeks of a month, Monday first; null pads the days that belong to other months. */
export function monthGrid(year: number, month: number): (number | null)[][] {
  const firstWeekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const cells: (number | null)[] = [
    ...Array<null>(firstWeekday).fill(null),
    ...Array.from({ length: days }, (_, i) => i + 1),
  ]
  while (cells.length % 7 !== 0) cells.push(null)
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7))
}
