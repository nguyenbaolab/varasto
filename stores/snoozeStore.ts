import { create } from 'zustand'
import AsyncStorage from '@react-native-async-storage/async-storage'

import { todayISO } from '../utils/lotStatus'
import { parseSnoozes, pruneSnoozes, type SnoozeMap } from '../utils/snooze'

export const SNOOZE_KEY = 'today_snoozes'

type SnoozeStore = {
  snoozes: SnoozeMap
  loadSnoozes: () => Promise<void>
  snooze: (lotId: string, signature: string, today?: string) => Promise<void>
  clearSnoozes: () => Promise<void>
}

export const useSnoozeStore = create<SnoozeStore>((set, get) => ({
  snoozes: {},

  loadSnoozes: async () => {
    const stored = parseSnoozes(await AsyncStorage.getItem(SNOOZE_KEY))
    set({ snoozes: pruneSnoozes(stored, todayISO()) })
  },

  snooze: async (lotId, signature, today = todayISO()) => {
    const snoozes = { ...pruneSnoozes(get().snoozes, today), [lotId]: { day: today, signature } }
    set({ snoozes })
    await AsyncStorage.setItem(SNOOZE_KEY, JSON.stringify(snoozes))
  },

  clearSnoozes: async () => {
    set({ snoozes: {} })
    await AsyncStorage.removeItem(SNOOZE_KEY)
  },
}))
