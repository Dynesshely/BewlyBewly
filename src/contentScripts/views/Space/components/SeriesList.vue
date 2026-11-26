<script setup lang="ts">
/**
 * 空间页「合集和系列」标签（第 161 轮）。
 *
 * 数据：`GET /x/polymer/web-space/seasons_series_list?mid&page_num=1&page_size=20`
 * → `data.items_lists.{page, seasons_list, series_list}`，两段一次拿全。
 *
 * 播放量：列表接口只给最近 6 条 archives，meta 里**没有**播放量字段，
 * 要显示合计只能逐个调详情接口求和（见 fetcher 的 fetchSeriesPlayCount）。
 * 有请求成本，所以只对「条目数 ≤ SPACE_SERIES_AGGREGATE_LIMIT」的条目自动汇总，
 * 其余显示「—」——不给一个编造的数字（取舍写进交付报告）。
 */
import type { SeriesCard } from '../drawnTypes'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import SkeletonBlock from '~/components/Feedback/SkeletonBlock.vue'
import { SPACE_SERIES_AGGREGATE_LIMIT } from '../constants'
import { fetchSeriesPlayCount, fetchSpaceSeasonsSeries } from '../fetcher'
import { useSpaceI18n } from '../i18n'
import { toSeasonCard, toSeriesCard } from '../utils'

const props = defineProps<{ mid: number }>()

const { t } = useSpaceI18n()

/**
 * 原始条目先存起来，卡片用 computed 派生。
 *
 * 播放量是异步汇总出来的（每张卡一次请求，见 aggregatePlayCounts），如果把
 * `toSeasonCard()` 的结果直接塞进 ref，playText 就固定在「还没拿到」那一刻，
 * 汇总完成后界面不会更新 —— 真机第一版就是这样全部停在「—」。
 */
const rawSeasons = ref<{ item: Parameters<typeof toSeasonCard>[0] }[]>([])
const rawSeries = ref<{ item: Parameters<typeof toSeriesCard>[0] }[]>([])
const isLoading = ref<boolean>(false)
const loaded = ref<boolean>(false)
const errorMessage = ref<string>('')
/** 已经汇总出播放量的条目（id → 数字），避免重复请求 */
const playCounts = ref<Record<string, number | null>>({})

const nativeUrl = computed(() => `https://space.bilibili.com/${props.mid}/lists`)

function playOf(kind: 'season' | 'series', id: number): number | null | undefined {
  return playCounts.value[`${kind}-${id}`]
}

const seasons = computed<SeriesCard[]>(() =>
  rawSeasons.value
    .map(entry => toSeasonCard(entry.item, props.mid, playOf('season', Number(entry.item.meta?.season_id))))
    .filter((card): card is SeriesCard => card !== null),
)

const series = computed<SeriesCard[]>(() =>
  rawSeries.value
    .map(entry => toSeriesCard(entry.item, props.mid, playOf('series', Number(entry.item.meta?.series_id))))
    .filter((card): card is SeriesCard => card !== null),
)

const isEmpty = computed(() => seasons.value.length === 0 && series.value.length === 0)

/**
 * 逐个汇总播放量。
 *
 * 串行 + 内置间隔（fetcher 里的 SPACE_SERIES_AGGREGATE_GAP）：并发打详情接口
 * 更快吃 -352，而这是卡片上的次要信息，不值得为它冒风控。
 */
async function aggregatePlayCounts(cards: SeriesCard[]) {
  for (const card of cards) {
    const key = `${card.kind}-${card.id}`
    if (playCounts.value[key] !== undefined)
      continue
    const play = await fetchSeriesPlayCount(props.mid, card.kind, card.id)
    playCounts.value = { ...playCounts.value, [key]: play }
  }
}

