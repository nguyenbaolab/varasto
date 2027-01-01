/** The values the lot editor writes to a lot. */

import type { InventoryEntry, Location } from '../types'

export function buildLotPatch({
  quantity,
  expiryIso,
  notes,
  barcode,
  isSpecial,
  locationType,
}: {
  quantity: number
  expiryIso: string | null
  notes: string
  barcode: string
  isSpecial: boolean
  locationType: Location['type']
}): Partial<InventoryEntry> {
  return {
    quantity_boxes: quantity,
    expiry_date: expiryIso,
    // null, not undefined: an undefined field is left out of the request, so the old note would stay.
    notes: notes.trim() || null,
    barcode: barcode.trim() || undefined,
    ...(locationType === 'market' ? { is_special: isSpecial } : {}),
  }
}
