import { useCallback, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Platform,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect, useNavigation } from '@react-navigation/native'
import { useThemeStore } from '../stores/themeStore'
import { useIsAdmin } from '../stores/authStore'
import { supabase } from '../lib/supabase'
import {
  bootstrapExpiryNotifications,
  type AppSettings,
} from '../lib/notifications'
import { tr, useLang } from '../utils/i18n'

/** F35: expiry notification settings. */
export default function ExpiryAlertScreen() {
  useLang()
  const navigation = useNavigation<any>()
  const { colors } = useThemeStore()
  const isAdmin = useIsAdmin()

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [hourDraft, setHourDraft] = useState('11')
  const [minuteDraft, setMinuteDraft] = useState('00')

  const lastFetchRef = useRef(0)
  const FOCUS_FETCH_TTL_MS = 30_000

  const loadSettings = useCallback(async () => {
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('app_settings')
        .select('id, notification_enabled, notification_time, updated_at')
        .limit(1)
        .maybeSingle()

      if (error) {
        if (__DEV__) console.error('[ExpiryAlert] fetch app_settings:', error)
        lastFetchRef.current = 0
        Alert.alert(tr('Lỗi'), tr('Không tải được cài đặt thông báo.'))
      } else if (data) {
        const row = data as AppSettings
        setSettings(row)
        const [h, m] = (row.notification_time || '11:00').split(':')
        setHourDraft(h?.padStart(2, '0') ?? '11')
        setMinuteDraft(m?.padStart(2, '0') ?? '00')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      const now = Date.now()
      if (now - lastFetchRef.current < FOCUS_FETCH_TTL_MS) return
      lastFetchRef.current = now
      void loadSettings()
    }, [loadSettings]),
  )

  async function persistAndReschedule(patch: {
    notification_enabled?: boolean
    notification_time?: string
  }) {
    if (!settings || !isAdmin || saving) return
    setSaving(true)
    try {
      const { data, error } = await supabase
        .from('app_settings')
        .update(patch)
        .eq('id', settings.id)
        .select('id, notification_enabled, notification_time, updated_at')
        .maybeSingle()

      if (error || !data) {
        if (__DEV__) console.error('[ExpiryAlert] update app_settings:', error)
        Alert.alert(tr('Lỗi'), tr('Không lưu được cài đặt. Kiểm tra quyền quản lý.'))
        return
      }

      const row = data as AppSettings
      setSettings(row)
      const [h, m] = (row.notification_time || '11:00').split(':')
      setHourDraft(h?.padStart(2, '0') ?? '11')
      setMinuteDraft(m?.padStart(2, '0') ?? '00')

      await bootstrapExpiryNotifications()
    } finally {
      setSaving(false)
    }
  }

  function handleToggle(value: boolean) {
    if (!isAdmin) return
    void persistAndReschedule({ notification_enabled: value })
  }

  function commitTime() {
    if (!isAdmin || !settings) return
    const h = parseInt(hourDraft, 10)
    const m = parseInt(minuteDraft, 10)
    if (
      Number.isNaN(h) ||
      Number.isNaN(m) ||
      h < 0 ||
      h > 23 ||
      m < 0 ||
      m > 59
    ) {
      Alert.alert(tr('Giờ không hợp lệ'), tr('Nhập giờ 00–23 và phút 00–59.'))
      const [oh, om] = (settings.notification_time || '11:00').split(':')
      setHourDraft(oh?.padStart(2, '0') ?? '11')
      setMinuteDraft(om?.padStart(2, '0') ?? '00')
      return
    }
    const next = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    if (next === settings.notification_time) return
    void persistAndReschedule({ notification_time: next })
  }

  // An element (not a component) so the time input keeps focus across re-renders.
  const listHeader = (
    <>
      <Text style={[styles.note, { color: colors.sub }]}>
        {tr('Thông báo tự động về hàng hết hạn:\n• Mỗi ngày một thông báo: quá hạn, hết hạn hôm nay, sắp hết hạn\n• Thứ Hai: thêm số lô hết hạn trong 7 ngày tới\n• Ngày 1: thêm số lô hết hạn trong tháng\nKhông còn lô nào cần nhắc thì không báo.\n\nLịch nhắc được đặt cho 30 ngày tới từ dữ liệu lần mở app gần nhất.')}
      </Text>

      <View
        style={[
          styles.row,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <View style={styles.rowLabel}>
          <Text style={[styles.label, { color: colors.text }]}>
            {tr('Bật thông báo hết hạn')}
          </Text>
          {!isAdmin ? (
            <Text style={[styles.hint, { color: colors.sub }]}>
              {tr('(Chỉ quản lý thay đổi)')}
            </Text>
          ) : null}
        </View>
        <Switch
          value={settings?.notification_enabled ?? false}
          onValueChange={handleToggle}
          disabled={!isAdmin || saving}
          trackColor={{ false: '#ccc', true: colors.accent }}
          thumbColor="#fff"
        />
      </View>

      <View
        style={[
          styles.timeCard,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <Text style={[styles.label, { color: colors.text }]}>
          {tr('Giờ thông báo hàng ngày')}
        </Text>
        {!isAdmin ? (
          <Text style={[styles.hint, { color: colors.sub }]}>
            {tr('(Chỉ quản lý thay đổi)')}
          </Text>
        ) : null}
        <View style={styles.timeRow}>
          <TextInput
            style={[
              styles.timeInput,
              {
                color: colors.text,
                borderColor: colors.border,
                backgroundColor: colors.bg,
                opacity: isAdmin ? 1 : 0.5,
              },
            ]}
            value={hourDraft}
            onChangeText={setHourDraft}
            onBlur={commitTime}
            keyboardType="number-pad"
            maxLength={2}
            editable={isAdmin && !saving}
            placeholder="11"
            placeholderTextColor={colors.sub}
          />
          <Text style={[styles.colon, { color: colors.text }]}>:</Text>
          <TextInput
            style={[
              styles.timeInput,
              {
                color: colors.text,
                borderColor: colors.border,
                backgroundColor: colors.bg,
                opacity: isAdmin ? 1 : 0.5,
              },
            ]}
            value={minuteDraft}
            onChangeText={setMinuteDraft}
            onBlur={commitTime}
            keyboardType="number-pad"
            maxLength={2}
            editable={isAdmin && !saving}
            placeholder="00"
            placeholderTextColor={colors.sub}
          />
          {isAdmin ? (
            <TouchableOpacity
              style={[styles.saveBtn, { backgroundColor: colors.accent }]}
              onPress={commitTime}
              disabled={saving}
            >
              <Text style={{ color: colors.card, fontWeight: '700' }}>
                {tr('Lưu giờ')}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <Text style={[styles.note, { color: colors.sub }]}>{tr('Danh sách hàng hết hạn nằm ở tab «Hôm nay».')}</Text>
    </>
  )

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          {tr('⏰ Thông báo hết hạn')}
        </Text>
        <TouchableOpacity
          style={[styles.backBtn, { backgroundColor: colors.card }]}
          onPress={() => navigation.goBack()}
        >
          <Text style={{ color: colors.sub }}>{tr('Đóng')}</Text>
        </TouchableOpacity>
      </View>

      {loading && !settings ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={colors.accent} />
      ) : (
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {listHeader}
        </ScrollView>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    paddingTop: Platform.OS === 'android' ? 16 : 12,
  },
  title: { fontSize: 17, fontWeight: '700', flex: 1, marginRight: 8 },
  backBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  scroll: { paddingHorizontal: 16, paddingBottom: 32 },
  note: {
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  rowLabel: { flex: 1, marginRight: 12 },
  label: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 12, marginTop: 4 },
  timeCard: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 12,
    gap: 8,
  },
  timeInput: {
    width: 52,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 8,
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '600',
  },
  colon: { fontSize: 20, fontWeight: '700' },
  saveBtn: {
    marginLeft: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
  },
})
