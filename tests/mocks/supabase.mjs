// Forwards to whatever fake the current test put on globalThis.__supabase.
export const supabase = {
  from: (...args) => globalThis.__supabase.from(...args),
  rpc: (...args) => globalThis.__supabase.rpc(...args),
  storage: { from: (...args) => globalThis.__supabase.storage.from(...args) },
  auth: { getSession: () => globalThis.__supabase.auth.getSession() },
}
