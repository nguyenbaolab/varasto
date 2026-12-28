import { useState } from 'react'
import { Image, type ImageProps } from 'expo-image'
import { thumbnailTracker } from '../utils/thumbnails'

type Props = {
  uri: string
  style?: ImageProps['style']
}

/**
 * Image for every list and grid: shows the thumbnail, falls back to the original,
 * and caches in memory and on disk, so paging back does not download again.
 * The full-size view uses ImageViewerModal (original image).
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
        // Original loaded but the thumbnail did not: there is none yet, stop asking for it.
        if (!source.isThumbnail && failedThumb) thumbnailTracker.markMissing(failedThumb)
      }}
    />
  )
}
