<script setup lang="ts">
import type { SeasonData, SeasonEpisode } from './types'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { fillNamed, useCommentDrawnI18n } from '../comments/i18n'
import { formatDuration, formatIndex, formatViewCount, seasonHref } from './format'

/**
 * 自绘「合集」面板（第 170 轮）。
 *
 * 与评论 / 弹幕同级：只在视频属于某个 UP 主合集（ugc_season）时由 `CommentList` 渲染。
 * 本组件**不读原生 `.video-pod`**、也不发请求：数据由 `CommentList` 通过 `loadSeason()` 取好后传入。
 *
 * # 交互口径（与 B 站原生选集一致）
 *
 * - 条目是真正的 `<a href="/video/<bvid>">`：可右键「在新标签页打开」、可被浏览器记住链接、
 *   键盘 Tab 可达、Enter 即触发（默认行为）；
 * - 点击走 `location.href`（**当前标签页**），与原生选集的行为一致；
 * - 当前视频：`aria-current="true"` + 高亮 + 挂载后自动滚到列表可视区中部。
 *
 * # 布局约束
 *
 * 面板自身 `flex: 1 1 auto` + `min-height: 0`，目录列表在 `.bsp-scroll` 里**内部滚动**，
 * 绝不把评论列撑高（评论列是定高 flex 容器，撑高会把输入框顶出视口）。
 */

const props = defineProps<{
  /** 已归一化的合集数据（挂载层保证非 null 才会渲染本组件） */
  season: SeasonData
}>()

const { t } = useCommentDrawnI18n()

/** 目录滚动容器（自动滚到当前视频用） */
const scrollRef = ref<HTMLElement | null>(null)

/** 分区内序号 + 分区之前的条目数 = 跨分区的连续序号 */
const sectionOffsets = computed(() => {
  const offsets: number[] = []
  let running = 0
  for (const section of props.season.sections) {
    offsets.push(running)
    running += section.episodes.length
  }
  return offsets
})

function episodeIndex(sectionIndex: number, itemIndex: number): string {
  return formatIndex((sectionOffsets.value[sectionIndex] ?? 0) + itemIndex + 1)
}

function durationText(episode: SeasonEpisode): string {
  return formatDuration(episode.duration)
}

function viewText(episode: SeasonEpisode): string {
  return formatViewCount(episode.view)
}

/**
 * 跳转到某一集（**当前标签页**，与 B 站原生选集一致）。
 *
 * 抽取成函数而不是内联：e2e 只需断言 `a[href]`，不必真的触发导航；
 * 点击时也复用同一份链接计算，避免「href 与跳转目标不一致」。
 */
function openEpisode(bvid: string): void {
  if (!bvid)
    return
  location.href = seasonHref(bvid)
}

/**
 * 把当前视频滚进可视区（只滚 `.bsp-scroll`，不用 `scrollIntoView`：
 * 后者会连带滚动整页，把播放器顶部顶出视口）。
 */
async function revealCurrent(): Promise<void> {
  await nextTick()
  const container = scrollRef.value
  if (!container)
    return
  const current = container.querySelector<HTMLElement>('[data-season-current]')
  if (!current)
    return
  const containerRect = container.getBoundingClientRect()
  const currentRect = current.getBoundingClientRect()
  // 居中显示：目标中心对齐容器中心
  const delta = (currentRect.top - containerRect.top)
    - (container.clientHeight - currentRect.height) / 2
  container.scrollTop = Math.max(0, container.scrollTop + delta)
}

onMounted(() => {
  void revealCurrent()
})

// 切视频后（同一组件实例复用）列表内容变了，重新滚到新的当前条目
watch(() => props.season.currentBvid, () => {
  void revealCurrent()
})

/**
 * 对外暴露「把当前视频滚进可视区」。
 *
 * 组件自己挂载时已经会自动滚一次；暴露出来是为了**可验证**：
 * e2e 可以在页面内把目录容器临时压矮（真实宽度下 5 条内容撑不满一屏，
 * 不压矮就看不出滚动是否生效），再调用一次这个方法断言目标进入可视区。
 */
defineExpose({ revealCurrent })
</script>

