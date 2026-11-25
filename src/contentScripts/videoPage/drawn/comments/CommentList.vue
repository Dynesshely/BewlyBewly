<script setup lang="ts">
/**
 * 自绘评论列表容器（第 110 轮）。
 *
 * 职责：
 *   - 排序 tab（按热度 / 按时间）；
 *   - 无限滚动（IntersectionObserver：距底部 200px 自动拉下一页）；
 *   - 首屏骨架 / 空态 / 错误态（可重试） / 加载更多失败的行内重试；
 *   - 「只看 UP 主」开关（筛选只作用在已加载条目上，不发额外请求）；
 *   - 底部评论输入框（原生输入框在接管后不可用，见 CommentComposer 的说明）。
 *
 * 数据全部来自 `./fetcher`，本组件**不读原生 DOM**。
 */
import type { DanmakuItem } from './danmakuList'
import type { CommentItem, CommentSort } from './types'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CommentComposer from './CommentComposer.vue'
import CommentThread from './CommentThread.vue'
import {
  clearDanmakuCache,
  DanmakuApiError,
  formatDanmakuSentAt,
  formatDanmakuTime,
  loadDanmaku,
  reloadDanmaku,
  seekPlayerTo,
} from './danmakuList'
import { fetchComments } from './fetcher'
import { fillNamed, fillTemplate, useCommentDrawnI18n } from './i18n'
import { formatCount } from './utils'

const props = defineProps<{
  /** 视频 aid（挂载层保证非 0 才会渲染本组件） */
  aid: number
  /** 首屏预取的条目（挂载层已请求过第一页，避免重复请求） */
  initialItems?: CommentItem[]
  initialTotal?: number | null
  initialHasMore?: boolean
  /** 初始排序 */
  initialSort?: CommentSort
  /** 骨架条数 */
  skeletonCount?: number
}>()

const emit = defineEmits<{
  /** 状态变化：挂载层据此知道排序 / 是否有 UP 主评论 */
  (e: 'state', payload: { sort: CommentSort, items: CommentItem[], hasMore: boolean, loading: boolean, failed: boolean }): void
}>()

const { t } = useCommentDrawnI18n()

const sort = ref<CommentSort>(props.initialSort ?? 'hot')
const items = ref<CommentItem[]>(props.initialItems ?? [])
const total = ref<number | null>(props.initialTotal ?? null)
const hasMore = ref(props.initialHasMore ?? true)
const loading = ref(false)
const failed = ref(false)
const errorMessage = ref('')
const page = ref((props.initialItems?.length ?? 0) > 0
  ? 1
  : 0)
/** 只看 UP 主（由挂载层通过 defineExpose 设置） */
const onlyUp = ref(false)

/**
 * 主面板：「评论」还是「弹幕」（第 128 轮，第 158 轮改用自绘）。
 *
 * 第 128~147 轮是「把原生弹幕列表搬 / 盖进这个标签页」，一路踩坑（better-scroll 换父级后
 * 尺寸爆炸 → 退化成 fixed 遮盖层）。第 158 轮起彻底不碰原生 DOM：
 * 弹幕走官方 XML 接口自绘表格列表（`./danmakuList`），原生容器由
 * `videoPage.scss` 里的「压平」规则收掉高度。
 */
type MainPanel = 'comments' | 'danmaku'
const PANEL_STORAGE_KEY = 'bewly-comment-panel'
const panel = ref<MainPanel>((() => {
  try {
    return sessionStorage.getItem(PANEL_STORAGE_KEY) === 'danmaku'
      ? 'danmaku'
      : 'comments'
  }
  catch {
    return 'comments'
  }
})())
/**
 * 第 158 轮：弹幕改成**自绘列表**（数据走官方 XML 接口），不再搬 / 遮盖原生 DOM。
 *
 * 三态与评论列表一致：加载中（骨架）/ 失败（可重试）/ 空态（含「拿不到 cid」）。
 */
