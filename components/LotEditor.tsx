/**
 * The one lot editor, used by the product page and the zone sheet. The draft
 * lives in the screen that calls `useLotEditor`, so it survives that screen
 * reloading its lots or opening the scanner.
 */

import { useState } from 'react'
import { Alert, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { useNavigation } from '@react-navigation/native'

import DiscountSheet, { type SavedDiscount } from './DiscountSheet'
import ExpiryDateField from './ExpiryDateField'
import { supabase } from '../lib/supabase'
import { useDiscountSettingsStore } from '../stores/discountSettingsStore'
import { useThemeStore } from '../stores/themeStore'
import { useWarehouseStore } from '../stores/warehouseStore'
import type { InventoryEntry, Location } from '../types'
import { checkConflict } from '../utils/conflictUtils'
import { checkExpiryInput, isoExpiryToDisplay } from '../utils/dateUtils'
import { describeDiscount } from '../utils/discountEdit'
import { suggestDiscount } from '../utils/discountSuggestion'
import { buildLotPatch } from '../utils/lotPatch'
import { qtyUnitForLocationType } from '../utils/qtyUnitUtils'
import { tr, useLang } from '../utils/i18n'

type Draft = {
  lotId: string
  quantity: string
  /** Quantity as the lot was opened; only a changed one is written. */
  openedQuantity: number
  expiry: string
  notes: string
  barcode: string
  isSpecial: boolean
  /** `updated_at` of the lot as it was opened, to notice someone else's change. */
  snapshot: string
}

export type LotEditorOptions = {
  /** The lot was written; `patch` holds the new values. */
  onSaved: (lotId: string, patch: Partial<InventoryEntry>) => void | Promise<void>
  /** The user wants to see someone else's change before deciding. */
  onReview: () => void
}

/**
 * Asks what to do with picking lists that still hold a lot being emptied; null = stop.
 * Otherwise returns what to run once the lot is empty.
 */
export async function askAboutPickedLot(lotId: string): Promise<(() => Promise<void>) | null> {
  await useWarehouseStore.getState().fetchPickingLists()
  const { pickingLists, pickingListItems, deletePickingItem } = useWarehouseStore.getState()
  const keep = async () => {}
  const listOf = (id: string) => pickingLists.find((l) => l.id === id)
  const active = pickingListItems.filter((item) => {
    if (item.inventory_entry_id !== lotId) return false
    const status = listOf(item.picking_list_id)?.status
    return status === 'draft' || status === 'in_progress'
  })
  if (active.length === 0) return keep

  const names = [...new Set(active.map((item) => listOf(item.picking_list_id)?.title ?? tr('Đơn lấy hàng')))].join(', ')
  return new Promise((resolve) => {
    Alert.alert(tr('Lô đang trong đơn lấy hàng'), tr('Lô này đang có trong: {names}. Bạn muốn làm gì?', { names }), [
      { text: tr('Huỷ'), style: 'cancel', onPress: () => resolve(null) },
      { text: tr('Giữ nguyên trong đơn'), onPress: () => resolve(keep) },
      {
        text: tr('Xóa khỏi đơn lấy hàng'),
        style: 'destructive',
        onPress: () =>
          resolve(async () => {
            for (const item of active) await deletePickingItem(item.id)
          }),
      },
    ])
  })
}

/** The same question for the editor, which removes the items straight away. */
async function confirmEmptyingPickedLot(lotId: string): Promise<boolean> {
  const apply = await askAboutPickedLot(lotId)
  if (!apply) return false
  await apply()
  return true
}

export function useLotEditor({ onSaved, onReview }: LotEditorOptions) {
  const [draft, setDraft] = useState<Draft | null>(null)

  function open(lot: InventoryEntry, scannedBarcode?: string) {
    setDraft({
      lotId: lot.id,
      quantity: String(lot.quantity_boxes),
      openedQuantity: lot.quantity_boxes,
      expiry: isoExpiryToDisplay(lot.expiry_date),
      notes: lot.notes ?? '',
      barcode: scannedBarcode ?? lot.barcode ?? '',
      isSpecial: lot.is_special ?? false,
      snapshot: lot.updated_at ?? '',
    })
  }

  const close = () => setDraft(null)

  function set(fields: Partial<Omit<Draft, 'lotId' | 'openedQuantity'>>) {
    setDraft((current) => (current ? { ...current, ...fields } : current))
  }

  async function save(lot: InventoryEntry, locationType: Location['type']) {
    if (!draft || draft.lotId !== lot.id) return
    const unit = qtyUnitForLocationType(locationType)
    const quantity = Number(draft.quantity)
    if (!Number.isFinite(quantity) || quantity < 0 || quantity !== Math.floor(quantity)) {
      Alert.alert(tr('Số {unit} không hợp lệ', { unit }), tr('Số {unit} phải là số nguyên lớn hơn hoặc bằng 0.', { unit }))
      return
    }
    const expiry = checkExpiryInput(draft.expiry)
    if (expiry.error !== null) {
      Alert.alert(tr('Hạn không hợp lệ'), expiry.error)
      return
    }
    const openedQuantity = draft.openedQuantity
    const quantityChanged = quantity !== openedQuantity
    if (quantityChanged && quantity === 0 && !(await confirmEmptyingPickedLot(lot.id))) return

    const store = useWarehouseStore.getState()
    const barcode = draft.barcode.trim()
    // Discount is not here: it has its own box, so this save can never overwrite it.
    const patch = buildLotPatch({
      quantity,
      expiryIso: expiry.iso,
      notes: draft.notes,
      barcode,
      isSpecial: draft.isSpecial,
      locationType,
    })
    // An untouched quantity is left out, so a write-off made meanwhile stays.
    if (!quantityChanged) delete patch.quantity_boxes

    /** `expected` is the quantity the server must still hold for a new one to be saved. */
    async function write(expected: number) {
      if (quantityChanged) {
        const { status } = await store.updateLotIfQuantity(lot.id, patch, expected)
        if (status !== 'saved') {
          Alert.alert(
            tr('Chưa lưu'),
            status === 'conflict'
              ? tr('Số {unit} của lô vừa thay đổi. Kiểm tra lại rồi sửa.', { unit })
              : status === 'gone'
                ? tr('Lô này đã bị xoá.')
                : tr('Không lưu được. Kiểm tra mạng và thử lại.'),
          )
          if (status !== 'error') {
            close()
            onReview()
          }
          return
        }
      } else {
        const { error } = await store.updateInventoryEntry(lot.id, patch)
        if (error) {
          // The form stays open so the change can be sent again.
          Alert.alert(tr('Chưa lưu'), error)
          return
        }
      }
      if (barcode) await store.upsertProductBarcode(lot.product_id, barcode)
      // The new timestamp, so editing again does not report our own change.
      let updatedAt = new Date().toISOString()
      let current: { quantity_boxes?: number } = {}
      try {
        const { data } = await supabase
          .from('inventory_entries')
          .select('updated_at, quantity_boxes')
          .eq('id', lot.id)
          .maybeSingle()
        if (data?.updated_at) updatedAt = data.updated_at
        if (typeof data?.quantity_boxes === 'number') current = { quantity_boxes: data.quantity_boxes }
      } catch {
        // keep the fallback
      }
      close()
      await onSaved(lot.id, { ...patch, ...current, updated_at: updatedAt })
    }

    if (barcode) {
      const conflicting = await store.checkBarcodeConflict(barcode, lot.product_id)
      if (conflicting) {
        Alert.alert(
          tr('Mã vạch đã tồn tại'),
          tr('Mã vạch "{barcode}" đã thuộc về sản phẩm "{name}".', { barcode, name: conflicting.name }),
          [{ text: 'OK' }],
        )
        void store.logBarcodeConflict(
          barcode,
          lot.product_id,
          conflicting.id,
          lot.product?.name ?? '',
          conflicting.name,
        )
        return
      }
    }

    const { hasConflict, changedByName } = await checkConflict('inventory_entries', lot.id, draft.snapshot)
    if (hasConflict) {
      // Overwriting a quantity is a choice made against the number shown here.
      let expected = openedQuantity
      let stockNow = ''
      if (quantityChanged) {
        const { data } = await supabase
          .from('inventory_entries')
          .select('quantity_boxes')
          .eq('id', lot.id)
          .maybeSingle()
        if (typeof data?.quantity_boxes === 'number') {
          expected = data.quantity_boxes
          stockNow = tr('\nTồn hiện tại: {expected} {unit}, ghi đè sẽ đặt thành {quantity}.', { expected, unit, quantity })
        }
      }
      Alert.alert(
        tr('Có xung đột'),
        tr('Lô này vừa được {v} cập nhật.{stockNow}\nBạn có muốn ghi đè không?', { v: changedByName ?? tr('người khác'), stockNow }),
        [
          {
            text: tr('Xem lại'),
            style: 'cancel',
            onPress: () => {
              close()
              onReview()
            },
          },
          { text: tr('Ghi đè'), style: 'destructive', onPress: () => void write(expected) },
        ],
      )
      return
    }

    await write(openedQuantity)
  }

  return { draft, open, close, set, save }
}

export type LotEditorState = ReturnType<typeof useLotEditor>

export function LotEditFields({
  editor,
  lot,
  locationType,
  productName,
  onDiscountSaved,
}: {
  editor: LotEditorState
  lot: InventoryEntry
  locationType: Location['type']
  productName: string
  onDiscountSaved: (current: SavedDiscount) => void | Promise<void>
}) {
  useLang()
  const navigation = useNavigation<any>()
  const { colors } = useThemeStore()
  const levels = useDiscountSettingsStore((s) => s.levels)
  const [discountOpen, setDiscountOpen] = useState(false)
  const { draft, set } = editor
  if (!draft || draft.lotId !== lot.id) return null

  const unit = qtyUnitForLocationType(locationType)
  const inputStyle = [styles.input, { backgroundColor: colors.card, color: colors.text, borderColor: colors.border }]

  return (
    <View style={[styles.box, { borderColor: colors.border, backgroundColor: colors.bg }]}>
      <Text style={[styles.label, { color: colors.sub }]}>{tr('Số {unit}', { unit })}</Text>
      <TextInput
        testID="lot-quantity"
        style={inputStyle}
        keyboardType="numeric"
        value={draft.quantity}
        onChangeText={(quantity) => set({ quantity })}
        placeholder="1"
        placeholderTextColor={colors.sub}
        maxLength={6}
      />

      <Text style={[styles.label, { color: colors.sub }]}>{tr('Hạn sử dụng (DD/MM/YYYY hoặc MM/YYYY)')}</Text>
      <ExpiryDateField inputStyle={inputStyle} value={draft.expiry} onChangeText={(expiry) => set({ expiry })} />

      <Text style={[styles.label, { color: colors.sub }]}>{tr('Ghi chú')}</Text>
      <TextInput
        style={inputStyle}
        value={draft.notes}
        onChangeText={(notes) => set({ notes })}
        placeholder="Optional"
        placeholderTextColor={colors.sub}
        maxLength={500}
      />

      <Text style={[styles.label, { color: colors.sub }]}>{tr('Barcode lô')}</Text>
      <View style={styles.barcodeRow}>
        <TextInput
          style={[inputStyle, styles.barcodeInput]}
          value={draft.barcode}
          onChangeText={(barcode) => set({ barcode })}
          placeholder="Optional"
          placeholderTextColor={colors.sub}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={50}
        />
        <TouchableOpacity
          style={[styles.scanBtn, { backgroundColor: colors.accent }]}
          onPress={() =>
            navigation.navigate('BarcodeScanner', {
              mode: 'search',
              onScanFillBarcode: (barcode: string) => set({ barcode: barcode.trim() }),
            })
          }
        >
          <Text style={{ color: colors.card, fontSize: 16 }}>📷</Text>
        </TouchableOpacity>
      </View>

      {locationType === 'market' ? (
        <>
          <View style={styles.row}>
            <Text style={[styles.rowLabel, { color: colors.text }]}>{tr('Hàng đặc biệt')}</Text>
            <Switch
              value={draft.isSpecial}
              onValueChange={(isSpecial) => set({ isSpecial })}
              trackColor={{ false: colors.border, true: '#22C55E' }}
            />
          </View>
          <View style={styles.row}>
            <Text style={[styles.rowLabel, { color: colors.text }]}>{tr('Giảm giá: {v}', { v: describeDiscount(lot) })}</Text>
            <TouchableOpacity
              style={[styles.discountBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
              onPress={() => setDiscountOpen(true)}
              accessibilityLabel={tr('Sửa giảm giá')}
            >
              <Text style={{ color: colors.text, fontWeight: '600' }}>{tr('Sửa')}</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : null}

      <View style={styles.actions}>
        <TouchableOpacity style={[styles.action, { backgroundColor: colors.card }]} onPress={editor.close}>
          <Text style={{ color: colors.sub }}>{tr('Huỷ')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.action, { backgroundColor: colors.accent }]}
          onPress={() => void editor.save(lot, locationType)}
        >
          <Text style={{ color: colors.card, fontWeight: '700' }}>{tr('Lưu')}</Text>
        </TouchableOpacity>
      </View>

      <DiscountSheet
        target={
          discountOpen
            ? {
                lotId: lot.id,
                productName,
                detail: `${lot.quantity_boxes} ${qtyUnitForLocationType(locationType, lot.quantity_boxes)}${lot.expiry_date ? tr(' · Hạn {v}', { v: isoExpiryToDisplay(lot.expiry_date) }) : ''}`,
                lot,
                suggestion: suggestDiscount({ lot, product: lot.product, locationType, levels }),
              }
            : null
        }
        onClose={() => setDiscountOpen(false)}
        onSaved={(current) => {
          // Our own change: the lot editor must not report it as someone else's.
          set({ snapshot: current.updated_at ?? draft.snapshot })
          void onDiscountSaved(current)
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 8 },
  label: { fontSize: 12, marginBottom: 4 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, marginBottom: 8 },
  barcodeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  barcodeInput: { flex: 1, marginBottom: 0 },
  scanBtn: { width: 40, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
  rowLabel: { fontSize: 14, flex: 1 },
  discountBtn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 7 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  action: { borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10 },
})
