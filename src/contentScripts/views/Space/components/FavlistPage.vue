<script setup lang="ts">
import type { FavOrderId } from '../constants'
/**
 * 收藏夹子页（第 162 轮，自绘）。
 *
 * 对应 `space.bilibili.com/<mid>/favlist?fid=<fid>`：此前这个子路由完全不接管，
 * 页面还是原生布局（用户反馈「收藏夹页面的自绘覆盖程度不足」）。
 *
 * 结构（与原生一致但自绘）：
 *   左栏：我创建的收藏夹列表（名称 + 条数 + 私密标记，当前项高亮）
 *   右侧：收藏夹头（封面 / 标题 / 私密 / 条数 / 播放量）+ 排序 tab + 关键字过滤 + 卡片网格
 *
 * 数据：`GET /x/v3/fav/resource/list?media_id&pn&ps&platform=web&order&type=0`。
 * 写操作（删除 / 移动条目）本轮不做，正文里已在 UI 上省略。
 */
import type { FavFolderCard } from '../drawnTypes'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import VideoCard from '~/components/VideoCard/VideoCard.vue'
import VideoCardSkeleton from '~/components/VideoCard/VideoCardSkeleton.vue'
import { useBewlyApp } from '~/composables/useAppProvider'
import { numFormatter } from '~/utils/dataFormatter'
import { buildNativePageUrl } from '~/utils/page'
import { DEFAULT_FAV_ORDER } from '../constants'
import { fetchFavResources, fetchSpaceFavFolders } from '../fetcher'
import { useSpaceI18n } from '../i18n'
import { normalizeUrl, toFavFolderCard, toFavVideoCard } from '../utils'

const props = defineProps<{
  mid: number
  /** 地址栏里的 fid（`?fid=`），没有就取第一个收藏夹 */
  initialFid?: number | null
}>()

const emit = defineEmits<{ routeChange: [] }>()
const { t } = useSpaceI18n()
const { scrollbarRef, handleBackToTop } = useBewlyApp()
const folders = ref<FavFolderCard[]>([])
const activeFid = ref<number | null>(props.initialFid ?? null)
const items = shallowRef<ReturnType<typeof toFavVideoCard>[]>([])
let page = 1
const hasMore = ref(false)
const loaded = ref(false)
const total = ref(0)
const order = ref<FavOrderId>(DEFAULT_FAV_ORDER)
const keyword = ref('')
const isLoading = ref(false)
const isLoadingFolders = ref(false)
const failure = ref<{ pageNumber: number, message: string }>()
const foldersError = ref('')
const favInfo = ref<{ title?: string, cover?: string, media_count?: number, attr?: number } | null>(null)
const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | undefined
let requestId = 0
let disposed = false

const visibleItems = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw)
    return items.value
  return items.value.filter(card => (card.title || '').toLowerCase().includes(kw))
})

const activeFolder = computed(() => folders.value.find(f => f.id === activeFid.value) ?? null)
const cover = computed(() => normalizeUrl(favInfo.value?.cover))
const totalText = computed(() => t.value.favItemCount.replace('{count}', numFormatter(loaded.value
  ? total.value
  : (activeFolder.value?.count ?? 0)).trim()))
const nativeUrl = computed(() => {
  const url = new URL(location.href)
  if (activeFid.value)
    url.searchParams.set('fid', String(activeFid.value))
  return buildNativePageUrl(url)
})

const orderOptions = computed(() => [
  { id: 'mtime' as FavOrderId, label: t.value.favOrderRecent },
  { id: 'view' as FavOrderId, label: t.value.favOrderPlay },
  { id: 'pubtime' as FavOrderId, label: t.value.favOrderPub },
])

async function loadFolders() {
  if (isLoadingFolders.value || disposed)
    return
  isLoadingFolders.value = true
  try {
    const list = await fetchSpaceFavFolders(props.mid)
    if (disposed)
      return
    folders.value = list
      .map(item => toFavFolderCard(item, props.mid))
      .filter((card): card is FavFolderCard => card !== null)
    foldersError.value = ''
    if (!activeFid.value && folders.value.length)
      selectFolder(folders.value[0].id)
  }
  catch (error) {
    if (!disposed) {
      foldersError.value = error instanceof Error
        ? error.message
        : String(error)
    }
  }
  finally {
    isLoadingFolders.value = false
  }
}