const danmaku = ref<DanmakuItem[]>([])
/** 加载状态：idle 未开始、loading 请求中、ready 有数据、empty 接口 0 条、error 失败 */
const danmakuStatus = ref<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle')
/** 失败原因（失败态 / 空态副文案） */
const danmakuError = ref('')
/** 拿不到 cid 是单独的空态：文案与重试提示都不一样 */
const danmakuNoCid = ref(false)
/** 视频全站弹幕数（`stat.danmaku`；拿不到为 null，工具条只显示已加载条数） */
const danmakuSiteTotal = ref<number | null>(null)
/** 搜索关键词（只过滤已加载条目，不发请求） */
const danmakuQuery = ref('')
/** 正在刷新（刷新按钮禁用 + 文案） */
const danmakuRefreshing = ref(false)

function switchPanel(next: MainPanel): void {
  panel.value = next
  try {
    sessionStorage.setItem(PANEL_STORAGE_KEY, next)
  }
  catch {
    // sessionStorage 不可用时忽略
  }
  // 切到弹幕且还没加载过 → 拉一次（同 cid 命中缓存时不会再发请求）
  if (next === 'danmaku' && danmakuStatus.value === 'idle')
    void ensureDanmaku()
}

/**
 * 拉一次弹幕（第 158 轮）。
 *
 * 与评论列表的 `loadPage` 一样是「状态机 + 不吞错」：接口失败 / 拿不到 cid 都落到
 * 明确的可重试状态，不会静默空白。同一 cid 已加载时走 `danmakuList` 的缓存，
 * **再切回「弹幕」标签不会再发请求**（本轮验证要求：接口只发一次）。
 */
async function ensureDanmaku(options: { force?: boolean } = {}): Promise<void> {
  if (danmakuStatus.value === 'loading')
    return
  danmakuStatus.value = 'loading'
  danmakuError.value = ''
  danmakuNoCid.value = false
  if (options.force)
    danmakuRefreshing.value = true
  try {
    const result = options.force
      ? await reloadDanmaku()
      : await loadDanmaku()
    danmaku.value = result.items
    danmakuSiteTotal.value = result.siteTotal
    danmakuStatus.value = result.items.length ? 'ready' : 'empty'
    // 调试属性：任何环境都能读（content script 的 console 用户抓不到）
    document.documentElement.dataset.bewlyDanmakuList
      = `ok(cid=${result.cid},loaded=${result.items.length},total=${result.siteTotal ?? '?'})`
  }
  catch (error) {
    danmaku.value = []
    danmakuError.value = (error as Error)?.message || t.value.danmaku.errorTitle
    danmakuNoCid.value = error instanceof DanmakuApiError && /cid/i.test(danmakuError.value)
    danmakuStatus.value = 'error'
    document.documentElement.dataset.bewlyDanmakuList = `error(${danmakuError.value})`
  }
  finally {
    danmakuRefreshing.value = false
  }
}

/** 弹幕面板的重试 / 刷新 */
function refreshDanmaku(): void {
  void ensureDanmaku({ force: true })
}

/** 点击时间列：跳播放器到该时间点（不改变当前标签页 / 播放状态） */
function seekToDanmaku(item: DanmakuItem): void {
  seekPlayerTo(item.time)
}

/** 搜索过滤后的弹幕 */
const filteredDanmaku = computed(() => {
  const keyword = danmakuQuery.value.trim().toLowerCase()
  if (!keyword)
    return danmaku.value
  return danmaku.value.filter(item => item.content.toLowerCase().includes(keyword))
})

/** 工具条条数文案（有全站总数时给「已加载 N / 全站 M」；搜索时给「匹配 N / 总数」） */
const danmakuCountText = computed(() => {
  const labels = t.value.danmaku
  // 还没拿到任何条目（加载中 / 失败 / 空态）：工具条不显示「已加载 0 条」这类废话
  if (!danmaku.value.length)
    return ''
  if (danmakuQuery.value.trim()) {
    return fillNamed(labels.filteredText, {
      loaded: filteredDanmaku.value.length,
      all: danmaku.value.length,
    })
  }
  const loaded = danmaku.value.length
  if (danmakuSiteTotal.value !== null && danmakuSiteTotal.value > 0) {
    return fillNamed(labels.countText, {
      loaded,
      total: danmakuSiteTotal.value,
    })
  }
  return fillNamed(labels.countTextOnly, { loaded })
})

/** 弹幕面板的骨架行数 */
const danmakuSkeletonCount = 12

const skeletonCount = computed(() => props.skeletonCount ?? 5)

/** 实际渲染的条目（只看 UP 主时过滤） */
const visibleItems = computed(() => onlyUp.value
  ? items.value.filter(item => item.isUp)
  : items.value)

