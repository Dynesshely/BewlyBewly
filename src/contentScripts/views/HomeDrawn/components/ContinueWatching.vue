<script setup lang="ts">
/**
 * 首页顶部「继续观看 / 稍后再看」轨道（第 174 轮）。
 *
 * 目的：减少「想接着看上次那个视频，却要先去历史页翻」的心智负担 ——
 * 首页第一屏直接给出「看到一半 / 收藏起来」的几条，点一下继续。
 *
 * # 两个数据源 + chip tabs
 *
 * - 「继续观看」：历史接口里看了一半的条目（`continueWatching.ts`）；
 * - 「稍后再看」：`/x/v2/history/toview` 全量列表（`watchLaterRail.ts`）。
 * 两个来源归一化成同一个 `ContinueWatchingItem`，卡片 / 滚动 / 箭头 / 键盘只实现一套。
 * 选中项写 localStorage（`bewly-home-rail-tab`），下次进首页保持。
 *
 * # 懒加载
 *
 * 只加载当前选中的 tab；切到另一个时才请求，且每个来源**整个会话只请求一次**
 * （`loadedByTab` 缓存 + `pendingLoads` 去重）。失败 / 未登录返回空数组，切空态。
 *
 * # 滚动收起 + 悬浮浮层（第 174 轮）
 *
 * - `pageScrollTop > 80` 时自动收成 44px 紧凑条（标题 + chip tabs + 展开/收起），
 *   紧凑条 `position: sticky` 贴在页面顶部 tab 行下方，滚走也能看到；
 * - 鼠标进入紧凑条 / 键盘聚焦其内部控件时，卡片区以 **`position: fixed` 浮层**
 *   展开（阴影 + 圆角 + 高 z-index），**不推动下方内容**（紧凑条仍在文档流里占位）；
 * - 移出且无焦点 300ms 后收回；回到顶部（`scrollTop <= 80`）自动恢复常驻展开；
 * - 手动「收起」（localStorage `bewly-home-continue-collapsed`）优先级最高：
 *   手动收起后即使滚回顶部也保持紧凑条，且不会因为悬浮而自动展开（需要点「展开」）。
 *
 * # 交互约定（沿用第 146 轮）
 *
 * - 水平轨道：滚轮竖向滚动直接转成横向滚动（与视频页推荐轨道一致）；
 * - 键盘：轨道获得焦点后 ←/→ 按卡片宽度滚动，卡片本身是 <a>，Tab 可达；
 * - chip tabs 是 `role="tab"` + 左右方向键切换（roving tabindex）。
 */
import type { ContinueWatchingItem } from '../continueWatching'
import type { HomeDrawnMessages } from '../i18n'
import Picture from '~/components/Picture.vue'
import { fetchContinueWatching, formatRailTime, resolveRailCoverUrl } from '../continueWatching'
import { useHomeDrawnI18n } from '../i18n'
import { fetchWatchLaterRail, WATCH_LATER_LIST_URL } from '../watchLaterRail'

const props = withDefaults(defineProps<{
  /** 首页滚动容器的 scrollTop（HomePage 监听 shell scroll 后传入） */
  pageScrollTop?: number
  /** 页面顶部 tab 行的实际高度（紧凑条 sticky 时贴在其下方） */
  headerHeight?: number
}>(), {
  pageScrollTop: 0,
  headerHeight: 50,
})

const { t } = useHomeDrawnI18n()

const COLLAPSED_KEY = 'bewly-home-continue-collapsed'
const TAB_KEY = 'bewly-home-rail-tab'
/** 超过这个 scrollTop 就自动收起（与需求阈值一致） */
const SCROLL_COLLAPSE_THRESHOLD = 80
/** 移出后收回浮层的延迟 */
const FLOAT_CLOSE_DELAY = 300
const HISTORY_URL = 'https://www.bilibili.com/account/history'
const PANEL_ID = 'bewly-home-rail-panel'

type RailTab = 'continue' | 'watchLater'

