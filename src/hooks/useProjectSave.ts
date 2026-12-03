import { saveAs } from 'file-saver'
import { useMainStore, useSlidesStore, useSnapshotStore } from '@/store'
import { createDefaultSlideTheme } from '@/store/slides'
import { browserFolder, pickProjectFolder, supportsProjectFolder } from '@/project/browserFolder'
import { bindProject, openBrowserProject, openStartupProject, writeBoundProject, type ProjectBinding } from '@/project/browserProject'
import { ProjectConflict } from '@/project/folder.mjs'
import type { ProjectDeck } from '@/project/types'
import { createPptistFile, projectDeck } from '@/utils/pptistFile'
import message from '@/utils/message'

let binding: ProjectBinding | undefined
let baseline = ''
let busy = false

export function currentProjectName() {
  return binding?.name
}

const editorState = () => JSON.stringify(projectDeck(useSlidesStore()))

export function rememberSavedProject() {
  baseline = editorState()
}

async function loadProjectFonts(deck: ProjectDeck) {
  if (deck.theme?.fontName) {
    const font = deck.theme.fontName
    await Promise.allSettled([document.fonts.load('400 16px ' + font), document.fonts.load('700 16px ' + font)])
  }
}

function applyProject(deck: ProjectDeck, nextBinding?: ProjectBinding) {
  const store = useSlidesStore()
  const main = useMainStore()
  const previous = binding
  binding = nextBinding
  try {
    store.setSlides(deck.slides)
  }
  catch (error) {
    binding = previous
    throw error
  }
  store.setTitle(deck.title ?? '')
  store.setViewportSize(deck.width)
  store.setViewportRatio(deck.height / deck.width)
  store.updateSlideIndex(0)
  store.setTheme(createDefaultSlideTheme())
  if (deck.theme) store.setTheme(deck.theme)
  main.setActiveElementIdList([])
  main.updateSelectedSlidesIndex([])
  rememberSavedProject()
}

export async function loadStartupProject(path?: string) {
  const opened = await openStartupProject(path, projectDeck(useSlidesStore()))
  if (!opened) return
  await loadProjectFonts(opened.deck)
  applyProject(opened.deck, opened.binding)
  return { url: opened.selectionKey, isActive: () => binding === opened.binding }
}

function commitActiveInput() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

function reportError(error: unknown, fallback: string) {
  if (error instanceof DOMException && error.name === 'AbortError') return
  if (error instanceof ProjectConflict) {
    message.error(error.message + '。編集内容はPPTist形式で書き出せます')
    return
  }
  message.error(error instanceof Error && error.message ? error.message : fallback)
}

export default function useProjectSave() {
  const project = useSlidesStore()
  const openProjectFolder = async () => {
    if (busy) return
    if (!supportsProjectFolder()) {
      message.error('プロジェクトフォルダを開くにはChromeまたはEdgeを使ってください')
      return
    }
    commitActiveInput()
    const beforePicker = editorState()
    if (beforePicker !== baseline && !window.confirm('現在の資料に未保存の編集があります。別の資料を開きますか？')) return
    busy = true
    try {
      const opened = await openBrowserProject(await pickProjectFolder())
      await loadProjectFonts(opened.deck)
      if (editorState() !== beforePicker &&
        !window.confirm('資料を開く間に追加の編集がありました。別の資料を開きますか？')) return
      applyProject(opened.deck, opened.binding)
      await useSnapshotStore().resetSnapshotDatabase()
    }
    catch (error) {
      reportError(error, 'プロジェクトフォルダを開けませんでした')
    }
    finally {
      busy = false
    }
  }

  const saveProject = async () => {
    if (busy) return
    busy = true
    try {
      commitActiveInput()
      let active = binding
      if (active?.revision && editorState() === baseline) {
        message.success('プロジェクトは保存済みです')
        return
      }
      if (!active) {
        if (!supportsProjectFolder()) {
          saveAs(new Blob([await createPptistFile(project)]), project.title + '.pptist')
          return
        }
        const handle = await pickProjectFolder()
        active = bindProject(projectDeck(project), { kind: 'folder', io: browserFolder(handle) }, handle.name)
      }
      const savedState = editorState()
      const deck: ProjectDeck = { ...active.metadata, ...JSON.parse(savedState) }
      await writeBoundProject(active, deck)
      binding = active
      baseline = savedState
      message.success('ローカルのプロジェクトに保存しました')
    }
    catch (error) {
      reportError(error, 'プロジェクトを保存できませんでした')
    }
    finally {
      busy = false
    }
  }

  return { saveProject, openProjectFolder }
}
