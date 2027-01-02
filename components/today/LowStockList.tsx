import { FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native'

import { useThemeStore } from '../../stores/themeStore'
import { formatSplitQtyLabel } from '../../utils/qtyUnitUtils'
import { getDisplayColor } from '../../utils/statusUtils'
import type { LowStockCard } from '../../utils/todayData'
import { tr, useLang } from '../../utils/i18n'

export type LowStockFilterState = { out: boolean; low: boolean }

type Props = {
  cards: LowStockCard[]
  counts: { out: number; low: number }
  filters: LowStockFilterState
  onToggleFilter: (key: keyof LowStockFilterState) => void
  emptyText: string
  canWrite: boolean
  onOpenProduct: (productId: string) => void
  onAddToPurchaseList: (card: LowStockCard) => void
  /** Products whose add is still running. */
  addingIds: ReadonlySet<string>
  onDiscontinue: (productId: string) => void
}

const CHECKBOXES: { key: keyof LowStockFilterState; label: string }[] = [
  { key: 'out', get label() { return tr('Hết hàng') } },
  { key: 'low', get label() { return tr('Sắp hết hàng') } },
]

/** Products that need buying again. */
export default function LowStockList(props: Props) {
  useLang()
  const { colors } = useThemeStore()

  return (
    <FlatList
      data={props.cards}
      extraData={props.addingIds}
      keyExtractor={(card) => card.productId}
      initialNumToRender={8}
      maxToRenderPerBatch={8}
      windowSize={5}
      contentContainerStyle={styles.content}
      ListEmptyComponent={<Text style={[styles.empty, { color: colors.sub }]}>{props.emptyText}</Text>}
      ListHeaderComponent={
        <View style={styles.checkRow}>
          {CHECKBOXES.map(({ key, label }) => (
            <TouchableOpacity key={key} style={styles.check} onPress={() => props.onToggleFilter(key)}>
              <Text style={{ color: props.filters[key] ? colors.accent : colors.sub }}>
                {props.filters[key] ? '☑' : '☐'}
              </Text>
              <Text style={[styles.checkText, { color: colors.text }]}>
                {label} ({props.counts[key]})
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      }
      renderItem={({ item }) => {
        const dot = getDisplayColor(item.totalBoxes <= 0 ? 'critical' : 'warning', colors, true, true, {
          quantity_boxes: item.totalBoxes,
          low_warning_boxes: item.lowWarningBoxes,
          low_critical_boxes: 1,
        })
        const adding = props.addingIds.has(item.productId)
        return (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <TouchableOpacity style={styles.titleRow} onPress={() => props.onOpenProduct(item.productId)}>
              <View style={[styles.dot, { backgroundColor: dot }]} />
              <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
                {item.productName}
              </Text>
            </TouchableOpacity>
            <Text style={[styles.qty, { color: colors.text }]}>
              {tr('Còn {v}', { v: formatSplitQtyLabel(item.warehouseBoxes, item.marketBoxes) })}
            </Text>
            {props.canWrite ? (
              <View style={styles.actions}>
                <TouchableOpacity
                  style={[
                    styles.action,
                    { backgroundColor: colors.bg, borderColor: colors.border },
                    adding && styles.busy,
                  ]}
                  onPress={() => props.onAddToPurchaseList(item)}
                  disabled={adding}
                >
                  <Text style={[styles.actionText, { color: colors.text }]}>{tr('Thêm vào danh sách nhập')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.action, { backgroundColor: colors.accent, borderColor: colors.accent }]}
                  onPress={() => props.onDiscontinue(item.productId)}
                >
                  <Text style={[styles.actionText, { color: colors.card }]}>{tr('Không nhập nữa')}</Text>
                </TouchableOpacity>
              </View>
            ) : null}
          </View>
        )
      }}
    />
  )
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  checkRow: { flexDirection: 'row', gap: 14, marginBottom: 8 },
  check: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  checkText: { fontSize: 13 },
  empty: { textAlign: 'center', marginTop: 32, fontSize: 14 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 8, gap: 6 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  name: { flex: 1, fontSize: 15, fontWeight: '700' },
  qty: { fontSize: 13 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9 },
  actionText: { fontSize: 13, fontWeight: '600' },
  busy: { opacity: 0.4 },
})
