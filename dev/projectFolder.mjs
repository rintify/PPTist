import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const nodeDigest = async bytes => createHash('sha256').update(bytes).digest('hex')

async function info(path) {
  try { return await lstat(path) }
  catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

export function nodeFolder(root) {
  async function target(path) {
    let current = root
    for (const segment of path ? path.split('/') : []) {
      if (!segment || segment === '.' || segment === '..' || /[\\:]/.test(segment)) throw new Error('プロジェクト内のパスが不正です')
      current = join(current, segment)
      if ((await info(current))?.isSymbolicLink()) throw new Error('プロジェクト内にシンボリックリンクがあります: ' + path)
    }
    return current
  }

  return {
    async read(path) {
      const file = await target(path)
      if (await info(file)) return await readFile(file)
    },
    async list(path) {
      const dir = await target(path)
      return await info(dir) ? await readdir(dir) : []
    },
    async write(path, data) {
      const file = await target(path)
      await mkdir(dirname(file), { recursive: true })
      const temp = join(dirname(file), '.pptist-' + randomUUID() + '.tmp')
      try {
        const existing = await info(file)
        await writeFile(temp, data, { flag: 'wx', mode: existing?.mode ?? 0o600 })
        await rename(temp, file)
      }
      finally {
        await rm(temp, { force: true })
      }
    },
    async remove(path) {
      await rm(await target(path), { force: true })
    },
  }
}