interface RailTabMeta {
  id: RailTab
  /** chip 文案 */
  labelKey: keyof HomeDrawnMessages
  /** 头部说明文案（两个 tab 各自不同） */
  hintKey: keyof HomeDrawnMessages
  /** 右上角「全部…」入口 */
  listLabelKey: keyof HomeDrawnMessages
  listUrl: string
  /** 空态文案 */
  emptyTitleKey: keyof HomeDrawnMessages
  /** 空态跳转链接文案 */
  emptyLinkKey: keyof HomeDrawnMessages
}

const RAIL_TABS: RailTabMeta[] = [
  {
    id: 'continue',
    labelKey: 'continueWatching',
    hintKey: 'continueWatchingHint',
    listLabelKey: 'continueAll',
    listUrl: HISTORY_URL,
    emptyTitleKey: 'railContinueEmpty',
    emptyLinkKey: 'continueAll',
  },
  {
    id: 'watchLater',
    labelKey: 'linkWatchLater',
    hintKey: 'railWatchLaterHint',
    listLabelKey: 'railWatchLaterAll',
    listUrl: WATCH_LATER_LIST_URL,
    emptyTitleKey: 'railWatchLaterEmpty',
    emptyLinkKey: 'railWatchLaterAll',
  },
]

/* #region 手动收起（localStorage，优先级最高） */
function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  }
  catch {
    return false
  }
}

const manualCollapsed = ref<boolean>(readCollapsed())

function setManualCollapsed(next: boolean): void {
  manualCollapsed.value = next
  try {
    localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
  }
  catch {
    // localStorage 不可用时只在本次会话生效
  }
}

function toggleManualCollapse(): void {
  setManualCollapsed(!manualCollapsed.value)
}
/* #endregion */

/* #region 选中 tab */
function readTab(): RailTab {
  try {
    return localStorage.getItem(TAB_KEY) === 'watchLater'
      ? 'watchLater'
      : 'continue'
  }
  catch {
    return 'continue'
  }
}

function persistTab(value: RailTab): void {
  try {
    localStorage.setItem(TAB_KEY, value)
  }
  catch {
    // localStorage 不可用时只在本次会话生效
  }
}

const tab = ref<RailTab>(readTab())
const activeMeta = computed<RailTabMeta>(() =>
  RAIL_TABS.find(def => def.id === tab.value) ?? RAIL_TABS[0],
)

const chipEls = ref<(HTMLButtonElement | null)[]>([])

function setChipRef(el: unknown, index: number): void {
  chipEls.value[index] = el instanceof HTMLButtonElement
    ? el
    : null
}

function focusChip(id: RailTab): void {
  const index = RAIL_TABS.findIndex(def => def.id === id)
  if (index < 0)
    return
  void nextTick(() => chipEls.value[index]?.focus({ preventScroll: true }))
}

const viewportRef = ref<HTMLElement | null>(null)

/** 切 tab 后回到轨道最左端（不同来源的卡片顺序不同） */
function resetViewportScroll(): void {
  void nextTick(() => {
    const el = viewportRef.value
    if (el)
      el.scrollLeft = 0
    updateArrows()
  })
}

function selectTab(next: RailTab, moveFocus = false): void {
  if (tab.value !== next) {
    tab.value = next
    persistTab(next)
    // 手动收起状态下点 chip = 明确想看内容：顺手展开（否则点了没反应）
    if (manualCollapsed.value)
      setManualCollapsed(false)
    resetViewportScroll()
  }
  if (moveFocus)
    focusChip(next)
}

/** tablist 键盘：左右循环 + Home/End（roving tabindex 的选中项才是 Tab 停靠点） */
function onTablistKeydown(event: KeyboardEvent): void {
  const current = RAIL_TABS.findIndex(def => def.id === tab.value)
  let next = current
  if (event.key === 'ArrowRight')
    next = (current + 1) % RAIL_TABS.length
  else if (event.key === 'ArrowLeft')
    next = (current - 1 + RAIL_TABS.length) % RAIL_TABS.length
  else if (event.key === 'Home')
    next = 0
  else if (event.key === 'End')
    next = RAIL_TABS.length - 1
  else
    return
  event.preventDefault()
  event.stopPropagation()
  const target = RAIL_TABS[next]
  if (target)
    selectTab(target.id, true)
}
/* #endregion */

