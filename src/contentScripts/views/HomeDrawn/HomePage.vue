/**
 * 首页（自绘）的页面壳。
 *
 * 由 mount.ts 以「自挂载覆盖层」的方式挂在旧首页之上（旧首页 DOM 已被它隐藏），
 * 拿到的一切都是挂载时预取好的快照（props），不再读原生 DOM。
 *
 * 顶部工具栏提供推荐流刷新和其它频道入口。网格与分页由 HomeFeed 负责。
 *
 * 三个「减少心智负担」优化：
 *   1. 卡片 hover 显示「稍后再看」快捷按钮 —— 由 VideoCard 自带的
 *      VideoCardQuickActions 提供（悬停操作条，含稍后再看 / 点赞 / 收藏），
 *      本页不重写一套，保证行为与其它页面一致；
 *   2. 顶部「刷新推荐」—— 第一页请求成功才替换现有卡片并回到顶部；
 *   3. 滚动位置记忆 —— 离开首页时记锚点卡片，回来时按锚点恢复（scrollMemory.ts）。
 */
<script setup lang="ts">
import type { HomeFeedItem } from './types'
import { useBewlyApp } from '~/composables/useAppProvider'
import ContinueWatching from './components/ContinueWatching.vue'
import HomeFeed from './components/HomeFeed.vue'
import { HOME_SIBLING_LINKS } from './constants'
import { useHomeDrawnI18n } from './i18n'

const props = defineProps<{
  initialItems: HomeFeedItem[]
  initialFreshIdx: number
}>()

const { t } = useHomeDrawnI18n()
const { handleBackToTop, scrollbarRef } = useBewlyApp()

const feedRef = ref<InstanceType<typeof HomeFeed> | null>(null)
const loadedCount = ref<number>(props.initialItems.length)

/**
 * 页面顶部工具栏的实际高度。
 *
 * 顶部轨道滚动收起后是 sticky 的，要贴在工具栏下方 —— 高度用 ResizeObserver 实测，
 * 不写死（工具栏有 wrap / 窄屏换行 / 字号设置等多处会影响高度）。
 */
const headerRef = ref<HTMLElement | null>(null)
const headerHeight = ref<number>(50)

let headerObserver: ResizeObserver | null = null

function updateHeaderHeight(value: number): void {
  if (Number.isFinite(value) && value > 0)
    headerHeight.value = value
}

/** 回到顶部按钮：滚过两屏才出现（与 views/Home 的阈值一致） */
const TWO_SCREENS = 2
const pageScrollTop = ref<number>(0)
const viewportHeight = ref<number>(typeof window !== 'undefined'
  ? window.innerHeight
  : 0)
const showBackToTop = computed(() => pageScrollTop.value > viewportHeight.value * TWO_SCREENS)
const compactRail = computed(() => pageScrollTop.value > 80)

let shellEl: HTMLElement | null = null
let scrollFrame = 0

function handleScroll() {
  if (scrollFrame)
    return
  scrollFrame = window.requestAnimationFrame(() => {
    scrollFrame = 0
    pageScrollTop.value = shellEl?.scrollTop ?? 0
  })
}

function updateViewportHeight() {
  viewportHeight.value = shellEl?.clientHeight || window.innerHeight || 0
}

function bindShell() {
  const next = (scrollbarRef.value as HTMLElement | null) ?? null
  if (next === shellEl)
    return
  if (shellEl)
    shellEl.removeEventListener('scroll', handleScroll)
  shellEl = next
  if (shellEl) {
    shellEl.addEventListener('scroll', handleScroll, { passive: true })
    pageScrollTop.value = shellEl.scrollTop
  }
  updateViewportHeight()
}

function scrollToTop() {
  const reducedMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (shellEl && reducedMotion)
    shellEl.scrollTop = 0
  else
    handleBackToTop(0)
  pageScrollTop.value = 0
}

function handleCount(value: number) {
  loadedCount.value = value
}

onMounted(() => {
  bindShell()
  window.addEventListener('resize', updateViewportHeight)
  // 顶部工具栏高度：sticky 紧凑条要靠它定位（初始 50px，量到后立刻修正）
  if (headerRef.value) {
    updateHeaderHeight(headerRef.value.getBoundingClientRect().height)
    if (typeof ResizeObserver !== 'undefined') {
      headerObserver = new ResizeObserver((entries) => {
        const entry = entries[0]
        if (entry)
          updateHeaderHeight(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height)
      })
      headerObserver.observe(headerRef.value, { box: 'border-box' })
    }
  }
})

watch(scrollbarRef, () => nextTick(bindShell))

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewportHeight)
  headerObserver?.disconnect()
  headerObserver = null
  if (shellEl)
    shellEl.removeEventListener('scroll', handleScroll)
  shellEl = null
  if (scrollFrame) {
    window.cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
  }
})
</script>

<template>
  <div class="home-drawn-page">
    <header ref="headerRef" class="home-drawn-header">
      <div class="home-drawn-heading">
        <span class="home-drawn-heading__icon i-tabler:compass" aria-hidden="true" />
        <h1 id="home-drawn-title" class="home-drawn-heading__title">
          {{ t.tabRecommend }}
        </h1>
        <span class="home-drawn-heading__count">{{ t.loadedCount.replace('{count}', String(loadedCount)) }}</span>
      </div>

      <div class="home-drawn-actions">
        <button
          class="home-drawn-refresh"
          type="button"
          :disabled="feedRef?.refreshing"
          :title="t.refreshHint"
          :aria-label="t.refresh"
          @click="feedRef?.reload()"
        >
          <span
            class="home-drawn-refresh__icon"
            :class="feedRef?.refreshing ? 'i-svg-spinners:ring-resize' : 'i-tabler:refresh'"
            aria-hidden="true"
          />
          <span class="home-drawn-refresh__label">{{ feedRef?.refreshing ? t.refreshing : t.refresh }}</span>
        </button>

        <nav class="home-drawn-links" :aria-label="t.linksAria">
          <a
            v-for="link in HOME_SIBLING_LINKS"
            :key="link.id"
            class="home-drawn-links__item"
            :href="link.url"
            :title="t[link.i18nKey]"
            :aria-label="t[link.i18nKey]"
          >
            <span :class="link.icon" aria-hidden="true" />
            <span class="home-drawn-links__label">{{ t[link.i18nKey] }}</span>
          </a>
        </nav>
      </div>
      <p v-if="loadedCount && feedRef?.refreshError" class="home-drawn-header__error" role="alert">
        {{ t.errorTitle }} · {{ feedRef.refreshError }}
      </p>
    </header>

    <ContinueWatching
      :scroll-collapsed="compactRail"
      :header-height="headerHeight"
    />

    <HomeFeed
      ref="feedRef"
      :initial="initialItems"
      :initial-fresh-idx="initialFreshIdx"
      @count="handleCount"
    />

    <Transition name="fade">
      <button
        v-if="showBackToTop"
        type="button"
        class="home-drawn-back-to-top"
        :aria-label="t.backToTop"
        :title="`${t.backToTop} · ${t.backToTopHint}`"
        @click="scrollToTop"
      >
        <span class="i-tabler:arrow-up" aria-hidden="true" />
      </button>
    </Transition>
  </div>
</template>
