import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runBackfill, runBackup } from '../tools/backfill-core.mjs'
import { resizeToThumbnail } from '../tools/resize.mjs'
import { thumbnailUrl } from '../utils/thumbnails.ts'
import { fakeBucket } from './helpers/fakeBucket.mjs'

const BASE = 'https://example.test/storage/v1/object/public/product-images/'
const pad = (i) => String(i).padStart(3, '0')
const rows = Array.from({ length: 25 }, (_, i) => ({
  id: `p${pad(i)}`,
  source: 'products',
  image_url: `${BASE}p${pad(i)}.jpg?v=${i + 1}`,
}))
const originals = () => Object.fromEntries(rows.map((row) => [`p${row.id.slice(1)}.jpg`, `original ${row.id}`]))
const resize = async (buffer) => Buffer.from(`small ${buffer}`)

/** A bucket like Supabase's: list() includes sub-folders, which have no id. */
function bucketWithFolders(files, options) {
  const bucket = fakeBucket(files, options)
  bucket.list = async (folder, { limit = 100, offset = 0 } = {}) => {
    const prefix = folder ? `${folder}/` : ''
    const names = new Map()
    for (const path of bucket.files.keys()) {
      if (!path.startsWith(prefix)) continue
      const rest = path.slice(prefix.length)
      const slash = rest.indexOf('/')
      if (slash < 0) names.set(rest, path)
      else names.set(rest.slice(0, slash), null)
    }
    const data = [...names]
      .map(([name, id]) => ({ name, id }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(offset, offset + limit)
    return { data, error: null }
  }
  return bucket
}

const snapshot = (bucket) =>
  [...bucket.files]
    .filter(([path]) => !path.startsWith('thumbs/'))
    .map(([path, body]) => `${path}=${body}`)
    .sort()

test('a dry run writes nothing and downloads nothing', async () => {
  const bucket = bucketWithFolders(originals())
  bucket.download = () => assert.fail('dry run must not download')
  const logged = []
  const result = await runBackfill({ bucket, rows, resize, log: (line) => logged.push(line) })
  assert.equal(result.missing, 25)
  assert.equal(result.created, 0)
  assert.equal(logged.length, 10)
  assert.equal(bucket.calls.upload.length, 0)
  assert.equal(bucket.calls.remove.length, 0)
})

test('creates 10 at a time, skips finished ones on the next run, keeps originals', async () => {
  const bucket = bucketWithFolders(originals())
  const before = snapshot(bucket)

  const first = await runBackfill({ bucket, rows, resize, apply: true })
  assert.equal(first.created, 10)
  const second = await runBackfill({ bucket, rows, resize, apply: true })
  assert.equal(second.alreadyDone, 10)
  assert.equal(second.created, 10)
  const rest = await runBackfill({ bucket, rows, resize, apply: true, limit: Infinity })
  assert.equal(rest.created, 5)
  const again = await runBackfill({ bucket, rows, resize, apply: true, limit: Infinity })
  assert.equal(again.created, 0)
  assert.equal(again.alreadyDone, 25)

  assert.deepEqual(snapshot(bucket), before, 'originals are untouched')
  assert.equal(bucket.calls.remove.length, 0)
  assert.equal(bucket.calls.upload.length, 25)
  assert.ok(bucket.calls.upload.every((c) => c.path.startsWith('thumbs/') && c.options.upsert === false))
  // The app looks for exactly these names.
  for (const row of rows) assert.ok(bucket.files.has(thumbnailUrl(row.image_url).slice(BASE.length)))
})

test('note images go under thumbs/notes and foreign URLs are skipped', async () => {
  const bucket = bucketWithFolders({ 'notes/n1.jpg': 'note' })
  const result = await runBackfill({
    bucket,
    resize,
    apply: true,
    rows: [
      { id: 'n1', source: 'internal_notes', image_url: `${BASE}notes/n1.jpg?v=9` },
      { id: 'x', source: 'products', image_url: 'https://elsewhere.test/x.jpg' },
      { id: 'y', source: 'products', image_url: null },
    ],
  })
  assert.equal(result.created, 1)
  assert.equal(result.notManaged, 1)
  assert.ok(bucket.files.has('thumbs/notes/n1_9.jpg'))
})

test('a broken image is listed and does not stop the others', async () => {
  const files = originals()
  delete files['p000.jpg']
  const bucket = bucketWithFolders(files)
  const result = await runBackfill({ bucket, rows, resize, apply: true, limit: Infinity })
  assert.equal(result.created, 24)
  assert.deepEqual(
    result.failures.map((f) => [f.id, f.objectPath]),
    [['p000', 'p000.jpg']],
  )
  assert.equal(result.stoppedEarly, false)
})

test('stops when uploads are refused one after another', async () => {
  const bucket = bucketWithFolders(originals(), { failUpload: () => true })
  const result = await runBackfill({ bucket, rows, resize, apply: true, limit: Infinity })
  assert.equal(result.stoppedEarly, true)
  assert.equal(result.failures.length, 5)
})

test('backup copies originals only and never rewrites a saved file', async () => {
  const bucket = bucketWithFolders({ 'p1.jpg': 'a', 'notes/n1.jpg': 'b', 'thumbs/p1_1.jpg': 'c' })
  const saved = new Map()
  const target = {
    has: async (path) => saved.has(path),
    write: async (path, bytes) => saved.set(path, bytes.toString()),
  }
  assert.equal((await runBackup({ bucket, target })).saved, 2)
  assert.deepEqual([...saved.keys()].sort(), ['notes/n1.jpg', 'p1.jpg'])
  const again = await runBackup({ bucket, target })
  assert.equal(again.saved, 0)
  assert.equal(again.alreadyThere, 2)
  assert.equal(bucket.calls.upload.length + bucket.calls.remove.length, 0)
})

test('the real resizer makes a 360 px JPEG much smaller than the original', async () => {
  const Jimp = (await import('jimp-compact')).default
  const image = await new Jimp(1200, 1200, 0x3366ffff)
  image.scan(0, 0, 1200, 1200, (x, y, i) => {
    image.bitmap.data[i] = (x * y) % 251
    image.bitmap.data[i + 1] = (x + y) % 241
  })
  const original = await image.quality(80).getBufferAsync('image/jpeg')
  const thumb = await resizeToThumbnail(original)
  const decoded = await Jimp.read(thumb)
  assert.equal(decoded.getMIME(), 'image/jpeg')
  assert.deepEqual([decoded.bitmap.width, decoded.bitmap.height], [360, 360])
  assert.ok(thumb.length < original.length / 4, `${thumb.length} of ${original.length}`)
})

const CLI = fileURLToPath(new URL('../tools/backfill-thumbnails.mjs', import.meta.url))
const run = (args, env) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })

test('the command refuses to run without settings or with unknown options', () => {
  const noEnv = run([], { EXPO_PUBLIC_SUPABASE_URL: '', EXPO_PUBLIC_SUPABASE_ANON_KEY: '' })
  assert.equal(noEnv.status, 1)
  assert.match(noEnv.stderr, /are not set/)
  const typo = run(['--aply'], {})
  assert.equal(typo.status, 1)
  assert.match(typo.stderr, /Unknown or incomplete option/)
})
