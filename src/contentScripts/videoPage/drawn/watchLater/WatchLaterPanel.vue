<script setup lang="ts">
import type { WatchLaterItem, WatchLaterStatus } from './types'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { fillNamed, useCommentDrawnI18n } from '../comments/i18n'
import {
  formatDuration,
  formatIndex,
  formatProgress,
  formatViews,
  progressPercent,
  watchLaterHref,
} from './format'

/**
 * 自绘「稍后再看」面板（第 172 轮）。
 *
 * 与评论 / 弹幕 / 合集同级，由 CommentList 在切到对应 tab 时挂载。
 * 本组件**不发请求**：数据、乐观更新与回滚全部由 CommentList 持有，
 * 这里只负责渲染 + 二次确认 + 把用户动作 emit 上去。
 *
 * # 交互口径
 *
 * - 条目是真正的 <a href="/video/<bvid>/">：可右键新标签打开、键盘可达；
 *   点击走 location.href（**当前标签页**），与合集面板一致；
 * - 当前视频：aria-current="true" + 主题色高亮 +「正在播放」标签；
 * - 「清空」必须二次确认（单条移除不弹确认，靠 toast + 乐观更新失败回滚）。
 *
 * # 布局约束
 *
 * 面板自身 flex: 1 1 auto + min-height: 0，列表在 .bwl-scroll 里**内部滚动**，
 * 绝不把评论列撑高（评论列是定高 flex 容器）。
 */

const props = defineProps<{
  /** 已归一化的条目（按接口顺序：add_at 倒序） */
  items: WatchLaterItem[]
  /** 接口给的总数（data.count） */
  total: number
  /** 状态机：idle / loading / ready / empty / login / error */
  status: WatchLaterStatus
  /** 失败原因（展示用） */
  reason: string
  /** 刷新中（按钮禁用 + 文案切换） */
  refreshing: boolean
}>()

const emit = defineEmits<{
  (e: 'refresh'): void
  (e: 'remove', aid: number): void
  (e: 'clear'): void
}>()

const { t } = useCommentDrawnI18n()

/** 「清空」的二次确认条是否展开 */
const confirmClear = ref(false)
/** 列表滚动容器（保留给后续「滚到当前条目」用） */
const scrollRef = ref<HTMLElement | null>(null)

/** 首次加载（还没有任何条目）才显示骨架；刷新时保留旧列表 */
const loading = computed(() => props.status === 'loading' && props.items.length === 0)
/** 未登录空态 */
const showLogin = computed(() => props.status === 'login' && props.items.length === 0)
/** 加载失败空态 */
const showError = computed(() => props.status === 'error' && props.items.length === 0)
/** 接口成功但 0 条 */
const showEmpty = computed(() => props.status === 'empty' && props.items.length === 0)

/** 失败原因兜底（空字符串时至少显示一个占位，不让冒号后空着） */
const failedReason = computed(() => props.reason || '-')

function durationText(item: WatchLaterItem): string {
  return formatDuration(item.duration)
}

function viewText(item: WatchLaterItem): string {
  return formatViews(item.views)
}

/** 进度文案走 i18n 模板：已看 x% / 已看完 */
function progressText(item: WatchLaterItem): string {
  return formatProgress(item.progress, item.duration, {
    percent: t.value.watchLater.progressPercent,
    done: t.value.watchLater.progressDone,
  })
}

/** 封面底部进度条宽度（0 = 不渲染进度条） */
function barPercent(item: WatchLaterItem): number {
  return progressPercent(item.progress, item.duration)
}

function removeLabel(item: WatchLaterItem): string {
  return fillNamed(t.value.watchLater.removeAria, { title: item.title })
}

/**
 * 跳转到某个视频（**当前标签页**，与 B 站原生行为一致）。
 *
 * 抽取成函数而不是内联：e2e 只需断言 a[href]，不必真的触发导航。
 */
function openItem(bvid: string): void {
  if (!bvid)
    return
  location.href = watchLaterHref(bvid)
}

function askClear(): void {
  confirmClear.value = true
}

function cancelClear(): void {
  confirmClear.value = false
}

function confirmClearNow(): void {
  confirmClear.value = false
  emit('clear')
}

/**
 * 把「当前视频」那条滚进可视区（第 173 轮）。
 *
 * 与合集面板同口径：只滚 `.bwl-scroll` 自身，用 `scrollIntoView` 会连带滚动整页、
 * 把播放器顶部顶出视口。居中显示，边界由浏览器夹住。
 *
 * 没有「当前视频」在列表里（普通视频页 / 未在稍后再看中）时是空操作。
 */
