import { useEffect, useMemo, useRef, useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native'
import { useWarehouseStore } from '../stores/warehouseStore'
import { useCanWrite, useIsReadOnly } from '../stores/authStore'
import { useThemeStore } from '../stores/themeStore'
import { useWarningStore } from '../stores/warningStore'
import { formatExpiryDate, getCombinedStatusRank, InventoryEntry, Zone } from '../types'
import {
  getDisplayColor,
  getDisplayColorContextFromEntry,
  getLotCombinedStatus,
  stockedOrAll,
} from '../utils/statusUtils'
import { normalizeText } from '../utils/textUtils'
import { LotEditFields, useLotEditor } from './LotEditor'
import { tr, useLang } from '../utils/i18n'

type ZoneDetailSheetProps = {
  visible: boolean
  zone: Zone | null
  onClose: () => void
  /** Gọi trước mutation (MapScreen C1 — bỏ qua Realtime self-refresh) */
  onBeforeMutation?: () => void
  navigation: any
  scannedLotBarcode?: string
  scannedLotId?: string
  scannedLotBarcodeAt?: number
  scrollToProductId?: string | null
}

const GROUP_SCROLL_ESTIMATE_HEIGHT = 140

// Chuyển HEX sang RGBA để làm lớp phủ trong suốt theo theme
function hexToRgba(hex: string, alpha: number): string {
  const normalized = hex.replace('#', '')
  if (normalized.length !== 6) return `rgba(0,0,0,${alpha})`
  const r = parseInt(normalized.slice(0, 2), 16)
  const g = parseInt(normalized.slice(2, 4), 16)
  const b = parseInt(normalized.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

export default function ZoneDetailSheet({
  visible,
  zone,
  onClose,
  onBeforeMutation,
  navigation,
  scannedLotBarcode,
  scannedLotId,
  scannedLotBarcodeAt,
  scrollToProductId,
}: ZoneDetailSheetProps) {
  const lang = useLang()
  const { colors } = useThemeStore()
  const { expiryWarningEnabled, lowStockWarningEnabled } = useWarningStore()
  const canWrite = useCanWrite()
  const isReadOnly = useIsReadOnly()
  const insets = useSafeAreaInsets()
  const isFocused = useIsFocused()
  const {
    appMode,
    selectedLocationId,
    fetchInventoryByZone,
    deleteInventoryEntry,
    updateProductName,
    getQtyUnit,
  } = useWarehouseStore()
  const qtyUnit = getQtyUnit()

  const [entries, setEntries] = useState<InventoryEntry[]>([])
  const [selectedTier, setSelectedTier] = useState(1)
  const [isLoading, setIsLoading] = useState(false)
  const [tierSearchQueries, setTierSearchQueries] = useState<Record<number, string>>({})
  const [editingProductId, setEditingProductId] = useState<string | null>(null)
  const [productNameInput, setProductNameInput] = useState('')
  const [originalProductName, setOriginalProductName] = useState('')
  const [highlightedProductId, setHighlightedProductId] = useState<string | null>(null)
  const productListScrollRef = useRef<ScrollView>(null)
  const pendingScrollProductIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!visible || !zone) return

    // Mở sheet thủ công → reset tầng 1; mở từ search (scrollToProductId) → giữ để effect scroll chọn đúng tầng
    if (!scrollToProductId) {
      setSelectedTier(1)
      pendingScrollProductIdRef.current = null
    }
    setHighlightedProductId(null)
  }, [visible, zone?.id, scrollToProductId])

  useEffect(() => {
    if (!visible) {
      setHighlightedProductId(null)
      pendingScrollProductIdRef.current = null
      return
    }
    if (scrollToProductId) {
      pendingScrollProductIdRef.current = scrollToProductId
    }
  }, [visible, scrollToProductId])

  useEffect(() => {
    if (!visible || !zone) return

    let isMounted = true
    const zoneId = zone.id

    async function loadInventory() {
      setIsLoading(true)
      const data = await fetchInventoryByZone(zoneId)
      if (isMounted) {
        setEntries(data)
        setIsLoading(false)
      }
    }
    loadInventory()

    return () => {
      isMounted = false
    }
  }, [fetchInventoryByZone, visible, zone?.id])

  // F8: sau goBack từ ZonePicker, MapMain focus lại → reload sheet (cùng zone.id)
  useEffect(() => {
    if (!visible || !zone || !isFocused) return
    let cancelled = false
    void (async () => {
      const data = await fetchInventoryByZone(zone.id)
      if (!cancelled) setEntries(data)
    })()
    return () => {
      cancelled = true
    }
  }, [isFocused, visible, zone?.id, fetchInventoryByZone])

  async function reloadCurrentZoneInventory() {
    if (!zone) return
    const data = await fetchInventoryByZone(zone.id)
    setEntries(data)
  }

  const tierCount = zone?.tier_count ?? 1
  const tiers = Array.from({ length: Math.max(tierCount, 1) }, (_, index) => index + 1)

  // F3: ẩn lô SP is_archived — filter sớm trước group/search/render
  const currentTierEntries = useMemo(
    () =>
      entries.filter(
        (entry) => entry.tier === selectedTier && !entry.product?.is_archived,
      ),
    [entries, selectedTier],
  )

  const groupedProducts = useMemo(() => {
    const map = new Map<string, { productId: string; productName: string; totalBoxes: number; lots: InventoryEntry[] }>()

    for (const entry of currentTierEntries) {
      const productId = entry.product_id
      const current = map.get(productId)
      if (current) {
        current.totalBoxes += entry.quantity_boxes
        current.lots.push(entry)
      } else {
        map.set(productId, {
          productId,
          productName: entry.product?.name ?? tr('Sản phẩm không xác định'),
          totalBoxes: entry.quantity_boxes,
          lots: [entry],
        })
      }
    }

    // Sắp xếp lot theo hạn gần nhất trước để hiển thị và lấy "lô xấu nhất"
    const groups = Array.from(map.values()).map((group) => {
      const sortedLots = [...group.lots].sort((a, b) => {
        const aTime = a.expiry_date ? new Date(`${a.expiry_date}T00:00:00`).getTime() : Number.POSITIVE_INFINITY
        const bTime = b.expiry_date ? new Date(`${b.expiry_date}T00:00:00`).getTime() : Number.POSITIVE_INFINITY
        return aTime - bTime
      })
      return { ...group, lots: sortedLots }
    })

    return groups.sort((a, b) => a.productName.localeCompare(b.productName))
  }, [currentTierEntries, lang])

  const currentSearchQuery = normalizeText((tierSearchQueries[selectedTier] ?? '').trim())
  const filteredGroupedProducts = useMemo(() => {
    if (!currentSearchQuery) return groupedProducts
    return groupedProducts.filter((group) => normalizeText(group.productName).includes(currentSearchQuery))
  }, [groupedProducts, currentSearchQuery])

  const editor = useLotEditor({
    onSaved: () => reloadCurrentZoneInventory(),
    onReview: () => void reloadCurrentZoneInventory(),
  })

  function handlePressLot(entry: InventoryEntry) {
    if (isReadOnly) return
    // Tap lô để mở/đóng inline form chỉnh sửa
    if (editor.draft?.lotId === entry.id) editor.close()
    else editor.open(entry)
  }

  function handleDeleteLot(entry: InventoryEntry) {
    if (isReadOnly) return
    // KI-058: chỉ cho xóa khi hết hàng
    if (entry.quantity_boxes > 0) return
    Alert.alert(tr('Xóa lô hàng'), tr('Xóa lô hàng này?'), [
      { text: tr('Huỷ'), style: 'cancel' },
      {
        text: tr('Xóa'),
        style: 'destructive',
        onPress: async () => {
          await deleteInventoryEntry(entry.id)
          if (editor.draft?.lotId === entry.id) editor.close()
          await reloadCurrentZoneInventory()
        },
      },
    ])
  }

  function openMoveLot(entry: InventoryEntry) {
    if (isReadOnly) return
    const locationId = selectedLocationId ?? zone?.location_id
    if (!locationId) {
      Alert.alert(tr('Thiếu thông tin'), tr('Không xác định được kho hiện tại.'))
      return
    }
    // F8: map fullscreen chọn zone đích
    navigation.navigate('ZonePicker', {
      entryId: entry.id,
      sourceZoneId: entry.zone_id,
      sourceTier: entry.tier,
      locationId,
      markOwnMutation: onBeforeMutation,
    })
  }

  async function handleSaveProductName(productId: string) {
    if (isReadOnly) return
    if (editingProductId !== productId) return
    const trimmed = productNameInput.trim()
    if (!trimmed) {
      setEditingProductId(null)
      return
    }
    await updateProductName(productId, trimmed)
    setEditingProductId(null)
    await reloadCurrentZoneInventory()
  }

  function startEditProductName(productId: string, productName: string) {
    setEditingProductId(productId)
    setProductNameInput(productName)
    setOriginalProductName(productName)
  }

  function cancelEditProductName() {
    setProductNameInput(originalProductName)
    setEditingProductId(null)
  }

  function handleProductNameEditButtonPress(productId: string, productName: string) {
    if (isReadOnly) return
    const isEditingThis = editingProductId === productId
    if (!isEditingThis) {
      startEditProductName(productId, productName)
      return
    }
    if (productNameInput !== originalProductName) {
      void handleSaveProductName(productId)
    } else {
      cancelEditProductName()
    }
  }

  useEffect(() => {
    if (!visible || !scannedLotBarcodeAt || !scannedLotId || isReadOnly) return
    const target = entries.find((entry) => entry.id === scannedLotId)
    if (!target) return
    editor.open(target, scannedLotBarcode ?? '')
    navigation.setParams({
      scannedZoneLotBarcode: undefined,
      scannedZoneLotId: undefined,
      scannedZoneLotBarcodeAt: undefined,
    })
  }, [visible, scannedLotBarcodeAt, scannedLotId, scannedLotBarcode, entries, navigation, isReadOnly])

  useEffect(() => {
    if (!visible || isLoading || !pendingScrollProductIdRef.current) return

    const productId = pendingScrollProductIdRef.current
    const targetEntry = entries.find((e) => e.product_id === productId)
    if (targetEntry && targetEntry.tier !== selectedTier) {
      setSelectedTier(targetEntry.tier)
      return
    }

    const index = filteredGroupedProducts.findIndex((g) => g.productId === productId)
    if (index < 0) return

    pendingScrollProductIdRef.current = null
    const scrollY = index * GROUP_SCROLL_ESTIMATE_HEIGHT
    requestAnimationFrame(() => {
      productListScrollRef.current?.scrollTo({ y: scrollY, animated: true })
      setHighlightedProductId(productId)
    })
  }, [visible, isLoading, entries, selectedTier, filteredGroupedProducts])

  useEffect(() => {
    if (!highlightedProductId) return
    const timer = setTimeout(() => setHighlightedProductId(null), 1000)
    return () => clearTimeout(timer)
  }, [highlightedProductId])

  function handlePressAddInventory() {
    if (isReadOnly) return
    if (!zone) return
    onClose()
    // Đóng sheet trước rồi mới navigate để tránh giật transition
    setTimeout(() => {
      navigation.navigate('AddInventory', {
        zoneId: zone.id,
        zoneName: zone.name,
        zoneColor: zone.color,
        tier: selectedTier,
      })
    }, 120)
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: hexToRgba(colors.bg, 0.5) }]}>
        <TouchableWithoutFeedback onPress={onClose}>
          <View style={styles.backdropArea} />
        </TouchableWithoutFeedback>

        <KeyboardAvoidingView
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              paddingBottom: Math.max(insets.bottom + 8, 24),
            },
          ]}
          behavior="padding"
        >
          <View style={[styles.zoneColorBar, { backgroundColor: zone?.color ?? colors.accent }]} />

          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
              {zone?.name ?? 'Zone'}
            </Text>
            <TouchableOpacity style={[styles.closeBtn, { backgroundColor: colors.bg }]} onPress={onClose}>
              <Text style={[styles.closeBtnText, { color: colors.sub }]}>{tr('Đóng')}</Text>
            </TouchableOpacity>
          </View>

          {tierCount > 1 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabsRow}>
              {tiers.map((tier) => {
                const isActive = tier === selectedTier
                return (
                  <TouchableOpacity
                    key={tier}
                    style={[
                      styles.tabBtn,
                      {
                        backgroundColor: isActive ? colors.accent : colors.bg,
                        borderColor: isActive ? colors.accent : colors.border,
                      },
                    ]}
                    onPress={() => setSelectedTier(tier)}
                  >
                    <Text style={[styles.tabText, { color: isActive ? colors.card : colors.sub }]}>
                      {tr('Tầng {tier}', { tier })}
                    </Text>
                  </TouchableOpacity>
                )
              })}
            </ScrollView>
          )}

          <View style={styles.searchWrap}>
            <TextInput
              style={[styles.searchInput, { backgroundColor: colors.bg, color: colors.text, borderColor: colors.border }]}
              value={tierSearchQueries[selectedTier] ?? ''}
              onChangeText={(text) => setTierSearchQueries((prev) => ({ ...prev, [selectedTier]: text }))}
              placeholder={tr('Tìm sản phẩm trong tầng...')}
              placeholderTextColor={colors.sub}
              maxLength={100}
            />
          </View>

          <View style={styles.content}>
            {isLoading ? (
              <ActivityIndicator color={colors.accent} style={styles.loading} />
            ) : currentTierEntries.length === 0 ? (
              <View style={styles.emptyWrap}>
                <Text style={[styles.emptyText, { color: colors.sub }]}>{tr('Chưa có hàng trong zone này')}</Text>
                {canWrite ? (
                  <TouchableOpacity
                    style={[styles.emptyAddBtn, { backgroundColor: colors.accent }]}
                    onPress={handlePressAddInventory}
                  >
                    <Text style={[styles.emptyAddBtnText, { color: colors.card }]}>{tr('Thêm hàng')}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : (
              <ScrollView
                ref={productListScrollRef}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
                {filteredGroupedProducts.length === 0 ? (
                  <View style={styles.emptyWrap}>
                    <Text style={[styles.emptyText, { color: colors.sub }]}>{tr('Không tìm thấy sản phẩm phù hợp')}</Text>
                  </View>
                ) : filteredGroupedProducts.map((group) => {
                  const worstLot = [...stockedOrAll(group.lots)].sort(
                    (a, b) =>
                      getCombinedStatusRank(getLotCombinedStatus(a, a.product)) -
                      getCombinedStatusRank(getLotCombinedStatus(b, b.product)),
                  )[0]
                  const worstStatus = worstLot ? getLotCombinedStatus(worstLot, worstLot.product) : 'ok'
                  const worstColor = getDisplayColor(
                    worstStatus,
                    colors,
                    expiryWarningEnabled,
                    lowStockWarningEnabled,
                    worstLot
                      ? getDisplayColorContextFromEntry(worstLot, worstLot.product)
                      : undefined,
                  )

                  const isEditingProductName = editingProductId === group.productId
                  const productNameHasChanges =
                    isEditingProductName && productNameInput !== originalProductName
                  const productNameEditIcon = !isEditingProductName
                    ? '✏️'
                    : productNameHasChanges
                      ? '✓'
                      : '✕'

                  const isHighlighted = highlightedProductId === group.productId

                  return (
                    <View
                      key={group.productId}
                      style={[
                        styles.groupWrap,
                        { borderBottomColor: colors.border },
                        isHighlighted && {
                          backgroundColor: hexToRgba(colors.accent, 0.18),
                          borderRadius: 8,
                          paddingHorizontal: 6,
                        },
                      ]}
                    >
                      <View style={styles.itemRow}>
                        <View style={styles.itemMain}>
                          {isEditingProductName ? (
                            <TextInput
                              value={productNameInput}
                              onChangeText={setProductNameInput}
                              autoFocus
                              style={[
                                styles.itemName,
                                styles.itemNameInput,
                                { color: colors.text, borderColor: colors.accent },
                              ]}
                              maxLength={200}
                            />
                          ) : (
                            <TouchableOpacity
                              onPress={() =>
                                navigation.navigate('ProductDetail', { productId: group.productId })
                              }
                            >
                              <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={1}>
                                {(() => {
                                  const hasSpecial = group.lots.some((lot) => lot.is_special)
                                  const hasDiscount = group.lots.some((lot) => lot.is_price_reduced)
                                  const prefix = [hasSpecial ? '⭐' : '', hasDiscount ? '💥' : ''].filter(Boolean).join(' ')
                                  return prefix ? `${prefix} ${group.productName}` : group.productName
                                })()}
                              </Text>
                            </TouchableOpacity>
                          )}
                          <Text style={[styles.itemQty, { color: colors.sub }]}>{group.totalBoxes} {getQtyUnit(group.totalBoxes)}</Text>
                        </View>
                        <View style={[styles.expiryDot, { backgroundColor: worstColor }]} />
                      </View>

                      {/* Danh sách từng lô của sản phẩm, luôn expanded */}
                      <View style={styles.lotList}>
                        {group.lots.map((lot) => {
                          const lotStatus = getLotCombinedStatus(lot, lot.product)
                          const lotColor = getDisplayColor(
                            lotStatus,
                            colors,
                            expiryWarningEnabled,
                            lowStockWarningEnabled,
                            getDisplayColorContextFromEntry(lot, lot.product),
                          )
                          const lotExpiry = formatExpiryDate(lot.expiry_date)
                          return (
                            <View key={lot.id}>
                              <TouchableOpacity
                                style={[styles.lotRow, { borderColor: colors.border, backgroundColor: colors.bg }]}
                                onPress={() => handlePressLot(lot)}
                                disabled={isReadOnly}
                              >
                                <View style={styles.lotInfo}>
                                  <Text style={[styles.lotText, { color: colors.text }]}>{lot.quantity_boxes} {getQtyUnit(lot.quantity_boxes)}</Text>
                                  <Text style={[styles.lotSubText, { color: colors.sub }]}>{tr('Hạn: {lotExpiry}', { lotExpiry })}</Text>
                                  {!!lot.barcode && <Text style={[styles.lotSubText, { color: colors.sub }]}>Barcode: {lot.barcode}</Text>}
                                </View>
                                <View style={styles.lotRight}>
                                  <View style={[styles.expiryDot, { backgroundColor: lotColor }]} />
                                  {canWrite ? (
                                    <>
                                      <TouchableOpacity
                                        style={[styles.deleteLotBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                                        onPress={() =>
                                          handleProductNameEditButtonPress(group.productId, group.productName)
                                        }
                                      >
                                        <Text
                                          style={[
                                            styles.deleteLotBtnText,
                                            productNameHasChanges ? { color: '#22C55E' } : null,
                                          ]}
                                        >
                                          {productNameEditIcon}
                                        </Text>
                                      </TouchableOpacity>
                                      <TouchableOpacity
                                        style={[styles.deleteLotBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                                        onPress={() => openMoveLot(lot)}
                                      >
                                        <Text style={styles.deleteLotBtnText}>→</Text>
                                      </TouchableOpacity>
                                      {lot.quantity_boxes === 0 ? (
                                        <TouchableOpacity
                                          style={[styles.deleteLotBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                                          onPress={() => handleDeleteLot(lot)}
                                        >
                                          <Text style={styles.deleteLotBtnText}>🗑️</Text>
                                        </TouchableOpacity>
                                      ) : null}
                                    </>
                                  ) : null}
                                </View>
                              </TouchableOpacity>

                              {canWrite && (
                                <LotEditFields
                                  editor={editor}
                                  lot={lot}
                                  locationType={appMode}
                                  productName={group.productName}
                                  onDiscountSaved={reloadCurrentZoneInventory}
                                />
                              )}
                            </View>
                          )
                        })}
                      </View>
                    </View>
                  )
                })}
              </ScrollView>
            )}
          </View>

          {canWrite ? (
            <TouchableOpacity style={[styles.addBtn, { backgroundColor: colors.accent }]} onPress={handlePressAddInventory}>
              <Text style={[styles.addBtnText, { color: colors.card }]}>{tr('Thêm hàng')}</Text>
            </TouchableOpacity>
          ) : null}
        </KeyboardAvoidingView>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdropArea: {
    flex: 1,
  },
  sheet: {
    maxHeight: '85%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    overflow: 'hidden',
  },
  zoneColorBar: {
    height: 6,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 10,
  },
  title: {
    flex: 1,
    fontSize: 18,
    fontWeight: 'bold',
    marginRight: 12,
  },
  closeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  closeBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  tabsRow: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 8,
  },
  tabBtn: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  tabText: {
    fontSize: 13,
    fontWeight: '600',
  },
  searchWrap: {
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  searchInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
  },
  content: {
    paddingHorizontal: 16,
    minHeight: 220,
    maxHeight: 340,
  },
  loading: {
    marginTop: 24,
  },
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 24,
  },
  emptyText: {
    fontSize: 14,
    marginBottom: 12,
  },
  emptyAddBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
  },
  emptyAddBtnText: {
    fontWeight: '700',
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  groupWrap: {
    borderBottomWidth: 1,
    paddingBottom: 10,
    marginBottom: 8,
  },
  itemMain: {
    flex: 1,
    marginRight: 10,
  },
  itemName: {
    fontSize: 14,
    fontWeight: '600',
  },
  itemNameInput: {
    borderBottomWidth: 1,
    paddingVertical: 2,
    marginBottom: 2,
  },
  itemQty: {
    marginTop: 2,
    fontSize: 12,
  },
  expiryDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  lotList: {
    gap: 8,
  },
  lotRow: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  lotRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  lotInfo: {
    flex: 1,
    marginRight: 8,
  },
  deleteLotBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteLotBtnText: {
    fontSize: 11,
  },
  lotText: {
    fontSize: 13,
    fontWeight: '600',
  },
  lotSubText: {
    marginTop: 2,
    fontSize: 12,
  },
  addBtn: {
    margin: 16,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  addBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
})
