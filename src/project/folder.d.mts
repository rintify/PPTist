import type { ProjectDeck } from './types'
import type { Digest, PackedProject } from './format.mjs'

export interface FolderIO {
  read(path: string): Promise<Uint8Array | undefined>
  write(path: string, data: Uint8Array): Promise<void>
  list(path: string): Promise<string[]>
  remove(path: string): Promise<void>
}

export class ProjectConflict extends Error {}
export function readProjectFolder(io: FolderIO, digest: Digest): Promise<{
  deck: ProjectDeck
  assets: Map<string, Uint8Array>
  files: Map<string, Uint8Array>
  revision: string
}>
export function recoverProjectFolder(io: FolderIO): Promise<void>
export function saveProjectFolder(
  io: FolderIO, digest: Digest, project: Pick<PackedProject, 'deck' | 'assets'>,
  expected: string | undefined, token: string
): Promise<string>
