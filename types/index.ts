import { getExpiryStatus, type ExpiryStatus } from '../utils/lotStatus'
import { isoExpiryToDisplay } from '../utils/dateUtils'
import { tr } from '../utils/i18n'

export type Location = {
  id: string
  name: string
  /** F36 Market mode — 'warehouse' | 'market' */
  type: 'warehouse' | 'market'
  description?: string
  created_at: string
  grid_rows: number
  grid_cols: number
}

export type ZoneCell = {
  row: number
  col: number
}

export type Zone = {
  id: string
  location_id: string
  name: string
  cells: ZoneCell[]
  has_tiers: boolean
  tier_count: number
  color: string
  notes?: string
  updated_at: string
}

/** F30 — phân loại cấp 1 (VD: Đồ khô). */
export type ProductCategoryL1 = {
  id: string
  name: string
  created_at: string
}

/** F30 — phân loại cấp 2 (VD: Mì), thuộc một cấp 1. */
export type ProductCategoryL2 = {
  id: string
  level1_id: string
  name: string
  created_at: string
}

export type Product = {
  id: string
  name: string
  image_url?: string
  notes?: string
  warning_days: number
  low_warning_boxes: number
  low_critical_boxes: number
  /** F32 — bỏ qua cảnh báo hết hạn cho SP này */
  ignore_expiry_warning: boolean
  /** F32 — bỏ qua cảnh báo hết hàng cho SP này */
  ignore_stock_warning: boolean
  is_archived: boolean
  /** A5 — thời điểm cập nhật gần nhất của record products */
  updated_at?: string
  /** Tab Sắp hết hàng: không nhập nữa. */
  is_discontinued?: boolean
  /** F28 — lý do không nhập nữa (tách khỏi notes). */
  discontinued_reason?: string
  created_at: string
  /** F30 — optional FK → product_categories_l1 */
  category_level1_id?: string | null
  /** F30 — optional FK → product_categories_l2 */
  category_level2_id?: string | null
}

export type OrderListStatus = 'draft' | 'confirmed' | 'placed'

export type OrderList = {
  id: string
  title: string
  status: OrderListStatus
  created_at: string
  updated_at: string
}

export type OrderItem = {
  id: string
  order_list_id: string
  product_id?: string | null
  product_name: string
  quantity_boxes: number
  notes?: string | null
  is_manual: boolean
  created_at: string
  updated_at: string
}

// === Picking List (F34) ===
export type PickingListStatus = 'draft' | 'in_progress' | 'completed'

export interface PickingList {
  id: string
  title: string
  status: PickingListStatus
  completed_at?: string | null
  created_at: string
  updated_at: string
}

export interface PickingListItem {
  id: string
  picking_list_id: string
  inventory_entry_id: string
  product_id: string
  zone_id: string
  tier: number
  quantity_boxes: number
  is_picked: boolean
  notes: string | null
  created_at: string
  updated_at: string
  // Joined fields (populated by select query)
  product?: Product
  zone?: Zone
  inventory_entry?: InventoryEntry
}

export type LocateIntent = {
  productName: string
  locationId: string
  zoneId: string
}

export type UserRole = 'super_admin' | 'admin' | 'staff' | 'guest'

export type UserProfile = {
  id: string
  role: UserRole
  is_disabled: boolean
  last_login_at: string | null
  created_at: string
}

export type UserProfileWithEmail = UserProfile & {
  email: string
}

/** B1 — lịch sử mã vạch per sản phẩm (UNIQUE barcode toàn hệ thống). */
export interface ProductBarcode {
  id: string
  product_id: string
  barcode: string
  first_scanned_at: string
  last_scanned_at: string
}

export type InventoryEntry = {
  id: string
  product_id: string
  zone_id: string
  tier: number
  quantity_boxes: number
  barcode?: string | null
  /** Tab Sắp hết hạn: đã giảm giá cho lô này hay chưa. */
  is_price_reduced?: boolean
  /** YYYY-MM-DD; null when the lot has no date. */
  expiry_date?: string | null
  notes?: string | null
  /** F36 Market — hàng đặc biệt trên siêu thị */
  is_special: boolean
  /** F36 Market — checklist Kiểm hàng */
  is_checked: boolean
  /** D1 — % giảm giá (0–100); NULL = không giảm giá */
  discount_percent?: number | null
  updated_at: string
  product?: Product
  zone?: Zone
}

/** F31 — folder ghi chú nội bộ */
export interface InternalNoteFolder {
  id: string
  name: string
  is_default: boolean
  created_at: string
}

/** F31 — ghi chú nội bộ theo sản phẩm (hoặc tên tự do) */
export type InternalNote = {
  id: string
  product_id: string | null
  custom_product_name: string | null
  reason: string
  image_url?: string | null
  folder_id?: string | null
  created_by: string | null
  created_at: string
  product?: Product
}

export type AuditLog = {
  id: string
  table_name: 'inventory_entries' | 'products' | 'product_barcodes' | 'user_profiles' | 'internal_notes'
  action: 'INSERT' | 'UPDATE' | 'DELETE' | 'CONFLICT'
  record_id: string | null
  location_id: string | null
  changed_by: string | null
  changed_by_name: string | null
  changed_at: string
  old_data: Record<string, unknown> | null
  new_data: Record<string, unknown> | null
}

export type { ExpiryStatus }
export type CombinedStatus = 'expired' | 'today' | 'critical' | 'warning' | 'ok'

/**
 * Worst of stock level and expiry. An empty lot is red for being out of stock;
 * its date no longer counts. `ignoreExpiry` is the product's opt-out.
 */
export function getCombinedStatus(
  quantity_boxes: number,
  expiry_date?: string | null,
  low_warning_boxes = 3,
  low_critical_boxes = 1,
  warning_days = 30,
  ignoreExpiry = false,
  today?: string,
): CombinedStatus {
  if (quantity_boxes <= 0) return 'expired'
  const expiry = ignoreExpiry ? 'none' : getExpiryStatus(expiry_date, warning_days, today)
  if (expiry === 'expired') return 'expired'
  if (expiry === 'today') return 'today'
  if (quantity_boxes <= Math.max(0, low_critical_boxes)) return 'critical'
  if (quantity_boxes <= Math.max(0, low_warning_boxes) || expiry === 'soon') return 'warning'
  return 'ok'
}

export function getCombinedStatusRank(status: CombinedStatus): number {
  if (status === 'expired') return 1
  if (status === 'today') return 2
  if (status === 'critical') return 3
  if (status === 'warning') return 4
  return 5
}

export function formatExpiryDate(expiryDate?: string | null): string {
  return isoExpiryToDisplay(expiryDate) || tr('Không hạn')
}

export const ZONE_COLORS = [
  '#22C55E', // Xanh lá
  '#3B82F6', // Xanh dương
  '#A855F7', // Tím
  '#EC4899', // Hồng
  '#F97316', // Cam
  '#EAB308', // Vàng
  '#06B6D4', // Xanh ngọc
  '#F43F5E', // Đỏ san hô
  '#A16207', // Nâu
  '#94A3B8', // Xám bạc
  '#65A30D', // Xanh rêu
  '#6366F1', // Indigo
]