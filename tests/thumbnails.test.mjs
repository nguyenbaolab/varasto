import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createThumbnailTracker,
  isThumbnailOf,
  parseImageUrl,
  thumbnailUrl,
} from '../utils/thumbnails.ts'

const BASE = 'https://example.test/storage/v1/object/public/product-images/'

test('thumbnail URL carries the version of the original in its file name', () => {
  assert.equal(thumbnailUrl(`${BASE}abc.jpg?v=1700`), `${BASE}thumbs/abc_1700.jpg`)
  assert.equal(thumbnailUrl(`${BASE}notes/n1.jpg?v=5`), `${BASE}thumbs/notes/n1_5.jpg`)
  assert.equal(thumbnailUrl(`${BASE}abc.jpg`), `${BASE}thumbs/abc.jpg`)
})

test('a replaced image never maps to the previous thumbnail', () => {
  assert.notEqual(thumbnailUrl(`${BASE}abc.jpg?v=1`), thumbnailUrl(`${BASE}abc.jpg?v=2`))
})

test('local files, external URLs and thumbnails have no thumbnail', () => {
  for (const url of [
    'file:///tmp/photo.jpg',
    'https://example.test/other.jpg',
    `${BASE}thumbs/abc_1.jpg`,
    '',
    null,
    undefined,
  ]) {
    assert.equal(thumbnailUrl(url), null, String(url))
  }
  assert.equal(parseImageUrl(`${BASE}abc.jpg?v=12`).objectPath, 'abc.jpg')
})

test('thumbnail versions of one object are told apart from other objects', () => {
  assert.ok(isThumbnailOf('abc_1.jpg', 'abc'))
  assert.ok(isThumbnailOf('abc.jpg', 'abc'))
  assert.ok(!isThumbnailOf('abcd_1.jpg', 'abc'))
  assert.ok(!isThumbnailOf('xabc_1.jpg', 'abc'))
})

test('picks the thumbnail, falls back to the original, and remembers a missing one', () => {
  const tracker = createThumbnailTracker()
  const original = `${BASE}abc.jpg?v=1`
  const thumb = `${BASE}thumbs/abc_1.jpg`

  assert.deepEqual(tracker.pick(original), { uri: thumb, isThumbnail: true })
  assert.deepEqual(tracker.pick(original, thumb), { uri: original, isThumbnail: false })
  // Not remembered until the original has loaded.
  assert.equal(tracker.pick(original).uri, thumb)

  tracker.markMissing(thumb)
  assert.deepEqual(tracker.pick(original), { uri: original, isThumbnail: false })
  // A new version of the same image is tried again.
  assert.equal(tracker.pick(`${BASE}abc.jpg?v=2`).uri, `${BASE}thumbs/abc_2.jpg`)
})

test('non-storage images are shown as they are', () => {
  const tracker = createThumbnailTracker()
  assert.deepEqual(tracker.pick('file:///tmp/new.jpg'), {
    uri: 'file:///tmp/new.jpg',
    isThumbnail: false,
  })
})