/* #region 两个 tab 的数据（懒加载，每个来源只请求一次） */
const itemsByTab = reactive<Record<RailTab, ContinueWatchingItem[]>>({
  continue: [],
  watchLater: [],
})
const loadedByTab = reactive<Record<RailTab, boolean>>({
  continue: false,
  watchLater: false,
})
/** 同一来源的并发请求去重（快速来回切 tab 时不重复打接口） */
const pendingLoads = new Map<RailTab, Promise<void>>()

function ensureLoaded(id: RailTab): Promise<void> {
  if (loadedByTab[id])
    return Promise.resolve()
  const running = pendingLoads.get(id)
  if (running)
    return running
  const task = (async () => {
    try {
      itemsByTab[id] = id === 'continue'
        ? await fetchContinueWatching()
        : await fetchWatchLaterRail()
    }
    catch {
      // 数据层自己已经兜底成空数组，这里只是防御性兜底
      itemsByTab[id] = []
    }
    finally {
      loadedByTab[id] = true
      pendingLoads.delete(id)
      if (tab.value === id)
        void nextTick(updateArrows)
    }
  })()
  pendingLoads.set(id, task)
  return task
}

const activeItems = computed<ContinueWatchingItem[]>(() => itemsByTab[tab.value])
const activeLoaded = computed<boolean>(() => loadedByTab[tab.value])

watch(tab, (next) => {
  void ensureLoaded(next)
})
/* #endregion */

/* #region 滚动收起 / 悬浮浮层状态机 */
const sectionRef = ref<HTMLElement | null>(null)
const hovered = ref<boolean>(false)
const focusWithin = ref<boolean>(false)
const floating = ref<boolean>(false)

/** 紧凑条定位变量：sticky top（页面 tab 行高度 + 间距）与浮层几何 */
const floatVars = ref<Record<string, string>>({})
const sectionStyle = computed<Record<string, string>>(() => ({
  '--cw-sticky-top': `${Math.round(props.headerHeight) + 8}px`,
  ...floatVars.value,
}))

const scrollCollapsed = computed<boolean>(() => props.pageScrollTop > SCROLL_COLLAPSE_THRESHOLD)
/** 是否紧凑：手动收起 OR 滚动收起 */
const compact = computed<boolean>(() => manualCollapsed.value || scrollCollapsed.value)
/** 只有「滚动导致的收起」才允许悬浮展开；手动收起要用户自己点「展开」 */
const canFloat = computed<boolean>(() => scrollCollapsed.value && !manualCollapsed.value)
/** 卡片区当前是否可见（常驻展开，或紧凑条上的浮层展开） */
const expanded = computed<boolean>(() => !compact.value || (canFloat.value && floating.value))

let closeTimer: number | null = null

function cancelClose(): void {
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
}

function updateFloatPosition(): void {
  const el = sectionRef.value
  if (!el)
    return
  const rect = el.getBoundingClientRect()
  floatVars.value = {
    '--cw-float-left': `${Math.round(rect.left)}px`,
    '--cw-float-top': `${Math.round(rect.bottom)}px`,
    '--cw-float-width': `${Math.round(rect.width)}px`,
  }
}

function openFloat(): void {
  if (!canFloat.value)
    return
  cancelClose()
  if (floating.value) {
    updateFloatPosition()
    return
  }
  // 先量紧凑条的几何再切换成浮层：浮层是 fixed，不会回流影响下方内容
  updateFloatPosition()
  floating.value = true
}

function closeFloatNow(): void {
  cancelClose()
  floating.value = false
}

function scheduleClose(): void {
  cancelClose()
  closeTimer = window.setTimeout(() => {
    closeTimer = null
    if (hovered.value || focusWithin.value)
      return
    floating.value = false
  }, FLOAT_CLOSE_DELAY)
}

