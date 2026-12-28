import { create } from 'zustand'
import AsyncStorage from '@react-native-async-storage/async-storage'

import {
  DEFAULT_DISCOUNT_LEVELS,
  discountLevelsError,
  type DiscountLevel,
} from '../utils/discountSuggestion'

/** Kept on the phone: the database has no place for it, so each phone has its own. */
export const DISCOUNT_LEVELS_KEY = 'discount_levels'

type DiscountSettingsStore = {
  levels: readonly DiscountLevel[]
  loadLevels: () => Promise<void>
  /** Returns what is wrong, or null once saved. */
  saveLevels: (levels: readonly DiscountLevel[]) => Promise<string | null>
  resetLevels: () => Promise<void>
}

function readLevels(raw: string | null): readonly DiscountLevel[] {
  if (!raw) return DEFAULT_DISCOUNT_LEVELS
  try {
    const value = JSON.parse(raw) as DiscountLevel[]
    return Array.isArray(value) && !discountLevelsError(value) ? value : DEFAULT_DISCOUNT_LEVELS
  } catch {
    return DEFAULT_DISCOUNT_LEVELS
  }
}

export const useDiscountSettingsStore = create<DiscountSettingsStore>((set) => ({
  levels: DEFAULT_DISCOUNT_LEVELS,

  loadLevels: async () => {
    set({ levels: readLevels(await AsyncStorage.getItem(DISCOUNT_LEVELS_KEY)) })
  },

  saveLevels: async (levels) => {
    const error = discountLevelsError(levels)
    if (error) return error
    await AsyncStorage.setItem(DISCOUNT_LEVELS_KEY, JSON.stringify(levels))
    set({ levels })
    return null
  },

  resetLevels: async () => {
    await AsyncStorage.removeItem(DISCOUNT_LEVELS_KEY)
    set({ levels: DEFAULT_DISCOUNT_LEVELS })
  },
}))
