import { useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'

import { askAboutPickedLot } from './LotEditor'
import { useThemeStore } from '../stores/themeStore'
import { useWarehouseStore } from '../stores/warehouseStore'
import { newRequestId, parseWriteOffQuantity, WRITE_OFF_REASONS, type WriteOffReason } from '../utils/writeOff'
import { tr, useLang } from '../utils/i18n'

export type WriteOffTarget = {
  lotId: string
  productName: string
  /** Which lot: place, date. */
  detail: string
  unit: string
  zoneId: string
  quantity: number
  /** Preselected when the lot's state already tells it. */
  reason?: WriteOffReason | null
}

type Props = {
  /** Null when closed. */
  target: WriteOffTarget | null
  onClose: () => void
  /** The lot may have changed: reload what is on screen. */
  onChanged: () => void
}

/** Records that part of a lot was thrown away. Nothing is saved until «Ghi huỷ». */
export default function WriteOffSheet({ target, ...props }: Props) {
  useLang()
  if (!target) return null
  return <Sheet key={target.lotId} target={target} {...props} />
}

function Sheet({ target, onClose, onChanged }: Props & { target: WriteOffTarget }) {
  useLang()
  const { colors } = useThemeStore()
  /** One id per attempt, kept for retries so a lost reply cannot deduct twice. */
  const [requestId, setRequestId] = useState(() => newRequestId())
  const [available, setAvailable] = useState(target.quantity)
  const [text, setText] = useState('')
  const [reason, setReason] = useState<WriteOffReason | null>(target.reason ?? null)
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  /** The last send got no reply: only the same send may be repeated. */
  const [unsure, setUnsure] = useState(false)
  const busy = useRef(false)

  function close() {
    if (busy.current) return
    if (unsure) {
      Alert.alert(tr('Chưa rõ đã ghi hay chưa'), tr('Kiểm tra số tồn và Báo cáo thất thoát trước khi ghi huỷ lại.'))
      onChanged()
    }
    onClose()
  }

  function finish(title: string, body: string) {
    Alert.alert(title, body)
    onChanged()
    onClose()
  }

  async function send() {
    const input = parseWriteOffQuantity(text, available)
    if (input.error !== null) {
      setMessage(input.error)
      return
    }
    if (!reason) {
      setMessage(tr('Chọn lý do huỷ.'))
      return
    }

    const afterEmptying = input.quantity === available ? await askAboutPickedLot(target.lotId) : undefined
    if (afterEmptying === null) return

    setSaving(true)
    setMessage(null)
    const result = await useWarehouseStore.getState().writeOffLot({
      requestId,
      lotId: target.lotId,
      quantity: input.quantity,
      reason,
      shown: { zone_id: target.zoneId, quantity_boxes: available },
    })
    setSaving(false)
    setUnsure(result.status === 'unknown')

    if (result.status === 'saved') {
      await afterEmptying?.()
      onChanged()
      onClose()
    } else if (result.status === 'conflict' || result.status === 'not_enough') {
      setAvailable(result.quantity)
      setRequestId(newRequestId())
      setMessage(tr('Lô vừa thay đổi, hiện còn {quantity} {unit}. Chưa ghi gì. Kiểm tra rồi bấm lại.', { quantity: result.quantity, unit: target.unit }))
      onChanged()
    } else if (result.status === 'moved') {
      finish(tr('Chưa ghi'), tr('Lô vừa được chuyển sang ô khác. Mở lại lô rồi ghi huỷ.'))
    } else if (result.status === 'gone') {
      finish(tr('Chưa ghi'), tr('Lô này đã bị xoá.'))
    } else if (result.status === 'missing') {
      finish(tr('Chưa dùng được ghi huỷ'), tr('Database chưa được cài phần ghi huỷ. Số tồn không đổi.'))
    } else if (result.status === 'forbidden') {
      finish(tr('Chưa ghi'), tr('Bạn không có quyền thực hiện thao tác này.'))
    } else if (result.status === 'unknown') {
      setMessage(tr('Không nhận được phản hồi. Kiểm tra mạng rồi bấm «Gửi lại» — sẽ không bị trừ hai lần.'))
    } else {
      setRequestId(newRequestId())
      setMessage(tr('Không ghi được. Thử lại.'))
    }
  }

  /** One send at a time, whatever the taps. */
  async function submit() {
    if (busy.current) return
    busy.current = true
    try {
      await send()
    } finally {
      busy.current = false
    }
  }

  const locked = saving || unsure

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheet, { backgroundColor: colors.card }]}>
          <Text style={[styles.title, { color: colors.text }]}>{tr('Huỷ hàng')}</Text>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
            {target.productName}
          </Text>
          <Text style={[styles.sub, { color: colors.sub }]}>{target.detail}</Text>
          <Text style={[styles.sub, { color: colors.sub }]}>
            {tr('Đang còn: {available} {unit}', { available, unit: target.unit })}
          </Text>

          <View style={styles.inputRow}>
            <TextInput
              testID="write-off-quantity"
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.bg }]}
              value={text}
              onChangeText={setText}
              editable={!locked}
              keyboardType="numeric"
              placeholder={tr('Số {unit} huỷ', { unit: target.unit })}
              placeholderTextColor={colors.sub}
              maxLength={6}
            />
            <TouchableOpacity
              style={[styles.all, { borderColor: colors.border }]}
              onPress={() => setText(String(available))}
              disabled={locked}
            >
              <Text style={{ color: colors.text }}>{tr('Tất cả')}</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.reasons}>
            {WRITE_OFF_REASONS.map(({ key, label }) => {
              const active = reason === key
              return (
                <TouchableOpacity
                  key={key}
                  style={[
                    styles.reason,
                    {
                      backgroundColor: active ? colors.accent : colors.bg,
                      borderColor: active ? colors.accent : colors.border,
                    },
                  ]}
                  onPress={() => setReason(key)}
                  disabled={locked}
                  accessibilityState={{ selected: active }}
                >
                  <Text style={{ color: active ? '#FFFFFF' : colors.text, fontWeight: '600' }}>{label}</Text>
                </TouchableOpacity>
              )
            })}
          </View>

          {message ? <Text style={[styles.message, { color: colors.statusExpired }]}>{message}</Text> : null}

          <View style={styles.buttons}>
            <TouchableOpacity style={[styles.button, { backgroundColor: colors.border }]} onPress={close}>
              <Text style={{ color: colors.text, fontWeight: '600' }}>{tr('Đóng')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, { backgroundColor: colors.accent }]}
              onPress={() => void submit()}
              disabled={saving}
            >
              {saving ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={{ color: '#fff', fontWeight: '700' }}>{unsure ? tr('Gửi lại') : tr('Ghi huỷ')}</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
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
  input: { flex: 1, minWidth: 0, height: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, fontSize: 16 },
  all: { height: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, justifyContent: 'center' },
  reasons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  reason: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 9 },
  message: { fontSize: 13 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 10 },
  button: { flex: 1, height: 44, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
})
