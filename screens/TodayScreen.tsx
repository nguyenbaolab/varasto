import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native'

import DiscountSheet, { type DiscountTarget } from '../components/DiscountSheet'
import FilterModal, { formatFilterSummary, type FilterMode } from '../components/FilterModal'
import ImageViewerModal from '../components/ImageViewerModal'
import DiscountedPanel, { type DiscountCardItem } from '../components/today/DiscountedPanel'
import ExpiryList, {
  type ExpiryFilterState,
  type TodayLot,
  type TodaySection,
} from '../components/today/ExpiryList'
import LowStockList, { type LowStockFilterState } from '../components/today/LowStockList'
import WriteOffSheet, { type WriteOffTarget } from '../components/WriteOffSheet'
import { useTodayKey } from '../lib/useTodayKey'
import { useWriteOffAvailable } from '../lib/useWriteOffAvailable'
import { useCanWrite } from '../stores/authStore'
import { useDiscountSettingsStore } from '../stores/discountSettingsStore'
import { useSnoozeStore } from '../stores/snoozeStore'
import { useThemeStore } from '../stores/themeStore'
import { useWarehouseStore } from '../stores/warehouseStore'
import { useWarningStore } from '../stores/warningStore'
import type { InventoryEntry, OrderList } from '../types'
import { isoExpiryToDisplay, parseDisplayDateToIso } from '../utils/dateUtils'
import { suggestDiscount } from '../utils/discountSuggestion'
import {
  buildExpirySections,
  collectExpiryItems,
  type ExpirySectionKey,
} from '../utils/expiryCountUtils'
import { addDaysISO, isAlertStatus, newerProduct, todayISO } from '../utils/lotStatus'
import { qtyUnitForLocationType } from '../utils/qtyUnitUtils'
import { runExclusive } from '../utils/runExclusive'
import { isSnoozed, lotSignature } from '../utils/snooze'
import { normalizeText } from '../utils/textUtils'
import type { TodayActionId } from '../utils/todayActions'
import {
  buildLowStockCards,
  inScope,
  scopedZoneIds,
  zoneTypes,
  type LowStockCard,
} from '../utils/todayData'
import { tr, useLang } from '../utils/i18n'

const TTL_TODAY = 'todayScreen'
const FOCUS_FETCH_TTL_MS = 30_000

export type Segment = 'expiry' | 'discounted' | 'lowStock'

export type TodayRouteParams = {
  initialTab?: Segment
  showExpiredFilter?: boolean
  showTodayFilter?: boolean
  showWarningFilter?: boolean
  showOutOfStockFilter?: boolean
  showLowStockFilter?: boolean
  filterLocationId?: string | null
  filterZoneId?: string | null
}

const sectionLabels = (): [ExpirySectionKey, string][] => [
  ['expired', tr('Quá hạn')],
  ['today', tr('Hết hạn hôm nay')],
  ['day1', tr('1 ngày tới')],
  ['day2', tr('2 ngày tới')],
  ['day3', tr('3 ngày tới')],
  ['week', tr('Tuần này (4–7 ngày tới)')],
  ['month', tr('Tháng này (còn lại)')],
  ['later', tr('Sắp hết hạn sau tháng này')],
]

