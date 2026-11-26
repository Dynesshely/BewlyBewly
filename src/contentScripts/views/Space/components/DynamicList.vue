<script setup lang="ts">
/**
 * 空间页「动态」标签（第 161 轮）。
 *
 * 数据：`GET /x/polymer/web-dynamic/v1/feed/space?host_mid&offset&features=itemOpusStyle`，
 * 走 `fetchSpaceDynamics`（fetcher.ts），游标分页。
 *
 * 渲染：条目 → `views/Dynamic` 的渲染模型（`toDynamicItems`）。那边已经把 8 种
 * `module_dynamic` 形态（视频 / 图文 / 纯文字 / 专栏 / 转发 / 通用卡）归一化过，
 * 这里只负责画一张更紧凑的卡片，不重复造一遍解析逻辑。
 *
 * 图片：最多 9 张，点击用 `openImageViewer` 打开现有图片查看器
 * （查看器样式由 styles/space-drawn.scss 补一份 —— 原样式只在视频页注入）。
 */
import type { DynamicItem, DynamicPicture } from '../../Dynamic/types'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import SkeletonBlock from '~/components/Feedback/SkeletonBlock.vue'
import { settings } from '~/logic'
import { numFormatter } from '~/utils/dataFormatter'
import { resolveModuleLocale } from '~/utils/moduleI18n'
import { openImageViewer } from '../../../videoPage/imageViewer'
import { toDynamicItems } from '../../Dynamic/utils'
import { fetchSpaceDynamics } from '../fetcher'
import { useSpaceI18n } from '../i18n'
import { normalizeUrl } from '../utils'

const props = defineProps<{ mid: number }>()

const { t } = useSpaceI18n()

/** 最多展示 9 张图（与原生九宫格上限一致） */
const MAX_PICTURES = 9

const items = ref<DynamicItem[]>([])
const offset = ref<string | undefined>(undefined)
const hasMore = ref<boolean>(true)
const isLoading = ref<boolean>(false)
const errorMessage = ref<string>('')
/** 首屏是否已经拉过一次（区分「加载中」与「空态」） */
const loaded = ref<boolean>(false)

const locale = computed(() => resolveModuleLocale(settings.value.language))
const nativeUrl = computed(() => `https://space.bilibili.com/${props.mid}/dynamic`)

async function load(reset = false) {
  if (isLoading.value)
    return
  if (reset) {
    items.value = []
    offset.value = undefined
    hasMore.value = true
    errorMessage.value = ''
  }
  isLoading.value = true
  try {
    const page = await fetchSpaceDynamics(props.mid, offset.value)
    const mapped = toDynamicItems(page.items, locale.value, new Set(items.value.map(item => item.id)))
    items.value = [
      ...items.value,
      ...mapped,
    ]
    offset.value = page.offset
    hasMore.value = page.hasMore && mapped.length > 0
    errorMessage.value = ''
  }
  catch (error) {
    errorMessage.value = error instanceof Error
      ? error.message
      : String(error)
  }
  finally {
    isLoading.value = false
    loaded.value = true
  }
}

/** 卡片里要展示的图片（正文图 + 转发原动态的图，最多 9 张） */
function picturesOf(item: DynamicItem): DynamicPicture[] {
  const own = item.content?.pictures ?? []
  if (own.length)
    return own.slice(0, MAX_PICTURES)
  const quoted = item.quote?.content?.pictures ?? []
  return quoted.slice(0, MAX_PICTURES)
}

/**
 * 正文纯文本（转发理由 → 主内容正文 → 原文正文），用于两行截断展示。
 *
 * **不把视频标题混进来**：视频类动态下面还有一张视频卡，标题混进正文会让同一条
 * 动态里出现两遍同一个标题（真机第一版就是这样）。
 */
function bodyTextOf(item: DynamicItem): string {
  const sources = [
    item.paragraphs,
    item.content?.paragraphs ?? [],
    item.quote?.paragraphs ?? [],
  ]
  for (const paragraphs of sources) {
    const text = paragraphs.map(paragraph => paragraph.plain).join('').trim()
    if (text)
      return text
  }
  return ''
}

/** 视频类动态的标题（视频卡里显示） */
function videoTitleOf(item: DynamicItem): string {
  return item.content?.video?.title || item.quote?.content?.video?.title || ''
}

/**
 * 卡片顶部的那行文字：优先正文；没有正文时**有视频卡就不重复标题**
 * （视频卡自己会把标题画一遍），再退回专栏标题，保证不会渲染成一张空卡。
 */
function headlineOf(item: DynamicItem): string {
  const body = bodyTextOf(item)
  if (body)
    return body
  if (videoTitleOf(item))
    return ''
  return item.content?.title || item.quote?.content?.title || ''
}

/** 计数：0 不显示（与动态页操作栏同一约定） */
function countText(value: string): string {
  const number = Number.parseFloat(value)
  if (!value || !Number.isFinite(number) || number <= 0)
    return '0'
  return numFormatter(number).trim()
}

