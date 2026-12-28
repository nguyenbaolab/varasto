// Records resizes. Set globalThis.__manipulator = { width, height, fail(uri) }.
export const SaveFormat = { JPEG: 'jpeg' }
export const manipulateAsync = async (uri) => ({ uri })

export const ImageManipulator = {
  manipulate(uri) {
    const settings = globalThis.__manipulator ?? {}
    let width = settings.width ?? 3000
    let height = settings.height ?? 3000
    const pipeline = {
      resize(size) {
        const scale = size.width ? size.width / width : size.height / height
        width = Math.round(width * scale)
        height = Math.round(height * scale)
        return pipeline
      },
      async renderAsync() {
        return {
          width,
          height,
          async saveAsync({ compress }) {
            const out = `${uri}>${width}x${height}@${compress}`
            if (settings.fail?.(out)) throw new Error('manipulator failed')
            return { uri: out, width, height }
          },
        }
      },
    }
    // A manipulated file already has its final size.
    const sized = /(\d+)x(\d+)@[\d.]+$/.exec(uri)
    if (sized) {
      width = Number(sized[1])
      height = Number(sized[2])
    }
    return pipeline
  },
}
