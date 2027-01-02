import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useNavigation } from '@react-navigation/native'
import * as FileSystem from 'expo-file-system/legacy'
import * as Print from 'expo-print'
import * as Sharing from 'expo-sharing'

import ProductImage from '../ProductImage'
import { thumbnailUrl } from '../../utils/thumbnails'
import { useThemeStore } from '../../stores/themeStore'
import { useWarehouseStore } from '../../stores/warehouseStore'
import { isoExpiryToDisplay } from '../../utils/dateUtils'
import { normalizeText } from '../../utils/textUtils'
import { parsePercentInput, discountValueOf } from '../../utils/discountEdit'
import { currentDiscountPercent } from '../../utils/discountSuggestion'
import type { InventoryEntry, Product } from '../../types'
import { locale, tr, useLang } from '../../utils/i18n'

const NUM_COLUMNS = 3
const CARD_MARGIN = 6
const SCREEN_WIDTH = Dimensions.get('window').width
const CARD_WIDTH = (SCREEN_WIDTH - CARD_MARGIN * (NUM_COLUMNS + 1) * 2 - CARD_MARGIN * (NUM_COLUMNS - 1)) / NUM_COLUMNS

export type DiscountCardItem = {
  entry: InventoryEntry
  product: Product
}

/** Downloads a product image (thumbnail, else original) as base64 to embed in HTML/PDF. */
async function fetchImageAsBase64(url: string, uniqueKey: string): Promise<string | null> {
  try {
    const target = FileSystem.cacheDirectory + 'discount_thumb_' + uniqueKey + '.jpg'
    const thumb = thumbnailUrl(url)
    let result = thumb ? await FileSystem.downloadAsync(thumb, target) : null
    // downloadAsync does not throw on 404, so check the status.
    if (result?.status !== 200) result = await FileSystem.downloadAsync(url, target)
    if (result.status !== 200) return null
    const base64 = await FileSystem.readAsStringAsync(result.uri, {
      encoding: FileSystem.EncodingType.Base64,
    })
    return `data:image/jpeg;base64,${base64}`
  } catch {
    return null
  }
}

type Props = {
  /** Discounted lots with stock left, already narrowed by the filter and search. */
  items: DiscountCardItem[]
  /** Text of the active place filter, or null. */
  filterLabel: string | null
  emptyText: string
  canWrite: boolean
  /** Extra % now due for a lot, if any. */
  deeperPercent: (entry: InventoryEntry) => number | null
  onEdit: (item: DiscountCardItem) => void
  onOpenProduct: (productId: string) => void
  onZoom: (url: string) => void
}