async function load() {
  if (isLoading.value)
    return
  isLoading.value = true
  errorMessage.value = ''
  try {
    const data = await fetchSpaceSeasonsSeries(props.mid)
    const lists = data?.items_lists
    rawSeasons.value = (lists?.seasons_list ?? []).map(item => ({ item }))
    rawSeries.value = (lists?.series_list ?? []).map(item => ({ item }))
    loaded.value = true
    const targets = [
      ...seasons.value,
      ...series.value,
    ]
      .filter(card => card.count > 0 && card.count <= SPACE_SERIES_AGGREGATE_LIMIT)
    void aggregatePlayCounts(targets)
  }
  catch (error) {
    errorMessage.value = error instanceof Error
      ? error.message
      : String(error)
    loaded.value = true
  }
  finally {
    isLoading.value = false
  }
}

onMounted(() => {
  void load()
})

defineExpose({
  reload: () => load(),
})
</script>

<template>
  <section class="space-series" aria-live="polite">
    <template v-if="!isEmpty">
      <div v-if="seasons.length" class="space-series__section">
        <h3 class="space-series__heading">
          {{ t.sectionSeasons.replace('{count}', String(seasons.length)) }}
        </h3>
        <div class="space-series__grid">
          <a
            v-for="card in seasons"
            :key="`season-${card.id}`"
            class="space-series__card"
            :href="card.href"
            target="_blank"
            rel="noopener noreferrer"
            :aria-label="t.openSeries.replace('{title}', card.title)"
            :data-series-kind="card.kind"
          >
            <span class="space-series__cover">
              <img
                v-if="card.cover"
                :src="card.cover"
                :alt="card.title"
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
              >
              <span v-else class="space-series__cover-fallback" aria-hidden="true" />
            </span>
            <span class="space-series__title" :title="card.title">{{ card.title }}</span>
            <span class="space-series__meta">
              <span>{{ t.seriesVideoCount.replace('{count}', String(card.count)) }}</span>
              <span>{{ t.playCount.replace('{count}', card.playText) }}</span>
            </span>
          </a>
        </div>
      </div>

      <div v-if="series.length" class="space-series__section">
        <h3 class="space-series__heading">
          {{ t.sectionSeries.replace('{count}', String(series.length)) }}
        </h3>
        <div class="space-series__grid">
          <a
            v-for="card in series"
            :key="`series-${card.id}`"
            class="space-series__card"
            :href="card.href"
            target="_blank"
            rel="noopener noreferrer"
            :aria-label="t.openSeries.replace('{title}', card.title)"
            :data-series-kind="card.kind"
          >
            <span class="space-series__cover">
              <img
                v-if="card.cover"
                :src="card.cover"
                :alt="card.title"
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
              >
              <span v-else class="space-series__cover-fallback" aria-hidden="true" />
            </span>
            <span class="space-series__title" :title="card.title">{{ card.title }}</span>
            <span class="space-series__meta">
              <span>{{ t.seriesVideoCount.replace('{count}', String(card.count)) }}</span>
              <span>{{ t.playCount.replace('{count}', card.playText) }}</span>
            </span>
          </a>
        </div>
      </div>
    </template>

    <div v-else-if="isLoading && !loaded" class="space-series__skeletons" aria-hidden="true">
      <div v-for="index in 3" :key="index" class="space-series__skeleton-card">
        <SkeletonBlock :rows="1" :height="112" />
        <SkeletonBlock :rows="1" :height="14" width="70%" />
        <SkeletonBlock :rows="1" :height="12" width="45%" />
      </div>
    </div>

    <ErrorState
      v-else-if="errorMessage"
      :title="t.errorTitle"
      :message="errorMessage"
      :retry-label="t.retry"
      :fallback-hint="t.errorFallbackHint"
      @retry="load()"
    >
      <a class="space-series__native" :href="nativeUrl">{{ t.errorNative }}</a>
    </ErrorState>

    <EmptyState
      v-else-if="loaded"
      :title="t.listsEmptyTitle"
      :description="t.listsEmptyDescription"
    >
      <a class="space-series__native" :href="nativeUrl">{{ t.emptyNative }}</a>
      <button class="space-series__reload" type="button" @click="load()">
        {{ t.emptyReload }}
      </button>
    </EmptyState>

    <p v-if="isLoading && !isEmpty" class="space-series__loading" role="status">
      {{ t.loading }}
    </p>
  </section>
</template>