/** 当前已加载条目里有没有 UP 主评论（挂载层据此启用 / 禁用开关） */
const hasUpComment = computed(() => items.value.some(item => item.isUp))

const totalText = computed(() => formatCount(total.value))

const sentinelRef = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

/** 通知挂载层同步状态 */
function publishState(): void {
  emit('state', {
    sort: sort.value,
    items: items.value,
    hasMore: hasMore.value,
    loading: loading.value,
    failed: failed.value,
  })
}

async function loadPage(nextPage: number): Promise<void> {
  if (loading.value || !props.aid)
    return
  loading.value = true
  failed.value = false
  errorMessage.value = ''
  publishState()
  try {
    const result = await fetchComments(props.aid, { sort: sort.value, page: nextPage })
    if (result.total !== null)
      total.value = result.total
    items.value = nextPage === 1
      ? result.items
      : [
          ...items.value,
          ...result.items.filter(next => !items.value.some(prev => prev.rpid === next.rpid)),
        ]
    page.value = nextPage
    hasMore.value = result.hasMore
    failed.value = false
  }
  catch (error) {
    failed.value = true
    errorMessage.value = (error as Error)?.message || t.value.errorTitle
  }
  finally {
    loading.value = false
    publishState()
  }
}

async function changeSort(next: CommentSort): Promise<void> {
  if (next === sort.value)
    return
  sort.value = next
  items.value = []
  page.value = 0
  hasMore.value = true
  failed.value = false
  errorMessage.value = ''
  await loadPage(1)
}

/** 错误态重试：首屏失败重拉第 1 页，加载更多失败重拉下一页 */
function retry(): void {
  if (!items.value.length) {
    void loadPage(1)
    return
  }
  void loadPage(page.value + 1 || 1)
}

/**
 * 只看 UP 主开关。
 *
 * 只在**已加载的条目**里过滤（不发额外请求）：B 站没有「只看 UP」的接口参数，
 * 上一版 `commentList.ts` 是靠连拉 5 页找 UP 评论，代价高且不稳定。
 * 加载更多时新条目会自动带上 UP 标记，过滤是持续的。
 */
function toggleOnlyUp(): void {
  if (!onlyUp.value && !hasUpComment.value)
    return
  onlyUp.value = !onlyUp.value
}

/** 输入框发表成功：重新拉第一页（拿到服务端返回的完整字段，含置顶 / UP 标记） */
async function onPosted(): Promise<void> {
  await loadPage(1)
}

function connectObserver(): void {
  if (typeof IntersectionObserver === 'undefined')
    return
  const target = sentinelRef.value
  if (!target)
    return
  observer?.disconnect()
  observer = new IntersectionObserver((records) => {
    if (!records.some(record => record.isIntersecting))
      return
    if (loading.value || !hasMore.value || failed.value)
      return
    void loadPage(page.value + 1 || 1)
  }, { rootMargin: '200px 0px' })
  observer.observe(target)
}

onMounted(async () => {
  if (!items.value.length)
    await loadPage(1)
  connectObserver()
  // 第 158 轮：落在「弹幕」标签时立刻拉一次；停在「评论」则等用户切过去再拉
  // （不提前请求，弹幕接口只会在真正需要时发一次）。
  if (panel.value === 'danmaku')
    void ensureDanmaku()
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  // 第 158 轮：自绘弹幕缓存按 cid 键控，卸载时清掉，避免切视频后仍命中旧数据
  clearDanmakuCache()
})

watch(() => props.aid, async () => {
  items.value = []
  page.value = 0
  hasMore.value = true
  failed.value = false
  await loadPage(1)
})

// 条目数量变化后 sentinel 可能被移动，重新挂观察器
watch(() => visibleItems.value.length, () => {
  if (hasMore.value)
    connectObserver()
})

