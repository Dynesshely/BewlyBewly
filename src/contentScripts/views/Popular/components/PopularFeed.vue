<script setup lang="ts">
import type { PopularVideoItem } from '../types'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import { useBewlyApp } from '~/composables/useAppProvider'
import { useListPageActions } from '~/composables/useListPageActions'
import { buildNativePageUrl } from '~/utils/page'
import { getPopularFeed } from '../fetcher'
import { usePopularI18n } from '../i18n'
import { getRcmdTag, toVideoCard } from '../utils'

const emit = defineEmits<{
  /** 空态：「去排行榜看看」—— 切到排行榜 tab（热门没有内容时排行榜通常有） */
  (e: 'goRank'): void
}>()

const { t } = usePopularI18n()
const { haveScrollbar } = useBewlyApp()

const PAGE_SIZE = 30
const SKELETON_COUNT = 10
const AUTO_FILL_LIMIT = 3

const videos = shallowRef<PopularVideoItem[]>([])
const cards = computed(() => videos.value.map((item, index) =>
  toVideoCard(item, {
    rank: index + 1,
    tag: getRcmdTag(item),
  })))
const isLoading = ref<boolean>(false)
const noMore = ref<boolean>(false)
const failure = ref<{ pageNumber: number, message: string }>()
const rulesOpen = ref<boolean>(false)
const nativeUrl = buildNativePageUrl()
let nextPage = 1
let autoFillAttempts = 0
let disposed = false

async function loadPage(pageNumber: number) {
  if (isLoading.value || disposed)
    return

  isLoading.value = true
  try {
    const page = await getPopularFeed(pageNumber, PAGE_SIZE)
    if (disposed)
      return
    const previous = pageNumber === 1
      ? []
      : videos.value
    const seen = new Set(previous.map(item => item.aid))
    const added = page.list.filter((item) => {
      if (seen.has(item.aid))
        return false
      seen.add(item.aid)
      return true
    })
    if (pageNumber === 1 || added.length) {
      videos.value = [
        ...previous,
        ...added,
      ]
    }

    nextPage = pageNumber + 1
    noMore.value = page.noMore || page.list.length === 0
    failure.value = undefined
  }
  catch (error) {
    if (!disposed) {
      failure.value = {
        pageNumber,
        message: error instanceof Error
          ? error.message
          : String(error),
      }
    }
  }
  finally {
    isLoading.value = false
  }

  // 短列表自动补页，但不因接口重复返回相同视频而连续请求。
  if (!disposed && !noMore.value && !failure.value && autoFillAttempts < AUTO_FILL_LIMIT && !await haveScrollbar()) {
    autoFillAttempts += 1
    void loadMore()
  }
}

function loadMore() {
  if (!noMore.value && !failure.value)
    void loadPage(nextPage)
}

function retry() {
  if (failure.value)
    void loadPage(failure.value.pageNumber)
}

function refresh() {
  if (isLoading.value)
    return
  autoFillAttempts = 0
  void loadPage(1)
}

onMounted(() => {
  refresh()
})

onBeforeUnmount(() => {
  disposed = true
})

useListPageActions({
  isLoading,
  noMoreContent: noMore,
  reachBottom: () => loadMore(),
  refresh: () => refresh(),
})

defineExpose({ loadMore, refresh })
</script>

<template>
  <section class="popular-section">
    <header class="popular-hero">
      <div class="popular-hero__main">
        <h1 class="popular-hero__title">
          {{ t.popularTitle }}
        </h1>
        <p class="popular-hero__subtitle">
          {{ t.popularSubtitle }}
        </p>
      </div>
      <div class="popular-hero__actions">
        <button
          class="popular-text-button"
          type="button"
          :aria-expanded="rulesOpen"
          @click="rulesOpen = !rulesOpen"
        >
          <span class="i-tabler:info-circle" aria-hidden="true" />
          {{ t.popularRules }}
        </button>
      </div>
    </header>

    <p v-if="rulesOpen" class="popular-rules">
      {{ t.popularRulesBody }}
    </p>

    <template v-if="cards.length">
      <div class="popular-grid">
        <VideoCard
          v-for="card in cards"
          :key="card.aid"
          :video="card"
          show-preview
        />
      </div>

      <ErrorState
        v-if="failure"
        compact
        :title="t.errorTitle"
        :message="failure.message"
        :retry-label="t.retry"
        :busy="isLoading"
        @retry="retry"
      />

      <button
        v-if="!noMore && !failure"
        class="popular-load-more"
        type="button"
        :disabled="isLoading"
        @click="loadMore"
      >
        {{ isLoading ? t.loading : t.loadMore }}
      </button>
    </template>

    <template v-else>
      <div v-if="isLoading && !failure" class="popular-grid" aria-hidden="true">
        <VideoCardSkeleton v-for="item in SKELETON_COUNT" :key="item" />
      </div>

      <ErrorState
        v-else-if="failure"
        :title="t.errorTitle"
        :message="failure.message"
        :retry-label="t.retry"
        :fallback-hint="t.errorFallbackHint"
        :busy="isLoading"
        :action-link="{ href: nativeUrl, label: t.errorNative, newTab: true }"
        @retry="retry"
      />

      <!-- 空态：给一条明确的下一步（排行榜在这里几乎总有内容） -->
      <EmptyState
        v-else-if="noMore"
        :title="t.emptyTitle"
        :description="t.emptyDescription"
      >
        <button class="popular-text-button" type="button" @click="emit('goRank')">
          {{ t.emptyRank }}
        </button>
        <a class="popular-text-button" :href="nativeUrl" target="_blank" rel="noopener noreferrer">
          {{ t.errorNative }}
        </a>
      </EmptyState>
    </template>
  </section>
</template>
