import { useCallback, useEffect, useRef } from 'react'
import { useFocusEffect } from '@react-navigation/native'
import { supabase } from './supabase'
import { createRefreshGate } from '../utils/refreshGate'

const DEBOUNCE_MS = 2_000

/**
 * Reloads a screen when the given tables change, but only while it is visible;
 * changes that arrive in the background are applied on the next focus.
 * `tables` must be a stable list. Returns `markLoaded` for the screen's own
 * full loads, so they are not repeated.
 */
export function useRealtimeRefresh(
  channelName: string,
  tables: readonly string[],
  refresh: () => void,
): () => void {
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  const gateRef = useRef<ReturnType<typeof createRefreshGate> | null>(null)
  if (!gateRef.current) {
    gateRef.current = createRefreshGate(() => refreshRef.current(), DEBOUNCE_MS)
  }
  const gate = gateRef.current

  const tableKey = tables.join(',')
  useEffect(() => {
    let channel = supabase.channel(`${channelName}-${Date.now()}`, {
      config: { private: true }, // SEC-08: yêu cầu authenticated token
    })
    for (const table of tableKey.split(',')) {
      channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, () =>
        gate.notify(),
      )
    }
    channel.subscribe()

    return () => {
      gate.dispose()
      void supabase.removeChannel(channel)
    }
  }, [channelName, tableKey, gate])

  useFocusEffect(
    useCallback(() => {
      gate.setFocused(true)
      return () => gate.setFocused(false)
    }, [gate]),
  )

  return useCallback(() => gate.clear(), [gate])
}
