import { assertProjectDeck, assetPath, jsonBytes, mapProjectMedia, parseJSON, slidePaths } from './format.mjs'

const manifestPath = 'project.json'
const work = '.pptist-work'
const journalPath = work + '/save.json'
const ticketName = /^[0-9a-f-]{36}\.lock$/
const backupName = /^[0-9a-f-]{36}-\d+\.bak$/
const pagePath = /^slides\/[a-z\d_~-]{1,120}\.json$/i

export class ProjectConflict extends Error {
  constructor(message = 'プロジェクトが別の場所で更新されました。開き直してから保存してください') {
    super(message)
  }
}

async function required(io, path) {
  const data = await io.read(path)
  if (!data) throw new Error('プロジェクトに必要なファイルがありません: ' + path)
  return data
}

async function collectAssets(deck) {
  const paths = new Set()
  await mapProjectMedia(deck, source => {
    if (assetPath(source)) paths.add(source)
    else if (/^assets[\\/]|^(?:data|blob):/.test(source)) throw new Error('ローカル素材の参照が不正です: ' + source.slice(0, 90))
  })
  return paths
}

async function revision(files, digest) {
  const pairs = [...files].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
  const hashes = await Promise.all(pairs.map(async ([path, data]) => [path, await digest(data)]))
  return await digest(jsonBytes(hashes))
}

async function readSnapshot(io, digest) {
  const manifest = await io.read(manifestPath)
  if (!manifest) return undefined
  const { version, slideIds, ...metadata } = parseJSON(manifest)
  if (version !== 1) throw new Error('未対応のPPTistプロジェクト形式です')
  if (!Array.isArray(slideIds) || !slideIds.length || slideIds.some(id => typeof id !== 'string' || !id) ||
    new Set(slideIds).size !== slideIds.length) throw new Error('プロジェクトのページ順が不正です')
  const files = new Map([[manifestPath, manifest]])
  const pages = await slidePaths(slideIds, digest)
  const slides = await Promise.all(pages.map(async (path, index) => {
    const bytes = await required(io, path)
    files.set(path, bytes)
    const slide = parseJSON(bytes)
    if (slide?.id !== slideIds[index]) throw new Error('ページIDが一致しません: ' + path)
    return slide
  }))
  const deck = { ...metadata, slides }
  assertProjectDeck(deck)
  const paths = await collectAssets(deck)
  const assets = new Map(await Promise.all([...paths].map(async path => {
    const bytes = await required(io, path)
    files.set(path, bytes)
    return [path, bytes]
  })))
  return { deck, assets, files, revision: await revision(files, digest) }
}

async function hasPendingSave(io, ownTicket) {
  return (await io.list(work)).some(name => name === 'save.json' || (name !== ownTicket && ticketName.test(name)))
}

function equalBytes(a, b) {
  return a?.length === b.length && a.every((byte, index) => byte === b[index])
}

export async function readProjectFolder(io, digest) {
  if (await hasPendingSave(io)) throw new ProjectConflict('プロジェクトを保存中か、中断された保存が残っています')
  const snapshot = await readSnapshot(io, digest)
  if (!snapshot) throw new Error('project.json が見つかりません')
  // Verify the mutable files as well as the ticket. A save can finish between the two ticket checks.
  const consistent = await Promise.all([...snapshot.files].filter(([path]) => !assetPath(path))
    .map(async ([path, bytes]) => equalBytes(await io.read(path), bytes)))
  if (consistent.includes(false) || await hasPendingSave(io)) throw new ProjectConflict()
  return snapshot
}

async function restore(io, entries) {
  for (const { path, backup } of entries.slice().reverse()) {
    if (backup) await io.write(path, await required(io, work + '/' + backup))
    else await io.remove(path)
  }
}

export async function recoverProjectFolder(io) {
  const journal = await io.read(journalPath)
  if (journal?.length) {
    const entries = parseJSON(journal)
    if (!Array.isArray(entries) || entries.some(({ path, backup }) =>
      (path !== manifestPath && !pagePath.test(path) && !assetPath(path)) ||
      (backup !== null && (typeof backup !== 'string' || !backupName.test(backup)))
    )) throw new Error('保存の復元情報が不正です')
    await restore(io, entries)
  }
  await io.remove(journalPath)
  for (const name of await io.list(work)) {
    if (ticketName.test(name) || backupName.test(name)) await io.remove(work + '/' + name)
  }
}

async function ensureEmptyProjectFolder(io) {
  if ((await io.list('')).some(name => ![work, '.DS_Store', 'desktop.ini'].includes(name))) {
    throw new Error('新しいプロジェクトには空のフォルダを選んでください')
  }
}

export async function saveProjectFolder(io, digest, { deck, assets }, expected, token) {
  if (expected === undefined) await ensureEmptyProjectFolder(io)
  const ticket = token + '.lock'
  await io.write(work + '/' + ticket, new Uint8Array())
  const backups = []
  let keepJournal = false
  try {
    if (await hasPendingSave(io, ticket)) throw new ProjectConflict('別の保存処理が実行中か、中断された保存が残っています')
    const current = await readSnapshot(io, digest)
    if (current?.revision !== expected) throw new ProjectConflict()
    if (!current) await ensureEmptyProjectFolder(io)

    assertProjectDeck(deck)
    const { slides, ...metadata } = deck
    const ids = slides.map(slide => slide.id)
    const pages = await slidePaths(ids, digest)
    const files = new Map()
    const installedAssets = new Set()
    for (const path of await collectAssets(deck)) {
      const before = current?.files.get(path) ?? await io.read(path)
      const data = assets.get(path)
      if (data && await digest(data) !== path.slice(7, 71)) throw new Error('素材の内容とファイル名が一致しません: ' + path)
      if (data && before && await digest(before) !== path.slice(7, 71)) throw new Error('素材が別の内容に置き換えられています: ' + path)
      if (!before && !data) throw new Error('保存する素材が見つかりません: ' + path)
      files.set(path, before ?? data)
      if (before) installedAssets.add(path)
    }
    pages.forEach((path, index) => files.set(path, jsonBytes(slides[index])))
    files.set(manifestPath, jsonBytes({ ...metadata, version: 1, slideIds: ids }))
    const nextRevision = await revision(files, digest)
    if (nextRevision === expected) return nextRevision

    const operations = []
    async function stage(path, before, after) {
      if (after && equalBytes(before, after)) return
      let backup = null
      if (before) {
        backup = token + '-' + backups.length + '.bak'
        backups.push(backup)
        await io.write(work + '/' + backup, before)
      }
      operations.push({ path, backup, after })
    }
    // Remove superseded names first so case-only page ID changes work on case-insensitive volumes.
    for (const [path, before] of current?.files ?? []) {
      if (pagePath.test(path) && !files.has(path)) await stage(path, before)
    }
    for (const [path, after] of files) {
      if (!installedAssets.has(path)) await stage(path, current?.files.get(path), after)
    }

    const entries = operations.map(({ path, backup }) => ({ path, backup }))
    await io.write(journalPath, jsonBytes(entries))
    keepJournal = true
    try {
      for (const { path, after } of operations) {
        if (after) await io.write(path, after)
        else await io.remove(path)
      }
    }
    catch (error) {
      await restore(io, entries)
      await io.remove(journalPath)
      keepJournal = false
      throw error
    }
    await io.remove(journalPath)
    keepJournal = false
    return nextRevision
  }
  finally {
    if (!keepJournal) {
      for (const name of backups) await io.remove(work + '/' + name).catch(() => {})
      await io.remove(work + '/' + ticket).catch(() => {})
    }
  }
}
