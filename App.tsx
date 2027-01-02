import { useState, useEffect, useRef, useCallback } from 'react'
import { NavigationContainer } from '@react-navigation/native'
import { StackActions } from '@react-navigation/native'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { StatusBar } from 'expo-status-bar'
import { Text, View, ActivityIndicator, StyleSheet, AppState, Alert } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { RealtimeChannel, Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import { joinPresenceChannel, leavePresenceChannel } from './lib/presence'
import { useWarningStore } from './stores/warningStore'
import { useAuthStore } from './stores/authStore'
import { useWarehouseStore } from './stores/warehouseStore'
import ConfigErrorScreen from './components/ConfigErrorScreen'
import AppLoadingScreen from './components/AppLoadingScreen'
import LoginScreen from './screens/LoginScreen'

import MapScreen from './screens/MapScreen'
import ProductsScreen from './screens/ProductsScreen'
import SettingsScreen from './screens/SettingsScreen'
import LocationManagementScreen from './screens/LocationManagementScreen'
import CategoryManagementScreen from './screens/CategoryManagementScreen'
import AddInventoryScreen from './screens/AddInventoryScreen'
import ProductDetailScreen from './screens/ProductDetailScreen'
import TodayScreen from './screens/TodayScreen'
import BarcodeScannerScreen from './screens/BarcodeScannerScreen'
import OrderListScreen from './screens/OrderListScreen'
import OrderDetailScreen from './screens/OrderDetailScreen'
import PickingDetailScreen from './screens/PickingDetailScreen'
import ZoneLayoutEditorScreen from './screens/ZoneLayoutEditorScreen'
import ZonePickerScreen from './screens/ZonePickerScreen'
import AuditLogScreen from './screens/AuditLogScreen'
import DashboardScreen from './screens/DashboardScreen'
import LossReportScreen from './screens/LossReportScreen'
import UserManagementScreen from './screens/UserManagementScreen'
import InternalNotesScreen from './screens/InternalNotesScreen'
import StockCheckScreen from './screens/StockCheckScreen'
import DiscountLevelsScreen from './screens/DiscountLevelsScreen'
import ExpiryAlertScreen from './screens/ExpiryAlertScreen'
import {
  bootstrapExpiryNotifications,
  cancelAllNotifications,
  setupNotificationHandler,
  startExpiryReminderRefresh,
} from './lib/notifications'
import { loadLanguage } from './lib/language'
import { subscribeLanguage, tr, useLang } from './utils/i18n'

const Tab = createBottomTabNavigator()
const RootStack = createNativeStackNavigator()
const MapStack = createNativeStackNavigator()
const ProductsStack = createNativeStackNavigator()
const TodayStack = createNativeStackNavigator()
const OrdersStack = createNativeStackNavigator()
const SettingsStack = createNativeStackNavigator()

function MapStackNavigator() {
  useLang()
  return (
    <MapStack.Navigator screenOptions={{ headerShown: false }}>
      <MapStack.Screen name="MapMain" component={MapScreen} />
      <MapStack.Screen name="ZoneLayoutEditor" component={ZoneLayoutEditorScreen} />
      <MapStack.Screen name="ZonePicker" component={ZonePickerScreen} />
      <MapStack.Screen name="ProductDetail" component={ProductDetailScreen} />
      <MapStack.Screen name="AddInventory" component={AddInventoryScreen} />
      <MapStack.Screen name="AuditLog" component={AuditLogScreen} />
    </MapStack.Navigator>
  )
}

function ProductsStackNavigator() {
  useLang()
  return (
    <ProductsStack.Navigator screenOptions={{ headerShown: false }}>
      <ProductsStack.Screen name="ProductsMain" component={ProductsScreen} />
      <ProductsStack.Screen name="ProductDetail" component={ProductDetailScreen} />
      <ProductsStack.Screen name="AddInventory" component={AddInventoryScreen} />
      <ProductsStack.Screen name="AuditLog" component={AuditLogScreen} />
    </ProductsStack.Navigator>
  )
}

function TodayStackNavigator() {
  useLang()
  return (
    <TodayStack.Navigator screenOptions={{ headerShown: false }}>
      <TodayStack.Screen name="TodayMain" component={TodayScreen} />
      <TodayStack.Screen name="ProductDetail" component={ProductDetailScreen} />
      <TodayStack.Screen name="AddInventory" component={AddInventoryScreen} />
      <TodayStack.Screen name="AuditLog" component={AuditLogScreen} />
      <TodayStack.Screen name="ZonePicker" component={ZonePickerScreen} />
    </TodayStack.Navigator>
  )
}

function OrdersStackNavigator() {
  useLang()
  return (
    <OrdersStack.Navigator screenOptions={{ headerShown: false }}>
      <OrdersStack.Screen name="OrderListMain" component={OrderListScreen} />
      <OrdersStack.Screen name="OrderDetail" component={OrderDetailScreen} />
      <OrdersStack.Screen name="PickingDetail" component={PickingDetailScreen} />
      <OrdersStack.Screen name="ProductDetail" component={ProductDetailScreen} />
    </OrdersStack.Navigator>
  )
}

function SettingsStackNavigator() {
  useLang()
  return (
    <SettingsStack.Navigator screenOptions={{ headerShown: false }}>
      <SettingsStack.Screen name="SettingsMain" component={SettingsScreen} />
      <SettingsStack.Screen name="LocationManagement" component={LocationManagementScreen} />
      <SettingsStack.Screen name="CategoryManagement" component={CategoryManagementScreen} />
      <SettingsStack.Screen name="InternalNotes" component={InternalNotesScreen} />
      <SettingsStack.Screen name="StockCheck" component={StockCheckScreen} />
      <SettingsStack.Screen name="DiscountLevels" component={DiscountLevelsScreen} />
      <SettingsStack.Screen name="ExpiryAlert" component={ExpiryAlertScreen} />
      <SettingsStack.Screen name="ProductDetail" component={ProductDetailScreen} />
      <SettingsStack.Screen name="Dashboard" component={DashboardScreen} />
      <SettingsStack.Screen name="LossReport" component={LossReportScreen} />
      <SettingsStack.Screen name="TodayFromDashboard" component={TodayScreen} />
      <SettingsStack.Screen name="ZonePicker" component={ZonePickerScreen} />
      <SettingsStack.Screen name="UserManagement" component={UserManagementScreen} />
      <SettingsStack.Screen name="AuditLog" component={AuditLogScreen} />
    </SettingsStack.Navigator>
  )
}

function TabNavigator() {
  useLang()
  const appMode = useWarehouseStore((s) => s.appMode)

  /**
   * Bấm tab: nếu stack con không sâu (index === 0) → không can thiệp.
   * Đang focus tab đó và stack sâu → preventDefault + popToTop.
   * Chưa focus (đang ở tab khác) và stack sâu → preventDefault + navigate sang tab + popToTop (một lần bấm về màn gốc).
   */
  const stackTabPressListener = ({ navigation, route }: any) => ({
    tabPress: (e: any) => {
      const state = navigation.getState()
      const focused = state.routes[state.index]?.key === route.key
      const nestedState = route.state as { key?: string; index?: number } | undefined
      const stackKey = nestedState?.key
      const hasDeepStack = !!(nestedState && (nestedState.index ?? 0) > 0 && stackKey)

      if (!hasDeepStack) return

      e.preventDefault()

      if (focused) {
        navigation.dispatch({
          ...StackActions.popToTop(),
          target: stackKey,
        })
      } else {
        navigation.navigate(route.name)
        navigation.dispatch({
          ...StackActions.popToTop(),
          target: stackKey,
        })
      }
    },
  })

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarStyle: { backgroundColor: '#1a1a1a' },
        tabBarActiveTintColor: '#22C55E',
        tabBarInactiveTintColor: '#666',
      }}
    >
      <Tab.Screen
        name="Today"
        component={TodayStackNavigator}
        listeners={stackTabPressListener}
        options={{ tabBarLabel: tr('Hôm nay'), tabBarIcon: () => <Text>📅</Text> }}
      />
      <Tab.Screen
        name="Map"
        component={MapStackNavigator}
        listeners={stackTabPressListener}
        options={{
          tabBarLabel: appMode === 'warehouse' ? tr('Kho') : tr('Siêu thị'),
          tabBarIcon: () => <Text>🗺️</Text>,
        }}
      />
      <Tab.Screen
        name="Products"
        component={ProductsStackNavigator}
        listeners={stackTabPressListener}
        options={{ tabBarLabel: tr('Sản phẩm'), tabBarIcon: () => <Text>📦</Text> }}
      />
      <Tab.Screen
        name="Orders"
        component={OrdersStackNavigator}
        listeners={stackTabPressListener}
        options={{ tabBarLabel: tr('Lấy hàng'), tabBarIcon: () => <Text>📋</Text> }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsStackNavigator}
        listeners={stackTabPressListener}
        options={{ tabBarLabel: tr('Cài đặt'), tabBarIcon: () => <Text>⚙️</Text> }}
      />
    </Tab.Navigator>
  )
}

