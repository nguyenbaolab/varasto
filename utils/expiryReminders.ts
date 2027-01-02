/**
 * What the phone should remind about, one notification per day.
 *
 * A repeating notification would show the same numbers every day until someone
 * opened the app. Instead each coming day gets its own one-off notification, with
 * the states worked out for that day from the data loaded now, and a note saying
 * when that data was read.
 */

import {
  countByLocationType,
  endOfMonthISO,
  formatWhMarketLabel,
  type ExpiringEntryItem,
} from './expiryCountUtils'
import { addDaysISO, daysUntilExpiry, getExpiryStatus, parseIsoDate, todayISO } from './lotStatus'
import { tr } from './i18n'

/** Stays well under the platform limits on pending notifications. */
export const REMINDER_HORIZON_DAYS = 30

export type PlannedReminder = {
  id: string
  date: Date
  title: string
  body: string
}

function shortDate(iso: string): string {
  const [, month, day] = iso.split('-')
  return `${day}/${month}`
}

/** Lines of the reminder for one day; empty when there is nothing to say. */
function linesForDay(items: ExpiringEntryItem[], day: string): string[] {
  const dated = items.map((item) => ({
    item,
    days: daysUntilExpiry(item.expiryDate, day)!,
    status: getExpiryStatus(item.expiryDate, item.warningDays, day),
  }))
  const lines: string[] = []
  const add = (label: string, matches: (row: (typeof dated)[number]) => boolean) => {
    const counts = countByLocationType(dated.filter(matches).map((row) => row.item))
    const text = formatWhMarketLabel(counts.warehouse, counts.market)
    if (text) lines.push(`${label}: ${text}`)
  }

  add(tr('Quá hạn'), (row) => row.status === 'expired')
  add(tr('Hết hạn hôm nay'), (row) => row.status === 'today')
  add(tr('Sắp hết hạn'), (row) => row.status === 'soon')

  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  if (weekday === 1) add(tr('Trong 7 ngày tới'), (row) => row.days >= 0 && row.days <= 7)
  if (day.endsWith('-01')) {
    const monthEnd = endOfMonthISO(day)
    add(tr('Hết hạn trong tháng này'), (row) => row.days >= 0 && row.item.expiryDate <= monthEnd)
  }
  return lines
}

/** `items` are the tracked lots with stock (see `collectExpiryItems`). */
export function planExpiryReminders(
  items: ExpiringEntryItem[],
  options: { now: Date; hour: number; minute: number; days?: number },
): PlannedReminder[] {
  const { now, hour, minute, days = REMINDER_HORIZON_DAYS } = options
  if (items.length === 0) return []

  const today = todayISO(now)
  const fireAt = (iso: string) => {
    const { year, month, day } = parseIsoDate(iso)!
    return new Date(year, month - 1, day, hour, minute)
  }
  const reminders: PlannedReminder[] = []

  for (let offset = 0; offset < days; offset++) {
    const day = addDaysISO(today, offset)
    const date = fireAt(day)
    if (date.getTime() <= now.getTime()) continue
    const lines = linesForDay(items, day)
    if (lines.length === 0) continue
    reminders.push({
      id: `expiry-${day}`,
      date,
      title: tr('Varasto — Hạn sử dụng {v}', { v: shortDate(day) }),
      body: [...lines, tr('Theo dữ liệu ngày {v}.', { v: shortDate(today) })].join('\n'),
    })
  }

  // After the horizon nothing else would fire; say so instead of going quiet.
  const lastDay = addDaysISO(today, days)
  reminders.push({
    id: 'expiry-stale',
    date: fireAt(lastDay),
    title: tr('Varasto — Cần cập nhật'),
    body: tr('Cảnh báo hạn chưa được cập nhật từ {v}. Mở app để xem số mới.', { v: shortDate(today) }),
  })
  return reminders
}
