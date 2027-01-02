import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useThemeStore } from '../stores/themeStore'
import ImageViewerModal from './ImageViewerModal'
import ProductImage from './ProductImage'
import { formatExpiryDate, InventoryEntry, Product } from '../types'
import { EXPIRY_STATUS_LABELS, getExpiryStatus } from '../utils/lotStatus'
import {
  allStockOverdue,
  isOverdueLot,
  sortLotsForPicking,
  suggestLotForPicking,
} from '../utils/pickingOrder'
import { useTodayKey } from '../lib/useTodayKey'
import { tr, useLang } from '../utils/i18n'

export type LotPickerSelection = { entry: InventoryEntry; qty: number }

export type LotPickerModalProps = {
  visible: boolean
  product: Product | null
  lots: InventoryEntry[]
  alreadyAddedIds: Set<string>
  /** Lots preferred for the advance tick; if there are none, any lot may be ticked. */
  isSuggestable?: (entry: InventoryEntry) => boolean
  onClose: () => void
  onConfirm: (selected: LotPickerSelection[]) => Promise<void>
}

export default function LotPickerModal({
  visible,
  product,
  lots,
  alreadyAddedIds,
  isSuggestable,
  onClose,
  onConfirm,
}: LotPickerModalProps) {
  useLang()
  const { colors } = useThemeStore()
  const [tickedLotIds, setTickedLotIds] = useState<Set<string>>(new Set())
  const [lotQtyInputs, setLotQtyInputs] = useState<Record<string, string>>({})
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null)
  const [isConfirming, setIsConfirming] = useState(false)

  const today = useTodayKey()
  const sortedLots = useMemo(
    () =>
      sortLotsForPicking(
        lots,
        today,
        (a, b) => (a.zone?.name ?? '').localeCompare(b.zone?.name ?? '', 'vi') || a.tier - b.tier,
      ),
    [lots, today],
  )
  const preferredLots = isSuggestable ? lots.filter(isSuggestable) : lots
  const suggestedId = suggestLotForPicking(
    preferredLots.length > 0 ? preferredLots : lots,
    alreadyAddedIds,
    today,
  )?.id
  const everyLotOverdue = allStockOverdue(lots, today)

  // Pre-tick the suggested lot once per opening; never override the user's later choice.
  const openedRef = useRef(false)
  useEffect(() => {
    if (!visible) {
      openedRef.current = false
      return
    }
    if (openedRef.current || lots.length === 0) return
    openedRef.current = true
    setTickedLotIds(new Set(suggestedId ? [suggestedId] : []))
    setLotQtyInputs({})
  }, [visible, lots, suggestedId])

  function confirmOverdue(count: number): Promise<boolean> {
    return new Promise((resolve) => {
      Alert.alert(
        tr('Lô đã quá hạn'),
        tr('Bạn đang chọn {count} lô đã quá hạn. Vẫn thêm vào đơn lấy hàng?', { count }),
        [
          { text: tr('Huỷ'), style: 'cancel', onPress: () => resolve(false) },
          { text: tr('Vẫn thêm'), style: 'destructive', onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      )
    })
  }

  async function handleConfirm() {
    const selected: LotPickerSelection[] = []
    for (const entry of lots) {
      if (!tickedLotIds.has(entry.id) || alreadyAddedIds.has(entry.id)) continue
      const raw = lotQtyInputs[entry.id]?.trim() ?? '1'
      const qty = Number(raw)
      if (!Number.isFinite(qty) || qty <= 0 || qty !== Math.floor(qty)) {
        Alert.alert(tr('Số thùng không hợp lệ'), tr('Số thùng phải là số nguyên lớn hơn 0.'))
        return
      }
      if (qty > entry.quantity_boxes) {
        Alert.alert(
          tr('Vượt tồn kho'),
          tr('{v} · Tầng {tier}: chỉ còn {quantity_boxes} thùng.', { v: entry.zone?.name ?? tr('Lô'), tier: entry.tier, quantity_boxes: entry.quantity_boxes }),
        )
        return
      }
      selected.push({ entry, qty })
    }
    if (selected.length === 0) return
    const overdue = selected.filter(({ entry }) => isOverdueLot(entry, today)).length
    if (overdue > 0 && !(await confirmOverdue(overdue))) return
    setIsConfirming(true)
    try {
      await onConfirm(selected)
    } finally {
      setIsConfirming(false)
    }
  }

  return (
    <>
      <Modal
        visible={visible}
        animationType="slide"
        transparent={true}
        onRequestClose={onClose}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { backgroundColor: colors.card }]}>
            <View style={styles.modalHeader}>
              {product?.image_url ? (
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => setZoomImageUrl(product.image_url!)}
                >
                  <ProductImage uri={product.image_url} style={styles.modalThumb} />
                </TouchableOpacity>
              ) : (
                <View
                  style={[
                    styles.modalThumb,
                    { backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
                  ]}
                >
                  <Text style={{ fontSize: 18 }}>📦</Text>
                </View>
              )}
              <Text style={[styles.modalTitle, { color: colors.text }]} numberOfLines={2}>
                {product?.name}
              </Text>
              <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <Text style={{ fontSize: 20, color: colors.sub }}>✕</Text>
              </TouchableOpacity>
            </View>

            {everyLotOverdue ? (
              <Text style={{ color: colors.statusExpired, fontSize: 13, marginBottom: 8 }}>
                {tr('Mọi lô còn hàng đều đã quá hạn nên không chọn sẵn lô nào. Nên lấy khỏi kệ; nếu vẫn cần lấy, hãy tự chọn và xác nhận.')}
              </Text>
            ) : null}

            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 400 }}>
              {lots.length === 0 ? (
                <Text style={{ color: colors.sub, padding: 16 }}>{tr('Không có lô nào trong kho.')}</Text>
              ) : (
                sortedLots.map((entry) => {
                  const expiryStatus = getExpiryStatus(entry.expiry_date, 1, today)
                  const alreadyAdded = alreadyAddedIds.has(entry.id)
                  const ticked = tickedLotIds.has(entry.id)
                  return (
                    <View
                      key={entry.id}
                      style={[styles.modalLotRow, { borderBottomColor: colors.border }]}
                    >
                      <TouchableOpacity
                        disabled={alreadyAdded}
                        onPress={() => {
                          setTickedLotIds((prev) => {
                            const next = new Set(prev)
                            if (ticked) next.delete(entry.id)
                            else next.add(entry.id)
                            return next
                          })
                        }}
                        style={styles.modalCheckbox}
                      >
                        <Text style={{ fontSize: 18 }}>
                          {alreadyAdded ? '☑️' : ticked ? '✅' : '⬜'}
                        </Text>
                      </TouchableOpacity>

                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          style={{
                            color: alreadyAdded ? colors.sub : colors.text,
                            fontWeight: '600',
                            fontSize: 13,
                          }}
                        >
                          {tr('{v} · Tầng {tier}', { v: entry.zone?.name ?? 'Zone', tier: entry.tier })}
                        </Text>
                        <Text style={{ color: colors.sub, fontSize: 12, marginTop: 2 }}>
                          {tr('Tồn: {quantity_boxes} thùng{v}', { quantity_boxes: entry.quantity_boxes, v: entry.expiry_date
                            ? tr(' · Hạn: {v}', { v: formatExpiryDate(entry.expiry_date) })
                            : tr(' · Không có hạn') })}
                        </Text>
                        {expiryStatus === 'expired' || expiryStatus === 'today' ? (
                          <Text
                            style={{
                              color:
                                expiryStatus === 'today' ? colors.statusToday : colors.statusExpired,
                              fontSize: 12,
                              fontWeight: '700',
                              marginTop: 2,
                            }}
                          >
                            {EXPIRY_STATUS_LABELS[expiryStatus]}
                          </Text>
                        ) : null}
                        {entry.id === suggestedId ? (
                          <Text style={{ color: colors.accent, fontSize: 12, marginTop: 2 }}>
                            {tr('Gợi ý lấy trước')}
                          </Text>
                        ) : null}
                        {alreadyAdded ? (
                          <Text style={{ color: colors.sub, fontSize: 12, marginTop: 2 }}>
                            {tr('Đã thêm')}
                          </Text>
                        ) : null}
                      </View>

                      {!alreadyAdded && ticked ? (
                        <TextInput
                          style={[
                            styles.qtyInput,
                            {
                              color: colors.text,
                              borderColor: colors.border,
                              backgroundColor: colors.bg,
                            },
                          ]}
                          keyboardType="numeric"
                          value={lotQtyInputs[entry.id] ?? '1'}
                          onChangeText={(v) =>
                            setLotQtyInputs((prev) => ({ ...prev, [entry.id]: v }))
                          }
                          maxLength={4}
                        />
                      ) : null}
                    </View>
                  )
                })
              )}
            </ScrollView>

            <TouchableOpacity
              style={[
                styles.addTickedBtn,
                {
                  backgroundColor: tickedLotIds.size > 0 ? colors.accent : colors.border,
                },
              ]}
              disabled={tickedLotIds.size === 0 || isConfirming}
              onPress={() => void handleConfirm()}
            >
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 16 }}>
                {tickedLotIds.size > 0
                  ? tr('Thêm {size} lô', { size: tickedLotIds.size })
                  : tr('Chưa chọn lô nào')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      <ImageViewerModal uri={zoomImageUrl} onClose={() => setZoomImageUrl(null)} />
    </>
  )
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  modalSheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 16,
    paddingBottom: 32,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  modalThumb: { width: 40, height: 40, borderRadius: 6 },
  modalTitle: { flex: 1, fontSize: 15, fontWeight: '600' },
  modalLotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  modalCheckbox: { width: 32, alignItems: 'center' },
  qtyInput: {
    width: 56,
    height: 36,
    borderWidth: 1,
    borderRadius: 6,
    textAlign: 'center',
    textAlignVertical: 'center',
    paddingVertical: 0,
    paddingHorizontal: 4,
    fontSize: 14,
    includeFontPadding: false,
  },
  addTickedBtn: {
    marginTop: 16,
    padding: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
})