/** Every lot on discount, with the PDF list and adding lots by hand. */
export default function DiscountedPanel({
  items: discountedItems,
  filterLabel,
  emptyText,
  canWrite,
  deeperPercent,
  onEdit,
  onOpenProduct,
  onZoom,
}: Props) {
  const lang = useLang()
  const navigation = useNavigation<any>()
  const { colors } = useThemeStore()
  const { inventoryEntries, products, fetchProductLots, saveDiscount, lookupProductByBarcode } =
    useWarehouseStore()
  const [isExporting, setIsExporting] = useState(false)

  // Modal thêm SP vào giảm giá
  const [addModalVisible, setAddModalVisible] = useState(false)
  const [addSearchText, setAddSearchText] = useState('')
  const [addSelectedProduct, setAddSelectedProduct] = useState<Product | null>(null)
  const [addSelectedLotIds, setAddSelectedLotIds] = useState<Set<string>>(new Set())
  const [addDiscountPercent, setAddDiscountPercent] = useState('')
  const [isApplyingAdd, setIsApplyingAdd] = useState(false)
  const [addLots, setAddLots] = useState<InventoryEntry[]>([])
  const [addLotsLoading, setAddLotsLoading] = useState(false)

  function resetAddModal() {
    setAddModalVisible(false)
    setAddSearchText('')
    setAddSelectedProduct(null)
    setAddSelectedLotIds(new Set())
    setAddDiscountPercent('')
    setIsApplyingAdd(false)
  }

  /** Quét barcode → chọn SP và nhảy thẳng bước 2 */
  async function handleAddBarcodeScan(barcode: string) {
    const normalized = barcode.trim().toLowerCase()
    if (!normalized) return

    let productId: string | null = null

    // 1) product_barcodes (qua store action — không giữ list barcodes trong store)
    const lookedUp = await lookupProductByBarcode(normalized)
    if (lookedUp?.product?.id) {
      productId = lookedUp.product.id
    }

    // 2) inventory_entries.barcode trong store
    if (!productId) {
      const entry = inventoryEntries.find(
        (e) => e.barcode?.trim().toLowerCase() === normalized,
      )
      if (entry) productId = entry.product_id
    }

    const product = productId
      ? products.find((p) => p.id === productId) ??
        lookedUp?.product ??
        inventoryEntries.find((e) => e.product_id === productId)?.product ??
        null
      : null

    if (!product || product.is_archived) {
      Alert.alert(tr('Không tìm thấy'), tr('Không tìm thấy sản phẩm với mã này'))
      return
    }

    setAddSelectedProduct(product)
    setAddSelectedLotIds(new Set())
    setAddDiscountPercent('')
  }

  function openAddBarcodeScanner() {
    navigation.navigate('BarcodeScanner', {
      mode: 'search',
      onScanFillBarcode: (bc: string) => {
        void handleAddBarcodeScan(bc)
      },
    })
  }

  const addProductSuggestions = useMemo(() => {
    const q = normalizeText(addSearchText.trim())
    return products
      .filter((p) => !p.is_archived && (!q || normalizeText(p.name).includes(q)))
      .slice(0, 20)
  }, [products, addSearchText])

  useEffect(() => {
    if (!addSelectedProduct) {
      setAddLots([])
      setAddLotsLoading(false)
      return
    }
    let cancelled = false
    void (async () => {
      setAddLotsLoading(true)
      const lots = await fetchProductLots(addSelectedProduct.id)
      if (!cancelled) {
        setAddLots(lots.filter((lot) => lot.quantity_boxes > 0))
        setAddLotsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [addSelectedProduct, fetchProductLots])

  async function handleApplyAddDiscount() {
    if (!addSelectedProduct || addSelectedLotIds.size === 0 || isApplyingAdd) return

    const input = parsePercentInput(addDiscountPercent)
    if (input.error !== null) {
      Alert.alert(tr('Không hợp lệ'), input.error)
      return
    }

    setIsApplyingAdd(true)
    let failed = 0
    for (const lot of addLots.filter((entry) => addSelectedLotIds.has(entry.id))) {
      const result = await saveDiscount(
        lot.id,
        { is_price_reduced: true, discount_percent: input.percent },
        discountValueOf(lot),
      )
      if (result.status !== 'saved') failed += 1
    }
    resetAddModal()
    if (failed > 0) {
      Alert.alert(tr('Chưa lưu hết'), tr('{failed} lô không lưu được (vừa bị đổi, hết hàng hoặc lỗi mạng).', { failed }))
    }
  }

  const handleExportPDF = useCallback(async () => {
    if (isExporting) return
    setIsExporting(true)
    try {
      const today = new Date().toLocaleDateString(locale())
      const filterText = filterLabel ? tr('Bộ lọc: {filterLabel}', { filterLabel }) : tr('Tất cả hàng giảm giá')

      const rows = await Promise.all(
        discountedItems.map(async ({ entry, product }) => {
          let imgHtml = '<div class="no-img">📷</div>'
          if (product.image_url) {
            const b64 = await fetchImageAsBase64(product.image_url, entry.id)
            if (b64) {
              imgHtml = `<img src="${b64}" class="thumb" />`
            }
          }

          const discountText =
            entry.discount_percent != null && entry.discount_percent > 0
              ? `<span class="badge">${tr('Giảm {percent}%', { percent: entry.discount_percent })}</span>`
              : `<span class="badge-plain">${tr('Đã giảm giá')}</span>`

          const expiryText = entry.expiry_date ? isoExpiryToDisplay(entry.expiry_date) : '—'

          return `
            <tr>
              <td class="img-cell">${imgHtml}</td>
              <td class="name-cell">${product.name}</td>
              <td class="center">${discountText}</td>
              <td class="center">${expiryText}</td>
            </tr>
          `
        }),
      )

      const html = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8" />
          <style>
            body { font-family: sans-serif; padding: 24px; color: #111; }
            h1 { font-size: 20px; margin-bottom: 4px; }
            .meta { font-size: 13px; color: #666; margin-bottom: 20px; }
            table { width: 100%; border-collapse: collapse; }
            th {
              background: #f3f4f6; text-align: left;
              padding: 8px 10px; font-size: 13px;
              border-bottom: 2px solid #e5e7eb;
            }
            td { padding: 8px 10px; border-bottom: 1px solid #e5e7eb; vertical-align: middle; }
            .img-cell { width: 60px; }
            .thumb { width: 52px; height: 52px; object-fit: cover; border-radius: 6px; }
            .no-img {
              width: 52px; height: 52px; display: flex;
              align-items: center; justify-content: center;
              background: #f3f4f6; border-radius: 6px;
              font-size: 22px;
            }
            .name-cell { font-size: 14px; font-weight: 600; }
            .center { text-align: center; }
            .badge {
              background: #fff7ed; color: #f97316;
              padding: 3px 8px; border-radius: 4px;
              font-size: 12px; font-weight: 700;
            }
            .badge-plain {
              background: #f3f4f6; color: #6b7280;
              padding: 3px 8px; border-radius: 4px;
              font-size: 12px;
            }
          </style>
        </head>
        <body>
          <h1>🏷️ ${tr('Danh sách hàng giảm giá')}</h1>
          <div class="meta">Varasto · ${today} · ${filterText}</div>
          <table>
            <thead>
              <tr>
                <th></th>
                <th>${tr('Sản phẩm||1')}</th>
                <th class="center">${tr('Giảm giá')}</th>
                <th class="center">${tr('Hạn sử dụng')}</th>
              </tr>
            </thead>
            <tbody>
              ${rows.join('')}
            </tbody>
          </table>
        </body>
        </html>
      `

      const { uri } = await Print.printToFileAsync({ html, base64: false })
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        dialogTitle: tr('Xuất danh sách giảm giá'),
        UTI: 'com.adobe.pdf',
      })
    } catch {
      Alert.alert(tr('Lỗi'), tr('Không thể xuất PDF. Vui lòng thử lại.'))
    } finally {
      setIsExporting(false)
    }
  }, [discountedItems, filterLabel, isExporting])

  const renderCard = useCallback(
    ({ item }: { item: DiscountCardItem }) => {
      const { entry, product } = item
      const percent = currentDiscountPercent(entry)
      const deeper = canWrite ? deeperPercent(entry) : null

      return (
        <TouchableOpacity
          style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
          activeOpacity={0.8}
          onPress={() => onOpenProduct(product.id)}
        >
          <View style={styles.cardImageWrap}>
            {product.image_url ? (
              <TouchableOpacity activeOpacity={0.85} onPress={() => onZoom(product.image_url!)}>
                <ProductImage uri={product.image_url} style={styles.cardImage} />
              </TouchableOpacity>
            ) : (
              <View style={[styles.cardImage, styles.cardImagePlaceholder, { backgroundColor: colors.border }]}>
                <Text style={{ fontSize: 24 }}>📷</Text>
              </View>
            )}
            {canWrite ? (
              <TouchableOpacity style={styles.editBtn} onPress={() => onEdit(item)} accessibilityLabel={tr('Sửa giảm giá')}>
                <Text style={{ fontSize: 14 }}>✏️</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          <View style={styles.cardInfo}>
            <Text style={[styles.cardName, { color: colors.text }]} numberOfLines={2}>
              {product.name}
            </Text>
            <View style={[styles.discountBadge, { backgroundColor: '#F97316' + '26' }]}>
              <Text style={styles.discountBadgeText}>{percent === null ? tr('Đã giảm giá') : tr('Giảm {percent}%', { percent })}</Text>
            </View>
            {deeper !== null ? (
              <TouchableOpacity style={[styles.deeperBtn, { backgroundColor: colors.accent }]} onPress={() => onEdit(item)}>
                <Text style={styles.deeperText}>{tr('Giảm thêm lên {deeper}%', { deeper })}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </TouchableOpacity>
      )
    },
    [canWrite, colors, deeperPercent, onEdit, onOpenProduct, onZoom, lang],
  )

  const renderAddProductSuggestion = useCallback(
    ({ item }: { item: Product }) => (
      <TouchableOpacity
        style={[styles.addProductRow, { borderBottomColor: colors.border }]}
        activeOpacity={0.75}
        onPress={() => {
          setAddSelectedProduct(item)
          setAddSelectedLotIds(new Set())
          setAddDiscountPercent('')
        }}
      >
        {item.image_url ? (
          <ProductImage uri={item.image_url} style={styles.addProductThumb} />
        ) : (
          <View
            style={[
              styles.addProductThumb,
              styles.addProductThumbPlaceholder,
              { backgroundColor: colors.border },
            ]}
          >
            <Text style={{ fontSize: 16 }}>📷</Text>
          </View>
        )}
        <Text
          style={[styles.addProductName, { color: colors.text }]}
          numberOfLines={2}
        >
          {item.name}
        </Text>
      </TouchableOpacity>
    ),
    [colors],
  )

  const renderAddLotItem = useCallback(
    ({ item: entry }: { item: InventoryEntry }) => {
      const alreadyReduced = entry.is_price_reduced === true
      const ticked = addSelectedLotIds.has(entry.id)
      return (
        <View style={[styles.addLotRow, { borderBottomColor: colors.border }]}>
          <TouchableOpacity
            disabled={alreadyReduced}
            onPress={() => {
              setAddSelectedLotIds((prev) => {
                const next = new Set(prev)
                if (ticked) next.delete(entry.id)
                else next.add(entry.id)
                return next
              })
            }}
            style={styles.addLotCheckbox}
          >
            <Text style={{ fontSize: 18 }}>
              {alreadyReduced ? '☑️' : ticked ? '✅' : '⬜'}
            </Text>
          </TouchableOpacity>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text
              style={{
                color: alreadyReduced ? colors.sub : colors.text,
                fontWeight: '600',
                fontSize: 13,
              }}
            >
              {tr('{v} · Tầng {tier}', { v: entry.zone?.name ?? 'Zone', tier: entry.tier })}
            </Text>
            <Text style={{ color: colors.sub, fontSize: 12, marginTop: 2 }}>
              {tr('Tồn: {quantity_boxes}{v}', { quantity_boxes: entry.quantity_boxes, v: entry.expiry_date
                ? tr(' · Hạn: {v}', { v: isoExpiryToDisplay(entry.expiry_date) })
                : '' })}
            </Text>
            {alreadyReduced ? (
              <Text style={{ color: colors.sub, fontSize: 12, marginTop: 2 }}>
                {tr('Đã giảm giá')}
              </Text>
            ) : null}
          </View>
        </View>
      )
    },
    [addSelectedLotIds, colors, lang],
  )

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={[styles.count, { color: colors.sub }]}>{tr('{count} lô đang giảm giá', { count: discountedItems.length })}</Text>
        <TouchableOpacity
          onPress={() => void handleExportPDF()}
          disabled={isExporting || discountedItems.length === 0}
          style={[styles.headerBtn, { backgroundColor: colors.card }]}
        >
          {isExporting ? (
            <ActivityIndicator size="small" color={colors.accent} />
          ) : (
            <Text style={{ color: colors.text }}>📄 PDF</Text>
          )}
        </TouchableOpacity>
        {canWrite ? (
          <TouchableOpacity
            style={[styles.headerBtn, { backgroundColor: colors.card }]}
            onPress={() => setAddModalVisible(true)}
          >
            <Text style={{ color: colors.text }}>{tr('＋ Thêm lô')}</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <FlatList
        data={discountedItems}
        renderItem={renderCard}
        keyExtractor={(item) => item.entry.id}
        numColumns={NUM_COLUMNS}
        initialNumToRender={4}
        windowSize={5}
        contentContainerStyle={styles.grid}
        columnWrapperStyle={styles.row}
        ListEmptyComponent={<Text style={[styles.emptyText, { color: colors.sub }]}>{emptyText}</Text>}
      />

      {/* Modal thêm SP vào giảm giá — bước 1 chọn SP / bước 2 chọn lô + % */}
      <Modal
        visible={addModalVisible}
        transparent
        animationType="slide"
        onRequestClose={resetAddModal}
      >
        <View style={styles.addModalOverlay}>
          <View style={[styles.addModalSheet, { backgroundColor: colors.card }]}>
            {addSelectedProduct === null ? (
              <>
                <View style={styles.addModalHeader}>
                  <Text style={[styles.modalTitle, { color: colors.text, flex: 1 }]}>
                    {tr('Chọn sản phẩm')}
                  </Text>
                  <TouchableOpacity onPress={resetAddModal} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Text style={{ fontSize: 20, color: colors.sub }}>✕</Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.addSearchRow}>
                  <TextInput
                    style={[
                      styles.addSearchInput,
                      {
                        flex: 1,
                        color: colors.text,
                        borderColor: colors.border,
                        backgroundColor: colors.bg,
                      },
                    ]}
                    value={addSearchText}
                    onChangeText={setAddSearchText}
                    placeholder={tr('Tìm tên sản phẩm…')}
                    placeholderTextColor={colors.sub}
                    autoFocus
                  />
                  <TouchableOpacity
                    style={[styles.addScanBtn, { backgroundColor: colors.accent }]}
                    onPress={openAddBarcodeScanner}
                  >
                    <Text style={styles.addScanBtnText}>📷</Text>
                  </TouchableOpacity>
                </View>
                <FlatList
                  data={addProductSuggestions}
                  keyExtractor={(item) => item.id}
                  keyboardShouldPersistTaps="handled"
                  style={{ maxHeight: 360 }}
                  ListEmptyComponent={
                    <Text style={{ color: colors.sub, padding: 16, textAlign: 'center' }}>
                      {tr('Không tìm thấy sản phẩm.')}
                    </Text>
                  }
                  renderItem={renderAddProductSuggestion}
                />
              </>
            ) : (
              <>
                <View style={styles.addModalHeader}>
                  <TouchableOpacity
                    onPress={() => {
                      setAddSelectedProduct(null)
                      setAddSelectedLotIds(new Set())
                      setAddDiscountPercent('')
                    }}
                    style={{ paddingRight: 8 }}
                  >
                    <Text style={{ color: colors.accent, fontSize: 16 }}>←</Text>
                  </TouchableOpacity>
                  <Text
                    style={[styles.modalTitle, { color: colors.text, flex: 1 }]}
                    numberOfLines={2}
                  >
                    {addSelectedProduct.name}
                  </Text>
                  <TouchableOpacity onPress={resetAddModal} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Text style={{ fontSize: 20, color: colors.sub }}>✕</Text>
                  </TouchableOpacity>
                </View>
                {addLotsLoading ? (
                  <ActivityIndicator size="large" color={colors.accent} style={{ marginVertical: 24 }} />
                ) : (
                <FlatList
                  data={addLots}
                  keyExtractor={(item) => item.id}
                  keyboardShouldPersistTaps="handled"
                  style={{ maxHeight: 320 }}
                  ListEmptyComponent={
                    <Text style={{ color: colors.sub, padding: 16, textAlign: 'center' }}>
                      {tr('Không có lô nào.')}
                    </Text>
                  }
                  renderItem={renderAddLotItem}
                />
                )}
                <TextInput
                  style={[
                    styles.addSearchInput,
                    {
                      color: colors.text,
                      borderColor: colors.border,
                      backgroundColor: colors.bg,
                      marginTop: 8,
                    },
                  ]}
                  value={addDiscountPercent}
                  onChangeText={setAddDiscountPercent}
                  keyboardType="numeric"
                  placeholder={tr('% giảm giá (tuỳ chọn)')}
                  placeholderTextColor={colors.sub}
                  maxLength={5}
                />
                <TouchableOpacity
                  style={[
                    styles.addApplyBtn,
                    {
                      backgroundColor:
                        addSelectedLotIds.size > 0 && !isApplyingAdd
                          ? colors.accent
                          : colors.border,
                    },
                  ]}
                  disabled={addSelectedLotIds.size === 0 || isApplyingAdd}
                  onPress={() => void handleApplyAddDiscount()}
                >
                  {isApplyingAdd ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <Text style={{ color: '#fff', fontWeight: '700', fontSize: 16 }}>{tr('Áp dụng')}</Text>
                  )}
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      </Modal>

    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 4,
    gap: 8,
  },
  count: { flex: 1, fontSize: 13 },
  deeperBtn: { borderRadius: 6, paddingVertical: 6, alignItems: 'center' },
  deeperText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700', textAlign: 'center' },
  headerBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  grid: { padding: CARD_MARGIN },
  row: {
    gap: 6,
    justifyContent: 'flex-start',
  },
  card: {
    width: CARD_WIDTH,
    margin: CARD_MARGIN,
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  cardImageWrap: { position: 'relative' },
  cardImage: { width: '100%', aspectRatio: 1 },
  cardImagePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  editBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(0,0,0,0.35)',
    borderRadius: 6,
    padding: 4,
  },
  cardInfo: { padding: 6, gap: 4 },
  cardName: { fontSize: 12, fontWeight: '600' },
  discountBadge: {
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
    alignSelf: 'flex-start',
  },
  discountBadgeText: { fontSize: 11, fontWeight: '700', color: '#F97316' },
  emptyText: { fontSize: 15, textAlign: 'center', marginTop: 32 },
  modalTitle: { fontSize: 16, fontWeight: '700' },
  addModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  addModalSheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 16,
    paddingBottom: 28,
    maxHeight: '85%',
  },
  addModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
    gap: 4,
  },
  addSearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  addSearchInput: {
    height: 44,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 15,
  },
  addScanBtn: {
    width: 44,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addScanBtnText: { fontSize: 18 },
  addProductRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  addProductThumb: { width: 40, height: 40, borderRadius: 6 },
  addProductThumbPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  addProductName: { flex: 1, fontSize: 14, fontWeight: '600' },
  addLotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  addLotCheckbox: { padding: 4 },
  addApplyBtn: {
    marginTop: 12,
    height: 48,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
