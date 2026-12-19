<script setup lang="ts">
import type { PopularVideoItem } from '../types'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import { useListPageActions } from '~/composables/useListPageActions'
import { buildNativePageUrl } from '~/utils/page'
import { getPrecious } from '../fetcher'
import { formatTemplate, usePopularI18n } from '../i18n'
import { getAchievementTag, toVideoCard } from '../utils'

const { t } = usePopularI18n()

const SKELETON_COUNT = 10

const videos = ref<PopularVideoItem[]>([])
const explain = ref<string>('')
const isLoading = ref<boolean>(false)
const hasLoadedOnce = ref<boolean>(false)
const errorMessage = ref<string>('')
const nativeUrl = buildNativePageUrl()

async function load() {
  if (isLoading.value)
    return
  isLoading.value = true
  try {
    const data = await getPrecious()
    videos.value = data.list
    explain.value = data.explain
    hasLoadedOnce.value = true
    errorMessage.value = ''
  }
  catch (error) {
    errorMessage.value = error instanceof Error
      ? error.message
      : String(error)
  }
  finally {
    isLoading.value = false
  }
}

onMounted(() => {
  void load()
})

useListPageActions({
  isLoading,
  // 整页一次性取回，触底不需要加载更多（占位以满足公共 hook 的签名）
  reachBottom: () => {},
  refresh: () => load(),
})

defineExpose({
  refresh: () => load(),
})
</script>

<template>
  <section class="popular-section">
    <header class="popular-hero">
      <div class="popular-hero__main">
        <h1 class="popular-hero__title">
          {{ t.preciousTitle }}
        </h1>
        <p class="popular-hero__subtitle">
          {{ explain || t.preciousSubtitle }}
        </p>
      </div>
      <div class="popular-hero__actions">
        <span v-if="videos.length" class="popular-hero__meta">
          {{ formatTemplate(t.preciousCount, { count: videos.length }) }}
        </span>
      </div>
    </header>

    <template v-if="videos.length">
      <div class="popular-grid">
        <VideoCard
          v-for="item in videos"
          :key="item.aid"
          :video="toVideoCard(item, { tag: getAchievementTag(item) })"
          show-preview
        />
      </div>
    </template>

    <template v-else>
      <div v-if="isLoading && !errorMessage" class="popular-grid" aria-hidden="true">
        <VideoCardSkeleton v-for="item in SKELETON_COUNT" :key="item" />
      </div>

      <EmptyState
        v-else-if="hasLoadedOnce && !errorMessage"
        :title="t.emptyTitle"
        :description="t.emptyDescription"
      />
    </template>

    <ErrorState
      v-if="errorMessage"
      :compact="videos.length > 0"
      :title="t.errorTitle"
      :message="errorMessage"
      :retry-label="t.retry"
      :busy="isLoading"
      :action-link="{ href: nativeUrl, label: t.errorNative, newTab: true }"
      @retry="load"
    />
  </section>
</template>
