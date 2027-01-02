import { create } from 'zustand'
import { supabase } from '../lib/supabase'
import { deleteProductImage, deleteNoteImage, deleteReplacedImage } from '../utils/imageUtils'
import { getErrorMessage } from '../utils/errorMessages'
import { normalizeText } from '../utils/textUtils'
import { fetchAllRows } from '../utils/fetchAllRows'
import { classifyWriteOffError, monthRange, type StockWriteOff, type WriteOffReason } from '../utils/writeOff'
import { useWriteOffStore } from './writeOffStore'
import {
  Location,
  Zone,
  ZoneCell,
  Product,
  ProductCategoryL1,
  ProductCategoryL2,
  InventoryEntry,
  OrderItem,
  OrderList,
  OrderListStatus,
  PickingList,
  PickingListItem,
  AuditLog,
  LocateIntent,
  ProductBarcode,
  InternalNote,
  InternalNoteFolder,
} from '../types'
import { sameDiscount, type DiscountValue } from '../utils/discountEdit'
import { locale, tr } from '../utils/i18n'
import { qtyUnitForLocationType } from '../utils/qtyUnitUtils'

/** KI-064 — chặn Realtime location-merge ghi đè khi đang fetch full inventory */
let allInventoryFetchInFlight = false
let allInventoryFetchSeq = 0
/** Data loaded within this window is not reloaded when a screen only needs "some data". */
const PRODUCTS_FRESH_MS = 30_000
let productsInFlight: Promise<{ error: string | null }> | null = null
let productsLoadedAt = 0
/** Loads currently running, so duplicate callers share the result. */
const sharedLoads = new Map<string, Promise<{ error: string | null }>>()

function shareLoad(key: string, load: () => Promise<{ error: string | null }>) {
  const running = sharedLoads.get(key)
  if (running) return running
  const started = load().finally(() => {
    if (sharedLoads.get(key) === started) sharedLoads.delete(key)
  })
  sharedLoads.set(key, started)
  return started
}

/** Purchase list writes still running, so a repeated tap joins them instead of writing twice. */
let openingDraftLists: Promise<OrderList[] | null> | null = null
const addingToOrderList = new Map<string, Promise<AddToOrderResult>>()

/** Only the result of the latest fetch is written to the store. */
let productsFetchSeq = 0
let productsScreenFetchSeq = 0

const PRODUCT_SELECT = `
  id, name, image_url, is_archived, is_discontinued,
  discontinued_reason, ignore_expiry_warning, ignore_stock_warning,
  low_warning_boxes, low_critical_boxes, warning_days,
  category_level1_id, category_level2_id,
  created_at, updated_at, notes
`

const PRODUCT_PAGE_SELECT = `
  id, name, image_url, is_archived, is_discontinued,
  category_level1_id, category_level2_id,
  low_warning_boxes, low_critical_boxes, warning_days
`

/** Lot with its product and zone, shared by every screen that needs full lot details. */
const LOT_SELECT = `
  id, product_id, zone_id, tier, quantity_boxes,
  barcode, expiry_date, is_price_reduced, discount_percent,
  is_special, is_checked, updated_at, notes,
  product:products(
    id, name, image_url, is_archived, is_discontinued,
    ignore_expiry_warning, ignore_stock_warning,
    low_warning_boxes, low_critical_boxes, warning_days,
    category_level1_id, category_level2_id, updated_at
  ),
  zone:zones(
    id, name, cells, location_id,
    has_tiers, tier_count, color, updated_at
  )
`

/** Loads every lot (also beyond 1000); on a midway error, returns none of the loaded part. */
function fetchLots(select: string, filter?: (query: any) => any) {
  return fetchAllRows<InventoryEntry>((countOption) => {
    const query = supabase.from('inventory_entries').select(select, countOption)
    return filter ? filter(query) : query
  })
}

/** `expiryEntries` after one lot changed; a lot that just got a date joins the list. */
function patchExpiryEntries(
  state: { inventoryEntries: InventoryEntry[]; expiryEntries: InventoryEntry[] },
  id: string,
  data: Partial<InventoryEntry>,
): InventoryEntry[] {
  if (state.expiryEntries.some((entry) => entry.id === id)) {
    return state.expiryEntries.map((entry) => (entry.id === id ? { ...entry, ...data } : entry))
  }
  const loaded = data.expiry_date && state.inventoryEntries.find((entry) => entry.id === id)
  return loaded ? [...state.expiryEntries, { ...loaded, ...data }] : state.expiryEntries
}

type LotState = Pick<
  InventoryEntry,
  'id' | 'quantity_boxes' | 'is_price_reduced' | 'discount_percent' | 'updated_at'
>

type LotLists = Pick<
  WarehouseStore,
  'inventoryEntries' | 'expiryEntries' | 'discountedEntries' | 'productsScreenEntries'
>

/** Every loaded list after one lot was re-read or saved. */
function patchLot(state: LotLists, id: string, data: Partial<InventoryEntry>): LotLists {
  const apply = (entries: InventoryEntry[]) =>
    entries.map((entry) => (entry.id === id ? { ...entry, ...data } : entry))
  let discounted = apply(state.discountedEntries)
  if (data.is_price_reduced === false) {
    discounted = discounted.filter((entry) => entry.id !== id)
  } else if (data.is_price_reduced && !discounted.some((entry) => entry.id === id)) {
    const loaded = 'product' in data
      ? (data as InventoryEntry)
      : [...state.inventoryEntries, ...state.expiryEntries].find((entry) => entry.id === id)
    if (loaded) discounted = [...discounted, { ...loaded, ...data }]
  }
  return {
    inventoryEntries: apply(state.inventoryEntries),
    expiryEntries: apply(state.expiryEntries),
    discountedEntries: discounted,
    productsScreenEntries: apply(state.productsScreenEntries),
  }
}

function withoutLot(state: LotLists, id: string): LotLists {
  const drop = (entries: InventoryEntry[]) => entries.filter((entry) => entry.id !== id)
  return {
    inventoryEntries: drop(state.inventoryEntries),
    expiryEntries: drop(state.expiryEntries),
    discountedEntries: drop(state.discountedEntries),
    productsScreenEntries: drop(state.productsScreenEntries),
  }
}

/** Same order as before: by name, then by id for equal names so it stays stable. */
function byName(a: Product, b: Product): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
}

export type SaveDiscountResult =
  | { status: 'saved' | 'conflict' | 'empty'; current: LotState }
  | { status: 'gone' | 'error' }

export type MoveLotResult = { status: 'saved' | 'conflict' | 'empty' | 'gone' | 'error' }

export type AddToOrderResult = 'added' | 'exists' | 'error'

/** `changed`: the list no longer had the status this screen showed, so nothing was written. */
export type PickingStatusResult = { status: 'saved' | 'changed' | 'error' }

/**
 * Moves a list from one status to another only if it still has the first, so an
 * old screen cannot reopen a completed list and deduct its lines again.
 */
async function movePickingStatus(
  id: string,
  from: PickingList['status'],
  to: PickingList['status'],
): Promise<PickingStatusResult> {
  const { data, error } = await supabase
    .from('picking_lists')
    .update({ status: to })
    .eq('id', id)
    .eq('status', from)
    .select('*')
  const updated = (data as PickingList[] | null)?.[0]
  if (error || !updated) {
    await useWarehouseStore.getState().fetchPickingLists()
    return { status: error ? 'error' : 'changed' }
  }
  useWarehouseStore.setState((s) => ({
    pickingLists: s.pickingLists.map((list) => (list.id === id ? updated : list)),
  }))
  return { status: 'saved' }
}

export type WriteOffInput = {
  /** Made when the form opens and kept for retries. */
  requestId: string
  lotId: string
  quantity: number
  reason: WriteOffReason
  /** The lot as the user sees it; the database refuses if it has changed. */
  shown: { zone_id: string; quantity_boxes: number }
}

export type WriteOffResult =
  | { status: 'saved' }
  | { status: 'conflict' | 'not_enough'; quantity: number }
  | { status: 'moved' | 'gone' | 'forbidden' | 'missing' | 'unknown' | 'error' }

/** `quantity` is what the lot holds now (`short`) or after the change (`saved`). */
export type AdjustLotResult =
  | { status: 'saved' | 'short'; quantity: number }
  /** `unknown`: the write got no reply, so it may or may not have been applied. */
  | { status: 'gone' | 'error' | 'unknown' }

const ADJUST_ATTEMPTS = 4

/**
 * Adds `delta` to a lot without overwriting anyone else's change: the write only
 * applies if the quantity is still the one it was computed from, else the lot is
 * read again. `known` saves the first read.
 */
async function adjustLotQuantity(
  lotId: string,
  delta: number,
  { known, extra }: { known?: number; extra?: Partial<InventoryEntry> } = {},
): Promise<AdjustLotResult> {
  let current = known
  for (let attempt = 0; attempt < ADJUST_ATTEMPTS; attempt += 1) {
    if (current === undefined) {
      const { data, error } = await supabase
        .from('inventory_entries')
        .select('id, quantity_boxes')
        .eq('id', lotId)
        .maybeSingle()
      if (error) return { status: 'error' }
      if (!data) return { status: 'gone' }
      current = (data as { quantity_boxes: number }).quantity_boxes
    }
    const next = current + delta
    if (next < 0) return { status: 'short', quantity: current }
    const { data, error } = await supabase
      .from('inventory_entries')
      .update({ ...extra, quantity_boxes: next })
      .eq('id', lotId)
      .eq('quantity_boxes', current)
      .select('id')
    if (error) return { status: (error as { code?: string }).code ? 'error' : 'unknown' }
    if (data?.length) return { status: 'saved', quantity: next }
    current = undefined
  }
  return { status: 'error' }
}