/** 供挂载层调用（commentDrawn.ts → comments.ts 的三个导出 / 快捷键 / e2e） */
defineExpose({
  /** 切换排序（等价于点 tab，不弹 toast） */
  setSort: (next: CommentSort) => changeSort(next),
  /** 只看 UP 主开关 */
  setOnlyUp: (on: boolean) => {
    if (on && !hasUpComment.value)
      return
    onlyUp.value = on
  },
  toggleOnlyUp,
  isOnlyUp: () => onlyUp.value,
  getSort: () => sort.value,
  hasUpComment: () => hasUpComment.value,
  getItems: () => items.value,
  /** 重新拉第一页（切视频后由挂载层调用） */
  reload: async () => {
    items.value = []
    page.value = 0
    hasMore.value = true
    failed.value = false
    await loadPage(1)
  },
  /** 第 158 轮：弹幕面板的公开操作面（e2e / 调试 / 后续快捷键用） */
  setPanel: (next: MainPanel) => switchPanel(next),
  getPanel: () => panel.value,
  /** 已加载的弹幕条目（过滤前） */
  getDanmaku: () => danmaku.value,
  /** 弹幕加载状态 */
  getDanmakuStatus: () => danmakuStatus.value,
  /** 重新拉弹幕（跳过缓存） */
  reloadDanmaku: () => ensureDanmaku({ force: true }),
})
</script>

