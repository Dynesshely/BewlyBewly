<script setup lang="ts">
/**
 * 搜索结果页（自绘）的页面壳。
 *
 * 由 mount.ts 以「自挂载覆盖层」的方式挂在原生搜索页之上（原生 DOM 已被它隐藏），
 * 所以这里拿到的一切都是挂载时预取好的快照（props），不再读原生 DOM。
 *
 * # 分页策略：页码分页（不是无限滚动）
 *
 * 接口本身就是 page 分页并给了 numPages（真机 keyword=原神：numResults=1000、
 * numPages=34），搜索结果页的心智也是「翻到第 N 页」而不是「一直往下滚」，所以：
 *   - 页码按钮（首尾页 + 当前页左右各 2 页 + 省略号），上一个 / 下一个；
 *   - 每次翻页整体替换列表，DOM 里最多只有 30 张卡片（无限滚动会堆到 1000 张）；
 *   - **页码 / 关键词 / 筛选都写回地址栏**（与原生页同一套参数名），
 *     刷新、前进后退、分享链接都能回到同一个结果页。
 *
 * 写 URL 用 pushState（翻页 / 换关键词）与 replaceState（改筛选，不产生历史记录）。
 * 写完之后浏览器会派发 historyChange（Bewly 的 inject 包装），mount.ts 的监听
 * 会把 URL 再解析一遍交给本组件的 syncRoute —— 由于状态已经一致，
 * isSameRoute() 会直接短路，不会自己触发自己。
 */
import type { SearchDurationId, SearchOrderId } from './constants'
import type { SearchApiItem, SearchFiltersState, SearchPageBridge, SearchRouteState } from './types'
import type { SearchVisit } from './visit'
import type { ScrollAnchor } from '~/utils/scrollAnchor'
import BackToTopButton from '~/components/BackToTopButton/BackToTopButton.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import { useBewlyApp } from '~/composables/useAppProvider'
import { useBackToTopButton } from '~/composables/useBackToTopButton'
import { useDrawnPageKeyboardNav } from '~/composables/useDrawnPageKeyboardNav'
import { useListPageActions } from '~/composables/useListPageActions'
import { settings } from '~/logic'
import { numFormatter } from '~/utils/dataFormatter'
import { captureScrollAnchor, restoreScrollAnchor } from '~/utils/scrollAnchor'
import SearchBar from './components/SearchBar.vue'
import SearchFilters from './components/SearchFilters.vue'
import SearchVideoGrid from './components/SearchVideoGrid.vue'
import { SEARCH_DRAWN_ROOT_ID, SEARCH_PAGE_BRIDGE_KEY, SEARCH_PAGE_SPAN } from './constants'
import { fetchSearchVideos } from './fetcher'
import { useSearchDrawnI18n } from './searchDrawnI18n'
import {
  buildNativeSearchUrl,
  buildSearchUrl,
  isGapToken,
  isSameRoute,
  parseSearchPage,
  parseSearchRoute,
  toPageTokens,
} from './utils'
import { getSearchVisitKey, readSearchVisit, saveSearchVisit } from './visit'

const props = defineProps<{
  initialKeyword: string
  initialPage: number
  initialFilters: SearchFiltersState
  /** mount.ts 预取的第一页 */
  initialItems: SearchApiItem[]
  initialTotal: number
  initialNumPages: number
  initialVisit?: SearchVisit
  initialVisitKey?: string
}>()

const { t } = useSearchDrawnI18n()
const { handleBackToTop, scrollbarRef } = useBewlyApp()

/** 命中数的接口上限：超过 1000 条时接口只回 1000，展示成「1000 条以上」 */
const RESULT_CAP = 1000

const keyword = ref<string>(props.initialKeyword)
const order = ref<SearchOrderId>(props.initialFilters.order)
const duration = ref<SearchDurationId>(props.initialFilters.duration)
const tid = ref<string>(props.initialFilters.tid)

