import { Pressable, StyleSheet, Text, View } from 'react-native'
import { chooseLanguage } from '../lib/language'
import { useThemeStore } from '../stores/themeStore'
import { useLang, type Language } from '../utils/i18n'

const OPTIONS: { value: Language; label: string; name: string }[] = [
  { value: 'vi', label: 'VI', name: 'Tiếng Việt' },
  { value: 'en', label: 'EN', name: 'English' },
]

export default function LanguageToggle() {
  const language = useLang()
  const { colors } = useThemeStore()
  return (
    <View style={[styles.group, { borderColor: colors.border }]}>
      {OPTIONS.map((option) => {
        const active = option.value === language
        return (
          <Pressable
            key={option.value}
            style={[styles.option, active && { backgroundColor: colors.accent }]}
            onPress={() => void chooseLanguage(option.value)}
            accessibilityRole="button"
            accessibilityLabel={option.name}
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.text, { color: active ? '#fff' : colors.sub }]}>{option.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  group: { flexDirection: 'row', borderWidth: 1, borderRadius: 8, overflow: 'hidden' },
  option: { paddingHorizontal: 14, paddingVertical: 8, minWidth: 48, alignItems: 'center' },
  text: { fontSize: 13, fontWeight: '700' },
})
