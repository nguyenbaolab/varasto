import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fakeBucket } from './helpers/fakeBucket.mjs'
import { deleteProductImage, uploadNoteImage, uploadProductImage } from '../utils/imageUtils.ts'

let bucket
beforeEach(() => {
  bucket = fakeBucket()
  globalThis.__manipulator = { width: 3000, height: 3000 }
  globalThis.__supabase = { storage: { from: () => bucket } }
})
const text = (path) => new TextDecoder().decode(bucket.files.get(path))

test('upload compresses to 1200 px and makes a 360 px thumbnail from it', async () => {
  const url = await uploadProductImage('p1', 'photo')
  const version = /\?v=(\d+)$/.exec(url)[1]
  assert.equal(text(`p1-${version}.jpg`), 'photo>1200x1200@0.8')
  assert.equal(text(`thumbs/p1-${version}_${version}.jpg`), 'photo>1200x1200@0.8>360x360@0.7')
})

test('the thumbnail keeps the short side large enough for a square cell', async () => {
  globalThis.__manipulator = { width: 4000, height: 3000 }
  const url = await uploadProductImage('p1', 'photo')
  const version = /\?v=(\d+)$/.exec(url)[1]
  assert.match(text(`thumbs/p1-${version}_${version}.jpg`), />480x360@0\.7$/)
})

test('a thumbnail that fails to render does not fail the upload', async () => {
  globalThis.__manipulator.fail = (out) => out.endsWith('@0.7')
  const url = await uploadProductImage('p1', 'photo')
  assert.match(url, /p1-(\d+)\.jpg\?v=\1$/)
  assert.deepEqual(bucket.names(), [`p1-${url.split('?v=')[1]}.jpg`])
})

test('note images get thumbnails under thumbs/notes', async () => {
  await uploadNoteImage('n1', 'photo')
  assert.match(bucket.names().join(), /^notes\/n1-(\d+)\.jpg,thumbs\/notes\/n1-\1_\1\.jpg$/)
})

test('every upload gets its own file, so the picture in use is never overwritten', async () => {
  const first = await uploadProductImage('p1', 'first')
  const second = await uploadProductImage('p1', 'second')
  assert.notEqual(first.split('?')[0], second.split('?')[0])
  assert.equal(bucket.names().length, 4)
})

test('delete removes image and thumbnails', async () => {
  await uploadProductImage('p1', 'photo')
  await deleteProductImage('p1')
  assert.deepEqual(bucket.names(), [])
})