const page = ref<number>(props.initialPage)
const loadedPage = ref<number>(props.initialPage)
const items = shallowRef<SearchApiItem[]>(props.initialItems)
const total = ref<number>(props.initialTotal)
const numPages = ref<number>(props.initialNumPages)
const isLoading = ref<boolean>(false)
const errorMessage = ref<string>('')
const summaryRef = ref<HTMLElement>()
const paginationRef = ref<HTMLElement>()
const appendErrorRef = ref<HTMLElement>()
let failedPage: number | undefined
let visitKey = props.initialVisitKey
let requestId = 0
let pageHidden = false
let suspendedFocusKey: string | undefined
let suspendedPosition: ScrollAnchor | undefined
let restoreFrame: number | undefined
const CARD_KEY = 'data-search-card'
const CARD_SELECTOR = `[${CARD_KEY}]`
const restoreInputs = [
  'wheel',
  'touchstart',
  'pointerdown',
  'keydown',
] as const

const filters = computed<SearchFiltersState>(() => ({
  order: order.value,
  duration: duration.value,
  tid: tid.value,
}))
const hasFilters = computed(() => order.value !== 'totalrank' || duration.value !== '' || tid.value !== '')

const route = computed<SearchRouteState>(() => ({
  keyword: keyword.value,
  page: page.value,
  filters: filters.value,
}))

const pageTokens = computed(() => toPageTokens(page.value, numPages.value, SEARCH_PAGE_SPAN))
const nativeUrl = computed(() => buildNativeSearchUrl(keyword.value, loadedPage.value, filters.value))

/** 命中数文案：接口上限 1000 时用「以上」措辞，避免显示成精确值 */
const resultCountText = computed(() => {
  if (total.value >= RESULT_CAP)
    return t.value.resultCountCapped.replace('{count}', String(RESULT_CAP))
  return t.value.resultCount.replace('{count}', numFormatter(total.value).trim())
})

const pageStatusText = computed(() =>
  t.value.pageStatus
    .replace('{page}', String(page.value))
    .replace('{total}', String(numPages.value)),
)

onBeforeUnmount(() => {
  if (!pageHidden)
    rememberVisit()
  requestId += 1
  cancelScrollRestore()
  window.removeEventListener('pagehide', onPageHide, true)
  window.removeEventListener('pageshow', onPageShow)
})

const pageNav = useDrawnPageKeyboardNav({
  cardSelector: `#${SEARCH_DRAWN_ROOT_ID} ${CARD_SELECTOR}`,
  enabled: () => !isLoading.value,
  openCard(card) {
    const link = card.querySelector<HTMLAnchorElement>('a[href]')
    if (link && settings.value.videoCardLinkOpenMode === 'currentTab')
      card.focus({ preventScroll: true })
    link?.click()
  },
})

/**
 * 把当前状态写回地址栏。
 *
 * push=true 用于翻页 / 换关键词（产生历史记录，后退可以回到上一页）；
 * push=false 用于筛选条件（只是同一个结果集的视图变化，不该污染历史）。
 * 写地址栏失败（极少数沙箱 / 只读历史场景）不影响页面本身，因此吞掉异常。
 */
function writeUrl(push: boolean) {
  const url = buildSearchUrl(location.pathname, keyword.value, page.value, filters.value)
  try {
    if (push)
      history.pushState(history.state, '', url)
    else
      history.replaceState(history.state, '', url)
    visitKey = getSearchVisitKey(route.value, push)
  }
  catch {
    // 地址栏不是必须的：写不进去只影响刷新后的落点，页面照常用
  }
}

/**
 * 拉取指定页并替换列表。
 *
 * 翻页成功后才写入历史，失败时保留当前页及其地址。
 */
