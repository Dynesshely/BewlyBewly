<script setup lang="ts">
/**
 * 空间页（自绘）的页面壳。
 *
 * 由 mount.ts 以「自挂载覆盖层」的方式挂在原生空间页之上（原生 DOM 已被它隐藏），
 * 所以这里拿到的一切都是挂载时预取好的快照（props），不再读原生 DOM：
 *   - upInfo：/x/space/wbi/acc/info（UP 信息）；
 *   - initialVideos / initialTotal：/x/space/wbi/arc/search 第一页（默认「最新发布」）；
 *   - relationStat：/x/relation/stat（可为 null，失败时只是不显示粉丝数）。
 *
 * # 主标签（第 161 轮）
 *
 * 原生顶栏的「动态 / 合集和系列 / 收藏夹」在此前被覆盖层藏掉后就没了入口，
 * 用户反馈「对自己主页的其他功能都加回来」。现在顶部有一行主标签：
 *
 *   主页 / 动态 / 合集和系列 / 收藏夹
 *
 * 切换只改内部状态，并用 `history.replaceState` 把标签写进空间主页地址。
 * 刷新时按 URL 恢复（parseSpaceMainTab）。
 *
 * 排序 tab 切换仍然只改内部状态并让网格重拉第 1 页（原生排序本来就不进 URL）。
 */
import type { SpaceMainTabId, SpaceSortId } from './constants'
import type { ArcSearchItem, SpaceRelationStatResult, SpaceUpInfo } from './types'
import BackToTopButton from '~/components/BackToTopButton/BackToTopButton.vue'
import { useBewlyApp } from '~/composables/useAppProvider'
import { useBackToTopButton } from '~/composables/useBackToTopButton'
import { useDrawnPageKeyboardNav } from '~/composables/useDrawnPageKeyboardNav'
import { getUserID } from '~/utils/cookie'
import { numFormatter } from '~/utils/dataFormatter'
import DynamicList from './components/DynamicList.vue'
import FavFolders from './components/FavFolders.vue'
import FavlistPage from './components/FavlistPage.vue'
import SeriesList from './components/SeriesList.vue'
import SpaceProfileCard from './components/SpaceProfileCard.vue'
import SpaceTabs from './components/SpaceTabs.vue'
import SpaceVideoGrid from './components/SpaceVideoGrid.vue'
import { DEFAULT_SPACE_SORT } from './constants'
import { useSpaceI18n } from './i18n'
import { buildSpaceTabSearch, parseSpaceMainTab } from './utils'

const props = defineProps<{
  mid: number
  upInfo: SpaceUpInfo
  initialVideos: ArcSearchItem[]
  initialTotal: number
  relationStat: SpaceRelationStatResult
  /** 地址栏 ?fid=（收藏夹子页），没有则取第一个收藏夹 */
  initialFavId?: number | null
}>()
const emit = defineEmits<{ routeChange: [] }>()

const { t } = useSpaceI18n()
const { handleBackToTop } = useBewlyApp()

/** 传给卡片的 UP 最小信息（arc/search 不返回头像，用这里的兜底） */
const upBrief = computed(() => ({
  mid: props.upInfo.mid,
  name: props.upInfo.name,
  face: props.upInfo.face,
}))

const sort = ref<SpaceSortId>(DEFAULT_SPACE_SORT)
const gridRef = ref<InstanceType<typeof SpaceVideoGrid> | null>(null)

/** 主标签：初值按地址栏恢复；子路由（/favlist、/dynamic…）优先于 ?tab= */
const mainTab = ref<SpaceMainTabId>(parseSpaceMainTab())
/** 当前登录用户（判断「收藏夹」是否该出现）；空串 = 未登录 */
const selfMid = ref<string>(getUserID() || '')
const isSelf = computed(() => Boolean(selfMid.value) && String(props.mid) === selfMid.value)

/** 当前标签页内容组件（切换后用于 reload） */
const dynamicRef = ref<InstanceType<typeof DynamicList> | null>(null)
const seriesRef = ref<InstanceType<typeof SeriesList> | null>(null)
const favRef = ref<InstanceType<typeof FavFolders> | null>(null)
const favlistRef = ref<InstanceType<typeof FavlistPage> | null>(null)

/** 排序 tab 的三项（顺序与原生「最新发布 / 最多播放 / 最多收藏」一致） */
const sortOptions = computed(() => [
  { id: 'pubdate' as SpaceSortId, label: t.value.sortLatest },
  { id: 'click' as SpaceSortId, label: t.value.sortPlay },
  { id: 'stow' as SpaceSortId, label: t.value.sortFav },
])

/**
 * 「N 个视频」：优先用接口给的总投稿数（initialTotal），
 * 接口没给时退化为当前已加载条数，避免显示成 0。
 */
const totalText = computed(() => {
  const count = props.initialTotal > 0
    ? props.initialTotal
    : props.initialVideos.length
  return t.value.videoCount.replace('{count}', numFormatter(count).trim())
})

// #region 键盘导航（J / K / ↑ / ↓ / Enter / Esc / Home / End）
//
// 注册表（constants/shortcutRegistry 的 space scope）早就登记了这四个动作，
// 命令面板和 ? 帮助也把「当前页可用」标出来了。主页标签下卡片是视频卡；
// 其余标签页没有卡片网格，靠 enabled 让按键原样下传。
const pageNav = useDrawnPageKeyboardNav({
  enabled: () => mainTab.value === 'home',
})

