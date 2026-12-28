export const Platform = { OS: 'android' }

const listeners = new Set()
export const AppState = {
  addEventListener(_type, listener) {
    listeners.add(listener)
    return { remove: () => listeners.delete(listener) }
  },
  /** Test helper: move the app to the foreground or background. */
  emit(state) {
    for (const listener of listeners) listener(state)
  },
}
