import { memo } from 'react'
import { SectionList, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'

import ProductImage from '../ProductImage'
import { useThemeStore } from '../../stores/themeStore'
import type { InventoryEntry } from '../../types'
import type { DiscountSuggestion } from '../../utils/discountSuggestion'
import { currentDiscountPercent } from '../../utils/discountSuggestion'
import { isoExpiryToDisplay } from '../../utils/dateUtils'
import {
  countByLocationType,
  formatWhMarketLabel,
  type ExpiringEntryItem,
} from '../../utils/expiryCountUtils'
import { formatSplitQtyLabel, qtyUnitForLocationType } from '../../utils/qtyUnitUtils'
import { getExpiryLotSurfaceColors } from '../../utils/statusUtils'
import { todayLotActions, type TodayActionId } from '../../utils/todayActions'
import { daysLeftLabel } from '../../utils/todayData'
import { tr, useLang } from '../../utils/i18n'

export type TodayLot = ExpiringEntryItem & {
  entry: InventoryEntry
  suggestion: DiscountSuggestion | null
  signature: string
  /** All dated stock of the product in view, per kind of place. */
  warehouseTotal: number
  marketTotal: number
}

export type TodaySection = { key: string; label: string; lots: TodayLot[]; collapsed: boolean }

export type ExpiryFilterState = {
  expired: boolean
  today: boolean
  soon: boolean
}

type Props = {
  sections: TodaySection[]
  counts: { expired: number; today: number; soon: number }
  filters: ExpiryFilterState
  onToggleFilter: (key: keyof ExpiryFilterState) => void
  dateFromDraft: string
  dateToDraft: string
  dateRangeActive: boolean
  onChangeDateFrom: (text: string) => void
  onChangeDateTo: (text: string) => void
  onCommitDates: () => void
  onToggleDateRange: () => void
  hiddenCount: number
  onShowHidden: () => void
  emptyText: string
  canWrite: boolean
  /** The database can record write-offs. */
  canWriteOff: boolean
  onToggleSection: (key: string) => void
  onOpenProduct: (productId: string) => void
  onZoom: (url: string) => void
  onAction: (action: TodayActionId, lot: TodayLot) => void
}

const CHECKBOXES: { key: keyof ExpiryFilterState; label: string }[] = [
  { key: 'expired', get label() { return tr('Quá hạn') } },
  { key: 'today', get label() { return tr('Hôm nay') } },
  { key: 'soon', get label() { return tr('Sắp hết hạn') } },
]

const LotRow = memo(function LotRow({
  lot,
  canWrite,
  canWriteOff,
  onOpenProduct,
  onZoom,
  onAction,
}: {
  lot: TodayLot
  canWrite: boolean
  canWriteOff: boolean
  onOpenProduct: Props['onOpenProduct']
  onZoom: Props['onZoom']
  onAction: Props['onAction']
}) {
  useLang()
  const { colors } = useThemeStore()
  const surface = getExpiryLotSurfaceColors(lot.status, colors, true)
  const reduced = lot.entry.is_price_reduced === true
  const percent = currentDiscountPercent(lot.entry)
  const { note, actions } = todayLotActions({
    canWrite,
    suggestion: lot.suggestion,
    reduced,
    writeOff: canWriteOff,
  })
  const statusColor = {
    expired: colors.statusExpired,
    today: colors.statusToday,
    soon: colors.statusWarning,
    ok: colors.sub,
  }[lot.status]

  return (
    <TouchableOpacity
      activeOpacity={0.8}
      onPress={() => onOpenProduct(lot.productId)}
      style={[styles.row, { backgroundColor: surface.backgroundColor, borderColor: surface.borderColor }]}
    >
      <View style={styles.rowTop}>
        {lot.productImageUrl ? (
          <TouchableOpacity activeOpacity={0.85} onPress={() => onZoom(lot.productImageUrl!)}>
            <ProductImage uri={lot.productImageUrl} style={styles.thumb} />
          </TouchableOpacity>
        ) : (
          <View style={[styles.thumb, { backgroundColor: colors.border }]} />
        )}
        <View style={styles.body}>
          <View style={styles.line}>
            <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
              {lot.productName}
            </Text>
            <Text style={[styles.qty, { color: colors.text }]}>
              {lot.quantityBoxes} {qtyUnitForLocationType(lot.locationType, lot.quantityBoxes)}
            </Text>
          </View>
          <Text style={[styles.meta, { color: colors.sub }]} numberOfLines={1}>
            {tr('{locationName} · {zoneName} · Tầng {tier}', { locationName: lot.locationName, zoneName: lot.zoneName, tier: lot.tier })}
          </Text>
          <View style={styles.line}>
            <Text style={[styles.expiry, { color: statusColor }]}>
              {tr('Hạn {v} · {v2}', { v: isoExpiryToDisplay(lot.expiryDate), v2: daysLeftLabel(lot.daysUntilExpiry) })}
            </Text>
            {reduced ? (
              <Text style={styles.badge}>{percent === null ? tr('Đã giảm giá') : tr('Đang giảm {percent}%', { percent })}</Text>
            ) : null}
          </View>
          <Text style={[styles.meta, { color: colors.sub }]} numberOfLines={1}>
            {tr('{v} · Tổng còn {v2}', { v: lot.locationType === 'warehouse' ? tr('Kho') : tr('Siêu thị'), v2: formatSplitQtyLabel(lot.warehouseTotal, lot.marketTotal) })}
          </Text>
        </View>
      </View>
      {note ? <Text style={[styles.note, { color: colors.text }]}>{note}</Text> : null}
      {actions.length > 0 ? (
        <View style={styles.actions}>
          {actions.map((action) => (
            <TouchableOpacity
              key={action.id}
              style={[
                styles.action,
                {
                  backgroundColor: action.primary ? colors.accent : colors.card,
                  borderColor: action.primary ? colors.accent : colors.border,
                },
              ]}
              onPress={() => onAction(action.id, lot)}
            >
              <Text style={[styles.actionText, { color: action.primary ? '#FFFFFF' : colors.text }]}>
                {action.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}
    </TouchableOpacity>
  )
})

/** Lots that are overdue or close to their date, grouped by how close. */
export default function ExpiryList(props: Props) {
  useLang()
  const { colors } = useThemeStore()
  const { sections, filters, counts, dateRangeActive } = props

  const dateInput = (value: string, onChange: (text: string) => void) => (
    <TextInput
      style={[styles.dateInput, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]}
      value={value}
      onChangeText={onChange}
      onBlur={props.onCommitDates}
      onSubmitEditing={props.onCommitDates}
      keyboardType="numbers-and-punctuation"
      returnKeyType="done"
      placeholder="DD/MM/YYYY"
      placeholderTextColor={colors.sub}
      maxLength={10}
    />
  )

  // An element, not a component, so the date boxes keep focus across renders.
  const header = (
    <View style={styles.filters}>
      <View style={[styles.checkRow, { opacity: dateRangeActive ? 0.4 : 1 }]} pointerEvents={dateRangeActive ? 'none' : 'auto'}>
        {CHECKBOXES.map(({ key, label }) => (
          <TouchableOpacity key={key} style={styles.check} onPress={() => props.onToggleFilter(key)}>
            <Text style={{ color: filters[key] ? colors.accent : colors.sub }}>{filters[key] ? '☑' : '☐'}</Text>
            <Text style={[styles.checkText, { color: colors.text }]}>
              {label} ({counts[key]})
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      <View style={styles.dateRow}>
        <Text style={[styles.checkText, { color: colors.sub }]}>{tr('Từ')}</Text>
        {dateInput(props.dateFromDraft, props.onChangeDateFrom)}
        <Text style={[styles.checkText, { color: colors.sub }]}>{tr('Đến')}</Text>
        {dateInput(props.dateToDraft, props.onChangeDateTo)}
        <TouchableOpacity
          style={[styles.dateBtn, { backgroundColor: dateRangeActive ? colors.accent : colors.card, borderColor: colors.border }]}
          onPress={props.onToggleDateRange}
        >
          <Text style={{ color: dateRangeActive ? '#FFFFFF' : colors.text, fontWeight: '600', fontSize: 12 }}>
            {dateRangeActive ? tr('Bỏ lọc ngày') : tr('Lọc ngày')}
          </Text>
        </TouchableOpacity>
      </View>
      {props.hiddenCount > 0 ? (
        <TouchableOpacity onPress={props.onShowHidden}>
          <Text style={[styles.hidden, { color: colors.sub }]}>
            {tr('Đang ẩn {hiddenCount} lô (Vẫn ổn) ·', { hiddenCount: props.hiddenCount })}{' '}<Text style={{ color: colors.accent }}>{tr('Hiện lại')}</Text>
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  )

  return (
    <SectionList
      sections={sections.map((section) => ({ ...section, data: section.collapsed ? [] : section.lots }))}
      keyExtractor={(lot) => lot.entryId}
      ListHeaderComponent={header}
      ListEmptyComponent={<Text style={[styles.empty, { color: colors.sub }]}>{props.emptyText}</Text>}
      renderSectionHeader={({ section }) => {
        const where = countByLocationType(section.lots)
        return (
          <TouchableOpacity style={styles.sectionHeader} onPress={() => props.onToggleSection(section.key)}>
            <Text style={[styles.sectionLabel, { color: colors.text }]}>
              {section.collapsed ? '▸' : '▾'} {section.label}
            </Text>
            <Text style={[styles.sectionCount, { color: colors.sub }]}>
              {formatWhMarketLabel(where.warehouse, where.market)}
            </Text>
          </TouchableOpacity>
        )
      }}
      renderItem={({ item }) => (
        <LotRow
          lot={item}
          canWrite={props.canWrite}
          canWriteOff={props.canWriteOff}
          onOpenProduct={props.onOpenProduct}
          onZoom={props.onZoom}
          onAction={props.onAction}
        />
      )}
      stickySectionHeadersEnabled={false}
      initialNumToRender={6}
      maxToRenderPerBatch={6}
      windowSize={5}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    />
  )
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  filters: { gap: 8, marginBottom: 4 },
  checkRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  check: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  checkText: { fontSize: 13 },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dateInput: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 6, fontSize: 12 },
  dateBtn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 8 },
  hidden: { fontSize: 12, paddingVertical: 4 },
  empty: { textAlign: 'center', marginTop: 32, fontSize: 14 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10 },
  sectionLabel: { fontSize: 15, fontWeight: '700' },
  sectionCount: { fontSize: 12 },
  row: { borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 8, gap: 8 },
  rowTop: { flexDirection: 'row', gap: 10 },
  thumb: { width: 56, height: 56, borderRadius: 8 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  name: { flex: 1, fontSize: 14, fontWeight: '700' },
  qty: { fontSize: 13, fontWeight: '700' },
  meta: { fontSize: 12 },
  expiry: { flex: 1, fontSize: 12, fontWeight: '700' },
  badge: {
    color: '#F97316',
    backgroundColor: '#F9731626',
    fontSize: 11,
    fontWeight: '700',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 1,
    overflow: 'hidden',
  },
  note: { fontSize: 12, fontWeight: '600' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 9 },
  actionText: { fontSize: 13, fontWeight: '700' },
})