<template>
  <section class="bcd-list">
    <!-- 主面板切换：评论 / 弹幕（第 128 轮） -->
    <div class="bcd-panel-tabs" role="tablist" :aria-label="t.total /* 借用现有文案占位 */">
      <button
        type="button"
        role="tab"
        class="bcd-panel-tab"
        :class="{ 'is-active': panel === 'comments' }"
        :aria-selected="panel === 'comments'"
        data-bcd-panel="comments"
        @click="switchPanel('comments')"
      >
        {{ t.commentsTab }}
      </button>
      <button
        type="button"
        role="tab"
        class="bcd-panel-tab"
        :class="{ 'is-active': panel === 'danmaku' }"
        :aria-selected="panel === 'danmaku'"
        data-bcd-panel="danmaku"
        @click="switchPanel('danmaku')"
      >
        {{ t.danmakuTab }}
      </button>
    </div>

    <div v-show="panel === 'comments'" class="bcd-list__toolbar">
      <div class="bcd-list__sort" role="tablist">
        <button
          type="button"
          role="tab"
          class="bcd-list__tab"
          :class="{ 'is-active': sort === 'hot' }"
          :aria-selected="sort === 'hot'"
          data-bcd-sort="hot"
          @click="changeSort('hot')"
        >
          {{ t.sortHot }}
        </button>
        <button
          type="button"
          role="tab"
          class="bcd-list__tab"
          :class="{ 'is-active': sort === 'latest' }"
          :aria-selected="sort === 'latest'"
          data-bcd-sort="latest"
          @click="changeSort('latest')"
        >
          {{ t.sortLatest }}
        </button>
      </div>
      <div class="bcd-list__spacer" />
      <button
        type="button"
        class="bcd-list__tab"
        :class="{ 'is-active': onlyUp }"
        :aria-pressed="onlyUp"
        :disabled="!hasUpComment"
        :title="hasUpComment ? (onlyUp ? t.onlyUpOn : t.onlyUpOff) : t.onlyUpUnavailable"
        data-bcd-onlyup
        @click="toggleOnlyUp"
      >
        {{ t.onlyUp }}
      </button>
      <span v-if="totalText" class="bcd-list__total">{{ fillTemplate(t.total, totalText) }}</span>
    </div>

    <div v-show="panel === 'comments'" class="bcd-list__body">
      <!-- 首屏骨架 -->
      <div v-if="loading && !items.length" class="bcd-list__skeletons" aria-hidden="true">
        <div v-for="index in skeletonCount" :key="index" class="bcd-list__skeleton">
          <span class="bcd-list__skeleton-avatar" />
          <span class="bcd-list__skeleton-lines">
            <span class="bcd-list__skeleton-line is-title" />
            <span class="bcd-list__skeleton-line" />
            <span class="bcd-list__skeleton-line is-short" />
          </span>
        </div>
      </div>

      <!-- 错误态（首屏失败） -->
      <div v-else-if="failed && !items.length" class="bcd-list__state">
        <p class="bcd-list__state-title">
          {{ t.errorTitle }}
        </p>
        <p class="bcd-list__state-text">
          {{ errorMessage }}
        </p>
        <button type="button" class="bcd-list__retry" @click="retry">
          {{ t.retry }}
        </button>
      </div>

      <!-- 空态 -->
      <div v-else-if="!visibleItems.length" class="bcd-list__state">
        <p class="bcd-list__state-title">
          {{ onlyUp ? t.emptyUpTitle : t.emptyTitle }}
        </p>
        <p class="bcd-list__state-text">
          {{ onlyUp ? t.emptyUpDescription : t.emptyDescription }}
        </p>
      </div>

      <!-- 列表 -->
      <template v-else>
        <CommentThread
          v-for="item in visibleItems"
          :key="item.rpid"
          :item="item"
          :aid="aid"
        />
      </template>

      <div ref="sentinelRef" class="bcd-list__sentinel" aria-hidden="true" />

      <p v-if="loading && items.length" class="bcd-list__hint">
        {{ t.loadingMore }}
      </p>
      <p v-else-if="failed && items.length" class="bcd-list__hint">
        {{ errorMessage }}
        <button type="button" class="bcd-list__retry bcd-list__retry--inline" @click="retry">
          {{ t.retry }}
        </button>
      </p>
      <p v-else-if="items.length && !hasMore" class="bcd-list__hint">
        {{ t.noMore }}
      </p>
    </div>

    <!--
      弹幕面板（第 158 轮）：**自绘**表格式列表，数据走官方 `/x/v1/dm/list.so` XML 接口。
      不再搬 / 遮盖原生 `.bui-collapse-wrap`（那套 better-scroll 虚拟列表已彻底移出本组件）。
    -->
    <div v-show="panel === 'danmaku'" class="bcd-danmaku-panel" data-bcd-danmaku-panel>
      <!-- 顶部工具条：总条数 + 搜索 + 刷新 -->
      <div class="bcd-danmaku__toolbar">
        <span class="bcd-danmaku__count" data-bcd-danmaku-count>{{ danmakuCountText }}</span>
        <span class="bcd-danmaku__spacer" />
        <label class="bcd-danmaku__search" :class="{ 'is-active': danmakuQuery }">
          <span class="bcd-danmaku__search-icon" aria-hidden="true">⌕</span>
          <input
            v-model="danmakuQuery"
            type="search"
            class="bcd-danmaku__search-input"
            :placeholder="t.danmaku.searchPlaceholder"
            :aria-label="t.danmaku.searchPlaceholder"
            data-bcd-danmaku-search
            :disabled="danmakuStatus !== 'ready'"
          >
          <button
            v-if="danmakuQuery"
            type="button"
            class="bcd-danmaku__search-clear"
            :title="t.danmaku.searchClear"
            :aria-label="t.danmaku.searchClear"
            @click="danmakuQuery = ''"
          >
            ×
          </button>
        </label>
        <button
          type="button"
          class="bcd-danmaku__refresh"
          :title="t.danmaku.refresh"
          :aria-label="t.danmaku.refresh"
          :disabled="danmakuStatus === 'loading' || danmakuRefreshing"
          data-bcd-danmaku-refresh
          @click="refreshDanmaku"
        >
          {{ t.danmaku.refresh }}
        </button>
      </div>

      <!-- 加载中骨架 -->
      <div
        v-if="danmakuStatus === 'loading' || danmakuStatus === 'idle'"
        class="bcd-danmaku__skeletons"
        data-bcd-danmaku-skeleton
        aria-hidden="true"
      >
        <div v-for="index in danmakuSkeletonCount" :key="index" class="bcd-danmaku__skeleton">
          <span class="bcd-danmaku__skeleton-cell is-time" />
          <span class="bcd-danmaku__skeleton-cell" />
          <span class="bcd-danmaku__skeleton-cell is-sent" />
        </div>
      </div>

      <!-- 失败态：拿不到 cid 与接口失败分开显示，都可重试 -->
      <div v-else-if="danmakuStatus === 'error'" class="bcd-danmaku__state" data-bcd-danmaku-error>
        <p class="bcd-danmaku__state-title">
          {{ danmakuNoCid ? t.danmaku.noCidTitle : t.danmaku.errorTitle }}
        </p>
        <p class="bcd-danmaku__state-text">
          {{ danmakuNoCid ? t.danmaku.noCidDescription : danmakuError }}
        </p>
        <button type="button" class="bcd-danmaku__retry" data-bcd-danmaku-retry @click="refreshDanmaku">
          {{ t.danmaku.retry }}
        </button>
      </div>

      <!-- 空态（接口成功但 0 条） -->
      <div v-else-if="danmakuStatus === 'empty'" class="bcd-danmaku__state" data-bcd-danmaku-empty>
        <p class="bcd-danmaku__state-title">
          {{ t.danmaku.emptyTitle }}
        </p>
        <p class="bcd-danmaku__state-text">
          {{ t.danmaku.emptyDescription }}
        </p>
        <button type="button" class="bcd-danmaku__retry" data-bcd-danmaku-retry @click="refreshDanmaku">
          {{ t.danmaku.retry }}
        </button>
      </div>

      <!-- 搜索无结果 -->
      <div v-else-if="!filteredDanmaku.length" class="bcd-danmaku__state" data-bcd-danmaku-search-empty>
        <p class="bcd-danmaku__state-title">
          {{ t.danmaku.searchEmpty }}
        </p>
        <button type="button" class="bcd-danmaku__retry" @click="danmakuQuery = ''">
          {{ t.danmaku.searchClear }}
        </button>
      </div>

      <!-- 自绘列表：role="table" 语义，表头 sticky，行 hover 高亮 -->
      <div v-else class="bcd-danmaku__scroll" data-bcd-danmaku-scroll>
        <div class="bcd-danmaku__table" role="table" :aria-label="t.danmakuTab" :aria-rowcount="filteredDanmaku.length">
          <div class="bcd-danmaku__head" role="row">
            <span class="bcd-danmaku__cell is-time" role="columnheader">{{ t.danmaku.colTime }}</span>
            <span class="bcd-danmaku__cell is-content" role="columnheader">{{ t.danmaku.colContent }}</span>
            <span class="bcd-danmaku__cell is-sent" role="columnheader">{{ t.danmaku.colSentAt }}</span>
          </div>
          <div class="bcd-danmaku__body" role="rowgroup">
            <div
              v-for="(item, index) in filteredDanmaku"
              :key="item.id"
              class="bcd-danmaku__row"
              :class="{ 'is-odd': index % 2 === 1 }"
              role="row"
              data-bcd-danmaku-row
            >
              <button
                type="button"
                class="bcd-danmaku__cell is-time bcd-danmaku__time"
                role="cell"
                :title="fillNamed(t.danmaku.seekTo, { time: formatDanmakuTime(item.time) })"
                :aria-label="fillNamed(t.danmaku.seekTo, { time: formatDanmakuTime(item.time) })"
                data-bcd-danmaku-seek
                @click="seekToDanmaku(item)"
              >
                {{ formatDanmakuTime(item.time) }}
              </button>
              <span class="bcd-danmaku__cell is-content" role="cell" :title="item.content">
                {{ item.content }}
              </span>
              <span class="bcd-danmaku__cell is-sent" role="cell">
                {{ formatDanmakuSentAt(item.sentAt) }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 自绘输入框：原生输入框在接管后拿不到（见 CommentComposer 顶部说明） -->
    <CommentComposer v-show="panel === 'comments'" :aid="aid" @posted="onPosted" />
  </section>
</template>

<style scoped>
.bcd-list {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  width: 100%;
  /* 第 133 轮：必须占满父级高度。
     原来只写 flex: 1 1 auto，切到「弹幕」标签后 .bcd-list__body 被 v-show 隐藏，
     整个 .bcd-list 塌成 22px（只剩 tab 栏），弹幕面板的 flex 剩余高度就是 0，
     fixed 覆盖层被定位成 0 高（真机 panel: 820x0）。 */
  height: 100%;
  min-height: 0;
}

/* 第 147 轮：排序做成胶囊分段控件，工具条与列表之间加一条分隔线 */
.bcd-list__toolbar {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 70%, transparent);
}