function onPointerEnter(): void {
  hovered.value = true
  openFloat()
}

function onPointerLeave(): void {
  hovered.value = false
  scheduleClose()
}

function onFocusIn(): void {
  focusWithin.value = true
  openFloat()
}

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget
  if (next instanceof Node && sectionRef.value?.contains(next))
    return
  focusWithin.value = false
  scheduleClose()
}

function handleScrollTopChange(): void {
  if (!scrollCollapsed.value) {
    // 回到顶部：自动恢复常驻展开，并清掉浮层状态
    cancelClose()
    floating.value = false
    return
  }
  // 带 sticky 的紧凑条在滚动时可能被容器底部顶走，浮层要跟着重新贴住
  if (floating.value)
    updateFloatPosition()
}

function handleCanFloatChange(value: boolean): void {
  if (!value) {
    closeFloatNow()
    return
  }
  if (hovered.value || focusWithin.value)
    openFloat()
}

watch(() => props.pageScrollTop, handleScrollTopChange)
watch(canFloat, handleCanFloatChange)

watch(manualCollapsed, (value) => {
  if (value)
    closeFloatNow()
})
/* #endregion */

/* #region 横向滚动 / 箭头 / 键盘 */
const canLeft = ref(false)
const canRight = ref(false)
let resizeObserver: ResizeObserver | null = null

function updateArrows(): void {
  const el = viewportRef.value
  if (!el)
    return
  canLeft.value = el.scrollLeft > 8
  canRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 8
}

function scrollByPage(direction: 1 | -1): void {
  const el = viewportRef.value
  if (!el)
    return
  const amount = Math.max(240, Math.round(el.clientWidth * 0.8))
  el.scrollBy({
    left: amount * direction,
    behavior: prefersReducedMotion()
      ? 'auto'
      : 'smooth',
  })
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 竖向滚轮转横向（触控板横向手势保持原样） */
function onWheel(event: WheelEvent): void {
  const el = viewportRef.value
  if (!el)
    return
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY))
    return
  if (el.scrollWidth <= el.clientWidth)
    return
  event.preventDefault()
  el.scrollLeft += event.deltaY
}

/** 轨道内 ←/→ 翻页（chip tabs 的 ←/→ 是另一套，见 onTablistKeydown） */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')
    return
  event.preventDefault()
  scrollByPage(event.key === 'ArrowRight'
    ? 1
    : -1)
}

function observeViewport(): void {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (typeof ResizeObserver === 'undefined')
    return
  const el = viewportRef.value
  if (!el)
    return
  resizeObserver = new ResizeObserver(() => updateArrows())
  resizeObserver.observe(el)
}

function handleResize(): void {
  if (floating.value)
    updateFloatPosition()
  updateArrows()
}

