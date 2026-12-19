<script setup lang="ts">
/**
 * 空间页「收藏夹」标签（第 161 轮）。
 *
 * 数据：`GET /x/v3/fav/folder/created/list?up_mid&pn&ps`（见 fetcher 的 fetchSpaceFavFolders）。
 * **只有自己主页才有意义**：他人的公开收藏夹要另走 `/x/v3/fav/folder/created/list-all`，
 * 且原生空间页在别人主页上也不给这个入口 —— 由父组件决定是否显示这个标签。
 *
 * 私密标记取 `attr` bit0（与 VideoCardQuickActions/favoriteFolders.ts 同一约定）：
 * 真机自己的「默认收藏夹」attr=1，原生页同样标成「私密视频数」。
 */
import type { FavFolderCard } from '../drawnTypes'
import EmptyState from '~/components/Feedback/EmptyState.vue'
import ErrorState from '~/components/Feedback/ErrorState.vue'
import SkeletonBlock from '~/components/Feedback/SkeletonBlock.vue'
import { buildNativePageUrl } from '~/utils/page'
import { fetchSpaceFavFolders } from '../fetcher'
import { useSpaceI18n } from '../i18n'
import { toFavFolderCard } from '../utils'

const props = defineProps<{ mid: number }>()

const { t } = useSpaceI18n()

const folders = ref<FavFolderCard[]>([])
const isLoading = ref<boolean>(false)
const loaded = ref<boolean>(false)
const errorMessage = ref<string>('')

const nativeUrl = computed(() => buildNativePageUrl(`https://space.bilibili.com/${props.mid}/favlist`))

async function load() {
  if (isLoading.value)
    return
  isLoading.value = true
  try {
    const list = await fetchSpaceFavFolders(props.mid)
    folders.value = list
      .map(item => toFavFolderCard(item, props.mid))
      .filter((card): card is FavFolderCard => card !== null)
    errorMessage.value = ''
    loaded.value = true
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
  <section class="space-fav" aria-live="polite">
    <div v-if="folders.length" class="space-fav__grid">
      <a
        v-for="folder in folders"
        :key="folder.id"
        class="space-fav__card"
        :href="folder.href"
        target="_blank"
        rel="noopener noreferrer"
        :aria-label="t.openFavFolder.replace('{title}', folder.title)"
        :data-fav-id="folder.id"
      >
        <span class="space-fav__cover">
          <img
            v-if="folder.cover"
            :src="folder.cover"
            :alt="folder.title"
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
          >
          <span v-else class="space-fav__cover-fallback" aria-hidden="true" />
        </span>
        <span class="space-fav__title" :title="folder.title">{{ folder.title }}</span>
        <span class="space-fav__meta">
          <span>{{ t.favItemCount.replace('{count}', String(folder.count)) }}</span>
          <span v-if="folder.isPrivate" class="space-fav__private">{{ t.favPrivate }}</span>
        </span>
      </a>
    </div>

    <div v-else-if="isLoading && !errorMessage" class="space-fav__skeletons" aria-hidden="true">
      <div v-for="index in 4" :key="index" class="space-fav__skeleton-card">
        <SkeletonBlock :rows="1" :height="112" />
        <SkeletonBlock :rows="1" :height="14" width="70%" />
        <SkeletonBlock :rows="1" :height="12" width="45%" />
      </div>
    </div>

    <ErrorState
      v-if="errorMessage"
      :compact="folders.length > 0"
      :title="t.errorTitle"
      :message="errorMessage"
      :retry-label="t.retry"
      :fallback-hint="t.errorFallbackHint"
      :busy="isLoading"
      :action-link="{ href: nativeUrl, label: t.errorNative }"
      @retry="load()"
    />

    <EmptyState
      v-else-if="loaded && !isLoading && !folders.length"
      :title="t.favEmptyTitle"
      :description="t.favEmptyDescription"
    >
      <a class="space-fav__native" :href="nativeUrl">{{ t.emptyNative }}</a>
      <button class="space-fav__reload" type="button" @click="load()">
        {{ t.emptyReload }}
      </button>
    </EmptyState>

    <p v-if="isLoading && folders.length && !errorMessage" class="space-fav__loading" role="status">
      {{ t.loading }}
    </p>
  </section>
</template>