async function load(targetPage: number, { keepError = false, navigate = false } = {}) {
  const request = ++requestId
  const active = document.activeElement
  const navigationFocus = navigate && active?.matches(':focus-visible')
    && (paginationRef.value?.contains(active) || appendErrorRef.value?.contains(active))
    ? active
    : null
  function moveFocus(target: () => HTMLElement | undefined) {
    if (!navigationFocus)
      return
    void nextTick(() => {
      if (request === requestId && (document.activeElement === navigationFocus || document.activeElement === document.body))
        target()?.focus({ preventScroll: true })
    })
  }
  cancelScrollRestore()
  isLoading.value = true
  if (!keepError) {
    errorMessage.value = ''
    failedPage = undefined
  }
  try {
    const result = await fetchSearchVideos(keyword.value, targetPage, filters.value)
    if (request !== requestId)
      return
    pageNav.clear()
    items.value = result.items
    total.value = result.total
    numPages.value = result.numPages
    const requestedPage = page.value
    loadedPage.value = result.page || targetPage
    page.value = loadedPage.value
    errorMessage.value = ''
    failedPage = undefined
    if (requestedPage !== loadedPage.value)
      writeUrl(navigate)
    if (navigate) {
      handleBackToTop()
      moveFocus(() => summaryRef.value)
    }
  }
  catch (error) {
    if (request !== requestId)
      return
    failedPage = targetPage
    errorMessage.value = error instanceof Error
      ? error.message
      : String(error)
    moveFocus(() => appendErrorRef.value?.querySelector<HTMLButtonElement>('button') ?? undefined)
  }
  finally {
    if (request === requestId)
      isLoading.value = false
  }
}

/** 跳页（页码按钮 / 上一页 / 下一页） */
function goPage(target: number) {
  if (isLoading.value || !Number.isInteger(target) || target === page.value)
    return
  const max = numPages.value > 0
    ? numPages.value
    : target
  if (target < 1 || target > max)
    return

  rememberVisit()
  void load(target, { navigate: true })
}

function selectPage(event: Event) {
  const select = event.target as HTMLSelectElement
  const target = Number(select.value)
  select.value = String(page.value)
  goPage(target)
}

/** 换关键词：整表重置后从第 1 页拉 */
function submitKeyword(next: string) {
  const value = next.trim()
  if (!value || value === keyword.value)
    return

  rememberVisit()
  keyword.value = value
  page.value = 1
  loadedPage.value = 1
  items.value = []
  total.value = 0
  numPages.value = 0
  writeUrl(true)
  handleBackToTop()
  void load(1)
}

/** 改筛选：同样是整表重置，但不进历史记录 */
function resetForFilters() {
  page.value = 1
  loadedPage.value = 1
  items.value = []
  total.value = 0
  numPages.value = 0
  writeUrl(false)
  handleBackToTop()
  void load(1)
}

function changeOrder(next: SearchOrderId) {
  if (next === order.value)
    return
  order.value = next
  resetForFilters()
}

function changeDuration(next: SearchDurationId) {
  if (next === duration.value)
    return
  duration.value = next
  resetForFilters()
}

function changeTid(next: string) {
  if (next === tid.value)
    return
  tid.value = next
  resetForFilters()
}

/** 重试当前页（错误态 / 行内错误都走它） */
function retry() {
  if (isLoading.value)
    return
  const target = failedPage ?? page.value
  void load(target, { keepError: true, navigate: target !== page.value })
}

/**
 * 空态 / 错误态的「放宽条件」：把排序 / 时长 / 分区一次性恢复默认并重拉第 1 页。
 *
 * 搜索页最常见的「没有结果」其实是筛选条件太窄（例如选了 60 分钟以上 + 冷门分区），
 * 让用户自己一个个点回去是纯粹的额外心智负担，这里给一个「一键放宽」。
 */
function clearFilters() {
  if (!hasFilters.value)
    return
  const keyboard = document.activeElement?.matches(':focus-visible')
  order.value = 'totalrank'
  duration.value = ''
  tid.value = ''
  resetForFilters()
  if (keyboard)
    void nextTick(() => summaryRef.value?.focus({ preventScroll: true }))
}

/** 覆盖层的「刷新」动作 / 外部调用：重拉当前页 */
function reload() {
  void load(page.value)
}

/**
 * 外部路由变化（前进 / 后退 / 别的脚本改了 URL）时由 mount.ts 调用。
 *
 * 与当前状态等价时直接返回 —— 我们自己写 URL 也会触发 historyChange，
 * 靠这个短路避免回环。
 */
