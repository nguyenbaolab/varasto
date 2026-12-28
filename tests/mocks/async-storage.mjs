// In-memory stand-in for the phone's key/value storage.
export const stored = new Map()

export default {
  getItem: async (key) => stored.get(key) ?? null,
  setItem: async (key, value) => void stored.set(key, value),
  removeItem: async (key) => void stored.delete(key),
}
