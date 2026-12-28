/**
 * Thumbnail naming convention, shared by the app, the backfill tool and
 * varasto-viewer (which keeps an identical copy of these rules).
 *
 *   original:  <bucket>/<path>.jpg?v=<version>
 *   thumbnail: <bucket>/thumbs/<path>_<version>.jpg
 *
 * The version is part of the thumbnail file name, so replacing an image can never
 * show the previous thumbnail, even when the image was replaced by an older app
 * build that does not know about thumbnails (the new name simply does not exist
 * and the original is shown).
 *
 * This module must stay free of runtime imports: plain Node loads it too.
 */

export const IMAGE_BUCKET = 'product-images'
export const THUMB_FOLDER = 'thumbs'

/**
 * Pixel side of a thumbnail. The largest list cell is one column of the three
 * column discount grid (about 115 dp, 345 px at 3x); the 64 dp list cells need
 * 192-224 px.
 */
export const THUMB_SIDE = 360
/** JPEG quality, 0-1. */
export const THUMB_QUALITY = 0.7
/** Thumbnail names are never reused, so they can be cached for a year. */
export const THUMB_CACHE_SECONDS = '31536000'

const PUBLIC_MARKER = `/storage/v1/object/public/${IMAGE_BUCKET}/`

export type StoredImage = {
  /** Public URL prefix, ending with `<bucket>/`. */
  base: string
  objectPath: string
  version: string | null
}

/** Returns null for anything that is not an original in the image bucket (local file, external URL, thumbnail). */
export function parseImageUrl(url: string | null | undefined): StoredImage | null {
  if (!url || !/^https?:\/\//i.test(url)) return null
  const markerAt = url.indexOf(PUBLIC_MARKER)
  if (markerAt < 0) return null

  const base = url.slice(0, markerAt + PUBLIC_MARKER.length)
  const rest = url.slice(base.length).split('#')[0]
  const queryAt = rest.indexOf('?')
  const objectPath = queryAt < 0 ? rest : rest.slice(0, queryAt)
  if (!objectPath || objectPath.startsWith(`${THUMB_FOLDER}/`)) return null

  const query = queryAt < 0 ? '' : rest.slice(queryAt)
  const version = /[?&]v=([^&]+)/.exec(query)?.[1]?.replace(/[^0-9A-Za-z-]/g, '') || null
  return { base, objectPath, version }
}

function withoutExtension(path: string): string {
  return path.replace(/\.[^./]+$/, '')
}

export function thumbnailPath(objectPath: string, version: string | null): string {
  const suffix = version ? `_${version}` : ''
  return `${THUMB_FOLDER}/${withoutExtension(objectPath)}${suffix}.jpg`
}

export function thumbnailUrl(imageUrl: string | null | undefined): string | null {
  const image = parseImageUrl(imageUrl)
  if (!image) return null
  return image.base + thumbnailPath(image.objectPath, image.version)
}

/** Folder and file-name stem under which every thumbnail version of an object lives. */
export function thumbnailLocation(objectPath: string): { folder: string; stem: string } {
  const full = `${THUMB_FOLDER}/${withoutExtension(objectPath)}`
  const slash = full.lastIndexOf('/')
  return { folder: full.slice(0, slash), stem: full.slice(slash + 1) }
}

export function isThumbnailOf(fileName: string, stem: string): boolean {
  return fileName === `${stem}.jpg` || (fileName.startsWith(`${stem}_`) && fileName.endsWith('.jpg'))
}

export type ImageSource = { uri: string; isThumbnail: boolean }

/**
 * Remembers thumbnails that turned out not to exist, so a list does not request
 * the same missing file again on every scroll. Kept in memory only: after the
 * app restarts (for example after the backfill tool has run) they are tried again.
 */
export function createThumbnailTracker() {
  const missing = new Set<string>()
  return {
    /** `failedUri` is the thumbnail that just failed in the calling view, if any. */
    pick(imageUrl: string, failedUri?: string | null): ImageSource {
      const thumb = thumbnailUrl(imageUrl)
      if (!thumb || thumb === failedUri || missing.has(thumb)) {
        return { uri: imageUrl, isThumbnail: false }
      }
      return { uri: thumb, isThumbnail: true }
    },
    /** Call only after the original loaded, so an offline failure is not remembered. */
    markMissing(thumbUri: string): void {
      missing.add(thumbUri)
    },
  }
}

export const thumbnailTracker = createThumbnailTracker()
