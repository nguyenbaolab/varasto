import { useCallback, useEffect, useMemo, useState } from 'react'
import { View, Text, StyleSheet, TouchableOpacity, Platform, Switch, ScrollView, Alert } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect, useNavigation } from '@react-navigation/native'
import { useShallow } from 'zustand/react/shallow'
import { useWarehouseStore } from '../stores/warehouseStore'
import { useThemeStore } from '../stores/themeStore'
import LanguageToggle from '../components/LanguageToggle'
import { useWarningStore } from '../stores/warningStore'
import { useDiscountSettingsStore } from '../stores/discountSettingsStore'
import { supabase } from '../lib/supabase'
import { cancelAllNotifications } from '../lib/notifications'
import { useIsAdmin } from '../stores/authStore'
import {
  clearBiometricCredentials,
  getBiometricCredentials,
  isBiometricAvailable,
  isBiometricEnabled,
  saveBiometricCredentials,
} from '../lib/biometricAuth'
import { tr, useLang } from '../utils/i18n'

/** B13 — keys TTL trong warehouseStore.fetchTimestamps (2 nhóm riêng) */
const TTL_SETTINGS_SUBTITLES = 'settingsSubtitles'
const TTL_SETTINGS_MAIN = 'settingsMain'
const FOCUS_FETCH_TTL_MS = 30_000

