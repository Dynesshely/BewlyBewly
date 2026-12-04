<script setup lang="ts">
import type { SeasonData } from '../season/types'
import type { WatchLaterData, WatchLaterStatus } from '../watchLater/types'
import type { DanmakuItem } from './danmakuList'
/**
 * 自绘评论列表容器（第 110 轮）。
 *
 * 职责：
 *   - 排序 tab（按热度 / 按时间）；
 *   - 无限滚动（IntersectionObserver：距底部 200px 自动拉下一页）；
 *   - 首屏骨架 / 空态 / 错误态（可重试） / 加载更多失败的行内重试；
 *   - 「只看 UP 主」开关（筛选只作用在已加载条目上，不发额外请求）；
 *   - 底部评论输入框（原生输入框在接管后不可用，见 CommentComposer 的说明）。
 *   - 第 163 轮：**点赞的统一状态机**（乐观更新 / 失败回滚 / 局部 toast），
 *     以及**楼中楼二级页**（state = list | subpage，push 式进出，返回恢复 scrollTop）。
 *
 * 数据全部来自 `./fetcher`，本组件**不读原生 DOM**。
 *
 * # 二级页为什么放在这里（第 163 轮）
 *
 * 原来点「共 N 条回复」是在 CommentThread 内部内联展开（expanded=true），
 * 热评动辄几百上千楼，一展开就把整个列表撑成几千像素、滚动条瞬间失真。
 * 现在改成「评论面板整体切页」：CommentList 持有 `subpage` 状态与整页渲染分支，
 * CommentThread 只负责 `emit('openReplies', item)` —— 单条评论组件保持无请求、无全局状态。
 *
 * # 第 167 轮：二级页有了自己的输入框 + 一级列表有「回复」按钮
 *
 * 第 163 轮把 `CommentComposer` 在二级页里整个 v-show 掉，理由是 `addComment` 只会发主评论。
 * 用户反馈「子评论的评论区没有评论发送区域」，本轮把这条链路补全：
 *
 *   CommentThread --emit('reply')--> CommentList 记下 replyTarget（rpid / name / root）
 *     --> CommentComposer(:reply-to) 进入回复态（占位「回复 @某某」+ 取消回复 + 左侧主题色竖线）
 *     --> addComment(aid, message, { root, parent }) --> `/x/v2/reply/add` 带上 root / parent
 *
 * 状态机（第 167 轮新增，与第 163 轮的 list | subpage 正交）：
 * ```
 *   replyTarget = null（发主评论）
 *     --点「回复」--> replyTarget = { rpid, name, root }
 *     --取消回复 / Esc / 切排序 / 切视频 / 进出二级页--> null
 *   二级页：没有显式 replyTarget 时，输入框恒处于「回复根评论」态（root = parent = 根 rpid）
 * ```
 *
 * 回复态只在**显式点过某条回复**时存在（`replyTarget !== null`）；
 * 二级页里「默认回复楼主」是这一页的基线态，不算回复态 —— 否则 Esc 永远退不出二级页。
 * 发送成功后按目标分流：二级页 → 插到列表末尾并滚到位；一级列表回复主评论 → 只把该楼 rcount +1；
 * 发主评论 → 重拉第一页（沿用旧逻辑）。
 */
import type { CommentTarget } from './fetcher'
import type { CommentItem, CommentSort } from './types'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { currentBvidFromLocation, loadSeason } from '../season/api'
import SeasonPanel from '../season/SeasonPanel.vue'
import { clearAllWatchLater, clearWatchLaterCache, deleteWatchLater, loadWatchLater, markCurrentWatchLater, removeFromWatchLaterCache } from '../watchLater/api'
import WatchLaterPanel from '../watchLater/WatchLaterPanel.vue'
import CommentComposer from './CommentComposer.vue'
import CommentThread from './CommentThread.vue'
import {
  clearDanmakuCache,
  DanmakuApiError,
  formatDanmakuSentAt,
  formatDanmakuTime,
  loadDanmaku,
  reloadDanmaku,
  seekPlayerTo,
} from './danmakuList'
import { fetchComments, fetchReplies, isCommentLoggedIn, toggleCommentLike } from './fetcher'
import { fillNamed, fillTemplate, useCommentDrawnI18n } from './i18n'
import { formatCount } from './utils'

const props = defineProps<{
  /** 视频 aid（挂载层保证非 0 才会渲染本组件） */
  aid: number
  /** 首屏预取的条目（挂载层已请求过第一页，避免重复请求） */
  initialItems?: CommentItem[]
  initialTotal?: number | null
  initialHasMore?: boolean
  /** 初始排序 */
  initialSort?: CommentSort
  /** 骨架条数 */
  skeletonCount?: number
}>()

const emit = defineEmits<{
  /** 状态变化：挂载层据此知道排序 / 是否有 UP 主评论 */
  (e: 'state', payload: { sort: CommentSort, items: CommentItem[], hasMore: boolean, loading: boolean, failed: boolean }): void
}>()

const { t } = useCommentDrawnI18n()

const sort = ref<CommentSort>(props.initialSort ?? 'hot')
const items = ref<CommentItem[]>(props.initialItems ?? [])
const total = ref<number | null>(props.initialTotal ?? null)
const hasMore = ref(props.initialHasMore ?? true)
const loading = ref(false)
const failed = ref(false)
const errorMessage = ref('')
const page = ref((props.initialItems?.length ?? 0) > 0
  ? 1
  : 0)
/** 只看 UP 主（由挂载层通过 defineExpose 设置） */
const onlyUp = ref(false)

/**
 * 主面板：「评论」还是「弹幕」（第 128 轮，第 158 轮改用自绘）。
 *
 * 第 128~147 轮是「把原生弹幕列表搬 / 盖进这个标签页」，一路踩坑（better-scroll 换父级后
 * 尺寸爆炸 → 退化成 fixed 遮盖层）。第 158 轮起彻底不碰原生 DOM：
 * 弹幕走官方 XML 接口自绘表格列表（`./danmakuList`），原生容器由
 * `videoPage.scss` 里的「压平」规则收掉高度。
 */
/**
 * 主面板四选一（第 170 轮新增 `'season'`，第 172 轮新增 `'watchLater'`）。
 *
 * `'season'` 只在**当前视频属于某个 UP 主合集**时才有对应 tab；
 * `'watchLater'` 则**恒出现**（普通视频页与 /list/watchlater/ 都有），
 * 未登录 / 接口失败时在面板里显示空态文案，而不是隐藏 tab。
 */
type MainPanel = 'comments' | 'danmaku' | 'season' | 'watchLater'
const PANEL_STORAGE_KEY = 'bewly-comment-panel'
const panel = ref<MainPanel>((() => {
  try {
    const saved = sessionStorage.getItem(PANEL_STORAGE_KEY)
    /**
     * 只恢复 `'danmaku'`，其余一律回到「评论」。
     *
     * - `'season'`：合集有无取决于当前视频，交给挂载后的 ensureSeason 决定；
     * - `'watchLater'`（第 173 轮补）：从稍后再看列表点进新视频时（B 站整页跳转，
     *   CommentList 会整个重建），恢复这个面板会让评论区**停在上一个视频的稍后再看列表**上，
     *   用户看到的正是「换了视频，评论区还是那个列表」。
     */
    return saved === 'danmaku'
      ? 'danmaku'
      : 'comments'
  }
  catch {
    return 'comments'
  }
})())
/**
 * 第 158 轮：弹幕改成**自绘列表**（数据走官方 XML 接口），不再搬 / 遮盖原生 DOM。
 *
 * 三态与评论列表一致：加载中（骨架）/ 失败（可重试）/ 空态（含「拿不到 cid」）。
 */
const danmaku = ref<DanmakuItem[]>([])
/** 加载状态：idle 未开始、loading 请求中、ready 有数据、empty 接口 0 条、error 失败 */
const danmakuStatus = ref<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle')
/** 失败原因（失败态 / 空态副文案） */
const danmakuError = ref('')
/** 拿不到 cid 是单独的空态：文案与重试提示都不一样 */
const danmakuNoCid = ref(false)
/** 视频全站弹幕数（`stat.danmaku`；拿不到为 null，工具条只显示已加载条数） */
const danmakuSiteTotal = ref<number | null>(null)
/** 搜索关键词（只过滤已加载条目，不发请求） */
const danmakuQuery = ref('')
/** 正在刷新（刷新按钮禁用 + 文案） */
const danmakuRefreshing = ref(false)

// ======================= 合集分页（第 170 轮） =======================
//
// 与评论 / 弹幕同级：当前视频属于某个 UP 主合集（ugc_season）时多出一个 tab。
// 数据 / 归一化 / 格式化全部在 ../season/ 里，本组件只负责「取一次 → 是否露 tab → 挂面板」。

/** 归一化后的合集数据；null = 没有合集 / 接口失败（此时不渲染 tab） */
const season = ref<SeasonData | null>(null)
/** 合集请求是否还在进行（期间不露 tab，避免「先出现再消失」） */
const seasonLoading = ref(false)

/** 有可用合集才渲染第三个 tab */
const hasSeason = computed(() => season.value !== null && season.value.total > 0)
/** 合集面板实例（切回该 tab 时让它把「当前视频」重新滚进可视区） */
const seasonPanelRef = ref<InstanceType<typeof SeasonPanel> | null>(null)

