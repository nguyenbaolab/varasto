import { useState } from 'react'
import { Image, type ImageProps } from 'expo-image'
import { thumbnailTracker } from '../utils/thumbnails'

type Props = {
  uri: string
  style?: ImageProps['style']
}

/**
 * Ảnh cho mọi danh sách và lưới: hiện ảnh nhỏ, thiếu thì tự dùng ảnh gốc,
 * cache cả RAM và đĩa nên lật lại trang không tải lại.
 * Xem ảnh lớn dùng ImageViewerModal (ảnh gốc).
 */
export default function ProductImage({ uri, style }: Props) {
  const [failedThumb, setFailedThumb] = useState<string | null>(null)
  const source = thumbnailTracker.pick(uri, failedThumb)

  return (
    <Image
      source={{ uri: source.uri }}
      style={style}
      contentFit="cover"
      cachePolicy="memory-disk"
      recyclingKey={uri}
      onError={() => {
        if (source.isThumbnail) setFailedThumb(source.uri)
      }}
      onLoad={() => {
        // Ảnh gốc tải được mà ảnh nhỏ thì không → ảnh nhỏ chưa có, đừng hỏi lại.
        if (!source.isThumbnail && failedThumb) thumbnailTracker.markMissing(failedThumb)
      }}
    />
  )
}
