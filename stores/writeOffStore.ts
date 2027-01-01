/** Whether the database can record write-offs. Asked again after each sign-in. */

import { create } from 'zustand'
import { supabase } from '../lib/supabase'
import { isMissingTableError } from '../utils/writeOff'

export type WriteOffAvailability = 'unknown' | 'available' | 'missing'

type WriteOffState = {
  availability: WriteOffAvailability
  /** `force` asks again even when the last answer was «missing». */
  check: (force?: boolean) => Promise<void>
  markMissing: () => void
  reset: () => void
}

export const useWriteOffStore = create<WriteOffState>((set, get) => ({
  availability: 'unknown',

  check: async (force = false) => {
    const current = get().availability
    if (current === 'available' || (current === 'missing' && !force)) return
    try {
      const { error } = await supabase.from('stock_write_offs').select('id').limit(1)
      if (!error) set({ availability: 'available' })
      else if (isMissingTableError(error)) set({ availability: 'missing' })
      // Any other failure (network…) proves nothing: ask again next time.
    } catch {
      // same
    }
  },

  markMissing: () => set({ availability: 'missing' }),
  reset: () => set({ availability: 'unknown' }),
}))