.bcd-list__sort {
  display: flex;
  gap: 2px;
  padding: 2px;
  background: var(--bew-fill-1);
  border-radius: 8px;
}

.bcd-list__tab {
  height: 24px;
  padding: 0 10px;
  font-size: 12.5px;
  line-height: 1;
  color: var(--bew-text-2);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}

.bcd-list__tab:hover {
  color: var(--bew-text-1);
  background: color-mix(in oklab, var(--bew-elevated) 70%, transparent);
}

.bcd-list__tab.is-active {
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
  background: var(--bew-elevated);
  box-shadow: 0 1px 2px rgb(0 0 0 / 8%);
}

.bcd-list__spacer {
  flex: 1 1 auto;
}

.bcd-list__total {
  font-size: 12px;
  color: var(--bew-text-3);
}

.bcd-list__tab:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.bcd-list__body {
  flex: 1 1 auto;
  min-height: 0;
  /* 底部留出发送区高度：发送区是 sticky 浮在滚动容器底部的，
     不留白的话最后一条评论会被它压住（第 112 轮真机截图可见） */
  padding: 0 12px 116px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.bcd-list__state {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  padding: 40px 0;
  text-align: center;
}

.bcd-list__state-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bew-text-2);
}

.bcd-list__state-text {
  font-size: 12.5px;
  color: var(--bew-text-3);
}

