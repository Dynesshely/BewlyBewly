/**
 * 首页推荐流卡片网格 + 无限滚动（自绘）。
 *
 * 数据：GET /x/web-interface/wbi/index/top/feed/rcmd（wbi 签名，见 fetcher.ts）。
 *
 * 无限滚动做两条路，任一条生效即可（与 views/Space 的 SpaceVideoGrid 同一套骨架）：
 *   1. IntersectionObserver 监听列表末尾的哨兵，root 是覆盖层自己的滚动容器
 *      （useBewlyApp().scrollbarRef，由 mount.ts 注入）—— 主路径；
 *   2. 底部「加载更多」按钮 —— 兜底：IntersectionObserver 不可用，
 *      或哨兵被某个 display:none 顶掉时仍能翻页。
 *
 * 停止条件：接口**没有**「到底」信号（真机翻 30 页不断流、不重复），
 * 因此「无更多时停止」靠「这一页过滤后一条都没有」+ 单次会话上限（constants.HOME_MAX_PAGES）。
 *
 * 每张卡外层包一个 [data-bewly-home-card] 的 div（属性值 = bvid / 直播房间号）：
 * 滚动位置记忆靠它做锚点（见 scrollMemory.ts），也方便真机断言卡片数量。
 */
<script setup lang="ts">
import type { HomeFeedItem } from '../types'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import VideoCard from '~/components/VideoCard/VideoCard.vue'
import VideoCardSkeleton from '~/components/VideoCard/VideoCardSkeleton.vue'
import { useBewlyApp } from '~/composables/useAppProvider'
import { useListPageActions } from '~/composables/useListPageActions'
import { HOME_MAX_PAGES, HOME_SKELETON_COUNT } from '../constants'
import { fetchHomeFeed } from '../fetcher'
import { useHomeDrawnI18n } from '../i18n'
import {
  restoreHomeDrawnScroll,
  saveHomeDrawnScroll,
  takeHomeDrawnScroll,
} from '../scrollMemory'
import { hasMorePages, nextFreshIdx, toVideoCard, videoKey } from '../utils'

const props = defineProps<{
  /** mount.ts 预取的第一页（已过滤广告） */
  initial: HomeFeedItem[]
  /** 预取结束时已经取到的 fresh_idx（下一页 = +1） */
  initialFreshIdx: number
}>()

const emit = defineEmits<{
  /** 已加载条数变化：页面壳据此显示「已加载 N 个视频」 */
  (e: 'count', value: number): void
}>()

const { t } = useHomeDrawnI18n()
const { haveScrollbar, scrollbarRef } = useBewlyApp()

/** 哨兵提前量：离底部还有 600px 就开始取下一页，滚起来不卡顿 */
const SENTINEL_MARGIN = '600px'
/** 首屏自动补页的次数上限（安全阀：容器高度算不出来时不至于无限请求） */
const AUTO_FILL_LIMIT = 4

function toCard(item: HomeFeedItem) {
  return {
    key: videoKey(item),
    video: toVideoCard(item),
  }
}

// 卡片数据只在进入列表时转换；追加时保留已有卡片的 props 引用。
const cards = shallowRef(props.initial.map(toCard))
/** 已加载到的 fresh_idx（下一页 = +1） */
const freshIdx = ref<number>(props.initialFreshIdx)
type LoadMode = 'append' | 'refresh'
const loading = ref<LoadMode | null>(null)
const isLoading = computed(() => loading.value !== null)
const refreshing = computed(() => loading.value === 'refresh')
const noMore = ref<boolean>(!hasMorePages(props.initialFreshIdx, props.initial.length))
const appendError = ref('')
const refreshError = ref('')
let autoFillAttempts = 0
let requestId = 0

const sentinelRef = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
/** 进行中的滚动恢复清理函数 */
let cancelRestore: (() => void) | null = null

const moreButtonVisible = computed(() =>
  cards.value.length > 0 && !noMore.value && !isLoading.value && !appendError.value,
)

watch(() => cards.value.length, count => emit('count', count), { immediate: true })

async function loadPage(mode: LoadMode) {
  const request = ++requestId
  const replacing = mode === 'refresh'
  const errorState = replacing ? refreshError : appendError
  loading.value = mode
  errorState.value = ''
  try {
    const page = await fetchHomeFeed(replacing
      ? 1
      : nextFreshIdx(freshIdx.value))
    if (request !== requestId)
      return

    const previous = replacing
      ? []
      : cards.value
    const seen = new Set(previous.map(card => card.key))
    const added = page.items.filter(item => !seen.has(videoKey(item))).map(toCard)
    if (replacing || added.length > 0) {
      cards.value = [
        ...previous,
        ...added,
      ]
    }
    freshIdx.value = page.freshIdx
    noMore.value = !hasMorePages(page.freshIdx, added.length)

    if (replacing) {
      appendError.value = ''
      autoFillAttempts = 0
      const shell = scrollbarRef.value
      if (shell)
        shell.scrollTop = 0
    }
  }
  catch (error) {
    if (request === requestId) {
      errorState.value = (error instanceof Error
        ? error.message
        : String(error)) || t.value.errorTitle
    }
  }
  finally {
    if (request === requestId)
      loading.value = null
  }
  if (request === requestId && !errorState.value)
    void fillFirstScreen()
}

