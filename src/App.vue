<template>
  <template v-if="slides.length">
    <Screen v-if="screening" />
    <Editor v-else-if="_isPC" />
    <Mobile v-else />
  </template>
  <FullscreenSpin tip="プレゼンテーションを読み込んでいます…" v-else  loading :mask="false" />
</template>

<script lang="ts" setup>
import { nextTick, onMounted, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { nanoid } from 'nanoid'
import { useScreenStore, useMainStore, useSnapshotStore, useSlidesStore } from '@/store'
import { LOCALSTORAGE_KEY_DISCARDED_DB } from '@/configs/storage'
import { deleteDiscardedDB } from '@/utils/database'
import { isPC } from '@/utils/common'
import api from '@/services'
import { loadStartupProject, rememberSavedProject } from '@/hooks/useProjectSave'
import message from '@/utils/message'

import Editor from './views/Editor/index.vue'
import Screen from './views/Screen/index.vue'
import Mobile from './views/Mobile/index.vue'
import FullscreenSpin from '@/components/FullscreenSpin.vue'

const _isPC = isPC()

const mainStore = useMainStore()
const slidesStore = useSlidesStore()
const snapshotStore = useSnapshotStore()
const screenStore = useScreenStore()
const { databaseId } = storeToRefs(mainStore)
const { slides } = storeToRefs(slidesStore)
const { screening } = storeToRefs(screenStore)

const isAudienceMode = new URLSearchParams(window.location.search).get('mode') === 'audience'

if (import.meta.env.MODE !== 'development') {
  window.onbeforeunload = () => false
}

const rememberStartupSlide = (projectUrl: string, isActive: () => boolean) => {
  const key = `pptist:active-slide:${projectUrl}`
  try {
    const savedId = sessionStorage.getItem(key)
    const index = slidesStore.slides.findIndex(slide => slide.id === savedId)
    if (index >= 0) slidesStore.updateSlideIndex(index)
  }
  catch {
    // Storage may be unavailable in restricted browser contexts.
  }

  watch(() => slidesStore.currentSlide?.id, id => {
    if (!id || !isActive()) return
    try {
      sessionStorage.setItem(key, id)
    }
    catch {
      // Navigation still works when the browser disallows storage.
    }
  }, { flush: 'sync' })
}

const openStartupProject = async () => {
  try {
    const opened = await loadStartupProject(import.meta.env.VITE_PPTIST_STARTUP_PROJECT)
    if (!opened) return false
    // Restore after the editor mounts, including the mobile editor's initial selection.
    await nextTick()
    rememberStartupSlide(opened.url, opened.isActive)
    return true
  }
  catch (error) {
    message.error(error instanceof Error ? '起動時の資料を開けませんでした。' + error.message : '起動時の資料を開けませんでした')
    return false
  }
}

onMounted(async () => {
  if (isAudienceMode) {
    slidesStore.setSlides([{
      id: nanoid(10),
      elements: [],
    }])
    screenStore.setScreening(true)
  }
  else {
    if (!await openStartupProject()) {
      const slides = await api.getMockData('slides')
      slidesStore.setSlides(slides)
      rememberSavedProject()
    }

    await deleteDiscardedDB()
    snapshotStore.initSnapshotDatabase()
  }
})

// 应用注销时向 localStorage 中记录下本次 indexedDB 的数据库ID，用于之后清除数据库
window.addEventListener('beforeunload', () => {
  const discardedDB = localStorage.getItem(LOCALSTORAGE_KEY_DISCARDED_DB)
  const discardedDBList: string[] = discardedDB ? JSON.parse(discardedDB) : []

  discardedDBList.push(databaseId.value)

  const newDiscardedDB = JSON.stringify(discardedDBList)
  localStorage.setItem(LOCALSTORAGE_KEY_DISCARDED_DB, newDiscardedDB)
})
</script>

<style lang="scss">
#app {
  height: 100%;
}
</style>