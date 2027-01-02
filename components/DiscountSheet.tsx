import { useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'

import { useThemeStore } from '../stores/themeStore'
import { useWarehouseStore } from '../stores/warehouseStore'
import type { DiscountLot, DiscountSuggestion } from '../utils/discountSuggestion'
import {
  describeDiscount,
  discountValueOf,
  initialPercentText,
  parsePercentInput,
  type DiscountValue,
} from '../utils/discountEdit'
import { tr, useLang } from '../utils/i18n'

export type DiscountTarget = {
  lotId: string
  productName: string
  /** Which lot: place, date, quantity. */
  detail: string
  lot: DiscountLot
  suggestion?: DiscountSuggestion | null
}

export type SavedDiscount = { is_price_reduced?: boolean; discount_percent?: number | null; updated_at?: string }

type Props = {
  /** Null when closed. */
  target: DiscountTarget | null
  onClose: () => void
  onSaved?: (current: SavedDiscount) => void
}

/** The one place a lot's discount is edited. Nothing is saved until «Xác nhận». */
export default function DiscountSheet({ target, ...props }: Props) {
  useLang()
  if (!target) return null
  return <Sheet key={target.lotId} target={target} {...props} />
}

function Sheet({ target, onClose, onSaved }: Props & { target: DiscountTarget }) {
  useLang()
  const { colors } = useThemeStore()
  const saveDiscount = useWarehouseStore((s) => s.saveDiscount)
  /** What the user is looking at; the save is refused if the lot no longer matches it. */
  const [shown, setShown] = useState<DiscountValue>(() => discountValueOf(target.lot))
  const [text, setText] = useState(() => initialPercentText(target.lot, target.suggestion))
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save(next: DiscountValue) {
    setSaving(true)
    setMessage(null)
    const result = await saveDiscount(target.lotId, next, shown)
    setSaving(false)

    if (result.status === 'saved') {
      onSaved?.(result.current)
      onClose()
    } else if (result.status === 'conflict') {
      const current = result.current
      setShown(discountValueOf(current))
      // Show the other person's %, so confirming again does not replace it by itself.
      setText(initialPercentText(current, current.is_price_reduced ? null : target.suggestion))
      setMessage(
        tr('Người khác vừa đổi lô này thành «{v}». Chưa lưu gì. Kiểm tra lại rồi bấm Xác nhận.', { v: describeDiscount(current) }),
      )
    } else if (result.status === 'empty' || result.status === 'gone') {
      Alert.alert(tr('Chưa lưu'), tr('Lô này vừa hết hàng hoặc đã bị xoá.'))
      onClose()
    } else {
      setMessage(tr('Không lưu được. Kiểm tra mạng và quyền rồi thử lại.'))
    }
  }

  function confirm() {
    const input = parsePercentInput(text)
    if (input.error !== null) {
      setMessage(input.error)
      return
    }
    void save({ is_price_reduced: true, discount_percent: input.percent })
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity activeOpacity={1} style={[styles.sheet, { backgroundColor: colors.card }]} onPress={() => {}}>
          <Text style={[styles.title, { color: colors.text }]}>{tr('Giảm giá')}</Text>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
            {target.productName}
          </Text>
          <Text style={[styles.sub, { color: colors.sub }]}>{target.detail}</Text>
          <Text style={[styles.sub, { color: colors.sub }]}>
            {tr('Hiện tại: {v}', { v: describeDiscount({ ...target.lot, ...shown }) })}
          </Text>

          <View style={styles.inputRow}>
            <TextInput
              testID="discount-percent"
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.bg }]}
              value={text}
              onChangeText={setText}
              keyboardType="numeric"
              placeholder="0–100"
              placeholderTextColor={colors.sub}
              maxLength={5}
              selectTextOnFocus
            />
            <Text style={{ color: colors.sub, fontSize: 18 }}>%</Text>
          </View>

          {message ? <Text style={[styles.message, { color: colors.statusExpired }]}>{message}</Text> : null}

          <View style={styles.buttons}>
            <TouchableOpacity style={[styles.button, { backgroundColor: colors.border }]} onPress={onClose}>
              <Text style={{ color: colors.text, fontWeight: '600' }}>{tr('Huỷ')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, { backgroundColor: colors.accent }]}
              onPress={confirm}
              disabled={saving}
            >
              {saving ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={{ color: '#fff', fontWeight: '700' }}>{tr('Xác nhận')}</Text>
              )}
            </TouchableOpacity>
          </View>
          {shown.is_price_reduced ? (
            <TouchableOpacity
              style={styles.remove}
              onPress={() => void save({ is_price_reduced: false, discount_percent: null })}
              disabled={saving}
            >
              <Text style={{ color: colors.sub }}>{tr('Bỏ giảm giá')}</Text>
            </TouchableOpacity>
          ) : null}
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', alignItems: 'center' },
  sheet: { width: 300, borderRadius: 14, padding: 20, gap: 6 },
  title: { fontSize: 17, fontWeight: '700' },
  name: { fontSize: 14, fontWeight: '600' },
  sub: { fontSize: 12 },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  input: {
    flex: 1,
    minWidth: 0,
    height: 48,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  message: { fontSize: 13 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 10 },
  button: { flex: 1, height: 44, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  remove: { alignItems: 'center', paddingVertical: 8 },
})
