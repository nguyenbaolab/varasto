import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  KeyboardAvoidingView,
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
import { useRoute, useNavigation } from '@react-navigation/native'
import { useThemeStore } from '../stores/themeStore'
import { useIsReadOnly } from '../stores/authStore'
import { useWarehouseStore } from '../stores/warehouseStore'
import { Product } from '../types'
import { supabase } from '../lib/supabase'
import { navigateToTabMainFromNestedStack } from '../lib/tabNavigation'
import { normalizeText } from '../utils/textUtils'
import { checkExpiryInput } from '../utils/dateUtils'
import ProductCreateForm from '../components/ProductCreateForm'
import ExpiryDateField from '../components/ExpiryDateField'
import { tr, useLang } from '../utils/i18n'

type AddInventoryRouteParams = {
  zoneId?: string
  tierId?: number
  zoneName?: string
  zoneColor?: string
  tier?: number
  productId?: string
  scannedBarcode?: string
  barcodeScannedAt?: number
  /** Tab gốc để nút Hủy về `…Main` (từ scanner / luồng có truyền). */
  returnTab?: string
}

export default function AddInventoryScreen() {
  const lang = useLang()
  const navigation = useNavigation<any>()
  const route = useRoute()
  const {
    zoneId: initialZoneId,
    tierId: initialTierId,
    zoneName,
    zoneColor,
    tier,
    productId,
    scannedBarcode,
    barcodeScannedAt,
    returnTab,
  } = (route.params as AddInventoryRouteParams) || {}
  const { colors } = useThemeStore()
  const isReadOnly = useIsReadOnly()
  const {
    products,
    zones,
    ensureProducts,
    fetchLocations,
    fetchCategories,
    productCategoriesL1,
    productCategoriesL2,
    addInventoryEntry,
    searchByBarcode,
    lookupProductByBarcode,
    checkBarcodeConflict,
    upsertProductBarcode,
    logBarcodeConflict,
    getQtyUnit,
  } = useWarehouseStore()
  const qtyUnit = getQtyUnit()

  const [searchQuery, setSearchQuery] = useState('')
  const [barcodeSearchWarning, setBarcodeSearchWarning] = useState<string | null>(null)
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null)
  const [lotBarcode, setLotBarcode] = useState('')
  // F7: stash mã vừa quét — chỉ điền ô barcode lô khi user bấm chọn SP
  const pendingLotBarcodeRef = useRef<string | null>(null)
  const [quantityBoxes, setQuantityBoxes] = useState('1')
  const [expiryDisplay, setExpiryDisplay] = useState('')
  const [batchNote, setBatchNote] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  const [showCreateProduct, setShowCreateProduct] = useState(false)
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(initialZoneId ?? null)
  const [selectedTier, setSelectedTier] = useState<number | null>(initialTierId ?? tier ?? null)
  const [showZoneOptions, setShowZoneOptions] = useState(false)
  const [zoneSearch, setZoneSearch] = useState('')
  const [showTierOptions, setShowTierOptions] = useState(false)


  const scrollRef = useRef<ScrollView>(null)

  async function handleProductBarcodeScan(barcode: string) {
    const entry = await searchByBarcode(barcode)
    const productName = entry?.product?.name ?? products.find((p) => p.id === entry?.product_id)?.name
    if (productName) {
      setBarcodeSearchWarning(null)
      setSearchQuery(productName)
      pendingLotBarcodeRef.current = barcode
      return
    }

    const lookup = await lookupProductByBarcode(barcode)
    if (lookup) {
      setBarcodeSearchWarning(null)
      setSearchQuery(lookup.product.name)
      pendingLotBarcodeRef.current = barcode
      return
    }

    setBarcodeSearchWarning(tr('Chưa có sản phẩm với mã này'))
  }

  function openProductBarcodeScanner() {
    navigation.navigate('BarcodeScanner', {
      mode: 'search',
      onScanFillBarcode: (barcode: string) => {
        void handleProductBarcodeScan(barcode)
      },
    })
  }

  useEffect(() => {
    if (isReadOnly) {
      Alert.alert(tr('Bạn không có quyền thực hiện thao tác này'))
      if (returnTab) {
        navigateToTabMainFromNestedStack(navigation, returnTab)
      } else {
        navigation.goBack()
      }
    }
  }, [isReadOnly, navigation, returnTab])

  useEffect(() => {
    if (useWarehouseStore.getState().productCategoriesL1.length === 0) {
      void fetchCategories()
    }
  }, [fetchCategories])

  useEffect(() => {
    if (!showZoneOptions) setZoneSearch('')
  }, [showZoneOptions])

  useEffect(() => {
    fetchLocations()
    // Do not reload on every mount: the async request can finish
    // AFTER addProduct and overwrite the store, losing the new product on the Products tab (KI-005).
    // Fetch only when the store has no list yet (edge case: opening this screen directly).
    if (useWarehouseStore.getState().products.length === 0) {
      void ensureProducts()
    }
  }, [fetchLocations, ensureProducts])

  const filteredProducts = useMemo(() => {
    const query = normalizeText(searchQuery.trim())
    if (!query) return products
    return products.filter((p) => normalizeText(p.name).includes(query))
  }, [products, searchQuery])
  const isSearching = searchQuery.trim().length > 0

  const selectedCategoryReadonly = useMemo(() => {
    if (!selectedProduct || showCreateProduct) return null
    const pFull = products.find((p) => p.id === selectedProduct.id) ?? selectedProduct
    const l1id = pFull.category_level1_id ?? null
    const l2id = pFull.category_level2_id ?? null
    if (!l1id && !l2id) return tr('Chưa phân loại')
    const l1n = l1id ? productCategoriesL1.find((c) => c.id === l1id)?.name : null
    const l2n = l2id ? productCategoriesL2.find((c) => c.id === l2id)?.name : null
    const left = l1n ?? '—'
    const right = l2id ? (l2n ?? '—') : '—'
    return `${left} · ${right}`
  }, [selectedProduct, showCreateProduct, products, productCategoriesL1, productCategoriesL2, lang])

  useEffect(() => {
    if (!productId || selectedProduct) return
    const pref = products.find((p) => p.id === productId)
    if (pref) setSelectedProduct(pref)
  }, [productId, products, selectedProduct])

  useEffect(() => {
    if (!scannedBarcode) return
    setLotBarcode(scannedBarcode.trim())
    navigation.setParams({ scannedBarcode: undefined, barcodeScannedAt: undefined })
  }, [scannedBarcode, barcodeScannedAt, navigation])

  const selectedZone = useMemo(
    () => zones.find((zone) => zone.id === selectedZoneId) ?? null,
    [zones, selectedZoneId]
  )

  const availableTiers = useMemo(() => {
    if (!selectedZone) return []
    return Array.from({ length: Math.max(selectedZone.tier_count || 1, 1) }, (_, idx) => idx + 1)
  }, [selectedZone])

  useEffect(() => {
    if (!selectedZone) {
      setSelectedTier(null)
      return
    }
    // Zone 1 tầng thì tự động chọn tầng 1
    if (availableTiers.length === 1) {
      setSelectedTier(1)
      return
    }
    // Nếu tier cũ không còn hợp lệ theo zone mới thì reset
    if (selectedTier && !availableTiers.includes(selectedTier)) {
      setSelectedTier(null)
    }
  }, [selectedZone, availableTiers, selectedTier])

  async function handleSaveInventory() {
    if (!selectedProduct) {
      Alert.alert(tr('Thiếu thông tin'), tr('Vui lòng chọn sản phẩm.'))
      return
    }

    if (!selectedZoneId) {
      Alert.alert(tr('Thiếu thông tin'), tr('Vui lòng chọn zone.'))
      return
    }
    if (!selectedTier) {
      Alert.alert(tr('Thiếu thông tin'), tr('Vui lòng chọn tầng.'))
      return
    }

    const quantity = Number(quantityBoxes)
    if (!Number.isFinite(quantity) || quantity < 0 || quantity !== Math.floor(quantity)) {
      Alert.alert(tr('Số {qtyUnit} không hợp lệ', { qtyUnit }), tr('Số {qtyUnit} phải là số nguyên lớn hơn hoặc bằng 0.', { qtyUnit }))
      return
    }

    const expiry = checkExpiryInput(expiryDisplay)
    if (expiry.error !== null) {
      Alert.alert(tr('Hạn không hợp lệ'), expiry.error)
      return
    }
    const expiryDateIso = expiry.iso ?? undefined

    setIsSaving(true)

    if (lotBarcode.trim()) {
      const conflicting = await checkBarcodeConflict(lotBarcode.trim(), selectedProduct.id)
      if (conflicting) {
        Alert.alert(
          tr('Mã vạch đã tồn tại'),
          tr('Mã vạch "{v}" đã thuộc về sản phẩm "{name}".', { v: lotBarcode.trim(), name: conflicting.name }),
          [{ text: 'OK' }],
        )
        void logBarcodeConflict(
          lotBarcode.trim(),
          selectedProduct.id,
          conflicting.id,
          selectedProduct.name,
          conflicting.name,
        )
        setIsSaving(false)
        return
      }
    }

    // Kiểm tra trùng lot theo product + zone + tier + expiry trước khi insert
    let duplicateQuery = supabase
      .from('inventory_entries')
      .select('id, quantity_boxes')
      .eq('product_id', selectedProduct.id)
      .eq('zone_id', selectedZoneId)
      .eq('tier', selectedTier)
      .limit(1)

    duplicateQuery = expiryDateIso
      ? duplicateQuery.eq('expiry_date', expiryDateIso)
      : duplicateQuery.is('expiry_date', null)
    duplicateQuery = lotBarcode.trim()
      ? duplicateQuery.eq('barcode', lotBarcode.trim())
      : duplicateQuery.is('barcode', null)

    const { data: duplicatedLots } = await duplicateQuery
    const duplicatedLot = duplicatedLots?.[0]

    if (duplicatedLot) {
      Alert.alert(
        tr('Đã có lô này'),
        tr('Đã có lô này, bạn muốn cộng thêm {quantity} {qtyUnit}?', { quantity, qtyUnit }),
        [
          {
            text: tr('Hủy'),
            style: 'cancel',
            onPress: () => {
              setIsSaving(false)
            },
          },
          {
            text: tr('Cộng thêm'),
            onPress: async () => {
              // Through the store so local state updates at once. Adds to the stock held
              // now, keeping any write-off or picking made while this dialog was open.
              const added = await useWarehouseStore
                .getState()
                .addToLot(duplicatedLot.id, quantity, { notes: batchNote.trim() || undefined })
              setIsSaving(false)
              if (added.status !== 'saved') {
                Alert.alert(tr('Chưa lưu'), tr('Không cộng được vào lô. Kiểm tra lại rồi thử lại.'))
                return
              }
              navigation.goBack()
            },
          },
        ]
      )
      return
    }

    const { error: addError } = await addInventoryEntry({
      product_id: selectedProduct.id,
      zone_id: selectedZoneId,
      tier: selectedTier,
      quantity_boxes: quantity,
      barcode: lotBarcode.trim() || undefined,
      expiry_date: expiryDateIso,
      notes: batchNote.trim() || undefined,
    })
    if (addError) {
      setIsSaving(false)
      Alert.alert(tr('Chưa lưu'), addError)
      return
    }
    if (lotBarcode.trim()) {
      await upsertProductBarcode(selectedProduct.id, lotBarcode.trim())
    }
    setIsSaving(false)
    navigation.goBack()
  }

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <KeyboardAvoidingView
        style={styles.flex1}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
      <View style={[styles.topColorBar, { backgroundColor: selectedZone?.color || zoneColor || colors.accent }]} />

      {/* Header có nút hủy quay lại màn trước */}
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: colors.text }]}>{tr('Thêm hàng')}</Text>
        <TouchableOpacity
          style={[styles.cancelBtn, { backgroundColor: colors.card }]}
          onPress={() => {
            if (returnTab) {
              navigateToTabMainFromNestedStack(navigation, returnTab)
            } else {
              navigation.goBack()
            }
          }}
        >
          <Text style={[styles.cancelBtnText, { color: colors.sub }]}>{tr('Hủy')}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.scrollArea}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {/* Dropdown zone + tầng */}
        <View style={styles.zoneTierRow}>
          <View style={styles.zoneTierCol}>
            <Text style={[styles.label, { color: colors.sub }]}>{tr('Chọn zone *')}</Text>
            <Pressable
              style={[styles.selectBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={() => {
                setShowZoneOptions((v) => !v)
                setShowTierOptions(false)
              }}
            >
              <Text style={{ color: selectedZone ? colors.text : colors.sub }}>
                {selectedZone?.name ?? zoneName ?? tr('Chọn zone')}
              </Text>
            </Pressable>
            {showZoneOptions && (
              <View style={[styles.optionsWrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <TextInput
                  style={[
                    styles.zoneSearch,
                    {
                      color: colors.text,
                      borderColor: colors.border,
                      backgroundColor: colors.bg,
                    },
                  ]}
                  value={zoneSearch}
                  onChangeText={setZoneSearch}
                  placeholder={tr('Tìm zone...')}
                  placeholderTextColor={colors.sub}
                  autoFocus
                />
                <ScrollView
                  keyboardShouldPersistTaps="handled"
                  nestedScrollEnabled
                  style={{ maxHeight: 200 }}
                >
                  {zones
                    .filter((z) =>
                      normalizeText(z.name).includes(normalizeText(zoneSearch.trim())),
                    )
                    .map((zone) => (
                      <TouchableOpacity
                        key={zone.id}
                        style={[styles.optionRow, { borderBottomColor: colors.border }]}
                        onPress={() => {
                          setSelectedZoneId(zone.id)
                          setShowZoneOptions(false)
                          setZoneSearch('')
                        }}
                      >
                        <Text style={{ color: colors.text }}>{zone.name}</Text>
                      </TouchableOpacity>
                    ))}
                </ScrollView>
              </View>
            )}
          </View>

          <View style={styles.zoneTierCol}>
            <Text style={[styles.label, { color: colors.sub }]}>{tr('Chọn tầng *')}</Text>
            <Pressable
              style={[
                styles.selectBtn,
                { backgroundColor: colors.card, borderColor: colors.border, opacity: selectedZone ? 1 : 0.5 },
              ]}
              onPress={() => {
                if (!selectedZone || availableTiers.length <= 1) return
                setShowTierOptions((v) => !v)
                setShowZoneOptions(false)
              }}
            >
              <Text style={{ color: selectedTier ? colors.text : colors.sub }}>
                {selectedTier ? tr('Tầng {selectedTier}', { selectedTier }) : tr('Chọn tầng')}
              </Text>
            </Pressable>
            {showTierOptions && selectedZone && availableTiers.length > 1 && (
              <View style={[styles.optionsWrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
                {availableTiers.map((tierNum) => (
                  <TouchableOpacity
                    key={tierNum}
                    style={[styles.optionRow, { borderBottomColor: colors.border }]}
                    onPress={() => {
                      setSelectedTier(tierNum)
                      setShowTierOptions(false)
                    }}
                  >
                    <Text style={{ color: colors.text }}>{tr('Tầng {tierNum}', { tierNum })}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
        </View>

        <Text style={[styles.label, { color: colors.sub }]}>{tr('Tìm/chọn sản phẩm *')}</Text>
        <Text style={[styles.searchNoteAbove, { color: colors.sub }]}>
          {tr('Quét mã / tra tên sản phẩm trước để kiểm tra đã có chưa')}
        </Text>
        <View style={styles.searchRow}>
          <View style={styles.searchInputWrap}>
            <TextInput
              style={[styles.searchInput, { backgroundColor: colors.card, color: colors.text, borderColor: colors.border }]}
              placeholder={tr('Gõ tên sản phẩm...')}
              placeholderTextColor={colors.sub}
              value={searchQuery}
              onChangeText={(text) => {
                setSearchQuery(text)
                pendingLotBarcodeRef.current = null
                if (barcodeSearchWarning) setBarcodeSearchWarning(null)
              }}
              maxLength={100}
            />
            {searchQuery.length > 0 && !selectedProduct && (
              <TouchableOpacity
                style={styles.searchClearInsideBtn}
                onPress={() => {
                  setSearchQuery('')
                  setBarcodeSearchWarning(null)
                }}
              >
                <Text style={{ color: colors.text }}>✕</Text>
              </TouchableOpacity>
            )}
          </View>
          <TouchableOpacity
            style={[styles.scanBtn, { backgroundColor: colors.accent }]}
            onPress={openProductBarcodeScanner}
            disabled={!!selectedProduct}
          >
            <Text style={styles.scanBtnText}>📷</Text>
          </TouchableOpacity>
        </View>
        <Text style={[styles.searchHintMuted, { color: colors.sub }]}>
          {tr('Hỏi anh/chị chủ xem hàng đã từng được nhập chưa để tránh tạo thừa tên cho cùng 1 sản phẩm')}
        </Text>
        {barcodeSearchWarning ? (
          <Text style={[styles.barcodeSearchWarning, { color: colors.statusWarning }]}>{barcodeSearchWarning}</Text>
        ) : null}

        {selectedProduct ? (
          <View style={[styles.selectedProductBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.selectedProductMain}>
              <Text style={[styles.selectedProductName, { color: colors.text }]} numberOfLines={1}>
                {selectedProduct.name}
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.clearSelectedBtn, { backgroundColor: colors.bg }]}
              onPress={() => {
                setSelectedProduct(null)
                setSearchQuery('')
                setLotBarcode('')
              }}
            >
              <Text style={[styles.clearSelectedText, { color: colors.sub }]}>✕</Text>
            </TouchableOpacity>
          </View>
        ) : isSearching ? (
          <View style={[styles.productList, { borderColor: colors.border, backgroundColor: colors.card }]}>
            {filteredProducts.slice(0, 8).map((product) => (
              <TouchableOpacity
                key={product.id}
                style={[styles.productRow, { borderBottomColor: colors.border }]}
                onPress={() => {
                  setSelectedProduct(product)
                  setSearchQuery('')
                  // F7: điền mã vừa quét chỉ khi chọn từ kết quả scan (có stash)
                  if (pendingLotBarcodeRef.current) {
                    setLotBarcode(pendingLotBarcodeRef.current)
                    pendingLotBarcodeRef.current = null
                  } else {
                    setLotBarcode('')
                  }
                }}
              >
                <Text style={[styles.productName, { color: colors.text }]} numberOfLines={1}>
                  {product.name}
                </Text>
              </TouchableOpacity>
            ))}
            {filteredProducts.length > 0 && (
              <TouchableOpacity
                style={[styles.createInlineRow, { borderTopColor: colors.border, backgroundColor: colors.bg }]}
                onPress={() => setShowCreateProduct(true)}
              >
                <Text style={[styles.createInlineText, { color: colors.accent }]} numberOfLines={2}>
                  {tr('+ Tạo mới \'{v}\'', { v: searchQuery.trim() })}
                </Text>
              </TouchableOpacity>
            )}
            {filteredProducts.length === 0 && (
              <View style={styles.emptyProductWrap}>
                <Text style={[styles.emptyProductText, { color: colors.sub }]}>{tr('Không tìm thấy sản phẩm phù hợp.')}</Text>
                <TouchableOpacity
                  style={[styles.createBtn, { backgroundColor: colors.accent }]}
                  onPress={() => setShowCreateProduct((shown) => !shown)}
                >
                  <Text style={[styles.createBtnText, { color: colors.card }]}>{tr('Tạo sản phẩm mới')}</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        ) : (
          <View style={[styles.searchHintBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.searchHintText, { color: colors.sub }]}>
              {tr('Nhập tên sản phẩm để hiện danh sách gợi ý.')}
            </Text>
          </View>
        )}

        {selectedProduct && !showCreateProduct && selectedCategoryReadonly && (
          <View style={[styles.readonlyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.label, { color: colors.sub, marginBottom: 4 }]}>{tr('Phân loại')}</Text>
            <Text style={[styles.readonlyText, { color: colors.text }]}>{selectedCategoryReadonly}</Text>
          </View>
        )}

        {selectedProduct && (
          <>
            <Text style={[styles.label, { color: colors.sub }]}>{tr('Barcode lô hàng')}</Text>
            <View style={styles.barcodeRow}>
              <TextInput
                style={[
                  styles.barcodeInput,
                  { backgroundColor: colors.card, color: colors.text, borderColor: colors.border },
                ]}
                value={lotBarcode}
                onChangeText={setLotBarcode}
                placeholder={tr('Chưa có mã vạch')}
                placeholderTextColor={colors.sub}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={50}
              />
              <TouchableOpacity
                style={[styles.barcodeScanBtn, { backgroundColor: colors.accent }]}
                onPress={() =>
                  navigation.navigate('BarcodeScanner', {
                    mode: 'search',
                    onScanFillBarcode: (barcode: string) => {
                      setLotBarcode(barcode.trim())
                    },
                  })
                }
              >
                <Text style={[styles.barcodeScanBtnText, { color: colors.card }]}>📷</Text>
              </TouchableOpacity>
            </View>
          </>
        )}

        {showCreateProduct && (
          <View style={[styles.createWrap, { borderColor: colors.border, backgroundColor: colors.card }]}>
            <ProductCreateForm
              initialName={searchQuery.trim()}
              saveLabel={tr('Tạo và chọn sản phẩm')}
              onCancel={() => setShowCreateProduct(false)}
              onCreated={(product) => {
                setSelectedProduct(product)
                setSearchQuery('')
                setShowCreateProduct(false)
              }}
            />
          </View>
        )}

        <Text style={[styles.label, { color: colors.sub }]}>{tr('Số {qtyUnit} *', { qtyUnit })}</Text>
        <TextInput
          style={[styles.input, { backgroundColor: colors.card, color: colors.text, borderColor: colors.border }]}
          keyboardType="numeric"
          placeholderTextColor={colors.sub}
          value={quantityBoxes}
          onChangeText={setQuantityBoxes}
          maxLength={6}
        />

        <Text style={[styles.label, { color: colors.sub }]}>{tr('Hạn sử dụng (DD/MM/YYYY hoặc MM/YYYY)')}</Text>
        <ExpiryDateField
          inputStyle={[styles.input, { backgroundColor: colors.card, color: colors.text, borderColor: colors.border }]}
          value={expiryDisplay}
          onChangeText={setExpiryDisplay}
        />

        <Text style={[styles.label, { color: colors.sub }]}>{tr('Ghi chú lô hàng')}</Text>
        <TextInput
          style={[
            styles.input,
            styles.noteInput,
            { backgroundColor: colors.card, color: colors.text, borderColor: colors.border },
          ]}
          multiline
          value={batchNote}
          onChangeText={setBatchNote}
          placeholder="Optional"
          placeholderTextColor={colors.sub}
          maxLength={500}
          onFocus={() => {
            setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100)
          }}
        />
      </ScrollView>

      <TouchableOpacity
        style={[styles.saveBtn, { backgroundColor: colors.accent }]}
        onPress={handleSaveInventory}
        disabled={isSaving}
      >
        <Text style={[styles.saveBtnText, { color: colors.card }]}>{isSaving ? tr('Đang lưu...') : tr('Lưu')}</Text>
      </TouchableOpacity>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  flex1: {
    flex: 1,
  },
  topColorBar: {
    height: 6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  title: {
    fontSize: 18,
    fontWeight: 'bold',
  },
  cancelBtn: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  cancelBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  scrollArea: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  readonlyBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  readonlyText: {
    fontSize: 13,
    marginBottom: 2,
  },
  readonlyValue: {
    fontWeight: '700',
  },
  zoneTierRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  zoneTierCol: {
    flex: 1,
  },
  selectBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  optionsWrap: {
    borderWidth: 1,
    borderRadius: 10,
    marginTop: 6,
    overflow: 'hidden',
  },
  zoneSearch: {
    height: 36,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    fontSize: 13,
    margin: 6,
    marginBottom: 4,
  },
  optionRow: {
    borderBottomWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  label: {
    fontSize: 12,
    marginBottom: 6,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  searchInputWrap: {
    flex: 1,
    position: 'relative',
  },
  searchInput: {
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
  scanBtnText: {
    fontSize: 16,
  },
  searchNoteAbove: {
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 4,
  },
  searchHintMuted: {
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 8,
  },
  barcodeSearchWarning: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    marginBottom: 12,
  },
  noteInput: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  productList: {
    borderWidth: 1,
    borderRadius: 10,
    marginBottom: 12,
    overflow: 'hidden',
  },
  searchHintBox: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 12,
  },
  searchHintText: {
    fontSize: 13,
  },
  selectedProductBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  selectedProductMain: {
    flex: 1,
  },
  selectedProductName: {
    fontSize: 14,
    fontWeight: '700',
  },
  barcodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  barcodeInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  barcodeScanBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barcodeScanBtnText: {
    fontSize: 18,
  },
  clearSelectedBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearSelectedText: {
    fontSize: 14,
    fontWeight: '700',
  },
  productRow: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  productName: {
    fontSize: 14,
    fontWeight: '600',
  },
  createInlineRow: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  createInlineText: {
    fontSize: 14,
    fontWeight: '700',
    fontStyle: 'italic',
  },
  emptyProductWrap: {
    padding: 12,
    alignItems: 'flex-start',
  },
  emptyProductText: {
    fontSize: 13,
    marginBottom: 8,
  },
  createBtn: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  createBtnText: {
    fontWeight: '700',
  },
  createWrap: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  saveBtn: {
    margin: 16,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  saveBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
})