onMounted(() => {
  void ensureLoaded(tab.value)
  window.addEventListener('resize', handleResize)
  void nextTick(() => {
    observeViewport()
    updateArrows()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  cancelClose()
  resizeObserver?.disconnect()
  resizeObserver = null
})

watch(() => activeItems.value.length, () => {
  void nextTick(() => {
    observeViewport()
    updateArrows()
  })
})
/* #endregion */

/* #region 卡片渲染 */
/** 封面归一化：数据层已经归一化过一次，这里再调一次是幂等的（防御旧数据） */
function coverOf(item: ContinueWatchingItem): string {
  return resolveRailCoverUrl(item.cover)
}

/** 有没有可展示的进度：ratio 为 0（没看过 / 已看完 / 没有时长）时不显示进度条与文案 */
function showProgress(item: ContinueWatchingItem): boolean {
  return item.duration > 0 && item.ratio > 0
}

function progressText(item: ContinueWatchingItem): string {
  return t.value.continueProgress.replace('{time}', formatRailTime(item.progress))
}

function barWidth(item: ContinueWatchingItem): string {
  return `${Math.round(Math.min(1, Math.max(0, item.ratio)) * 100)}%`
}
/* #endregion */
</script>

<template>
  <section
    ref="sectionRef"
    class="cw"
    :class="{ 'is-compact': compact, 'is-floating': floating, 'is-manual': manualCollapsed }"
    :style="sectionStyle"
    role="region"
    :aria-label="t.railAria"
    :aria-expanded="expanded ? 'true' : 'false'"
    @mouseenter="onPointerEnter"
    @mouseleave="onPointerLeave"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <header class="cw__head">
      <div class="cw__heading">
        <h2 class="cw__title">
          {{ t.railTitle }}
        </h2>
        <span class="cw__hint">{{ t[activeMeta.hintKey] }}</span>
      </div>

      <div
        class="cw__chips"
        role="tablist"
        :aria-label="t.railTabsAria"
        @keydown="onTablistKeydown"
      >
        <button
          v-for="(def, index) in RAIL_TABS"
          :id="`cw-tab-${def.id}`"
          :key="def.id"
          :ref="el => setChipRef(el, index)"
          type="button"
          role="tab"
          class="cw__chip"
          :class="{ 'is-active': tab === def.id }"
          :aria-selected="tab === def.id ? 'true' : 'false'"
          :aria-controls="PANEL_ID"
          :tabindex="tab === def.id ? 0 : -1"
          @click="selectTab(def.id)"
        >
          {{ t[def.labelKey] }}
        </button>
      </div>

      <div class="cw__ops">
        <a
          class="cw__all"
          :href="activeMeta.listUrl"
          target="_blank"
          rel="noopener"
        >
          {{ t[activeMeta.listLabelKey] }}
          <span class="i-tabler:arrow-narrow-right" aria-hidden="true" />
        </a>
        <button
          type="button"
          class="cw__toggle"
          :aria-expanded="expanded ? 'true' : 'false'"
          :aria-label="manualCollapsed ? t.continueShow : t.continueHide"
          @click="toggleManualCollapse"
        >
          {{ manualCollapsed ? t.continueShow : t.continueHide }}
        </button>
      </div>
    </header>

    <div
      v-show="expanded"
      :id="PANEL_ID"
      class="cw__panel"
      role="tabpanel"
      :aria-labelledby="`cw-tab-${tab}`"
      :aria-expanded="expanded ? 'true' : 'false'"
      :aria-busy="activeLoaded ? 'false' : 'true'"
    >
      <div v-if="activeItems.length" class="cw__rail">
        <button
          v-show="canLeft"
          type="button"
          class="cw__arrow cw__arrow--left"
          :aria-label="t.continuePrev"
          @click="scrollByPage(-1)"
        >
          <span class="i-tabler:chevron-left" aria-hidden="true" />
        </button>

        <div
          ref="viewportRef"
          class="cw__viewport"
          tabindex="0"
          role="list"
          :aria-label="t[activeMeta.labelKey]"
          @scroll.passive="updateArrows"
          @wheel="onWheel"
          @keydown="onKeydown"
        >
          <a
            v-for="item in activeItems"
            :key="item.key"
            class="cw-card"
            role="listitem"
            :href="item.url"
            target="_blank"
            rel="noopener"
            :title="item.title"
          >
            <span class="cw-card__cover">
              <Picture
                :src="coverOf(item)"
                :alt="item.title"
                fallback-kind="video"
                aspect="16 / 9"
                loading="lazy"
              />
              <span v-if="showProgress(item)" class="cw-card__bar" aria-hidden="true">
                <span class="cw-card__bar-fill" :style="{ width: barWidth(item) }" />
              </span>
              <span v-if="item.duration > 0" class="cw-card__duration">{{ formatRailTime(item.duration) }}</span>
            </span>
            <span class="cw-card__title">{{ item.title }}</span>
            <span class="cw-card__meta">
              <span class="cw-card__author">{{ item.author }}</span>
              <span v-if="showProgress(item)" class="cw-card__progress">{{ progressText(item) }}</span>
            </span>
          </a>
        </div>

        <button
          v-show="canRight"
          type="button"
          class="cw__arrow cw__arrow--right"
          :aria-label="t.continueNext"
          @click="scrollByPage(1)"
        >
          <span class="i-tabler:chevron-right" aria-hidden="true" />
        </button>
      </div>

      <p v-else-if="!activeLoaded" class="cw__status">
        {{ t.loading }}
      </p>

      <div v-else class="cw__empty">
        <span class="cw__empty-text">{{ t[activeMeta.emptyTitleKey] }}</span>
        <a
          class="cw__empty-link"
          :href="activeMeta.listUrl"
          target="_blank"
          rel="noopener"
        >
          {{ t[activeMeta.emptyLinkKey] }}
          <span class="i-tabler:arrow-narrow-right" aria-hidden="true" />
        </a>
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
.cw {
  margin-bottom: 16px;
  padding: 14px 16px 16px;
  background: var(--bew-elevated);
  border-radius: var(--bew-radius);
}

.cw__head {
  display: flex;
  gap: 12px;
  align-items: center;
  margin-bottom: 12px;
}

.cw.is-compact .cw__head {
  justify-content: space-between;
  width: 100%;
  margin-bottom: 0;
}

.cw__heading {
  display: flex;
  flex: 0 1 auto;
  gap: 10px;
  align-items: baseline;
  min-width: 0;
}

.cw__title {
  flex: none;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--bew-text-1);
}

.cw__hint {
  overflow: hidden;
  font-size: 12px;
  color: var(--bew-text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cw__ops {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  margin-left: auto;
}

.cw__all,
.cw__toggle {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  padding: 4px 8px;
  font-size: 12px;
  color: var(--bew-text-2);
  text-decoration: none;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}

.cw__all:hover,
.cw__toggle:hover {
  color: var(--bew-text-1);
  background: var(--bew-fill-2);
}

.cw__all:focus-visible,
.cw__toggle:focus-visible {
  outline: 2px solid var(--bew-theme-color);
  outline-offset: 2px;
}

/* #region chip tabs */
.cw__chips {
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
  padding: 2px;
  background: var(--bew-fill-1);
  border-radius: 999px;
}

.cw__chip {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  color: var(--bew-text-2);
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 999px;
  transition:
    color var(--bew-motion-fast, 120ms) var(--bew-ease-out, ease),
    background-color var(--bew-motion-fast, 120ms) var(--bew-ease-out, ease);
}

.cw__chip:hover {
  color: var(--bew-text-1);
  background: var(--bew-fill-2);
}

.cw__chip.is-active {
  color: var(--bew-theme-color);
  background: var(--bew-theme-color-20);
}

.cw__chip:focus-visible {
  outline: 2px solid var(--bew-theme-color);
  outline-offset: 2px;
}
/* #endregion */

/* #region 紧凑条 + 悬浮浮层 */
/**
 * 紧凑条：只保留「标题 + chip tabs + 展开/收起」一行，44px 高。
 * sticky 贴在页面顶部 tab 行下方（--cw-sticky-top 由 HomePage 传入的 headerHeight 计算）。
 * 它仍然在文档流里占 44px —— 悬浮展开的浮层是 fixed，所以下方内容不会被推动。
 */
.cw.is-compact {
  position: sticky;
  top: var(--cw-sticky-top, 58px);
  z-index: 4;
  display: flex;
  align-items: center;
  height: 44px;
  padding: 0 16px;
  margin-bottom: 12px;
}

.cw.is-compact .cw__title {
  font-size: 14px;
}

.cw.is-compact .cw__hint,
.cw.is-compact .cw__all {
  display: none;
}

.cw.is-floating {
  border-radius: var(--bew-radius) var(--bew-radius) 0 0;
  box-shadow: var(--bew-shadow-2);
}

.cw.is-floating .cw__panel {
  position: fixed;
  top: var(--cw-float-top, 0);
  left: var(--cw-float-left, 0);
  z-index: 60;
  width: var(--cw-float-width, 100%);
  padding: 10px 16px 14px;
  background: var(--bew-elevated);
  border-radius: 0 0 var(--bew-radius) var(--bew-radius);
  box-shadow: var(--bew-shadow-3);
  animation: cw-float-in 160ms cubic-bezier(0.22, 0.61, 0.36, 1);
}

@keyframes cw-float-in {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }

  to {
    opacity: 1;
    transform: none;
  }
}
/* #endregion */

/* #region 空态 / 载入态 */
.cw__status,
.cw__empty-text {
  margin: 0;
  font-size: 13px;
  color: var(--bew-text-3);
}

.cw__status {
  padding: 10px 2px 6px;
}

.cw__empty {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  padding: 16px 2px 8px;
}

.cw__empty-link {
  display: inline-flex;
  gap: 2px;
  align-items: center;
  font-size: 13px;
  color: var(--bew-theme-color);
  text-decoration: none;
}

.cw__empty-link:hover {
  text-decoration: underline;
}

.cw__empty-link:focus-visible {
  outline: 2px solid var(--bew-theme-color);
  outline-offset: 2px;
  border-radius: 4px;
}
/* #endregion */

.cw__rail {
  position: relative;
}

.cw__viewport {
  display: flex;
  gap: 12px;
  padding-bottom: 2px;
  overflow-x: auto;
  overflow-y: hidden;
  scroll-behavior: smooth;
  scrollbar-width: thin;
}

.cw__viewport:focus-visible {
  outline: 2px solid var(--bew-theme-color);
  outline-offset: 2px;
  border-radius: 8px;
}

.cw__viewport::-webkit-scrollbar {
  height: 8px;
}

.cw__viewport::-webkit-scrollbar-thumb {
  background: var(--bew-fill-3);
  border-radius: 4px;
}

.cw-card {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  width: 232px;
  color: inherit;
  text-decoration: none;
}

.cw-card__cover {
  position: relative;
  display: block;
  overflow: hidden;
  background: var(--bew-skeleton);
  border-radius: 10px;
}

.cw-card__cover :deep(.bewly-picture) {
  transition: transform 0.35s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.cw-card:hover .cw-card__cover :deep(.bewly-picture) {
  transform: scale(1.04);
}

.cw-card__bar {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 3px;
  background: rgb(0 0 0 / 35%);
}

.cw-card__bar-fill {
  display: block;
  height: 100%;
  background: var(--bew-theme-color);
}

.cw-card__duration {
  position: absolute;
  right: 6px;
  bottom: 7px;
  padding: 1px 5px;
  font-size: 11px;
  color: #fff;
  background: rgb(0 0 0 / 55%);
  border-radius: 4px;
  font-variant-numeric: tabular-nums;
}

.cw-card__title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.45;
  color: var(--bew-text-1);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.cw-card__meta {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  font-size: 12px;
  color: var(--bew-text-3);
}

.cw-card__author {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cw-card__progress {
  flex: none;
  color: var(--bew-theme-color);
  font-variant-numeric: tabular-nums;
}

.cw__arrow {
  position: absolute;
  top: 50%;
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  font-size: 18px;
  color: var(--bew-text-1);
  cursor: pointer;
  background: var(--bew-elevated);
  border: 0;
  border-radius: 50%;
  box-shadow: 0 2px 8px rgb(0 0 0 / 16%);
  transform: translateY(-50%);
  opacity: 0.92;
}

.cw__arrow:hover {
  opacity: 1;
}

.cw__arrow:focus-visible {
  outline: 2px solid var(--bew-theme-color);
  outline-offset: 2px;
}

.cw__arrow--left {
  left: -10px;
}

.cw__arrow--right {
  right: -10px;
}

@media (prefers-reduced-motion: reduce) {
  .cw__viewport {
    scroll-behavior: auto;
  }

  .cw__chip,
  .cw-card__cover :deep(.bewly-picture) {
    transition: none;
  }

  .cw-card:hover .cw-card__cover :deep(.bewly-picture) {
    transform: none;
  }

  .cw.is-floating .cw__panel {
    animation: none;
  }
}
</style>
