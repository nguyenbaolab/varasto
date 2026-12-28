import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  SectionList,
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
import { fetchAllRows } from '../utils/fetchAllRows'
import {
  bootstrapExpiryNotifications,
  type AppSettings,
} from '../lib/notifications'
import {
  buildExpirySections,
  collectExpiryItems,
  countByLocationType,
  formatWhMarketLabel,
  type ExpiringEntryItem,
  type ExpirySectionKey,
} from '../utils/expiryCountUtils'
import { EXPIRY_STATUS_LABELS, type AlertStatus } from '../utils/lotStatus'
import { useTodayKey } from '../lib/useTodayKey'
import { isoExpiryToDisplay } from '../utils/dateUtils'
import type { InventoryEntry, Location, Product, Zone } from '../types'
import ImageViewerModal from '../components/ImageViewerModal'
import ProductImage from '../components/ProductImage'

const SECTION_DEFS: { key: ExpirySectionKey; label: string }[] = [
  { key: 'expired', label: 'Quá hạn' },
  { key: 'today', label: 'Hết hạn hôm nay' },
  { key: 'day1', label: '1 ngày tới' },
  { key: 'day2', label: '2 ngày tới' },
  { key: 'day3', label: '3 ngày tới' },
  { key: 'week', label: 'Tuần này (4–7 ngày tới)' },
  { key: 'month', label: 'Tháng này (còn lại)' },
  { key: 'later', label: 'Sắp hết hạn sau tháng này' },
]

const SUMMARY_STATUSES: AlertStatus[] = ['expired', 'today', 'soon']