<template>
  <section class="bsp" data-bew-season-panel :aria-label="t.season.tab">
    <!-- 合集头：封面 + 标题 + 条数 + 播放全部 -->
    <header class="bsp-head">
      <span class="bsp-head__cover">
        <img
          v-if="season.cover"
          :src="season.cover"
          alt=""
          loading="lazy"
          decoding="async"
          data-bew-season-cover
        >
      </span>
      <div class="bsp-head__meta">
        <p class="bsp-head__title" :title="season.title">
          {{ season.title }}
        </p>
        <p class="bsp-head__count" data-bew-season-count>
          {{ fillNamed(t.season.count, { count: season.total }) }}
        </p>
      </div>
      <a
        class="bsp-head__play"
        :href="seasonHref(season.firstBvid)"
        data-bew-season-playall
        @click.prevent="openEpisode(season.firstBvid)"
      >
        {{ t.season.playAll }}
      </a>
    </header>

    <!-- 分 section 的目录：内部滚动 -->
    <div ref="scrollRef" class="bsp-scroll" data-bew-season-scroll>
      <section
        v-for="(section, sectionIndex) in season.sections"
        :key="sectionIndex"
        class="bsp-section"
        data-bew-season-section
      >
        <h3 v-if="section.title" class="bsp-section__title">
          {{ section.title }}
        </h3>
        <ul class="bsp-list">
          <li v-for="(episode, itemIndex) in section.episodes" :key="episode.bvid" class="bsp-item">
            <a
              class="bsp-card"
              :class="{ 'is-current': episode.isCurrent }"
              :href="seasonHref(episode.bvid)"
              :aria-current="episode.isCurrent ? 'true' : undefined"
              :aria-label="fillNamed(t.season.episodeAria, { title: episode.title })"
              :data-season-current="episode.isCurrent ? '1' : undefined"
              :data-season-bvid="episode.bvid"
              data-bew-season-item
              @click.prevent="openEpisode(episode.bvid)"
            >
              <span class="bsp-card__index" aria-hidden="true">{{ episodeIndex(sectionIndex, itemIndex) }}</span>
              <span class="bsp-card__cover">
                <img
                  v-if="episode.cover"
                  class="bsp-card__img"
                  :src="episode.cover"
                  alt=""
                  loading="lazy"
                  decoding="async"
                >
                <span v-if="durationText(episode)" class="bsp-card__duration" data-bew-season-duration>
                  {{ durationText(episode) }}
                </span>
              </span>
              <span class="bsp-card__info">
                <span class="bsp-card__title" :title="episode.title">{{ episode.title }}</span>
                <span class="bsp-card__meta">
                  <span v-if="viewText(episode)" class="bsp-card__view" data-bew-season-view>
                    {{ fillNamed(t.season.viewCount, { count: viewText(episode) }) }}
                  </span>
                  <span v-if="episode.isCurrent" class="bsp-card__now">{{ t.season.current }}</span>
                </span>
              </span>
            </a>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>

<style scoped>
/* ===== 合集面板（第 170 轮）=====
   全部颜色 / 圆角 / 字号走 --bew-* 令牌：暗色主题只换令牌，这里不需要任何 dark 分支。
   尺寸单位为 px 而不是 rem：评论列宽度固定、字体缩放由令牌控制，px 更可控。 */

.bsp {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  padding: 10px 12px 12px;
}

/* —— 合集头 —— */
.bsp-head {
  display: flex;
  flex: 0 0 auto;
  gap: 10px;
  align-items: center;
  padding-bottom: 10px;
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 75%, transparent);
}

.bsp-head__cover {
  flex: 0 0 auto;
  width: 88px;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--bew-fill-1);
  border-radius: var(--bew-radius-sm, 6px);
}

.bsp-head__cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.bsp-head__meta {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.bsp-head__title {
  margin: 0;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--bew-text-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bsp-head__count {
  margin: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
}

.bsp-head__play {
  flex: 0 0 auto;
  height: 28px;
  padding: 0 14px;
  font-size: 12.5px;
  line-height: 28px;
  color: var(--bew-text-on-theme, #fff) !important;
  white-space: nowrap;
  background: var(--bew-theme-color, hsl(195 100% 42%)) !important;
  border-radius: 14px;
  text-decoration: none !important;
}

.bsp-head__play:hover {
  filter: brightness(1.08);
}

/* —— 目录滚动区：撑满剩余高度，自己滚，绝不撑高评论列 —— */
.bsp-scroll {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding-top: 10px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.bsp-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bsp-section__title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--bew-text-3);
}

.bsp-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0;
  margin: 0;
  list-style: none;
}

.bsp-item {
  min-width: 0;
}

/* —— 条目：序号 / 封面 / 信息 三列 —— */
.bsp-card {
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

.bsp-card:hover {
  background: color-mix(in oklab, var(--bew-fill-1) 90%, transparent);
}

/* 当前视频：主题色淡底 + 左侧竖条（不靠颜色单独区分，另有 aria-current 与「正在播放」标签） */
.bsp-card.is-current {
  background: color-mix(in oklab, var(--bew-theme-color, hsl(195 100% 42%)) 12%, transparent);
}

.bsp-card.is-current .bsp-card__title,
.bsp-card.is-current .bsp-card__index {
  color: var(--bew-theme-color, hsl(195 100% 42%));
}

.bsp-card__index {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
  text-align: center;
}

.bsp-card__cover {
  position: relative;
  display: block;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bsp-card__img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 时长角标：压在封面右下角 */
.bsp-card__duration {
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

.bsp-card__info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

/* 标题两行截断 */
.bsp-card__title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--bew-text-1);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.bsp-card__meta {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 11.5px;
  color: var(--bew-text-3);
}

.bsp-card__view {
  font-variant-numeric: tabular-nums;
}

.bsp-card__now {
  padding: 0 5px;
  font-size: 11px;
  line-height: 15px;
  color: var(--bew-theme-color, hsl(195 100% 42%));
  background: color-mix(in oklab, var(--bew-theme-color, hsl(195 100% 42%)) 16%, transparent);
  border-radius: 3px;
}

/* 键盘可达：Tab 到条目时显示焦点环 */
.bsp-card:focus-visible,
.bsp-head__play:focus-visible {
  outline: 2px solid var(--bew-theme-color, hsl(195 100% 42%));
  outline-offset: 2px;
}
</style>