/** 点图片：把这一条的全部图片一次性交给查看器，支持左右切换 */
function openPictures(item: DynamicItem, index: number) {
  const pictures = picturesOf(item)
  openImageViewer({
    urls: pictures.map(picture => picture.href || picture.src),
    index,
    caption: headlineOf(item).slice(0, 300),
  })
}

onMounted(() => {
  void load()
})

defineExpose({
  reload: () => load(true),
})
</script>

<template>
  <section class="space-dyn" aria-live="polite">
    <div v-if="items.length" class="space-dyn__list">
      <article
        v-for="item in items"
        :key="item.id"
        class="space-dyn__card"
        :data-dynamic-id="item.id"
      >
        <header class="space-dyn__head">
          <a
            class="space-dyn__author"
            :href="item.authorHref || `https://space.bilibili.com/${mid}`"
            target="_blank"
            rel="noopener noreferrer"
          >{{ item.authorName }}</a>
          <span v-if="item.vipLabel" class="space-dyn__badge">{{ item.vipLabel }}</span>
          <span class="space-dyn__time">{{ item.time }}</span>
        </header>

        <a
          class="space-dyn__link"
          :href="item.href"
          target="_blank"
          rel="noopener noreferrer"
        >
          <p v-if="headlineOf(item)" class="space-dyn__text">
            {{ headlineOf(item) }}
          </p>
        </a>

        <div v-if="picturesOf(item).length" class="space-dyn__pics">
          <button
            v-for="(picture, index) in picturesOf(item)"
            :key="`${picture.src}-${index}`"
            class="space-dyn__pic"
            type="button"
            :aria-label="t.viewImage.replace('{index}', String(index + 1))"
            @click="openPictures(item, index)"
          >
            <img
              :src="normalizeUrl(picture.src)"
              :alt="t.viewImage.replace('{index}', String(index + 1))"
              loading="lazy"
              decoding="async"
              referrerpolicy="no-referrer"
            >
          </button>
        </div>

        <a
          v-if="item.content?.video"
          class="space-dyn__video"
          :href="item.content.video.href"
          target="_blank"
          rel="noopener noreferrer"
        >
          <img
            v-if="item.content.video.cover"
            :src="item.content.video.cover"
            :alt="item.content.video.title"
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
          >
          <span>{{ item.content.video.title }}</span>
        </a>

        <footer class="space-dyn__stats">
          <span class="space-dyn__stat">{{ t.forward }} {{ countText(item.stats.forward) }}</span>
          <span class="space-dyn__stat">{{ t.comment }} {{ countText(item.stats.comment) }}</span>
          <span class="space-dyn__stat">{{ t.like }} {{ countText(item.stats.like) }}</span>
          <a
            class="space-dyn__detail"
            :href="item.href"
            target="_blank"
            rel="noopener noreferrer"
          >{{ t.openDetail }}</a>
        </footer>
      </article>
    </div>

    <!-- 首屏骨架：用卡片外观，避免「一排灰条」看不出正在铺列表 -->
    <div v-else-if="isLoading && !loaded" class="space-dyn__skeletons" aria-hidden="true">
      <div v-for="index in 3" :key="index" class="space-dyn__skeleton-card">
        <SkeletonBlock :rows="1" :height="16" width="35%" />
        <SkeletonBlock :rows="2" :height="14" :gap="8" />
        <SkeletonBlock :rows="1" :height="72" width="240px" />
      </div>
    </div>

    <ErrorState
      v-else-if="errorMessage"
      :title="t.errorTitle"
      :message="errorMessage"
      :retry-label="t.retry"
      :fallback-hint="t.errorFallbackHint"
      @retry="load(true)"
    >
      <a class="space-dyn__native" :href="nativeUrl">{{ t.errorNative }}</a>
    </ErrorState>

    <EmptyState
      v-else-if="loaded"
      :title="t.dynamicEmptyTitle"
      :description="t.dynamicEmptyDescription"
    >
      <a class="space-dyn__native" :href="nativeUrl">{{ t.emptyNative }}</a>
      <button class="space-dyn__reload" type="button" @click="load(true)">
        {{ t.emptyReload }}
      </button>
    </EmptyState>

    <p v-if="items.length && errorMessage" class="space-dyn__error" role="alert">
      {{ errorMessage }}
      <button class="space-dyn__reload" type="button" @click="load(false)">
        {{ t.retry }}
      </button>
    </p>

    <p v-if="items.length && isLoading" class="space-dyn__loading" role="status">
      {{ t.loading }}
    </p>

    <button
      v-if="items.length && !isLoading && !errorMessage && hasMore"
      class="space-dyn__more"
      type="button"
      @click="load(false)"
    >
      {{ t.loadMore }}
    </button>

    <p v-if="items.length && !hasMore" class="space-dyn__end" role="status">
      {{ t.end }}
    </p>
  </section>
</template>
