import { test } from 'node:test'
import assert from 'node:assert/strict'
import { removeImageWithThumbnails, saveImageWithThumbnail } from '../utils/imageStorage.ts'
import { thumbnailUrl } from '../utils/thumbnails.ts'
import { fakeBucket } from './helpers/fakeBucket.mjs'

const bytes = (text) => new TextEncoder().encode(text).buffer
const save = (bucket, version, overrides = {}) =>
  saveImageWithThumbnail({
    bucket,
    objectPath: 'p1.jpg',
    original: bytes(`original ${version}`),
    makeThumbnail: async () => bytes(`thumb ${version}`),
    version,
    ...overrides,
  })

test('stores the original and a long-cached thumbnail', async () => {
  const bucket = fakeBucket()
  const url = await save(bucket, '10')
  assert.deepEqual(bucket.names(), ['p1.jpg', 'thumbs/p1_10.jpg'])
  assert.ok(url.endsWith('p1.jpg?v=10'))
  assert.ok(thumbnailUrl(url).endsWith('thumbs/p1_10.jpg'))
  assert.equal(bucket.calls.upload[1].options.cacheControl, '31536000')
})

test('a thumbnail that cannot be created still saves the original', async () => {
  const bucket = fakeBucket()
  const errors = []
  const url = await save(bucket, '10', {
    makeThumbnail: async () => {
      throw new Error('out of memory')
    },
    onThumbnailError: (error) => errors.push(error.message),
  })
  assert.ok(url.endsWith('p1.jpg?v=10'))
  assert.deepEqual(bucket.names(), ['p1.jpg'])
  assert.deepEqual(errors, ['out of memory'])
})

test('a refused or throwing thumbnail upload still saves the original', async () => {
  const refused = fakeBucket({}, { failUpload: (path) => path.startsWith('thumbs/') })
  assert.ok((await save(refused, '10')).endsWith('?v=10'))
  assert.deepEqual(refused.names(), ['p1.jpg'])

  const throwing = fakeBucket()
  const upload = throwing.upload
  throwing.upload = (path, ...rest) => {
    if (path.startsWith('thumbs/')) return Promise.reject(new Error('network'))
    return upload(path, ...rest)
  }
  assert.ok((await save(throwing, '10')).endsWith('?v=10'))
  assert.deepEqual(throwing.names(), ['p1.jpg'])
})

test('a failed original upload is an error and keeps the old thumbnail', async () => {
  const bucket = fakeBucket(
    { 'p1.jpg': 'old', 'thumbs/p1_1.jpg': 'old thumb' },
    { failUpload: (path) => path === 'p1.jpg' },
  )
  await assert.rejects(save(bucket, '2'), /upload refused/)
  assert.deepEqual(bucket.names(), ['p1.jpg', 'thumbs/p1_1.jpg'])
})

test('replacing an image removes the old thumbnails and nothing else', async () => {
  const bucket = fakeBucket({
    'p1.jpg': 'old',
    'thumbs/p1_1.jpg': 'v1',
    'thumbs/p1_2.jpg': 'v2',
    'thumbs/p10_1.jpg': 'other product',
  })
  await save(bucket, '3')
  assert.deepEqual(bucket.names(), ['p1.jpg', 'thumbs/p10_1.jpg', 'thumbs/p1_3.jpg'])
})

test('replacing an image when the new thumbnail fails leaves no stale thumbnail', async () => {
  const bucket = fakeBucket(
    { 'p1.jpg': 'old', 'thumbs/p1_1.jpg': 'v1' },
    { failUpload: (path) => path.startsWith('thumbs/') },
  )
  const url = await save(bucket, '2')
  assert.deepEqual(bucket.names(), ['p1.jpg'])
  assert.ok(!bucket.files.has(`thumbs/${thumbnailUrl(url).split('thumbs/')[1]}`))
})

test('cleanup errors never fail the upload', async () => {
  for (const options of [{ failList: true }, { failRemove: true }]) {
    const bucket = fakeBucket({ 'thumbs/p1_1.jpg': 'v1' }, options)
    assert.ok((await save(bucket, '2')).endsWith('?v=2'))
  }
})

test('deleting removes the original and every thumbnail version', async () => {
  const bucket = fakeBucket({
    'p1.jpg': 'a',
    'thumbs/p1_1.jpg': 'b',
    'notes/p1.jpg': 'note',
    'thumbs/notes/p1_1.jpg': 'note thumb',
  })
  await removeImageWithThumbnails(bucket, 'p1.jpg')
  assert.deepEqual(bucket.names(), ['notes/p1.jpg', 'thumbs/notes/p1_1.jpg'])
  await removeImageWithThumbnails(bucket, 'notes/p1.jpg')
  assert.deepEqual(bucket.names(), [])
})

test('deleting reports a refused original delete', async () => {
  const bucket = fakeBucket({ 'p1.jpg': 'a' }, { failRemove: true })
  await assert.rejects(removeImageWithThumbnails(bucket, 'p1.jpg'), /remove refused/)
})