/** The first tab: what needs doing today. */
export default function TodayScreen() {
  const lang = useLang()
  const navigation = useNavigation<any>()
  const route = useRoute()
  const params = (route.params as TodayRouteParams | undefined) ?? {}
  const { colors } = useThemeStore()
  const canWrite = useCanWrite()
  const canWriteOff = useWriteOffAvailable()
  const today = useTodayKey()
  const { expiryWarningEnabled, lowStockWarningEnabled } = useWarningStore()
  const levels = useDiscountSettingsStore((s) => s.levels)
  const loadLevels = useDiscountSettingsStore((s) => s.loadLevels)
  const { snoozes, loadSnoozes, snooze, clearSnoozes } = useSnoozeStore()

  const products = useWarehouseStore((s) => s.products)
  const expiryEntries = useWarehouseStore((s) => s.expiryEntries)
  const discountedEntries = useWarehouseStore((s) => s.discountedEntries)
  const lowStockEntries = useWarehouseStore((s) => s.lowStockEntries)
  const allLocations = useWarehouseStore((s) => s.allLocations)
  const allZones = useWarehouseStore((s) => s.allZones)

  const [loading, setLoading] = useState(true)
  const [segment, setSegment] = useState<Segment>('expiry')
  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [filterLocationId, setFilterLocationId] = useState<string | null>(null)
  const [filterZoneId, setFilterZoneId] = useState<string | null>(null)
  const [filterModalOpen, setFilterModalOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [expiryFilters, setExpiryFilters] = useState<ExpiryFilterState>({
    expired: false,
    today: false,
    soon: false,
  })
  const [lowFilters, setLowFilters] = useState<LowStockFilterState>({ out: false, low: false })
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [dateRangeActive, setDateRangeActive] = useState(false)
  const [dateFrom, setDateFrom] = useState(() => todayISO())
  const [dateTo, setDateTo] = useState(() => addDaysISO(todayISO(), 30))
  const [dateFromDraft, setDateFromDraft] = useState(() => isoExpiryToDisplay(todayISO()))
  const [dateToDraft, setDateToDraft] = useState(() => isoExpiryToDisplay(addDaysISO(todayISO(), 30)))
  const [discountTarget, setDiscountTarget] = useState<DiscountTarget | null>(null)
  const [writeOffTarget, setWriteOffTarget] = useState<WriteOffTarget | null>(null)
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null)
  const [listChoice, setListChoice] = useState<{ card: LowStockCard; lists: OrderList[] } | null>(null)
  /** Products being added to the purchase list; their button stays locked meanwhile. */
  const addingRef = useRef(new Set<string>())
  const [addingIds, setAddingIds] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    void loadLevels()
    void loadSnoozes()
  }, [loadLevels, loadSnoozes])

  useFocusEffect(
    useCallback(() => {
      const store = useWarehouseStore.getState()
      if (!store.shouldRefetch(TTL_TODAY, FOCUS_FETCH_TTL_MS)) {
        setLoading(false)
        return
      }
      void (async () => {
        const results = await Promise.all([
          store.ensureProducts(),
          store.fetchPlaces(),
          store.fetchExpiryEntries(),
          store.fetchDiscountedEntries(),
          store.fetchLowStockEntries(),
        ])
        if (results.every((r) => !r.error)) store.markFetched(TTL_TODAY)
        setLoading(false)
      })()
    }, []),
  )

  // A new day: move the untouched date range along with it.
  useEffect(() => {
    if (dateRangeActive) return
    const to = addDaysISO(today, 30)
    setDateFrom(today)
    setDateTo(to)
    setDateFromDraft(isoExpiryToDisplay(today))
    setDateToDraft(isoExpiryToDisplay(to))
  }, [today])

  // Dashboard cards open this screen with a segment and filters chosen.
  useEffect(() => {
    if (params.initialTab) setSegment(params.initialTab)
    if (params.showExpiredFilter) setExpiryFilters((f) => ({ ...f, expired: true }))
    if (params.showTodayFilter) setExpiryFilters((f) => ({ ...f, today: true }))
    if (params.showWarningFilter) setExpiryFilters((f) => ({ ...f, soon: true }))
    if (params.showOutOfStockFilter) setLowFilters((f) => ({ ...f, out: true }))
    if (params.showLowStockFilter) setLowFilters((f) => ({ ...f, low: true }))
    if (params.filterLocationId !== undefined) setFilterLocationId(params.filterLocationId)
    if (params.filterZoneId !== undefined) setFilterZoneId(params.filterZoneId)
  }, [route.params])

  const filter = { mode: filterMode, locationId: filterLocationId, zoneId: filterZoneId }
  const scope = useMemo(
    () => scopedZoneIds(filter, allLocations, allZones),
    [filterMode, filterLocationId, filterZoneId, allLocations, allZones],
  )
  const filterLocations = useMemo(
    () => (filterMode === 'all' ? allLocations : allLocations.filter((l) => l.type === filterMode)),
    [allLocations, filterMode],
  )
  const filterZones = useMemo(
    () => (filterLocationId ? allZones.filter((z) => z.location_id === filterLocationId) : []),
    [allZones, filterLocationId],
  )
  const filterSummary = formatFilterSummary({ ...filter, locations: filterLocations, zones: filterZones })
  const hasFilter = filterMode !== 'all' || !!filterLocationId || !!filterZoneId

  const typeByZone = useMemo(() => zoneTypes(allLocations, allZones), [allLocations, allZones])
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const query = normalizeText(searchQuery.trim())
  const matches = (name: string) => !query || normalizeText(name).includes(query)

  // ── Expiry ──
  const lots = useMemo<TodayLot[]>(() => {
    if (!expiryWarningEnabled) return []
    const entryById = new Map(expiryEntries.map((e) => [e.id, e]))
    const items = collectExpiryItems(inScope(expiryEntries, scope), products, allLocations, allZones, today)
    const totals = new Map<string, { warehouse: number; market: number }>()
    for (const item of items) {
      const total = totals.get(item.productId) ?? { warehouse: 0, market: 0 }
      total[item.locationType] += item.quantityBoxes
      totals.set(item.productId, total)
    }
    return items
      .filter((item) => matches(item.productName))
      .map((item) => {
        const entry = entryById.get(item.entryId)!
        return {
          ...item,
          entry,
          suggestion: suggestDiscount({
            lot: entry,
            product: { warning_days: item.warningDays },
            locationType: item.locationType,
            levels,
            today,
          }),
          signature: lotSignature(entry, item.status),
          warehouseTotal: totals.get(item.productId)!.warehouse,
          marketTotal: totals.get(item.productId)!.market,
        }
      })
  }, [expiryEntries, scope, products, allLocations, allZones, today, levels, query, expiryWarningEnabled])

  const expiryCounts = useMemo(() => {
    const counts = { expired: 0, today: 0, soon: 0 }
    for (const lot of lots) if (isAlertStatus(lot.status)) counts[lot.status] += 1
    return counts
  }, [lots])

  const { sections, hiddenCount } = useMemo(() => {
    const wanted = Object.entries(expiryFilters)
      .filter(([, on]) => on)
      .map(([key]) => key)
    const listed = dateRangeActive
      ? lots.filter((lot) => lot.expiryDate >= dateFrom && lot.expiryDate <= dateTo)
      : wanted.length > 0
        ? lots.filter((lot) => wanted.includes(lot.status))
        : lots
    const visible = listed.filter((lot) => !isSnoozed(snoozes, lot.entryId, lot.signature, today))
    const hidden = listed.length - visible.length

    let grouped: [string, string, TodayLot[]][]
    if (dateRangeActive) {
      grouped = [['range', tr('Trong khoảng ngày'), visible]]
    } else {
      const bySection = buildExpirySections(visible, today)
      grouped = sectionLabels().map(([key, label]) => [key, label, bySection[key] as TodayLot[]])
    }
    const result: TodaySection[] = grouped
      .filter(([, , sectionLots]) => sectionLots.length > 0)
      .map(([key, label, sectionLots]) => ({ key, label, lots: sectionLots, collapsed: !!collapsed[key] }))
    return { sections: result, hiddenCount: hidden }
  }, [lots, expiryFilters, dateRangeActive, dateFrom, dateTo, snoozes, today, collapsed, lang])

  // ── Discounted ──
  const discountedItems = useMemo(() => {
    const items: DiscountCardItem[] = []
    for (const entry of inScope(discountedEntries, scope)) {
      if (entry.is_price_reduced !== true || !(entry.quantity_boxes > 0)) continue
      const product = newerProduct(productById.get(entry.product_id), entry.product)
      if (!product || product.is_archived || !matches(product.name)) continue
      items.push({ entry, product })
    }
    return items.sort(
      (a, b) =>
        (a.entry.expiry_date ?? '9999').localeCompare(b.entry.expiry_date ?? '9999') ||
        a.product.name.localeCompare(b.product.name),
    )
  }, [discountedEntries, scope, productById, query])

  const suggestionFor = useCallback(
    (entry: InventoryEntry) =>
      suggestDiscount({
        lot: entry,
        product: newerProduct(productById.get(entry.product_id), entry.product),
        locationType: typeByZone.get(entry.zone_id),
        levels,
        today,
      }),
    [productById, typeByZone, levels, today],
  )
  const deeperPercent = useCallback(
    (entry: InventoryEntry) => {
      if (!expiryWarningEnabled) return null
      const suggestion = suggestionFor(entry)
      return suggestion?.kind === 'deepen' ? suggestion.percent : null
    },
    [suggestionFor, expiryWarningEnabled],
  )

  // ── Low stock ──
  const lowCards = useMemo(
    () =>
      lowStockWarningEnabled
        ? buildLowStockCards(inScope(lowStockEntries, scope), products, typeByZone).filter((card) =>
            matches(card.productName),
          )
        : [],
    [lowStockEntries, scope, products, typeByZone, query, lowStockWarningEnabled],
  )
  const lowCounts = useMemo(
    () => ({
      out: lowCards.filter((c) => c.totalBoxes === 0).length,
      low: lowCards.filter((c) => c.totalBoxes > 0).length,
    }),
    [lowCards],
  )
  const lowFiltered = useMemo(() => {
    if (lowFilters.out === lowFilters.low) return lowCards
    return lowCards.filter((c) => (lowFilters.out ? c.totalBoxes === 0 : c.totalBoxes > 0))
  }, [lowCards, lowFilters])

  // ── Actions ──
  const openProduct = useCallback(
    (productId: string) => navigation.navigate('ProductDetail', { productId }),
    [navigation],
  )

  function openDiscount(
    entry: InventoryEntry,
    productName: string,
    suggestion: DiscountTarget['suggestion'],
  ) {
    const zone = allZones.find((z) => z.id === entry.zone_id)
    const unit = qtyUnitForLocationType(typeByZone.get(entry.zone_id) ?? 'warehouse', entry.quantity_boxes)
    const expiry = entry.expiry_date ? tr(' · Hạn {v}', { v: isoExpiryToDisplay(entry.expiry_date) }) : ''
    setDiscountTarget({
      lotId: entry.id,
      productName,
      detail: `${zone?.name ?? '—'} · ${entry.quantity_boxes} ${unit}${expiry}`,
      lot: entry,
      suggestion,
    })
  }

  function handleLotAction(action: TodayActionId, lot: TodayLot) {
    if (action === 'ok') {
      void snooze(lot.entryId, lot.signature, today)
    } else if (action === 'writeOff') {
      const unit = qtyUnitForLocationType(lot.locationType)
      setWriteOffTarget({
        lotId: lot.entryId,
        productName: lot.productName,
        detail: tr('{locationName} · {zoneName} · Tầng {tier} · Hạn {v}', { locationName: lot.locationName, zoneName: lot.zoneName, tier: lot.tier, v: isoExpiryToDisplay(lot.expiryDate) }),
        unit,
        zoneId: lot.entry.zone_id,
        quantity: lot.entry.quantity_boxes,
        reason: lot.status === 'expired' ? 'expired' : null,
      })
    } else if (action === 'discount') {
      openDiscount(lot.entry, lot.productName, lot.suggestion)
    } else {
      navigation.navigate('ZonePicker', {
        entryId: lot.entryId,
        sourceZoneId: lot.entry.zone_id,
        sourceTier: lot.tier,
        locationId: allZones.find((z) => z.id === lot.entry.zone_id)?.location_id,
        toMarket: true,
      })
    }
  }

  async function addToList(list: { id: string; title: string }, card: LowStockCard) {
    setListChoice(null)
    const result = await useWarehouseStore
      .getState()
      .addProductToOrderList(list.id, card.productId, card.productName)
    if (result === 'added') {
      Alert.alert(tr('Đã thêm'), tr('«{productName}» (1 thùng) đã vào «{title}». Sửa số lượng ở Lấy hàng → Đặt hàng.', { productName: card.productName, title: list.title }))
    } else if (result === 'exists') {
      Alert.alert(tr('Đã có sẵn'), tr('«{productName}» đã có trong «{title}».', { productName: card.productName, title: list.title }))
    } else {
      Alert.alert(tr('Lỗi'), tr('Không thêm được vào danh sách nhập. Thử lại.'))
    }
  }

  /** Uses the draft purchase list; asks which when there are several, makes one when there is none. */
  async function addToPurchaseList(card: LowStockCard) {
    const lists = await useWarehouseStore.getState().openDraftOrderLists()
    if (!lists) {
      Alert.alert(tr('Lỗi'), tr('Không mở được danh sách nhập. Thử lại.'))
      return
    }
    if (lists.length > 1) {
      setListChoice({ card, lists })
      return
    }
    await addToList(lists[0], card)
  }

  /** One add at a time per product; a tap while it runs does nothing. */
  function addOnce(productId: string, task: () => Promise<void>) {
    void runExclusive(addingRef.current, productId, task, setAddingIds).catch(() => {
      Alert.alert(tr('Lỗi'), tr('Không thêm được vào danh sách nhập. Thử lại.'))
    })
  }

  function discontinue(productId: string) {
    void useWarehouseStore.getState().toggleDiscontinued(productId)
  }

  function commitDates(): { from: string; to: string } | null {
    const from = parseDisplayDateToIso(dateFromDraft)
    const to = parseDisplayDateToIso(dateToDraft)
    setDateFromDraft(isoExpiryToDisplay(from ?? dateFrom))
    setDateToDraft(isoExpiryToDisplay(to ?? dateTo))
    if (from) setDateFrom(from)
    if (to) setDateTo(to)
    return from && to ? { from, to } : null
  }

  function toggleDateRange() {
    if (dateRangeActive) setDateRangeActive(false)
    else if (commitDates()) setDateRangeActive(true)
    else Alert.alert(tr('Ngày không hợp lệ'), tr('Vui lòng nhập Từ và Đến theo định dạng DD/MM/YYYY.'))
  }

  /** A lot's own code first, then the product's codes. */
  async function handleBarcodeScan(barcode: string) {
    const code = barcode.trim().toLowerCase()
    if (!code) return
    const store = useWarehouseStore.getState()
    const entry = inScope([...store.expiryEntries, ...store.discountedEntries, ...store.inventoryEntries], scope)
      .find((e) => e.barcode?.trim().toLowerCase() === code)
    const name = entry
      ? entry.product?.name ?? productById.get(entry.product_id)?.name
      : (await store.lookupProductByBarcode(code))?.product?.name
    if (name) setSearchQuery(name)
    else Alert.alert(tr('Không tìm thấy'), tr('Không có lô nào với mã vạch này trong phạm vi kho đang lọc.'))
  }

  const emptyText = (enabled: boolean, off: string, none: string) =>
    query ? tr('Không có sản phẩm phù hợp.') : enabled ? none : off

  const segments: { key: Segment; label: string; count: number }[] = [
    { key: 'expiry', label: tr('Hạn sử dụng'), count: expiryCounts.expired + expiryCounts.today + expiryCounts.soon },
    { key: 'discounted', label: tr('Đang giảm giá'), count: discountedItems.length },
    { key: 'lowStock', label: tr('Sắp hết hàng'), count: lowCards.length },
  ]

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.header}>
        {navigation.canGoBack() && route.name !== 'TodayMain' ? (
          <TouchableOpacity style={[styles.backBtn, { backgroundColor: colors.card }]} onPress={() => navigation.goBack()}>
            <Text style={{ color: colors.sub }}>←</Text>
          </TouchableOpacity>
        ) : null}
        <Text style={[styles.title, { color: colors.text }]}>{tr('Hôm nay')}</Text>
        <TouchableOpacity
          style={[styles.filterBtn, { backgroundColor: colors.card, borderColor: hasFilter ? colors.accent : colors.border }]}
          onPress={() => setFilterModalOpen(true)}
        >
          <Text style={[styles.filterText, { color: colors.text }]} numberOfLines={1}>
            {filterSummary} ▾
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.searchRow}>
        <View style={styles.searchWrap}>
          <TextInput
            style={[styles.search, { backgroundColor: colors.card, color: colors.text, borderColor: colors.border }]}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={tr('Tìm sản phẩm theo tên...')}
            placeholderTextColor={colors.sub}
            maxLength={100}
          />
          {searchQuery.length > 0 ? (
            <TouchableOpacity style={styles.clear} onPress={() => setSearchQuery('')}>
              <Text style={{ color: colors.text }}>✕</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        <TouchableOpacity
          style={[styles.scanBtn, { backgroundColor: colors.accent }]}
          accessibilityLabel={tr('Quét mã vạch')}
          onPress={() =>
            navigation.navigate('BarcodeScanner', {
              mode: 'search',
              onScanFillBarcode: (code: string) => void handleBarcodeScan(code),
            })
          }
        >
          <Text style={styles.scanText}>📷</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.segments}>
        {segments.map(({ key, label, count }) => {
          const active = segment === key
          return (
            <TouchableOpacity
              key={key}
              style={[
                styles.segment,
                { backgroundColor: active ? colors.accent : colors.card, borderColor: active ? colors.accent : colors.border },
              ]}
              onPress={() => setSegment(key)}
            >
              <Text style={[styles.segmentText, { color: active ? '#FFFFFF' : colors.sub }]}>{label}</Text>
              <Text style={[styles.segmentCount, { color: active ? '#FFFFFF' : colors.text }]}>{count}</Text>
            </TouchableOpacity>
          )
        })}
      </View>

      <View style={styles.list}>
        {loading && expiryEntries.length === 0 ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={colors.accent} />
        ) : segment === 'expiry' ? (
          <ExpiryList
            sections={sections}
            counts={expiryCounts}
            filters={expiryFilters}
            onToggleFilter={(key) => setExpiryFilters((f) => ({ ...f, [key]: !f[key] }))}
            dateFromDraft={dateFromDraft}
            dateToDraft={dateToDraft}
            dateRangeActive={dateRangeActive}
            onChangeDateFrom={setDateFromDraft}
            onChangeDateTo={setDateToDraft}
            onCommitDates={commitDates}
            onToggleDateRange={toggleDateRange}
            hiddenCount={hiddenCount}
            onShowHidden={() => void clearSnoozes()}
            emptyText={emptyText(
              expiryWarningEnabled,
              tr('Cảnh báo hết hạn đã tắt. Bật lại trong Cài đặt.'),
              tr('Không có sản phẩm sắp hết hạn / hết hạn.'),
            )}
            canWrite={canWrite}
            canWriteOff={canWriteOff}
            onToggleSection={(key) => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
            onOpenProduct={openProduct}
            onZoom={setZoomImageUrl}
            onAction={handleLotAction}
          />
        ) : segment === 'discounted' ? (
          <DiscountedPanel
            items={discountedItems}
            filterLabel={hasFilter ? filterSummary : null}
            emptyText={query ? tr('Không có sản phẩm phù hợp.') : tr('Không có hàng giảm giá nào.')}
            canWrite={canWrite}
            deeperPercent={deeperPercent}
            onEdit={({ entry, product }) => openDiscount(entry, product.name, suggestionFor(entry))}
            onOpenProduct={openProduct}
            onZoom={setZoomImageUrl}
          />
        ) : (
          <LowStockList
            cards={lowFiltered}
            counts={lowCounts}
            filters={lowFilters}
            onToggleFilter={(key) => setLowFilters((f) => ({ ...f, [key]: !f[key] }))}
            emptyText={emptyText(
              lowStockWarningEnabled,
              tr('Cảnh báo hết hàng đã tắt. Bật lại trong Cài đặt.'),
              tr('Không có sản phẩm sắp hết hàng.'),
            )}
            canWrite={canWrite}
            onOpenProduct={openProduct}
            onAddToPurchaseList={(card) => addOnce(card.productId, () => addToPurchaseList(card))}
            addingIds={addingIds}
            onDiscontinue={discontinue}
          />
        )}
      </View>

      <FilterModal
        visible={filterModalOpen}
        onClose={() => setFilterModalOpen(false)}
        selectedMode={filterMode}
        onChangeMode={(mode) => {
          setFilterMode(mode)
          setFilterLocationId(null)
          setFilterZoneId(null)
        }}
        locations={filterLocations}
        selectedLocationId={filterLocationId}
        onChangeLocation={(id) => {
          setFilterLocationId(id)
          setFilterZoneId(null)
        }}
        zones={filterZones}
        selectedZoneId={filterZoneId}
        onChangeZone={setFilterZoneId}
        onReset={() => {
          setFilterMode('all')
          setFilterLocationId(null)
          setFilterZoneId(null)
        }}
      />

      <Modal visible={!!listChoice} transparent animationType="fade" onRequestClose={() => setListChoice(null)}>
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={() => setListChoice(null)}>
          <View style={[styles.choice, { backgroundColor: colors.card }]}>
            <Text style={[styles.choiceTitle, { color: colors.text }]}>{tr('Thêm vào danh sách nào?')}</Text>
            {listChoice?.lists.map((list) => (
              <TouchableOpacity
                key={list.id}
                style={[styles.choiceRow, { borderColor: colors.border }]}
                onPress={() => addOnce(listChoice.card.productId, () => addToList(list, listChoice.card))}
              >
                <Text style={{ color: colors.text }}>{list.title}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      <DiscountSheet target={discountTarget} onClose={() => setDiscountTarget(null)} />
      <WriteOffSheet
        target={writeOffTarget}
        onClose={() => setWriteOffTarget(null)}
        onChanged={() => {
          const store = useWarehouseStore.getState()
          void store.fetchExpiryEntries()
          void store.fetchLowStockEntries()
        }}
      />
      <ImageViewerModal uri={zoomImageUrl} onClose={() => setZoomImageUrl(null)} />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'android' ? 16 : 8,
    paddingBottom: 8,
  },
  backBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  title: { fontSize: 20, fontWeight: '700', flex: 1 },
  filterBtn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, maxWidth: '60%' },
  filterText: { fontSize: 13 },
  searchRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 8 },
  searchWrap: { flex: 1, position: 'relative' },
  search: { borderWidth: 1, borderRadius: 10, paddingLeft: 12, paddingRight: 38, paddingVertical: 9, fontSize: 14 },
  clear: { position: 'absolute', right: 8, top: 8, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  scanBtn: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  scanText: { fontSize: 16 },
  segments: { flexDirection: 'row', gap: 6, paddingHorizontal: 16, marginBottom: 8 },
  segment: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 7, alignItems: 'center' },
  segmentText: { fontSize: 12, fontWeight: '600' },
  segmentCount: { fontSize: 15, fontWeight: '700' },
  list: { flex: 1 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', alignItems: 'center' },
  choice: { width: 300, borderRadius: 14, padding: 16, gap: 8 },
  choiceTitle: { fontSize: 16, fontWeight: '700' },
  choiceRow: { borderWidth: 1, borderRadius: 8, padding: 12 },
})