// 卡片网格由 SpaceVideoGrid 渲染，列表刷新后高亮下标可能越界 → 收敛
watch(() => sort.value, () => pageNav.reconcile())
// #endregion

/** 切主标签：改内部状态 + 写地址栏（replaceState，不产生历史记录、不整页跳转） */
function selectMainTab(next: SpaceMainTabId) {
  if (next === mainTab.value)
    return
  // 收藏夹只有自己主页才有，别人主页上即便手改 URL 也不认
  if (next === 'fav' && !isSelf.value)
    return
  mainTab.value = next
  // 换标签等于换了一份内容，停在原滚动位置会让人以为没变化
  handleBackToTop()
  pageNav.clear()
  syncUrl()
}

/** 把当前标签写进地址栏；失败（只读历史等）不影响页面本身 */
function syncUrl() {
  try {
    const search = buildSpaceTabSearch(mainTab.value)
    const url = `/${props.mid}${search}${location.hash}`
    if (`${location.pathname}${location.search}${location.hash}` !== url) {
      history.replaceState(history.state, '', url)
      emit('routeChange')
    }
  }
  catch {
    // 地址栏不是必须的：写不进去只影响刷新后的落点
  }
}

/** 网格按新的排序重拉第一页。 */
function selectSort(next: SpaceSortId) {
  if (next === sort.value)
    return
  sort.value = next
  // 新排序是另一份列表，停在原滚动位置会让人以为内容没变
  handleBackToTop()
  // 换排序后旧高亮就不再指向「刚看的那张」了，清掉避免误导
  pageNav.clear()
}

/** 页面刷新动作（覆盖层的刷新按钮 / 键盘刷新）：刷新当前标签 */
function refreshCurrentTab() {
  if (mainTab.value === 'home')
    void gridRef.value?.reload()
  else if (mainTab.value === 'dynamic')
    void dynamicRef.value?.reload()
  else if (mainTab.value === 'lists')
    void seriesRef.value?.reload()
  else if (mainTab.value === 'favlist')
    favlistRef.value?.reload()
  else
    void favRef.value?.reload()
}

// #region 回到顶部 / 底部
//
// 空间页是无限滚动列表，滚过两屏就想回顶是高频动作；此前这一页没有回顶按钮。
const { showTop, showBottom, scrollToTop, scrollToBottom } = useBackToTopButton({ withBottom: true })
// #endregion

// #region 覆盖层「刷新」动作
//
// 投稿网格自己也注册了（useListPageActions），但切到动态 / 合集 / 收藏夹后网格已卸载，
// 它的回调会指向一个不存在的组件。这里统一把刷新路由到「当前标签」。
//
// **赋值时机很关键**：Vue 的挂载顺序是「子 setup → 子 mounted → 父 mounted」，
// 子组件（SpaceVideoGrid）会在自己的 setup 里覆盖 handlePageRefresh，
// 因此父组件必须在 onMounted 之后（以及每次切标签时）再覆盖一次，才轮到本页生效。
const { handlePageRefresh } = useBewlyApp()

function bindRefreshAction() {
  handlePageRefresh.value = () => refreshCurrentTab()
}

watch(mainTab, () => bindRefreshAction())

onBeforeUnmount(() => {
  handlePageRefresh.value = undefined
})
// #endregion

onMounted(() => {
  // 地址栏里带着非法 / 他人收藏夹的 tab 时收敛回主页，避免刷新后停在一个画不出来的标签
  if (mainTab.value === 'fav' && !isSelf.value) {
    mainTab.value = 'home'
    syncUrl()
  }
  bindRefreshAction()
})

defineExpose({ refreshCurrentTab })
</script>

<template>
  <div class="space-drawn-page" :data-bewly-space-drawn="mid" :data-space-main-tab="mainTab">
    <SpaceProfileCard :up-info="upInfo" :relation-stat="relationStat" />

    <SpaceTabs :active="mainTab" :show-favorites="isSelf" @select="selectMainTab" />

    <!-- 主页：投稿网格 + 三个排序 tab（原有内容，原样保留） -->
    <template v-if="mainTab === 'home'">
      <div class="space-sort" role="tablist" :aria-label="t.sortAria">
        <button
          v-for="option in sortOptions"
          :key="option.id"
          class="space-sort__tab"
          :class="{ 'is-active': option.id === sort }"
          type="button"
          role="tab"
          :aria-selected="option.id === sort"
          @click="selectSort(option.id)"
        >
          {{ option.label }}
        </button>
        <span class="space-sort__count">{{ totalText }}</span>
      </div>

      <SpaceVideoGrid
        ref="gridRef"
        :mid="mid"
        :sort="sort"
        :initial="initialVideos"
        :initial-total="initialTotal"
        :up="upBrief"
      />
    </template>

    <DynamicList v-else-if="mainTab === 'dynamic'" ref="dynamicRef" :mid="mid" />
    <SeriesList v-else-if="mainTab === 'lists'" ref="seriesRef" :mid="mid" />
    <FavFolders v-else-if="mainTab === 'fav'" ref="favRef" :mid="mid" />
    <FavlistPage
      v-else-if="mainTab === 'favlist'"
      ref="favlistRef"
      :mid="mid"
      :initial-fid="initialFavId"
      @route-change="emit('routeChange')"
    />

    <BackToTopButton
      :show-top="showTop"
      :show-bottom="showBottom"
      @top="scrollToTop"
      @bottom="scrollToBottom"
    />
  </div>
</template>