export default function SettingsScreen() {
  const lang = useLang()
  const navigation = useNavigation<any>()
  const {
    fetchLocations,
    fetchCategories,
    locations,
    products,
    productCategoriesL1,
    productCategoriesL2,
    internalNotes,
    ensureProducts,
    fetchLatestAuditEntry,
    fetchInternalNotes,
  } = useWarehouseStore()
  const { stockCheck, notif } = useWarehouseStore(
    useShallow((s) => ({
      stockCheck: s.settingsSubtitles.stockCheck,
      notif: s.settingsSubtitles.notif,
    })),
  )
  const { isDark, colors, loadTheme, toggleTheme } = useThemeStore()
  const isAdmin = useIsAdmin()
  const discountLevels = useDiscountSettingsStore((s) => s.levels)
  const loadDiscountLevels = useDiscountSettingsStore((s) => s.loadLevels)
  const {
    expiryWarningEnabled,
    lowStockWarningEnabled,
    toggleExpiryWarning,
    toggleLowStockWarning,
  } = useWarningStore()

  const [biometricAvailable, setBiometricAvailable] = useState(false)
  const [biometricEnabled, setBiometricEnabled] = useState(false)

  const latestAuditEntry = useWarehouseStore((s) => s.latestAuditEntry)

  const categorySummary = useMemo(
    () => tr('{count} nhóm · {count2} loại', { count: productCategoriesL1.length, count2: productCategoriesL2.length }),
    [productCategoriesL1.length, productCategoriesL2.length, lang]
  )

  const dashboardSubtitle = useMemo(() => {
    const skuCount = products.filter((p) => !p.is_archived).length
    return tr('{skuCount} SKU · {count} kho', { skuCount, count: locations.length })
  }, [products, locations.length])

  /** B13.9 — derived từ store (warm-cache đã set latestAuditEntry) */
  const auditSubtitle = useMemo(() => {
    if (!latestAuditEntry) return tr('Chưa có thay đổi nào')
    const actionMap: Record<string, string> = { INSERT: tr('thêm'), UPDATE: tr('sửa'), DELETE: tr('xóa') }
    const tableMap: Record<string, string> = { inventory_entries: tr('Lô hàng'), products: tr('Sản phẩm||1') }
    const who = latestAuditEntry.changed_by_name ?? tr('Không rõ')
    const act = actionMap[latestAuditEntry.action] ?? latestAuditEntry.action
    const tbl = tableMap[latestAuditEntry.table_name] ?? latestAuditEntry.table_name
    const diff = Date.now() - new Date(latestAuditEntry.changed_at).getTime()
    const mins = Math.floor(diff / 60000)
    const hours = Math.floor(diff / 3600000)
    let timeStr: string
    if (mins < 1) timeStr = tr('vừa xong')
    else if (mins < 60) timeStr = tr('{mins} phút trước', { mins })
    else if (hours < 24) timeStr = tr('{hours} giờ trước', { hours })
    else {
      const d = new Date(latestAuditEntry.changed_at)
      const pad = (n: number) => String(n).padStart(2, '0')
      timeStr = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`
    }
    return `${who} ${act} ${tbl} · ${timeStr}`
  }, [latestAuditEntry, lang])

  /** F37 — trạng thái biometric */
  const refreshBiometric = useCallback(async () => {
    const available = await isBiometricAvailable()
    setBiometricAvailable(available)
    const enabled = available ? await isBiometricEnabled() : false
    setBiometricEnabled(enabled)
  }, [])

  useEffect(() => {
    loadTheme()
    void fetchLocations()
    void loadDiscountLevels()
  }, [loadTheme, fetchLocations, loadDiscountLevels])

  useFocusEffect(
    useCallback(() => {
      const { shouldRefetch, markFetched, fetchSettingsSubtitles } = useWarehouseStore.getState()

      // Biometric = local API — luôn refresh; không TTL
      void refreshBiometric()

      // Nhóm A — subtitle network: TTL 30s (logic trong store — B13.7)
      if (shouldRefetch(TTL_SETTINGS_SUBTITLES, FOCUS_FETCH_TTL_MS)) {
        void (async () => {
          try {
            await fetchSettingsSubtitles()
            markFetched(TTL_SETTINGS_SUBTITLES)
          } catch {
            // Fetch lỗi — không mark, lần focus sau vẫn thử lại
          }
        })()
      }

      // Group B: products (SKU count) / notes / categories / audit
      if (!shouldRefetch(TTL_SETTINGS_MAIN, FOCUS_FETCH_TTL_MS)) return
      void (async () => {
        await ensureProducts()
        await fetchInternalNotes()
        if (productCategoriesL1.length === 0 && productCategoriesL2.length === 0) {
          await fetchCategories()
        }
        await fetchLatestAuditEntry()
        markFetched(TTL_SETTINGS_MAIN)
      })()
    }, [
      ensureProducts,
      fetchInternalNotes,
      refreshBiometric,
      fetchCategories,
      fetchLatestAuditEntry,
      productCategoriesL1.length,
      productCategoriesL2.length,
    ])
  )

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
      <View style={styles.topSpacer} />
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]}>{tr('⚙️ Cài đặt')}</Text>
      </View>

      <Text style={[styles.sectionTitle, styles.sectionTitleFirst, { color: colors.sub }]}>
        {tr('Kho & Hàng hóa')}
      </Text>

      <TouchableOpacity
        style={[styles.linkCard, { backgroundColor: colors.card, borderColor: colors.border }]}
        activeOpacity={0.75}
        onPress={() => navigation.navigate('Dashboard')}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.linkTitle, { color: colors.text }]}>{tr('Tổng quan kho')}</Text>
          <Text style={[styles.linkSub, { color: colors.sub }]}>{dashboardSubtitle}</Text>
        </View>
        <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
      </TouchableOpacity>

      <View style={styles.rowTwoCards}>
        <TouchableOpacity
          style={[styles.linkCard, styles.linkCardHalf, { backgroundColor: colors.card, borderColor: colors.border }]}
          activeOpacity={0.75}
          onPress={() => navigation.navigate('LocationManagement')}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.linkTitle, { color: colors.text }]} numberOfLines={2}>
              {tr('Quản lý kho')}
            </Text>
            <Text style={[styles.linkSub, { color: colors.sub }]}>{tr('{count} kho', { count: locations.length })}</Text>
          </View>
          <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.linkCard, styles.linkCardHalf, { backgroundColor: colors.card, borderColor: colors.border }]}
          activeOpacity={0.75}
          onPress={() => navigation.navigate('CategoryManagement')}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.linkTitle, { color: colors.text }]} numberOfLines={2}>
              {tr('Phân loại sản phẩm')}
            </Text>
            <Text style={[styles.linkSub, { color: colors.sub }]} numberOfLines={2}>
              {categorySummary}
            </Text>
          </View>
          <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
        </TouchableOpacity>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.sub }]}>{tr('Vận hành')}</Text>

      {/* F31 — Ghi chú nội bộ */}
      <TouchableOpacity
        style={[styles.linkCard, { backgroundColor: colors.card, borderColor: colors.border }]}
        activeOpacity={0.75}
        onPress={() => navigation.navigate('InternalNotes')}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.linkTitle, { color: colors.text }]}>{tr('📝 Ghi chú')}</Text>
          <Text style={[styles.linkSub, { color: colors.sub }]}>
            {tr('{count} ghi chú', { count: internalNotes.length })}
          </Text>
        </View>
        <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
      </TouchableOpacity>

      {/* C4 — Checklist kiểm hàng (market is_special) */}
      <TouchableOpacity
        style={[styles.linkCard, { backgroundColor: colors.card, borderColor: colors.border }]}
        activeOpacity={0.75}
        onPress={() => navigation.navigate('StockCheck')}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.linkTitle, { color: colors.text }]}>{tr('📋 Checklist hàng đặc biệt')}</Text>
          <Text style={[styles.linkSub, { color: colors.sub }]}>{stockCheck}</Text>
        </View>
        <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
      </TouchableOpacity>

      <Text style={[styles.sectionTitle, { color: colors.sub }]}>{tr('Thông báo & Cảnh báo')}</Text>

      <TouchableOpacity
        style={[styles.linkCard, { backgroundColor: colors.card, borderColor: colors.border }]}
        activeOpacity={0.75}
        onPress={() => navigation.navigate('DiscountLevels')}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.linkTitle, { color: colors.text }]}>{tr('🏷️ Mức gợi ý giảm giá')}</Text>
          <Text style={[styles.linkSub, { color: colors.sub }]}>
            {tr('{v} · riêng máy này', { v: [...discountLevels].reverse().map((level) => `${level.percent}%`).join(' → ') })}
          </Text>
        </View>
        <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
      </TouchableOpacity>

      {/* F35 — Thông báo hết hạn (local push) */}
      <TouchableOpacity
        style={[styles.linkCard, { backgroundColor: colors.card, borderColor: colors.border }]}
        activeOpacity={0.75}
        onPress={() => navigation.navigate('ExpiryAlert')}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.linkTitle, { color: colors.text }]}>{tr('⏰ Thông báo hết hạn')}</Text>
          <Text style={[styles.linkSub, { color: colors.sub }]}>
            {notif}
          </Text>
        </View>
        <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
      </TouchableOpacity>

      <View style={[styles.settingRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.settingRowLabel}>
          <Text style={[styles.settingLabel, { color: colors.text }]}>{tr('Cảnh báo hết hạn')}</Text>
          <Text style={[styles.settingDesc, { color: colors.sub }]}>
            {tr('Hiện màu cảnh báo cho sản phẩm sắp/đã hết hạn')}
          </Text>
        </View>
        <Switch
          value={expiryWarningEnabled}
          onValueChange={toggleExpiryWarning}
          trackColor={{ false: '#ccc', true: colors.accent }}
          thumbColor="#fff"
        />
      </View>

      <View style={[styles.settingRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.settingRowLabel}>
          <Text style={[styles.settingLabel, { color: colors.text }]}>{tr('Cảnh báo hết hàng')}</Text>
          <Text style={[styles.settingDesc, { color: colors.sub }]}>
            {tr('Hiện màu cảnh báo cho sản phẩm sắp/đã hết hàng')}
          </Text>
        </View>
        <Switch
          value={lowStockWarningEnabled}
          onValueChange={toggleLowStockWarning}
          trackColor={{ false: '#ccc', true: colors.accent }}
          thumbColor="#fff"
        />
      </View>

      <Text style={[styles.sectionTitle, { color: colors.sub }]}>{tr('Hệ thống')}</Text>

      <TouchableOpacity
        style={[styles.linkCard, { backgroundColor: colors.card, borderColor: colors.border }]}
        activeOpacity={0.75}
        onPress={() => navigation.navigate('AuditLog')}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.linkTitle, { color: colors.text }]}>{tr('Lịch sử thay đổi')}</Text>
          <Text style={[styles.linkSub, { color: colors.sub }]} numberOfLines={1}>
            {auditSubtitle}
          </Text>
        </View>
        <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
      </TouchableOpacity>

      {isAdmin ? (
        <TouchableOpacity
          style={[styles.linkCard, { backgroundColor: colors.card, borderColor: colors.border }]}
          activeOpacity={0.75}
          onPress={() => navigation.navigate('UserManagement')}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.linkTitle, { color: colors.text }]}>{tr('Quản lý người dùng')}</Text>
            <Text style={[styles.linkSub, { color: colors.sub }]}>{tr('Phân quyền và vô hiệu hóa')}</Text>
          </View>
          <Text style={[styles.chevron, { color: colors.sub }]}>›</Text>
        </TouchableOpacity>
      ) : null}

      {/* Ngôn ngữ */}
      <View style={[styles.settingRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.settingLabel, { color: colors.text }]}>🌐 {tr('Ngôn ngữ')}</Text>
        <LanguageToggle />
      </View>

      {/* Theme toggle */}
      <View style={[styles.settingRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View>
          <Text style={[styles.settingLabel, { color: colors.text }]}>
            {isDark ? tr('🌙 Giao diện tối') : tr('☀️ Giao diện sáng')}
          </Text>
          <Text style={[styles.settingDesc, { color: colors.sub }]}>
            {tr('Đổi theme cho app')}
          </Text>
        </View>
        <Switch
          value={isDark}
          onValueChange={toggleTheme}
          trackColor={{ false: '#ccc', true: colors.accent }}
          thumbColor="#fff"
        />
      </View>

      {/* F37 — Biometric login */}
      <Text style={[styles.sectionTitle, { color: colors.sub }]}>{tr('Bảo mật')}</Text>
      <View style={[styles.settingRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.settingRowLabel}>
          <Text style={[styles.settingLabel, { color: colors.text }]}>
            {tr('Đăng nhập bằng vân tay')}
          </Text>
          <Text style={[styles.settingDesc, { color: colors.sub }]}>
            {biometricAvailable
              ? tr('Face ID / vân tay sau khi đăng nhập một lần')
              : tr('(Thiết bị không hỗ trợ)')}
          </Text>
        </View>
        <Switch
          value={biometricEnabled}
          disabled={!biometricAvailable}
          onValueChange={(value) => {
            void (async () => {
              if (!value) {
                await clearBiometricCredentials()
                setBiometricEnabled(false)
                return
              }
              const creds = await getBiometricCredentials()
              if (!creds) {
                Alert.alert(
                  tr('Chưa kích hoạt'),
                  tr('Đăng nhập bằng mật khẩu một lần để kích hoạt vân tay / Face ID.'),
                )
                return
              }
              await saveBiometricCredentials(creds.email, creds.password)
              setBiometricEnabled(true)
            })()
          }}
          trackColor={{ false: '#ccc', true: colors.accent }}
          thumbColor="#fff"
        />
      </View>

      {/* Nút đăng xuất — tách biệt rõ với các card cài đặt phía trên */}
      <TouchableOpacity
        style={[styles.logoutBtn, { borderColor: '#EF444440' }]}
        activeOpacity={0.7}
        onPress={() => void cancelAllNotifications().then(() => supabase.auth.signOut())}
      >
        <Text style={styles.logoutText}>{tr('Đăng xuất')}</Text>
      </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: 24 },
  topSpacer: { height: Platform.OS === 'android' ? 16 : 0 },
  header: { paddingHorizontal: 16, paddingVertical: 12 },
  title: { fontSize: 17, fontWeight: 'bold' },
  rowTwoCards: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginBottom: 12,
    gap: 10,
  },
  linkCard: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
  },
  linkCardHalf: { flex: 1, marginHorizontal: 0, marginBottom: 0, minWidth: 0 },
  linkTitle: { fontSize: 15, fontWeight: '600' },
  linkSub: { fontSize: 13, marginTop: 4 },
  chevron: { fontSize: 22, fontWeight: '300', marginLeft: 8 },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    marginHorizontal: 16,
    marginBottom: 8,
    marginTop: 20,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  sectionTitleFirst: {
    marginTop: 4,
  },
  settingRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginHorizontal: 16, marginBottom: 12,
    padding: 16, borderRadius: 12, borderWidth: 1,
  },
  settingRowLabel: { flex: 1, marginRight: 12 },
  settingLabel: { fontSize: 15, fontWeight: '600' },
  settingDesc: { fontSize: 12, marginTop: 2 },
  logoutBtn: {
    marginHorizontal: 16,
    marginTop: 24,
    marginBottom: 16,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: '#EF444418',
    alignItems: 'center',
  },
  logoutText: {
    color: '#EF4444',
    fontSize: 15,
    fontWeight: '600',
  },
})