const INACTIVITY_LIMIT_MS = 20 * 60 * 1000   // 20 phút
const CHECK_INTERVAL_MS = 30 * 1000           // check mỗi 30 giây

export default function App() {
  useLang()
  const fetchCurrentUserProfile = useAuthStore((s) => s.fetchCurrentUserProfile)
  const clearCurrentUserProfile = useAuthStore((s) => s.clearCurrentUserProfile)
  const updateLastLogin = useAuthStore((s) => s.updateLastLogin)
  const isLoadingProfile = useAuthStore((s) => s.isLoadingProfile)
  const currentUserProfile = useAuthStore((s) => s.currentUserProfile)

  const [session, setSession] = useState<Session | null>(null)
  // null = chưa kiểm tra xong, true = đã kiểm tra
  const [isReady, setIsReady] = useState(false)
  const [authBootstrapError, setAuthBootstrapError] = useState<string | null>(null)
  /** B11 — gate splash sau profile: data prefetch xong (hoặc timeout 5s) */
  const [dataReady, setDataReady] = useState(false)
  const [bootstrapDone, setBootstrapDone] = useState(false)
  const bootstrapFetchStartedRef = useRef(false)
  /** B13 — warm-cache 1 lần sau bootstrapDone; reset khi logout */
  const warmCacheStartedRef = useRef(false)

  // Dùng ref thay state để tránh re-render toàn app mỗi lần chạm màn hình
  const lastActivityRef = useRef<number>(Date.now())
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Phân biệt auto-logout (inactivity) vs user tự bấm đăng xuất / kill app
  const isAutoLogoutRef = useRef(false)
  const presenceChannelRef = useRef<RealtimeChannel | null>(null)
  const profileRealtimeChannelRef = useRef<RealtimeChannel | null>(null)

  const updateActivity = useCallback(() => {
    lastActivityRef.current = Date.now()
  }, [])

  const checkInactivity = useCallback(() => {
    if (!isSupabaseConfigured) return
    if (Date.now() - lastActivityRef.current > INACTIVITY_LIMIT_MS) {
      isAutoLogoutRef.current = true
      const doLogout = async () => {
        if (presenceChannelRef.current) {
          await leavePresenceChannel(presenceChannelRef.current)
          presenceChannelRef.current = null
        }
        await supabase.auth.signOut()
      }
      void doLogout().catch((err) => {
        if (__DEV__) console.error('[App] signOut failed', err)
      })
    }
  }, [])

  const startTimer = useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current)
    intervalRef.current = setInterval(checkInactivity, CHECK_INTERVAL_MS)
  }, [checkInactivity])

  const stopTimer = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
  }, [])

  useEffect(() => {
    void useWarningStore.getState().loadWarningSettings()
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setIsReady(true)
      return
    }

    let cancelled = false

    const bootstrapAuth = async () => {
      try {
        const { data: { session }, error } = await supabase.auth.getSession()
        if (error) throw error
        if (!cancelled) {
          setSession(session)
          setAuthBootstrapError(null)
        }
      } catch (err) {
        if (__DEV__) console.error('[App] getSession failed', err)
        if (!cancelled) {
          setAuthBootstrapError(tr('Không thể khởi tạo phiên đăng nhập. Kiểm tra mạng và thử mở lại app.'))
          setSession(null)
        }
      } finally {
        if (!cancelled) setIsReady(true)
      }
    }

    void bootstrapAuth()

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        if (!cancelled) {
          setSession(session)
          setAuthBootstrapError(null)
        }
      }
    )

    return () => {
      cancelled = true
      subscription.unsubscribe()
    }
  }, [])

  // Inactivity timer: start khi có session, stop khi không có
  useEffect(() => {
    if (session) {
      updateActivity()
      startTimer()
    } else {
      stopTimer()
      // Toast chỉ hiện khi auto-logout do inactivity
      if (isAutoLogoutRef.current) {
        Alert.alert(
          tr('Hết phiên'),
          tr('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.'),
        )
        isAutoLogoutRef.current = false
      }
    }
    return () => stopTimer()
  }, [session, updateActivity, startTimer, stopTimer])

  // Report failed data loads (at most once per 30s) instead of silently showing partial data.
  const loadErrorSeq = useWarehouseStore((s) => s.loadErrorSeq)
  const lastLoadAlertRef = useRef(0)
  useEffect(() => {
    if (!session || loadErrorSeq === 0) return
    if (Date.now() - lastLoadAlertRef.current < 30_000) return
    lastLoadAlertRef.current = Date.now()
    Alert.alert(
      tr('Lỗi tải dữ liệu'),
      tr('Không tải được đủ dữ liệu. Số liệu trên màn hình có thể cũ hoặc thiếu. Mở lại màn hình để thử lại.'),
    )
  }, [loadErrorSeq])

  // F24: load user_profiles sau khi có session; guard disabled / thiếu profile
  useEffect(() => {
    if (!session) {
      clearCurrentUserProfile()
      // F37: giữ credentials SecureStore — chỉ xoá khi tắt toggle / password sai
      // Reminders stay when the session merely ends (app restart, idle logout);
      // signing out by hand or a disabled account removes them.
      setDataReady(false)
      setBootstrapDone(false)
      useWarehouseStore.getState().resetLoadCache()
      bootstrapFetchStartedRef.current = false
      warmCacheStartedRef.current = false
      return
    }

    let cancelled = false

    const loadProfile = async () => {
      const profile = await fetchCurrentUserProfile()
      if (cancelled) return

      if (!profile) {
        Alert.alert(tr('Lỗi'), tr('Không tìm thấy hồ sơ tài khoản'))
        await cancelAllNotifications()
        await supabase.auth.signOut()
        clearCurrentUserProfile()
        return
      }

      if (profile.is_disabled) {
        Alert.alert(tr('Tài khoản đã bị vô hiệu hóa'))
        await cancelAllNotifications()
        await supabase.auth.signOut()
        clearCurrentUserProfile()
        return
      }

      void updateLastLogin()

      // B11: prefetch critical path — gate splash chờ race (fetch hoặc timeout 5s)
      if (!bootstrapFetchStartedRef.current) {
        bootstrapFetchStartedRef.current = true
        const { fetchLocations, fetchProducts } = useWarehouseStore.getState()
        void Promise.race([
          Promise.all([fetchLocations(), fetchProducts()]),
          new Promise<void>((resolve) => setTimeout(resolve, 5000)),
        ]).then(() => {
          if (!cancelled) setDataReady(true)
        })
      }

      // F35: schedule local notifications sau login (permission denied = im lặng)
      setupNotificationHandler()
      void bootstrapExpiryNotifications()
    }

    void loadProfile()

    return () => {
      cancelled = true
    }
  }, [session, fetchCurrentUserProfile, clearCurrentUserProfile, updateLastLogin])

  // Reschedule reminders when data changes or when the app is reopened.
  useEffect(() => {
    if (!session) return
    const stopRefresh = startExpiryReminderRefresh()
    // Nhắc hạn đã đặt lịch mang chữ của ngôn ngữ cũ: đặt lại khi đổi ngôn ngữ.
    const stopLanguage = subscribeLanguage(() => void bootstrapExpiryNotifications())
    return () => {
      stopRefresh()
      stopLanguage()
    }
  }, [session])

  useEffect(() => {
    void loadLanguage()
  }, [])

  // B13 — warm-cache background SAU khi Tabs hiện (không gate splash)
  useEffect(() => {
    if (!bootstrapDone) return
    if (warmCacheStartedRef.current) return
    warmCacheStartedRef.current = true

    const store = useWarehouseStore.getState()
    const warn = (label: string, err: unknown) => {
      if (__DEV__) console.warn(`[App] warm-cache ${label}:`, err)
    }

    // Each group is independent: an error in one does not block the others.
    // The «Hôm nay» tab is the first one, so it loads its own data.
    // markFetched only on success, so the next screen open retries.
    const markIfOk = (key: string, ...results: { error: string | null }[]) => {
      if (results.every((r) => !r.error)) store.markFetched(key)
    }
    void store
      .fetchOrderLists()
      .then(() => store.markFetched('orderList'))
      .catch((err) => warn('orderList', err))

    void store
      .fetchPickingLists()
      .then(() => store.markFetched('pickingList'))
      .catch((err) => warn('pickingList', err))

    void store
      .ensureProducts()
      .then(() => store.fetchInternalNoteFolders())
      .then(() => store.fetchInternalNotes())
      .then(() => store.markFetched('internalNotesScreen'))
      .catch((err) => warn('internalNotesScreen', err))

    // The "Không nhập nữa" screen loads itself when opened; only the count for Settings is needed here.
    void store
      .fetchInternalNotes()
      .then(() => {
        if (useWarehouseStore.getState().productCategoriesL1.length === 0) {
          return store.fetchCategories()
        }
      })
      .then(() => store.fetchLatestAuditEntry())
      .then(() => store.markFetched('settingsMain'))
      .catch((err) => warn('settingsMain', err))

    void store
      .fetchSettingsSubtitles()
      .then(() => store.markFetched('settingsSubtitles'))
      .catch((err) => warn('settingsSubtitles', err))

    void store
      .fetchProductsScreenEntries()
      .then((result) => markIfOk('productsEntries:all', result))
      .catch((err) => warn('productsEntries:all', err))
  }, [bootstrapDone])

  // F24: Realtime kick disable + presence tracking (sau profile OK)
  useEffect(() => {
    const userId = session?.user?.id
    const email = session?.user?.email ?? ''

    const cleanupChannels = async () => {
      if (profileRealtimeChannelRef.current) {
        await supabase.removeChannel(profileRealtimeChannelRef.current)
        profileRealtimeChannelRef.current = null
      }
      if (presenceChannelRef.current) {
        await leavePresenceChannel(presenceChannelRef.current)
        presenceChannelRef.current = null
      }
    }

    if (!userId || !currentUserProfile || currentUserProfile.is_disabled) {
      void cleanupChannels()
      return
    }

    const profileChannel = supabase
      .channel(`user-profile-self-${userId}-${Date.now()}`, {
        config: { private: true },
      })
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'user_profiles',
          filter: `id=eq.${userId}`,
        },
        (payload) => {
          const newRecord = payload.new as { is_disabled?: boolean }
          if (newRecord.is_disabled === true) {
            Alert.alert(tr('Tài khoản đã bị vô hiệu hóa'), tr('Bạn sẽ bị đăng xuất.'))
            void cancelAllNotifications().then(() => supabase.auth.signOut())
            clearCurrentUserProfile()
            return
          }
          void fetchCurrentUserProfile({ silent: true })
        },
      )
      .subscribe()

    profileRealtimeChannelRef.current = profileChannel
    presenceChannelRef.current = joinPresenceChannel(userId, email)

    return () => {
      void cleanupChannels()
    }
  }, [
    session?.user?.id,
    session?.user?.email,
    currentUserProfile?.id,
    currentUserProfile?.is_disabled,
    fetchCurrentUserProfile,
    clearCurrentUserProfile,
  ])

  // AppState: check inactivity khi app quay lại foreground, dừng timer khi background
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        checkInactivity()
        // Nếu session vẫn còn (chưa bị auto-logout) → restart interval
        if (lastActivityRef.current && Date.now() - lastActivityRef.current <= INACTIVITY_LIMIT_MS) {
          startTimer()
        }
      } else if (nextState === 'background') {
        stopTimer()
      }
    })
    return () => sub.remove()
  }, [checkInactivity, startTimer, stopTimer])

  if (!isSupabaseConfigured) {
    return (
      <ConfigErrorScreen
        message={tr('Thiếu EXPO_PUBLIC_SUPABASE_URL hoặc EXPO_PUBLIC_SUPABASE_ANON_KEY trong bản build.')}
        hint={tr('Dev: tạo file .env từ .env.example. APK EAS: chạy eas env:create cho cả hai biến (profile preview/production) rồi build lại.')}
      />
    )
  }

  // Màn loading trong lúc chờ kiểm tra session lần đầu
  if (!isReady) {
    return (
      <View style={authStyles.loadingContainer}>
        <StatusBar style="light" />
        <ActivityIndicator size="large" color="#22C55E" />
      </View>
    )
  }

  if (authBootstrapError) {
    return (
      <ConfigErrorScreen
        title={tr('Lỗi khởi động')}
        message={authBootstrapError}
        hint={tr('Kiểm tra kết nối Internet và cấu hình Supabase trên máy chủ.')}
      />
    )
  }

  // Chưa đăng nhập → hiện màn LoginScreen
  if (!session) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        <LoginScreen />
      </SafeAreaProvider>
    )
  }

  // Đã có session — chờ fetch profile (F24)
  if (isLoadingProfile || !currentUserProfile) {
    return (
      <View style={authStyles.loadingContainer}>
        <StatusBar style="light" />
        <ActivityIndicator size="large" color="#22C55E" />
      </View>
    )
  }

  // B11 — splash động chờ bootstrap locations/products (hoặc timeout 5s)
  if (!bootstrapDone) {
    return (
      <AppLoadingScreen
        isDataReady={dataReady}
        onComplete={() => setBootstrapDone(true)}
      />
    )
  }

  // Đã đăng nhập + profile OK + bootstrap xong → wrap navigator trong View bắt touch để reset timer
  return (
    <SafeAreaProvider>
      <View style={{ flex: 1 }} onTouchStart={updateActivity} onTouchEnd={updateActivity}>
        <NavigationContainer>
          <StatusBar style="light" />
          <RootStack.Navigator screenOptions={{ headerShown: false }}>
            <RootStack.Screen name="Tabs" component={TabNavigator} />
            <RootStack.Screen
              name="BarcodeScanner"
              component={BarcodeScannerScreen}
              options={{ presentation: 'fullScreenModal' }}
            />
          </RootStack.Navigator>
        </NavigationContainer>
      </View>
    </SafeAreaProvider>
  )
}

const authStyles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#111111',
  },
})
