import { useCallback, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native'

import { useThemeStore } from '../stores/themeStore'
import { useWarehouseStore } from '../stores/warehouseStore'
import { useWriteOffStore } from '../stores/writeOffStore'
import { isoExpiryToDisplay } from '../utils/dateUtils'
import { formatSplitQtyLabel } from '../utils/qtyUnitUtils'
import { reasonLabel, summarizeWriteOffs, type StockWriteOff } from '../utils/writeOff'
import { tr, useLang } from '../utils/i18n'

const pad = (n: number) => String(n).padStart(2, '0')

function formatTime(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** What was written off in a month: by reason, by product, and each entry. */
export default function LossReportScreen() {
  useLang()
  const navigation = useNavigation<any>()
  const params = useRoute().params as { filterLocationId?: string | null } | undefined
  const { colors } = useThemeStore()
  const availability = useWriteOffStore((s) => s.availability)

  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [locationId, setLocationId] = useState<string | null>(params?.filterLocationId ?? null)
  const [rows, setRows] = useState<StockWriteOff[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  /** Only the latest request may show its rows. */
  const latest = useRef(0)

  const load = useCallback(async () => {
    const request = ++latest.current
    setLoading(true)
    setError(null)
    await useWriteOffStore.getState().check(true)
    const known = useWriteOffStore.getState().availability
    const result =
      known === 'missing'
        ? { data: null, error: null }
        : await useWarehouseStore.getState().fetchWriteOffs(month.getFullYear(), month.getMonth())
    if (request !== latest.current) return
    setRows(result.data)
    setError(result.error)
    setLoading(false)
  }, [month])

  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load]),
  )

  const places = useMemo(() => {
    const names = new Map<string, string>()
    for (const row of rows ?? []) {
      if (row.location_id) names.set(row.location_id, row.location_name ?? '—')
    }
    return [...names].sort((a, b) => a[1].localeCompare(b[1]))
  }, [rows])

  const shown = useMemo(
    () =>
      (rows ?? [])
        .filter((row) => !locationId || row.location_id === locationId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    [rows, locationId],
  )
  const report = useMemo(() => summarizeWriteOffs(shown), [shown])

  function shiftMonth(step: number) {
    setRows(null)
    setMonth((m) => new Date(m.getFullYear(), m.getMonth() + step, 1))
  }

  const card = [styles.card, { backgroundColor: colors.card, borderColor: colors.border }]

  const line = (key: string, label: string, split: { boxes: number; items: number }) => (
    <View key={key} style={styles.line}>
      <Text style={[styles.lineLabel, { color: colors.text }]} numberOfLines={2}>
        {label}
      </Text>
      <Text style={[styles.lineValue, { color: colors.text }]}>{formatSplitQtyLabel(split.boxes, split.items)}</Text>
    </View>
  )

  const chip = (id: string | null, label: string) => {
    const active = locationId === id
    return (
      <TouchableOpacity
        key={id ?? 'all'}
        style={[
          styles.chip,
          { backgroundColor: active ? colors.accent : colors.card, borderColor: active ? colors.accent : colors.border },
        ]}
        onPress={() => setLocationId(id)}
      >
        <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 13 }}>{label}</Text>
      </TouchableOpacity>
    )
  }

  const notice = (text: string) => <Text style={[styles.notice, { color: colors.sub }]}>{text}</Text>

  const summary = (
    <View>
      <View style={card}>
        <Text style={[styles.cardTitle, { color: colors.sub }]}>{tr('Tổng đã huỷ trong tháng')}</Text>
        <Text style={[styles.total, { color: colors.text }]}>
          {formatSplitQtyLabel(report.total.boxes, report.total.items)}
        </Text>
      </View>
      <View style={card}>
        <Text style={[styles.cardTitle, { color: colors.sub }]}>{tr('Theo lý do')}</Text>
        {report.byReason.map((r) => line(r.reason, r.label, r))}
      </View>
      <View style={card}>
        <Text style={[styles.cardTitle, { color: colors.sub }]}>{tr('Theo sản phẩm')}</Text>
        {report.byProduct.map((p) => line(p.key, p.name, p))}
      </View>
      <Text style={[styles.cardTitle, { color: colors.sub }]}>{tr('Từng lần huỷ')}</Text>
    </View>
  )

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.headerRow}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Text style={[styles.backText, { color: colors.accent }]}>←</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: colors.text }]}>{tr('Báo cáo thất thoát')}</Text>
        <View style={styles.backBtn} />
      </View>

      {availability === 'missing' ? (
        notice(tr('Chưa dùng được ghi huỷ: database chưa được cài phần này. Các chức năng khác vẫn dùng bình thường.'))
      ) : (
        <>
          <View style={styles.monthRow}>
            <TouchableOpacity style={styles.monthBtn} onPress={() => shiftMonth(-1)} accessibilityLabel={tr('Tháng trước')}>
              <Text style={[styles.monthArrow, { color: colors.accent }]}>‹</Text>
            </TouchableOpacity>
            <Text style={[styles.month, { color: colors.text }]}>
              {tr('Tháng {v}/{v2}', { v: pad(month.getMonth() + 1), v2: month.getFullYear() })}
            </Text>
            <TouchableOpacity style={styles.monthBtn} onPress={() => shiftMonth(1)} accessibilityLabel={tr('Tháng sau')}>
              <Text style={[styles.monthArrow, { color: colors.accent }]}>›</Text>
            </TouchableOpacity>
          </View>
          {places.length > 1 || locationId ? (
            <ScrollView horizontal style={styles.chips} contentContainerStyle={styles.chipRow}>
              {chip(null, tr('Tất cả kho'))}
              {places.map(([id, name]) => chip(id, name))}
            </ScrollView>
          ) : null}
          {loading && !rows ? (
            <ActivityIndicator style={{ marginTop: 40 }} color={colors.accent} />
          ) : error ? (
            <View>
              {notice(error)}
              <TouchableOpacity onPress={() => void load()}>
                <Text style={[styles.retry, { color: colors.accent }]}>{tr('Thử lại')}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <FlatList
              data={shown}
              keyExtractor={(row) => row.id}
              ListHeaderComponent={shown.length > 0 ? summary : null}
              ListEmptyComponent={notice(tr('Không có lần huỷ nào trong tháng này.'))}
              contentContainerStyle={styles.content}
              renderItem={({ item }) => (
                <View style={card}>
                  {line('head', item.product_name, {
                    boxes: item.unit === 'box' ? item.quantity : 0,
                    items: item.unit === 'item' ? item.quantity : 0,
                  })}
                  <Text style={[styles.meta, { color: colors.sub }]}>
                    {reasonLabel(item.reason)} · {formatTime(item.created_at)} · {item.created_by_name ?? '—'}
                  </Text>
                  <Text style={[styles.meta, { color: colors.sub }]}>
                    {item.location_name ?? '—'} · {item.zone_name ?? '—'}
                    {item.expiry_date ? tr(' · Hạn {v}', { v: isoExpiryToDisplay(item.expiry_date) }) : ''}
                  </Text>
                </View>
              )}
            />
          )}
        </>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    paddingTop: Platform.OS === 'android' ? 16 : 12,
  },
  backBtn: { width: 36, alignItems: 'flex-start' },
  backText: { fontSize: 24, fontWeight: '600' },
  title: { fontSize: 17, fontWeight: '700' },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, marginBottom: 8 },
  monthBtn: { paddingHorizontal: 16, paddingVertical: 4 },
  monthArrow: { fontSize: 26, fontWeight: '700' },
  month: { fontSize: 15, fontWeight: '700' },
  chips: { flexGrow: 0, marginBottom: 8 },
  chipRow: { paddingHorizontal: 16, gap: 8 },
  chip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 },
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 8, gap: 4 },
  cardTitle: { fontSize: 12, fontWeight: '600', marginBottom: 4 },
  total: { fontSize: 22, fontWeight: '800' },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  lineLabel: { flex: 1, fontSize: 14 },
  lineValue: { fontSize: 14, fontWeight: '700' },
  meta: { fontSize: 12 },
  notice: { textAlign: 'center', marginTop: 32, paddingHorizontal: 24, fontSize: 14, lineHeight: 20 },
  retry: { textAlign: 'center', marginTop: 12, fontWeight: '700' },
})
