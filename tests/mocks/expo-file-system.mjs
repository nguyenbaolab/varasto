// A "file" is its own URI, so a test can see which rendition was uploaded.
export const EncodingType = { Base64: 'base64' }
export const readAsStringAsync = async (uri) => Buffer.from(uri).toString('base64')
