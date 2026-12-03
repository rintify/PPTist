import { randomUUID } from 'node:crypto'
import { readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import type { Plugin } from 'vite'
import { assertProjectDeck, assetPath, assetType } from '../src/project/format.mjs'
import { ProjectConflict, readProjectFolder, saveProjectFolder } from '../src/project/folder.mjs'
import { nodeDigest, nodeFolder } from './projectFolder.mjs'

const endpoint = '/__pptist/local-project'
const maxBytes = 64 * 1024 * 1024
const quoted = (revision: string) => '"' + revision + '"'

export default function localProjectSave(): Plugin {
  return {
    name: 'pptist-local-project-save',
    apply: 'serve',
    configureServer(server) {
      const project = server.config.env.VITE_PPTIST_STARTUP_PROJECT
      const startupPath = server.config.publicDir && /^\.?\/?local-projects\/[\w.-]+\.pptist$/.test(project || '')
        ? join(server.config.publicDir, 'local-projects', basename(project)) : undefined
      const registry = join(homedir(), 'Library/Application Support/PCX PPTist/open-documents')
      const legacyWrites = new Set<string>()

      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url || '/', 'http://localhost')
        if (url.pathname !== endpoint) return next()
        const id = url.searchParams.get('document')
        const asset = url.searchParams.get('asset')
        const configuredPath = id && /^[a-f0-9-]{36}$/.test(id) ? join(registry, id) : !id ? startupPath : undefined
        const finish = (status: number, text?: string) => {
          res.statusCode = status
          res.end(text)
        }
        const host = req.headers.host
        if (!host || !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return finish(403)
        if (!configuredPath) return finish(404)
        if (req.headers['sec-fetch-site'] !== 'same-origin') return finish(403)
        const read = req.method === 'GET'
        if (!read && req.headers.origin !== 'http://' + host) return finish(403)
        if (!read && req.method !== 'PUT') return finish(405)
        const expected = req.headers['if-match']
        if (!read && (typeof expected !== 'string' || !/^"[a-f0-9]{64}"$/.test(expected))) return finish(428)
        res.setHeader('Cache-Control', 'no-store')

        const handle = async () => {
          const target = await realpath(configuredPath)
          const details = await stat(target)
          res.setHeader('X-PPTist-Project', encodeURIComponent(basename(target)))
          if (details.isDirectory()) {
            const io = nodeFolder(target)
            if (read && asset !== null) {
              if (!assetPath(asset)) return finish(400)
              const data = await io.read(asset)
              if (!data) return finish(404)
              res.setHeader('Content-Type', assetType(asset))
              res.setHeader('Content-Disposition', 'attachment')
              res.setHeader('X-Content-Type-Options', 'nosniff')
              return res.end(data)
            }
            if (read) {
              const { deck, revision } = await readProjectFolder(io, nodeDigest)
              res.setHeader('Content-Type', 'application/json')
              res.setHeader('ETag', quoted(revision))
              return finish(200, JSON.stringify(deck))
            }
            if (req.headers['content-type'] !== 'application/json') return finish(405)
            const body = await receive()
            if (!body) return
            const { deck, assets } = JSON.parse(body.toString('utf8'))
            assertProjectDeck(deck)
            if (!Array.isArray(assets) || assets.some(entry => !Array.isArray(entry) ||
              typeof entry[0] !== 'string' || !assetPath(entry[0]) || typeof entry[1] !== 'string')) return finish(400)
            const binaries = new Map<string, Uint8Array>(assets.map(([path, base64]) => [path, Buffer.from(base64, 'base64')]))
            const revision = await saveProjectFolder(io, nodeDigest, { deck, assets: binaries }, String(expected).slice(1, -1), randomUUID())
            res.setHeader('ETag', quoted(revision))
            return finish(204)
          }
          if (!details.isFile() || asset !== null) return finish(404)
          if (read) {
            const data = await readFile(target)
            res.setHeader('ETag', quoted(await nodeDigest(data)))
            res.setHeader('Content-Type', 'text/plain; charset=utf-8')
            return res.end(data)
          }
          if (req.headers['content-type'] !== 'application/octet-stream') return finish(405)
          const data = await receive()
          if (!data) return
          if (!data.subarray(0, 10).equals(Buffer.from('U2FsdGVkX1'))) return finish(400)
          if (legacyWrites.has(target)) return finish(409)
          legacyWrites.add(target)
          const temp = join(dirname(target), '.' + basename(target) + '.' + randomUUID() + '.tmp')
          try {
            if (quoted(await nodeDigest(await readFile(target))) !== expected) return finish(409)
            await writeFile(temp, data, { flag: 'wx', mode: details.mode })
            await rename(temp, target)
            res.setHeader('ETag', quoted(await nodeDigest(data)))
            finish(204)
          }
          finally {
            legacyWrites.delete(target)
            await rm(temp, { force: true })
          }
        }

        async function receive() {
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            size += chunk.length
            if (size > maxBytes) {
              req.resume()
              finish(413)
              return
            }
            chunks.push(chunk)
          }
          return Buffer.concat(chunks, size)
        }

        void handle().catch(error => {
          if (res.writableEnded) return
          if (error instanceof ProjectConflict) return finish(409, error.message)
          if (error.code === 'ENOENT') return finish(404)
          finish(500, error instanceof Error ? error.message : undefined)
        })
      })
    },
  }
}