async function loadPage(next: number) {
  if (!activeFid.value || disposed)
    return
  const request = ++requestId
  isLoading.value = true
  try {
    const result = await fetchFavResources(activeFid.value, next, order.value)
    if (request !== requestId)
      return
    const previous = next === 1
      ? []
      : items.value
    const seen = new Set(previous.map(card => card.bvid || card.id))
    const mapped = result.items
      .filter(item => item.type === 2 || item.bvid)
      .map(toFavVideoCard)
      .filter((card) => {
        const key = card.bvid || card.id
        if (seen.has(key))
          return false
        seen.add(key)
        return true
      })
    if (next === 1 || mapped.length) {
      items.value = [
        ...previous,
        ...mapped,
      ]
    }

    page = next
    hasMore.value = result.hasMore && result.items.length > 0
    total.value = result.info?.media_count === undefined
      ? (activeFolder.value?.count ?? Math.max(result.total, items.value.length))
      : result.total
    if (next === 1 || result.info)
      favInfo.value = result.info ?? null
    failure.value = undefined
    loaded.value = true
  }
  catch (error) {
    if (request === requestId) {
      failure.value = {
        pageNumber: next,
        message: error instanceof Error
          ? error.message
          : String(error),
      }
    }
  }
  finally {
    if (request === requestId)
      isLoading.value = false
  }
}

function resetItems() {
  items.value = []
  hasMore.value = false
  loaded.value = false
  failure.value = undefined
  handleBackToTop()
  void loadPage(1)
}