/**
 * 拉一次合集（按 bvid 键控，模块级缓存，同一视频只会真的请求一次）。
 *
 * 失败 / 无合集都落到 `season = null`：tab 不出现，页面与改动前完全一致。
 */
async function ensureSeason(): Promise<void> {
  if (seasonLoading.value)
    return
  const bvid = currentBvidFromLocation()
  if (!bvid) {
    season.value = null
    return
  }
  seasonLoading.value = true
  try {
    season.value = await loadSeason(bvid)
  }
  catch {
    season.value = null
  }
  finally {
    seasonLoading.value = false
    // 从「合集」切过视频 / 合集消失：面板不能停在一个已经不存在的视图上
    if (!season.value && panel.value === 'season')
      switchPanel('comments')
  }
}

// ======================= 稍后再看分页（第 172 轮） =======================
//
// 与评论 / 弹幕 / 合集同级。区别在于这个 tab **恒出现**：普通视频页与
// /list/watchlater/ 都要有；未登录 / 接口失败时面板里显示空态文案，不隐藏 tab。
// 数据 / 归一化 / 格式化全部在 ../watchLater/，本组件负责「懒加载一次 → 乐观更新 → 失败回滚」。

/** 归一化后的列表；null = 还没加载过 / 首次加载失败 */
const watchLater = ref<WatchLaterData | null>(null)
/** 状态机：idle 未开始、loading 请求中、ready 有数据、empty 0 条、login 未登录、error 失败 */
const watchLaterStatus = ref<WatchLaterStatus>('idle')
/** 失败原因（error / login 空态副文案） */
const watchLaterReason = ref('')
/** 刷新中（按钮禁用 + 文案切换） */
const watchLaterRefreshing = ref(false)
/** 是否已经切到过这个 tab：首次切过去才挂载面板（懒加载，不在挂载时就发请求） */
const watchLaterOpened = ref(false)
/** 稍后再看面板实例（切回该 tab 时让它把「当前视频」滚进可视区） */
const watchLaterPanelRef = ref<InstanceType<typeof WatchLaterPanel> | null>(null)

/**
 * 拉一次稍后再看（懒加载入口）。
 *
 * 只在 idle 时真正请求（api.ts 里还有 60s 结果缓存做第二道保险）；
 * 已经加载成功 / 空的 tab 再切回来**不会重复请求**，要重拉是刷新按钮（force）。
 */
async function ensureWatchLater(options: { force?: boolean } = {}): Promise<void> {
  if (watchLaterStatus.value === 'loading')
    return
  const force = options.force === true
  if (!force && watchLaterStatus.value !== 'idle')
    return
  watchLaterStatus.value = 'loading'
  watchLaterReason.value = ''
  if (force)
    watchLaterRefreshing.value = true
  try {
    const result = await loadWatchLater({ force })
    if (!result.ok) {
      watchLaterReason.value = result.reason
      if (watchLater.value?.items.length) {
        // 刷新失败：保留旧列表，只 toast 提示（不把已经看到的列表清空）
        watchLaterStatus.value = 'ready'
        showLikeToast(t.value.watchLater.refreshFailed)
      }
      else {
        watchLater.value = null
        watchLaterStatus.value = result.kind === 'login'
          ? 'login'
          : 'error'
      }
      return
    }
    watchLater.value = result.data
    watchLaterStatus.value = result.data.items.length ? 'ready' : 'empty'
  }
  finally {
    watchLaterRefreshing.value = false
  }
}

/** 刷新按钮：强制跳过缓存重拉 */
function refreshWatchLater(): void {
  void ensureWatchLater({ force: true })
}

/** 移除单条：乐观更新 + 失败回滚 + toast（需求：不弹确认） */
async function removeWatchLater(aid: number): Promise<void> {
  const snapshot = watchLater.value
  if (!snapshot)
    return
  watchLater.value = {
    total: Math.max(0, snapshot.total - 1),
    items: snapshot.items.filter(item => item.aid !== aid),
  }
  if (!watchLater.value.items.length)
    watchLaterStatus.value = 'empty'
  const result = await deleteWatchLater(aid)
  if (!result.ok) {
    watchLater.value = snapshot
    watchLaterStatus.value = 'ready'
    showLikeToast(t.value.watchLater.removeFailed)
    return
  }
  // 缓存同步移除，切走再切回不会又看到它
  removeFromWatchLaterCache(aid)
  showLikeToast(t.value.watchLater.removed)
}

/** 清空（面板里已经二次确认过）：乐观清空 + 失败回滚 + toast */
async function clearWatchLaterItems(): Promise<void> {
  const snapshot = watchLater.value
  if (!snapshot?.items.length)
    return
  watchLater.value = { total: 0, items: [] }
  watchLaterStatus.value = 'empty'
  const result = await clearAllWatchLater()
  if (!result.ok) {
    watchLater.value = snapshot
    watchLaterStatus.value = 'ready'
    showLikeToast(t.value.watchLater.clearFailed)
    return
  }
  clearWatchLaterCache()
  showLikeToast(t.value.watchLater.cleared)
}

function switchPanel(next: MainPanel): void {
  panel.value = next
  try {
    // 第 173 轮：只持久化「评论 / 弹幕」这两个与视频无关的视图。
    // 'season' / 'watchLater' 都挂在当前视频上，持久化它们只会在换视频后恢复出一个错位的面板。
    if (next === 'danmaku' || next === 'comments')
      sessionStorage.setItem(PANEL_STORAGE_KEY, next)
  }
  catch {
    // sessionStorage 不可用时忽略
  }
  // 切到弹幕且还没加载过 → 拉一次（同 cid 命中缓存时不会再发请求）
  if (next === 'danmaku' && danmakuStatus.value === 'idle')
    void ensureDanmaku()
  // 第 170 轮：切回合集面板时重新对准当前视频（用户可能滚走 / 视口变矮了）
  if (next === 'season')
    void nextTick(() => seasonPanelRef.value?.revealCurrent())
  // 第 172 轮：稍后再看懒加载 —— 第一次切过去才请求（之后切回来 ensure 会直接返回）
  // 首次切过去才挂载 + 请求；**每次**切回来都要把「当前视频」重新对准
  if (next === 'watchLater') {
    watchLaterOpened.value = true
    void ensureWatchLater()
    void nextTick(() => watchLaterPanelRef.value?.revealCurrent())
  }
}

/**
 * 拉一次弹幕（第 158 轮）。
 *
 * 与评论列表的 `loadPage` 一样是「状态机 + 不吞错」：接口失败 / 拿不到 cid 都落到
 * 明确的可重试状态，不会静默空白。同一 cid 已加载时走 `danmakuList` 的缓存，
 * **再切回「弹幕」标签不会再发请求**（本轮验证要求：接口只发一次）。
 */
async function ensureDanmaku(options: { force?: boolean } = {}): Promise<void> {
  if (danmakuStatus.value === 'loading')
    return
  danmakuStatus.value = 'loading'
  danmakuError.value = ''
  danmakuNoCid.value = false
  if (options.force)
    danmakuRefreshing.value = true
  try {
    const result = options.force
      ? await reloadDanmaku()
      : await loadDanmaku()
    danmaku.value = result.items
    danmakuSiteTotal.value = result.siteTotal
    danmakuStatus.value = result.items.length ? 'ready' : 'empty'
    // 调试属性：任何环境都能读（content script 的 console 用户抓不到）
    document.documentElement.dataset.bewlyDanmakuList
      = `ok(cid=${result.cid},loaded=${result.items.length},total=${result.siteTotal ?? '?'})`
  }
  catch (error) {
    danmaku.value = []
    danmakuError.value = (error as Error)?.message || t.value.danmaku.errorTitle
    danmakuNoCid.value = error instanceof DanmakuApiError && /cid/i.test(danmakuError.value)
    danmakuStatus.value = 'error'
    document.documentElement.dataset.bewlyDanmakuList = `error(${danmakuError.value})`
  }
  finally {
    danmakuRefreshing.value = false
  }
}

/** 弹幕面板的重试 / 刷新 */
function refreshDanmaku(): void {
  void ensureDanmaku({ force: true })
}

/** 点击时间列：跳播放器到该时间点（不改变当前标签页 / 播放状态） */
function seekToDanmaku(item: DanmakuItem): void {
  seekPlayerTo(item.time)
}

/** 搜索过滤后的弹幕 */
const filteredDanmaku = computed(() => {
  const keyword = danmakuQuery.value.trim().toLowerCase()
  if (!keyword)
    return danmaku.value
  return danmaku.value.filter(item => item.content.toLowerCase().includes(keyword))
})

/** 工具条条数文案（有全站总数时给「已加载 N / 全站 M」；搜索时给「匹配 N / 总数」） */
const danmakuCountText = computed(() => {
  const labels = t.value.danmaku
  // 还没拿到任何条目（加载中 / 失败 / 空态）：工具条不显示「已加载 0 条」这类废话
  if (!danmaku.value.length)
    return ''
  if (danmakuQuery.value.trim()) {
    return fillNamed(labels.filteredText, {
      loaded: filteredDanmaku.value.length,
      all: danmaku.value.length,
    })
  }
  const loaded = danmaku.value.length
  if (danmakuSiteTotal.value !== null && danmakuSiteTotal.value > 0) {
    return fillNamed(labels.countText, {
      loaded,
      total: danmakuSiteTotal.value,
    })
  }
  return fillNamed(labels.countTextOnly, { loaded })
})

