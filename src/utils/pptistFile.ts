import type { useSlidesStore } from '@/store'
import type { Slide } from '@/types/slides'
import type { ProjectDeck } from '@/project/types'
import { assetDataURL, mapProjectMedia } from '@/project/format.mjs'
import { encrypt } from '@/utils/crypto'

export function projectDeck(project: ReturnType<typeof useSlidesStore>, slides: Slide[] = project.slides): ProjectDeck {
  return {
    title: project.title,
    width: project.viewportSize,
    height: project.viewportSize * project.viewportRatio,
    theme: project.theme,
    slides,
  }
}

export async function readBlobAsset(source: string) {
  const response = await fetch(source)
  if (!response.ok) throw new Error('素材を読み取れません')
  const blob = await response.blob()
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type || 'application/octet-stream' }
}

export async function portableProject<T extends Pick<ProjectDeck, 'slides'>>(deck: T) {
  return await mapProjectMedia(deck, async source => {
    if (!source.startsWith('blob:')) return
    const { bytes, type } = await readBlobAsset(source)
    return assetDataURL(bytes, type)
  })
}

export async function createPptistFile(project: ReturnType<typeof useSlidesStore>, slides: Slide[] = project.slides) {
  return encrypt(JSON.stringify(await portableProject(projectDeck(project, slides))))
}
