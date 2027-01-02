import * as ImagePicker from 'expo-image-picker'
import { ImageManipulator, SaveFormat, manipulateAsync } from 'expo-image-manipulator'
import * as FileSystem from 'expo-file-system/legacy'
import { supabase } from '../lib/supabase'
import {
  isImageOf,
  removeImageWithThumbnails,
  removeRecordImages,
  saveImageWithThumbnail,
} from './imageStorage'
import { IMAGE_BUCKET, THUMB_QUALITY, THUMB_SIDE, parseImageUrl } from './thumbnails'
import { tr } from './i18n'
const MAX_IMAGE_SIDE = 1200
const JPEG_COMPRESS = 0.8

const libraryPickerOptions: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  allowsEditing: true,
  aspect: [1, 1],
  quality: 1,
}

const cameraPickerOptions: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  allowsEditing: true,
  aspect: [1, 1],
  quality: 1,
}

type ImageOwner = 'product' | 'note'

/** Note images live in their own folder, apart from product images. */
function imageBase(owner: ImageOwner, id: string): string {
  return owner === 'note' ? `notes/${id}` : id
}

let lastStamp = 0
/** Never repeats, so an upload gets its own file and cannot overwrite the picture in use. */
function uploadStamp(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1)
  return String(lastStamp)
}

async function readUriAsUploadBuffer(uri: string): Promise<ArrayBuffer> {
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  })
  const binaryString = atob(base64)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return bytes.buffer
}

/**
 * Xin quyền và mở camera hoặc thư viện ảnh; trả về URI local hoặc null nếu từ chối/hủy.
 */
export async function pickImage(source: 'camera' | 'library'): Promise<string | null> {
  const permission =
    source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync()

  if (!permission.granted) return null

  if (source === 'library') {
    const result = await ImagePicker.launchImageLibraryAsync(libraryPickerOptions)
    if (result.canceled || !result.assets[0]?.uri) return null
    return result.assets[0].uri
  }

  const result = await ImagePicker.launchCameraAsync(cameraPickerOptions)
  if (result.canceled || !result.assets[0]?.uri) return null

  const { width, height, uri } = result.assets[0]
  const size = Math.min(width, height)
  const originX = (width - size) / 2
  const originY = (height - size) / 2

  const cropped = await manipulateAsync(
    uri,
    [{ crop: { originX, originY, width: size, height: size } }],
    { compress: 1, format: SaveFormat.JPEG },
  )
  return cropped.uri
}

async function compressImage(
  uri: string,
): Promise<{ uri: string; width: number; height: number }> {
  const loaded = await ImageManipulator.manipulate(uri).renderAsync()
  const { width, height } = loaded

  let pipeline = ImageManipulator.manipulate(uri)
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) {
    pipeline =
      width >= height
        ? pipeline.resize({ width: MAX_IMAGE_SIDE })
        : pipeline.resize({ height: MAX_IMAGE_SIDE })
  }

  const image = await pipeline.renderAsync()
  const saved = await image.saveAsync({
    compress: JPEG_COMPRESS,
    format: SaveFormat.JPEG,
  })
  return { uri: saved.uri, width: saved.width, height: saved.height }
}

/** Shrinks the short side to THUMB_SIDE, so a square cell is always fully covered. */
async function makeThumbnail(source: {
  uri: string
  width: number
  height: number
}): Promise<ArrayBuffer> {
  let pipeline = ImageManipulator.manipulate(source.uri)
  if (Math.min(source.width, source.height) > THUMB_SIDE) {
    pipeline =
      source.width <= source.height
        ? pipeline.resize({ width: THUMB_SIDE })
        : pipeline.resize({ height: THUMB_SIDE })
  }
  const image = await pipeline.renderAsync()
  const saved = await image.saveAsync({ compress: THUMB_QUALITY, format: SaveFormat.JPEG })
  return readUriAsUploadBuffer(saved.uri)
}

/** Compresses the picked image and stores it with its thumbnail; returns the public URL. */
async function uploadImage(base: string, uri: string): Promise<string> {
  const compressed = await compressImage(uri)
  const stamp = uploadStamp()
  return saveImageWithThumbnail({
    bucket: supabase.storage.from(IMAGE_BUCKET),
    objectPath: `${base}-${stamp}.jpg`,
    original: await readUriAsUploadBuffer(compressed.uri),
    makeThumbnail: () => makeThumbnail(compressed),
    version: stamp,
    onThumbnailError: (error) => {
      if (__DEV__) console.warn('[imageUtils] thumbnail failed, original kept:', error)
    },
  })
}

/**
 * Compresses an image (JPEG 80%, max 1200px long edge), uploads it with a thumbnail and returns the public URL.
 */
export async function uploadProductImage(productId: string, uri: string): Promise<string> {
  try {
    return await uploadImage(imageBase('product', productId), uri)
  } catch (error) {
    if (__DEV__) console.error('[imageUtils] uploadProductImage:', error)
    throw new Error(tr('Upload ảnh thất bại'))
  }
}

/**
 * Compresses and uploads an internal note image to Storage `notes/` (with a thumbnail).
 */
export async function uploadNoteImage(noteId: string, uri: string): Promise<string> {
  try {
    return await uploadImage(imageBase('note', noteId), uri)
  } catch (error) {
    if (__DEV__) console.error('[imageUtils] uploadNoteImage:', error)
    throw new Error(tr('Upload ảnh ghi chú thất bại'))
  }
}

/**
 * Deletes the picture a row no longer points to. Call only after the row is saved.
 * A file of another record is never touched, and a leftover file is harmless, so
 * this never throws.
 */
export async function deleteReplacedImage(
  owner: ImageOwner,
  id: string,
  previousUrl: string | null | undefined,
  currentUrl: string | null | undefined,
): Promise<void> {
  const previous = parseImageUrl(previousUrl)?.objectPath
  if (!previous || previous === parseImageUrl(currentUrl)?.objectPath) return
  if (!isImageOf(previous, imageBase(owner, id))) return
  try {
    await removeImageWithThumbnails(supabase.storage.from(IMAGE_BUCKET), previous)
  } catch (error) {
    if (__DEV__) console.warn('[imageUtils] deleteReplacedImage:', error)
  }
}

/**
 * Deletes every image of a deleted product, with thumbnails; missing files are ignored.
 */
export async function deleteProductImage(productId: string): Promise<void> {
  try {
    await removeRecordImages(supabase.storage.from(IMAGE_BUCKET), imageBase('product', productId))
  } catch (error) {
    if (__DEV__) console.error('[imageUtils] deleteProductImage:', error)
    throw new Error(tr('Xóa ảnh thất bại'))
  }
}

/** Deletes every image of a deleted note, with thumbnails; missing files are ignored. */
export async function deleteNoteImage(noteId: string): Promise<void> {
  try {
    await removeRecordImages(supabase.storage.from(IMAGE_BUCKET), imageBase('note', noteId))
  } catch (error) {
    if (__DEV__) console.error('[imageUtils] deleteNoteImage:', error)
    throw new Error(tr('Xóa ảnh ghi chú thất bại'))
  }
}
