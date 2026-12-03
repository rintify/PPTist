import { browserDigest, browserFolder } from './browserFolder'
import { assetDataURL, assetPath, assetType, assertProjectDeck, mapProjectMedia, packProject } from './format.mjs'
import { ProjectConflict, readProjectFolder, saveProjectFolder, type FolderIO } from './folder.mjs'
import { decrypt, encrypt } from './legacy.mjs'
import type { ProjectDeck } from './types'
import { portableProject, readBlobAsset } from '@/utils/pptistFile'

type Storage = { kind: 'folder', io: FolderIO } | { kind: 'remote' | 'legacy', url: URL }

export interface ProjectBinding {
  storage: Storage
  revision: string
  name: string
  metadata: Omit<ProjectDeck, 'slides'>
  sources: Map<string, string>
}

export function bindProject(deck: ProjectDeck, storage: Storage, name: string, revision = '', sources = new Map<string, string>()): ProjectBinding {
  const { slides, ...metadata } = deck
  return { storage, revision, name, metadata, sources }
}

async function expandAssets(deck: ProjectDeck, read: (path: string) => Promise<Uint8Array | undefined> | Uint8Array | undefined) {
  const sources = new Map<string, string>()
  const expanded = await mapProjectMedia(deck, async path => {
    if (!assetPath(path)) return
    const bytes = await read(path)
    if (!bytes) throw new Error('素材を開けませんでした: ' + path)
    const data = assetDataURL(bytes, assetType(path))
    sources.set(data, path)
    return data
  })
  return { deck: expanded, sources }
}

export async function openBrowserProject(handle: FileSystemDirectoryHandle) {
  const storage = { kind: 'folder' as const, io: browserFolder(handle) }
  const { deck, assets, revision } = await readProjectFolder(storage.io, browserDigest)
  const expanded = await expandAssets(deck, path => assets.get(path))
  return { deck: expanded.deck, binding: bindProject(deck, storage, handle.name, revision, expanded.sources) }
}

export async function openStartupProject(path: string | undefined, dimensions: Pick<ProjectDeck, 'width' | 'height'>) {
  const id = new URLSearchParams(location.search).get('document')
  const local = import.meta.env.DEV && (id || /^\.?\/?local-projects\/[\w.-]+\.pptist$/.test(path || ''))
  if (!local && !path) return
  const url = new URL(local ? '/__pptist/local-project' : path!, location.href)
  if (local && id) url.searchParams.set('document', id)
  if (url.origin !== location.origin) throw new Error('ローカルのプロジェクトを指定してください')
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error((await response.text()) || 'プロジェクトを開けませんでした')

  const revision = etag(response)
  const name = response.headers.get('X-PPTist-Project')
  const displayName = name ? decodeURIComponent(name) : url.pathname.split('/').pop() || ''
  const selectionKey = local && !id ? new URL(path!, location.href).href : url.href
  if (local && revision && response.headers.get('Content-Type')?.startsWith('application/json')) {
    const deck: unknown = await response.json()
    assertProjectDeck(deck)
    const expanded = await expandAssets(deck, async path => {
      const asset = new URL(url)
      asset.searchParams.set('asset', path)
      const result = await fetch(asset, { cache: 'no-store' })
      if (result.ok) return new Uint8Array(await result.arrayBuffer())
    })
    const binding = bindProject(deck, { kind: 'remote', url }, displayName, revision, expanded.sources)
    return { deck: expanded.deck, binding, selectionKey }
  }

  const data = JSON.parse(decrypt(await response.text()))
  if (!Array.isArray(data?.slides) || !data.slides.length) throw new Error('プロジェクトにページがありません')
  const deck: ProjectDeck = { ...data, width: data.width || dimensions.width, height: data.height || dimensions.height }
  const binding = local && revision ? bindProject(deck, { kind: 'legacy', url }, displayName, revision) : undefined
  return { deck, binding, selectionKey }
}

export async function writeBoundProject(binding: ProjectBinding, deck: ProjectDeck) {
  const { storage, revision, sources } = binding
  if (storage.kind === 'legacy') {
    binding.revision = await writeEndpoint(storage.url, revision, 'application/octet-stream',
      encrypt(JSON.stringify(await portableProject(deck))))
    return
  }
  const packed = await packProject(deck, browserDigest,
    source => sources.get(source) ?? (source.startsWith('blob:') ? readBlobAsset(source) : undefined))
  if (storage.kind === 'folder') {
    binding.revision = await saveProjectFolder(storage.io, browserDigest, packed, revision || undefined, crypto.randomUUID())
  }
  else {
    const assets = [...packed.assets].map(([path, bytes]) => [path, assetDataURL(bytes, assetType(path)).split(',', 2)[1]])
    binding.revision = await writeEndpoint(storage.url, revision, 'application/json', JSON.stringify({ deck: packed.deck, assets }))
  }
  for (const [source, path] of packed.sourcePaths) sources.set(source, path)
}

const etag = (response: Response) => response.headers.get('ETag')?.replace(/"/g, '')

async function writeEndpoint(url: URL, revision: string, contentType: string, body: string) {
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType, 'If-Match': '"' + revision + '"' },
    body,
  })
  const next = etag(response)
  if (response.status === 409) throw new ProjectConflict((await response.text()) || undefined)
  if (response.status === 413) throw new Error('保存データが大きすぎます。プロジェクトフォルダをメニューから開いて保存してください')
  if (response.status !== 204 || !next) throw new Error((await response.text()) || 'プロジェクトを保存できませんでした')
  return next
}
