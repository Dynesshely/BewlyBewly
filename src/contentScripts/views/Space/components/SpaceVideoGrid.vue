/**
 * 视频卡片网格 + 无限滚动（自绘）。
 *
 * 数据：GET /x/space/wbi/arc/search（wbi 签名，见 fetcher.ts）。
 *
 * 无限滚动做两条路，任一条生效即可（与 views/Channel 的 ChannelFeed 同一套骨架）：
 *   1. IntersectionObserver 监听列表末尾的哨兵，root 是覆盖层自己的滚动容器
 *      （useBewlyApp().scrollbarRef，由 mount.ts 注入）—— 主路径；
 *   2. 底部「加载更多」按钮 —— 兜底：IntersectionObserver 不可用、或哨兵被
 *      display:none 顶掉时仍能翻页。
 *
 * 停止条件用接口给的 page.count（总投稿数）：pn > ceil(count / ps) 时不再请求；
 * 排序切换会整表重置并重拉第 1 页。
 */
<script setup lang="ts">
import type { SpaceSortId } from '../constants'
import type { ArcSearchItem } from '../types'
import type { SpaceUpBrief } from '../utils'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import VideoCard from '~/components/VideoCard/VideoCard.vue'
import VideoCardSkeleton from '~/components/VideoCard/VideoCardSkeleton.vue'
import { useBewlyApp } from '~/composables/useAppProvider'
import { useListPageActions } from '~/composables/useListPageActions'
import { buildNativePageUrl } from '~/utils/page'
import { DEFAULT_SPACE_SORT, NATIVE_SPACE_BASE_URL, SPACE_PAGE_SIZE, SPACE_SKELETON_COUNT } from '../constants'
import { fetchSpaceVideos } from '../fetcher'
import { useSpaceI18n } from '../i18n'
import { appendVideos, hasMorePages, toVideoCard } from '../utils'

const props = defineProps<{
  mid: number
  /** 当前排序（由 SpacePage 的 tab 控制） */
  sort: SpaceSortId
  /** mount.ts 预取的第一页 */
  initial: ArcSearchItem[]
  /** 接口给的总投稿数（0 表示接口没给） */
  initialTotal: number
  /** 当前页面 UP 的最小信息（补 arc/search 不返回的头像） */
  up: SpaceUpBrief
}>()

const { t } = useSpaceI18n()
const { haveScrollbar, scrollbarRef } = useBewlyApp()

/** 哨兵提前量：离底部还有 600px 就开始取下一页，滚起来不卡顿 */
const SENTINEL_MARGIN = '600px'
/** 首屏自动补页的次数上限（安全阀，见 loadMore 尾部说明） */
const AUTO_FILL_LIMIT = 5

const videos = shallowRef(props.sort === DEFAULT_SPACE_SORT
  ? props.initial
  : [])
const total = ref(props.sort === DEFAULT_SPACE_SORT
  ? props.initialTotal
  : 0)
/** 已加载的页码（下一页 = page + 1） */
const page = ref<number>(1)
const isLoading = ref<boolean>(false)
/**
 * 是否已经到底。
 *
 * 初始值就按预取的第一页算一次：投稿数不超过一页时（count <= ps）第一次渲染就应显示
 * 「没有更多了」，而不是等用户滚到底再发一次必然为空的请求。
 */
const noMore = ref<boolean>(
  !hasMorePages(1, SPACE_PAGE_SIZE, total.value, videos.value.length),
)
const failure = ref<{ pageNumber: number, message: string }>()
const canAppend = computed(() => !isLoading.value && !noMore.value && !failure.value)
/** 首屏「自动补页」已尝试次数 */
let autoFillAttempts = 0

const sentinelRef = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let requestId = 0

/** 原生页地址：错误态里的「在原版页面打开」用它 */
const nativeUrl = computed(() => buildNativePageUrl(`${NATIVE_SPACE_BASE_URL}/${props.mid}`))
/** 卡片数据：接口条目 → VideoCard 结构（封面补全绝对地址） */
const cards = computed(() => videos.value.map(item => toVideoCard(item, props.up)))

