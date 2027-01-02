import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native'
import ImageViewerModal from '../components/ImageViewerModal'
import ProductImage from '../components/ProductImage'
import ProductCreateForm from '../components/ProductCreateForm'
import { useRealtimeRefresh } from '../lib/useRealtimeRefresh'
import LotPickerModal from '../components/LotPickerModal'
import FilterModal, { formatFilterSummary, type FilterMode } from '../components/FilterModal'
import { useWarehouseStore } from '../stores/warehouseStore'
import { useShallow } from 'zustand/react/shallow'
import { useThemeStore } from '../stores/themeStore'
import { useTodayKey } from '../lib/useTodayKey'
import { useWarningStore } from '../stores/warningStore'
import {
  CombinedStatus,
  formatExpiryDate,
  getCombinedStatusRank,
  InventoryEntry,
  Location,
  Product,
  Zone,
} from '../types'
import {
  getDisplayColor,
  getDisplayColorContextFromEntry,
  getWorstDisplayColorForEntries,
  getLotCombinedStatus,
} from '../utils/statusUtils'
import { supabase } from '../lib/supabase'
import { normalizeText } from '../utils/textUtils'
import { pickImage, uploadProductImage } from '../utils/imageUtils'
import {
  formatSplitQtyLabel,
  locationTypeOfEntry,
  qtyUnitForLocationType,
} from '../utils/qtyUnitUtils'
import { useCanWrite, useIsReadOnly } from '../stores/authStore'
import { locale, tr, useLang } from '../utils/i18n'

const PAGE_SIZE = 10
const REALTIME_TABLES = ['products'] as const
/** B13 — TTL inventory scope theo filter location */
const FOCUS_FETCH_TTL_MS = 30_000
/** UUID sentinel — SP chưa tạo; mọi barcode đã gán SP khác đều là conflict. */

