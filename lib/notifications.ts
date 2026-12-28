import { AppState, Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import { supabase } from './supabase'
import { useWarehouseStore } from '../stores/warehouseStore'
import { collectExpiryItems, type ExpiringEntryItem } from '../utils/expiryCountUtils'
import { planExpiryReminders } from '../utils/expiryReminders'
import { onExpiryDataWrite } from '../utils/dataWrites'
import { todayISO } from '../utils/lotStatus'
import type { Location, Zone } from '../types'

export type AppSettings = {
  id: string
  notification_enabled: boolean
  notification_time: string
  updated_at?: string
}

const CHANNEL_ID = 'expiry-alerts'
/**
 * Rescheduling reloads the lots, so wait for editing to pause. Leaving the app
 * reschedules at once, which is when the reminders have to be right.
 */
const WRITE_DEBOUNCE_MS = 60_000
/** Coming back to the app after this long picks up what other phones changed. */
const STALE_AFTER_MS = 10 * 60_000

/** Bumped by every cancel, so a run that started before it schedules nothing more. */
let generation = 0
let running: Promise<void> | null = null
let runAgain = false
let lastScheduledAt = 0
let lastScheduledDay = ''

/** Handler khi nhận notification lúc app foreground */
export function setupNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  })
}

export async function requestNotificationPermission(): Promise<boolean> {
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: 'Cảnh báo hết hạn',
        importance: Notifications.AndroidImportance.DEFAULT,
      })
    }
    const { status: existing } = await Notifications.getPermissionsAsync()
    if (existing === 'granted') return true
    const { status } = await Notifications.requestPermissionsAsync()
    return status === 'granted'
  } catch (e) {
    if (__DEV__) console.error('[notifications] requestPermission:', e)
    return false
  }
}

async function cancelScheduled(): Promise<void> {
  try {
    await Notifications.cancelAllScheduledNotificationsAsync()
  } catch (e) {
    if (__DEV__) console.error('[notifications] cancelAll:', e)
  }
}

/** For signing out: removes the reminders and stops any run still in progress. */
export async function cancelAllNotifications(): Promise<void> {
  generation++
  lastScheduledAt = 0
  await cancelScheduled()
}

function parseNotificationTime(time: string): { hour: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})/.exec(time.trim())
  if (!m) return { hour: 11, minute: 0 }
  const hour = Math.min(23, Math.max(0, parseInt(m[1], 10)))
  const minute = Math.min(59, Math.max(0, parseInt(m[2], 10)))
  return { hour, minute }
}

/** Replaces the whole schedule: one dated notification per day that has something to say. */
export async function scheduleExpiryReminders(
  settings: AppSettings,
  items: ExpiringEntryItem[],
  now: Date = new Date(),
): Promise<void> {
  const startedAt = generation
  await cancelScheduled()
  if (!settings.notification_enabled) return

  const { hour, minute } = parseNotificationTime(settings.notification_time)
  for (const reminder of planExpiryReminders(items, { now, hour, minute })) {
    if (startedAt !== generation) return
    await Notifications.scheduleNotificationAsync({
      identifier: reminder.id,
      content: { title: reminder.title, body: reminder.body, sound: true },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: reminder.date,
        channelId: CHANNEL_ID,
      },
    })
  }
}

async function signedIn(): Promise<boolean> {
  const { data } = await supabase.auth.getSession()
  return data.session != null
}

async function loadAndSchedule(): Promise<void> {
  const startedAt = generation
  setupNotificationHandler()
  const granted = await requestNotificationPermission()
  if (!granted) return

  const { data: settingsRow, error: settingsErr } = await supabase
    .from('app_settings')
    .select('id, notification_enabled, notification_time, updated_at')
    .limit(1)
    .maybeSingle()

  if (settingsErr) {
    if (__DEV__) console.error('[notifications] fetch app_settings:', settingsErr)
    return
  }
  if (!settingsRow) return
  const settings = settingsRow as AppSettings

  let items: ExpiringEntryItem[] = []
  if (settings.notification_enabled) {
    // Dùng chung danh sách sản phẩm và lô có hạn với app — không tải thêm bản riêng.
    const store = useWarehouseStore.getState()
    const [productsRes, entriesRes, locationsRes, zonesRes] = await Promise.all([
      store.ensureProducts(),
      store.fetchExpiryEntries(),
      supabase.from('locations').select('*'),
      supabase.from('zones').select('*'),
    ])

    const loadError =
      entriesRes.error ?? productsRes.error ?? locationsRes.error ?? zonesRes.error
    if (loadError) {
      // Số đếm từ dữ liệu thiếu sẽ sai — giữ lịch nhắc cũ.
      if (__DEV__) console.error('[notifications] fetch data:', loadError)
      return
    }

    const { expiryEntries, products } = useWarehouseStore.getState()
    items = collectExpiryItems(
      expiryEntries,
      products,
      (locationsRes.data ?? []) as Location[],
      (zonesRes.data ?? []) as Zone[],
    )
  }

  // Without a session the queries answer with empty lists, which would wipe the schedule.
  if (startedAt !== generation || !(await signedIn())) return
  await scheduleExpiryReminders(settings, items)
  lastScheduledAt = Date.now()
  lastScheduledDay = todayISO()
}

/**
 * Fetch settings + data → schedule (after login, after a change, on return).
 * Calls made while a run is in progress are folded into one more run after it,
 * so two schedules never interleave.
 */
export function bootstrapExpiryNotifications(): Promise<void> {
  if (running) {
    runAgain = true
    return running
  }
  running = (async () => {
    try {
      do {
        runAgain = false
        await loadAndSchedule()
      } while (runAgain)
    } catch (e) {
      if (__DEV__) console.error('[notifications] bootstrapExpiryNotifications:', e)
    } finally {
      running = null
    }
  })()
  return running
}

/**
 * Keeps the schedule in step while someone is signed in: after saves made on
 * this phone, and when the app is opened again after a while or on a new day.
 * Returns the cleanup.
 */
export function startExpiryReminderRefresh(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  const flush = () => {
    clear()
    void bootstrapExpiryNotifications()
  }

  const stopWatching = onExpiryDataWrite(() => {
    clear()
    timer = setTimeout(flush, WRITE_DEBOUNCE_MS)
  })
  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      if (Date.now() - lastScheduledAt > STALE_AFTER_MS || lastScheduledDay !== todayISO()) flush()
    } else if (state === 'background' && timer) {
      // Do not leave a pending change to a timer that pauses in the background.
      flush()
    }
  })

  return () => {
    clear()
    stopWatching()
    appState.remove()
  }
}