/** 弹幕面板的骨架行数 */
const danmakuSkeletonCount = 12

const skeletonCount = computed(() => props.skeletonCount ?? 5)

/**
 * 无限滚动的观察器。
 *
 * 声明位置在二级页逻辑之前：进出二级页时要断开 / 重挂（二级页没有主列表哨兵，
 * 不断开会在二级页滚动时误触发主列表加载更多）。
 */
let observer: IntersectionObserver | null = null

// ========================== 楼中楼二级页（第 163 轮） ==========================
// 状态声明放在点赞段之前：下方的 patchComment 要同时修「列表 / 二级页根评论 / 二级页楼中楼」三处。

/**
 * 评论面板的视图：一级列表 / 二级页（楼中楼）。
 *
 * 状态机（单向、无中间态）：
 * ```
 *   list --openReplies--> subpage(loading) --ok--> subpage(ready | empty)
 *                                          --fail-> subpage(error) --retry--> subpage(loading)
 *   subpage --back(按钮 / Esc)--> list（scrollTop 复原）
 * ```
 */
const subpageRoot = ref<CommentItem | null>(null)
const subpageItems = ref<CommentItem[]>([])
const subpagePage = ref(0)
const subpageHasMore = ref(false)
const subpageLoading = ref(false)
const subpageError = ref('')
/** 楼中楼总条数（接口 data.page.count；拿不到时退回根评论的 rcount） */
const subpageTotal = ref(0)
/** 进入二级页前的列表滚动位置（返回时复原，±4px 内视为一致） */
const listScrollTop = ref(0)
const bodyRef = ref<HTMLElement | null>(null)
const isSubpage = computed(() => subpageRoot.value !== null)

const subpageCountText = computed(() => {
  const count = subpageTotal.value > 0
    ? subpageTotal.value
    : (subpageRoot.value?.rcount ?? subpageItems.value.length)
  return fillTemplate(t.value.repliesCount, count)
})

/** 二级页标题里的楼主昵称 */
const subpageName = computed(() => subpageRoot.value?.uname || t.value.anonymous)

/** 二级页标题：「回复 @某某」 */
const subpageTitleText = computed(() => fillNamed(t.value.subpageTitle, { name: subpageName.value }))

// ============================ 回复态（第 167 轮） ============================

/**
 * 回复态目标。
 *
 * - 一级列表点某条评论的「回复」：`root = rpid = 该条 rpid`（回复主评论自己）；
 * - 二级页点楼中楼某条的「回复」：`root = 二级页根评论 rpid`、`rpid = 被回复那条`。
 */
interface ReplyTarget {
  /** 被回复那条的 rpid（= 请求体的 parent） */
  rpid: string
  /** 被回复者昵称（输入框占位用） */
  name: string
  /** 整楼根 rpid（= 请求体的 root） */
  root: string
}

/** 用户**显式**点过「回复」的目标；null 表示没在回复任何一条 */
const replyTarget = ref<ReplyTarget | null>(null)
/** 输入框实例（取消 / 切换回复态后把焦点还给它） */
const composerRef = ref<InstanceType<typeof CommentComposer> | null>(null)

/** 二级页的基线回复目标：root = parent = 根评论 rpid */
const subpageReplyTarget = computed<ReplyTarget | null>(() => {
  const root = subpageRoot.value
  if (!root?.rpid)
    return null
  return {
    rpid: root.rpid,
    name: root.uname || t.value.anonymous,
    root: root.rpid,
  }
})

/**
 * 实际传给输入框的回复目标。
 *
 * 二级页里恒有一个（默认回复楼主），一级列表里只有显式点过回复才有。
 * 显式目标必须属于当前这一楼，否则退回「回复楼主」——避免返回一级页 / 切视频后
 * 残留一个 root 对不上的目标。
 */
const composerReplyTo = computed<ReplyTarget | null>(() => {
  if (isSubpage.value) {
    const explicit = replyTarget.value
    if (explicit && subpageRoot.value && explicit.root === subpageRoot.value.rpid)
      return explicit
    return subpageReplyTarget.value
  }
  return replyTarget.value
})

/** 点某条评论的「回复」：未登录只提示，不进入回复态（与点赞同口径） */
function onReplyTo(item: CommentItem): void {
  if (!item.rpid)
    return
  if (!isCommentLoggedIn()) {
    showLikeToast(t.value.loginRequired)
    return
  }
  const root = isSubpage.value && subpageRoot.value
    ? subpageRoot.value.rpid
    : item.rpid
  replyTarget.value = {
    rpid: item.rpid,
    name: item.uname || t.value.anonymous,
    root,
  }
  // 点完「回复」直接把光标放进输入框（同一目标连点时 watch 不触发，这里兜底）
  void nextTick(() => composerRef.value?.focusInput())
}

/** 退出回复态（「取消回复」/ Esc） */
function cancelReply(): void {
  replyTarget.value = null
}

