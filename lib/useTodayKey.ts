import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { todayISO } from '../utils/lotStatus'

/**
 * Today's date on the phone, updated when it changes. Screens stay mounted for
 * days, so anything memoised by date needs this to recompute after midnight.
 */
export function useTodayKey(): string {
  const [today, setToday] = useState(() => todayISO())

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const update = () => {
      setToday(todayISO())
      if (timer) clearTimeout(timer)
      const now = new Date()
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      timer = setTimeout(update, midnight.getTime() - now.getTime() + 1000)
    }
    update()
    // Timers pause in the background, so check again on return.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') update()
    })
    return () => {
      subscription.remove()
      if (timer) clearTimeout(timer)
    }
  }, [])

  return today
}