.bcd-list__retry {
  height: 28px;
  padding: 0 14px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  cursor: pointer;
  background: var(--bew-fill-1);
  border: 0;
  border-radius: 14px;
}

.bcd-list__retry--inline {
  height: 22px;
  padding: 0 10px;
  margin-left: 6px;
}

.bcd-list__skeletons {
  display: flex;
  flex-direction: column;
}

.bcd-list__skeleton {
  display: flex;
  gap: 12px;
  padding: 12px 4px;
  border-bottom: 1px solid var(--bew-fill-1);
}

.bcd-list__skeleton-avatar {
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  background: var(--bew-fill-1);
  border-radius: 50%;
}

.bcd-list__skeleton-lines {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 6px;
}

.bcd-list__skeleton-line {
  height: 12px;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bcd-list__skeleton-line.is-title {
  width: 30%;
}

.bcd-list__skeleton-line.is-short {
  width: 60%;
}

/* ===== 主面板切换：评论 / 弹幕（第 128 轮） ===== */
.bcd-panel-tabs {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
  align-items: center;
  padding: 8px 12px 0;
  border-bottom: 1px solid var(--bew-fill-1);
}

.bcd-panel-tab {
  position: relative;
  padding: 6px 2px;
  margin-right: 14px;
  font-size: var(--bew-fs-control, 14px);
  font-weight: 600;
  line-height: var(--bew-lh-snug, 1.4);
  color: var(--bew-text-3) !important;
  cursor: pointer;
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
}

.bcd-panel-tab:hover {
  color: var(--bew-text-2) !important;
}

.bcd-panel-tab.is-active {
  color: var(--bew-text-1) !important;
}

/* 选中态下划线（与评论区内部的排序 tab 区分开：主 tab 更粗） */
.bcd-panel-tab.is-active::after {
  content: "";
  position: absolute;
  right: 0;
  bottom: -1px;
  left: 0;
  height: 2px;
  background: var(--bew-theme-color, hsl(195 100% 42%));
  border-radius: 2px;
}

/* ===== 弹幕面板（第 158 轮：自绘表格式列表） ===== */
.bcd-danmaku-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  padding: 8px 12px 12px;
  overflow: hidden;
}

/* 三列栅格：时间 68px / 内容自适应 / 发送时间 106px */
.bcd-danmaku__row,
.bcd-danmaku__head,
.bcd-danmaku__skeleton {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr) 106px;
  gap: 8px;
  align-items: center;
}

/* —— 工具条 —— */
.bcd-danmaku__toolbar {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  padding: 0 0 8px;
  border-bottom: 1px solid var(--bew-fill-1);
}

.bcd-danmaku__count {
  flex: 0 0 auto;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
}

.bcd-danmaku__spacer {
  flex: 1 1 auto;
}

.bcd-danmaku__search {
  display: flex;
  flex: 0 1 220px;
  gap: 4px;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  background: var(--bew-fill-1);
  border: 1px solid transparent;
  border-radius: var(--bew-radius-sm, 8px);
}

.bcd-danmaku__search.is-active,
.bcd-danmaku__search:focus-within {
  border-color: var(--bew-border-color);
  background: var(--bew-elevated);
}

.bcd-danmaku__search-icon {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--bew-text-3);
}

.bcd-danmaku__search-input {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12.5px;
  color: var(--bew-text-1);
  background: transparent;
  border: 0;
  outline: none;
}

.bcd-danmaku__search-input::placeholder {
  color: var(--bew-text-3);
}