function syncRoute(next?: SearchRouteState) {
  const target = next ?? parseSearchRoute()
  const targetKey = getSearchVisitKey(target)
  if (isSameRoute(target, route.value) && visitKey === targetKey)
    return

  rememberVisit()
  const request = ++requestId
  visitKey = targetKey
  keyword.value = target.keyword
  order.value = target.filters.order
  duration.value = target.filters.duration
  tid.value = target.filters.tid
  page.value = target.page

  pageNav.clear()
  const visit = readSearchVisit(visitKey)
  if (visit) {
    items.value = visit.items
    total.value = visit.total
    numPages.value = visit.numPages
    loadedPage.value = visit.page
    isLoading.value = false
    errorMessage.value = ''
    failedPage = undefined
    void nextTick(() => {
      if (request === requestId)
        restoreVisit(visit)
    })
    return
  }

  items.value = []
  total.value = 0
  numPages.value = 0
  loadedPage.value = target.page
  if (scrollbarRef.value)
    scrollbarRef.value.scrollTop = 0
  void load(target.page)
}

function rememberVisit(persist = false) {
  const shell = scrollbarRef.value as HTMLElement | null
  if (!visitKey || !shell || isLoading.value || errorMessage.value)
    return
  const focused = document.activeElement
  const focusKey = focused && shell.contains(focused) && focused.matches(':focus-visible')
    ? focused.closest<HTMLElement>(CARD_SELECTOR)?.dataset.searchCard
    : undefined
  const position = captureScrollAnchor(shell, CARD_KEY)
  if (persist) {
    suspendedFocusKey = focusKey
    suspendedPosition = position
  }
  saveSearchVisit(visitKey, {
    items: items.value,
    total: total.value,
    numPages: numPages.value,
    page: loadedPage.value,
    position,
    activeKey: pageNav.current()?.dataset.searchCard,
    focusKey,
  }, persist)
}

function restoreFocus(key?: string) {
  const shell = scrollbarRef.value as HTMLElement | null
  if (typeof key === 'string' && document.activeElement === document.body)
    shell?.querySelector<HTMLElement>(`[${CARD_KEY}="${CSS.escape(key)}"]`)?.focus({ preventScroll: true })
}

function cancelScrollRestore() {
  if (restoreFrame !== undefined)
    window.cancelAnimationFrame(restoreFrame)
  restoreFrame = undefined
  for (const event of restoreInputs)
    window.removeEventListener(event, cancelScrollRestore, true)
}

function restorePosition(shell: HTMLElement, position: ScrollAnchor) {
  cancelScrollRestore()
  restoreScrollAnchor(shell, CARD_KEY, position)
  // 离屏卡片进入视口后会从占位高度切到实际高度，等布局生效再校正。
  for (const event of restoreInputs)
    window.addEventListener(event, cancelScrollRestore, { capture: true, passive: true })
  restoreFrame = window.requestAnimationFrame(() => {
    restoreFrame = window.requestAnimationFrame(() => {
      cancelScrollRestore()
      restoreScrollAnchor(shell, CARD_KEY, position)
    })
  })
}

function restoreVisit(visit: SearchVisit) {
  const shell = scrollbarRef.value as HTMLElement | null
  if (!shell)
    return
  restorePosition(shell, visit.position)
  if (typeof visit.activeKey === 'string') {
    const card = shell.querySelector<HTMLElement>(`[${CARD_KEY}="${CSS.escape(visit.activeKey)}"]`)
    if (card)
      pageNav.restore(card)
  }
  restoreFocus(visit.focusKey)
}

function onResultClick(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
    return
  const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]')
  if (link && (link.target === '_top' || link.target === '_self') && link.closest(CARD_SELECTOR))
    rememberVisit(true)
}

function onPageHide() {
  cancelScrollRestore()
  rememberVisit(true)
  pageHidden = true
}

function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) {
    pageHidden = false
    const shell = scrollbarRef.value as HTMLElement | null
    if (shell && suspendedPosition)
      restorePosition(shell, suspendedPosition)
    restoreFocus(suspendedFocusKey)
    suspendedFocusKey = undefined
    suspendedPosition = undefined
  }
}

// #region 回到顶部
//
// 搜索结果按页码分页、单页 30 张卡也要滚两屏以上；此前这一页没有回顶入口。
const { showTop, scrollToTop } = useBackToTopButton()
// #endregion

useListPageActions({
  isLoading,
  reachBottom: () => goPage(page.value + 1),
  refresh: () => reload(),
})