type WarehouseStore = {
  locations: Location[]
  /** Every location and zone, whatever the current mode; loaded by `fetchPlaces`. */
  allLocations: Location[]
  allZones: Zone[]
  selectedLocationId: string | null
  /** F36 — Warehouse ↔ Market; filter locations theo type */
  appMode: 'warehouse' | 'market'
  zones: Zone[]
  products: Product[]
  /** KI-040 — trang SP cho ProductsScreen (search server-side, max 200) */
  productsPage: Product[]
  productsTotalCount: number
  productsPageLoading: boolean
  productCategoriesL1: ProductCategoryL1[]
  productCategoriesL2: ProductCategoryL2[]
  inventoryEntries: InventoryEntry[]
  discountedEntries: InventoryEntry[]
  /** B1 Products — inventory scope riêng, không đụng inventoryEntries */
  productsScreenEntries: InventoryEntry[]
  expiryEntries: InventoryEntry[]
  lowStockEntries: InventoryEntry[]
  orderLists: OrderList[]
  orderItems: OrderItem[]
  pickingLists: PickingList[]
  pickingListItems: PickingListItem[]
  internalNotes: InternalNote[]
  internalNoteFolders: InternalNoteFolder[]
  isLoading: boolean
  locateIntent: LocateIntent | null
  /** B13 — TTL timestamps theo key (vd 'orderList', 'pickingList'); warm-cache dùng chung */
  fetchTimestamps: Record<string, number>
  /** Incremented on every failed data load (App tells the user). */
  loadErrorSeq: number
  /** B13.7 — subtitle Settings (Kiểm hàng / Giảm giá / Thông báo hết hạn) */
  settingsSubtitles: {
    stockCheck: string
    notif: string
  }
  /** B13.9 — entry audit mới nhất (Settings subtitle derived) */
  latestAuditEntry: AuditLog | null

  setSelectedLocation: (id: string) => void
  setAppMode: (mode: 'warehouse' | 'market') => void
  /** true nếu chưa fetch hoặc đã quá ttlMs kể từ markFetched */
  shouldRefetch: (key: string, ttlMs: number) => boolean
  markFetched: (key: string) => void
  /** B13.7 — query + format 3 subtitle Settings; throw nếu lỗi → không set */
  fetchSettingsSubtitles: () => Promise<void>
  /** Label đơn vị số lượng theo mode: thùng | sản phẩm */
  // TODO: Phase tiếp theo — cho user tự thêm mode + đơn vị custom (bảng location_types).
  // Hiện tại hardcode 'warehouse' → 'thùng', 'market' → 'sản phẩm'.
  getQtyUnit: (count?: number) => string
  setLocateIntent: (intent: LocateIntent) => void
  clearLocateIntent: () => void
  fetchLocations: () => Promise<void>
  addLocation: (
    name: string,
    grid_rows: number,
    grid_cols: number
  ) => Promise<{ error: string | null; location?: Location }>
  updateLocation: (
    id: string,
    data: { name?: string; grid_rows?: number; grid_cols?: number }
  ) => Promise<{ error: string | null }>
  deleteLocation: (id: string) => Promise<{ error: string | null; stockBlocked?: boolean }>
  fetchZones: (locationId: string) => Promise<void>
  /** Realtime / background — không bật isLoading (tránh unmount Map grid) */
  fetchZonesSilent: (locationId: string) => Promise<void>
  /** Reloads the product list (app start, after editing data). */
  fetchProducts: () => Promise<{ error: string | null }>
  /** For screens that only need a list: use the running load or still-fresh data. */
  ensureProducts: () => Promise<{ error: string | null }>
  /** Sign-out: the next sign-in must load from the server again. */
  resetLoadCache: () => void
  /** KI-040 — ProductsScreen: search server-side + giảm payload (max 200) */
  fetchProductsPage: (params: {
    page: number
    pageSize?: number
    search?: string
    showArchived?: boolean
    showNoImageOnly?: boolean
  }) => Promise<void>
  fetchInventoryByZone: (zoneId: string) => Promise<InventoryEntry[]>
  /** Một query cho mọi zone của kho — set inventoryEntries một lần. */
  fetchInventoryByLocation: (locationId: string) => Promise<void>
  /** Realtime / Products filter — MERGE theo location; zone IDs từ DB (KI-064) */
  fetchInventoryByLocationSilent: (locationId: string) => Promise<void>
  fetchAllInventoryEntries: () => Promise<{ error: string | null }>
  fetchDiscountedEntries: () => Promise<{ error: string | null }>
  /**
   * Saves a discount the user confirmed. `shown` is what the user was looking at:
   * if the lot changed since, nothing is written and `current` says what it is now.
   */
  saveDiscount: (lotId: string, next: DiscountValue, shown: DiscountValue) => Promise<SaveDiscountResult>
  fetchPlaces: () => Promise<{ error: string | null }>
  /**
   * Moves a whole lot from a warehouse to the shop floor. `units` is what is now
   * there in pieces; nothing is written if the lot changed since it was shown.
   */
  moveLotToMarket: (
    lotId: string,
    target: { zone_id: string; tier: number },
    units: number,
    shown: { zone_id: string; quantity_boxes: number },
  ) => Promise<MoveLotResult>
  /** Draft purchase lists, oldest first; null when they could not be read. */
  findDraftOrderLists: () => Promise<OrderList[] | null>
  /** The draft purchase lists, making one when there is none; null on failure. */
  openDraftOrderLists: () => Promise<OrderList[] | null>
  /** Adds one box of a product unless the list already has it. */
  addProductToOrderList: (listId: string, productId: string, productName: string) => Promise<AddToOrderResult>
  /** B1 Products — full hoặc theo location; ghi productsScreenEntries */
  fetchProductsScreenEntries: (locationId?: string) => Promise<{ error: string | null }>
  fetchExpiryEntries: () => Promise<{ error: string | null }>
  fetchLowStockEntries: () => Promise<{ error: string | null }>
  fetchProductLots: (productId: string) => Promise<InventoryEntry[]>
  searchProducts: (query: string) => Promise<InventoryEntry[]>
  /** Mọi lô có barcode khớp (toàn kho) — chỉ return, không ghi store. */
  searchInventoryByBarcode: (barcode: string) => Promise<InventoryEntry[]>
  searchByBarcode: (barcode: string) => Promise<InventoryEntry | null>
  /** B1: lookup SP qua bảng product_barcodes + tổng tồn toàn kho. */
  lookupProductByBarcode: (barcode: string) => Promise<{ product: Product; totalStock: number } | null>
  /** B1: barcode đã thuộc SP khác → trả SP owning; không conflict → null. */
  checkBarcodeConflict: (barcode: string, currentProductId: string) => Promise<Product | null>
  /** B1: ghi/ghi lại mã vạch SP (caller phải check conflict trước). `reassign` sau khi user xác nhận ghi đè SP khác. */
  upsertProductBarcode: (productId: string, barcode: string, options?: { reassign?: boolean }) => Promise<void>
  fetchProductBarcodes: (productId: string) => Promise<ProductBarcode[]>
  deleteProductBarcode: (barcodeId: string) => Promise<void>
  updateProductBarcode: (barcodeId: string, newBarcode: string) => Promise<{ error?: string }>
  /** B2: ghi audit CONFLICT qua RPC khi block gán barcode trùng SP khác. */
  logBarcodeConflict: (
    barcode: string,
    attemptedProductId: string,
    conflictingProductId: string,
    attemptedProductName: string,
    conflictingProductName: string,
  ) => Promise<void>
  addProduct: (data: Partial<Product>) => Promise<Product | null>
  deleteProduct: (productId: string) => Promise<void>
  addInventoryEntry: (data: Partial<InventoryEntry>) => Promise<{ error: string | null }>
  updateInventoryEntry: (id: string, data: Partial<InventoryEntry>) => Promise<{ error: string | null }>
  /** Saves `data` only if the lot still holds `expectedQuantity`. */
  updateLotIfQuantity: (
    id: string,
    data: Partial<InventoryEntry>,
    expectedQuantity: number,
  ) => Promise<{ status: 'saved' | 'conflict' | 'gone' | 'error' }>
  addToLot: (id: string, delta: number, extra?: Partial<InventoryEntry>) => Promise<AdjustLotResult>
  writeOffLot: (input: WriteOffInput) => Promise<WriteOffResult>
  /** Every write-off of one month; `month` is 0–11. */
  fetchWriteOffs: (year: number, month: number) => Promise<{ data: StockWriteOff[] | null; error: string | null }>
  /** C4 — Reset checklist Kiểm hàng: is_checked=false cho mọi lô is_special */
  resetMarketChecklist: () => Promise<void>
  deleteInventoryEntry: (id: string) => Promise<void>
  updateProductStockThresholds: (
    productId: string,
    data: { low_warning_boxes?: number; low_critical_boxes?: number }
  ) => Promise<Product | null>
  updateProductCategory: (
    productId: string,
    data: { category_level1_id: string | null; category_level2_id: string | null }
  ) => Promise<{ error: string | null; product: Product | null }>
  updateProductName: (productId: string, name: string) => Promise<void>
  updateProductImage: (productId: string, url: string) => Promise<void>
  removeProductImage: (productId: string) => Promise<void>
  fetchCategories: () => Promise<{ error: string | null }>
  addCategoryL1: (name: string) => Promise<{ error: string | null; category?: ProductCategoryL1 }>
  updateCategoryL1: (id: string, data: { name: string }) => Promise<{ error: string | null }>
  deleteCategoryL1: (id: string) => Promise<{ error: string | null }>
  addCategoryL2: (level1Id: string, name: string) => Promise<{ error: string | null; category?: ProductCategoryL2 }>
  updateCategoryL2: (id: string, data: { name: string }) => Promise<{ error: string | null }>
  deleteCategoryL2: (id: string) => Promise<{ error: string | null }>
  addZone: (data: {
    name: string
    cells: ZoneCell[]
    tier_count: number
    color: string
    location_id: string
  }) => Promise<void>
  updateZone: (id: string, data: Partial<Zone>) => Promise<void>
  /** Cập nhật cells nhiều zone; sau cùng gọi fetchZones(locationId). */
  batchUpdateZoneCells: (
    locationId: string,
    updates: { id: string; cells: ZoneCell[] }[]
  ) => Promise<{ error: string | null }>
  deleteZone: (id: string) => Promise<boolean>
  setProductDiscontinued: (productId: string, isDiscontinued: boolean, reason?: string) => Promise<void>
  toggleDiscontinued: (productId: string) => Promise<void>
  fetchDiscontinuedProducts: () => Promise<void>
  refreshDiscontinuedContext: () => Promise<void>
  fetchOrderLists: () => Promise<void>
  createOrderList: (title: string) => Promise<OrderList | null>
  updateOrderList: (id: string, data: Partial<OrderList>) => Promise<void>
  deleteOrderList: (id: string) => Promise<void>
  addOrderItem: (data: Partial<OrderItem>) => Promise<OrderItem | null>
  updateOrderItem: (id: string, data: Partial<OrderItem>) => Promise<void>
  deleteOrderItem: (id: string) => Promise<void>
  confirmOrderList: (id: string) => Promise<void>
  markOrderPlaced: (id: string) => Promise<void>
  fetchPickingLists: () => Promise<void>
  createPickingList: (title: string) => Promise<PickingList | null>
  updatePickingList: (id: string, data: Partial<PickingList>) => Promise<void>
  deletePickingList: (id: string) => Promise<void>
  addPickingItem: (
    pickingListId: string,
    data: {
      inventory_entry_id: string
      product_id: string
      zone_id: string
      tier: number
      quantity_boxes: number
      notes?: string | null
    },
  ) => Promise<void>
  updatePickingItem: (id: string, data: Partial<PickingListItem>) => Promise<void>
  deletePickingItem: (id: string) => Promise<void>
  togglePickedItem: (id: string, is_picked: boolean) => Promise<void>
  startPicking: (id: string) => Promise<PickingStatusResult>
  /** in_progress → draft; giữ nguyên is_picked trên items */
  revertPickingToDraft: (id: string) => Promise<PickingStatusResult>
  completePicking: (id: string) => Promise<{
    success: boolean
    deducted: number
    failed: string[]
    /** Title of the completed list that now holds the deducted lines of a partial run. */
    movedTo?: string
    /** The list stayed completed although some lines were not deducted. */
    closed?: boolean
  }>
  fetchLatestAuditEntry: () => Promise<AuditLog | null>
  fetchAuditLogs: (params: {
    cursor?: string
    direction?: 'older' | 'newer'
    filterLocationId?: string
    filterChangedBy?: string
    filterProductId?: string
    limit?: number
  }) => Promise<AuditLog[]>
  fetchAuditLogsForProduct: (productId: string, limit?: number) => Promise<AuditLog[]>
  fetchInternalNotes: () => Promise<{ error: string | null }>
  fetchInternalNoteFolders: () => Promise<{ error: string | null }>
  addInternalNoteFolder: (name: string) => Promise<{ error: string | null }>
  updateInternalNoteFolder: (id: string, name: string) => Promise<{ error: string | null }>
  deleteInternalNoteFolder: (id: string) => Promise<{ error: string | null }>
  addInternalNote: (params: {
    productId?: string
    customName?: string
    reason: string
    imageUrl?: string | null
    folderId?: string | null
  }) => Promise<{ error: string | null; note?: InternalNote }>
  updateInternalNote: (
    id: string,
    reason: string,
    imageUrl?: string | null,
    productId?: string | null,
    customName?: string | null,
    folderId?: string | null,
  ) => Promise<{ error: string | null }>
  deleteInternalNote: (id: string) => Promise<{ error: string | null }>
}

/** True only when a signed-in read confirms that the row no longer exists. */
async function isRowGone(table: 'products' | 'internal_notes', id: string): Promise<boolean> {
  const { data: auth } = await supabase.auth.getSession()
  // Without a session row level security answers every read with no rows.
  if (!auth.session) return false
  const { data, error } = await supabase.from(table).select('id').eq('id', id).limit(1)
  return !error && data?.length === 0
}

/** The picture a row points to right now; null when there is none or it cannot be read. */
async function storedImageUrl(table: 'products' | 'internal_notes', id: string): Promise<string | null> {
  const { data } = await supabase.from(table).select('image_url').eq('id', id).maybeSingle()
  return (data as { image_url?: string | null } | null)?.image_url ?? null
}

/** Records the outcome of one load; returns the message for the caller. */
function settleLoad(source: string, error: unknown): { error: string | null } {
  if (!error) return { error: null }
  if (__DEV__) console.error(`[warehouseStore] ${source}:`, error)
  useWarehouseStore.setState((s) => ({ loadErrorSeq: s.loadErrorSeq + 1 }))
  return { error: getErrorMessage(error, 'fetch') }
}

