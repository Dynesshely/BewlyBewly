/**
 * 收藏夹（API 自绘）的数据与写操作。
 *
 * # 接口（真机 2026-11-19 验证）
 *
 *   GET  /x/v3/fav/folder/created/list-all?up_mid=<mid>&web_location=333.1387   收藏夹列表（无需签名）
 *   GET  /x/v3/fav/resource/list?media_id&pn&ps&platform=web                    收藏内容（无需签名）
 *   POST /x/v3/fav/folder/add     title + privacy + csrf                        新建收藏夹
 *   POST /x/v3/fav/folder/edit    title + media_id + csrf                       重命名
 *   POST /x/v3/fav/folder/del     media_ids + csrf                              删除
 *   POST /x/v3/fav/resource/deal  rid + type + del_media_ids + csrf             取消收藏
 *
 * 真机要点：
 * - `medias` 可能是 **null**（空收藏夹），必须用 Array.isArray 兜住；
 * - `has_more` 是布尔，pn 翻页与第 1 页 0 重叠（ps=20 时 pn=1 回 19 条、pn=2 回 20 条，
 *   服务端会剔除失效 / 不可见条目，所以「条数 < ps」不能当作最后一页）；
 * - 失效视频 `attr=9`，标题就是「已失效视频」，保留卡片但不给播放地址；
 * - 新建收藏夹空标题服务端 -400，前端必须先校验非空；
 * - 删除收藏夹 `media_ids` 传单个 id 即可（真机 code 0）。
 *
 * # 搜索
 *
 * 需求要「搜索框（前端过滤已加载项）」：`GET resource/list` 本身支持 keyword，
 * 但那是**服务端**搜索（要重新请求、与「前端过滤已加载项」不同）。这里按需求做纯前端过滤，
 * `keyword` 只作用于已加载的卡片。
 */
import type { FavFolderApiItem, FavResourceApiItem } from './types'
import type { BatchOutcome } from './useBatchSelection'
import { computed, ref } from 'vue'
import { LIST_SCOPE } from './constants'
import {
  createFavFolder,
  deleteFavFolder,
  fetchFavFolders,
  fetchFavResources,
  isLoginRequiredError,
  renameFavFolder,
  toErrorMessage,
  unfavoriteResource,
} from './fetcher'
import { useBatchSelection } from './useBatchSelection'
import { favResourceToCard, isFavResourceAudio, matchesKeyword } from './utils'

