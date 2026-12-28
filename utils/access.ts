/** What each role may do. Screens ask through the hooks in `stores/authStore`. */

import type { UserRole } from '../types'

/** Guests look only; everyone else may change stock. */
export function canWriteRole(role: UserRole | null | undefined): boolean {
  return role !== 'guest'
}

export function isAdminRole(role: UserRole | null | undefined): boolean {
  return role === 'admin' || role === 'super_admin'
}