export default function ProductsScreen() {
  const lang = useLang()
  const navigation = useNavigation<any>()
  const route = useRoute<any>()
  const {
    products,
    productsPage,
    productsPageLoading,
    productsScreenEntries,
    productCategoriesL1,
    productCategoriesL2,
    pickingLists,
    pickingListItems,
    fetchProducts,
    ensureProducts,
    fetchProductsPage,
    fetchProductsScreenEntries,
    fetchCategories,
    fetchPickingLists,
    createPickingList,
    addPickingItem,
    fetchDiscontinuedProducts,
    setProductDiscontinued,
    updateProductImage,
  } = useWarehouseStore(
    useShallow((s) => ({
      products: s.products,
      productsPage: s.productsPage,
      productsPageLoading: s.productsPageLoading,
      productsScreenEntries: s.productsScreenEntries,
      productCategoriesL1: s.productCategoriesL1,
      productCategoriesL2: s.productCategoriesL2,
      pickingLists: s.pickingLists,
      pickingListItems: s.pickingListItems,
      fetchProducts: s.fetchProducts,
      ensureProducts: s.ensureProducts,
      fetchProductsPage: s.fetchProductsPage,
      fetchProductsScreenEntries: s.fetchProductsScreenEntries,
      fetchCategories: s.fetchCategories,
      fetchPickingLists: s.fetchPickingLists,
      createPickingList: s.createPickingList,
      addPickingItem: s.addPickingItem,
      fetchDiscontinuedProducts: s.fetchDiscontinuedProducts,
      setProductDiscontinued: s.setProductDiscontinued,
      updateProductImage: s.updateProductImage,
    })),
  )
  const { colors } = useThemeStore()
  const { expiryWarningEnabled, lowStockWarningEnabled } = useWarningStore()
  const today = useTodayKey()
  const canWrite = useCanWrite()
  const isReadOnly = useIsReadOnly()
  const [searchQuery, setSearchQuery] = useState('')
  /** Debounced search cho KI-040 server-side */
  const [debouncedSearch, setDebouncedSearch] = useState('')
  /** null = Tất cả zone (chỉ khi đã chọn kho cụ thể) */
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null)
  const [currentPage, setCurrentPage] = useState(0)
  const [showArchived, setShowArchived] = useState(false)
  const [showOutOfStockOnly, setShowOutOfStockOnly] = useState(false)
  const [showSpecialOnly, setShowSpecialOnly] = useState(false)
  const [showNoImageOnly, setShowNoImageOnly] = useState(false)
  const [showDiscontinued, setShowDiscontinued] = useState(false)
  const [resumingId, setResumingId] = useState<string | null>(null)

  const [scannedLotId, setScannedLotId] = useState<string | null>(null)
  const [viewingImage, setViewingImage] = useState<{ uri: string; productId: string } | null>(null)
  const [uploadingProductId, setUploadingProductId] = useState<string | null>(null)

  /** FilterModal — mặc định Tất cả (catalog đủ cả 2 mode) */
  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [filterLocationId, setFilterLocationId] = useState<string | null>(null)
  const [filterModalOpen, setFilterModalOpen] = useState(false)
  /** All locations — nguồn duy nhất (đơn vị + FilterModal); B10 gộp query ×2 */
  const [allLocations, setAllLocations] = useState<Location[]>([])
  const [allLocationsReady, setAllLocationsReady] = useState(false)
  const [zonesForFilterLoc, setZonesForFilterLoc] = useState<Zone[]>([])
  /** false khi đang fetch zones của kho đã chọn (tránh Set zone rỗng lọc hết mọi lô) */
  const [filterZonesReady, setFilterZonesReady] = useState(true)
  /** Zone IDs thuộc filterMode khi chưa chọn kho cụ thể (null khi Mode = all) */
  const [modeZoneIds, setModeZoneIds] = useState<Set<string> | null>(null)

  const [showCreateProductModal, setShowCreateProductModal] = useState(false)
  const [cartProduct, setCartProduct] = useState<Product | null>(null)
  const [cartLots, setCartLots] = useState<InventoryEntry[]>([])
  const [cartPickingListId, setCartPickingListId] = useState<string | null>(null)
  const [showCartModal, setShowCartModal] = useState(false)
  const flatListRef = useRef<FlatList<Product>>(null)

  useEffect(() => {
    if (useWarehouseStore.getState().productCategoriesL1.length === 0) {
      void fetchCategories()
    }
  }, [fetchCategories])

  useEffect(() => {
    const { shouldRefetch, markFetched } = useWarehouseStore.getState()
    if (!shouldRefetch('pickingList', FOCUS_FETCH_TTL_MS)) return
    void fetchPickingLists().then(() => markFetched('pickingList'))
  }, [fetchPickingLists])

  // Catalog full (không archived) — dùng khi resolve + tạo SP; TTL productsCatalog (B10)
  useEffect(() => {
    if (showArchived) return
    const { shouldRefetch, markFetched } = useWarehouseStore.getState()
    if (!shouldRefetch('productsCatalog', FOCUS_FETCH_TTL_MS)) return
    void ensureProducts().then(({ error }) => {
      if (!error) markFetched('productsCatalog')
    })
  }, [ensureProducts, showArchived])

  // «Không nhập nữa»: the flag and the reason come from the full product list.
  const markDiscontinuedLoaded = useRealtimeRefresh('products-discontinued', REALTIME_TABLES, () => {
    if (showDiscontinued) void fetchDiscontinuedProducts()
  })
  useFocusEffect(
    useCallback(() => {
      if (!showDiscontinued) return
      markDiscontinuedLoaded()
      void fetchDiscontinuedProducts()
    }, [showDiscontinued, fetchDiscontinuedProducts, markDiscontinuedLoaded]),
  )

  // The dashboard card opens this list with every other filter cleared.
  useEffect(() => {
    if (!route.params?.showDiscontinued) return
    setShowDiscontinued(true)
    setShowArchived(false)
    setShowOutOfStockOnly(false)
    setShowSpecialOnly(false)
    setShowNoImageOnly(false)
    setFilterMode('all')
    setFilterLocationId(null)
    setSelectedZoneId(null)
    setSearchQuery('')
    navigation.setParams({ showDiscontinued: undefined })
  }, [route.params?.showDiscontinued, navigation])

  const listedById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  async function handleResume(productId: string) {
    if (isReadOnly) return
    setResumingId(productId)
    try {
      await setProductDiscontinued(productId, false)
    } finally {
      setResumingId(null)
    }
  }

  // All locations — nguồn duy nhất (đơn vị theo type + FilterModal); B10 gộp #1+#2
  useEffect(() => {
    let cancelled = false
    void supabase
      .from('locations')
      .select('id, type, name')
      .then(({ data }) => {
        if (!cancelled) {
          setAllLocations((data as Location[]) ?? [])
          setAllLocationsReady(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const locationById = useMemo(
    () => new Map(allLocations.map((l) => [l.id, l])),
    [allLocations],
  )

  /** FilterModal / modeZoneIds — derive local từ allLocations (không query lại theo filterMode) */
  const filterLocations = useMemo(() => {
    const list =
      filterMode === 'all'
        ? [...allLocations]
        : allLocations.filter((l) => l.type === filterMode)
    return list.sort((a, b) => a.name.localeCompare(b.name))
  }, [allLocations, filterMode])

  const filterLocationsReady = allLocationsReady

  // KI-040: debounce search 300ms trước khi gọi server
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery), 300)
    return () => clearTimeout(t)
  }, [searchQuery])

  // KI-040: productsPage = catalog base (search/archived/no-image)
  useEffect(() => {
    void fetchProductsPage({
      page: 0,
      pageSize: PAGE_SIZE,
      search: debouncedSearch,
      showArchived,
      showNoImageOnly,
    })
  }, [fetchProductsPage, debouncedSearch, showArchived, showNoImageOnly])

  // Đổi mode filter → reset kho + zone
  useEffect(() => {
    setFilterLocationId(null)
    setSelectedZoneId(null)
  }, [filterMode])

  // Mode all hoặc đã chọn kho → không dùng modeZoneIds
  useEffect(() => {
    if (filterMode === 'all' || filterLocationId) {
      setModeZoneIds(null)
      return
    }
    if (!filterLocationsReady) {
      setModeZoneIds(null)
      return
    }
    const locIds = filterLocations.map((l) => l.id)
    if (locIds.length === 0) {
      setModeZoneIds(new Set())
      return
    }
    let cancelled = false
    void supabase
      .from('zones')
      .select('id')
      .in('location_id', locIds)
      .then(({ data }) => {
        if (!cancelled) {
          setModeZoneIds(new Set(((data as { id: string }[]) ?? []).map((z) => z.id)))
        }
      })
    return () => {
      cancelled = true
    }
  }, [filterMode, filterLocations, filterLocationId, filterLocationsReady])

  // B1 + B13: inventory scope riêng; TTL theo key ghép filter (đổi kho = key mới → refetch)
  useFocusEffect(
    useCallback(() => {
      const ttlKey = `productsEntries:${filterLocationId ?? 'all'}`
      const { shouldRefetch, markFetched } = useWarehouseStore.getState()
      if (!shouldRefetch(ttlKey, FOCUS_FETCH_TTL_MS)) return
      void (async () => {
        const { error } = await fetchProductsScreenEntries(filterLocationId ?? undefined)
        if (!error) markFetched(ttlKey)
      })()
    }, [filterLocationId, fetchProductsScreenEntries]),
  )

  useEffect(() => {
    if (!filterLocationId) {
      setZonesForFilterLoc([])
      setFilterZonesReady(true)
      return
    }
    setFilterZonesReady(false)
    let cancelled = false
    void supabase
      .from('zones')
      .select('id, name')
      .eq('location_id', filterLocationId)
      .order('name')
      .then(({ data }) => {
        if (!cancelled) {
          setZonesForFilterLoc((data as Zone[]) ?? [])
          setFilterZonesReady(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [filterLocationId])

  useEffect(() => {
    setSelectedZoneId(null)
  }, [filterLocationId])

  useEffect(() => {
    setCurrentPage(0)
  }, [searchQuery, filterMode, filterLocationId, selectedZoneId, showOutOfStockOnly, showSpecialOnly, showArchived, showNoImageOnly, showDiscontinued])

  useEffect(() => {
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true })
  }, [currentPage])

  useEffect(() => {
    const scannedInventoryEntryId: string | undefined = route.params?.scannedInventoryEntryId
    if (!scannedInventoryEntryId) return
    const lot = productsScreenEntries.find((entry) => entry.id === scannedInventoryEntryId)
    if (lot) {
      setScannedLotId(lot.id)
      setSelectedZoneId(lot.zone_id)
      setSearchQuery(lot.product?.name ?? '')
    }
    navigation.setParams({
      scannedInventoryEntryId: undefined,
      scannedBarcode: undefined,
      scannedAt: undefined,
    })
  }, [route.params?.scannedInventoryEntryId, route.params?.scannedBarcode, route.params?.scannedAt, productsScreenEntries, navigation])

  function clearSearch() {
    setSearchQuery('')
    setScannedLotId(null)
    setSelectedZoneId(null)
  }

  const locationZoneSet = useMemo(() => {
    if (!filterLocationId || !filterZonesReady) return null
    return new Set(zonesForFilterLoc.map((z) => z.id))
  }, [filterLocationId, filterZonesReady, zonesForFilterLoc])

  /** Có lọc Mode/Kho/Zone → list theo SP có lô trong scope; Không → catalog đủ */
  const placeFilterActive =
    filterMode !== 'all' || filterLocationId != null || selectedZoneId != null

  const placeFilterReady =
    !(filterMode !== 'all' && !filterLocationId && (!filterLocationsReady || modeZoneIds === null)) &&
    !(filterLocationId != null && !filterZonesReady)

  const filterSummary = formatFilterSummary({
    mode: filterMode,
    locationId: filterLocationId,
    zoneId: selectedZoneId,
    locations: filterLocations,
    zones: zonesForFilterLoc,
  })

  const productById = useMemo(() => {
    const map = new Map<string, Product>()
    for (const p of products) map.set(p.id, p)
    for (const p of productsPage) map.set(p.id, p)
    for (const entry of productsScreenEntries) {
      if (entry.product?.id) map.set(entry.product.id, entry.product)
    }
    return map
  }, [products, productsPage, productsScreenEntries])

  function entryInFilterScope(entry: { zone_id: string }): boolean {
    if (selectedZoneId != null && entry.zone_id !== selectedZoneId) return false
    // Đã chọn kho nhưng zone set chưa sẵn → chưa match
    if (filterLocationId && locationZoneSet === null) return false
    if (locationZoneSet && !locationZoneSet.has(entry.zone_id)) return false
    if (!locationZoneSet && modeZoneIds && !modeZoneIds.has(entry.zone_id)) return false
    return true
  }

  const qtySplitByProduct = useMemo(() => {
    const map = new Map<string, { warehouse: number; market: number; total: number }>()
    for (const entry of productsScreenEntries) {
      if (!entryInFilterScope(entry)) continue
      const locType = locationTypeOfEntry(entry, locationById)
      const prev = map.get(entry.product_id) ?? { warehouse: 0, market: 0, total: 0 }
      if (locType === 'warehouse') prev.warehouse += entry.quantity_boxes
      else prev.market += entry.quantity_boxes
      prev.total = prev.warehouse + prev.market
      map.set(entry.product_id, prev)
    }
    return map
  }, [productsScreenEntries, selectedZoneId, filterLocationId, locationZoneSet, modeZoneIds, locationById])

  const filteredProducts = useMemo(() => {
    if (placeFilterActive && !placeFilterReady) return []

    const searchNorm = normalizeText(debouncedSearch.trim())
    const looksLikeBarcode = /^\d{4,}$/.test(debouncedSearch.trim())

    let candidates: Product[]
    if (!placeFilterActive) {
      // Mode Tất cả + không chọn kho/zone → catalog đủ (kể cả chưa có lô)
      candidates = [...productsPage]
    } else {
      // Mode Kho/Siêu thị hoặc kho/zone → chỉ SP có lô trong scope
      const idsInScope = new Set<string>()
      for (const entry of productsScreenEntries) {
        if (entryInFilterScope(entry)) idsInScope.add(entry.product_id)
      }
      candidates = []
      for (const id of idsInScope) {
        const product = productById.get(id)
        if (product) candidates.push(product)
      }
    }

    const list: Product[] = []
    for (const product of candidates) {
      if (showArchived) {
        if (!product.is_archived) continue
      } else if (product.is_archived) {
        continue
      }
      if (showNoImageOnly && product.image_url) continue
      if (showDiscontinued && (listedById.get(product.id) ?? product).is_discontinued !== true) continue

      if (showOutOfStockOnly && (qtySplitByProduct.get(product.id)?.total ?? 0) !== 0) {
        continue
      }
      if (showSpecialOnly) {
        const hasSpecial = productsScreenEntries.some((entry) => {
          if (entry.product_id !== product.id || !entry.is_special) return false
          return entryInFilterScope(entry)
        })
        if (!hasSpecial) continue
      }

      if (searchNorm && looksLikeBarcode) {
        const nameOk = normalizeText(product.name).includes(searchNorm)
        const barcodeOk = productsScreenEntries.some(
          (entry) =>
            entry.product_id === product.id &&
            entry.barcode &&
            entry.barcode.toLowerCase().includes(debouncedSearch.trim().toLowerCase()),
        )
        if (!nameOk && !barcodeOk) continue
      } else if (searchNorm && placeFilterActive) {
        // Inventory-scoped list: search tên local (productsPage đã search khi catalog)
        if (!normalizeText(product.name).includes(searchNorm)) continue
      }

      list.push(product)
    }

    list.sort((a, b) => a.name.localeCompare(b.name, 'vi'))
    return list
  }, [
    placeFilterActive,
    placeFilterReady,
    productsPage,
    productById,
    productsScreenEntries,
    selectedZoneId,
    filterLocationId,
    locationZoneSet,
    modeZoneIds,
    showArchived,
    showNoImageOnly,
    showOutOfStockOnly,
    showSpecialOnly,
    qtySplitByProduct,
    debouncedSearch,
    showDiscontinued,
    listedById,
  ])

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / PAGE_SIZE))
  const pagedProducts = useMemo(
    () => filteredProducts.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE),
    [filteredProducts, currentPage],
  )
  const canGoPrev = currentPage > 0
  const canGoNext = currentPage < totalPages - 1

  function closeCreateProductModal() {
    setShowCreateProductModal(false)
  }

  function handleProductCreated() {
    if (filterLocationId !== null) {
      setFilterLocationId(null)
    }
    closeCreateProductModal()
    // Bypass TTL productsCatalog — SP mới cần catalog tươi ngay; mark để tránh remount fetch thừa
    void fetchProducts().then(({ error }) => {
      if (!error) useWarehouseStore.getState().markFetched('productsCatalog')
    })
    void fetchProductsPage({
      page: 0,
      search: debouncedSearch,
      showArchived,
      showNoImageOnly,
    })
  }

  function showImageOptions(product: Product) {
    if (isReadOnly) return
    if (__DEV__) console.log('[F08] showImageOptions called', product.id)
    const pickAndUpload = async (source: 'camera' | 'library') => {
      setUploadingProductId(product.id)
      try {
        const uri = await pickImage(source)
        if (__DEV__) console.log('[F08] pickImage result:', uri)
        if (!uri) {
          setUploadingProductId(null)
          return
        }
        const url = await uploadProductImage(product.id, uri)
        if (__DEV__) console.log('[F08] uploadProductImage result:', url)
        await updateProductImage(product.id, url)
        if (__DEV__) console.log('[F08] updateProductImage done')
        setUploadingProductId(null)
      } catch (e) {
        if (__DEV__) console.log('[F08] ERROR:', e)
        setUploadingProductId(null)
        Alert.alert(tr('Lỗi'), tr('Có lỗi khi tải ảnh lên'))
      }
    }

    const options = [tr('Chụp ảnh'), tr('Chọn từ thư viện'), tr('Hủy')]
    const cancelButtonIndex = 2

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options, cancelButtonIndex },
        (buttonIndex) => {
          if (buttonIndex === 0) void pickAndUpload('camera')
          else if (buttonIndex === 1) void pickAndUpload('library')
        },
      )
    } else {
      Alert.alert(tr('Chọn ảnh'), undefined, [
        { text: tr('Chụp ảnh'), onPress: () => void pickAndUpload('camera') },
        { text: tr('Chọn từ thư viện'), onPress: () => void pickAndUpload('library') },
        { text: tr('Hủy'), style: 'cancel' },
      ])
    }
  }

  async function handleCartPress(product: Product) {
    const lots = productsScreenEntries.filter(
      (e) => e.product_id === product.id && (e.quantity_boxes ?? 0) > 0,
    )
    if (lots.length === 0) {
      Alert.alert(tr('Không có lô'), tr('Sản phẩm này hiện không có lô nào trong kho.'))
      return
    }

    const drafts = pickingLists.filter((l) => l.status === 'draft')

    if (drafts.length === 0) {
      const today = new Date().toLocaleDateString(locale())
      const newList = await createPickingList(tr('Đơn lấy hàng {today}', { today }))
      if (!newList) {
        Alert.alert(tr('Lỗi'), tr('Không thể tạo đơn lấy hàng.'))
        return
      }
      setCartPickingListId(newList.id)
      setCartProduct(product)
      setCartLots(lots)
      setShowCartModal(true)
    } else if (drafts.length === 1) {
      setCartPickingListId(drafts[0].id)
      setCartProduct(product)
      setCartLots(lots)
      setShowCartModal(true)
    } else {
      Alert.alert(tr('Chọn đơn lấy hàng'), tr('Thêm vào đơn nào?'), [
        ...drafts.map((d) => ({
          text: d.title,
          onPress: () => {
            setCartPickingListId(d.id)
            setCartProduct(product)
            setCartLots(lots)
            setShowCartModal(true)
          },
        })),
        { text: tr('Huỷ'), style: 'cancel' as const },
      ])
    }
  }

  async function handleCartConfirm(selected: { entry: InventoryEntry; qty: number }[]) {
    if (!cartPickingListId || !cartProduct) return
    for (const { entry, qty } of selected) {
      await addPickingItem(cartPickingListId, {
        inventory_entry_id: entry.id,
        product_id: cartProduct.id,
        zone_id: entry.zone_id,
        tier: entry.tier ?? 1,
        quantity_boxes: qty,
        notes: null,
      })
    }
    setShowCartModal(false)
    setCartProduct(null)
    setCartLots([])
    setCartPickingListId(null)
  }

  function getFilteredLotsByExpiry(productId: string) {
    const relevantEntries = productsScreenEntries.filter(
      (entry) => entry.product_id === productId && entryInFilterScope(entry),
    )

    return [...relevantEntries].sort((a, b) => {
      const aTime = a.expiry_date ? new Date(`${a.expiry_date}T00:00:00`).getTime() : Number.POSITIVE_INFINITY
      const bTime = b.expiry_date ? new Date(`${b.expiry_date}T00:00:00`).getTime() : Number.POSITIVE_INFINITY
      return aTime - bTime
    })
  }

  function getProductCategoryLine(product: Product): string | null {
    const l1name = product.category_level1_id
      ? productCategoriesL1.find((c) => c.id === product.category_level1_id)?.name
      : undefined
    const l2name = product.category_level2_id
      ? productCategoriesL2.find((c) => c.id === product.category_level2_id)?.name
      : undefined
    if (l1name && l2name) return `${l1name} · ${l2name}`
    if (l1name) return l1name
    return null
  }

  const renderProductItem = useCallback(
    ({ item: product }: { item: Product }) => {
      const groupedLots = getFilteredLotsByExpiry(product.id)
      const categoryLine = getProductCategoryLine(product)
      const productDotColor = getWorstDisplayColorForEntries(
        groupedLots,
        product,
        colors,
        expiryWarningEnabled,
        lowStockWarningEnabled,
      )
      const isUploading = uploadingProductId === product.id
      const totalSplit = qtySplitByProduct.get(product.id) ?? { warehouse: 0, market: 0, total: 0 }
      const metaLine = categoryLine
        ? tr('Tổng {v} · {categoryLine}', { v: formatSplitQtyLabel(totalSplit.warehouse, totalSplit.market), categoryLine })
        : tr('Tổng {v}', { v: formatSplitQtyLabel(totalSplit.warehouse, totalSplit.market) })
      return (
        <View style={[styles.item, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.itemRow}>
            <TouchableOpacity
              style={styles.thumbnailContainer}
              activeOpacity={0.8}
              disabled={isUploading}
              onPress={() => {
                if (isUploading) return
                if (product.image_url) {
                  setViewingImage({ uri: product.image_url, productId: product.id })
                } else if (canWrite) {
                  showImageOptions(product)
                }
              }}
            >
              {isUploading ? (
                <View style={[styles.thumbnail, styles.thumbnailPlaceholder, { backgroundColor: colors.border }]}>
                  <ActivityIndicator />
                </View>
              ) : product.image_url ? (
                <ProductImage uri={product.image_url} style={styles.thumbnail} />
              ) : (
                <View style={[styles.thumbnail, styles.thumbnailPlaceholder, { backgroundColor: colors.border }]}>
                  <Text style={{ fontSize: 24 }}>📷</Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.itemContent}
              activeOpacity={0.8}
              onPress={() => navigation.navigate('ProductDetail', { productId: product.id })}
            >
              <View style={styles.itemTitleRow}>
                <View style={[styles.titleDot, { backgroundColor: productDotColor }]} />
                <Text
                  style={[
                    styles.itemName,
                    { color: colors.text, opacity: product.is_archived ? 0.55 : 1 },
                  ]}
                >
                  {product.name}
                </Text>
              </View>
              <Text style={[styles.itemMetaLine, { color: colors.sub }]} numberOfLines={2}>
                {metaLine}
              </Text>
              {product.is_archived && (
                <Text style={[styles.archivedTag, { color: colors.sub }]}>{tr('Đã ẩn')}</Text>
              )}
              {showDiscontinued && !!listedById.get(product.id)?.notes?.trim() && (
                <Text style={[styles.itemSub, { color: colors.sub }]} numberOfLines={4}>
                  {tr('Lý do: {v}', { v: listedById.get(product.id)!.notes!.trim() })}
                </Text>
              )}
              {scannedLotId && productsScreenEntries.some((entry) => entry.id === scannedLotId && entry.product_id === product.id) && (
                <Text style={[styles.itemSub, { color: colors.accent }]} numberOfLines={1}>
                  {tr('Kết quả quét barcode theo lô')}
                </Text>
              )}

              {groupedLots.length === 0 ? (
                <Text style={[styles.noLotText, { color: colors.sub }]}>{tr('Chưa có lô hàng')}</Text>
              ) : (
                <View style={styles.lotGroupWrap}>
                  {groupedLots.map((lot, index) => {
                    const lotStatus = getLotCombinedStatus(lot, product, today)
                    const dotColor = getDisplayColor(
                      lotStatus,
                      colors,
                      expiryWarningEnabled,
                      lowStockWarningEnabled,
                      getDisplayColorContextFromEntry(lot, product),
                    )
                    return (
                      <View key={`${product.id}-${lot.expiry_date ?? 'none'}-${index}`} style={styles.lotGroupItem}>
                        <View style={styles.lotRow}>
                          <View style={[styles.lotDot, { backgroundColor: dotColor }]} />
                          <Text style={[styles.lotText, { color: colors.sub }]}>
                            {tr('Hạn: {v} · {quantity_boxes} {v2}', { v: formatExpiryDate(lot.expiry_date), quantity_boxes: lot.quantity_boxes, v2: qtyUnitForLocationType(locationTypeOfEntry(lot, locationById), lot.quantity_boxes) })}
                          </Text>
                        </View>
                      </View>
                    )
                  })}
                </View>
              )}
            </TouchableOpacity>
          </View>
          {showDiscontinued && canWrite ? (
            <TouchableOpacity
              style={[styles.resumeBtn, { backgroundColor: colors.accent, opacity: resumingId === product.id ? 0.6 : 1 }]}
              disabled={resumingId === product.id}
              onPress={() => void handleResume(product.id)}
            >
              <Text style={[styles.resumeBtnText, { color: colors.card }]}>{tr('Nhập lại')}</Text>
            </TouchableOpacity>
          ) : null}
          {canWrite ? (
            <TouchableOpacity
              style={[
                styles.cartBtn,
                {
                  backgroundColor: colors.accent + '26',
                  position: 'absolute',
                  bottom: 8,
                  right: 8,
                },
              ]}
              onPress={() => void handleCartPress(product)}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            >
              <Text style={{ fontSize: 15 }}>🛒</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )
    },
    [
      canWrite,
      colors,
      expiryWarningEnabled,
      lowStockWarningEnabled,
      today,
      uploadingProductId,
      qtySplitByProduct,
      navigation,
      scannedLotId,
      productsScreenEntries,
      locationById,
      productCategoriesL1,
      productCategoriesL2,
      selectedZoneId,
      filterLocationId,
      locationZoneSet,
      modeZoneIds,
      pickingLists,
      createPickingList,
      showDiscontinued,
      listedById,
      resumingId,
      lang,
    ],
  )

  function getWorstStatusForProduct(productId: string): CombinedStatus {
    const entries = productsScreenEntries.filter(
      (entry) => entry.product_id === productId && entryInFilterScope(entry),
    )
    if (entries.length === 0) return 'ok'

    let worstStatus: CombinedStatus = 'ok'
    let worstRank = 99
    for (const entry of entries) {
      const status = getLotCombinedStatus(entry, entry.product)
      const rank = getCombinedStatusRank(status)
      if (rank < worstRank) {
        worstRank = rank
        worstStatus = status
      }
    }
    return worstStatus
  }

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.titleRow}>
        <Text style={[styles.title, { color: colors.text }]}>{tr('📦 Sản phẩm')}</Text>
        {canWrite && (
          <TouchableOpacity
            style={[styles.addBtn, { backgroundColor: colors.accent }]}
            onPress={() => setShowCreateProductModal(true)}
          >
            <Text style={{ color: '#fff', fontSize: 22, lineHeight: 28 }}>+</Text>
          </TouchableOpacity>
        )}
      </View>
      <View style={styles.toggleRow}>
        <TouchableOpacity
          style={[styles.archivedToggle, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => setShowArchived((v) => !v)}
        >
          <Text style={[styles.toggleLabel, { color: colors.sub }]}>
            {showArchived ? tr('✅ Đang xem SP đã ẩn') : tr('⬜ Chỉ sản phẩm đã ẩn')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.archivedToggle, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => setShowOutOfStockOnly((v) => !v)}
        >
          <Text style={[styles.toggleLabel, { color: colors.sub }]}>
            {showOutOfStockOnly ? tr('✅ Đang chỉ hết lô') : tr('⬜ Chỉ hết lô')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.archivedToggle, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => setShowSpecialOnly((v) => !v)}
        >
          <Text style={[styles.toggleLabel, { color: colors.sub }]}>
            {showSpecialOnly ? tr('✅ Đang xem hàng đặc biệt') : tr('⬜ Hàng đặc biệt')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.archivedToggle, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => setShowNoImageOnly((v) => !v)}
        >
          <Text style={[styles.toggleLabel, { color: colors.sub }]}>
            {showNoImageOnly ? tr('✅ Đang xem chưa có ảnh') : tr('⬜ Chưa có ảnh')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.archivedToggle, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => setShowDiscontinued((v) => !v)}
        >
          <Text style={[styles.toggleLabel, { color: colors.sub }]}>
            {showDiscontinued ? tr('✅ Đang xem không nhập nữa') : tr('⬜ Không nhập nữa')}
          </Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={[styles.filterBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
        onPress={() => setFilterModalOpen(true)}
        activeOpacity={0.75}
      >
        <Text style={[styles.filterBtnText, { color: colors.text }]} numberOfLines={1}>
          {filterSummary}
        </Text>
        <Text style={{ color: colors.sub }}>▾</Text>
      </TouchableOpacity>

      <View style={styles.searchWrap}>
        <View style={styles.searchRow}>
          <View style={styles.searchInputWrap}>
            <TextInput
              style={[styles.searchInput, { backgroundColor: colors.card, color: colors.text, borderColor: colors.border }]}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={tr('Tìm sản phẩm theo tên...')}
              placeholderTextColor={colors.sub}
              maxLength={100}
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity style={styles.searchClearInsideBtn} onPress={clearSearch}>
                <Text style={{ color: colors.text }}>✕</Text>
              </TouchableOpacity>
            )}
          </View>
          <TouchableOpacity
            style={[styles.scanBtn, { backgroundColor: colors.accent }]}
            onPress={() => navigation.navigate('BarcodeScanner', { mode: 'search', returnTab: 'Products' })}
          >
            <Text style={styles.scanBtnText}>📷</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Chờ zone IDs (Mode Kho/Siêu thị) hoặc zones của kho đã chọn */}
      {!placeFilterReady || (productsPageLoading && !placeFilterActive && filteredProducts.length === 0) ? (
        <View style={styles.emptyWrap}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : filteredProducts.length === 0 ? (
        <View style={styles.emptyWrap}>
          <Text style={{ color: colors.sub }}>{tr('Không có sản phẩm phù hợp.')}</Text>
        </View>
      ) : (
        <View style={styles.listWrap}>
          <FlatList
            ref={flatListRef}
            data={pagedProducts}
            keyExtractor={(item) => item.id}
            renderItem={renderProductItem}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
          />
          {filteredProducts.length > PAGE_SIZE && (
            <View style={[styles.footer, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <TouchableOpacity
                style={[styles.pageBtn, { opacity: canGoPrev ? 1 : 0.3 }]}
                disabled={!canGoPrev}
                onPress={() => setCurrentPage((p) => Math.max(0, p - 1))}
              >
                <Text style={[styles.pageBtnText, { color: colors.text }]}>←</Text>
              </TouchableOpacity>
              <Text style={[styles.pageLabel, { color: colors.sub }]}>
                {tr('Trang {page} / {totalPages}', { page: currentPage + 1, totalPages })}
              </Text>
              <TouchableOpacity
                style={[styles.pageBtn, { opacity: canGoNext ? 1 : 0.3 }]}
                disabled={!canGoNext}
                onPress={() => setCurrentPage((p) => p + 1)}
              >
                <Text style={[styles.pageBtnText, { color: colors.text }]}>→</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}

      <FilterModal
        visible={filterModalOpen}
        onClose={() => setFilterModalOpen(false)}
        selectedMode={filterMode}
        onChangeMode={setFilterMode}
        locations={filterLocations}
        selectedLocationId={filterLocationId}
        onChangeLocation={setFilterLocationId}
        zones={zonesForFilterLoc}
        selectedZoneId={selectedZoneId}
        onChangeZone={setSelectedZoneId}
        allowAllMode
        onReset={() => {
          setFilterMode('all')
          setFilterLocationId(null)
          setSelectedZoneId(null)
        }}
      />

      <ImageViewerModal
        uri={viewingImage?.uri ?? null}
        onClose={() => setViewingImage(null)}
        onChangeImage={
          canWrite && viewingImage?.productId
            ? () => {
                const product = products.find((p) => p.id === viewingImage?.productId)
                setViewingImage(null)
                if (product) showImageOptions(product)
              }
            : undefined
        }
      />

      <LotPickerModal
        visible={showCartModal}
        product={cartProduct}
        lots={cartLots}
        alreadyAddedIds={
          new Set(
            pickingListItems
              .filter((i) => i.picking_list_id === cartPickingListId)
              .map((i) => i.inventory_entry_id),
          )
        }
        onClose={() => {
          setShowCartModal(false)
          setCartProduct(null)
          setCartLots([])
          setCartPickingListId(null)
        }}
        isSuggestable={(entry) => locationTypeOfEntry(entry, locationById) === 'warehouse'}
        onConfirm={handleCartConfirm}
      />

      <Modal
        visible={showCreateProductModal}
        transparent
        animationType="slide"
        onRequestClose={closeCreateProductModal}
      >
        <Pressable style={styles.createModalOverlay} onPress={closeCreateProductModal}>
          <Pressable
            style={[styles.createModalBox, { backgroundColor: colors.card }]}
            onPress={(e) => e.stopPropagation()}
          >
            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
              <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} bounces={false}>
                <ProductCreateForm onCancel={closeCreateProductModal} onCreated={handleProductCreated} />
              </ScrollView>
            </KeyboardAvoidingView>
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 16 },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 4,
  },
  title: { fontSize: 18, fontWeight: '700', marginBottom: 12 },
  addBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  archivedToggle: {
    flexGrow: 1,
    flexBasis: '45%',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  toggleLabel: { fontSize: 12 },
  resumeBtn: { marginTop: 8, marginRight: 44, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  resumeBtnText: { fontSize: 14, fontWeight: '700' },
  filterBtn: {
    marginHorizontal: 16,
    marginBottom: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  filterBtnText: { fontSize: 14, fontWeight: '600', flex: 1, marginRight: 8 },
  searchWrap: { paddingHorizontal: 16, marginBottom: 8 },
  searchRow: { flexDirection: 'row', alignItems: 'center' },
  searchInputWrap: { flex: 1, position: 'relative' },
  searchInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingLeft: 12,
    paddingRight: 38,
    paddingVertical: 10,
    fontSize: 14,
  },
  searchClearInsideBtn: {
    position: 'absolute',
    right: 8,
    top: 8,
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanBtn: {
    marginLeft: 8,
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanBtnText: { fontSize: 16 },
  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  listWrap: { flex: 1 },
  list: { paddingHorizontal: 16, paddingBottom: 20 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  pageBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  pageBtnText: { fontSize: 20, fontWeight: '700' },
  pageLabel: { fontSize: 13 },
  item: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 10, position: 'relative' },
  itemRow: { flexDirection: 'row', alignItems: 'center' },
  itemContent: { flex: 1, paddingLeft: 10 },
  cartBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbnailContainer: { width: 64, height: 64 },
  thumbnail: { width: 64, height: 64, borderRadius: 8 },
  thumbnailPlaceholder: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  itemTitleRow: { flexDirection: 'row', alignItems: 'flex-start', marginRight: 4, minWidth: 0 },
  itemMetaLine: { fontSize: 12, marginTop: 4 },
  itemName: { fontSize: 15, fontWeight: '700', flex: 1, flexShrink: 1 },
  archivedTag: { fontSize: 11, marginTop: 4, fontStyle: 'italic' },
  itemSub: { fontSize: 12, marginTop: 3 },
  noLotText: { fontSize: 12, marginTop: 8 },
  lotGroupWrap: { marginTop: 8, gap: 6 },
  lotGroupItem: { gap: 2 },
  lotRow: { flexDirection: 'row', alignItems: 'center' },
  lotText: { fontSize: 12, marginLeft: 6, flex: 1 },
  titleDot: { width: 14, height: 14, borderRadius: 7, marginRight: 8, marginTop: 2 },
  lotDot: { width: 8, height: 8, borderRadius: 4 },
  createModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  createModalBox: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    padding: 20,
    paddingBottom: 28,
    maxHeight: '92%',
  },
})