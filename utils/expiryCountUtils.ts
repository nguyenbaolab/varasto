/** Lots with an expiry date, as the alert screen and the reminders list them. */

import type { InventoryEntry, Location, Product, Zone } from '../types'
import {
  daysUntilExpiry,
  newerProduct,
  todayISO,
  trackedExpiryStatus,
  type ExpiryStatus,
} from './lotStatus'
import { tr } from './i18n'

export { toLocalISODate } from './lotStatus'

/** Lot counts, split by the kind of location. */
export type ExpiryModeCounts = {
  warehouse: number
  market: number
}

/** Formats "X lô (kho) · Y lô (siêu thị)", omitting zero parts; null when both are 0. */
export function formatWhMarketLabel(warehouse: number, market: number): string | null {
  const parts: string[] = []
  if (warehouse > 0) parts.push(tr('{warehouse} lô (kho)', { warehouse }))
  if (market > 0) parts.push(tr('{market} lô (siêu thị)', { market }))
  return parts.length > 0 ? parts.join(' · ') : null
}

/** One expiring-lot row for the ExpiryAlert UI. */
export type ExpiringEntryItem = {
  entryId: string
  productId: string
  productName: string
  productImageUrl: string | null
  zoneName: string
  locationName: string
  locationType: 'warehouse' | 'market'
  tier: number
  quantityBoxes: number
  expiryDate: string
  warningDays: number
  daysUntilExpiry: number
  status: Exclude<ExpiryStatus, 'none'>
}

/**
 * Every lot that has a date, still has stock and whose product is tracked,
 * earliest date first.
 */
export function collectExpiryItems(
  inventoryEntries: InventoryEntry[],
  products: Product[],
  allLocations: Location[],
  zones: Zone[],
  today: string = todayISO(),
): ExpiringEntryItem[] {
  const productById = new Map(products.map((p) => [p.id, p]))
  const locationById = new Map(allLocations.map((l) => [l.id, l]))
  const zoneById = new Map(zones.map((z) => [z.id, z]))
  const items: ExpiringEntryItem[] = []

  for (const entry of inventoryEntries) {
    const product = newerProduct(productById.get(entry.product_id), entry.product)
    const status = trackedExpiryStatus(entry, product, today)
    if (!product || status === null || status === 'none') continue

    const zone = zoneById.get(entry.zone_id)
    const location = zone ? locationById.get(zone.location_id) : undefined
    if (!zone || !location) continue

    items.push({
      entryId: entry.id,
      productId: entry.product_id,
      productName: product.name,
      productImageUrl: product.image_url ?? null,
      zoneName: zone.name,
      locationName: location.name,
      locationType: location.type,
      tier: entry.tier,
      quantityBoxes: entry.quantity_boxes,
      expiryDate: entry.expiry_date!,
      warningDays: product.warning_days ?? 30,
      daysUntilExpiry: daysUntilExpiry(entry.expiry_date, today)!,
      status,
    })
  }

  return items.sort(
    (a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.productName.localeCompare(b.productName, 'vi'),
  )
}

export function countByLocationType(items: ExpiringEntryItem[]): ExpiryModeCounts {
  let warehouse = 0
  for (const item of items) if (item.locationType === 'warehouse') warehouse++
  return { warehouse, market: items.length - warehouse }
}

export type ExpirySectionKey = 'expired' | 'today' | 'day1' | 'day2' | 'day3' | 'week' | 'month' | 'later'

/** Last day of the month `iso` falls in. */
export function endOfMonthISO(iso: string): string {
  const [year, month] = iso.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

/**
 * The alert screen's sections. A lot is in at most one. `later` holds what is
 * already "soon" for its product but dated after this month, so every counted lot
 * is on the screen.
 */
export function buildExpirySections(
  items: ExpiringEntryItem[],
  today: string = todayISO(),
): Record<ExpirySectionKey, ExpiringEntryItem[]> {
  const monthEnd = endOfMonthISO(today)
  const sections: Record<ExpirySectionKey, ExpiringEntryItem[]> = {
    expired: [], today: [], day1: [], day2: [], day3: [], week: [], month: [], later: [],
  }
  for (const item of items) {
    const days = item.daysUntilExpiry
    if (days < 0) sections.expired.push(item)
    else if (days === 0) sections.today.push(item)
    else if (days <= 3) sections[`day${days as 1 | 2 | 3}`].push(item)
    else if (days <= 7) sections.week.push(item)
    else if (item.expiryDate <= monthEnd) sections.month.push(item)
    else if (item.status === 'soon') sections.later.push(item)
  }
  return sections
}
