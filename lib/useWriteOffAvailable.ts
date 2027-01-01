import { useCallback } from 'react'
import { useFocusEffect } from '@react-navigation/native'

import { useWriteOffStore } from '../stores/writeOffStore'

/** True once the database is known to accept write-offs. */
export function useWriteOffAvailable(): boolean {
  useFocusEffect(
    useCallback(() => {
      void useWriteOffStore.getState().check()
    }, []),
  )
  return useWriteOffStore((s) => s.availability === 'available')
}
