import type { FolderIO } from './folder.mjs'
import type { Digest } from './format.mjs'

export const browserDigest: Digest = async bytes => {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

type IterableDirectory = FileSystemDirectoryHandle & { keys(): AsyncIterableIterator<string> }

type PickerWindow = Window & {
  showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>
}

export function supportsProjectFolder() {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function'
}

export function pickProjectFolder() {
  return (window as PickerWindow).showDirectoryPicker!({ mode: 'readwrite' })
}

function missing(error: unknown) {
  return error instanceof DOMException && error.name === 'NotFoundError'
}

export function browserFolder(root: FileSystemDirectoryHandle): FolderIO {
  async function directory(parts: string[], create = false) {
    let current = root
    for (const name of parts) current = await current.getDirectoryHandle(name, { create })
    return current
  }

  async function file(path: string, create = false) {
    const parts = path.split('/')
    const name = parts.pop()!
    return await (await directory(parts, create)).getFileHandle(name, { create })
  }

  return {
    async read(path) {
      try {
        const contents = await (await file(path)).getFile()
        return new Uint8Array(await contents.arrayBuffer())
      }
      catch (error) {
        if (!missing(error)) throw error
      }
    },
    async list(path) {
      try {
        const dir = await directory(path ? path.split('/') : [])
        const names: string[] = []
        for await (const name of (dir as IterableDirectory).keys()) names.push(name)
        return names
      }
      catch (error) {
        if (!missing(error)) throw error
        return []
      }
    },
    async write(path, data) {
      const stream = await (await file(path, true)).createWritable()
      try {
        await stream.write(data)
        await stream.close()
      }
      catch (error) {
        await stream.abort().catch(() => {})
        throw error
      }
    },
    async remove(path) {
      const parts = path.split('/')
      const name = parts.pop()!
      try {
        await (await directory(parts)).removeEntry(name)
      }
      catch (error) {
        if (!missing(error)) throw error
      }
    },
  }
}