/**
 * 把「外部驱动」的两个方法交给 mount.ts（provide/inject 通道，见 constants.ts）。
 *
 * mount.ts 在路由变化（前进 / 后退 / 别的脚本改 URL）时调 syncRoute，
 * 覆盖层的刷新动作调 reload。两者都是幂等的：状态已一致时 syncRoute 直接返回。
 */
const bridge = inject<SearchPageBridge | null>(SEARCH_PAGE_BRIDGE_KEY, null)
if (bridge) {
  bridge.syncRoute = syncRoute
  bridge.reload = reload
}

onMounted(() => {
  // 挂载时的预取已经把页码钳制到 numPages 内（见 fetcher），这里只把地址栏对齐，
  // 不触发任何请求
  if (page.value !== parseSearchPage())
    writeUrl(false)
  if (props.initialVisit)
    restoreVisit(props.initialVisit)
  window.addEventListener('pagehide', onPageHide, { capture: true })
  window.addEventListener('pageshow', onPageShow)
})

defineExpose({ syncRoute, reload })
</script>

<template>
  <div class="search-drawn-page">
    <header class="search-drawn-head">
      <SearchBar :model-value="keyword" @submit="submitKeyword" />
    </header>

    <SearchFilters
      :order="order"
      :duration="duration"
      :tid="tid"
      :has-filters="hasFilters"
      @change-order="changeOrder"
      @change-duration="changeDuration"
      @change-tid="changeTid"
      @clear-filters="clearFilters"
    />

    <p
      v-show="isLoading || !errorMessage || items.length"
      ref="summaryRef"
      class="search-drawn-summary"
      role="status"
      tabindex="-1"
    >
      {{ isLoading ? t.loading : resultCountText }}
      <span v-if="!isLoading && numPages > 1"> · {{ pageStatusText }}</span>
    </p>

    <SearchVideoGrid
      :items="items"
      :is-loading="isLoading"
      :error-message="errorMessage"
      :native-url="nativeUrl"
      :has-filters="hasFilters"
      @retry="retry"
      @clear-filters="clearFilters"
      @click="onResultClick"
    />

    <!-- 翻页失败但已有列表：保留卡片，只在下方提示 + 重试 -->
    <div v-if="items.length && errorMessage" ref="appendErrorRef">
      <ErrorState
        compact
        :title="t.errorTitle"
        :message="errorMessage"
        :retry-label="t.retry"
        :busy="isLoading"
        @retry="retry"
      />
    </div>

    <nav v-if="numPages > 1" ref="paginationRef" class="search-pagination" :aria-label="t.pageAria">
      <button
        class="search-pagination__step"
        type="button"
        :disabled="page <= 1"
        :aria-disabled="isLoading || undefined"
        @click="goPage(page - 1)"
      >
        {{ t.prevPage }}
      </button>

      <div class="search-pagination__pages">
        <template v-for="token in pageTokens" :key="token">
          <span v-if="isGapToken(token)" class="search-pagination__gap" aria-hidden="true">…</span>
          <button
            v-else
            class="search-pagination__page"
            :class="{ 'is-active': token === page }"
            type="button"
            :aria-current="token === page ? 'page' : undefined"
            :aria-label="t.goPage.replace('{page}', String(token))"
            :aria-disabled="isLoading || undefined"
            @click="goPage(token)"
          >
            {{ token }}
          </button>
        </template>
      </div>
      <select
        class="search-pagination__picker"
        :value="page"
        :aria-label="t.pageAria"
        :aria-disabled="isLoading || undefined"
        @change="selectPage"
      >
        <option v-for="number in Math.min(numPages, RESULT_CAP)" :key="number" :value="number">
          {{ t.pageStatus.replace('{page}', String(number)).replace('{total}', String(numPages)) }}
        </option>
      </select>

      <button
        class="search-pagination__step"
        type="button"
        :disabled="page >= numPages"
        :aria-disabled="isLoading || undefined"
        @click="goPage(page + 1)"
      >
        {{ t.nextPage }}
      </button>

      <span class="search-pagination__status">{{ pageStatusText }}</span>
    </nav>

    <BackToTopButton :show-top="showTop" @top="scrollToTop" />
  </div>
</template>
