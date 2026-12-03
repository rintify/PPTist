const encoder = new TextEncoder()
const decoder = new TextDecoder()
const assetPattern = /^assets\/([a-f0-9]{64})\.([a-z0-9-]{1,200})$/

const types = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/vnd.microsoft.icon',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mpeg: 'video/mpeg',
  mov: 'video/quicktime', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv', '3gp': 'video/3gpp', '3g2': 'video/3gpp2',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', oga: 'audio/ogg',
  weba: 'audio/webm', flac: 'audio/flac', aac: 'audio/aac', aif: 'audio/x-aiff',
  wma: 'audio/x-ms-wma', mid: 'audio/midi', bin: 'application/octet-stream',
}))
const extensions = new Map([...types].map(([extension, type]) => [type, extension]))

export const jsonBytes = value => encoder.encode(JSON.stringify(value, null, 2) + '\n')
export const parseJSON = bytes => JSON.parse(decoder.decode(bytes))
export const assetPath = source => assetPattern.test(source)

export function assetType(path) {
  const extension = path.match(assetPattern)?.[2]
  if (types.has(extension)) return types.get(extension)
  if (!extension || !/^mime-(?:[a-f0-9]{2})+$/.test(extension)) return 'application/octet-stream'
  const type = decoder.decode(Uint8Array.from(extension.slice(5).match(/../g), byte => parseInt(byte, 16)))
  return /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(type) ? type : 'application/octet-stream'
}

export function assetFromDataURL(source) {
  const comma = source.indexOf(',')
  if (!source.startsWith('data:') || comma === -1) throw new Error('素材のデータURLが不正です')
  const [type, ...parameters] = source.slice(5, comma).split(';')
  const data = source.slice(comma + 1)
  if (parameters.some(param => param.toLowerCase() === 'base64')) {
    return { type, bytes: Uint8Array.from(atob(decodeURIComponent(data)), char => char.charCodeAt(0)) }
  }
  const chunks = data.match(/%[\da-fA-F]{2}|[^%]+|%/g) ?? []
  const bytes = new Uint8Array(encoder.encode(data).length)
  let offset = 0
  for (const chunk of chunks) {
    if (chunk.startsWith('%')) {
      if (chunk.length !== 3) throw new Error('素材のデータURLが不正です')
      bytes[offset++] = parseInt(chunk.slice(1), 16)
    }
    else {
      const encoded = encoder.encode(chunk)
      bytes.set(encoded, offset)
      offset += encoded.length
    }
  }
  return { type, bytes: bytes.subarray(0, offset) }
}

export function assetDataURL(bytes, type) {
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)))
  }
  return 'data:' + type + ';base64,' + btoa(chunks.join(''))
}

export async function mapProjectMedia(deck, resolveSource) {
  const result = JSON.parse(JSON.stringify(deck))
  const pending = new Map()
  const assignments = []
  function replace(target, field) {
    const source = target?.[field]
    if (typeof source !== 'string' || !source) return
    if (!pending.has(source)) pending.set(source, Promise.resolve().then(() => resolveSource(source)))
    assignments.push(pending.get(source).then(replacement => {
      if (replacement !== undefined) target[field] = replacement
    }))
  }
  for (const slide of result.slides) {
    replace(slide.background?.image, 'src')
    for (const element of slide.elements) {
      switch (element.type) {
        case 'image':
        case 'audio':
          replace(element, 'src')
          break
        case 'video':
          replace(element, 'src')
          replace(element, 'poster')
          break
        case 'shape':
          replace(element, 'pattern')
          break
      }
    }
  }
  const failure = (await Promise.allSettled(assignments)).find(result => result.status === 'rejected')
  if (failure) throw failure.reason
  return result
}

export function assertProjectDeck(deck) {
  if (!Array.isArray(deck?.slides) || !deck.slides.length ||
    !Number.isFinite(deck.width) || deck.width <= 0 || !Number.isFinite(deck.height) || deck.height <= 0 ||
    deck.slides.some(slide => typeof slide?.id !== 'string' || !slide.id || !Array.isArray(slide.elements)) ||
    new Set(deck.slides.map(slide => slide.id)).size !== deck.slides.length) {
    throw new Error('PPTist資料のページID、要素、またはページ寸法が不正です')
  }
}

export async function slidePaths(ids, digest) {
  const folded = ids.map(id => id.toLowerCase())
  const collisions = new Set()
  const seen = new Set()
  for (const id of folded) {
    if (seen.has(id)) collisions.add(id)
    seen.add(id)
  }
  return Promise.all(ids.map(async (id, index) => {
    const safe = /^[a-z\d_-]{1,120}$/i.test(id) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)
      && !collisions.has(folded[index])
    return 'slides/' + (safe ? id : '~' + await digest(encoder.encode(id))) + '.json'
  }))
}

export async function packProject(deck, digest, resolveSource = () => undefined) {
  assertProjectDeck(deck)
  const assets = new Map()
  const sourcePaths = new Map()
  const packed = await mapProjectMedia(deck, async source => {
    const replacement = await resolveSource(source)
    if (typeof replacement === 'string') {
      if (!assetPath(replacement)) throw new Error('素材の相対パスが不正です')
      sourcePaths.set(source, replacement)
      return replacement
    }
    const asset = replacement ?? (source.startsWith('data:') ? assetFromDataURL(source) : undefined)
    if (!asset) {
      if (source.startsWith('blob:')) throw new Error('素材を読み取れません。ファイルを挿入し直してください')
      if (assetPath(source)) sourcePaths.set(source, source)
      return
    }
    const type = asset.type.toLowerCase().split(';')[0] || 'application/octet-stream'
    const extension = extensions.get(type) ??
      'mime-' + Array.from(encoder.encode(type), byte => byte.toString(16).padStart(2, '0')).join('')
    const path = 'assets/' + await digest(asset.bytes) + '.' + extension
    if (!assetPath(path)) throw new Error('素材の形式を保存できません')
    assets.set(path, asset.bytes)
    sourcePaths.set(source, path)
    return path
  })
  return { deck: packed, assets, sourcePaths }
}
