/**
 * Storage steps for an image and its thumbnail. The bucket client is passed in so
 * the order of operations and the failure handling can be tested with a fake.
 */
import {
  THUMB_CACHE_SECONDS,
  isThumbnailOf,
  thumbnailLocation,
  thumbnailPath,
} from './thumbnails'

export type BucketApi = {
  upload(
    path: string,
    body: ArrayBuffer,
    options: { contentType: string; upsert: boolean; cacheControl?: string },
  ): Promise<{ error: { message?: string } | null }>
  getPublicUrl(path: string): { data: { publicUrl: string } }
  list(
    folder: string,
    options: { search: string; limit: number },
  ): Promise<{ data: { name: string }[] | null; error: { message?: string } | null }>
  remove(paths: string[]): Promise<{ error: { message?: string } | null }>
}

/**
 * Best effort: removes every thumbnail version of `objectPath` except `keepPath`.
 * Leftovers are harmless (their names are never read again), so this never throws.
 */
export async function removeThumbnails(
  bucket: BucketApi,
  objectPath: string,
  keepPath?: string,
): Promise<void> {
  try {
    const { folder, stem } = thumbnailLocation(objectPath)
    const { data, error } = await bucket.list(folder, { search: stem, limit: 100 })
    if (error || !data) return
    const stale = data
      .filter((file) => isThumbnailOf(file.name, stem))
      .map((file) => `${folder}/${file.name}`)
      .filter((path) => path !== keepPath)
    if (stale.length > 0) await bucket.remove(stale)
  } catch {
    // ignored on purpose, see above
  }
}

/**
 * Uploads the original, then its thumbnail. Only a failed original upload is an
 * error: without a thumbnail every screen falls back to the original.
 * Returns the public URL of the original including its `?v=` version.
 */
export async function saveImageWithThumbnail(params: {
  bucket: BucketApi
  objectPath: string
  original: ArrayBuffer
  makeThumbnail: () => Promise<ArrayBuffer>
  version: string
  onThumbnailError?: (error: unknown) => void
}): Promise<string> {
  const { bucket, objectPath, original, makeThumbnail, version, onThumbnailError } = params

  const { error } = await bucket.upload(objectPath, original, {
    contentType: 'image/jpeg',
    upsert: true,
  })
  if (error) throw new Error(error.message || 'Image upload failed')

  const thumbPath = thumbnailPath(objectPath, version)
  try {
    const thumbnail = await makeThumbnail()
    const uploaded = await bucket.upload(thumbPath, thumbnail, {
      contentType: 'image/jpeg',
      upsert: true,
      cacheControl: THUMB_CACHE_SECONDS,
    })
    if (uploaded.error) throw new Error(uploaded.error.message || 'Thumbnail upload failed')
  } catch (thumbError) {
    onThumbnailError?.(thumbError)
  }

  // The original has been overwritten, so every older thumbnail is out of date.
  await removeThumbnails(bucket, objectPath, thumbPath)

  return `${bucket.getPublicUrl(objectPath).data.publicUrl}?v=${version}`
}

/** Deletes the original and its thumbnails. A file that is already gone is not an error. */
export async function removeImageWithThumbnails(
  bucket: BucketApi,
  objectPath: string,
): Promise<void> {
  const { error } = await bucket.remove([objectPath])
  if (error && !(error.message ?? '').toLowerCase().includes('not found')) {
    throw new Error(error.message || 'Image delete failed')
  }
  await removeThumbnails(bucket, objectPath)
}

/** True for a picture of the record stored under `base`: `<base>.jpg` or `<base>-<number>.jpg`. */
export function isImageOf(objectPath: string, base: string): boolean {
  return objectPath.startsWith(base) && /^(-\d+)?\.jpg$/.test(objectPath.slice(base.length))
}

/** Deletes every picture a record has had, including uploads that were never saved on its row. */
export async function removeRecordImages(bucket: BucketApi, base: string): Promise<void> {
  // Older app builds used this one name.
  await removeImageWithThumbnails(bucket, `${base}.jpg`)

  const slash = base.lastIndexOf('/')
  const folder = base.slice(0, Math.max(slash, 0))
  const { data } = await bucket.list(folder, { search: base.slice(slash + 1), limit: 100 })
  for (const file of data ?? []) {
    const path = folder ? `${folder}/${file.name}` : file.name
    if (isImageOf(path, base)) await removeImageWithThumbnails(bucket, path)
  }
}