function loadMore() {
  if (isLoading.value || noMore.value || appendError.value)
    return
  return loadPage('append')
}

function retryNext() {
  if (!isLoading.value && appendError.value)
    void loadPage('append')
}

/** 刷新成功才替换列表、回到顶部；旧的分页响应不再写入状态。 */
function reload() {
  if (refreshing.value)
    return
  cancelRestore?.()
  return loadPage('refresh')
}

/** 首屏不足一屏时补页 */
async function fillFirstScreen() {
  if (isLoading.value || noMore.value || appendError.value || autoFillAttempts >= AUTO_FILL_LIMIT)
    return
  const request = requestId
  const scrollable = await haveScrollbar()
  if (!scrollable && request === requestId) {
    autoFillAttempts += 1
    void loadMore()
  }
}

onMounted(() => {
  const shell = scrollbarRef.value

  const anchor = takeHomeDrawnScroll()
  if (anchor) {
    cancelRestore = restoreHomeDrawnScroll(anchor, () => scrollbarRef.value)
    // 以前首屏预取了两页。锚点可能在第二页，按需补取以保留恢复路径。
    if (!cards.value.some(card => card.key === anchor.key) && anchor.top > 0)
      void loadMore()
  }
  else {
    void fillFirstScreen()
  }

  if (typeof IntersectionObserver === 'undefined')
    return
  observer = new IntersectionObserver((entries) => {
    if (entries.some(entry => entry.isIntersecting))
      void loadMore()
  }, {
    root: shell ?? null,
    rootMargin: SENTINEL_MARGIN,
  })
  if (sentinelRef.value)
    observer.observe(sentinelRef.value)
})

onBeforeUnmount(() => {
  requestId += 1
  observer?.disconnect()
  cancelRestore?.()
  // 只有卸载后才会消费锚点，滚动时不必反复扫描卡片或写存储。
  saveHomeDrawnScroll(scrollbarRef.value)
})

useListPageActions({
  isLoading,
  noMoreContent: noMore,
  reachBottom: () => loadMore(),
  refresh: () => reload(),
})

defineExpose({ reload, refreshing, refreshError })
</script>

<template>
  <section class="home-drawn-feed" aria-labelledby="home-drawn-title" :aria-busy="isLoading">
    <div v-if="cards.length" class="home-drawn-grid">
      <div
        v-for="card in cards"
        :key="card.key"
        class="home-drawn-grid__item"
        :data-bewly-home-card="card.key"
      >
        <VideoCard
          :video="card.video"
          :show-watcher-later="card.video.liveStatus !== 1"
          show-preview
          more-btn
        />
      </div>
    </div>

    <!-- 首次挂载已有卡片；只有从空态重试时需要骨架。 -->
    <div v-else-if="isLoading" class="home-drawn-grid" aria-hidden="true">
      <VideoCardSkeleton v-for="index in HOME_SKELETON_COUNT" :key="index" />
    </div>

    <ErrorState
      v-else-if="refreshError"
      :title="t.errorTitle"
      :message="refreshError"
      :retry-label="t.retry"
      @retry="reload()"
    >
      <a class="home-drawn-feed__link" href="https://www.bilibili.com/">
        {{ t.errorNative }}
      </a>
    </ErrorState>

    <EmptyState v-else :title="t.emptyTitle" :description="t.emptyDescription" />

    <!-- 追加失败的提示 + 重试（保留已有列表） -->
    <p v-if="cards.length && appendError" class="home-drawn-feed__error" role="alert">
      {{ appendError }}
      <button class="home-drawn-feed__retry" type="button" @click="retryNext">
        {{ t.retry }}
      </button>
    </p>

    <!-- 哨兵：无限滚动的触发点 -->
    <div ref="sentinelRef" class="home-drawn-feed__sentinel" aria-hidden="true" />

    <p v-if="loading === 'append' && cards.length" class="home-drawn-feed__status" role="status">
      {{ t.loading }}
    </p>

    <!-- 有追加错误时不显示「加载更多」：此时 loadMore 会被错误态短路，
         点了没反应；重试入口是上面那条行内错误提示的按钮 -->
    <button
      v-if="moreButtonVisible"
      class="home-drawn-feed__more"
      type="button"
      @click="loadMore"
    >
      {{ t.loadMore }}
    </button>

    <p v-if="cards.length && noMore && freshIdx >= HOME_MAX_PAGES" class="home-drawn-feed__status" role="status">
      {{ t.reachedLimit }}
    </p>
    <p v-else-if="cards.length && noMore" class="home-drawn-feed__status" role="status">
      {{ t.end }}
    </p>
  </section>
</template>
