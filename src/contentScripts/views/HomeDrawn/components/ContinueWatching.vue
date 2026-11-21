<script setup lang="ts">
/**
 * 首页「继续观看」横向条（第 146 轮）。
 *
 * 目的：减少「想接着看上次那个视频，却要先去历史页翻」的心智负担 ——
 * 首页第一屏直接给出「看到一半」的几条，点一下继续。
 *
 * 交互约定：
 * - 水平轨道：滚轮竖向滚动直接转成横向滚动（与视频页推荐轨道一致）；
 * - 键盘：轨道获得焦点后 ←/→ 按卡片宽度滚动，卡片本身是 <a>，Tab 可达；
 * - 可收起：状态写 localStorage，下次进首页保持；
 * - 数据为空（未登录 / 没有未看完的）时整块不渲染（父级 v-if）。
 */
import type { ContinueWatchingItem } from '../continueWatching'
import Picture from '~/components/Picture.vue'
import { useHomeDrawnI18n } from '../i18n'

const props = defineProps<{ items: ContinueWatchingItem[] }>()

const { t } = useHomeDrawnI18n()

const COLLAPSED_KEY = 'bewly-home-continue-collapsed'
const collapsed = ref<boolean>(readCollapsed())

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  }
  catch {
    return false
  }
}

function toggleCollapsed(): void {
  collapsed.value = !collapsed.value
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed.value ? '1' : '0')
  }
  catch {
    // localStorage 不可用时只在本次会话生效
  }
}

const viewportRef = ref<HTMLElement | null>(null)
const canLeft = ref(false)
const canRight = ref(false)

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

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')
    return
  event.preventDefault()
  scrollByPage(event.key === 'ArrowRight'
    ? 1
    : -1)
}

let resizeObserver: ResizeObserver | null = null

onMounted(() => {
  updateArrows()
  if (typeof ResizeObserver !== 'undefined' && viewportRef.value) {
    resizeObserver = new ResizeObserver(() => updateArrows())
    resizeObserver.observe(viewportRef.value)
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})

watch(() => props.items.length, () => nextTick(updateArrows))

/**
 * 封面地址归一化 + 补尺寸参数。
 *
 * 历史接口真机返回的是 **http://** 明文地址，页面是 https —— 直接用会被混合内容策略
 * 拦掉（整排封面全灰）。这里统一升到 https，并补一次 480w 的缩略图参数
 * （列表页 resolveCoverUrl 的口径一致，避开跨页模块耦合所以本地实现一份）。
 */
function coverOf(item: ContinueWatchingItem): string {
  const raw = item.cover.trim()
  if (!raw)
    return ''
  let url = raw
  if (url.startsWith('//'))
    url = `https:${url}`
  else if (url.startsWith('http://'))
    url = `https://${url.slice(7)}`
  else if (!url.startsWith('https://'))
    url = `https://i0.hdslb.com/${url.replace(/^\/+/, '')}`
  return url.includes('@')
    ? url
    : `${url}@480w_270h_1c`
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0
    ? `${h}:${mm}:${ss}`
    : `${mm}:${ss}`
}

function progressText(item: ContinueWatchingItem): string {
  return t.value.continueProgress.replace('{time}', formatTime(item.progress))
}

function barWidth(item: ContinueWatchingItem): string {
  return `${Math.round(item.ratio * 100)}%`
}
</script>

<template>
  <section v-if="items.length" class="cw" :class="{ 'is-collapsed': collapsed }">
    <header class="cw__head">
      <div class="cw__heading">
        <h2 class="cw__title">
          {{ t.continueWatching }}
        </h2>
        <span class="cw__hint">{{ t.continueWatchingHint }}</span>
      </div>
      <div class="cw__ops">
        <a
          class="cw__all"
          href="https://www.bilibili.com/account/history"
          target="_blank"
          rel="noopener"
        >
          {{ t.continueAll }}
          <span class="i-tabler:arrow-narrow-right" aria-hidden="true" />
        </a>
        <button
          type="button"
          class="cw__toggle"
          :aria-expanded="!collapsed"
          @click="toggleCollapsed"
        >
          {{ collapsed ? t.continueShow : t.continueHide }}
        </button>
      </div>
    </header>

    <div v-show="!collapsed" class="cw__rail">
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
        :aria-label="t.continueWatching"
        @scroll.passive="updateArrows"
        @wheel="onWheel"
        @keydown="onKeydown"
      >
        <a
          v-for="item in items"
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
            <span class="cw-card__bar" aria-hidden="true">
              <span class="cw-card__bar-fill" :style="{ width: barWidth(item) }" />
            </span>
            <span v-if="item.duration" class="cw-card__duration">{{ formatTime(item.duration) }}</span>
          </span>
          <span class="cw-card__title">{{ item.title }}</span>
          <span class="cw-card__meta">
            <span class="cw-card__author">{{ item.author }}</span>
            <span class="cw-card__progress">{{ progressText(item) }}</span>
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
  justify-content: space-between;
  margin-bottom: 12px;
}

.cw.is-collapsed .cw__head {
  margin-bottom: 0;
}

.cw__heading {
  display: flex;
  gap: 10px;
  align-items: baseline;
  min-width: 0;
}

.cw__title {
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

  .cw-card__cover :deep(.bewly-picture) {
    transition: none;
  }

  .cw-card:hover .cw-card__cover :deep(.bewly-picture) {
    transform: none;
  }
}
</style>