export function useFavorites() {
  /** 收藏夹列表 */
  const folders = ref<FavFolderApiItem[]>([])
  /** 收藏内容（当前收藏夹） */
  const medias = ref<FavResourceApiItem[]>([])
  const selectedId = ref<number | undefined>()

  const loadingFolders = ref(false)
  const loadingPage = ref(false)
  const loading = computed(() => loadingFolders.value || loadingPage.value)
  const loadingMore = ref(false)
  const loadedFolders = ref(false)
  const loaded = ref(false)
  const folderError = ref('')
  const pageError = ref('')
  const error = computed(() => folderError.value || pageError.value)
  const needLogin = ref(false)
  const hasMore = ref(true)
  /** 收藏夹自身的封面（resource/list 的 data.info.cover；真机 info 里有 title / media_count） */
  const folderCover = ref('')
  const folderCount = ref(0)

  /** 前端过滤词（只作用于已加载项） */
  const keyword = ref('')
  /** 页面级写操作在途（收藏夹增删改） */
  const pendingAction = ref(false)

  /**
   * 批量选择（与稍后再看 / 历史共用同一套状态机）。
   *
   * 批量取消收藏逐条走 {@link unfavoriteResource}：仓库里没有「批量移动收藏夹」的现成接口，
   * 本轮也不自造新接口 —— 选择模式里只提供「取消收藏」这一个批量写操作。
   */
  const selection = useBatchSelection()
  /** 任一写操作在途（禁用按钮，防重复提交） */
  const pending = computed(() => selection.busy.value || pendingAction.value)
  /** 新建收藏夹输入框 */
  const creating = ref(false)
  const createDraft = ref('')

  /** 当前页码（从 1 开始） */
  let pn = 1
  /** 请求序号：切收藏夹时丢弃上一轮迟到响应 */
  let requestSeq = 0
  let failedPage: number | undefined

  const cards = computed(() => medias.value.map(favResourceToCard))

  const filteredCards = computed(() => {
    const word = keyword.value.trim()
    if (!word)
      return cards.value
    return cards.value.filter((card) => {
      const raw = card.raw as FavResourceApiItem | undefined
      return matchesKeyword([raw?.title, raw?.upper?.name, raw?.intro], word)
    })
  })

  const selectedFolder = computed(() =>
    folders.value.find(folder => folder.id === selectedId.value),
  )

  const selectedTitle = computed(() => selectedFolder.value?.title ?? '')
  const selectedTotal = computed(() => Number(selectedFolder.value?.media_count) || folderCount.value)

  /** 展开「新建收藏夹」输入 */
  function openCreate() {
    creating.value = true
    createDraft.value = ''
  }

  /** 收起「新建收藏夹」输入并清空草稿 */
  function closeCreate() {
    creating.value = false
    createDraft.value = ''
  }

  /** 收藏夹列表（侧栏用） */
  const folderList = computed(() => folders.value.map(folder => ({
    id: Number(folder.id) || 0,
    title: folder.title ?? '',
    count: Number(folder.media_count) || 0,
  })))

  function resetContent() {
    ++requestSeq
    loadingPage.value = false
    loadingMore.value = false
    medias.value = []
    pn = 1
    hasMore.value = true
    loaded.value = false
    pageError.value = ''
    failedPage = undefined
    folderCover.value = ''
    folderCount.value = 0
    keyword.value = ''
  }

  /** 拉收藏夹列表 */
  async function loadFolders(mid: string): Promise<boolean> {
    loadingFolders.value = true
    try {
      folders.value = await fetchFavFolders(mid)
      loadedFolders.value = true
      folderError.value = ''
      needLogin.value = false
      return true
    }
    catch (err) {
      folderError.value = toErrorMessage(err)
      needLogin.value = isLoginRequiredError(err)
      return false
    }
    finally {
      loadingFolders.value = false
    }
  }

  /** 拉一页收藏内容 */
  async function loadPage(pageNumber: number): Promise<void> {
    if (selectedId.value === undefined)
      return
    const seq = ++requestSeq
    const isFirst = pageNumber === 1
    loadingPage.value = isFirst
    loadingMore.value = !isFirst

    try {
      const page = await fetchFavResources(selectedId.value, pageNumber)
      if (seq !== requestSeq)
        return

      if (isFirst) {
        medias.value = page.items
        selection.clearSelection()
      }
      else {
        medias.value = [
          ...medias.value,
          ...page.items,
        ]
      }

      pn = pageNumber + 1
      hasMore.value = page.hasMore
      pageError.value = ''
      failedPage = undefined
      needLogin.value = false
      if (page.info) {
        folderCover.value = page.info.cover ?? ''
        folderCount.value = Number(page.info.media_count) || 0
      }
      loaded.value = true
    }
    catch (err) {
      if (seq !== requestSeq)
        return
      pageError.value = toErrorMessage(err)
      failedPage = pageNumber
      needLogin.value = isLoginRequiredError(err)
    }
    finally {
      if (seq === requestSeq) {
        loadingPage.value = false
        loadingMore.value = false
      }
    }
  }

  /** 选一个收藏夹（切换时清空内容重新拉第一页，并退出批量选择） */
  async function selectFolder(id: number) {
    if (loadingFolders.value || selectedId.value === id)
      return
    selection.exitSelectMode()
    selectedId.value = id
    resetContent()
    await loadPage(1)
  }

  /** 首次加载或刷新：仍存在的当前收藏夹优先于默认收藏夹。 */
  async function load(mid: string) {
    if (loading.value || loadingMore.value || pending.value)
      return
    if (!await loadFolders(mid))
      return
    const id = selectedFolder.value?.id ?? folders.value[0]?.id
    if (id === undefined) {
      selectedId.value = undefined
      resetContent()
      hasMore.value = false
    }
    else if (id === selectedId.value) {
      await loadPage(1)
    }
    else {
      await selectFolder(id)
    }
  }

  async function retry(mid: string) {
    if (loading.value || loadingMore.value || pending.value)
      return
    if (folderError.value)
      await load(mid)
    else if (failedPage !== undefined)
      await loadPage(failedPage)
  }

  /** 加载更多收藏内容 */
  async function loadMore() {
    if (loading.value || loadingMore.value || !hasMore.value || !loaded.value || error.value)
      return
    await loadPage(pn)
  }

  /** 是否是音频收藏（音频的 id 不是 aid，不能加稍后再看） */
  function isAudioKey(key: string): boolean {
    const card = cards.value.find(entry => entry.key === key)
    const item = card?.raw as FavResourceApiItem | undefined
    return item
      ? isFavResourceAudio(item)
      : false
  }

  /** 取消收藏单条 */
  async function unfavorite(key: string): Promise<string | null> {
    const card = cards.value.find(entry => entry.key === key)
    const item = card?.raw as FavResourceApiItem | undefined
    if (!item || selectedId.value === undefined)
      return 'missing item'
    const result = await unfavoriteResource(item, selectedId.value)
    if (!result.ok)
      return result.reason
    medias.value = medias.value.filter(entry => entry !== item)
    selection.deselect(key)
    folderCount.value = Math.max(0, folderCount.value - 1)
    const folder = selectedFolder.value
    if (folder && typeof folder.media_count === 'number')
      folder.media_count = Math.max(0, folder.media_count - 1)
    return null
  }

  /**
   * 批量取消收藏所选：逐条串行调 resource/deal，边发边更新进度。
   *
   * 失败项留在选中集合里（选择模式不退出），页面据此提示「成功 N / 失败 M」并允许重试。
   */
  async function removeSelected(): Promise<BatchOutcome> {
    const keys = [...selection.selectedKeys.value]
    if (!keys.length) {
      return {
        total: 0,
        removed: 0,
        failed: 0,
        failedKeys: [],
      }
    }
    return selection.runBatch(keys, key => unfavorite(key))
  }

  /** 新建收藏夹（成功后刷新列表并选中新夹） */
  async function createFolder(mid: string): Promise<{ ok: boolean, reason?: string }> {
    if (pending.value || loadingFolders.value)
      return { ok: false, reason: 'busy' }
    const name = createDraft.value.trim()
    if (!name)
      return { ok: false, reason: 'empty' }
    if (folders.value.some(folder => folder.title === name))
      return { ok: false, reason: 'exists' }

    pendingAction.value = true
    const beforeIds = new Set(folders.value.map(folder => folder.id))
    try {
      const result = await createFavFolder(name)
      if (!result.ok)
        return { ok: false, reason: result.reason }

      const refreshed = await loadFolders(mid)
      const created = folders.value.find(folder => !beforeIds.has(folder.id))
        ?? folders.value.find(folder => folder.title === name)
      creating.value = false
      createDraft.value = ''
      if (refreshed && created?.id !== undefined)
        await selectFolder(created.id)
      return { ok: true }
    }
    finally {
      pendingAction.value = false
    }
  }

  /** 重命名收藏夹 */
  async function renameFolder(id: number, title: string): Promise<string | null> {
    if (pending.value || loadingFolders.value)
      return 'busy'
    const name = title.trim()
    if (!name)
      return 'empty'
    if (folders.value.some(folder => folder.id !== id && folder.title === name))
      return 'exists'
    pendingAction.value = true
    try {
      const result = await renameFavFolder(id, name)
      if (!result.ok)
        return result.reason
      const folder = folders.value.find(entry => entry.id === id)
      if (folder)
        folder.title = name
      return null
    }
    finally {
      pendingAction.value = false
    }
  }

  /** 删除收藏夹（删的是当前夹时回退到第一个） */
  async function removeFolder(id: number): Promise<string | null> {
    if (pending.value || loadingFolders.value)
      return 'busy'
    pendingAction.value = true
    try {
      const result = await deleteFavFolder(id)
      if (!result.ok)
        return result.reason

      const wasSelected = selectedId.value === id
      folders.value = folders.value.filter(folder => folder.id !== id)
      if (wasSelected) {
        const next = folders.value[0]
        if (next?.id !== undefined) {
          await selectFolder(next.id)
        }
        else {
          selectedId.value = undefined
          selection.exitSelectMode()
          resetContent()
          loaded.value = true
          hasMore.value = false
          loadedFolders.value = true
        }
      }
      return null
    }
    finally {
      pendingAction.value = false
    }
  }

  /** 全部播放地址（原生收藏夹页） */
  function playAllUrl(): string {
    if (selectedId.value === undefined)
      return 'https://www.bilibili.com/account/favlist'
    return `https://www.bilibili.com/list/ml${selectedId.value}`
  }

  return {
    folders,
    folderList,
    medias,
    selectedId,
    selectedFolder,
    selectedTitle,
    selectedTotal,
    folderCover,
    cards,
    filteredCards,
    loadingFolders,
    loading,
    loadingMore,
    loadedFolders,
    loaded,
    error,
    needLogin,
    hasMore,
    keyword,
    pending,
    // 批量选择（三页同名同义，页面用 isAllSelected(keys) 判断当前过滤结果是否全选）
    selectMode: selection.selectMode,
    selectedKeys: selection.selectedKeys,
    selectedCount: selection.selectedCount,
    isAllSelected: selection.isAllSelected,
    batchBusy: selection.busy,
    batchProgress: selection.progress,
    batchResult: selection.lastOutcome,
    creating,
    createDraft,
    openCreate,
    closeCreate,
    load,
    retry,
    loadMore,
    selectFolder,
    isAudioKey,
    unfavorite,
    removeSelected,
    toggleSelectMode: selection.toggleSelectMode,
    exitSelectMode: selection.exitSelectMode,
    toggleSelect: selection.toggleSelect,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
    createFolder,
    renameFolder,
    removeFolder,
    playAllUrl,
    scope: LIST_SCOPE.favorites,
  }
}