async function revealCurrent(): Promise<void> {
  await nextTick()
  const container = scrollRef.value
  if (!container)
    return
  const current = container.querySelector<HTMLElement>('[data-watchlater-current]')
  if (!current)
    return
  const containerRect = container.getBoundingClientRect()
  const currentRect = current.getBoundingClientRect()
  const delta = (currentRect.top - containerRect.top)
    - (container.clientHeight - currentRect.height) / 2
  container.scrollTop = Math.max(0, container.scrollTop + delta)
}

onMounted(() => {
  // 已有数据（切回来）时立刻对准；还没数据则等 items 到位后由下面的 watch 触发
  void revealCurrent()
})

/**
 * 数据到位（首次打开 / 刷新完成）或「当前视频」变化后重新对准。
 *
 * 首次打开这个 tab 时组件先挂载、数据后到，只靠 onMounted 会滚个空 —— 所以盯 items。
 */
watch(
  () => [
    props.items.length,
    props.items.findIndex(item => item.isCurrent),
  ] as const,
  ([, currentIndex]) => {
    if (currentIndex >= 0)
      void revealCurrent()
  },
)

defineExpose({
  /** 供父组件 / e2e 断言：当前列表是否处于「清空」二次确认态 */
  isConfirmingClear: () => confirmClear.value,
  askClear,
  cancelClear,
  /** 把当前视频滚进可视区（父组件切到本 tab 时调用，也供 e2e 断言） */
  revealCurrent,
})
</script>

<template>
  <section class="bwl" data-bew-watchlater-panel :aria-label="t.watchLater.title">
    <!-- 头部：标题 + 总数 + 刷新 / 清空 -->
    <header class="bwl-head">
      <div class="bwl-head__meta">
        <p class="bwl-head__title">
          {{ t.watchLater.title }}
        </p>
        <p class="bwl-head__count" data-bew-watchlater-count>
          {{ fillNamed(t.watchLater.count, { count: total }) }}
        </p>
      </div>
      <div class="bwl-head__actions">
        <button
          type="button"
          class="bwl-btn"
          :disabled="refreshing || loading"
          data-bew-watchlater-refresh
          @click="emit('refresh')"
        >
          {{ refreshing ? t.watchLater.refreshing : t.watchLater.refresh }}
        </button>
        <button
          type="button"
          class="bwl-btn is-danger"
          :disabled="!items.length || refreshing"
          data-bew-watchlater-clear
          @click="askClear"
        >
          {{ t.watchLater.clear }}
        </button>
      </div>
    </header>

    <!-- 清空：二次确认（在面板内展开，不用 window.confirm） -->
    <div v-if="confirmClear" class="bwl-confirm" role="alertdialog" :aria-label="t.watchLater.clearConfirm">
      <span class="bwl-confirm__text">{{ t.watchLater.clearConfirm }}</span>
      <button
        type="button"
        class="bwl-btn is-danger is-solid"
        data-bew-watchlater-clear-confirm
        @click="confirmClearNow"
      >
        {{ t.watchLater.clearConfirmYes }}
      </button>
      <button
        type="button"
        class="bwl-btn"
        data-bew-watchlater-clear-cancel
        @click="cancelClear"
      >
        {{ t.watchLater.clearConfirmNo }}
      </button>
    </div>

    <!-- 列表 / 骨架 / 空态：内部滚动 -->
    <div ref="scrollRef" class="bwl-scroll" data-bew-watchlater-scroll>
      <!-- 首次加载骨架 -->
      <div v-if="loading" class="bwl-skeleton" aria-hidden="true">
        <div v-for="row in 3" :key="row" class="bwl-skeleton__row">
          <span class="bwl-skeleton__cover" />
          <span class="bwl-skeleton__lines">
            <span class="bwl-skeleton__line is-title" />
            <span class="bwl-skeleton__line" />
          </span>
        </div>
      </div>

      <!-- 未登录 -->
      <div v-else-if="showLogin" class="bwl-state" data-bew-watchlater-login role="status">
        <p class="bwl-state__title">
          {{ t.watchLater.loginTitle }}
        </p>
        <p class="bwl-state__desc">
          {{ t.watchLater.loginDescription }}
        </p>
        <button type="button" class="bwl-btn" @click="emit('refresh')">
          {{ t.watchLater.retry }}
        </button>
      </div>

      <!-- 加载失败 -->
      <div v-else-if="showError" class="bwl-state" data-bew-watchlater-error role="alert">
        <p class="bwl-state__title">
          {{ t.watchLater.errorTitle }}
        </p>
        <p class="bwl-state__desc">
          {{ fillNamed(t.watchLater.errorDescription, { reason: failedReason }) }}
        </p>
        <button type="button" class="bwl-btn" @click="emit('refresh')">
          {{ t.watchLater.retry }}
        </button>
      </div>

      <!-- 空列表 -->
      <div v-else-if="showEmpty" class="bwl-state" data-bew-watchlater-empty role="status">
        <p class="bwl-state__title">
          {{ t.watchLater.emptyTitle }}
        </p>
        <p class="bwl-state__desc">
          {{ t.watchLater.emptyDescription }}
        </p>
      </div>

      <!-- 列表 -->
      <ol v-else class="bwl-list">
        <li
          v-for="(item, index) in items"
          :key="item.aid || item.bvid"
          class="bwl-item"
          :class="{ 'is-current': item.isCurrent }"
          :data-watchlater-bvid="item.bvid"
          data-bew-watchlater-item
        >
          <a
            class="bwl-card"
            :href="watchLaterHref(item.bvid)"
            :aria-current="item.isCurrent ? 'true' : undefined"
            :aria-label="fillNamed(t.watchLater.itemAria, { title: item.title })"
            :data-watchlater-current="item.isCurrent ? '1' : undefined"
            @click.prevent="openItem(item.bvid)"
          >
            <span class="bwl-card__index" aria-hidden="true">{{ formatIndex(index + 1) }}</span>
            <span class="bwl-card__cover">
              <img
                v-if="item.cover"
                class="bwl-card__img"
                :src="item.cover"
                alt=""
                loading="lazy"
                decoding="async"
              >
              <span v-if="durationText(item)" class="bwl-card__duration" data-bew-watchlater-duration>
                {{ durationText(item) }}
              </span>
              <span v-if="barPercent(item) > 0" class="bwl-card__bar" aria-hidden="true">
                <span class="bwl-card__bar-fill" :style="{ width: `${barPercent(item)}%` }" />
              </span>
            </span>
            <span class="bwl-card__info">
              <span class="bwl-card__title" :title="item.title">{{ item.title }}</span>
              <span class="bwl-card__meta">
                <span v-if="item.owner" class="bwl-card__owner" :title="item.owner">{{ item.owner }}</span>
                <span v-if="viewText(item)" class="bwl-card__view">
                  {{ fillNamed(t.watchLater.views, { count: viewText(item) }) }}
                </span>
                <span v-if="progressText(item)" class="bwl-card__progress" data-bew-watchlater-progress>
                  {{ progressText(item) }}
                </span>
                <span v-if="item.isCurrent" class="bwl-card__now">{{ t.watchLater.current }}</span>
              </span>
            </span>
          </a>
          <button
            type="button"
            class="bwl-card__remove"
            :title="removeLabel(item)"
            :aria-label="removeLabel(item)"
            data-bew-watchlater-remove
            @click="emit('remove', item.aid)"
          >
            {{ t.watchLater.remove }}
          </button>
        </li>
      </ol>
    </div>
  </section>
