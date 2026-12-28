/**
 * Decides when a realtime change should reload a screen: debounced while the
 * screen is focused, otherwise remembered until it is focused again. Screens
 * stay mounted in tabs, so without this they reload while nobody is looking.
 */
export function createRefreshGate(refresh: () => void, delayMs: number) {
  let focused = false
  let pending = false
  let timer: ReturnType<typeof setTimeout> | null = null

  function cancelTimer() {
    if (timer) clearTimeout(timer)
    timer = null
  }

  function schedule() {
    cancelTimer()
    timer = setTimeout(() => {
      timer = null
      pending = false
      refresh()
    }, delayMs)
  }

  return {
    /** A change arrived. */
    notify() {
      pending = true
      if (focused) schedule()
    },
    setFocused(next: boolean) {
      focused = next
      if (!next) cancelTimer()
      else if (pending) schedule()
    },
    /** The screen just did a full load by itself; earlier changes are covered. */
    clear() {
      pending = false
      cancelTimer()
    },
    dispose() {
      pending = false
      cancelTimer()
    },
  }
}