/** F35 Done — cài đặt thông báo + 6 section danh sách hết hạn. */
export default function ExpiryAlertScreen() {
  const navigation = useNavigation<any>()
  const { colors } = useThemeStore()
  const isAdmin = useIsAdmin()

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [hourDraft, setHourDraft] = useState('11')
  const [minuteDraft, setMinuteDraft] = useState('00')

  const [inventoryEntries, setInventoryEntries] = useState<InventoryEntry[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [allLocations, setAllLocations] = useState<Location[]>([])
  const [zones, setZones] = useState<Zone[]>([])
  const [dataReady, setDataReady] = useState(false)

  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>(
    {},
  )
  /** Tap-to-zoom ảnh SP */
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null)

  const lastFetchRef = useRef(0)
  const FOCUS_FETCH_TTL_MS = 30_000

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [settingsRes, entriesRes, productsRes, locationsRes, zonesRes] =
        await Promise.all([
          supabase
            .from('app_settings')
            .select('id, notification_enabled, notification_time, updated_at')
            .limit(1)
            .maybeSingle(),
          fetchAllRows<InventoryEntry>((countOption) =>
            supabase.from('inventory_entries').select('*', countOption),
          ),
          fetchAllRows<Product>((countOption) =>
            supabase.from('products').select('*', countOption).eq('is_archived', false),
          ),
          supabase.from('locations').select('*'),
          supabase.from('zones').select('*'),
        ])

      if (settingsRes.error) {
        if (__DEV__) console.error('[ExpiryAlert] fetch app_settings:', settingsRes.error)
        Alert.alert('Lỗi', 'Không tải được cài đặt thông báo.')
      } else if (settingsRes.data) {
        const row = settingsRes.data as AppSettings
        setSettings(row)
        const [h, m] = (row.notification_time || '11:00').split(':')
        setHourDraft(h?.padStart(2, '0') ?? '11')
        setMinuteDraft(m?.padStart(2, '0') ?? '00')
      }

      const loadError =
        entriesRes.error ?? productsRes.error ?? locationsRes.error ?? zonesRes.error
      if (loadError) {
        if (__DEV__) console.error('[ExpiryAlert] fetch data:', loadError)
        // Không hiện danh sách tải dở; giữ dữ liệu cũ và cho tải lại ngay.
        lastFetchRef.current = 0
        Alert.alert('Lỗi', 'Không tải được đủ danh sách hàng hết hạn. Mở lại màn hình để thử lại.')
        return
      }

      setInventoryEntries(entriesRes.data ?? [])
      setProducts(productsRes.data ?? [])
      setAllLocations((locationsRes.data ?? []) as Location[])
      setZones((zonesRes.data ?? []) as Zone[])
      setDataReady(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      const now = Date.now()
      if (now - lastFetchRef.current < FOCUS_FETCH_TTL_MS) return
      lastFetchRef.current = now
      void loadAll()
    }, [loadAll]),
  )

  const today = useTodayKey()

  const items = useMemo(
    () =>
      dataReady
        ? collectExpiryItems(inventoryEntries, products, allLocations, zones, today)
        : [],
    [dataReady, inventoryEntries, products, allLocations, zones, today],
  )

  const sectionLists = useMemo(() => buildExpirySections(items, today), [items, today])

  const sections = useMemo(() => {
    return SECTION_DEFS.map((def) => {
      const entries = sectionLists[def.key]
      const counts = countByLocationType(entries)
      const labelCounts = formatWhMarketLabel(counts.warehouse, counts.market)
      return { ...def, entries, subtitle: labelCounts ?? 'Không có' }
    })
  }, [sectionLists])

  /** Cùng cách đếm với Dashboard, tab Thông báo và thông báo trên máy. */
  const statusCounts = useMemo(() => {
    const counts = { expired: 0, today: 0, soon: 0 }
    for (const item of items) {
      if (item.status !== 'ok') counts[item.status] += 1
    }
    return counts
  }, [items])

  const allEmpty = useMemo(
    () => sections.every((s) => s.entries.length === 0),
    [sections],
  )

  // Default expand: mở nếu có entries (reset mỗi lần data load)
  useEffect(() => {
    if (!dataReady) return
    setExpandedSections(
      Object.fromEntries(SECTION_DEFS.map((def) => [def.key, sectionLists[def.key].length > 0])),
    )
  }, [dataReady, sectionLists])

  function toggleSection(key: string) {
    setExpandedSections((prev) => ({ ...prev, [key]: !prev[key] }))
  }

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
        Alert.alert('Lỗi', 'Không lưu được cài đặt. Kiểm tra quyền quản lý.')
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
      Alert.alert('Giờ không hợp lệ', 'Nhập giờ 00–23 và phút 00–59.')
      const [oh, om] = (settings.notification_time || '11:00').split(':')
      setHourDraft(oh?.padStart(2, '0') ?? '11')
      setMinuteDraft(om?.padStart(2, '0') ?? '00')
      return
    }
    const next = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    if (next === settings.notification_time) return
    void persistAndReschedule({ notification_time: next })
  }

  function renderEntryCard(item: ExpiringEntryItem) {
    const qtyLabel =
      item.locationType === 'warehouse'
        ? `${item.quantityBoxes} thùng`
        : `${item.quantityBoxes} SP`
    const expiryDisplay = isoExpiryToDisplay(item.expiryDate) || item.expiryDate
    const expiryColor = {
      expired: colors.statusExpired,
      today: colors.statusToday,
      soon: colors.statusWarning,
      ok: colors.sub,
    }[item.status]

    return (
      <TouchableOpacity
        key={item.entryId}
        style={[
          styles.entryCard,
          { backgroundColor: colors.bg, borderColor: colors.border },
        ]}
        activeOpacity={0.75}
        onPress={() =>
          navigation.navigate('ProductDetail', { productId: item.productId })
        }
      >
        {item.productImageUrl ? (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => setZoomImageUrl(item.productImageUrl)}
          >
            <ProductImage uri={item.productImageUrl} style={styles.thumb} />
          </TouchableOpacity>
        ) : (
          <View style={[styles.thumb, { backgroundColor: colors.border }]} />
        )}
        <View style={styles.entryBody}>
          <View style={styles.entryTopRow}>
            <Text
              style={[styles.entryName, { color: colors.text }]}
              numberOfLines={2}
            >
              {item.productName}
            </Text>
            <Text style={[styles.entryQty, { color: colors.text }]}>{qtyLabel}</Text>
          </View>
          <View style={styles.entryMidRow}>
            <Text style={[styles.entryMeta, { color: colors.sub }]} numberOfLines={1}>
              {item.zoneName} — Tầng {item.tier}
            </Text>
            <Text style={[styles.entryExpiry, { color: expiryColor }]}>
              {expiryDisplay}
            </Text>
          </View>
          <View style={styles.entryBottomRow}>
            <Text style={[styles.entryLoc, { color: colors.sub }]} numberOfLines={1}>
              {item.locationName}
            </Text>
            <View
              style={[
                styles.badge,
                {
                  backgroundColor: colors.border,
                },
              ]}
            >
              <Text style={[styles.badgeText, { color: colors.sub }]}>
                {item.locationType === 'warehouse' ? 'Kho' : 'Siêu thị'}
              </Text>
            </View>
          </View>
        </View>
      </TouchableOpacity>
    )
  }

  // Mục đang gập thì không có dòng nào.
  const listSections = sections.map((sec) => ({
    ...sec,
    data: expandedSections[sec.key] === true ? sec.entries : [],
  }))

  function renderSectionHeader(sec: (typeof listSections)[number]) {
    const expanded = expandedSections[sec.key] === true
    return (
      <View
        style={[
          styles.sectionCard,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <TouchableOpacity
          onPress={() => toggleSection(sec.key)}
          activeOpacity={0.7}
          style={styles.sectionHeader}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.sectionLabel, { color: colors.text }]}>
              {expanded ? '▾ ' : '▸ '}
              {sec.label}
            </Text>
            <Text
              style={[
                styles.sectionCount,
                { color: sec.entries.length === 0 ? colors.sub : colors.text },
              ]}
            >
              {sec.subtitle}
            </Text>
          </View>
        </TouchableOpacity>
      </View>
    )
  }

  // Element (không phải component) để ô giờ không mất focus khi vẽ lại.
  const listHeader = (
    <>
      <Text style={[styles.note, { color: colors.sub }]}>
        {`Thông báo tự động về hàng hết hạn:
• Mỗi ngày một thông báo: quá hạn, hết hạn hôm nay, sắp hết hạn
• Thứ Hai: thêm số lô hết hạn trong 7 ngày tới
• Ngày 1: thêm số lô hết hạn trong tháng
Không còn lô nào cần nhắc thì không báo.

Lịch nhắc được đặt cho 30 ngày tới từ dữ liệu lần mở app gần nhất.`}
      </Text>

      <View
        style={[
          styles.row,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <View style={styles.rowLabel}>
          <Text style={[styles.label, { color: colors.text }]}>
            Bật thông báo hết hạn
          </Text>
          {!isAdmin ? (
            <Text style={[styles.hint, { color: colors.sub }]}>
              (Chỉ quản lý thay đổi)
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
          Giờ thông báo hàng ngày
        </Text>
        {!isAdmin ? (
          <Text style={[styles.hint, { color: colors.sub }]}>
            (Chỉ quản lý thay đổi)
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
                Lưu giờ
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.sub }]}>
        Hàng hết hạn
      </Text>
      <Text style={[styles.note, { color: colors.text }]}>
        {SUMMARY_STATUSES.map(
          (status) => `${EXPIRY_STATUS_LABELS[status]}: ${statusCounts[status]} lô`,
        ).join(' · ')}
      </Text>

      {allEmpty ? (
        <Text style={[styles.emptyAll, { color: colors.sub }]}>
          Không có hàng hết hạn
        </Text>
      ) : null}
    </>
  )

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          ⏰ Thông báo hết hạn
        </Text>
        <TouchableOpacity
          style={[styles.backBtn, { backgroundColor: colors.card }]}
          onPress={() => navigation.goBack()}
        >
          <Text style={{ color: colors.sub }}>Đóng</Text>
        </TouchableOpacity>
      </View>

      {loading && !dataReady ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={colors.accent} />
      ) : (
        // SectionList chỉ vẽ phần đang thấy — danh sách có thể hàng trăm lô.
        <SectionList
          sections={listSections}
          keyExtractor={(item) => item.entryId}
          ListHeaderComponent={listHeader}
          renderSectionHeader={({ section }) => renderSectionHeader(section)}
          renderItem={({ item }) => (
            <View
              style={[
                styles.sectionBody,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              {renderEntryCard(item)}
            </View>
          )}
          renderSectionFooter={() => (
            <View
              style={[
                styles.sectionFooter,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            />
          )}
          stickySectionHeadersEnabled={false}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={7}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        />
      )}
      <ImageViewerModal uri={zoomImageUrl} onClose={() => setZoomImageUrl(null)} />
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
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
    marginTop: 8,
    textTransform: 'uppercase',
  },
  emptyAll: {
    fontSize: 14,
    textAlign: 'center',
    marginBottom: 12,
    paddingVertical: 8,
  },
  // Một mục = đầu thẻ + các dòng + đáy thẻ (SectionList không bọc chung được).
  sectionCard: {
    paddingTop: 12,
    paddingHorizontal: 12,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    borderWidth: 1,
    borderBottomWidth: 0,
  },
  sectionBody: {
    paddingHorizontal: 12,
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
  sectionFooter: {
    height: 12,
    borderBottomLeftRadius: 12,
    borderBottomRightRadius: 12,
    borderWidth: 1,
    borderTopWidth: 0,
    marginBottom: 10,
  },
  sectionHeader: { marginBottom: 4 },
  sectionLabel: { fontSize: 15, fontWeight: '700' },
  sectionCount: { fontSize: 13, marginTop: 4 },
  entryCard: {
    flexDirection: 'row',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    gap: 10,
  },
  thumb: { width: 48, height: 48, borderRadius: 8 },
  entryBody: { flex: 1, minWidth: 0 },
  entryTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  entryName: { flex: 1, fontSize: 14, fontWeight: '700' },
  entryQty: { fontSize: 13, fontWeight: '600' },
  entryMidRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    gap: 8,
  },
  entryMeta: { flex: 1, fontSize: 12 },
  entryExpiry: { fontSize: 12, fontWeight: '600' },
  entryBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    gap: 8,
  },
  entryLoc: { flex: 1, fontSize: 11 },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  badgeText: { fontSize: 11, fontWeight: '600' },
})