</template>

<style scoped>
/* ===== 稍后再看面板（第 172 轮）=====
   全部颜色 / 圆角 / 字号走 --bew-* 令牌：暗色主题只换令牌，这里不需要 dark 分支。
   尺寸用 px：评论列宽固定、字体缩放由令牌控制，px 更可控。 */

.bwl {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  padding: 10px 12px 12px;
}

/* —— 头部 —— */
.bwl-head {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  padding-bottom: 10px;
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 75%, transparent);
}

.bwl-head__meta {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.bwl-head__title {
  margin: 0;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--bew-text-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bwl-head__count {
  margin: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
}

.bwl-head__actions {
  display: flex;
  flex: 0 0 auto;
  gap: 6px;
  align-items: center;
}

/* —— 通用小按钮 —— */
.bwl-btn {
  height: 26px;
  padding: 0 12px;
  font-size: 12px;
  line-height: 26px;
  color: var(--bew-text-2) !important;
  white-space: nowrap;
  cursor: pointer;
  background: var(--bew-fill-1) !important;
  border: 0 !important;
  border-radius: 13px;
  box-shadow: none !important;
}

.bwl-btn:hover:not(:disabled) {
  color: var(--bew-text-1) !important;
  background: var(--bew-elevated) !important;
}

.bwl-btn:disabled {
  cursor: default;
  opacity: 0.5;
}

.bwl-btn.is-danger {
  color: var(--bew-error-color) !important;
}

.bwl-btn.is-danger:hover:not(:disabled) {
  background: color-mix(in oklab, var(--bew-error-color) 12%, transparent) !important;
}

/* 确认条里的「确定清空」用实心红，避免误点 */
.bwl-btn.is-solid {
  color: var(--bew-text-on-theme, #fff) !important;
  background: var(--bew-error-color) !important;
}

.bwl-btn.is-solid:hover:not(:disabled) {
  filter: brightness(1.06);
}

/* —— 清空二次确认 —— */
.bwl-confirm {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding: 8px 10px;
  margin-top: 8px;
  background: color-mix(in oklab, var(--bew-error-color) 10%, transparent);
  border-radius: var(--bew-radius-sm, 6px);
}

.bwl-confirm__text {
  flex: 1 1 160px;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--bew-text-1);
}

/* —— 列表滚动区：撑满剩余高度，自己滚，绝不撑高评论列 —— */
.bwl-scroll {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  padding-top: 10px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.bwl-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0;
  margin: 0;
  list-style: none;
}

/* 条目：卡片 + 右侧移除按钮 */
.bwl-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px;
  align-items: center;
  min-width: 0;
}

/* 卡片：序号 / 封面 / 信息 三列 */
.bwl-card {
  display: grid;
  grid-template-columns: 22px 104px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
  padding: 5px 6px;
  color: inherit !important;
  text-decoration: none !important;
  background: transparent;
  border-radius: var(--bew-radius-sm, 6px);
}

.bwl-card:hover {
  background: color-mix(in oklab, var(--bew-fill-1) 90%, transparent);
}

/* 当前视频：主题色淡底 + 标题/序号着色（另有 aria-current 与「正在播放」标签） */
.bwl-item.is-current .bwl-card {
  background: color-mix(in oklab, var(--bew-theme-color, hsl(195 100% 42%)) 12%, transparent);
}

.bwl-item.is-current .bwl-card__title,
.bwl-item.is-current .bwl-card__index {
  color: var(--bew-theme-color, hsl(195 100% 42%));
}

.bwl-card__index {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
  text-align: center;
}

.bwl-card__cover {
  position: relative;
  display: block;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bwl-card__img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 时长角标：压在封面右下角 */
.bwl-card__duration {
  position: absolute;
  right: 3px;
  bottom: 3px;
  padding: 0 4px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 15px;
  color: var(--bew-text-on-media, #fff);
  background: var(--bew-media-scrim-soft, rgb(0 0 0 / 60%));
  border-radius: 3px;
}

/* 已看进度条：贴封面底边 */
.bwl-card__bar {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  background: color-mix(in oklab, var(--bew-text-on-media, #fff) 28%, transparent);
}

.bwl-card__bar-fill {
  display: block;
  height: 100%;
  background: var(--bew-theme-color, hsl(195 100% 42%));
}

.bwl-card__info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

/* 标题两行截断 */
.bwl-card__title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--bew-text-1);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.bwl-card__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: 11.5px;
  color: var(--bew-text-3);
}

.bwl-card__owner {
  max-width: 9em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bwl-card__view,
.bwl-card__progress {
  font-variant-numeric: tabular-nums;
}

.bwl-card__now {
  padding: 0 5px;
  font-size: 11px;
  line-height: 15px;
  color: var(--bew-theme-color, hsl(195 100% 42%));
  background: color-mix(in oklab, var(--bew-theme-color, hsl(195 100% 42%)) 16%, transparent);
  border-radius: 3px;
}

/* 移除按钮：常显但低调，悬停变红 */
.bwl-card__remove {
  padding: 3px 6px;
  font-size: 11.5px;
  line-height: 1.2;
  color: var(--bew-text-3) !important;
  white-space: nowrap;
  cursor: pointer;
  background: transparent !important;
  border: 0 !important;
  border-radius: 10px;
  box-shadow: none !important;
}

.bwl-card__remove:hover {
  color: var(--bew-error-color) !important;
  background: color-mix(in oklab, var(--bew-error-color) 12%, transparent) !important;
}

/* —— 空态 / 失败态 —— */
.bwl-state {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  justify-content: center;
  padding: 28px 12px;
  text-align: center;
}

.bwl-state__title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--bew-text-2);
}

.bwl-state__desc {
  max-width: 260px;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bew-text-3);
  overflow-wrap: anywhere;
}

/* —— 首屏骨架 —— */
.bwl-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bwl-skeleton__row {
  display: grid;
  grid-template-columns: 104px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
}

.bwl-skeleton__cover {
  aspect-ratio: 16 / 9;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bwl-skeleton__lines {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bwl-skeleton__line {
  height: 12px;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bwl-skeleton__line.is-title {
  width: 60%;
}

/* —— 键盘可达：焦点环 —— */
.bwl-card:focus-visible,
.bwl-btn:focus-visible,
.bwl-card__remove:focus-visible {
  outline: 2px solid var(--bew-theme-color, hsl(195 100% 42%));
  outline-offset: 2px;
}
</style>