/** 把刚发出的楼中楼滚到可视区（二级页的滚动容器是 bodyRef） */
async function scrollToSubpageItem(rpid: string): Promise<void> {
  await nextTick()
  const el = bodyRef.value?.querySelector<HTMLElement>(`[data-rpid="${rpid}"]`)
  el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

// ============================ 点赞（第 163 轮） ============================

/**
 * 正在请求中的 rpid 集合。
 *
 * 用 Set 而不是单个布尔：同一条列表里可能同时点了两条（串行闸门只挡列表接口，
 * 点赞是并行发出的），用布尔会把第二条的禁用态误绑定到第一条。
 */
const likePending = ref<Set<string>>(new Set())
/** 点赞结果的局部 toast（不用全局 showToast：那条 toast 在页面 shadow 里，评论区看不到） */
const likeToast = ref('')
let likeToastTimer: number | null = null

function showLikeToast(message: string): void {
  likeToast.value = message
  if (likeToastTimer !== null)
    window.clearTimeout(likeToastTimer)
  likeToastTimer = window.setTimeout(() => {
    likeToastTimer = null
    likeToast.value = ''
  }, 2400)
}

/** 在列表 / 二级页根评论 / 二级页楼中楼三处按 rpid 找同一条并打补丁 */
function patchComment(rpid: string, patch: Partial<CommentItem>): void {
  const apply = (target: CommentItem | undefined): boolean => {
    if (!target || target.rpid !== rpid)
      return false
    Object.assign(target, patch)
    return true
  }
  if (apply(items.value.find(entry => entry.rpid === rpid)))
    return
  if (apply(subpageRoot.value ?? undefined))
    return
  apply(subpageItems.value.find(entry => entry.rpid === rpid))
}

/**
 * 点赞 / 取消点赞（第 163 轮）。
 *
 * 状态机：`idle → pending(乐观更新) → ok | failed(回滚 + toast)`。
 *
 * 顺序刻意写成「先判定登录 → 再乐观更新 → 再发请求」：
 * 未登录时**不发请求也不改数字**，只弹「请先登录」。
 * 失败回滚用的是点击前快照（`prev`），而不是「取反」——
 * 请求期间用户可能已经点了另一条，取反会算错基准。
 */
async function onToggleLike(item: CommentItem): Promise<void> {
  const rpid = item.rpid
  if (!rpid || likePending.value.has(rpid))
    return
  if (!isCommentLoggedIn()) {
    showLikeToast(t.value.loginRequired)
    return
  }
  const prev = { liked: item.liked, like: item.like }
  const nextLiked = !prev.liked
  // 乐观更新：先让 UI 立刻响应
  patchComment(rpid, {
    liked: nextLiked,
    like: Math.max(0, prev.like + (nextLiked
      ? 1
      : -1)),
  })
  const pending = new Set(likePending.value)
  pending.add(rpid)
  likePending.value = pending
  try {
    const result = await toggleCommentLike(props.aid, rpid, nextLiked)
    if (!result.ok) {
      // 回滚到点击前的快照
      patchComment(rpid, prev)
      showLikeToast(result.message)
    }
  }
  finally {
    const rest = new Set(likePending.value)
    rest.delete(rpid)
    likePending.value = rest
  }
}

function currentScrollTop(): number {
  return bodyRef.value?.scrollTop ?? 0
}

/** 列表滚动位置复原（DOM 更新后再写，否则会被旧内容高度截断） */
async function restoreListScroll(): Promise<void> {
  await nextTick()
  const el = bodyRef.value
  if (!el)
    return
  el.scrollTop = listScrollTop.value
  // 图片 / 表情异步占位可能改变高度，再补一次（两次都只在返回路径上发生）
  await nextTick()
  el.scrollTop = listScrollTop.value
}

/** 打开二级页：记录滚动位置 → 切视图 → 拉第一页 */
async function openReplies(item: CommentItem): Promise<void> {
  if (!item.rpid)
    return
  listScrollTop.value = currentScrollTop()
  // 二级页里没有列表哨兵：先断观察器，避免二级页滚动时误触发主列表加载更多
  observer?.disconnect()
  observer = null
  // 进楼中楼：清掉一级列表里的回复态（二级页自带「回复楼主」基线态）
  replyTarget.value = null
  subpageRoot.value = item
  subpageItems.value = []
  subpagePage.value = 0
  subpageHasMore.value = false
  subpageError.value = ''
  subpageTotal.value = item.rcount
  await nextTick()
  if (bodyRef.value)
    bodyRef.value.scrollTop = 0
  await loadSubpage(1)
}

/** 返回列表：复原滚动位置 + 焦点回到入口按钮 */
async function closeSubpage(): Promise<void> {
  if (!subpageRoot.value)
    return
  const rpid = subpageRoot.value.rpid
  // 返回一级页：回复态与二级页一起清空，输入框占位回到「发一条友善的评论」
  replyTarget.value = null
  subpageRoot.value = null
  subpageItems.value = []
  subpagePage.value = 0
  subpageHasMore.value = false
  subpageError.value = ''
  subpageTotal.value = 0
  await restoreListScroll()
  // 列表哨兵在二级页期间被卸载了：重新挂观察器，否则返回后无限滚动会失效
  if (hasMore.value)
    connectObserver()
  // 焦点回到刚点过的入口按钮（键盘用户返回后不丢失位置感）
  const trigger = document.querySelector<HTMLElement>(`.bcd-thread__more[data-rpid="${rpid}"]`)
  trigger?.focus({ preventScroll: true })
}

/**
 * 拉一页楼中楼（`/x/v2/reply/reply`）。
 *
 * 失败**不清空已加载的条目**：第 2 页失败时用户仍能看到第 1 页，错误行在下面带重试。
 */
async function loadSubpage(nextPage: number): Promise<void> {
  const root = subpageRoot.value
  if (!root || subpageLoading.value || !props.aid)
    return
  subpageLoading.value = true
  subpageError.value = ''
  try {
    const result = await fetchReplies(props.aid, root.rpid, nextPage)
    if (result.total !== null)
      subpageTotal.value = result.total
    subpageItems.value = nextPage === 1
      ? result.items
      : [
          ...subpageItems.value,
          ...result.items.filter(next => !subpageItems.value.some(prev => prev.rpid === next.rpid)),
        ]
    subpagePage.value = nextPage
    subpageHasMore.value = result.hasMore
    // 调试属性：任何环境都能读（content script 的 console 用户抓不到）
    document.documentElement.dataset.bewlyCommentSubpage
      = `ok(root=${root.rpid},page=${nextPage},loaded=${subpageItems.value.length},total=${subpageTotal.value})`
  }
  catch (error) {
    subpageError.value = fillNamed(t.value.subpageFailed, {
      message: (error as Error)?.message || t.value.errorTitle,
    })
    document.documentElement.dataset.bewlyCommentSubpage = `error(root=${root.rpid},page=${nextPage})`
  }
  finally {
    subpageLoading.value = false
  }
}

function retrySubpage(): void {
  void loadSubpage(subpagePage.value + 1 || 1)
}

function loadMoreSubpage(): void {
  void loadSubpage(subpagePage.value + 1)
}

/**
 * Esc：**先取消回复态，再退出二级页**（第 167 轮），一级列表下没有回复态就不拦（交给页面原生行为）。
 *
 * 挂在 window 的**捕获阶段**而不是面板容器上：返回按钮点击后焦点在按钮上、
 * 用户也可能点了别处，容器级监听会在焦点离开面板时失效；捕获阶段还能抢在
 * 播放页快捷键（shortcuts.ts）之前消费掉这次 Esc，避免它被当成「退出全屏」。
 *
 * 回复态优先于「输入框 / 可编辑元素不拦」：用户正在输入框里回复某条时按 Esc，
 * 期望的是退出回复、而不是什么都不发生。二级页的**基线**回复态（默认回复楼主）
 * 不算回复态，所以那一步仍会正常退出二级页。
 */
function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape')
    return
  if (replyTarget.value) {
    event.preventDefault()
    event.stopPropagation()
    cancelReply()
    return
  }
  if (!isSubpage.value)
    return
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
    return
  event.preventDefault()
  event.stopPropagation()
  void closeSubpage()
}

function bindEsc(): void {
  window.addEventListener('keydown', onWindowKeydown, true)
}

function unbindEsc(): void {
  window.removeEventListener('keydown', onWindowKeydown, true)
}

/** 实际渲染的条目（只看 UP 主时过滤） */
const visibleItems = computed(() => onlyUp.value
  ? items.value.filter(item => item.isUp)
  : items.value)

/** 当前已加载条目里有没有 UP 主评论（挂载层据此启用 / 禁用开关） */
const hasUpComment = computed(() => items.value.some(item => item.isUp))

const totalText = computed(() => formatCount(total.value))

const sentinelRef = ref<HTMLElement | null>(null)

/** 通知挂载层同步状态 */
function publishState(): void {
  emit('state', {
    sort: sort.value,
    items: items.value,
    hasMore: hasMore.value,
    loading: loading.value,
    failed: failed.value,
  })
}

async function loadPage(nextPage: number): Promise<void> {
  if (loading.value || !props.aid)
    return
  loading.value = true
  failed.value = false
  errorMessage.value = ''
  publishState()
  try {
    const result = await fetchComments(props.aid, { sort: sort.value, page: nextPage })
    if (result.total !== null)
      total.value = result.total
    items.value = nextPage === 1
      ? result.items
      : [
          ...items.value,
          ...result.items.filter(next => !items.value.some(prev => prev.rpid === next.rpid)),
        ]
    page.value = nextPage
    hasMore.value = result.hasMore
    failed.value = false
  }
  catch (error) {
    failed.value = true
    errorMessage.value = (error as Error)?.message || t.value.errorTitle
  }
  finally {
    loading.value = false
    publishState()
  }
}

async function changeSort(next: CommentSort): Promise<void> {
  if (next === sort.value)
    return
  // 切排序会整列表换一批：回复态跟着清掉，避免回复到「已经不在列表里」的条目上
  replyTarget.value = null
  sort.value = next
  items.value = []
  page.value = 0
  hasMore.value = true
  failed.value = false
  errorMessage.value = ''
  await loadPage(1)
}

/** 错误态重试：首屏失败重拉第 1 页，加载更多失败重拉下一页 */
function retry(): void {
  if (!items.value.length) {
    void loadPage(1)
    return
  }
  void loadPage(page.value + 1 || 1)
}

/**
 * 只看 UP 主开关。
 *
 * 只在**已加载的条目**里过滤（不发额外请求）：B 站没有「只看 UP」的接口参数，
 * 上一版 `commentList.ts` 是靠连拉 5 页找 UP 评论，代价高且不稳定。
 * 加载更多时新条目会自动带上 UP 标记，过滤是持续的。
 */
function toggleOnlyUp(): void {
  if (!onlyUp.value && !hasUpComment.value)
    return
  onlyUp.value = !onlyUp.value
}

/**
 * 输入框发表成功（第 167 轮扩展）。
 *
 * 按目标分流，尽量**不重拉整页**（重拉会把用户甩回列表顶部、二级页还会回到第 1 页）：
 *
 * | 场景 | 处理 |
 * |---|---|
 * | 二级页（回复楼主 / 回复某条楼中楼） | 服务端回传的 `data.reply` 归一化后插到**列表末尾**，根评论 rcount +1，滚到位 |
 * | 一级列表里回复某条主评论 | 该条 rcount +1，不动滚动位置 |
 * | 发主评论（无回复目标） | 重拉第一页（拿到置顶 / UP 标记等完整字段，沿用旧逻辑） |
 *
 * 二级页插入依赖接口回传的完整评论（`data.reply`，真机实测有）；
 * 万一没回传就退化成「拉下一页」，宁可多一次请求也不让用户以为发丢了。
 */
async function onPosted(payload: { rpid: string, item: CommentItem | null, target: CommentTarget | null }): Promise<void> {
  // 发完就退出显式回复态：二级页回到「回复楼主」，一级列表回到「发一条友善的评论」
  replyTarget.value = null

  if (isSubpage.value && subpageRoot.value) {
    const created = payload.item
    if (created?.rpid) {
      if (!subpageItems.value.some(prev => prev.rpid === created.rpid))
        subpageItems.value = [...subpageItems.value, created]
      subpageTotal.value += 1
      subpageRoot.value.rcount += 1
      document.documentElement.dataset.bewlyCommentSubpageReply
        = `ok(root=${subpageRoot.value.rpid},rpid=${created.rpid})`
      await scrollToSubpageItem(created.rpid)
    }
    else {
      await loadSubpage(subpagePage.value + 1 || 1)
    }
    showLikeToast(t.value.replyPosted)
    return
  }

  if (payload.target) {
    const parent = items.value.find(entry => entry.rpid === payload.target?.root)
    if (parent)
      parent.rcount += 1
    document.documentElement.dataset.bewlyCommentReply
      = `ok(root=${payload.target.root},rpid=${payload.rpid || '?'})`
    showLikeToast(t.value.replyPosted)
    return
  }

  showLikeToast(t.value.composerPosted)
  await loadPage(1)
}

