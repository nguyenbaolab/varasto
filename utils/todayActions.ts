/** The buttons a lot gets on the Today screen. None of them saves without a further step. */

import type { DiscountSuggestion } from './discountSuggestion'
import { tr } from './i18n'

export type TodayActionId = 'move' | 'discount' | 'ok' | 'writeOff'

export type TodayAction = { id: TodayActionId; label: string; primary: boolean }

export function todayLotActions({
  canWrite,
  suggestion,
  reduced,
  writeOff = false,
}: {
  canWrite: boolean
  suggestion: DiscountSuggestion | null
  reduced: boolean
  /** The database can record write-offs. */
  writeOff?: boolean
}): { note: string | null; actions: TodayAction[] } {
  const note =
    suggestion?.kind === 'remove'
      ? tr('⚠️ Lấy khỏi kệ')
      : suggestion?.kind === 'bringToFloor'
        ? tr('Gợi ý: mang ra quầy trước, rồi giảm {percent}%', { percent: suggestion.percent })
        : null
  if (!canWrite) return { note, actions: [] }

  const actions: TodayAction[] = []
  if (suggestion?.kind === 'bringToFloor') actions.push({ id: 'move', label: tr('Mang ra quầy'), primary: true })

  const edit = reduced ? tr('Sửa giảm giá') : tr('Giảm giá')
  if (suggestion?.kind === 'discount') {
    actions.push({ id: 'discount', label: tr('Giảm {percent}%', { percent: suggestion.percent }), primary: true })
  } else if (suggestion?.kind === 'deepen') {
    actions.push({ id: 'discount', label: tr('Giảm thêm lên {percent}%', { percent: suggestion.percent }), primary: true })
  } else if (suggestion?.kind !== 'remove' || reduced) {
    // An overdue lot is never offered a new discount, only a way to correct one.
    actions.push({ id: 'discount', label: edit, primary: false })
  }

  actions.push({ id: 'ok', label: tr('Vẫn ổn'), primary: false })
  if (writeOff) actions.push({ id: 'writeOff', label: tr('Huỷ hàng'), primary: suggestion?.kind === 'remove' })
  return { note, actions }
}
