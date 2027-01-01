/**
 * Watches the Supabase client's requests for writes that can change what the
 * expiry reminders say. One hook here covers every screen that saves.
 */

const EXPIRY_TABLES = /\/rest\/v1\/(inventory_entries|products|zones|locations|rpc\/write_off_lot)(\?|$)/

export function isExpiryDataWrite(url: string, method: string): boolean {
  const verb = method.toUpperCase()
  return verb !== 'GET' && verb !== 'HEAD' && EXPIRY_TABLES.test(url)
}

const listeners = new Set<() => void>()

export function onExpiryDataWrite(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Wraps `fetch`; listeners run after a successful write. */
export function watchExpiryWrites(baseFetch: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await baseFetch(input, init)
    const url = typeof input === 'string' ? input : 'url' in input ? input.url : String(input)
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
    if (response.ok && isExpiryDataWrite(url, method)) {
      for (const listener of listeners) listener()
    }
    return response
  }
}
