// Logic of the thumbnail backfill tool, with the Storage bucket and the resizer
// passed in so it can be tested against a fake. It has no way to delete or
// overwrite anything: the only write is a new file under thumbs/.
import {
  THUMB_CACHE_SECONDS,
  THUMB_FOLDER,
  parseImageUrl,
  thumbnailPath,
} from '../utils/thumbnails.ts'

const LIST_PAGE = 1000
/** This many refused uploads in a row means permissions or network, not one bad image. */
const MAX_UPLOAD_FAILURES_IN_A_ROW = 5

/** Every file directly inside `folder` ('' is the bucket root). */
export async function listFiles(bucket, folder) {
  const files = []
  for (let offset = 0; ; ) {
    const { data, error } = await bucket.list(folder, {
      limit: LIST_PAGE,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    })
    if (error) throw new Error(`Cannot list "${folder || '/'}": ${error.message}`)
    if (data.length === 0) return files
    offset += data.length
    for (const item of data) {
      // Sub-folders are listed too and have no id.
      if (item.id !== null) files.push(folder ? `${folder}/${item.name}` : item.name)
    }
  }
}

const folderOf = (path) => path.slice(0, path.lastIndexOf('/'))

/** Sorts database rows into: thumbnail missing, already there, not an image of this app. */
export async function planBackfill(bucket, rows) {
  const wanted = []
  let notManaged = 0
  const seen = new Set()
  for (const row of rows) {
    if (!row.image_url) continue
    const image = parseImageUrl(row.image_url)
    if (!image) {
      notManaged += 1
      continue
    }
    const thumbPath = thumbnailPath(image.objectPath, image.version)
    if (seen.has(thumbPath)) continue
    seen.add(thumbPath)
    wanted.push({ id: row.id, source: row.source, objectPath: image.objectPath, thumbPath })
  }

  const existing = new Set()
  for (const folder of new Set([THUMB_FOLDER, ...wanted.map((item) => folderOf(item.thumbPath))])) {
    for (const path of await listFiles(bucket, folder)) existing.add(path)
  }

  const todo = wanted.filter((item) => !existing.has(item.thumbPath))
  return { total: wanted.length, alreadyDone: wanted.length - todo.length, notManaged, todo }
}

async function downloadBytes(bucket, path) {
  const { data, error } = await bucket.download(path)
  if (error || !data) throw new Error(`download: ${error?.message ?? 'no data'}`)
  return Buffer.from(await data.arrayBuffer())
}

export async function runBackfill({ bucket, rows, resize, apply = false, limit = 10, log = () => {} }) {
  const plan = await planBackfill(bucket, rows)
  const batch = plan.todo.slice(0, limit)
  const result = {
    total: plan.total,
    alreadyDone: plan.alreadyDone,
    notManaged: plan.notManaged,
    missing: plan.todo.length,
    created: 0,
    originalBytes: 0,
    thumbnailBytes: 0,
    failures: [],
    stoppedEarly: false,
  }

  if (!apply) {
    for (const item of batch) log(`would create ${item.thumbPath}  (from ${item.objectPath})`)
    return result
  }

  let uploadFailuresInARow = 0
  for (const [index, item] of batch.entries()) {
    const fail = (reason) => {
      result.failures.push({ ...item, reason })
      log(`[${index + 1}/${batch.length}] FAILED ${item.objectPath}: ${reason}`)
    }

    let thumbnail
    let originalSize
    try {
      const original = await downloadBytes(bucket, item.objectPath)
      originalSize = original.length
      thumbnail = await resize(original)
    } catch (error) {
      fail(error.message)
      continue
    }

    if (!item.thumbPath.startsWith(`${THUMB_FOLDER}/`)) {
      throw new Error(`Refusing to write outside ${THUMB_FOLDER}/: ${item.thumbPath}`)
    }
    let uploadError
    try {
      ;({ error: uploadError } = await bucket.upload(item.thumbPath, thumbnail, {
        contentType: 'image/jpeg',
        cacheControl: THUMB_CACHE_SECONDS,
        upsert: false,
      }))
    } catch (error) {
      uploadError = error
    }
    if (uploadError) {
      fail(`upload: ${uploadError.message}`)
      uploadFailuresInARow += 1
      if (uploadFailuresInARow >= MAX_UPLOAD_FAILURES_IN_A_ROW) {
        result.stoppedEarly = true
        break
      }
      continue
    }

    uploadFailuresInARow = 0
    result.created += 1
    result.originalBytes += originalSize
    result.thumbnailBytes += thumbnail.length
    log(`[${index + 1}/${batch.length}] ${item.thumbPath}  ${Math.round(thumbnail.length / 1024)} KB`)
  }
  return result
}

/**
 * Copies every original image to the computer. `target` is
 * { has(path), write(path, bytes) }; files that are already there are left alone.
 */
export async function runBackup({ bucket, target, log = () => {} }) {
  const paths = [...(await listFiles(bucket, '')), ...(await listFiles(bucket, 'notes'))]
  const result = { total: paths.length, saved: 0, alreadyThere: 0, failures: [] }
  for (const [index, path] of paths.entries()) {
    if (await target.has(path)) {
      result.alreadyThere += 1
      continue
    }
    try {
      await target.write(path, await downloadBytes(bucket, path))
      result.saved += 1
      log(`[${index + 1}/${paths.length}] ${path}`)
    } catch (error) {
      result.failures.push({ objectPath: path, reason: error.message })
      log(`[${index + 1}/${paths.length}] FAILED ${path}: ${error.message}`)
    }
  }
  return result
}
