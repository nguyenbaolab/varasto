import { tr } from './i18n'
/**
 * Rules for recording written-off stock and summing it for the loss report.
 * The database function `write_off_lot` does the deduction; nothing here
 * changes stock.
 */

export type WriteOffReason = 'expired' | 'damaged' | 'lost' | 'other'

export const WRITE_OFF_REASONS: { key: WriteOffReason; label: string }[] = [
  { key: 'expired', get label() { return tr('Hết hạn') } },
  { key: 'damaged', get label() { return tr('Hỏng') } },
  { key: 'lost', get label() { return tr('Mất') } },
  { key: 'other', get label() { return tr('Khác') } },
]

export function reasonLabel(reason: string): string {
  return WRITE_OFF_REASONS.find((r) => r.key === reason)?.label ?? reason
}

export type StockWriteOff = {
  id: string
  lot_id: string
  product_id: string | null
  product_name: string
  location_id: string | null
  location_name: string | null
  zone_name: string | null
  tier: number | null
  expiry_date: string | null
  discount_percent: number | null
  unit: 'box' | 'item'
  quantity: number
  quantity_before: number
  reason: WriteOffReason
  created_by_name: string | null
  created_at: string
}

/**
 * A random UUID v4 naming one attempt, so the database deducts it only once.
 * It only has to be unique, not secret (Hermes has no `crypto.randomUUID`).
 */
export function newRequestId(random: () => number = Math.random): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(random() * 16)
    return (c === 'x' ? r : (r & 3) | 8).toString(16)
  })
}

export function parseWriteOffQuantity(
  text: string,
  available: number,
): { quantity: number; error: null } | { quantity: null; error: string } {
  const quantity = Number(text.trim())
  if (!text.trim() || !Number.isInteger(quantity) || quantity <= 0) {
    return { quantity: null, error: tr('Số lượng huỷ phải là số nguyên lớn hơn 0.') }
  }
  if (quantity > available) return { quantity: null, error: tr('Lô chỉ còn {available}.', { available }) }
  return { quantity, error: null }
}

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code ?? ''

/** The history table has not been installed (or was rolled back). */
export function isMissingTableError(error: unknown): boolean {
  return ['PGRST205', '42P01'].includes(codeOf(error))
}

export function isMissingFunctionError(error: unknown): boolean {
  return ['PGRST202', '42883'].includes(codeOf(error))
}

/**
 * What a failed `write_off_lot` call means. Without an error code the reply
 * never arrived, so the stock may or may not have been deducted.
 */
export function classifyWriteOffError(error: unknown): 'missing' | 'forbidden' | 'unknown' | 'error' {
  if (isMissingFunctionError(error)) return 'missing'
  if (codeOf(error) === '42501') return 'forbidden'
  return codeOf(error) ? 'error' : 'unknown'
}

/** ISO bounds of a calendar month in the phone's time zone; `month` is 0–11. */
export function monthRange(year: number, month: number): { from: string; to: string } {
  return {
    from: new Date(year, month, 1).toISOString(),
    to: new Date(year, month + 1, 1).toISOString(),
  }
}

/** Boxes and single items are never added together. */
export type Split = { boxes: number; items: number }

export type LossReport = {
  total: Split
  byReason: ({ reason: WriteOffReason; label: string } & Split)[]
  byProduct: ({ key: string; name: string } & Split)[]
}

function add(split: Split, row: StockWriteOff) {
  if (row.unit === 'item') split.items += row.quantity
  else split.boxes += row.quantity
}

export function summarizeWriteOffs(rows: StockWriteOff[]): LossReport {
  const total: Split = { boxes: 0, items: 0 }
  const reasons = new Map<WriteOffReason, Split>()
  const products = new Map<string, { key: string; name: string; latest: string } & Split>()

  for (const row of rows) {
    add(total, row)

    const reason = reasons.get(row.reason) ?? { boxes: 0, items: 0 }
    add(reason, row)
    reasons.set(row.reason, reason)

    // A deleted product loses its id; its rows are then grouped by the name they kept.
    const key = row.product_id ?? `name:${row.product_name}`
    const product = products.get(key) ?? { key, name: row.product_name, latest: '', boxes: 0, items: 0 }
    add(product, row)
    if (row.created_at > product.latest) {
      product.latest = row.created_at
      product.name = row.product_name
    }
    products.set(key, product)
  }

  return {
    total,
    byReason: WRITE_OFF_REASONS.filter((r) => reasons.has(r.key)).map((r) => ({
      reason: r.key,
      label: r.label,
      ...reasons.get(r.key)!,
    })),
    byProduct: [...products.values()]
      .sort((a, b) => b.boxes - a.boxes || b.items - a.items || a.name.localeCompare(b.name))
      .map(({ key, name, boxes, items }) => ({ key, name, boxes, items })),
  }
}
