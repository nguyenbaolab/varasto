/** Holds what would be pending on the phone; a repeated identifier replaces. */
export const pending = new Map()

export const AndroidImportance = { DEFAULT: 3 }
export const SchedulableTriggerInputTypes = { DATE: 'date' }
export const setNotificationHandler = () => {}
export const setNotificationChannelAsync = async () => {}
export const getPermissionsAsync = async () => ({ status: 'granted' })
export const requestPermissionsAsync = async () => ({ status: 'granted' })
export async function cancelAllScheduledNotificationsAsync() {
  pending.clear()
}
export async function scheduleNotificationAsync(request) {
  await new Promise((resolve) => setImmediate(resolve))
  pending.set(request.identifier, request)
}