function connectObserver(): void {
  if (typeof IntersectionObserver === 'undefined')
    return
  const target = sentinelRef.value
  if (!target)
    return
  observer?.disconnect()
  observer = new IntersectionObserver((records) => {
    if (!records.some(record => record.isIntersecting))
      return
    if (loading.value || !hasMore.value || failed.value)
      return
    void loadPage(page.value + 1 || 1)
  }, { rootMargin: '200px 0px' })
  observer.observe(target)
}

onMounted(async () => {
  bindEsc()
  if (!items.value.length)
    await loadPage(1)
  connectObserver()
  // 第 158 轮：落在「弹幕」标签时立刻拉一次；停在「评论」则等用户切过去再拉
  // （不提前请求，弹幕接口只会在真正需要时发一次）。
  if (panel.value === 'danmaku')
    void ensureDanmaku()
  // 第 170 轮：合集要在**挂载时就探一次**——tab 是否存在取决于这个结果，不能等用户点
  void ensureSeason()
})

onBeforeUnmount(() => {
  unbindEsc()
  observer?.disconnect()
  observer = null
  if (likeToastTimer !== null) {
    window.clearTimeout(likeToastTimer)
    likeToastTimer = null
  }
  // 第 158 轮：自绘弹幕缓存按 cid 键控，卸载时清掉，避免切视频后仍命中旧数据
  clearDanmakuCache()
})

watch(() => props.aid, async () => {
  // 换视频：二级页必须回到一级列表（否则会停在别的视频的楼中楼里）
  replyTarget.value = null
  subpageRoot.value = null
  subpageItems.value = []
  subpagePage.value = 0
  subpageHasMore.value = false
  subpageError.value = ''
  subpageTotal.value = 0
  listScrollTop.value = 0
  items.value = []
  page.value = 0
  hasMore.value = true
  failed.value = false
  // 第 170 轮：换视频 → 合集可能变成另一份（或干脆没有）：重置后重新探一次。
  // 先置 null 让第三个 tab 立刻消失，避免旧合集的条目短暂留在新视频下。
  season.value = null
  /**
   * 第 173 轮：**换视频时一律回到「评论」**。
   *
   * 原来只处理了合集（`panel === 'season'` → comments），「稍后再看」漏了：
   * 在 `/list/watchlater/` 里点下一条视频后（B 站走 SPA 换视频，aid 变、页面不刷新），
   * 面板就一直停在稍后再看列表上 —— 用户看到「换了视频，评论区还是那个列表」。
   * 两个辅助面板都是「围绕当前视频/列表」的视图，换视频后回到默认评论列表最符合预期。
   */
  if (panel.value === 'season' || panel.value === 'watchLater')
    switchPanel('comments')
  void ensureSeason()
  // 第 172 轮：稍后再看列表与视频无关，但「当前视频」高亮必须跟着换（不重新请求）
  if (watchLater.value)
    watchLater.value = markCurrentWatchLater(watchLater.value)
  await loadPage(1)
})

// 条目数量变化后 sentinel 可能被移动，重新挂观察器
watch(() => visibleItems.value.length, () => {
  if (hasMore.value)
    connectObserver()
})

/** 供挂载层调用（commentDrawn.ts → comments.ts 的三个导出 / 快捷键 / e2e） */
defineExpose({
  /** 切换排序（等价于点 tab，不弹 toast） */
  setSort: (next: CommentSort) => changeSort(next),
  /** 只看 UP 主开关 */
  setOnlyUp: (on: boolean) => {
    if (on && !hasUpComment.value)
      return
    onlyUp.value = on
  },
  toggleOnlyUp,
  isOnlyUp: () => onlyUp.value,
  getSort: () => sort.value,
  hasUpComment: () => hasUpComment.value,
  getItems: () => items.value,
  /** 重新拉第一页（切视频后由挂载层调用） */
  reload: async () => {
    replyTarget.value = null
    subpageRoot.value = null
    subpageItems.value = []
    subpagePage.value = 0
    subpageHasMore.value = false
    subpageError.value = ''
    subpageTotal.value = 0
    items.value = []
    page.value = 0
    hasMore.value = true
    failed.value = false
    await loadPage(1)
  },
  /** 第 163 轮：点赞与二级页的公开面（调试 / e2e 断言用） */
  isSubpage: () => isSubpage.value,
  getSubpageRoot: () => subpageRoot.value,
  getSubpageItems: () => subpageItems.value,
  openReplies: (rpid: string) => {
    const hit = items.value.find(entry => entry.rpid === rpid)
    if (hit)
      void openReplies(hit)
  },
  closeSubpage: () => closeSubpage(),
  /** 第 167 轮：回复态的公开面（调试 / e2e 断言用） */
  getReplyTarget: () => replyTarget.value,
  getComposerReplyTo: () => composerReplyTo.value,
  cancelReply: () => cancelReply(),
  /** 让某条评论进入回复态（rpid 命中列表 / 二级页 / 根评论时） */
  replyTo: (rpid: string) => {
    const hit = items.value.find(entry => entry.rpid === rpid)
      ?? subpageItems.value.find(entry => entry.rpid === rpid)
      ?? (subpageRoot.value?.rpid === rpid
        ? subpageRoot.value
        : null)
    if (hit)
      onReplyTo(hit)
  },
  toggleLike: (rpid: string) => {
    const hit = items.value.find(entry => entry.rpid === rpid)
      ?? subpageItems.value.find(entry => entry.rpid === rpid)
      ?? (subpageRoot.value?.rpid === rpid
        ? subpageRoot.value
        : null)
    if (hit)
      void onToggleLike(hit)
  },
  /** 第 158 轮：弹幕面板的公开操作面（e2e / 调试 / 后续快捷键用） */
  setPanel: (next: MainPanel) => switchPanel(next),
  getPanel: () => panel.value,
  /** 已加载的弹幕条目（过滤前） */
  getDanmaku: () => danmaku.value,
  /** 弹幕加载状态 */
  getDanmakuStatus: () => danmakuStatus.value,
  /** 重新拉弹幕（跳过缓存） */
  reloadDanmaku: () => ensureDanmaku({ force: true }),
  /** 第 172 轮：稍后再看分页的公开面（调试 / e2e 断言用） */
  getWatchLater: () => watchLater.value,
  getWatchLaterStatus: () => watchLaterStatus.value,
  getWatchLaterReason: () => watchLaterReason.value,
  reloadWatchLater: () => ensureWatchLater({ force: true }),
  removeWatchLater: (aid: number) => removeWatchLater(aid),
  /** 第 170 轮：合集分页的公开面（调试 / e2e 断言用） */
  getSeason: () => season.value,
  hasSeason: () => hasSeason.value,
  getSeasonStatus: () => (seasonLoading.value
    ? 'loading'
    : hasSeason.value
      ? 'ready'
      : 'none'),
})
</script>

