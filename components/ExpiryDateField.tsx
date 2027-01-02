import { useState } from 'react'
import {
  Keyboard,
  Modal,
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  TextStyle,
  TouchableOpacity,
  View,
} from 'react-native'
import { useThemeStore } from '../stores/themeStore'
import { checkExpiryInput, expiryYearRange, isoExpiryToDisplay, monthGrid } from '../utils/dateUtils'
import { parseIsoDate, todayISO } from '../utils/lotStatus'
import { tr, useLang } from '../utils/i18n'

type Props = {
  /** What is in the box: DD/MM/YYYY, MM/YYYY or empty. */
  value: string
  onChangeText: (value: string) => void
  inputStyle?: StyleProp<TextStyle>
}

const WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']

/**
 * Expiry date input: type it, or pick it from a calendar. The calendar is plain
 * JavaScript, so it needs no native module and works in the installed build.
 */
export default function ExpiryDateField({ value, onChangeText, inputStyle }: Props) {
  useLang()
  const { colors } = useThemeStore()
  const [touched, setTouched] = useState(false)
  /** Month shown by the calendar; null while it is closed. */
  const [view, setView] = useState<{ year: number; month: number } | null>(null)

  const checked = checkExpiryInput(value)
  // No error while the value is still being typed.
  const error = touched || value.length >= 10 ? checked.error : null
  const monthOnly = checked.iso !== null && /^\d{1,2}[/.-]\d{4}$/.test(value.trim())

  function openCalendar() {
    Keyboard.dismiss()
    const { year, month } = parseIsoDate(checked.iso ?? todayISO())!
    setView({ year, month })
  }

  function shiftMonth(months: number) {
    setView((current) => {
      if (!current) return current
      const index = current.year * 12 + current.month - 1 + months
      const year = Math.floor(index / 12)
      const { min, max } = expiryYearRange()
      if (year < min || year > max) return current
      return { year, month: (index % 12) + 1 }
    })
  }

  function pick(iso: string | null) {
    onChangeText(isoExpiryToDisplay(iso))
    setTouched(false)
    setView(null)
  }

  const arrow = (label: string, months: number, name: string) => (
    <TouchableOpacity
      style={styles.arrow}
      onPress={() => shiftMonth(months)}
      accessibilityLabel={name}
    >
      <Text style={[styles.arrowText, { color: colors.accent }]}>{label}</Text>
    </TouchableOpacity>
  )

  return (
    <View>
      <View style={styles.row}>
        <TextInput
          style={[inputStyle, styles.input, error ? { borderColor: colors.statusExpired } : null]}
          value={value}
          onChangeText={(next) => {
            setTouched(false)
            onChangeText(next)
          }}
          onBlur={() => setTouched(true)}
          placeholder="DD/MM/YYYY"
          placeholderTextColor={colors.sub}
          maxLength={10}
        />
        <TouchableOpacity
          style={[styles.calendarButton, { borderColor: colors.border, backgroundColor: colors.card }]}
          onPress={openCalendar}
          accessibilityLabel={tr('Chọn ngày trên lịch')}
        >
          <Text style={{ fontSize: 18 }}>📅</Text>
        </TouchableOpacity>
      </View>

      {error ? (
        <Text style={[styles.hint, { color: colors.statusExpired }]}>{error}</Text>
      ) : monthOnly ? (
        <Text style={[styles.hint, { color: colors.sub }]}>
          {tr('Sẽ lưu ngày {v}', { v: isoExpiryToDisplay(checked.iso) })}
        </Text>
      ) : null}

      <Modal visible={view !== null} transparent animationType="fade" onRequestClose={() => setView(null)}>
        <Pressable style={styles.overlay} onPress={() => setView(null)}>
          {view ? (
            <Pressable style={[styles.sheet, { backgroundColor: colors.card }]} onPress={() => {}}>
              <View style={styles.header}>
                {arrow('«', -12, tr('Năm trước'))}
                {arrow('‹', -1, tr('Tháng trước'))}
                <Text style={[styles.title, { color: colors.text }]}>
                  {tr('Tháng {month}/{year}', { month: view.month, year: view.year })}
                </Text>
                {arrow('›', 1, tr('Tháng sau'))}
                {arrow('»', 12, tr('Năm sau'))}
              </View>

              <View style={styles.week}>
                {WEEKDAYS.map((day) => (
                  <Text key={day} style={[styles.weekday, { color: colors.sub }]}>
                    {day}
                  </Text>
                ))}
              </View>
              {monthGrid(view.year, view.month).map((week, row) => (
                <View key={row} style={styles.week}>
                  {week.map((day, column) => {
                    if (day === null) return <View key={column} style={styles.cell} />
                    const iso = `${view.year}-${String(view.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
                    const selected = iso === checked.iso
                    return (
                      <TouchableOpacity
                        key={column}
                        style={[
                          styles.cell,
                          iso === todayISO() ? { borderWidth: 1, borderColor: colors.accent } : null,
                          selected ? { backgroundColor: colors.accent } : null,
                        ]}
                        onPress={() => pick(iso)}
                        accessibilityLabel={tr('Ngày {day}/{month}/{year}', { day, month: view.month, year: view.year })}
                      >
                        <Text style={{ color: selected ? '#fff' : colors.text }}>{day}</Text>
                      </TouchableOpacity>
                    )
                  })}
                </View>
              ))}

              <View style={styles.footer}>
                <TouchableOpacity style={styles.footerButton} onPress={() => pick(null)}>
                  <Text style={{ color: colors.statusExpired }}>{tr('Không có hạn')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.footerButton} onPress={() => setView(null)}>
                  <Text style={{ color: colors.sub }}>{tr('Đóng')}</Text>
                </TouchableOpacity>
              </View>
            </Pressable>
          ) : null}
        </Pressable>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'stretch', gap: 8 },
  input: { flex: 1, minWidth: 0 },
  calendarButton: {
    width: 44,
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  hint: { fontSize: 12, marginTop: 2, marginBottom: 4 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
  sheet: { borderRadius: 12, padding: 12, width: '100%', maxWidth: 360, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  title: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '700' },
  arrow: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  arrowText: { fontSize: 22, fontWeight: '700' },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 12, paddingVertical: 4 },
  cell: { flex: 1, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  footer: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
  footerButton: { padding: 10 },
})