function selectFolder(id: number) {
  if (id === activeFid.value)
    return
  activeFid.value = id
  favInfo.value = null
  keyword.value = ''
  resetItems()
  try {
    const url = new URL(location.href)
    url.searchParams.set('fid', String(id))
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`)
    emit('routeChange')
  }
  catch {}
}

function selectOrder(next: FavOrderId) {
  if (next === order.value)
    return
  order.value = next
  resetItems()
}

function loadMore() {
  if (!hasMore.value || isLoading.value || failure.value)
    return
  void loadPage(page + 1)
}

function retry() {
  if (failure.value && !isLoading.value)
    void loadPage(failure.value.pageNumber)
}

defineExpose({
  reload: () => {
    if (!activeFid.value || foldersError.value)
      void loadFolders()
    if (activeFid.value && !isLoading.value)
      void loadPage(1)
  },
})

onMounted(() => {
  void loadFolders()
  if (activeFid.value)
    void loadPage(1)

  if (!sentinel.value || typeof IntersectionObserver === 'undefined')
    return
  observer = new IntersectionObserver((entries) => {
    if (entries.some(entry => entry.isIntersecting))
      loadMore()
  }, { root: scrollbarRef.value as HTMLElement | null, rootMargin: '0px 0px 300px' })
  observer.observe(sentinel.value)
})

onBeforeUnmount(() => {
  disposed = true
  ++requestId
  observer?.disconnect()
})
</script>

<template>
  <div class="space-fav">
    <aside class="space-fav__aside">
      <h2 class="space-fav__aside-title">
        {{ t.favMineTitle }}
      </h2>
      <div v-if="isLoadingFolders && !foldersError && !folders.length" class="space-fav__aside-loading" aria-hidden="true">
        <SkeletonBlock v-for="i in 4" :key="i" height="32px" />
      </div>
      <ul v-else class="space-fav__folders" role="list">
        <li v-for="folder in folders" :key="folder.id">
          <button
            type="button"
            class="space-fav__folder"
            :class="{ 'is-active': folder.id === activeFid }"
            :aria-current="folder.id === activeFid ? 'true' : undefined"
            @click="selectFolder(folder.id)"
          >
            <span class="space-fav__folder-name">{{ folder.title }}</span>
            <span class="space-fav__folder-meta">
              <span v-if="folder.isPrivate" class="space-fav__lock">{{ t.favPrivate }}</span>
              {{ folder.count }}
            </span>
          </button>
        </li>
      </ul>
      <ErrorState
        v-if="foldersError"
        compact
        :title="t.favErrorTitle"
        :message="foldersError"
        :retry-label="t.favRetry"
        :busy="isLoadingFolders"
        @retry="loadFolders"
      />
      <a
        class="space-fav__native"
        :href="nativeUrl"
        target="_blank"
        rel="noopener noreferrer"
      >
        {{ t.favOpenNative }}
      </a>
    </aside>

    <section class="space-fav__main">
      <header class="space-fav__head">
        <div v-if="activeFid" class="space-fav__cover">
          <img v-if="cover" :src="cover" alt="" referrerpolicy="no-referrer">
        </div>
        <div class="space-fav__head-text">
          <h1 class="space-fav__title">
            {{ activeFolder?.title || favInfo?.title || t.favMineTitle }}
          </h1>
          <p v-if="activeFid" class="space-fav__sub">
            <span v-if="activeFolder?.isPrivate" class="space-fav__lock">{{ t.favPrivate }}</span>
            <span>{{ totalText }}</span>
          </p>
        </div>
      </header>

      <div v-if="activeFid" class="space-fav__toolbar">
        <div class="space-fav__orders" role="tablist" :aria-label="t.favOrderAria">
          <button
            v-for="option in orderOptions"
            :key="option.id"
            type="button"
            class="space-fav__order"
            :class="{ 'is-active': option.id === order }"
            role="tab"
            :aria-selected="option.id === order"
            @click="selectOrder(option.id)"
          >
            {{ option.label }}
          </button>
        </div>
        <input
          v-model="keyword"
          class="space-fav__search"
          type="search"
          :placeholder="t.favSearchPlaceholder"
          :aria-label="t.favSearchPlaceholder"
        >
      </div>

      <div v-if="(isLoading && !items.length && !failure) || (isLoadingFolders && !activeFid && !foldersError)" class="space-fav__grid" aria-hidden="true">
        <VideoCardSkeleton v-for="i in 12" :key="i" />
      </div>

      <EmptyState
        v-else-if="!visibleItems.length && !failure && (loaded || (!activeFid && !foldersError))"
        :title="keyword ? t.favNoMatch : t.favEmptyTitle"
        :description="keyword ? '' : t.favEmptyDescription"
      />

      <div v-else-if="visibleItems.length" class="space-fav__grid">
        <VideoCard v-for="card in visibleItems" :key="card.bvid || card.id" :video="card" />
      </div>

      <ErrorState
        v-if="failure"
        :compact="items.length > 0"
        :title="t.favErrorTitle"
        :message="failure.message"
        :retry-label="t.favRetry"
        :busy="isLoading"
        @retry="retry"
      />
      <div v-else-if="loaded && (hasMore || visibleItems.length)" class="space-fav__more">
        <button v-if="hasMore" type="button" class="space-fav__more-btn" :disabled="isLoading" @click="loadMore">
          {{ isLoading ? t.favLoadingMore : t.favLoadMore }}
        </button>
        <span v-else class="space-fav__end">{{ t.favNoMore }}</span>
      </div>
      <div ref="sentinel" class="space-fav__sentinel" aria-hidden="true" />
    </section>
  </div>
</template>

<style scoped>
.space-fav {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}

.space-fav__aside {
  position: sticky;
  top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  background: var(--bew-elevated);
  border: 1px solid var(--bew-border-color);
  border-radius: var(--bew-radius);
}

.space-fav__aside-title {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--bew-text-1);
}

.space-fav__folders {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0;
  margin: 0;
  list-style: none;
}

.space-fav__folder {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--bew-text-2);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 8px;
}

.space-fav__folder:hover {
  background: var(--bew-fill-1);
}

.space-fav__folder.is-active {
  color: #fff;
  background: var(--bew-theme-color, #00a1d6);
}

.space-fav__folder-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.space-fav__folder-meta {
  display: flex;
  flex: 0 0 auto;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  opacity: 0.8;
}

.space-fav__lock {
  padding: 0 4px;
  font-size: 11px;
  line-height: 16px;
  border: 1px solid currentcolor;
  border-radius: 4px;
  opacity: 0.7;
}

.space-fav__native {
  margin-top: 6px;
  font-size: 12px;
  color: var(--bew-theme-color, #00a1d6);
  text-decoration: none;
}

.space-fav__main {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.space-fav__head {
  display: flex;
  gap: 16px;
  align-items: center;
}

.space-fav__cover {
  width: 160px;
  height: 90px;
  overflow: hidden;
  background: var(--bew-fill-1);
  border-radius: 8px;
}

.space-fav__cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.space-fav__title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.space-fav__sub {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--bew-text-3);
}

.space-fav__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.space-fav__orders {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px;
  background: var(--bew-fill-1);
  border-radius: 999px;
}

.space-fav__order {
  padding: 4px 12px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 999px;
}

.space-fav__order.is-active {
  color: var(--bew-text-1);
  background: var(--bew-elevated);
  box-shadow: var(--bew-shadow-1);
}

.space-fav__search {
  width: 220px;
  max-width: 100%;
  height: 32px;
  padding: 0 12px;
  font-size: 12.5px;
  color: var(--bew-text-1);
  background: var(--bew-fill-1);
  border: 1px solid transparent;
  border-radius: 999px;
  outline: none;
}

.space-fav__search:focus {
  border-color: var(--bew-theme-color, #00a1d6);
}

.space-fav__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 18px;
}

.space-fav__more {
  display: flex;
  justify-content: center;
  padding: 8px 0 16px;
}

.space-fav__more-btn {
  padding: 8px 20px;
  font-size: 13px;
  color: var(--bew-text-1);
  cursor: pointer;
  background: var(--bew-fill-1);
  border: 0;
  border-radius: 999px;
}

.space-fav__end {
  font-size: 12.5px;
  color: var(--bew-text-3);
}

.space-fav__sentinel {
  height: 1px;
}

.space-fav__folder:focus-visible,
.space-fav__order:focus-visible,
.space-fav__native:focus-visible,
.space-fav__more-btn:focus-visible {
  outline: 2px solid var(--bew-theme-color);
  outline-offset: 2px;
}

@media (max-width: 1100px) {
  .space-fav {
    grid-template-columns: minmax(0, 1fr);
  }

  .space-fav__aside {
    position: static;
  }
}
</style>