<template>
  <section class="bcd-list">
    <!--
      主面板切换：评论 / 弹幕（第 128 轮）。
      第 163 轮：进入楼中楼二级页时整块让位给二级页头（push 式导航，返回后原样回来）。
      这只影响「是否显示」，切换逻辑与弹幕面板的数据 / 缓存完全没动。
    -->
    <div
      v-show="!isSubpage"
      class="bcd-panel-tabs"
      role="tablist"
      :aria-label="t.total /* 借用现有文案占位 */"
    >
      <button
        type="button"
        role="tab"
        class="bcd-panel-tab"
        :class="{ 'is-active': panel === 'comments' }"
        :aria-selected="panel === 'comments'"
        data-bcd-panel="comments"
        @click="switchPanel('comments')"
      >
        {{ t.commentsTab }}
      </button>
      <button
        type="button"
        role="tab"
        class="bcd-panel-tab"
        :class="{ 'is-active': panel === 'danmaku' }"
        :aria-selected="panel === 'danmaku'"
        data-bcd-panel="danmaku"
        @click="switchPanel('danmaku')"
      >
        {{ t.danmakuTab }}
      </button>
      <!-- 第 170 轮：仅当前视频属于某个 UP 主合集时才有第三个 tab -->
      <button
        v-if="hasSeason"
        type="button"
        role="tab"
        class="bcd-panel-tab"
        :class="{ 'is-active': panel === 'season' }"
        :aria-selected="panel === 'season'"
        data-bcd-panel="season"
        @click="switchPanel('season')"
      >
        {{ t.season.tab }}
      </button>
      <!--
        第 172 轮：稍后再看 tab **恒出现**（普通视频页 + /list/watchlater/）。
        未登录 / 接口失败时面板里显示空态文案，不隐藏 tab。
      -->
      <button
        type="button"
        role="tab"
        class="bcd-panel-tab"
        :class="{ 'is-active': panel === 'watchLater' }"
        :aria-selected="panel === 'watchLater'"
        data-bcd-panel="watchLater"
        @click="switchPanel('watchLater')"
      >
        {{ t.watchLater.tab }}
      </button>
    </div>

    <!-- 二级页顶部：返回 + 标题（第 163 轮）。排序 / 只看 UP 在二级页里没有意义，整条工具条让位 -->
    <div v-if="isSubpage" class="bcd-subpage__head" data-comment-subpage-head>
      <button
        type="button"
        class="bcd-subpage__back"
        :title="t.backToComments"
        :aria-label="t.backToComments"
        data-comment-subpage-back
        @click="closeSubpage"
      >
        {{ t.backToComments }}
      </button>
      <span class="bcd-subpage__title" :title="subpageTitleText">{{ subpageTitleText }}</span>
      <span class="bcd-subpage__count">{{ subpageCountText }}</span>
    </div>

    <div v-show="panel === 'comments' && !isSubpage" class="bcd-list__toolbar">
      <div class="bcd-list__sort" role="tablist">
        <button
          type="button"
          role="tab"
          class="bcd-list__tab"
          :class="{ 'is-active': sort === 'hot' }"
          :aria-selected="sort === 'hot'"
          data-bcd-sort="hot"
          @click="changeSort('hot')"
        >
          {{ t.sortHot }}
        </button>
        <button
          type="button"
          role="tab"
          class="bcd-list__tab"
          :class="{ 'is-active': sort === 'latest' }"
          :aria-selected="sort === 'latest'"
          data-bcd-sort="latest"
          @click="changeSort('latest')"
        >
          {{ t.sortLatest }}
        </button>
      </div>
      <div class="bcd-list__spacer" />
      <button
        type="button"
        class="bcd-list__tab"
        :class="{ 'is-active': onlyUp }"
        :aria-pressed="onlyUp"
        :disabled="!hasUpComment"
        :title="hasUpComment ? (onlyUp ? t.onlyUpOn : t.onlyUpOff) : t.onlyUpUnavailable"
        data-bcd-onlyup
        @click="toggleOnlyUp"
      >
        {{ t.onlyUp }}
      </button>
      <span v-if="totalText" class="bcd-list__total">{{ fillTemplate(t.total, totalText) }}</span>
    </div>

    <div
      v-show="panel === 'comments'"
      ref="bodyRef"
      class="bcd-list__body"
      :class="{ 'is-subpage': isSubpage }"
    >
      <!-- ================= 二级页：某条评论的楼中楼（第 163 轮） ================= -->
      <div v-if="subpageRoot" class="bcd-subpage" data-comment-subpage :data-rpid="subpageRoot.rpid">
        <!-- 根评论：完整渲染（含点赞），作为这一页的「抬头」 -->
        <CommentThread
          :item="subpageRoot"
          :aid="aid"
          hide-replies
          :like-pending="likePending.has(subpageRoot.rpid)"
          @toggle-like="onToggleLike"
          @reply="onReplyTo"
        />

        <div v-if="subpageLoading && !subpageItems.length" class="bcd-subpage__hint" data-comment-subpage-loading>
          {{ t.repliesLoading }}
        </div>

        <div v-else-if="subpageError && !subpageItems.length" class="bcd-subpage__hint">
          {{ subpageError }}
          <button type="button" class="bcd-list__retry bcd-list__retry--inline" data-comment-subpage-retry @click="retrySubpage">
            {{ t.retry }}
          </button>
        </div>

        <div v-else-if="!subpageItems.length" class="bcd-subpage__hint" data-comment-subpage-empty>
          {{ t.subpageEmpty }}
        </div>

        <!-- 楼中楼列表：每条也带点赞按钮 -->
        <ul v-if="subpageItems.length" class="bcd-subpage__list">
          <li v-for="reply in subpageItems" :key="reply.rpid" class="bcd-subpage__item">
            <CommentThread
              :item="reply"
              :aid="aid"
              hide-replies
              :like-pending="likePending.has(reply.rpid)"
              @toggle-like="onToggleLike"
              @reply="onReplyTo"
            />
          </li>
        </ul>

        <p v-if="subpageError && subpageItems.length" class="bcd-list__hint">
          {{ subpageError }}
          <button type="button" class="bcd-list__retry bcd-list__retry--inline" @click="retrySubpage">
            {{ t.retry }}
          </button>
        </p>
        <p v-else-if="subpageLoading && subpageItems.length" class="bcd-list__hint">
          {{ t.repliesLoading }}
        </p>
        <p v-else-if="subpageHasMore" class="bcd-list__hint">
          <button type="button" class="bcd-list__retry" data-comment-subpage-more @click="loadMoreSubpage">
            {{ t.repliesLoadMore }}
          </button>
        </p>
        <p v-else-if="subpageItems.length" class="bcd-list__hint">
          {{ t.noMore }}
        </p>
      </div>

      <!-- ================= 一级：主评论列表（原逻辑） ================= -->
      <template v-else>
        <!-- 首屏骨架 -->
        <div v-if="loading && !items.length" class="bcd-list__skeletons" aria-hidden="true">
          <div v-for="index in skeletonCount" :key="index" class="bcd-list__skeleton">
            <span class="bcd-list__skeleton-avatar" />
            <span class="bcd-list__skeleton-lines">
              <span class="bcd-list__skeleton-line is-title" />
              <span class="bcd-list__skeleton-line" />
              <span class="bcd-list__skeleton-line is-short" />
            </span>
          </div>
        </div>

        <!-- 错误态（首屏失败） -->
        <div v-else-if="failed && !items.length" class="bcd-list__state">
          <p class="bcd-list__state-title">
            {{ t.errorTitle }}
          </p>
          <p class="bcd-list__state-text">
            {{ errorMessage }}
          </p>
          <button type="button" class="bcd-list__retry" @click="retry">
            {{ t.retry }}
          </button>
        </div>

        <!-- 空态 -->
        <div v-else-if="!visibleItems.length" class="bcd-list__state">
          <p class="bcd-list__state-title">
            {{ onlyUp ? t.emptyUpTitle : t.emptyTitle }}
          </p>
          <p class="bcd-list__state-text">
            {{ onlyUp ? t.emptyUpDescription : t.emptyDescription }}
          </p>
        </div>

        <!-- 列表 -->
        <template v-else>
          <CommentThread
            v-for="item in visibleItems"
            :key="item.rpid"
            :item="item"
            :aid="aid"
            :like-pending="likePending.has(item.rpid)"
            @toggle-like="onToggleLike"
            @open-replies="openReplies"
            @reply="onReplyTo"
          />
        </template>

        <div ref="sentinelRef" class="bcd-list__sentinel" aria-hidden="true" />

        <p v-if="loading && items.length" class="bcd-list__hint">
          {{ t.loadingMore }}
        </p>
        <p v-else-if="failed && items.length" class="bcd-list__hint">
          {{ errorMessage }}
          <button type="button" class="bcd-list__retry bcd-list__retry--inline" @click="retry">
            {{ t.retry }}
          </button>
        </p>
        <p v-else-if="items.length && !hasMore" class="bcd-list__hint">
          {{ t.noMore }}
        </p>
      </template>
    </div>

    <!--
      弹幕面板（第 158 轮）：**自绘**表格式列表，数据走官方 `/x/v1/dm/list.so` XML 接口。
      不再搬 / 遮盖原生 `.bui-collapse-wrap`（那套 better-scroll 虚拟列表已彻底移出本组件）。
    -->
    <div v-show="panel === 'danmaku'" class="bcd-danmaku-panel" data-bcd-danmaku-panel>
      <!-- 顶部工具条：总条数 + 搜索 + 刷新 -->
      <div class="bcd-danmaku__toolbar">
        <span class="bcd-danmaku__count" data-bcd-danmaku-count>{{ danmakuCountText }}</span>
        <span class="bcd-danmaku__spacer" />
        <label class="bcd-danmaku__search" :class="{ 'is-active': danmakuQuery }">
          <span class="bcd-danmaku__search-icon" aria-hidden="true">⌕</span>
          <input
            v-model="danmakuQuery"
            type="search"
            class="bcd-danmaku__search-input"
            :placeholder="t.danmaku.searchPlaceholder"
            :aria-label="t.danmaku.searchPlaceholder"
            data-bcd-danmaku-search
            :disabled="danmakuStatus !== 'ready'"
          >
          <button
            v-if="danmakuQuery"
            type="button"
            class="bcd-danmaku__search-clear"
            :title="t.danmaku.searchClear"
            :aria-label="t.danmaku.searchClear"
            @click="danmakuQuery = ''"
          >
            ×
          </button>
        </label>
        <button
          type="button"
          class="bcd-danmaku__refresh"
          :title="t.danmaku.refresh"
          :aria-label="t.danmaku.refresh"
          :disabled="danmakuStatus === 'loading' || danmakuRefreshing"
          data-bcd-danmaku-refresh
          @click="refreshDanmaku"
        >
          {{ t.danmaku.refresh }}
        </button>
      </div>

      <!-- 加载中骨架 -->
      <div
        v-if="danmakuStatus === 'loading' || danmakuStatus === 'idle'"
        class="bcd-danmaku__skeletons"
        data-bcd-danmaku-skeleton
        aria-hidden="true"
      >
        <div v-for="index in danmakuSkeletonCount" :key="index" class="bcd-danmaku__skeleton">
          <span class="bcd-danmaku__skeleton-cell is-time" />
          <span class="bcd-danmaku__skeleton-cell" />
          <span class="bcd-danmaku__skeleton-cell is-sent" />
        </div>
      </div>

      <!-- 失败态：拿不到 cid 与接口失败分开显示，都可重试 -->
      <div v-else-if="danmakuStatus === 'error'" class="bcd-danmaku__state" data-bcd-danmaku-error>
        <p class="bcd-danmaku__state-title">
          {{ danmakuNoCid ? t.danmaku.noCidTitle : t.danmaku.errorTitle }}
        </p>
        <p class="bcd-danmaku__state-text">
          {{ danmakuNoCid ? t.danmaku.noCidDescription : danmakuError }}
        </p>
        <button type="button" class="bcd-danmaku__retry" data-bcd-danmaku-retry @click="refreshDanmaku">
          {{ t.danmaku.retry }}
        </button>
      </div>

      <!-- 空态（接口成功但 0 条） -->
      <div v-else-if="danmakuStatus === 'empty'" class="bcd-danmaku__state" data-bcd-danmaku-empty>
        <p class="bcd-danmaku__state-title">
          {{ t.danmaku.emptyTitle }}
        </p>
        <p class="bcd-danmaku__state-text">
          {{ t.danmaku.emptyDescription }}
        </p>
        <button type="button" class="bcd-danmaku__retry" data-bcd-danmaku-retry @click="refreshDanmaku">
          {{ t.danmaku.retry }}
        </button>
      </div>

      <!-- 搜索无结果 -->
      <div v-else-if="!filteredDanmaku.length" class="bcd-danmaku__state" data-bcd-danmaku-search-empty>
        <p class="bcd-danmaku__state-title">
          {{ t.danmaku.searchEmpty }}
        </p>
        <button type="button" class="bcd-danmaku__retry" @click="danmakuQuery = ''">
          {{ t.danmaku.searchClear }}
        </button>
      </div>

      <!-- 自绘列表：role="table" 语义，表头 sticky，行 hover 高亮 -->
      <div v-else class="bcd-danmaku__scroll" data-bcd-danmaku-scroll>
        <div class="bcd-danmaku__table" role="table" :aria-label="t.danmakuTab" :aria-rowcount="filteredDanmaku.length">
          <div class="bcd-danmaku__head" role="row">
            <span class="bcd-danmaku__cell is-time" role="columnheader">{{ t.danmaku.colTime }}</span>
            <span class="bcd-danmaku__cell is-content" role="columnheader">{{ t.danmaku.colContent }}</span>
            <span class="bcd-danmaku__cell is-sent" role="columnheader">{{ t.danmaku.colSentAt }}</span>
          </div>
          <div class="bcd-danmaku__body" role="rowgroup">
            <div
              v-for="(item, index) in filteredDanmaku"
              :key="item.id"
              class="bcd-danmaku__row"
              :class="{ 'is-odd': index % 2 === 1 }"
              role="row"
              data-bcd-danmaku-row
            >
              <button
                type="button"
                class="bcd-danmaku__cell is-time bcd-danmaku__time"
                role="cell"
                :title="fillNamed(t.danmaku.seekTo, { time: formatDanmakuTime(item.time) })"
                :aria-label="fillNamed(t.danmaku.seekTo, { time: formatDanmakuTime(item.time) })"
                data-bcd-danmaku-seek
                @click="seekToDanmaku(item)"
              >
                {{ formatDanmakuTime(item.time) }}
              </button>
              <span class="bcd-danmaku__cell is-content" role="cell" :title="item.content">
                {{ item.content }}
              </span>
              <span class="bcd-danmaku__cell is-sent" role="cell">
                {{ formatDanmakuSentAt(item.sentAt) }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!--
      合集面板（第 170 轮）：自绘目录，不碰原生 `.video-pod`。
      只在 hasSeason 时渲染；切走（v-show 隐藏）时状态留在组件里，切回来原样恢复。
    -->
    <div
      v-if="hasSeason && season"
      v-show="panel === 'season'"
      class="bcd-season-panel"
      data-bcd-season-panel
    >
      <SeasonPanel ref="seasonPanelRef" :season="season" />
    </div>

    <!--
      稍后再看面板（第 172 轮）：自绘列表，切第一次时懒加载，之后 v-show 保留状态。
    -->
    <div
      v-if="watchLaterOpened"
      v-show="panel === 'watchLater'"
      class="bcd-watchlater-panel"
      data-bcd-watchlater-panel
    >
      <WatchLaterPanel
        ref="watchLaterPanelRef"
        :items="watchLater?.items ?? []"
        :total="watchLater?.total ?? 0"
        :status="watchLaterStatus"
        :reason="watchLaterReason"
        :refreshing="watchLaterRefreshing"
        @refresh="refreshWatchLater"
        @remove="removeWatchLater"
        @clear="clearWatchLaterItems"
      />
    </div>

    <!--
      自绘输入框：原生输入框在接管后拿不到（见 CommentComposer 顶部说明）。
      第 167 轮：二级页里**也保留**——此时它恒处于「回复根评论」态
      （reply-to 由 composerReplyTo 给出 root = parent = 根评论 rpid），
      一级列表里点某条评论的「回复」再切成针对那一条。
    -->
    <CommentComposer
      v-show="panel === 'comments'"
      ref="composerRef"
      :aid="aid"
      :reply-to="composerReplyTo"
      :can-cancel-reply="!isSubpage || replyTarget !== null"
      @posted="onPosted"
      @cancel-reply="cancelReply"
    />
    <!--
      点赞结果的局部提示（全局 toast 在页面 shadow 里，评论区看不到）。
      ⚠️ 不做淡入淡出：CSS transition 在页面 hidden（后台标签 / 最小化）时**不会推进**，
      实测 opacity 会一直停在 0、toast 等于没弹（第 163 轮真机踩到）。
      提示的可读性比 0.16s 的过渡重要，这里直接显示。
    -->
    <div v-if="likeToast" class="bcd-toast" role="status" aria-live="polite">
      {{ likeToast }}
    </div>
  </section>
</template>

<style scoped>
.bcd-list {
  position: relative; /* 第 163 轮：局部 toast 的定位基准 */
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  width: 100%;
  /* 第 133 轮：必须占满父级高度。
     原来只写 flex: 1 1 auto，切到「弹幕」标签后 .bcd-list__body 被 v-show 隐藏，
     整个 .bcd-list 塌成 22px（只剩 tab 栏），弹幕面板的 flex 剩余高度就是 0，
     fixed 覆盖层被定位成 0 高（真机 panel: 820x0）。 */
  height: 100%;
  min-height: 0;
}

/* 第 147 轮：排序做成胶囊分段控件，工具条与列表之间加一条分隔线 */
.bcd-list__toolbar {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 70%, transparent);
}

