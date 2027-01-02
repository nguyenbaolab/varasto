/** Chọn ngôn ngữ trên điện thoại: theo máy ở lần đầu, sau đó theo lựa chọn đã lưu. */

import AsyncStorage from '@react-native-async-storage/async-storage'
import { I18nManager } from 'react-native'
import { resolveLanguage, setLanguage, type Language } from '../utils/i18n'

const STORAGE_KEY = 'language'

/** Android và iOS trả `vi_VN`; web không có nên dùng Intl (ngôn ngữ trình duyệt). */
export function deviceLanguageTag(): string {
  const native = (I18nManager?.getConstants?.() as { localeIdentifier?: string | null } | undefined)
    ?.localeIdentifier
  return native || Intl.DateTimeFormat().resolvedOptions().locale
}

let chosen = false

/** Gọi một lần lúc mở app. */
export async function loadLanguage(): Promise<void> {
  const device = deviceLanguageTag()
  let stored: string | null = null
  try {
    stored = await AsyncStorage.getItem(STORAGE_KEY)
  } catch (e) {
    if (__DEV__) console.warn('[language] load:', e)
  }
  // Người dùng bấm nút đổi trong lúc đang đọc thì giữ lựa chọn vừa bấm.
  if (!chosen) setLanguage(resolveLanguage(stored, device))
}

export async function chooseLanguage(language: Language): Promise<void> {
  chosen = true
  setLanguage(language)
  try {
    await AsyncStorage.setItem(STORAGE_KEY, language)
  } catch (e) {
    if (__DEV__) console.warn('[language] save:', e)
  }
}

// Trước khi đọc xong lựa chọn đã lưu, hiện theo ngôn ngữ máy.
setLanguage(resolveLanguage(null, deviceLanguageTag()))
