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
import { numFormatter } from '~/utils/dataFormatter'
import { DEFAULT_FAV_ORDER } from '../constants'
import { fetchFavResources, fetchSpaceFavFolders } from '../fetcher'
import { useSpaceI18n } from '../i18n'
import { toFavFolderCard, toFavVideoCard } from '../utils'

const props = defineProps<{
  mid: number
  /** 地址栏里的 fid（`?fid=`），没有就取第一个收藏夹 */
  initialFid?: number | null
}>()

const { t } = useSpaceI18n()

const folders = ref<FavFolderCard[]>([])
const activeFid = ref<number | null>(props.initialFid ?? null)
const items = ref<ReturnType<typeof toFavVideoCard>[]>([])
const page = ref(1)
const hasMore = ref(true)
const total = ref(0)
const order = ref<FavOrderId>(DEFAULT_FAV_ORDER)
const keyword = ref('')
const isLoading = ref(false)
const isLoadingFolders = ref(true)
const errorMessage = ref('')
const foldersError = ref('')
const favInfo = ref<{ title?: string, cover?: string, media_count?: number, attr?: number } | null>(null)

const visibleItems = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw)
    return items.value
  return items.value.filter(card => (card.title || '').toLowerCase().includes(kw))
})

const activeFolder = computed(() => folders.value.find(f => f.id === activeFid.value) ?? null)
const totalText = computed(() => t.value.favItemCount.replace('{count}', numFormatter(total.value || items.value.length).trim()))

const orderOptions = computed(() => [
  { id: 'mtime' as FavOrderId, label: t.value.favOrderRecent },
  { id: 'view' as FavOrderId, label: t.value.favOrderPlay },
  { id: 'pubtime' as FavOrderId, label: t.value.favOrderPub },
])

async function loadFolders() {
  isLoadingFolders.value = true
  foldersError.value = ''
  try {
    const list = await fetchSpaceFavFolders(props.mid)
    folders.value = list
      .map(item => toFavFolderCard(item, props.mid))
      .filter((card): card is FavFolderCard => card !== null)
    if (!activeFid.value && folders.value.length)
      activeFid.value = folders.value[0].id
  }
  catch (error) {
    foldersError.value = error instanceof Error
      ? error.message
      : String(error)
  }
  finally {
    isLoadingFolders.value = false
  }
}

async function loadPage(next: number, reset = false) {
  if (!activeFid.value || isLoading.value)
    return
  isLoading.value = true
  if (reset)
    errorMessage.value = ''
  try {
    const result = await fetchFavResources(activeFid.value, next, order.value)
    const mapped = result.items
      .filter(item => item.type === 2 || item.bvid)
      .map(toFavVideoCard)
    items.value = reset
      ? mapped
      : [
          ...items.value,
          ...mapped.filter(next => !items.value.some(prev => prev.bvid && prev.bvid === next.bvid)),
        ]
    page.value = next
    hasMore.value = result.hasMore
    total.value = result.total
    if (result.info)
      favInfo.value = result.info
  }
  catch (error) {
    errorMessage.value = error instanceof Error
      ? error.message
      : String(error)
  }
  finally {
    isLoading.value = false
  }
}

function selectFolder(id: number) {
  if (id === activeFid.value)
    return
  activeFid.value = id
  page.value = 1
  hasMore.value = true
  favInfo.value = null
  keyword.value = ''
  void loadPage(1, true)
  try {
    const url = new URL(location.href)
    url.searchParams.set('fid', String(id))
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }
  catch {}
}

function selectOrder(next: FavOrderId) {
  if (next === order.value)
    return
  order.value = next
  page.value = 1
  hasMore.value = true
  void loadPage(1, true)
}

function loadMore() {
  if (!hasMore.value || isLoading.value)
    return
  void loadPage(page.value + 1)
}

function retry() {
  errorMessage.value = ''
  void loadPage(1, true)
}

defineExpose({
  reload: () => loadPage(1, true),
})

onMounted(async () => {
  await loadFolders()
  if (activeFid.value)
    void loadPage(1, true)
  window.addEventListener('scroll', onWindowScroll, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onWindowScroll, true)
})

/** 兜底翻页：滚动容器可能不是 window（覆盖层 shell），两条路都监听 */
function onWindowScroll(): void {
  if (!hasMore.value || isLoading.value || errorMessage.value)
    return
  const doc = document.documentElement
  if (doc.scrollHeight - doc.scrollTop - doc.clientHeight < 600)
    loadMore()
}
</script>

<template>
  <div class="space-fav">
    <aside class="space-fav__aside">
      <h2 class="space-fav__aside-title">
        {{ t.favMineTitle }}
      </h2>
      <div v-if="isLoadingFolders" class="space-fav__aside-loading">
        <SkeletonBlock v-for="i in 4" :key="i" height="32px" />
      </div>
      <p v-else-if="foldersError" class="space-fav__aside-error">
        {{ foldersError }}
      </p>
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
              <span v-if="folder.isPrivate" class="space-fav__lock">私密</span>
              {{ folder.count }}
            </span>
          </button>
        </li>
      </ul>
      <a
        class="space-fav__native"
        :href="`https://space.bilibili.com/${props.mid}/favlist`"
        target="_blank"
        rel="noopener noreferrer"
      >
        {{ t.favOpenNative }}
      </a>
    </aside>

    <section class="space-fav__main">
      <header class="space-fav__head">
        <div class="space-fav__cover">
          <img v-if="favInfo?.cover" :src="favInfo.cover" alt="" referrerpolicy="no-referrer">
        </div>
        <div class="space-fav__head-text">
          <h1 class="space-fav__title">
            {{ activeFolder?.title || favInfo?.title || t.favLoading }}
          </h1>
          <p class="space-fav__sub">
            <span v-if="activeFolder?.isPrivate" class="space-fav__lock">私密</span>
            <span>{{ totalText }}</span>
          </p>
        </div>
      </header>

      <div class="space-fav__toolbar">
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

      <div v-if="isLoading && !items.length" class="space-fav__grid">
        <VideoCardSkeleton v-for="i in 12" :key="i" />
      </div>

      <ErrorState
        v-else-if="errorMessage && !items.length"
        :title="t.favErrorTitle"
        :message="errorMessage"
        :retry-text="t.favRetry"
        @retry="retry"
      />

      <EmptyState
        v-else-if="!visibleItems.length"
        :title="keyword ? t.favNoMatch : t.favEmptyTitle"
        :description="keyword ? '' : t.favEmptyDescription"
      />

      <template v-else>
        <div class="space-fav__grid">
          <VideoCard v-for="card in visibleItems" :key="card.bvid || card.id" :video="card" />
        </div>
        <div class="space-fav__more">
          <button v-if="hasMore" type="button" class="space-fav__more-btn" :disabled="isLoading" @click="loadMore">
            {{ isLoading ? t.favLoadingMore : t.favLoadMore }}
          </button>
          <span v-else class="space-fav__end">{{ t.favNoMore }}</span>
        </div>
      </template>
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
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.space-fav__orders {
  display: flex;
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

@media (max-width: 1100px) {
  .space-fav {
    grid-template-columns: minmax(0, 1fr);
  }

  .space-fav__aside {
    position: static;
  }
}
</style>