.bcd-list__sort {
  display: flex;
  gap: 2px;
  padding: 2px;
  background: var(--bew-fill-1);
  border-radius: 8px;
}

.bcd-list__tab {
  height: 24px;
  padding: 0 10px;
  font-size: 12.5px;
  line-height: 1;
  color: var(--bew-text-2);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}

.bcd-list__tab:hover {
  color: var(--bew-text-1);
  background: color-mix(in oklab, var(--bew-elevated) 70%, transparent);
}

.bcd-list__tab.is-active {
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
  background: var(--bew-elevated);
  box-shadow: 0 1px 2px rgb(0 0 0 / 8%);
}

.bcd-list__spacer {
  flex: 1 1 auto;
}

.bcd-list__total {
  font-size: 12px;
  color: var(--bew-text-3);
}

.bcd-list__tab:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.bcd-list__body {
  flex: 1 1 auto;
  min-height: 0;
  /* 底部留出发送区高度：发送区是 sticky 浮在滚动容器底部的，
     不留白的话最后一条评论会被它压住（第 112 轮真机截图可见） */
  padding: 0 12px 116px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

/* 第 163 轮：二级页里没有输入框，底部不需要 116px 的发送区留白 */
.bcd-list__body.is-subpage {
  padding-bottom: 16px;
}

.bcd-list__state {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  padding: 40px 0;
  text-align: center;
}

.bcd-list__state-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bew-text-2);
}

.bcd-list__state-text {
  font-size: 12.5px;
  color: var(--bew-text-3);
}

.bcd-list__retry {
  height: 28px;
  padding: 0 14px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  cursor: pointer;
  background: var(--bew-fill-1);
  border: 0;
  border-radius: 14px;
}

.bcd-list__retry--inline {
  height: 22px;
  padding: 0 10px;
  margin-left: 6px;
}

.bcd-list__skeletons {
  display: flex;
  flex-direction: column;
}

.bcd-list__skeleton {
  display: flex;
  gap: 12px;
  padding: 12px 4px;
  border-bottom: 1px solid var(--bew-fill-1);
}

.bcd-list__skeleton-avatar {
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  background: var(--bew-fill-1);
  border-radius: 50%;
}

.bcd-list__skeleton-lines {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 6px;
}

