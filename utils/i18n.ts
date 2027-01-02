/**
 * Giao diện hai ngôn ngữ. Chuỗi tiếng Việt trong code là khoá và cũng là bản
 * tiếng Việt; bản tiếng Anh nằm trong `i18n.en.ts`.
 * Chỉ dịch chữ của app, không dịch dữ liệu người dùng nhập.
 */

import { useSyncExternalStore } from 'react'
import { en } from './i18n.en'

export type Language = 'vi' | 'en'

export type TranslationVars = Record<string, unknown>

const CONTEXT = /\|\|\w+$/

let current: Language = 'vi'
const listeners = new Set<() => void>()

/** Lần đầu: thiết bị tiếng Việt thì dùng tiếng Việt, còn lại tiếng Anh. */
export function languageFromDevice(tag: string | null | undefined): Language {
  return /^vi($|[-_])/i.test(tag ?? '') ? 'vi' : 'en'
}

/** Lựa chọn đã lưu thắng ngôn ngữ thiết bị. */
export function resolveLanguage(stored: string | null | undefined, deviceTag: string | null | undefined): Language {
  return stored === 'vi' || stored === 'en' ? stored : languageFromDevice(deviceTag)
}

export function getLanguage(): Language {
  return current
}

export function setLanguage(next: Language): void {
  if (next === current) return
  current = next
  listeners.forEach((listener) => listener())
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Component nào hiện chữ thì gọi hook này để vẽ lại khi đổi ngôn ngữ. */
export function useLang(): Language {
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage)
}

/** Locale dùng cho ngày và số. */
export function locale(): string {
  return current === 'vi' ? 'vi-VN' : 'en-GB'
}

/** Điền `{tên}`; `{tên|số ít|số nhiều}` chọn chữ theo giá trị của `tên`. */
export function tr(vi: string, vars?: TranslationVars): string {
  // `||…` cuối khoá phân biệt hai nghĩa của cùng một chữ tiếng Việt.
  const text = current === 'en' ? (en[vi] ?? vi.replace(CONTEXT, '')) : vi.replace(CONTEXT, '')
  if (!vars) return text
  return text.replace(/\{(\w+)(?:\|([^{}|]*)\|([^{}|]*))?\}/g, (match, name: string, one?: string, many?: string) => {
    if (!(name in vars)) return match
    if (one !== undefined) return Number(vars[name]) === 1 ? one : many!
    const value = vars[name]
    // Giống JSX: null, undefined, boolean không hiện gì.
    return value == null || typeof value === 'boolean' ? '' : String(value)
  })
}
