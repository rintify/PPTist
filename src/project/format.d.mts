import type { Slide } from '../types/slides'
import type { ProjectDeck } from './types'

export type Digest = (bytes: Uint8Array) => Promise<string>
export type Asset = { type: string, bytes: Uint8Array }
export type PackedProject = {
  deck: ProjectDeck
  assets: Map<string, Uint8Array>
  sourcePaths: Map<string, string>
}

export function jsonBytes(value: unknown): Uint8Array
export function parseJSON(bytes: Uint8Array): unknown
export function assetPath(source: string): boolean
export function assetType(path: string): string
export function assetFromDataURL(source: string): Asset
export function assetDataURL(bytes: Uint8Array, type: string): string
export function mapProjectMedia<T extends { slides: Slide[] }>(
  deck: T, resolveSource: (source: string) => string | undefined | Promise<string | undefined>
): Promise<T>
export function assertProjectDeck(deck: unknown): asserts deck is ProjectDeck
export function slidePaths(ids: string[], digest: Digest): Promise<string[]>
export function packProject(
  deck: ProjectDeck, digest: Digest,
  resolveSource?: (source: string) => Asset | string | undefined | Promise<Asset | string | undefined>
): Promise<PackedProject>