.bcd-list__skeleton-line {
  height: 12px;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bcd-list__skeleton-line.is-title {
  width: 30%;
}

.bcd-list__skeleton-line.is-short {
  width: 60%;
}

/* ===== 主面板切换：评论 / 弹幕（第 128 轮） ===== */
.bcd-panel-tabs {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
  align-items: center;
  padding: 8px 12px 0;
  border-bottom: 1px solid var(--bew-fill-1);
}

.bcd-panel-tab {
  position: relative;
  padding: 6px 2px;
  margin-right: 14px;
  font-size: var(--bew-fs-control, 14px);
  font-weight: 600;
  line-height: var(--bew-lh-snug, 1.4);
  color: var(--bew-text-3) !important;
  cursor: pointer;
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
}

.bcd-panel-tab:hover {
  color: var(--bew-text-2) !important;
}

.bcd-panel-tab.is-active {
  color: var(--bew-text-1) !important;
}

/* 选中态下划线（与评论区内部的排序 tab 区分开：主 tab 更粗） */
.bcd-panel-tab.is-active::after {
  content: "";
  position: absolute;
  right: 0;
  bottom: -1px;
  left: 0;
  height: 2px;
  background: var(--bew-theme-color, hsl(195 100% 42%));
  border-radius: 2px;
}

/* ===== 弹幕面板（第 158 轮：自绘表格式列表） ===== */
.bcd-danmaku-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  padding: 8px 12px 12px;
  overflow: hidden;
}

/* 三列栅格：时间 68px / 内容自适应 / 发送时间 106px */
.bcd-danmaku__row,
.bcd-danmaku__head,
.bcd-danmaku__skeleton {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr) 106px;
  gap: 8px;
  align-items: center;
}

/* —— 工具条 —— */
.bcd-danmaku__toolbar {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  padding: 0 0 8px;
  border-bottom: 1px solid var(--bew-fill-1);
}

.bcd-danmaku__count {
  flex: 0 0 auto;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
}

.bcd-danmaku__spacer {
  flex: 1 1 auto;
}

.bcd-danmaku__search {
  display: flex;
  flex: 0 1 220px;
  gap: 4px;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  background: var(--bew-fill-1);
  border: 1px solid transparent;
  border-radius: var(--bew-radius-sm, 8px);
}

.bcd-danmaku__search.is-active,
.bcd-danmaku__search:focus-within {
  border-color: var(--bew-border-color);
  background: var(--bew-elevated);
}

.bcd-danmaku__search-icon {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--bew-text-3);
}

.bcd-danmaku__search-input {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12.5px;
  color: var(--bew-text-1);
  background: transparent;
  border: 0;
  outline: none;
}

.bcd-danmaku__search-input::placeholder {
  color: var(--bew-text-3);
}

.bcd-danmaku__search-clear {
  flex: 0 0 auto;
  padding: 0 2px;
  font-size: 14px;
  line-height: 1;
  color: var(--bew-text-3);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 4px;
}

.bcd-danmaku__search-clear:hover {
  color: var(--bew-text-1);
}

.bcd-danmaku__refresh {
  flex: 0 0 auto;
  height: 26px;
  padding: 0 12px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  cursor: pointer;
  background: var(--bew-fill-1);
  border: 0;
  border-radius: 13px;
}

.bcd-danmaku__refresh:hover:not(:disabled) {
  color: var(--bew-text-1);
  background: var(--bew-elevated);
}

.bcd-danmaku__refresh:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

/* —— 滚动容器：撑满剩余高度，内部自己滚 —— */
.bcd-danmaku__scroll {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  margin-top: 4px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

/* —— 表头 sticky —— */
.bcd-danmaku__head {
  position: sticky;
  top: 0;
  z-index: 1;
  flex: 0 0 auto;
  padding: 6px 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--bew-text-3);
  background: var(--bew-bg);
  border-bottom: 1px solid var(--bew-border-color);
}

.bcd-danmaku__cell {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bcd-danmaku__cell.is-time {
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.bcd-danmaku__cell.is-sent {
  font-variant-numeric: tabular-nums;
  color: var(--bew-text-3);
  text-align: right;
}

.bcd-danmaku__body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
}

/* —— 行 —— */
.bcd-danmaku__row {
  flex: 0 0 auto;
  padding: 5px 4px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 55%, transparent);
}

/* 斑马纹（第 158 轮可选加分项）：用极淡的填充色，暗色下自动跟随令牌 */
.bcd-danmaku__row.is-odd {
  background: color-mix(in oklab, var(--bew-fill-1) 40%, transparent);
}

.bcd-danmaku__row:hover {
  color: var(--bew-text-1);
  background: color-mix(in oklab, var(--bew-fill-1) 90%, transparent);
}

.bcd-danmaku__row .is-content {
  color: var(--bew-text-1);
}

/* 时间列是按钮：等宽数字 + 下划线暗示可点，去掉原生 button 外观 */
.bcd-danmaku__time {
  padding: 0;
  font-family: ui-monospace, sfmono-regular, "SF Mono", menlo, consolas, monospace;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--bew-theme-color, hsl(195 100% 42%));
  text-align: right;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 4px;
  text-decoration: underline;
  text-decoration-color: transparent;
  text-underline-offset: 2px;
}

.bcd-danmaku__time:hover {
  text-decoration-color: currentcolor;
}

/* 键盘可达：Tab 到时间列时显示焦点环 */
.bcd-danmaku__time:focus-visible,
.bcd-danmaku__refresh:focus-visible,
.bcd-danmaku__retry:focus-visible,
.bcd-danmaku__search-clear:focus-visible,
.bcd-danmaku__search-input:focus-visible {
  outline: 2px solid var(--bew-theme-color, hsl(195 100% 42%));
  outline-offset: 2px;
}

/* —— 骨架 —— */
.bcd-danmaku__skeletons {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  padding-top: 10px;
  overflow: hidden;
}

.bcd-danmaku__skeleton {
  flex: 0 0 auto;
  padding: 6px 4px;
}

.bcd-danmaku__skeleton-cell {
  height: 12px;
  background: var(--bew-fill-1);
  border-radius: 4px;
}

.bcd-danmaku__skeleton-cell.is-time {
  width: 40px;
  margin-left: auto;
}

.bcd-danmaku__skeleton-cell.is-sent {
  width: 78px;
  margin-left: auto;
}

/* —— 三态 —— */
.bcd-danmaku__state {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 40px 0;
  text-align: center;
}

.bcd-danmaku__state-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bew-text-2);
}

.bcd-danmaku__state-text {
  max-width: 320px;
  font-size: 12.5px;
  color: var(--bew-text-3);
  overflow-wrap: anywhere;
}

.bcd-danmaku__retry {
  height: 28px;
  padding: 0 16px;
  font-size: 12.5px;
  color: var(--bew-text-2);
  cursor: pointer;
  background: var(--bew-fill-1);
  border: 0;
  border-radius: 14px;
}

.bcd-danmaku__retry:hover {
  color: var(--bew-text-1);
  background: var(--bew-elevated);
}

/* ===== 合集面板（第 170 轮） ===== */
/* 只做「占满剩余高度 + 内部滚动」的容器；视觉全部在 SeasonPanel.vue 里 */
.bcd-season-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

/* ===== 稍后再看面板（第 172 轮） ===== */
/* 同上：容器只负责占满剩余高度 + 内部滚动，视觉全部在 WatchLaterPanel.vue 里 */
.bcd-watchlater-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

/* ===== 楼中楼二级页 + 局部 toast（第 163 轮） ===== */

/* 二级页顶部：返回按钮 + 「回复 @某某」+ 条数 */
.bcd-subpage__head {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  padding: 10px 12px;
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 70%, transparent);
}

.bcd-subpage__back {
  flex: 0 0 auto;
  padding: 0;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%))) !important;
  cursor: pointer;
  background: transparent !important;
  background-image: none !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}

.bcd-subpage__back:hover {
  text-decoration: underline;
}

.bcd-subpage__back:focus-visible,
.bcd-subpage__more:focus-visible {
  outline: 2px solid var(--bew-theme-color, hsl(195 100% 42%));
  outline-offset: 2px;
}

.bcd-subpage__title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 12.5px;
  color: var(--bew-text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bcd-subpage__count {
  flex: 0 0 auto;
  margin-left: auto;
  font-size: 12px;
  color: var(--bew-text-3);
}

.bcd-subpage {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* 二级页里的楼中楼条目：左侧一条淡竖线表明层级，不再套灰底卡片 */
.bcd-subpage__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 0 0 14px;
  margin: 0;
  list-style: none;
  border-left: 2px solid color-mix(in oklab, var(--bew-fill-2) 85%, transparent);
}

.bcd-subpage__item {
  min-width: 0;
}

.bcd-subpage__hint {
  padding: 16px 0;
  font-size: 12.5px;
  color: var(--bew-text-3);
  text-align: center;
}

/* 局部 toast：贴评论面板底部（不被输入框盖住） */
.bcd-toast {
  position: absolute;
  bottom: 96px;
  left: 50%;
  z-index: 3;
  padding: 6px 14px;
  font-size: 12.5px;
  color: var(--bew-text-1);
  white-space: nowrap;
  pointer-events: none;
  background: var(--bew-elevated, #fff);
  border: 1px solid var(--bew-border-color);
  border-radius: 999px;
  box-shadow: var(--bew-shadow-1);
  transform: translateX(-50%);
}

.bcd-list__sentinel {
  height: 1px;
}

.bcd-list__hint {
  padding: 12px 0;
  font-size: 12.5px;
  color: var(--bew-text-3);
  text-align: center;
}
</style>
