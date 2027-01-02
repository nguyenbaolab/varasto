import { useEffect, useState } from 'react'
import { Alert, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useNavigation } from '@react-navigation/native'

import { useCanWrite } from '../stores/authStore'
import { useDiscountSettingsStore } from '../stores/discountSettingsStore'
import { useThemeStore } from '../stores/themeStore'
import {
  discountLevelRanges,
  parseDiscountLevels,
  type DiscountLevel,
  type DiscountLevelDraft,
} from '../utils/discountSuggestion'
import { tr, useLang } from '../utils/i18n'

const toDrafts = (levels: readonly DiscountLevel[]): DiscountLevelDraft[] =>
  levels.map((level) => ({ maxDays: String(level.maxDays), percent: String(level.percent) }))

/** How many days before the date each suggested % starts. */
export default function DiscountLevelsScreen() {
  useLang()
  const navigation = useNavigation<any>()
  const { colors } = useThemeStore()
  const canWrite = useCanWrite()
  const { levels, loadLevels, saveLevels, resetLevels } = useDiscountSettingsStore()
  const [drafts, setDrafts] = useState(() => toDrafts(levels))

  useEffect(() => {
    void loadLevels()
  }, [loadLevels])
  useEffect(() => setDrafts(toDrafts(levels)), [levels])

  const parsed = parseDiscountLevels(drafts)
  const ranges = discountLevelRanges(parsed.levels ?? levels)

  function change(index: number, field: keyof DiscountLevelDraft, value: string) {
    setDrafts((current) => current.map((draft, i) => (i === index ? { ...draft, [field]: value } : draft)))
  }

  async function save() {
    const error = parsed.error ?? (await saveLevels(parsed.levels!))
    Alert.alert(error ? tr('Chưa lưu') : tr('Đã lưu'), error ?? tr('Áp dụng cho điện thoại này.'))
  }

  async function reset() {
    await resetLevels()
    Alert.alert(tr('Đã về mặc định'), tr('Mức gợi ý trên điện thoại này đã trở lại như ban đầu.'))
  }

  const input = (index: number, field: keyof DiscountLevelDraft, label: string) => (
    <TextInput
      testID={`level-${index}-${field}`}
      accessibilityLabel={label}
      style={[
        styles.input,
        { color: colors.text, borderColor: colors.border, backgroundColor: colors.bg, opacity: canWrite ? 1 : 0.6 },
      ]}
      value={drafts[index][field]}
      onChangeText={(value) => change(index, field, value)}
      keyboardType="number-pad"
      maxLength={3}
      editable={canWrite}
      selectTextOnFocus
    />
  )

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          {tr('🏷️ Mức gợi ý giảm giá')}
        </Text>
        <TouchableOpacity style={[styles.backBtn, { backgroundColor: colors.card }]} onPress={() => navigation.goBack()}>
          <Text style={{ color: colors.sub }}>{tr('Đóng')}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={[styles.notice, { borderColor: colors.accent, backgroundColor: colors.card }]}>
          <Text style={[styles.noticeTitle, { color: colors.text }]}>{tr('Chỉ áp dụng cho điện thoại này')}</Text>
          <Text style={[styles.note, { color: colors.sub }]}>
            {tr('Mỗi điện thoại có cài đặt riêng, đổi ở đây không đổi trên máy khác.')}
          </Text>
        </View>
        <Text style={[styles.note, { color: colors.sub }]}>
          {tr('App chỉ gợi ý, không tự giảm giá. Sản phẩm có ngưỡng cảnh báo ngắn hơn chỉ được gợi ý khi đã vào ngưỡng của nó (mặc định 30 ngày). Hàng quá hạn không gợi ý giảm: lấy khỏi kệ.')}
        </Text>

        {drafts.map((_, index) => (
          <View key={index} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.levelTitle, { color: colors.text }]}>
              {tr('Mức {v}: còn {v2}', { v: index + 1, v2: ranges[index] })}
            </Text>
            <View style={styles.fields}>
              <Text style={[styles.label, { color: colors.sub }]}>{tr('Đến')}</Text>
              {input(index, 'maxDays', tr('Mức {v}, số ngày', { v: index + 1 }))}
              <Text style={[styles.label, { color: colors.sub }]}>{tr('ngày → giảm')}</Text>
              {input(index, 'percent', tr('Mức {v}, phần trăm', { v: index + 1 }))}
              <Text style={[styles.label, { color: colors.sub }]}>%</Text>
            </View>
          </View>
        ))}

        {parsed.error ? <Text style={[styles.note, { color: colors.statusExpired }]}>{parsed.error}</Text> : null}

        {canWrite ? (
          <>
            <TouchableOpacity
              style={[styles.saveBtn, { backgroundColor: parsed.error ? colors.border : colors.accent }]}
              onPress={() => void save()}
            >
              <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>{tr('Lưu')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.resetBtn, { borderColor: colors.border }]} onPress={() => void reset()}>
              <Text style={{ color: colors.text }}>{tr('Về mặc định')}</Text>
            </TouchableOpacity>
          </>
        ) : (
          <Text style={[styles.note, { color: colors.sub }]}>{tr('Tài khoản khách chỉ xem.')}</Text>
        )}
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    paddingTop: Platform.OS === 'android' ? 16 : 12,
  },
  title: { flex: 1, fontSize: 17, fontWeight: '700', marginRight: 8 },
  backBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  scroll: { paddingHorizontal: 16, paddingBottom: 32, gap: 12 },
  notice: { borderWidth: 1.5, borderRadius: 12, padding: 12, gap: 4 },
  noticeTitle: { fontSize: 15, fontWeight: '700' },
  note: { fontSize: 13, lineHeight: 19 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  levelTitle: { fontSize: 14, fontWeight: '700' },
  fields: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  label: { fontSize: 13 },
  input: {
    width: 62,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    textAlign: 'center',
    fontSize: 17,
    fontWeight: '700',
  },
  saveBtn: { borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
  resetBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
})