export const useWarehouseStore = create<WarehouseStore>((set, get) => ({
  locations: [],
  allLocations: [],
  allZones: [],
  selectedLocationId: null,
  appMode: 'warehouse',
  zones: [],
  products: [],
  productsPage: [],
  productsTotalCount: 0,
  productsPageLoading: false,
  productCategoriesL1: [],
  productCategoriesL2: [],
  inventoryEntries: [],
  discountedEntries: [],
  productsScreenEntries: [],
  expiryEntries: [],
  lowStockEntries: [],
  orderLists: [],
  orderItems: [],
  pickingLists: [],
  pickingListItems: [],
  internalNotes: [],
  internalNoteFolders: [],
  isLoading: false,
  locateIntent: null,
  fetchTimestamps: {},
  loadErrorSeq: 0,
  settingsSubtitles: {
    stockCheck: tr('Chưa có hàng đặc biệt'),
    notif: tr('Đang tải…'),
  },
  latestAuditEntry: null,

  setSelectedLocation: (id) => {
    set({ selectedLocationId: id })
    get().fetchZones(id)
  },

  setAppMode: (mode) => {
    set({
      appMode: mode,
      selectedLocationId: null,
      zones: [],
      inventoryEntries: [],
    })
    void get().fetchLocations()
  },

  // TODO: Phase tiếp theo — cho user tự thêm mode + đơn vị custom (bảng location_types).
  // Hiện tại hardcode 'warehouse' → 'thùng', 'market' → 'sản phẩm'.
  getQtyUnit: (count) => qtyUnitForLocationType(get().appMode === 'warehouse' ? 'warehouse' : 'market', count),

  setLocateIntent: (intent) => set({ locateIntent: intent }),

  clearLocateIntent: () => set({ locateIntent: null }),

  // B13 — TTL dùng chung (OrderList proof-of-concept; màn khác migrate sau)
  shouldRefetch: (key, ttlMs) => {
    const ts = get().fetchTimestamps[key]
    if (ts == null) return true
    return Date.now() - ts > ttlMs
  },

  markFetched: (key) => {
    set((state) => ({
      fetchTimestamps: { ...state.fetchTimestamps, [key]: Date.now() },
    }))
  },

  // B13.7 — logic cũ từ SettingsScreen (query + wording giữ nguyên)
  fetchSettingsSubtitles: async () => {
    const [stockCheck, notif] = await Promise.all([
      (async () => {
        const { data: locs, error: locErr } = await supabase
          .from('locations')
          .select('id')
          .eq('type', 'market')
        if (locErr) throw locErr
        const locIds = (locs ?? []).map((l) => l.id as string)
        if (locIds.length === 0) return tr('Chưa có hàng đặc biệt')
        const { data: zones, error: zoneErr } = await supabase
          .from('zones')
          .select('id')
          .in('location_id', locIds)
        if (zoneErr) throw zoneErr
        const zoneIds = (zones ?? []).map((z) => z.id as string)
        if (zoneIds.length === 0) return tr('Chưa có hàng đặc biệt')
        const { data: entries, error: entryErr } = await fetchLots('id, is_checked', (q) =>
          q.eq('is_special', true).in('zone_id', zoneIds),
        )
        if (entryErr || !entries) throw entryErr
        const total = entries.length
        if (total === 0) return tr('Chưa có hàng đặc biệt')
        const checked = entries.filter((e) => e.is_checked === true).length
        return tr('{checked}/{total} đã kiểm', { checked, total })
      })(),
      (async () => {
        const { data, error } = await supabase
          .from('app_settings')
          .select('notification_enabled, notification_time')
          .limit(1)
          .maybeSingle()
        if (error || !data) {
          if (__DEV__ && error) console.error('[warehouseStore] fetchSettingsSubtitles app_settings:', error)
          // Cũ: set 'Chưa cấu hình' khi error || !data (không throw)
          return tr('Chưa cấu hình')
        }
        if (data.notification_enabled) {
          return tr('Bật · {v} hàng ngày', { v: data.notification_time as string })
        }
        return tr('Đã tắt')
      })(),
    ])
    set({
      settingsSubtitles: { stockCheck, notif },
    })
  },

  fetchLocations: async () => {
    const { data } = await supabase
      .from('locations')
      .select('*')
      .eq('type', get().appMode)
      .order('name')
    if (data) {
      set({ locations: data })
      if (data.length > 0 && !get().selectedLocationId) {
        get().setSelectedLocation(data[0].id)
      }
    }
  },

  addLocation: async (name, grid_rows, grid_cols) => {
    const trimmed = name.trim()
    if (!trimmed) {
      return { error: tr('Tên kho không được để trống.') }
    }
    const rows = Math.floor(Number(grid_rows))
    const cols = Math.floor(Number(grid_cols))
    if (!Number.isFinite(rows) || !Number.isFinite(cols) || rows < 1 || cols < 1) {
      return { error: tr('Kích thước lưới phải là số nguyên ≥ 1 (số hàng × số cột).') }
    }
    const { data: created, error } = await supabase
      .from('locations')
      .insert({ name: trimmed, grid_rows: rows, grid_cols: cols, type: get().appMode })
      .select('*')
      .single()
    if (error || !created) {
      if (__DEV__ && error) console.error('[warehouseStore] addLocation:', error)
      return { error: getErrorMessage(error, 'create') }
    }
    const location = created as Location
    await get().fetchLocations()
    return { error: null, location }
  },

  updateLocation: async (id, data) => {
    const { locations } = get()
    const loc = locations.find((l) => l.id === id)
    if (!loc) {
      return { error: tr('Không tìm thấy kho.') }
    }
    const nextRows = data.grid_rows !== undefined ? Math.floor(Number(data.grid_rows)) : loc.grid_rows
    const nextCols = data.grid_cols !== undefined ? Math.floor(Number(data.grid_cols)) : loc.grid_cols
    if (data.grid_rows !== undefined && (!Number.isFinite(nextRows) || nextRows < 1)) {
      return { error: tr('Số hàng lưới phải là số nguyên ≥ 1.') }
    }
    if (data.grid_cols !== undefined && (!Number.isFinite(nextCols) || nextCols < 1)) {
      return { error: tr('Số cột lưới phải là số nguyên ≥ 1.') }
    }
    const shrinkingRows = nextRows < loc.grid_rows
    const shrinkingCols = nextCols < loc.grid_cols
    if (shrinkingRows || shrinkingCols) {
      const { data: zones } = await supabase.from('zones').select('id, cells').eq('location_id', id)
      for (const z of zones ?? []) {
        const cells = (z.cells as ZoneCell[]) ?? []
        for (const c of cells) {
          if (c.row > nextRows || c.col > nextCols) {
            return {
              error:
                tr('Không thu nhỏ lưới được: có zone chứa ô (hàng {row}, cột {col}) vượt quá lưới mới ({nextRows}×{nextCols}). Hãy di chuyển hoặc xóa zone trước.', { row: c.row, col: c.col, nextRows, nextCols }),
            }
          }
        }
      }
    }
    const payload: { name?: string; grid_rows?: number; grid_cols?: number } = {}
    if (data.name !== undefined) {
      const n = data.name.trim()
      if (!n) return { error: tr('Tên kho không được để trống.') }
      payload.name = n
    }
    if (data.grid_rows !== undefined) payload.grid_rows = nextRows
    if (data.grid_cols !== undefined) payload.grid_cols = nextCols
    if (Object.keys(payload).length === 0) {
      return { error: null }
    }
    const { error } = await supabase.from('locations').update(payload).eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] updateLocation:', error)
      return { error: getErrorMessage(error, 'update') }
    }
    await get().fetchLocations()
    return { error: null }
  },

  deleteLocation: async (id) => {
    const { data: zones, error: zErr } = await supabase.from('zones').select('id').eq('location_id', id)
    if (zErr) {
      if (__DEV__) console.error('[warehouseStore] deleteLocation (zones):', zErr)
      return { error: getErrorMessage(zErr, 'delete') }
    }
    const zoneIds = (zones ?? []).map((z) => z.id)
    if (zoneIds.length > 0) {
      const { count, error: cErr } = await supabase
        .from('inventory_entries')
        .select('id', { count: 'exact', head: true })
        .in('zone_id', zoneIds)
      if (cErr) {
        if (__DEV__) console.error('[warehouseStore] deleteLocation (inventory check):', cErr)
        return { error: getErrorMessage(cErr, 'delete') }
      }
      if ((count ?? 0) > 0) {
        const qtyUnit = get().getQtyUnit()
        return {
          stockBlocked: true,
          error:
            tr('Không xóa được kho: vẫn còn ít nhất một lô hàng (kể cả 0 {qtyUnit}) trong các zone của kho. Xóa hoặc chuyển hết lô trước.', { qtyUnit }),
        }
      }
    }
    const wasSelected = get().selectedLocationId === id
    const { error: delErr } = await supabase.from('locations').delete().eq('id', id)
    if (delErr) {
      if (__DEV__) console.error('[warehouseStore] deleteLocation:', delErr)
      return { error: getErrorMessage(delErr, 'delete') }
    }
    await get().fetchLocations()
    if (wasSelected) {
      const locs = get().locations
      if (locs.length > 0) {
        get().setSelectedLocation(locs[0].id)
      } else {
        set({ selectedLocationId: null, zones: [] })
      }
    }
    return { error: null }
  },

  fetchZones: async (locationId) => {
    set({ isLoading: true })
    const { data } = await supabase
      .from('zones')
      .select('*')
      .eq('location_id', locationId)
    if (data) set({ zones: data })
    set({ isLoading: false })
  },

  fetchZonesSilent: async (locationId) => {
    const { data } = await supabase
      .from('zones')
      .select('*')
      .eq('location_id', locationId)
    if (data) set({ zones: data })
  },

  fetchProducts: () => {
    const seq = ++productsFetchSeq
    const load = (async () => {
      const { data, error } = await fetchAllRows<Product>((countOption) =>
        supabase.from('products').select(PRODUCT_SELECT, countOption).eq('is_archived', false),
      )
      if (data && seq === productsFetchSeq) {
        set({ products: data.sort(byName) })
        productsLoadedAt = Date.now()
      }
      return settleLoad('products', error)
    })().finally(() => {
      if (productsInFlight === load) productsInFlight = null
    })
    productsInFlight = load
    return load
  },

  ensureProducts: () => {
    if (productsInFlight) return productsInFlight
    if (Date.now() - productsLoadedAt < PRODUCTS_FRESH_MS) return Promise.resolve({ error: null })
    return get().fetchProducts()
  },

  resetLoadCache: () => {
    productsFetchSeq += 1
    productsInFlight = null
    productsLoadedAt = 0
    sharedLoads.clear()
    useWriteOffStore.getState().reset()
  },

  // KI-040 hybrid: search/archived/image filter in the DB (all pages); zone/stock/special filters run locally in ProductsScreen
  fetchProductsPage: async (params) => {
    set({ productsPageLoading: true })
    try {
      const search = params.search?.trim() ?? ''
      const looksLikeBarcode = /^\d{4,}$/.test(search)
      const archived = params.showArchived === true

      // B5 — chỉ cột ProductsScreen thực dùng (không select *)
      const { data, error } = await fetchAllRows<Product>((countOption) => {
        let query = supabase
          .from('products')
          .select(PRODUCT_PAGE_SELECT, countOption)
          .eq('is_archived', archived)
        if (params.showNoImageOnly) query = query.is('image_url', null)
        // Tên: server-side ilike; barcode-like → không lọc name ở đây (merge sau)
        if (search && !looksLikeBarcode) query = query.ilike('name', `%${search}%`)
        return query
      })
      if (error || !data) {
        settleLoad('productsPage', error)
        set({ productsPage: [], productsTotalCount: 0, productsPageLoading: false })
        return
      }

      const byId = new Map<string, Product>()
      for (const p of data) {
        byId.set(p.id, p)
      }

      // Barcode search: product_barcodes + inventory_entries.barcode
      if (search && looksLikeBarcode) {
        const [{ data: barcodeRows }, { data: entryRows }] = await Promise.all([
          supabase
            .from('product_barcodes')
            .select('product_id')
            .ilike('barcode', `%${search}%`)
            .limit(50),
          supabase
            .from('inventory_entries')
            .select('product_id')
            .ilike('barcode', `%${search}%`)
            .limit(50),
        ])
        const ids = new Set<string>()
        for (const r of barcodeRows ?? []) {
          if (r.product_id) ids.add(r.product_id as string)
        }
        for (const r of entryRows ?? []) {
          if (r.product_id) ids.add(r.product_id as string)
        }
        const missing = [...ids].filter((id) => !byId.has(id))
        if (missing.length > 0) {
          let bpQuery = supabase
            .from('products')
            .select(PRODUCT_PAGE_SELECT)
            .in('id', missing)
            .eq('is_archived', archived)
          if (params.showNoImageOnly) bpQuery = bpQuery.is('image_url', null)
          const { data: extra } = await bpQuery
          for (const p of (extra as Product[]) ?? []) {
            byId.set(p.id, p)
          }
        }
        // Barcode-only query: chỉ giữ SP match barcode (không trả full 200)
        const matched = [...ids].map((id) => byId.get(id)).filter(Boolean) as Product[]
        matched.sort((a, b) => a.name.localeCompare(b.name))
        set({
          productsPage: matched,
          productsTotalCount: matched.length,
          productsPageLoading: false,
        })
        return
      }

      const list = [...byId.values()].sort(byName)
      set({
        productsPage: list,
        productsTotalCount: list.length,
        productsPageLoading: false,
      })
    } catch (e) {
      if (__DEV__) console.error('[warehouseStore] fetchProductsPage:', e)
      set({ productsPage: [], productsTotalCount: 0, productsPageLoading: false })
    }
  },

  fetchCategories: async () => {
    const [{ data: l1, error: e1 }, { data: l2, error: e2 }] = await Promise.all([
      supabase.from('product_categories_l1').select('*').order('name'),
      supabase.from('product_categories_l2').select('*').order('name'),
    ])
    const err = e1 ?? e2
    if (err) {
      if (__DEV__) console.error('[warehouseStore] fetchCategories:', err)
      return { error: getErrorMessage(err, 'fetch') }
    }
    set({
      productCategoriesL1: (l1 as ProductCategoryL1[]) ?? [],
      productCategoriesL2: (l2 as ProductCategoryL2[]) ?? [],
    })
    return { error: null }
  },

  addCategoryL1: async (name) => {
    const trimmed = name.trim()
    if (!trimmed) {
      return { error: tr('Tên nhóm không được để trống.') }
    }
    const { data: created, error } = await supabase
      .from('product_categories_l1')
      .insert({ name: trimmed })
      .select('*')
      .single()
    if (error || !created) {
      if (__DEV__ && error) console.error('[warehouseStore] addCategoryL1:', error)
      return { error: getErrorMessage(error, 'create') }
    }
    const row = created as ProductCategoryL1
    set((s) => ({
      productCategoriesL1: [...s.productCategoriesL1.filter((c) => c.id !== row.id), row].sort((a, b) =>
        a.name.localeCompare(b.name)
      ),
    }))
    return { error: null, category: row }
  },

  updateCategoryL1: async (id, data) => {
    const trimmed = data.name.trim()
    if (!trimmed) {
      return { error: tr('Tên nhóm không được để trống.') }
    }
    const { error } = await supabase.from('product_categories_l1').update({ name: trimmed }).eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] updateCategoryL1:', error)
      return { error: getErrorMessage(error, 'update') }
    }
    set((s) => ({
      productCategoriesL1: s.productCategoriesL1
        .map((c) => (c.id === id ? { ...c, name: trimmed } : c))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    return { error: null }
  },

  deleteCategoryL1: async (id) => {
    const { data: children } = await supabase
      .from('product_categories_l2')
      .select('id')
      .eq('level1_id', id)
      .limit(1)
    if (children && children.length > 0) {
      return { error: tr('Không xóa được: còn loại (cấp 2) thuộc nhóm này.') }
    }
    const { count: c1 } = await supabase
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('category_level1_id', id)
    if ((c1 ?? 0) > 0) {
      return { error: tr('Không xóa được: còn sản phẩm đang gán nhóm này (cấp 1).') }
    }
    const { error } = await supabase.from('product_categories_l1').delete().eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] deleteCategoryL1:', error)
      return { error: getErrorMessage(error, 'delete') }
    }
    set((s) => ({
      productCategoriesL1: s.productCategoriesL1.filter((c) => c.id !== id),
      productCategoriesL2: s.productCategoriesL2.filter((c) => c.level1_id !== id),
    }))
    await get().fetchProducts()
    return { error: null }
  },

  addCategoryL2: async (level1Id, name) => {
    const trimmed = name.trim()
    if (!trimmed) {
      return { error: tr('Tên loại không được để trống.') }
    }
    if (!get().productCategoriesL1.some((c) => c.id === level1Id)) {
      const { data: exists } = await supabase.from('product_categories_l1').select('id').eq('id', level1Id).maybeSingle()
      if (!exists) {
        return { error: tr('Không tìm thấy nhóm cấp 1.') }
      }
    }
    const { data: created, error } = await supabase
      .from('product_categories_l2')
      .insert({ level1_id: level1Id, name: trimmed })
      .select('*')
      .single()
    if (error || !created) {
      if (__DEV__ && error) console.error('[warehouseStore] addCategoryL2:', error)
      return { error: getErrorMessage(error, 'create') }
    }
    const row = created as ProductCategoryL2
    set((s) => ({
      productCategoriesL2: [...s.productCategoriesL2.filter((c) => c.id !== row.id), row].sort((a, b) =>
        a.name.localeCompare(b.name)
      ),
    }))
    return { error: null, category: row }
  },

  updateCategoryL2: async (id, data) => {
    const trimmed = data.name.trim()
    if (!trimmed) {
      return { error: tr('Tên loại không được để trống.') }
    }
    const { error } = await supabase.from('product_categories_l2').update({ name: trimmed }).eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] updateCategoryL2:', error)
      return { error: getErrorMessage(error, 'update') }
    }
    set((s) => ({
      productCategoriesL2: s.productCategoriesL2
        .map((c) => (c.id === id ? { ...c, name: trimmed } : c))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    return { error: null }
  },

  deleteCategoryL2: async (id) => {
    const { count } = await supabase
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('category_level2_id', id)
    if ((count ?? 0) > 0) {
      return { error: tr('Không xóa được: còn sản phẩm đang gán loại này.') }
    }
    const { error } = await supabase.from('product_categories_l2').delete().eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] deleteCategoryL2:', error)
      return { error: getErrorMessage(error, 'delete') }
    }
    set((s) => ({
      productCategoriesL2: s.productCategoriesL2.filter((c) => c.id !== id),
    }))
    await get().fetchProducts()
    return { error: null }
  },

  fetchInventoryByZone: async (zoneId) => {
    const { data, error } = await fetchLots(LOT_SELECT, (q) => q.eq('zone_id', zoneId))
    settleLoad('zoneLots', error)
    // On error, keep the current lots instead of replacing them with a partial list.
    if (!data) return get().inventoryEntries.filter((entry) => entry.zone_id === zoneId)
    // KI-078 / B4: đang fetchAll → không merge store (tránh race); vẫn return cho ZoneDetailSheet
    if (!allInventoryFetchInFlight) {
      set((s) => {
        const next = s.inventoryEntries.filter((entry) => entry.zone_id !== zoneId)
        return { inventoryEntries: [...next, ...data] }
      })
    }
    return data
  },

  fetchInventoryByLocation: async (locationId) => {
    await get().fetchInventoryByLocationSilent(locationId)
  },

  fetchInventoryByLocationSilent: async (locationId) => {
    // Đang fetch full → bỏ qua (tránh merge partial đè / race với set toàn bộ)
    if (allInventoryFetchInFlight) return

    // Zone IDs theo location từ DB — không phụ thuộc store.zones (Map có thể đang ở kho khác)
    const { data: zoneRows, error: zoneError } = await supabase
      .from('zones')
      .select('id')
      .eq('location_id', locationId)

    if (zoneError) {
      settleLoad('locationLots', zoneError)
      return
    }
    if (allInventoryFetchInFlight) return

    const zoneIds = ((zoneRows as { id: string }[]) ?? []).map((z) => z.id)
    const zoneIdSet = new Set(zoneIds)

    if (zoneIds.length === 0) {
      return
    }

    const { data, error } = await fetchLots(LOT_SELECT, (q) => q.in('zone_id', zoneIds))
    settleLoad('locationLots', error)
    if (!data || allInventoryFetchInFlight) return

    // MERGE: giữ entries kho/location khác, chỉ thay entries thuộc zone set này
    set((s) => ({
      inventoryEntries: [
        ...s.inventoryEntries.filter((entry) => !zoneIdSet.has(entry.zone_id)),
        ...data,
      ],
    }))
  },

  fetchAllInventoryEntries: async () => {
    const seq = ++allInventoryFetchSeq
    allInventoryFetchInFlight = true
    try {
      const { data, error } = await fetchLots(LOT_SELECT)
      // Chỉ apply nếu vẫn là lần fetchAll mới nhất
      if (data && seq === allInventoryFetchSeq) set({ inventoryEntries: data })
      return settleLoad('allLots', error)
    } finally {
      if (seq === allInventoryFetchSeq) {
        allInventoryFetchInFlight = false
      }
    }
  },

  fetchDiscountedEntries: () => shareLoad('discountedLots', async () => {
    const { data, error } = await fetchLots(LOT_SELECT, (q) => q.eq('is_price_reduced', true))
    if (data) set({ discountedEntries: data })
    return settleLoad('discountedLots', error)
  }),

  saveDiscount: async (lotId, next, shown) => {
    const read = () =>
      supabase
        .from('inventory_entries')
        .select('id, quantity_boxes, is_price_reduced, discount_percent, updated_at')
        .eq('id', lotId)
        .maybeSingle()
    const gone = () => {
      set((s) => withoutLot(s, lotId))
      return { status: 'gone' } as const
    }

    // The lot may have changed since it was shown: look before writing.
    const before = await read()
    if (before.error) return { status: 'error' }
    const fresh = before.data as unknown as LotState | null
    if (!fresh) return gone()
    const changed = fresh.quantity_boxes <= 0 ? 'empty' : sameDiscount(fresh, shown) ? null : 'conflict'
    if (changed) {
      set((s) => patchLot(s, lotId, fresh))
      return { status: changed, current: fresh }
    }

    // The same conditions again in the write itself, for a change in between.
    let query = supabase
      .from('inventory_entries')
      .update(next)
      .eq('id', lotId)
      .gt('quantity_boxes', 0)
      .eq('is_price_reduced', fresh.is_price_reduced)
    query = fresh.discount_percent == null
      ? query.is('discount_percent', null)
      : query.eq('discount_percent', fresh.discount_percent)
    const written = await query.select(LOT_SELECT)
    if (written.error) return { status: 'error' }

    const saved = (written.data as unknown as InventoryEntry[] | null)?.[0]
    if (saved) {
      set((s) => patchLot(s, lotId, saved))
      return { status: 'saved', current: saved }
    }
    const after = await read()
    if (after.error) return { status: 'error' }
    const current = after.data as unknown as LotState | null
    if (!current) return gone()
    set((s) => patchLot(s, lotId, current))
    if (current.quantity_boxes <= 0) return { status: 'empty', current }
    // Nothing differs, so the server refused the write (no permission).
    return { status: sameDiscount(current, shown) ? 'error' : 'conflict', current }
  },

  fetchProductsScreenEntries: async (locationId) => {
    const seq = ++productsScreenFetchSeq
    let zoneIds: string[] | null = null
    if (locationId) {
      // Zone IDs theo location từ DB — giống fetchInventoryByLocationSilent, nhưng set riêng
      const { data: zoneRows, error: zoneError } = await supabase
        .from('zones')
        .select('id')
        .eq('location_id', locationId)
      if (zoneError) return settleLoad('productsScreenLots', zoneError)
      zoneIds = ((zoneRows as { id: string }[]) ?? []).map((z) => z.id)
    }

    if (zoneIds && zoneIds.length === 0) {
      if (seq === productsScreenFetchSeq) set({ productsScreenEntries: [] })
      return { error: null }
    }

    const ids = zoneIds
    const { data, error } = await fetchLots(LOT_SELECT, ids ? (q) => q.in('zone_id', ids) : undefined)
    if (data && seq === productsScreenFetchSeq) set({ productsScreenEntries: data })
    return settleLoad('productsScreenLots', error)
  },

  fetchPlaces: () => shareLoad('places', async () => {
    const [locations, zones] = await Promise.all([
      supabase.from('locations').select('*').order('name'),
      supabase.from('zones').select('*').order('name'),
    ])
    const error = locations.error ?? zones.error
    if (!error) {
      set({ allLocations: (locations.data ?? []) as Location[], allZones: (zones.data ?? []) as Zone[] })
    }
    return settleLoad('places', error)
  }),

  moveLotToMarket: async (lotId, target, units, shown) => {
    if (!Number.isInteger(units) || units < 1) return { status: 'error' }
    const read = () =>
      supabase.from('inventory_entries').select('id, zone_id, quantity_boxes').eq('id', lotId).maybeSingle()
    const before = await read()
    if (before.error) return { status: 'error' }
    const fresh = before.data as unknown as { zone_id: string; quantity_boxes: number } | null
    if (!fresh) {
      set((s) => withoutLot(s, lotId))
      return { status: 'gone' }
    }
    const unchanged = fresh.zone_id === shown.zone_id && fresh.quantity_boxes === shown.quantity_boxes
    if (fresh.quantity_boxes <= 0 || !unchanged) {
      set((s) => patchLot(s, lotId, fresh))
      return { status: fresh.quantity_boxes <= 0 ? 'empty' : 'conflict' }
    }

    const written = await supabase
      .from('inventory_entries')
      .update({ zone_id: target.zone_id, tier: target.tier, quantity_boxes: units })
      .eq('id', lotId)
      .eq('zone_id', shown.zone_id)
      .eq('quantity_boxes', shown.quantity_boxes)
      .select(LOT_SELECT)
    if (written.error) return { status: 'error' }
    const saved = (written.data as unknown as InventoryEntry[] | null)?.[0]
    if (!saved) return { status: 'error' }
    set((s) => patchLot(s, lotId, saved))
    return { status: 'saved' }
  },

  findDraftOrderLists: async () => {
    const { data, error } = await supabase
      .from('order_lists')
      .select('*')
      .eq('status', 'draft')
      .order('created_at')
    return error ? null : ((data ?? []) as OrderList[])
  },

  openDraftOrderLists: () => {
    // Shared by all products: two cards tapped in a row must not make two lists.
    openingDraftLists ??= (async () => {
      const lists = await get().findDraftOrderLists()
      if (!lists || lists.length > 0) return lists
      const created = await get().createOrderList('')
      return created ? [created] : null
    })().finally(() => {
      openingDraftLists = null
    })
    return openingDraftLists
  },

  addProductToOrderList: (listId, productId, productName) => {
    const key = `${listId}:${productId}`
    const running = addingToOrderList.get(key)
    if (running) return running
    const started = (async (): Promise<AddToOrderResult> => {
      const { data, error } = await supabase
        .from('order_items')
        .select('id')
        .eq('order_list_id', listId)
        .eq('product_id', productId)
        .limit(1)
      if (error) return 'error'
      if (data && data.length > 0) return 'exists'
      const item = await get().addOrderItem({
        order_list_id: listId,
        product_id: productId,
        product_name: productName,
        quantity_boxes: 1,
        is_manual: false,
      })
      return item ? 'added' : 'error'
    })().finally(() => {
      addingToOrderList.delete(key)
    })
    addingToOrderList.set(key, started)
    return started
  },

  fetchExpiryEntries: () => shareLoad('expiryLots', async () => {
    const { data, error } = await fetchLots(
      `
        id, product_id, zone_id, tier, quantity_boxes,
        expiry_date, is_price_reduced, discount_percent,
        updated_at, notes,
        product:products(
          id, name, image_url, is_archived, is_discontinued,
          ignore_expiry_warning, warning_days,
          low_warning_boxes, low_critical_boxes, updated_at
        ),
        zone:zones(id, location_id)
      `,
      (q) => q.not('expiry_date', 'is', null),
    )
    if (data) set({ expiryEntries: data })
    return settleLoad('expiryLots', error)
  }),

  fetchLowStockEntries: () => shareLoad('lowStockLots', async () => {
    const { data, error } = await fetchLots(`
      id, product_id, zone_id, quantity_boxes, updated_at,
      product:products(
        id, name, is_archived, is_discontinued,
        ignore_stock_warning,
        low_warning_boxes, low_critical_boxes
      ),
      zone:zones(id, location_id)
    `)
    if (data) set({ lowStockEntries: data })
    return settleLoad('lowStockLots', error)
  }),

  fetchProductLots: async (productId) => {
    try {
      const { data, error } = await supabase
        .from('inventory_entries')
        .select(`
        id, product_id, zone_id, tier, quantity_boxes,
        barcode, expiry_date, is_price_reduced, discount_percent,
        is_special, is_checked, updated_at, notes,
        zone:zones(
          id, name, cells, location_id,
          has_tiers, tier_count, color, updated_at
        )
      `)
        .eq('product_id', productId)
      if (error) {
        if (__DEV__) console.error('[warehouseStore] fetchProductLots:', error)
        return []
      }
      return (data as unknown as InventoryEntry[]) ?? []
    } catch (e) {
      if (__DEV__) console.error('[warehouseStore] fetchProductLots:', e)
      return []
    }
  },

  /** Tìm theo tên SP trên mọi kho — filter `store.products` local (normalizeText), rồi query lô theo product IDs. */
  searchProducts: async (query) => {
    const trimmed = query.trim()
    if (trimmed.length < 2) return []

    const q = normalizeText(trimmed)
    const matchedProducts = get().products.filter(
      (p) => !p.is_archived && normalizeText(p.name).includes(q),
    )
    if (matchedProducts.length === 0) return []

    const productIds = matchedProducts.map((p) => p.id)
    const { data, error } = await fetchLots(LOT_SELECT, (q) => q.in('product_id', productIds))
    settleLoad('searchLots', error)
    return data ?? []
  },

  searchInventoryByBarcode: async (barcode) => {
    const normalized = barcode.trim().toLowerCase()
    if (!normalized) return []

    const { data, error } = await fetchLots(LOT_SELECT, (q) => q.ilike('barcode', `%${normalized}%`))
    settleLoad('barcodeLots', error)
    return data ?? []
  },

  searchByBarcode: async (barcode) => {
    const normalized = barcode.trim().toLowerCase()
    if (!normalized) return null

    const inStore = get().inventoryEntries.find((entry) => entry.barcode?.trim().toLowerCase() === normalized)
    if (inStore) return inStore

    const { data } = await supabase
      .from('inventory_entries')
      .select('*, product:products(*), zone:zones(*)')
      .eq('barcode', normalized)
      .limit(1)
      .maybeSingle()

    return (data as InventoryEntry) ?? null
  },

  lookupProductByBarcode: async (barcode) => {
    const normalized = barcode.trim().toLowerCase()
    if (!normalized) return null

    const { data: row } = await supabase
      .from('product_barcodes')
      .select('*, product:products(*)')
      .eq('barcode', normalized)
      .maybeSingle()

    const product = row?.product as Product | undefined
    if (!product) return null

    const { data: entries } = await supabase
      .from('inventory_entries')
      .select('quantity_boxes')
      .eq('product_id', product.id)

    const totalStock = (entries ?? []).reduce(
      (sum, entry) => sum + (entry.quantity_boxes ?? 0),
      0,
    )

    return { product, totalStock }
  },

  checkBarcodeConflict: async (barcode, currentProductId) => {
    const normalized = barcode.trim().toLowerCase()
    if (!normalized) return null

    const { data: row } = await supabase
      .from('product_barcodes')
      .select('product_id')
      .eq('barcode', normalized)
      .maybeSingle()

    if (!row || row.product_id === currentProductId) return null

    const { data: product } = await supabase
      .from('products')
      .select('*')
      .eq('id', row.product_id)
      .maybeSingle()

    return (product as Product) ?? null
  },

  upsertProductBarcode: async (productId, barcode, options) => {
    const normalized = barcode.trim().toLowerCase()
    if (!normalized) return

    const { data: existing } = await supabase
      .from('product_barcodes')
      .select('id, product_id')
      .eq('barcode', normalized)
      .maybeSingle()

    const now = new Date().toISOString()

    if (existing) {
      if (existing.product_id !== productId) {
        if (options?.reassign) {
          const { error } = await supabase
            .from('product_barcodes')
            .update({ product_id: productId, last_scanned_at: now })
            .eq('id', existing.id)
          if (error) {
            if (__DEV__) console.error('[warehouseStore] upsertProductBarcode (reassign):', error)
            throw new Error(getErrorMessage(error, 'update'))
          }
          return
        }
        throw new Error(tr('Barcode đã thuộc sản phẩm khác'))
      }
      const { error } = await supabase
        .from('product_barcodes')
        .update({ last_scanned_at: now })
        .eq('id', existing.id)
      if (error) {
        if (__DEV__) console.error('[warehouseStore] upsertProductBarcode (update):', error)
        throw new Error(getErrorMessage(error, 'update'))
      }
      return
    }

    const { error } = await supabase
      .from('product_barcodes')
      .insert({
        product_id: productId,
        barcode: normalized,
        first_scanned_at: now,
        last_scanned_at: now,
      })
    if (error) {
      if (__DEV__) console.error('[warehouseStore] upsertProductBarcode (insert):', error)
      throw new Error(getErrorMessage(error, 'update'))
    }
  },

  fetchProductBarcodes: async (productId) => {
    const { data, error } = await supabase
      .from('product_barcodes')
      .select('*')
      .eq('product_id', productId)
      .order('last_scanned_at', { ascending: false })
    if (error) {
      if (__DEV__) console.error('[warehouseStore] fetchProductBarcodes:', error)
      throw new Error(getErrorMessage(error, 'fetch'))
    }
    return (data as ProductBarcode[]) ?? []
  },

  deleteProductBarcode: async (barcodeId) => {
    const { error } = await supabase.from('product_barcodes').delete().eq('id', barcodeId)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] deleteProductBarcode:', error)
      throw new Error(getErrorMessage(error, 'delete'))
    }
  },

  updateProductBarcode: async (barcodeId, newBarcode) => {
    const normalized = newBarcode.trim().toLowerCase()
    if (!normalized) return { error: tr('Mã vạch không được để trống.') }

    const { data: row, error: fetchError } = await supabase
      .from('product_barcodes')
      .select('id, product_id, barcode')
      .eq('id', barcodeId)
      .maybeSingle()

    if (fetchError) {
      if (__DEV__) console.error('[warehouseStore] updateProductBarcode (fetch):', fetchError)
      return { error: getErrorMessage(fetchError, 'fetch') }
    }
    if (!row) return { error: tr('Không tìm thấy mã vạch.') }
    if (row.barcode === normalized) return {}

    const { data: duplicate } = await supabase
      .from('product_barcodes')
      .select('id')
      .eq('barcode', normalized)
      .maybeSingle()

    if (duplicate && duplicate.id !== barcodeId) {
      return { error: tr('Mã vạch đã tồn tại trong hệ thống.') }
    }

    const now = new Date().toISOString()
    const { error } = await supabase
      .from('product_barcodes')
      .update({ barcode: normalized, last_scanned_at: now })
      .eq('id', barcodeId)

    if (error) {
      if (__DEV__) console.error('[warehouseStore] updateProductBarcode (update):', error)
      return { error: getErrorMessage(error, 'update') }
    }
    return {}
  },

  logBarcodeConflict: async (
    barcode,
    attemptedProductId,
    conflictingProductId,
    attemptedProductName,
    conflictingProductName,
  ) => {
    const normalized = barcode.trim().toLowerCase()
    if (!normalized) return

    await supabase.rpc('log_barcode_conflict', {
      p_barcode: normalized,
      p_attempted_product_id: attemptedProductId,
      p_conflicting_product_id: conflictingProductId,
      p_attempted_product_name: attemptedProductName,
      p_conflicting_product_name: conflictingProductName,
    })
  },

  addProduct: async (data) => {
    const { data: created } = await supabase
      .from('products')
      .insert(data)
      .select()
      .single()
    if (created) {
      set((s) => ({
        products: [...s.products.filter((p) => p.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name)),
      }))
    }
    return created
  },

  deleteProduct: async (productId) => {
    const { data: linked, error: linkedError } = await supabase
      .from('inventory_entries')
      .select('id')
      .eq('product_id', productId)
      .limit(1)

    // Deleting a product cascades to its lots, so an unanswered check must stop here.
    if (linkedError) {
      if (__DEV__) console.error('[warehouseStore] deleteProduct:', linkedError)
      throw new Error(getErrorMessage(linkedError, 'delete'))
    }
    if (linked && linked.length > 0) {
      throw new Error(
        tr('Sản phẩm vẫn còn tồn kho. Vui lòng điều chỉnh tất cả lô hàng về 0 trước khi xóa.'),
      )
    }

    // The delete also removes the product's notes, so their ids are read first.
    // A failed read only leaves their pictures behind.
    const { data: notes } = await supabase
      .from('internal_notes')
      .select('id')
      .eq('product_id', productId)

    const { data: deleted, error } = await supabase
      .from('products')
      .delete()
      .eq('id', productId)
      .select('id')
    // A delete can affect no row without returning an error. That also happens when
    // the product is already gone, which is what the user asked for.
    if (error || (!deleted?.length && !(await isRowGone('products', productId)))) {
      if (__DEV__) console.error('[warehouseStore] deleteProduct:', error)
      throw new Error(getErrorMessage(error, 'delete'))
    }

    // The image goes only once the product is gone; a leftover file is harmless.
    try {
      await deleteProductImage(productId)
    } catch {
      /* the product is already deleted */
    }
    for (const note of (notes ?? []) as { id: string }[]) {
      try {
        // A note moved to another product in the meantime still exists and keeps its picture.
        if (await isRowGone('internal_notes', note.id)) await deleteNoteImage(note.id)
      } catch {
        /* a leftover file is harmless */
      }
    }

    set((s) => ({
      internalNotes: s.internalNotes.filter((n) => n.product_id !== productId),
      products: s.products.filter((p) => p.id !== productId),
      inventoryEntries: s.inventoryEntries.filter((e) => e.product_id !== productId),
    }))
  },

  addInventoryEntry: async (data) => {
    const { data: created, error } = await supabase
      .from('inventory_entries')
      .insert(data)
      .select('*, product:products(*), zone:zones(*)')
      .single()
    if (error) {
      if (__DEV__) console.error('[warehouseStore] addInventoryEntry:', error)
      return { error: getErrorMessage(error, 'create') }
    }
    if (created) {
      set((s) => ({
        inventoryEntries: [...s.inventoryEntries.filter((entry) => entry.id !== created.id), created],
        expiryEntries: created.expiry_date
          ? [...s.expiryEntries.filter((entry) => entry.id !== created.id), created]
          : s.expiryEntries,
      }))
    }
    return { error: null }
  },

  updateInventoryEntry: async (id, data) => {
    const { data: rows, error } = await supabase.from('inventory_entries').update(data).eq('id', id).select('id')
    // No row: the lot is gone, or the account may no longer write it.
    if (error || !rows?.length) {
      if (__DEV__) console.error('[warehouseStore] updateInventoryEntry:', error)
      return { error: getErrorMessage(error, 'update') }
    }
    set((s) => ({
      ...patchLot(s, id, data),
      expiryEntries: patchExpiryEntries(s, id, data),
    }))
    return { error: null }
  },

  updateLotIfQuantity: async (id, data, expectedQuantity) => {
    const written = await supabase
      .from('inventory_entries')
      .update(data)
      .eq('id', id)
      .eq('quantity_boxes', expectedQuantity)
      .select('id')
    if (written.error) return { status: 'error' }
    if (!written.data?.length) {
      const { data: fresh, error } = await supabase
        .from('inventory_entries')
        .select('id, quantity_boxes, updated_at')
        .eq('id', id)
        .maybeSingle()
      if (error) return { status: 'error' }
      if (!fresh) {
        set((s) => withoutLot(s, id))
        return { status: 'gone' }
      }
      set((s) => patchLot(s, id, fresh as Partial<InventoryEntry>))
      return { status: 'conflict' }
    }
    set((s) => ({
      ...patchLot(s, id, data),
      expiryEntries: patchExpiryEntries(s, id, data),
    }))
    return { status: 'saved' }
  },

  addToLot: async (id, delta, extra) => {
    const result = await adjustLotQuantity(id, delta, { extra })
    if (result.status === 'saved') {
      const data = { ...extra, quantity_boxes: result.quantity }
      set((s) => ({
        ...patchLot(s, id, data),
        expiryEntries: patchExpiryEntries(s, id, data),
      }))
    }
    return result
  },

  writeOffLot: async ({ requestId, lotId, quantity, reason, shown }) => {
    let reply: { status?: string; quantity?: number | null }
    try {
      const { data, error } = await supabase.rpc('write_off_lot', {
        p_request_id: requestId,
        p_lot_id: lotId,
        p_quantity: quantity,
        p_reason: reason,
        p_expected_quantity: shown.quantity_boxes,
        p_expected_zone_id: shown.zone_id,
      })
      if (error) {
        const status = classifyWriteOffError(error)
        if (status === 'missing') useWriteOffStore.getState().markMissing()
        if (__DEV__) console.error('[warehouseStore] writeOffLot:', error)
        return { status }
      }
      reply = data ?? {}
    } catch (error) {
      if (__DEV__) console.error('[warehouseStore] writeOffLot:', error)
      return { status: 'unknown' }
    }

    // Re-read the lot: the screens need its new quantity and timestamp.
    type FreshLot = { zone_id: string; quantity_boxes: number; updated_at: string }
    let fresh = null as FreshLot | null
    try {
      const { data } = await supabase
        .from('inventory_entries')
        .select('id, zone_id, quantity_boxes, updated_at')
        .eq('id', lotId)
        .maybeSingle()
      fresh = data as FreshLot | null
    } catch {
      // The reply's quantity is used instead.
    }
    const left = fresh?.quantity_boxes ?? reply.quantity

    if (reply.status === 'gone') {
      set((s) => ({
        ...withoutLot(s, lotId),
        lowStockEntries: s.lowStockEntries.filter((entry) => entry.id !== lotId),
      }))
      return { status: 'gone' }
    }
    if (typeof left === 'number') {
      const data = fresh ?? { quantity_boxes: left }
      set((s) => ({
        ...patchLot(s, lotId, data),
        lowStockEntries: s.lowStockEntries.map((entry) => (entry.id === lotId ? { ...entry, ...data } : entry)),
      }))
    }

    if (reply.status === 'saved' || reply.status === 'duplicate') return { status: 'saved' }
    if (reply.status === 'conflict' && fresh && fresh.zone_id !== shown.zone_id) return { status: 'moved' }
    if ((reply.status === 'conflict' || reply.status === 'not_enough') && typeof left === 'number') {
      return { status: reply.status, quantity: left }
    }
    return { status: 'error' }
  },

  fetchWriteOffs: async (year, month) => {
    const { from, to } = monthRange(year, month)
    const { data, error } = await fetchAllRows<StockWriteOff>((countOption) =>
      supabase.from('stock_write_offs').select('*', countOption).gte('created_at', from).lt('created_at', to),
    )
    if (!data) return { data: null, error: settleLoad('writeOffs', error).error }
    return { data, error: null }
  },

  resetMarketChecklist: async () => {
    await supabase
      .from('inventory_entries')
      .update({ is_checked: false })
      .eq('is_special', true)
      .eq('is_checked', true)
    set((s) => ({
      inventoryEntries: s.inventoryEntries.map((e) =>
        e.is_special && e.is_checked ? { ...e, is_checked: false } : e
      ),
    }))
  },

  deleteInventoryEntry: async (id) => {
    // KI-058: block xóa lô còn số lượng (nếu tìm thấy trong store)
    const existing = get().inventoryEntries.find((e) => e.id === id)
    if (existing && existing.quantity_boxes > 0) {
      const qtyUnit = get().getQtyUnit()
      throw new Error(tr('Không thể xóa lô còn {qtyUnit}. Chỉ xóa khi số {qtyUnit} = 0.', { qtyUnit }))
    }
    await supabase.from('inventory_entries').delete().eq('id', id)
    set((s) => ({
      inventoryEntries: s.inventoryEntries.filter((entry) => entry.id !== id),
      expiryEntries: s.expiryEntries.filter((entry) => entry.id !== id),
    }))
  },

  updateProductStockThresholds: async (productId, data) => {
    const payload: { low_warning_boxes?: number; low_critical_boxes?: number } = {}
    if (typeof data.low_warning_boxes === 'number') payload.low_warning_boxes = data.low_warning_boxes
    if (typeof data.low_critical_boxes === 'number') payload.low_critical_boxes = data.low_critical_boxes

    const { data: updated } = await supabase
      .from('products')
      .update(payload)
      .eq('id', productId)
      .select('*')
      .single()

    if (updated) {
      set((s) => ({
        products: s.products.map((p) => (p.id === updated.id ? updated : p)),
        inventoryEntries: s.inventoryEntries.map((entry) => (
          entry.product_id === updated.id ? { ...entry, product: updated } : entry
        )),
      }))
      return updated
    }
    return null
  },

  updateProductCategory: async (productId, data) => {
    let l1 = data.category_level1_id
    let l2 = data.category_level2_id
    if (!l1) {
      l2 = null
    } else if (l2) {
      const row = get().productCategoriesL2.find((c) => c.id === l2)
      if (!row || row.level1_id !== l1) {
        return { error: tr('Loại không thuộc nhóm đã chọn.'), product: null }
      }
    }

    const { data: updated, error } = await supabase
      .from('products')
      .update({ category_level1_id: l1, category_level2_id: l2 })
      .eq('id', productId)
      .select('*')
      .single()

    if (error) {
      if (__DEV__) console.error('[warehouseStore] updateProductCategory:', error)
      return { error: getErrorMessage(error, 'update'), product: null }
    }
    if (updated) {
      set((s) => ({
        products: s.products.map((p) => (p.id === updated.id ? updated : p)),
        inventoryEntries: s.inventoryEntries.map((entry) => (
          entry.product_id === updated.id ? { ...entry, product: updated } : entry
        )),
      }))
      return { error: null, product: updated }
    }
    return { error: tr('Không cập nhật được.'), product: null }
  },

  updateProductName: async (productId, name) => {
    const trimmed = name.trim()
    if (!trimmed) return

    const { data: updated, error } = await supabase
      .from('products')
      .update({ name: trimmed })
      .eq('id', productId)
      .select('*')
      .single()

    if (error || !updated) return

    set((s) => ({
      products: s.products.map((p) => (p.id === productId ? updated : p)),
      inventoryEntries: s.inventoryEntries.map((entry) =>
        entry.product_id === productId ? { ...entry, product: updated } : entry
      ),
    }))
  },

  updateProductImage: async (productId, url) => {
    const previous = await storedImageUrl('products', productId)
    const { data: saved, error } = await supabase
      .from('products')
      .update({ image_url: url })
      .eq('id', productId)
      .select('id')

    // An update can change no row without returning an error.
    if (error || !saved?.length) {
      if (__DEV__) console.error('[warehouseStore] updateProductImage:', error)
      throw new Error(getErrorMessage(error, 'upload'))
    }
    set((s) => ({
      products: s.products.map((p) =>
        p.id === productId ? { ...p, image_url: url } : p
      ),
      productsPage: s.productsPage.map((p) =>
        p.id === productId ? { ...p, image_url: url } : p
      ),
      inventoryEntries: s.inventoryEntries.map((entry) =>
        entry.product_id === productId && entry.product
          ? { ...entry, product: { ...entry.product, image_url: url } }
          : entry
      ),
    }))
    await deleteReplacedImage('product', productId, previous, url)
  },

  removeProductImage: async (productId) => {
    const previous = await storedImageUrl('products', productId)
    const { data: saved, error } = await supabase
      .from('products')
      .update({ image_url: null })
      .eq('id', productId)
      .select('id')

    if (error || !saved?.length) {
      if (__DEV__) console.error('[warehouseStore] removeProductImage:', error)
      throw new Error(getErrorMessage(error, 'delete'))
    }

    set((s) => ({
      products: s.products.map((p) =>
        p.id === productId ? { ...p, image_url: undefined } : p
      ),
      productsPage: s.productsPage.map((p) =>
        p.id === productId ? { ...p, image_url: undefined } : p
      ),
      inventoryEntries: s.inventoryEntries.map((entry) =>
        entry.product_id === productId && entry.product
          ? { ...entry, product: { ...entry.product, image_url: undefined } }
          : entry
      ),
    }))
    await deleteReplacedImage('product', productId, previous, null)
  },

  addZone: async (data) => {
    const payload = {
      name: data.name,
      cells: data.cells,
      tier_count: data.tier_count,
      has_tiers: data.tier_count > 1,
      color: data.color,
      location_id: data.location_id,
    }
    const { data: created } = await supabase
      .from('zones')
      .insert(payload)
      .select()
      .single()
    if (created) set((s) => ({ zones: [...s.zones, created] }))
  },

  updateZone: async (id, data) => {
    await supabase.from('zones').update(data).eq('id', id)
    set((s) => ({
      zones: s.zones.map((z) => (z.id === id ? { ...z, ...data } : z)),
    }))
  },

  batchUpdateZoneCells: async (locationId, updates) => {
    for (const u of updates) {
      const { error } = await supabase.from('zones').update({ cells: u.cells }).eq('id', u.id)
      if (error) {
        if (__DEV__) console.error('[warehouseStore] batchUpdateZoneCells:', error)
        return { error: getErrorMessage(error, 'update') }
      }
    }
    await get().fetchZones(locationId)
    return { error: null }
  },

  deleteZone: async (id) => {
    const { data: entries } = await supabase
      .from('inventory_entries')
      .select('id')
      .eq('zone_id', id)
      .gt('quantity_boxes', 0)
      .limit(1)
    if (entries && entries.length > 0) return false
    await supabase.from('zones').delete().eq('id', id)
    set((s) => ({ zones: s.zones.filter((z) => z.id !== id) }))
    return true
  },

  setProductDiscontinued: async (productId, isDiscontinued, reason) => {
    const updatePayload: Record<string, unknown> = { is_discontinued: isDiscontinued }
    if (isDiscontinued && reason !== undefined) {
      updatePayload.discontinued_reason = reason.trim() || null
    }
    if (!isDiscontinued) {
      updatePayload.discontinued_reason = null
    }
    const { data: updated } = await supabase
      .from('products')
      .update(updatePayload)
      .eq('id', productId)
      .select('*')
      .single()

    if (!updated) return

    set((s) => ({
      products: s.products.some((p) => p.id === productId)
        ? s.products.map((p) => (p.id === productId ? updated : p))
        : [...s.products, updated].sort((a, b) => a.name.localeCompare(b.name)),
      inventoryEntries: s.inventoryEntries.map((entry) => (
        entry.product_id === productId
          ? { ...entry, product: entry.product ? { ...entry.product, ...updated } : updated }
          : entry
      )),
    }))
  },

  toggleDiscontinued: async (productId) => {
    const { products, inventoryEntries, setProductDiscontinued } = get()
    const fromProduct = products.find((p) => p.id === productId)
    const fromEntry = inventoryEntries.find((e) => e.product_id === productId)?.product
    const current = fromProduct?.is_discontinued ?? fromEntry?.is_discontinued ?? false
    await setProductDiscontinued(productId, !current)
  },

  fetchDiscontinuedProducts: async () => {
    const { data: rows, error } = await fetchAllRows<Product>((countOption) =>
      supabase
        .from('products')
        .select('*', countOption)
        .eq('is_discontinued', true)
        .eq('is_archived', false),
    )
    settleLoad('discontinuedProducts', error)
    // A failed load must not be read as "the remaining products were restocked".
    if (!rows) return
    const serverDiscontinuedIds = new Set(rows.map((p) => p.id))

    set((s) => {
      let products = s.products.map((p) => {
        const fresh = rows.find((r) => r.id === p.id)
        if (fresh) return fresh
        if (p.is_discontinued === true && !serverDiscontinuedIds.has(p.id)) {
          return { ...p, is_discontinued: false }
        }
        return p
      })
      for (const p of rows) {
        if (!products.some((x) => x.id === p.id)) {
          products = [...products, p]
        }
      }
      products = products.sort((a, b) => a.name.localeCompare(b.name))
      const productById = new Map(products.map((p) => [p.id, p]))
      const inventoryEntries = s.inventoryEntries.map((e) => {
        const pr = productById.get(e.product_id)
        if (!pr || !e.product) return e
        return { ...e, product: { ...e.product, ...pr } }
      })
      return { products, inventoryEntries }
    })
  },

  refreshDiscontinuedContext: async () => {
    const { fetchDiscontinuedProducts, zones } = get()
    await fetchDiscontinuedProducts()
    if (zones.length === 0) return

    // One query for every slot in the warehouse, instead of one query per slot.
    const zoneIds = zones.map((z) => z.id)
    const { data, error } = await fetchLots(LOT_SELECT, (q) => q.in('zone_id', zoneIds))
    settleLoad('zoneLots', error)
    if (!data || allInventoryFetchInFlight) return
    const zoneIdSet = new Set(zoneIds)
    set((s) => ({
      inventoryEntries: [
        ...s.inventoryEntries.filter((entry) => !zoneIdSet.has(entry.zone_id)),
        ...data,
      ],
    }))
  },

  fetchOrderLists: async () => {
    const [{ data: lists }, { data: items }] = await Promise.all([
      supabase.from('order_lists').select('*').order('created_at', { ascending: false }),
      supabase.from('order_items').select('*').order('created_at', { ascending: true }),
    ])
    set({
      orderLists: (lists as OrderList[]) ?? [],
      orderItems: (items as OrderItem[]) ?? [],
    })
  },

  createOrderList: async (title) => {
    const payload = {
      title: title.trim() || `List ${new Date().toLocaleDateString(locale())}`,
      status: 'draft' as OrderListStatus,
    }
    const { data } = await supabase.from('order_lists').insert(payload).select('*').single()
    const created = data as OrderList | null
    if (created) {
      set((s) => ({ orderLists: [created, ...s.orderLists] }))
    }
    return created
  },

  updateOrderList: async (id, data) => {
    const { data: updated } = await supabase.from('order_lists').update(data).eq('id', id).select('*').single()
    if (!updated) return
    set((s) => ({
      orderLists: s.orderLists.map((list) => (list.id === id ? (updated as OrderList) : list)),
    }))
  },

  deleteOrderList: async (id) => {
    await supabase.from('order_items').delete().eq('order_list_id', id)
    await supabase.from('order_lists').delete().eq('id', id)
    set((s) => ({
      orderLists: s.orderLists.filter((list) => list.id !== id),
      orderItems: s.orderItems.filter((item) => item.order_list_id !== id),
    }))
  },

  addOrderItem: async (data) => {
    const payload = {
      order_list_id: data.order_list_id,
      product_id: data.product_id ?? null,
      product_name: data.product_name?.trim() ?? '',
      quantity_boxes: data.quantity_boxes ?? 1,
      notes: data.notes ?? null,
      is_manual: data.is_manual ?? false,
    }
    const { data: created } = await supabase.from('order_items').insert(payload).select('*').single()
    const item = created as OrderItem | null
    if (item) {
      set((s) => ({ orderItems: [...s.orderItems, item] }))
    }
    return item
  },

  updateOrderItem: async (id, data) => {
    const { data: updated } = await supabase.from('order_items').update(data).eq('id', id).select('*').single()
    if (!updated) return
    set((s) => ({
      orderItems: s.orderItems.map((item) => (item.id === id ? (updated as OrderItem) : item)),
    }))
  },

  deleteOrderItem: async (id) => {
    await supabase.from('order_items').delete().eq('id', id)
    set((s) => ({
      orderItems: s.orderItems.filter((item) => item.id !== id),
    }))
  },

  confirmOrderList: async (id) => {
    const { data: updated } = await supabase
      .from('order_lists')
      .update({ status: 'confirmed' })
      .eq('id', id)
      .select('*')
      .single()
    if (!updated) return
    set((s) => ({
      orderLists: s.orderLists.map((list) => (list.id === id ? (updated as OrderList) : list)),
    }))
  },

  markOrderPlaced: async (id) => {
    const { data: updated, error } = await supabase
      .from('order_lists')
      .update({ status: 'placed' })
      .eq('id', id)
      .select('*')
      .single()
    if (error) {
      if (__DEV__) console.error('[warehouseStore] markOrderPlaced:', error)
      return
    }
    if (!updated) return
    set((s) => ({
      orderLists: s.orderLists.map((list) => (list.id === id ? (updated as OrderList) : list)),
    }))
  },

  fetchPickingLists: async () => {
    const [{ data: lists, error: listsErr }, { data: items, error: itemsErr }] = await Promise.all([
      supabase.from('picking_lists').select('*').order('created_at', { ascending: false }),
      supabase
        .from('picking_list_items')
        .select('*, product:products(*), zone:zones(*)')
        .order('created_at', { ascending: true }),
    ])
    if (listsErr) {
      if (__DEV__) console.error('[warehouseStore] fetchPickingLists (lists):', listsErr)
    }
    if (itemsErr) {
      if (__DEV__) console.error('[warehouseStore] fetchPickingLists (items):', itemsErr)
    }
    set({
      pickingLists: (lists as PickingList[]) ?? [],
      pickingListItems: (items as PickingListItem[]) ?? [],
    })
  },

  createPickingList: async (title) => {
    const payload = {
      title: title.trim() || tr('Đơn lấy hàng {v}', { v: new Date().toLocaleDateString(locale()) }),
      status: 'draft' as const,
    }
    const { data, error } = await supabase.from('picking_lists').insert(payload).select('*').single()
    if (error) {
      if (__DEV__) console.error('[warehouseStore] createPickingList:', error)
      return null
    }
    const created = data as PickingList | null
    if (created) {
      set((s) => ({ pickingLists: [created, ...s.pickingLists] }))
    }
    return created
  },

  updatePickingList: async (id, data) => {
    const { data: updated, error } = await supabase
      .from('picking_lists')
      .update(data)
      .eq('id', id)
      .select('*')
      .single()
    if (error) {
      if (__DEV__) console.error('[warehouseStore] updatePickingList:', error)
      return
    }
    if (!updated) return
    set((s) => ({
      pickingLists: s.pickingLists.map((list) =>
        list.id === id ? (updated as PickingList) : list,
      ),
    }))
  },

  deletePickingList: async (id) => {
    const { error: itemsErr } = await supabase
      .from('picking_list_items')
      .delete()
      .eq('picking_list_id', id)
    if (itemsErr) {
      if (__DEV__) console.error('[warehouseStore] deletePickingList (items):', itemsErr)
      return
    }
    const { error } = await supabase.from('picking_lists').delete().eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] deletePickingList:', error)
      return
    }
    set((s) => ({
      pickingLists: s.pickingLists.filter((list) => list.id !== id),
      pickingListItems: s.pickingListItems.filter((item) => item.picking_list_id !== id),
    }))
  },

  addPickingItem: async (pickingListId, data) => {
    const payload = {
      picking_list_id: pickingListId,
      inventory_entry_id: data.inventory_entry_id,
      product_id: data.product_id,
      zone_id: data.zone_id,
      tier: data.tier,
      quantity_boxes: data.quantity_boxes,
      notes: data.notes ?? null,
      is_picked: false,
    }
    const { data: created, error } = await supabase
      .from('picking_list_items')
      .insert(payload)
      .select('*, product:products(*), zone:zones(*)')
      .single()
    if (error) {
      if (__DEV__) console.error('[warehouseStore] addPickingItem:', error)
      return
    }
    if (created) {
      set((s) => ({
        pickingListItems: [...s.pickingListItems, created as PickingListItem],
      }))
    }
  },

  updatePickingItem: async (id, data) => {
    const { data: updated, error } = await supabase
      .from('picking_list_items')
      .update(data)
      .eq('id', id)
      .select('*, product:products(*), zone:zones(*)')
      .single()
    if (error) {
      if (__DEV__) console.error('[warehouseStore] updatePickingItem:', error)
      return
    }
    if (!updated) return
    set((s) => ({
      pickingListItems: s.pickingListItems.map((item) =>
        item.id === id ? (updated as PickingListItem) : item,
      ),
    }))
  },

  deletePickingItem: async (id) => {
    const { error } = await supabase.from('picking_list_items').delete().eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] deletePickingItem:', error)
      return
    }
    set((s) => ({
      pickingListItems: s.pickingListItems.filter((item) => item.id !== id),
    }))
  },

  togglePickedItem: async (id, is_picked) => {
    await get().updatePickingItem(id, { is_picked })
  },

  startPicking: (id) => movePickingStatus(id, 'draft', 'in_progress'),

  // Chỉ đổi status; không đụng is_picked (user có thể đã tick một phần)
  revertPickingToDraft: (id) => movePickingStatus(id, 'in_progress', 'draft'),

  // Must never deduct a line twice: a retry, a second device or a lost reply may
  // leave stock too high (and say so), not too low.
  completePicking: async (id) => {
    const listed = get().pickingListItems
    if (!listed.some((i) => i.picking_list_id === id && i.is_picked)) {
      return { success: false, deducted: 0, failed: [] }
    }

    // Close the list before touching stock, so nothing else can complete it meanwhile.
    const completedAt = new Date().toISOString()
    const setStatus = (data: Partial<PickingList>, from: PickingList['status']) =>
      supabase.from('picking_lists').update(data).eq('id', id).eq('status', from).select('id')
    // Only undoes our own close (same `completed_at`), never another device's.
    const reopen = async () => {
      const { data, error } = await supabase
        .from('picking_lists')
        .update({ status: 'in_progress', completed_at: null })
        .eq('id', id)
        .eq('completed_at', completedAt)
        .select('id')
      return !error && !!data?.length
    }
    const stop = async (reason: string) => {
      await reopen()
      await get().fetchPickingLists()
      return { success: false, deducted: 0, failed: [reason] }
    }

    const claim = await setStatus({ status: 'completed', completed_at: completedAt }, 'in_progress')
    // The reply may be lost after the write: reopen in case it was applied.
    if (claim.error) return stop(tr('Không bắt đầu trừ tồn được. Kiểm tra mạng và thử lại.'))
    if (!claim.data?.length) {
      await get().fetchPickingLists()
      return { success: false, deducted: 0, failed: [tr('Đơn này vừa được hoàn thành hoặc đổi trạng thái.')] }
    }

    // The lines as the server has them now, not as this screen last loaded them.
    const lines = await supabase
      .from('picking_list_items')
      .select('*')
      .eq('picking_list_id', id)
      .eq('is_picked', true)
    if (lines.error) return stop(tr('Không tải được đơn. Thử lại.'))
    const picked = (lines.data ?? []) as PickingListItem[]
    if (picked.length === 0) return stop(tr('Không còn hàng nào được đánh dấu đã lấy.'))

    const { data: rows, error: fetchErr } = await supabase
      .from('inventory_entries')
      .select('id, quantity_boxes')
      .in('id', [...new Set(picked.map((i) => i.inventory_entry_id))])

    if (fetchErr) {
      if (__DEV__) console.error('[warehouseStore] completePicking (fetch entries):', fetchErr)
      return stop(tr('Không tải được tồn kho hiện tại. Thử lại.'))
    }

    const qtyById = new Map<string, number>()
    for (const row of rows ?? []) {
      qtyById.set(row.id as string, row.quantity_boxes as number)
    }

    const failed: string[] = []

    // Phase 1 — tính tuần tự trên map local (cùng lô nhiều item → gộp qty)
    type UpdatePlan = {
      entryId: string
      /** Stock as just read, and what picking takes from it. */
      readQty: number
      take: number
      itemIds: string[]
      itemLabels: string[]
    }
    const updatePlans = new Map<string, UpdatePlan>()

    for (const item of picked) {
      const label =
        listed.find((i) => i.id === item.id)?.product?.name ??
        get().products.find((p) => p.id === item.product_id)?.name ??
        tr('Lô {v}', { v: item.inventory_entry_id.slice(0, 8) })

      if (!qtyById.has(item.inventory_entry_id)) {
        failed.push(tr('{label}: lô đã bị xóa', { label }))
        continue
      }

      const currentQty = qtyById.get(item.inventory_entry_id)!
      if (currentQty < item.quantity_boxes) {
        failed.push(
          tr('{label}: tồn không đủ (còn {currentQty}, cần {quantity_boxes})', { label, currentQty, quantity_boxes: item.quantity_boxes }),
        )
        continue
      }

      qtyById.set(item.inventory_entry_id, currentQty - item.quantity_boxes)

      const existing = updatePlans.get(item.inventory_entry_id)
      if (existing) {
        existing.take += item.quantity_boxes
        existing.itemIds.push(item.id)
        existing.itemLabels.push(label)
      } else {
        updatePlans.set(item.inventory_entry_id, {
          entryId: item.inventory_entry_id,
          readQty: currentQty,
          take: item.quantity_boxes,
          itemIds: [item.id],
          itemLabels: [label],
        })
      }
    }

    // Phase 2 — update DB song song. The stock may have changed since the read
    // (a write-off, another device), so the quantity is never written blindly.
    const results = await Promise.all(
      [...updatePlans.values()].map(async (plan) => {
        try {
          const result = await adjustLotQuantity(plan.entryId, -plan.take, { known: plan.readQty })
          return { plan, result }
        } catch (error) {
          if (__DEV__) console.error('[warehouseStore] completePicking (update):', error)
          return { plan, result: { status: 'unknown' } as AdjustLotResult }
        }
      }),
    )

    // Expiry counts drop emptied lots right away, without waiting for a reload.
    const newQtyById = new Map<string, number>()
    for (const { plan, result } of results) {
      if (result.status === 'saved') newQtyById.set(plan.entryId, result.quantity)
    }
    set((s) => ({
      expiryEntries: s.expiryEntries.map((entry) => {
        const quantity_boxes = newQtyById.get(entry.id)
        return quantity_boxes === undefined ? entry : { ...entry, quantity_boxes }
      }),
    }))

    const doneIds: string[] = []
    const unsureIds: string[] = []
    for (const { plan, result } of results) {
      if (result.status === 'saved') {
        doneIds.push(...plan.itemIds)
        continue
      }
      if (result.status === 'unknown') unsureIds.push(...plan.itemIds)
      const why =
        result.status === 'short'
          ? tr('tồn không đủ (còn {quantity}, cần {take})', { quantity: result.quantity, take: plan.take })
          : result.status === 'gone'
            ? tr('lô đã bị xóa')
            : result.status === 'unknown'
              ? tr('chưa rõ đã trừ hay chưa, hãy kiểm tra tồn')
              : tr('lỗi cập nhật tồn')
      for (const label of plan.itemLabels) failed.push(`${label}: ${why}`)
    }

    const deducted = doneIds.length
    if (deducted > 0) {
      await get().fetchAllInventoryEntries()
    }

    if (failed.length === 0) {
      await get().fetchPickingLists()
      return { success: true, deducted, failed: [] }
    }

    // Partial: lines that were (or may have been) deducted leave this list, and
    // only then is it reopened for the rest.
    const title = get().pickingLists.find((list) => list.id === id)?.title ?? tr('Đơn lấy hàng')
    const moveOut = async (itemIds: string[], suffix: string): Promise<string | null> => {
      const name = `${title} (${suffix})`
      const created = await supabase
        .from('picking_lists')
        .insert({ title: name, status: 'completed', completed_at: completedAt })
        .select('id')
        .single()
      const target = (created.data as { id: string } | null)?.id
      if (created.error || !target) return null
      const moved = await supabase
        .from('picking_list_items')
        .update({ picking_list_id: target })
        .in('id', itemIds)
        .select('id')
      return !moved.error && moved.data?.length === itemIds.length ? name : null
    }

    let movedTo: string | undefined
    let separated = true
    if (doneIds.length > 0) {
      const name = await moveOut(doneIds, tr('đã trừ'))
      if (name) movedTo = name
      else separated = false
    }
    if (separated && unsureIds.length > 0) separated = (await moveOut(unsureIds, tr('cần kiểm tra'))) !== null
    // Left completed when it could not be separated: a retry would deduct again.
    const closed = !separated || !(await reopen())

    await get().fetchPickingLists()
    return { success: false, deducted, failed, movedTo, closed }
  },

  fetchLatestAuditEntry: async () => {
    const { data } = await supabase
      .from('audit_logs')
      .select('*')
      .order('changed_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const entry = (data as AuditLog) ?? null
    set({ latestAuditEntry: entry })
    return entry
  },

  fetchAuditLogs: async ({ cursor, direction = 'older', filterLocationId, filterChangedBy, filterProductId, limit = 10 }) => {
    let query = supabase.from('audit_logs').select('*')

    if (cursor) {
      if (direction === 'older') {
        query = query.lt('changed_at', cursor)
      } else {
        query = query.gt('changed_at', cursor)
      }
    }

    if (filterLocationId) {
      query = query
        .eq('table_name', 'inventory_entries')
        .eq('location_id', filterLocationId)
    }

    if (filterChangedBy) {
      query = query.eq('changed_by_name', filterChangedBy)
    }

    if (filterProductId) {
      query = query.or(
        `and(table_name.eq.inventory_entries,new_data->>product_id.eq.${filterProductId}),` +
        `and(table_name.eq.inventory_entries,old_data->>product_id.eq.${filterProductId}),` +
        `and(table_name.eq.products,record_id.eq.${filterProductId})`
      )
    }

    if (direction === 'newer') {
      query = query.order('changed_at', { ascending: true })
    } else {
      query = query.order('changed_at', { ascending: false })
    }

    query = query.limit(limit)

    const { data } = await query
    const rows = (data as AuditLog[]) ?? []
    return direction === 'newer' ? rows.reverse() : rows
  },

  fetchAuditLogsForProduct: async (productId, limit = 10) => {
    return get().fetchAuditLogs({ filterProductId: productId, limit })
  },

  // F31 — ghi chú nội bộ
  fetchInternalNotes: async () => {
    const { data, error } = await supabase
      .from('internal_notes')
      .select('*, product:products(id, name, image_url)')
      .order('created_at', { ascending: false })
    if (error) {
      if (__DEV__) console.error('[warehouseStore] fetchInternalNotes:', error)
      return { error: getErrorMessage(error, 'fetch') }
    }
    set({ internalNotes: (data as InternalNote[]) ?? [] })
    return { error: null }
  },

  fetchInternalNoteFolders: async () => {
    const { data, error } = await supabase
      .from('internal_note_folders')
      .select('*')
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true })
    if (error) {
      if (__DEV__) console.error('[warehouseStore] fetchInternalNoteFolders:', error)
      return { error: getErrorMessage(error, 'fetch') }
    }
    set({ internalNoteFolders: (data as InternalNoteFolder[]) ?? [] })
    return { error: null }
  },

  addInternalNoteFolder: async (name) => {
    const trimmed = name.trim()
    if (!trimmed) {
      return { error: tr('Tên folder không được để trống.') }
    }
    const { error } = await supabase.from('internal_note_folders').insert({ name: trimmed })
    if (error) {
      if (__DEV__) console.error('[warehouseStore] addInternalNoteFolder:', error)
      return { error: getErrorMessage(error, 'create') }
    }
    await get().fetchInternalNoteFolders()
    return { error: null }
  },

  updateInternalNoteFolder: async (id, name) => {
    const trimmed = name.trim()
    if (!trimmed) {
      return { error: tr('Tên folder không được để trống.') }
    }
    const { error } = await supabase
      .from('internal_note_folders')
      .update({ name: trimmed })
      .eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] updateInternalNoteFolder:', error)
      return { error: getErrorMessage(error, 'update') }
    }
    await get().fetchInternalNoteFolders()
    return { error: null }
  },

  deleteInternalNoteFolder: async (id) => {
    const folder = get().internalNoteFolders.find((f) => f.id === id)
    if (!folder) {
      return { error: tr('Không tìm thấy folder.') }
    }
    if (folder.is_default) {
      return { error: tr('Không thể xóa folder mặc định.') }
    }
    const { error } = await supabase.from('internal_note_folders').delete().eq('id', id)
    if (error) {
      if (__DEV__) console.error('[warehouseStore] deleteInternalNoteFolder:', error)
      return { error: getErrorMessage(error, 'delete') }
    }
    await get().fetchInternalNoteFolders()
    return { error: null }
  },

  addInternalNote: async (params) => {
    const trimmedReason = params.reason.trim()
    if (!trimmedReason) {
      return { error: tr('Nội dung ghi chú không được để trống.') }
    }
    const productId = params.productId?.trim() || null
    const customName = productId ? null : (params.customName?.trim() || null)
    if (!productId && !customName) {
      return { error: tr('Chọn sản phẩm hoặc nhập tên sản phẩm.') }
    }

    const { data: userData } = await supabase.auth.getUser()
    const { data, error } = await supabase
      .from('internal_notes')
      .insert({
        product_id: productId,
        custom_product_name: customName,
        reason: trimmedReason,
        created_by: userData.user?.id ?? null,
        ...(params.imageUrl ? { image_url: params.imageUrl } : {}),
        ...(params.folderId !== undefined ? { folder_id: params.folderId } : {}),
      })
      .select('*, product:products(id, name, image_url)')
      .single()
    if (error || !data) {
      if (__DEV__ && error) console.error('[warehouseStore] addInternalNote:', error)
      return { error: getErrorMessage(error, 'create') }
    }
    const note = data as InternalNote
    set((s) => ({ internalNotes: [note, ...s.internalNotes] }))
    return { error: null, note }
  },

  updateInternalNote: async (id, reason, imageUrl, productId, customName, folderId) => {
    const trimmed = reason.trim()
    if (!trimmed) {
      return { error: tr('Nội dung ghi chú không được để trống.') }
    }
    const payload: Record<string, unknown> = { reason: trimmed }
    if (imageUrl !== undefined) payload.image_url = imageUrl
    if (productId !== undefined) payload.product_id = productId
    if (customName !== undefined) payload.custom_product_name = customName
    if (folderId !== undefined) payload.folder_id = folderId
    const previous = imageUrl === undefined ? null : await storedImageUrl('internal_notes', id)
    const { data, error } = await supabase
      .from('internal_notes')
      .update(payload)
      .eq('id', id)
      .select('*, product:products(id, name, image_url)')
      .single()
    if (error || !data) {
      if (__DEV__ && error) console.error('[warehouseStore] updateInternalNote:', error)
      return { error: getErrorMessage(error, 'update') }
    }
    const note = data as InternalNote
    set((s) => ({
      internalNotes: s.internalNotes.map((n) => (n.id === note.id ? note : n)),
    }))
    // The old picture goes only now that the row no longer points to it.
    if (previous) await deleteReplacedImage('note', id, previous, note.image_url)
    return { error: null }
  },

  deleteInternalNote: async (id) => {
    const { data: deleted, error } = await supabase
      .from('internal_notes')
      .delete()
      .eq('id', id)
      .select('id')
    if (error || (!deleted?.length && !(await isRowGone('internal_notes', id)))) {
      if (__DEV__) console.error('[warehouseStore] deleteInternalNote:', error)
      return { error: getErrorMessage(error, 'delete') }
    }

    // The images go only once the note is gone; a leftover file is harmless.
    try {
      await deleteNoteImage(id)
    } catch {
      /* the note is already deleted */
    }
    set((s) => ({
      internalNotes: s.internalNotes.filter((n) => n.id !== id),
    }))
    return { error: null }
  },
}))