async function loadPage(pageNumber: number) {
  const request = ++requestId
  isLoading.value = true
  try {
    const result = await fetchSpaceVideos(props.mid, props.sort, pageNumber)
    if (request !== requestId)
      return

    if (pageNumber === 1)
      videos.value = appendVideos([], result.items)
    else if (result.items.length)
      videos.value = appendVideos(videos.value, result.items)

    if (pageNumber === 1 || result.total > 0)
      total.value = result.total
    page.value = pageNumber
    noMore.value = !hasMorePages(pageNumber, result.ps || SPACE_PAGE_SIZE, total.value, result.items.length)
    failure.value = undefined
  }
  catch (error) {
    if (request !== requestId)
      return
    failure.value = {
      pageNumber,
      message: error instanceof Error
        ? error.message
        : String(error),
    }
  }
  finally {
    if (request === requestId)
      isLoading.value = false
  }

  void autoFill()
}

async function autoFill() {
  const request = requestId
  if (!canAppend.value || autoFillAttempts >= AUTO_FILL_LIMIT || await haveScrollbar())
    return
  if (request !== requestId || !canAppend.value)
    return
  autoFillAttempts += 1
  void loadMore()
}

function loadMore() {
  if (canAppend.value)
    void loadPage(page.value + 1)
}

function retry() {
  if (!isLoading.value && failure.value)
    void loadPage(failure.value.pageNumber)
}

function reload() {
  if (isLoading.value)
    return
  autoFillAttempts = 0
  return loadPage(1)
}

watch(() => props.sort, () => {
  videos.value = []
  total.value = 0
  failure.value = undefined
  autoFillAttempts = 0
  void loadPage(1)
})

// 从空间的其它主标签回到投稿时，只有默认排序能复用预取结果。
if (props.sort !== DEFAULT_SPACE_SORT)
  void loadPage(1)

onMounted(() => {
  void autoFill()

  if (typeof IntersectionObserver === 'undefined')
    return
  observer = new IntersectionObserver((entries) => {
    if (entries.some(entry => entry.isIntersecting))
      void loadMore()
  }, {
    root: (scrollbarRef.value as HTMLElement | null) ?? null,
    rootMargin: SENTINEL_MARGIN,
  })
  if (sentinelRef.value)
    observer.observe(sentinelRef.value)
})

onBeforeUnmount(() => {
  ++requestId
  observer?.disconnect()
  observer = null
})

useListPageActions({
  isLoading,
  noMoreContent: noMore,
  reachBottom: () => loadMore(),
  // 覆盖层的「刷新」动作：按当前排序整页重拉
  refresh: () => reload(),
})

defineExpose({ reload, loadMore })
</script>

<template>
  <section class="space-grid">
    <div v-if="cards.length" class="space-grid__cards">
      <VideoCard
        v-for="card in cards"
        :key="card.bvid || card.aid"
        :video="card"
        show-preview
      />
    </div>

    <!-- 首屏骨架（mount.ts 已预取第一页，正常看不到；切排序 / 刷新后短暂出现） -->
    <div v-else-if="isLoading && !failure" class="space-grid__cards" aria-hidden="true">
      <VideoCardSkeleton v-for="index in SPACE_SKELETON_COUNT" :key="index" />
    </div>

    <ErrorState
      v-else-if="failure"
      :title="t.errorTitle"
      :message="failure.message"
      :retry-label="t.retry"
      :fallback-hint="t.errorFallbackHint"
      :busy="isLoading"
      :action-link="{ href: nativeUrl, label: t.errorNative }"
      @retry="retry"
    />

    <!-- 空态也给「下一步做什么」：原版页面 / 重新加载，而不是只留一行说明 -->
    <EmptyState v-else :title="t.emptyTitle" :description="t.emptyDescription">
      <a class="space-grid__link" :href="nativeUrl">
        {{ t.emptyNative }}
      </a>
      <button class="space-grid__empty-reload" type="button" @click="reload()">
        {{ t.emptyReload }}
      </button>
    </EmptyState>

    <ErrorState
      v-if="cards.length && failure"
      compact
      :title="t.errorTitle"
      :message="failure.message"
      :retry-label="t.retry"
      :busy="isLoading"
      @retry="retry"
    />

    <!-- 哨兵：无限滚动的触发点 -->
    <div ref="sentinelRef" class="space-grid__sentinel" aria-hidden="true" />

    <p v-if="isLoading && cards.length && !failure" class="space-grid__loading" role="status">
      {{ t.loading }}
    </p>

    <button
      v-if="cards.length && canAppend"
      class="space-grid__more"
      type="button"
      @click="loadMore"
    >
      {{ t.loadMore }}
    </button>

    <p v-if="cards.length && noMore && !failure" class="space-grid__end" role="status">
      {{ t.end }}
    </p>
  </section>
</template>
