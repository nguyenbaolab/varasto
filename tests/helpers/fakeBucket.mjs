// In-memory Storage bucket with the parts of the supabase-js API the app uses.
export function fakeBucket(initial = {}, { failUpload, failList, failRemove } = {}) {
  const files = new Map(Object.entries(initial))
  const calls = { upload: [], remove: [], list: [] }
  return {
    files,
    calls,
    names: () => [...files.keys()].sort(),
    async upload(path, body, options) {
      calls.upload.push({ path, options })
      if (failUpload?.(path)) return { error: { message: 'upload refused' } }
      if (!options.upsert && files.has(path)) return { error: { message: 'The resource already exists' } }
      files.set(path, body)
      return { error: null }
    },
    getPublicUrl(path) {
      return { data: { publicUrl: `https://example.test/storage/v1/object/public/product-images/${path}` } }
    },
    async list(folder, { search = '', limit = 100, offset = 0 } = {}) {
      calls.list.push({ folder, search })
      if (failList) return { data: null, error: { message: 'list refused' } }
      const prefix = folder ? `${folder}/` : ''
      const data = [...files.keys()]
        .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .map((path) => ({ name: path.slice(prefix.length) }))
        .filter((file) => file.name.includes(search))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(offset, offset + limit)
      return { data, error: null }
    },
    async remove(paths) {
      calls.remove.push(paths)
      if (failRemove) return { error: { message: 'remove refused' } }
      for (const path of paths) files.delete(path)
      return { error: null }
    },
    async download(path) {
      const body = files.get(path)
      if (body === undefined) return { data: null, error: { message: 'Object not found' } }
      return { data: new Blob([body]), error: null }
    },
  }
}
