/** Filtering and grouping for the Today screen. */

import type { InventoryEntry, Location, Product, Zone } from '../types'
import { tr } from './i18n'

export type PlaceFilter = {
  mode: 'all' | 'warehouse' | 'market'
  locationId: string | null
  zoneId: string | null
}

/** Zone ids the filter lets through, or null when it lets everything through. */
export function scopedZoneIds(
  filter: PlaceFilter,
  locations: readonly Location[],
  zones: readonly Zone[],
): Set<string> | null {
  if (filter.zoneId) return new Set([filter.zoneId])
  if (filter.locationId) {
    return new Set(zones.filter((z) => z.location_id === filter.locationId).map((z) => z.id))
  }
  if (filter.mode === 'all') return null
  const wanted = new Set(locations.filter((l) => l.type === filter.mode).map((l) => l.id))
  return new Set(zones.filter((z) => wanted.has(z.location_id)).map((z) => z.id))
}

export function inScope<T extends { zone_id: string }>(entries: T[], scope: Set<string> | null): T[] {
  return scope ? entries.filter((entry) => scope.has(entry.zone_id)) : entries
}

/** Zone id → the kind of location it is in. */
export function zoneTypes(
  locations: readonly Location[],
  zones: readonly Zone[],
): Map<string, Location['type']> {
  const typeByLocation = new Map(locations.map((l) => [l.id, l.type]))
  const types = new Map<string, Location['type']>()
  for (const zone of zones) {
    const type = typeByLocation.get(zone.location_id)
    if (type) types.set(zone.id, type)
  }
  return types
}

export type LowStockCard = {
  productId: string
  productName: string
  totalBoxes: number
  warehouseBoxes: number
  marketBoxes: number
  lowWarningBoxes: number
}

/** Products at or below their low-stock level, among the lots in scope. */
export function buildLowStockCards(
  entries: InventoryEntry[],
  products: Product[],
  typeByZone: Map<string, Location['type']>,
): LowStockCard[] {
  const productById = new Map(products.map((p) => [p.id, p]))
  const byProduct = new Map<string, InventoryEntry[]>()
  for (const entry of entries) {
    const list = byProduct.get(entry.product_id)
    if (list) list.push(entry)
    else byProduct.set(entry.product_id, [entry])
  }

  const cards: LowStockCard[] = []
  for (const [productId, lots] of byProduct) {
    const product = productById.get(productId) ?? lots[0].product
    if (!product || product.is_archived || product.is_discontinued === true) continue
    if (product.ignore_stock_warning) continue

    let warehouseBoxes = 0
    let marketBoxes = 0
    for (const lot of lots) {
      if (typeByZone.get(lot.zone_id) === 'market') marketBoxes += lot.quantity_boxes
      else warehouseBoxes += lot.quantity_boxes
    }
    const totalBoxes = warehouseBoxes + marketBoxes
    const lowWarningBoxes = product.low_warning_boxes ?? 3
    if (totalBoxes <= lowWarningBoxes || totalBoxes === 0) {
      cards.push({
        productId,
        productName: product.name,
        totalBoxes,
        warehouseBoxes,
        marketBoxes,
        lowWarningBoxes,
      })
    }
  }
  return cards.sort((a, b) => a.productName.localeCompare(b.productName))
}

export function daysLeftLabel(days: number): string {
  if (days < 0) return tr('Quá hạn {v} ngày', { v: -days })
  return days === 0 ? tr('Hết hạn hôm nay') : tr('Còn {days} ngày', { days })
}