.bcd-danmaku__search-clear {
  flex: 0 0 auto;
  padding: 0 2px;
  font-size: 14px;
  line-height: 1;
  color: var(--bew-text-3);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 4px;
}

.bcd-danmaku__search-clear:hover {
  color: var(--bew-text-1);
}

.bcd-danmaku__refresh {
  flex: 0 0 auto;
  height: 26px;
  padding: 0 12px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  cursor: pointer;
  background: var(--bew-fill-1);
  border: 0;
  border-radius: 13px;
}

.bcd-danmaku__refresh:hover:not(:disabled) {
  color: var(--bew-text-1);
  background: var(--bew-elevated);
}

.bcd-danmaku__refresh:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

/* —— 滚动容器：撑满剩余高度，内部自己滚 —— */
.bcd-danmaku__scroll {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  margin-top: 4px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

/* —— 表头 sticky —— */
.bcd-danmaku__head {
  position: sticky;
  top: 0;
  z-index: 1;
  flex: 0 0 auto;
  padding: 6px 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--bew-text-3);
  background: var(--bew-bg);
  border-bottom: 1px solid var(--bew-border-color);
}

.bcd-danmaku__cell {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bcd-danmaku__cell.is-time {
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.bcd-danmaku__cell.is-sent {
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
  text-align: right;
}

.bcd-danmaku__body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
}

/* —— 行 —— */
.bcd-danmaku__row {
  flex: 0 0 auto;
  padding: 5px 4px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 55%, transparent);
}

/* 斑马纹（第 158 轮可选加分项）：用极淡的填充色，暗色下自动跟随令牌 */
.bcd-danmaku__row.is-odd {
  background: color-mix(in oklab, var(--bew-fill-1) 40%, transparent);
}

.bcd-danmaku__row:hover {
  color: var(--bew-text-1);
  background: color-mix(in oklab, var(--bew-fill-1) 90%, transparent);
}

.bcd-danmaku__row .is-content {
  color: var(--bew-text-1);
}

/* 时间列是按钮：等宽数字 + 下划线暗示可点，去掉原生 button 外观 */
.bcd-danmaku__time {
  padding: 0;
  font-family: ui-monospace, sfmono-regular, "SF Mono", menlo, consolas, monospace;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-theme-color, hsl(195 100% 42%));
  text-align: right;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 4px;
  text-decoration: underline;
  text-decoration-color: transparent;
  text-underline-offset: 2px;
}

.bcd-danmaku__time:hover {
  text-decoration-color: currentcolor;
}

/* 键盘可达：Tab 到时间列时显示焦点环 */
.bcd-danmaku__time:focus-visible,
.bcd-danmaku__refresh:focus-visible,
.bcd-danmaku__retry:focus-visible,
.bcd-danmaku__search-clear:focus-visible,
.bcd-danmaku__search-input:focus-visible {
  outline: 2px solid var(--bew-theme-color, hsl(195 100% 42%));
  outline-offset: 2px;
}

/* —— 骨架 —— */
.bcd-danmaku__skeletons {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  padding-top: 10px;
  overflow: hidden;
}

.bcd-danmaku__skeleton {
  flex: 0 0 auto;
  padding: 6px 4px;
}

.bcd-danmaku__skeleton-cell {
  height: 12px;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bcd-danmaku__skeleton-cell.is-time {
  width: 40px;
  margin-left: auto;
}

.bcd-danmaku__skeleton-cell.is-sent {
  width: 78px;
  margin-left: auto;
}

/* —— 三态 —— */
.bcd-danmaku__state {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 40px 0;
  text-align: center;
}

.bcd-danmaku__state-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bew-text-2);
}

.bcd-danmaku__state-text {
  max-width: 320px;
  font-size: 12.5px;
  color: var(--bew-text-3);
  overflow-wrap: anywhere;
}

.bcd-danmaku__retry {
  height: 28px;
  padding: 0 16px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  cursor: pointer;
  background: var(--bew-fill-1);
  border: 0;
  border-radius: 14px;
}

.bcd-danmaku__retry:hover {
  color: var(--bew-text-1);
  background: var(--bew-elevated);
}

.bcd-list__sentinel {
  height: 1px;
}

.bcd-list__hint {
  padding: 12px 0;
  font-size: 12.5px;
  color: var(--bew-text-3);
  text-align: center;
}
</style>
