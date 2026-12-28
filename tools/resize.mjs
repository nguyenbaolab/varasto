import { jimpAsync } from '@expo/image-utils'
import { THUMB_QUALITY, THUMB_SIDE } from '../utils/thumbnails.ts'

/** Centre-cropped square JPEG, which is what the square list cells show anyway. */
export function resizeToThumbnail(original) {
  return jimpAsync(
    { input: original, format: 'image/jpeg', quality: Math.round(THUMB_QUALITY * 100) },
    [{ operation: 'resize', width: THUMB_SIDE, height: THUMB_SIDE, fit: 'cover' }],
  )
}
