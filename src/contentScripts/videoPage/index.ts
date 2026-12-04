/**
 * 视频播放页增强入口。
 *
 * 由 contentScripts/index.ts 调用 setupVideoPage() / teardownVideoPage()。
 * 本模块只服务「原生 B 站播放页」：页面本身仍由 B 站渲染，我们只在其上叠加
 * 一个独立 shadow root 的增强层（影院模式 / 迷你播放器 / 快捷键 / 紧凑信息栏）。
 */
import type { App } from 'vue'
import type { SelectionContext } from './dom'
import type { SelectionItemView } from './state'

import { createApp, watch } from 'vue'

import { settings } from '~/logic'
import { isInIframe } from '~/utils/main'

import { hasNativeOverlay, mountNativeOverlay, unmountNativeOverlay } from '../nativeOverlay'
import {
  advanceToNextItem,
  clearStagePlaceholder,
  clearToastTimer,
  isMiniRestoreSuppressed,
  readStoredAutoplay,
  setCompact,
  setMini,
} from './actions'
import { setupAdGuard, teardownAdGuard } from './adGuard'
import { restoreCommentColumn, setupCommentColumn, syncCommentColumn } from './commentColumn'
import { isCommentDrawnActive, setupCommentDrawn, syncCommentDrawn, teardownCommentDrawn } from './commentDrawn'
import { setupCommentList, syncCommentList } from './commentList'
import { getCommentStyleStat, setupComments, syncComments } from './comments'
import PlaylistPanel from './components/PlaylistPanel.vue'
import VideoPageOverlay from './components/VideoPageOverlay.vue'
import { setupDescPanel, syncDescPanel } from './descPanel'
import { refreshDescPopover, setupDescPopover, teardownDescPopover } from './descPopover'
import {
  clearPlayerStage,
  getNativePlaybackKind,
  getPlayerWrapEl,
  getSelectionContext,
  getSelectionItemTitle,
  getUploaderName,
  getVideoEl,
  getVideoTitle,
  hasEpisodeNavigation,

  isDanmakuEnabled,
  isNativeMiniPlayerActive,
  isNativeVideoPage,
  markPlayerStage,
} from './dom'
import { clearFixedLayout, setupFixedLayout, syncFixedLayout } from './fixedLayout'
import { setupInfoBar, syncInfoBar } from './infoBar'
import { setupVideoFit } from './layout'
import { syncPlayerScreenMode, teardownPlayerScreenMode } from './playerMode'
import { clearPlaylistPageAdaptation, syncPlaylistPageAdaptation } from './playlistPage'
import selectionPanelCss from './playlistPanel.shadow.scss?inline'
import { bindRailHost, railState, syncRecommendRail, teardownRecommendRail } from './recommendRail'
import { setupShortcuts } from './shortcuts'
import { setupSplitter, syncSplitter } from './splitter'
import { resetUiState, ui } from './state'
import { setupTagsBar, syncTagsBar } from './tagsBar'
import { setupToolbar, syncToolbar } from './toolbar'
import { refreshToolbarActions, setupToolbarActions, teardownToolbarActions } from './toolbarActions'
import { setupUpCard, syncUpCard } from './upCard'
import shadowCss from './videoPage.shadow.scss?inline'

const HOST_ID = 'bewly-video-page'

/** 播放列表面板：独立浮层 host，探测不到播放列表时整个 host 不存在 */
const SELECTION_HOST_ID = 'bewly-video-selection'

/** 页面滚动超过这个距离后出现紧凑信息栏 */
const COMPACT_THRESHOLD = 160
/**
 * 播放器底部低于这个位置时收成迷你播放器。
 *
 * 真实 B 站播放页的 `.left-container` 是 `position: sticky`，播放器会被吸附在顶部、
 * 永远保留一截可见（实测底边停在约 75px），所以不能等它完全滚出视口才触发。
 * 这里改成「只剩顶部一条」就收起，既适配 sticky 布局，也兼容普通文档流（底边会变成负数）。
 */
const MINI_ENTER_BOTTOM = 140
/** 迷你播放器状态下向上滚回这么多像素才还原（滞回，避免边界抖动） */
const MINI_RESTORE_MARGIN = 160
/** 播放器状态轮询间隔 */
const SYNC_INTERVAL = 500

/**
 * 单拍同步里的「功能同步」统一包装。
 *
 * 第 36 轮真机回归：某个功能同步抛异常 → 整个 `sync()` 中断 → 固定布局那一步没执行
 * → 页面滚动 → B 站评论区懒加载不触发 → 评论组件不渲染。这里逐个隔离，布局永远能跑完。
 */
function safeSync(label: string, fn: () => void): void {
  try {
    fn()
  }
  catch (error) {
    // 第 48 轮：打印堆栈，真机 console 能直接看到是哪个模块 / 哪一步失败
    console.warn(`[Bewly] ${label} failed:`, error instanceof Error
      ? (error.stack ?? error.message)
      : error)
  }
}

/**
 * 单拍同步的「带返回值」版本：异常时返回 undefined，不影响后续步骤。
 *
 * 第 110 轮：同步自绘评论区需要知道它当前是 active 还是 off，
 * 才能决定要不要让上一版自绘列表（commentList.ts）让位。
 */
function safeSyncResult<T>(label: string, fn: () => T): T | undefined {
  try {
    return fn()
  }
  catch (error) {
    console.warn(`[Bewly] ${label} failed:`, error instanceof Error
      ? (error.stack ?? error.message)
      : error)
    return undefined
  }
}

/** 上次写入 title 属性的元素与文本：只在标题变化时写，避免每拍改属性 */
let titledElement: HTMLElement | null = null
let titledText = ''

/**
 * 视频标题补 `title` 属性（第 34 轮）。
 *
 * 标题在固定布局里被 2 行截断（native-style 的 typography 段），截断后用户看不到全文，
 * 这里把完整标题写到原生 `title` 上，悬浮即可查看。
 * 只在「元素或文本变化」时写，避免 500ms 拍里反复触发属性变更 / 重排。
 */
function syncVideoTitleAttribute(): void {
  const el = document.querySelector<HTMLElement>('#viewbox_report .video-title')
  if (!el) {
    titledElement = null
    titledText = ''
    return
  }
  const text = (el.textContent ?? '').trim()
  if (!text)
    return
  if (el === titledElement && text === titledText)
    return
  titledElement = el
  titledText = text
  el.title = text
}

let hostEl: HTMLDivElement | null = null

let vueApp: App | null = null
let disposeShortcuts: (() => void) | null = null
let disposeComments: (() => void) | null = null
let disposeCommentColumn: (() => void) | null = null
let disposeFixedLayout: (() => void) | null = null
let disposeVideoFit: (() => void) | null = null
let disposeSplitter: (() => void) | null = null
/** 自绘信息栏（第 78 轮阶段 1）：挂载时返回 teardown */
let disposeInfoBar: (() => void) | null = null
/** 自绘标签行（第 79 轮 2a） */
let disposeTagsBar: (() => void) | null = null
/** 自绘 UP 卡（第 79 轮 2b） */
let disposeUpCard: (() => void) | null = null
/** 自绘工具栏 / 简介 / 评论区（第 80 轮阶段 3） */
let disposeToolbar: (() => void) | null = null
let disposeDescPanel: (() => void) | null = null
let disposeCommentList: (() => void) | null = null

/**
 * 视口过窄（含极端 iframe 预览）时是否处于降级状态。
 *
 * 第 43 轮曾用 `isInIframe()` 一刀切禁用全部自定义布局；第 48 轮改为**按 iframe 自身视口判断**：
 * 抽屉里的 `window.innerWidth/innerHeight` 就是 iframe 尺寸，正常尺寸下照常启用固定布局，
 * 只有极窄（<900×600）才退回「只保留评论增强 + 广告清理」。
 */
const DEGRADE_MIN_WIDTH = 900
const DEGRADE_MIN_HEIGHT = 600
let viewportDegraded = false

function shouldDegradeForViewport(): boolean {
  return window.innerWidth < DEGRADE_MIN_WIDTH || window.innerHeight < DEGRADE_MIN_HEIGHT
}

/**
 * 进入 iframe 降级：把可能已经写入过的布局 / 轨道 / 工具栏全部还原。
 *
 * 触发场景：正常播放页先挂载、随后被放进 iframe（少见，但 teardown 必须能还原）。
 */
function degradeForNarrowViewport(): void {
  if (disposeShortcuts) {
    disposeShortcuts()
    disposeShortcuts = null
  }
  if (disposeCommentColumn) {
    disposeCommentColumn()
    disposeCommentColumn = null
  }
  restoreCommentColumn()
  if (disposeFixedLayout) {
    disposeFixedLayout()
    disposeFixedLayout = null
  }
  clearFixedLayout()
  // 第 119 轮：**窄屏降级时不再拆掉「按视口铺满」布局**。
  //
  // 原来这里会 disposeVideoFit()，导致 565×1397 这类窄视口下：
  //   mount() 先把 layout 挂上 → syncViewportDegradation() 判定降级 →
  //   degradeForNarrowViewport() 又把它拆掉 → 页面回到原生 4945px 高 / 1080px 宽的滚动页。
  // 真机诊断证据：`dataset.bewlyFitDbg` 显示 ok=true/mode=stacked，但 `fit` 为 false、
  // 注入的 `#bewly-video-fit-page` 样式也被移除（clearApplied 未触发 → 是这条路径）。
  // 铺满布局自己会在极端视口给 ok=false，不需要降级逻辑再兜一层。
  if (disposeSplitter) {
    disposeSplitter()
    disposeSplitter = null
  }
  if (disposeInfoBar) {
    disposeInfoBar()
    disposeInfoBar = null
  }
  if (disposeTagsBar) {
    disposeTagsBar()
    disposeTagsBar = null
  }
  if (disposeUpCard) {
    disposeUpCard()
    disposeUpCard = null
  }
  if (disposeToolbar) {
    disposeToolbar()
    disposeToolbar = null
  }
  if (disposeDescPanel) {
    disposeDescPanel()
    disposeDescPanel = null
  }
  if (disposeCommentList) {
    disposeCommentList()
    disposeCommentList = null
  }
  teardownToolbarActions()
  teardownDescPopover()
  teardownRecommendRail()
  teardownPlayerScreenMode()
  if (ui.mini)
    setMini(false)
}

/** 退出 iframe 降级：恢复被跳过的功能 */
function restoreAfterNarrowViewport(): void {
  setupDescPopover()
  setupToolbarActions()
  if (!disposeCommentColumn)
    disposeCommentColumn = setupCommentColumn()

  if (!disposeFixedLayout)
    disposeFixedLayout = setupFixedLayout()
  if (!disposeSplitter)
    disposeSplitter = setupSplitter()
  if (!disposeInfoBar)
    disposeInfoBar = setupInfoBar()
  if (!disposeTagsBar)
    disposeTagsBar = setupTagsBar()
  if (!disposeUpCard)
    disposeUpCard = setupUpCard()
  if (!disposeToolbar)
    disposeToolbar = setupToolbar()
  if (!disposeDescPanel)
    disposeDescPanel = setupDescPanel()
  if (!disposeCommentList && !isCommentDrawnActive())
    disposeCommentList = setupCommentList()

  // 第 80 轮阶段 3：自绘工具栏 / 简介 / 评论区（只读）
  if (!viewportDegraded)
    disposeToolbar = setupToolbar()
  if (!viewportDegraded)
    disposeDescPanel = setupDescPanel()
  // 第 110 轮：自绘评论区已接管时不再启动上一版自绘列表（否则页面会出现两条评论列表）
  if (!viewportDegraded && !isCommentDrawnActive())
    disposeCommentList = setupCommentList()

  if (!isInIframe() && settings.value.videoPageShortcuts && !disposeShortcuts)
    disposeShortcuts = setupShortcuts()
}

/**
 * 每拍重算 iframe 状态（第 43 轮）。
 *
 * 抽屉随时可能被打开 / 关闭，所以不做一次性判断；只在状态变化时动作，避免每拍抖动。
 */
function syncViewportDegradation(): void {
  const degraded = shouldDegradeForViewport()
  if (degraded === viewportDegraded)
    return
  viewportDegraded = degraded
  if (degraded)
    degradeForNarrowViewport()
  else
    restoreAfterNarrowViewport()
}
let stopSettingsWatch: (() => void) | null = null
let syncTimer: number | null = null
let scrollFrame = 0
let miniEnteredAt = 0
/** 上一次标记的播放器舞台元素（避免每拍都写 DOM 属性） */
let stageEl: HTMLElement | null = null
/** 已绑定 ended 事件的 video 元素（播放器会换，需要重绑） */
let boundVideoEl: HTMLVideoElement | null = null
let boundEndedHandler: (() => void) | null = null
/** ended 后的延时（让 B 站自己的 ended 处理先跑完） */
let endedTimer: number | null = null
/** 自动连播偏好是否已经从 sessionStorage 还原过 */
let autoplayPreferenceLoaded = false

/** URL 就绪监听：iframe about:blank / srcdoc / SPA 路由切换时，URL 变成视频页后补挂（第 49 轮） */
let mountRetryTimer: number | null = null
let disposeMountRetryWatcher: (() => void) | null = null

function stopMountRetry(): void {
  if (mountRetryTimer !== null) {
    window.clearInterval(mountRetryTimer)
    mountRetryTimer = null
  }
  if (disposeMountRetryWatcher) {
    disposeMountRetryWatcher()
    disposeMountRetryWatcher = null
  }
}

/**
 * 等待「URL 变成视频播放页」后再补跑 mount（第 49 轮）。
 *
 * 触发场景（首页空格预览的 iframe 抽屉最典型）：
 * - `match_about_blank` 让 content script 在 iframe 还是 `about:blank` 时就注入，
 *   此时 `isNativeVideoPage()` 为 false，旧实现直接 return 且**再也没有重试** → 宿主不存在、布局不生效；
 * - 抽屉先建空白 iframe 再设 `src`（或 `srcdoc` / SPA 改 URL）时同理。
 *
 * 这里 500ms 轮询 + popstate/hashchange 立即触发，URL 一变成视频页就 mount，成功后自动停表。
 */
function startMountRetry(): void {
  if (mountRetryTimer !== null || hostEl)
    return

  const tryMount = () => {
    if (hostEl) {
      stopMountRetry()
      return
    }
    if (!isNativeVideoPage())
      return
    stopMountRetry()
    if (!document.body)
      return
    mount()
  }

  mountRetryTimer = window.setInterval(tryMount, 500)
  window.addEventListener('popstate', tryMount)
  window.addEventListener('hashchange', tryMount)
  disposeMountRetryWatcher = () => {
    window.removeEventListener('popstate', tryMount)
    window.removeEventListener('hashchange', tryMount)
  }
}

export function setupVideoPage(): void {
  if (hostEl)
    return
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => setupVideoPage(), { once: true })
    return
  }
  if (!isNativeVideoPage()) {
    // 第 49 轮：不再直接放弃，等 URL 变成视频页后补挂（iframe 抽屉 / about:blank 场景）
    startMountRetry()
    return
  }
  mount()
}

export function teardownVideoPage(): void {
  stopMountRetry()
  unmount()
}

function mount(): void {
  // 第 49 轮：iframe 早期注入（about:blank / srcdoc）时，contentScripts/index.ts 顶层的
  // `isSupportedPages() || isSupportedIframePages()` 判定为 false，会**跳过** bewly-design 类与
  // adaptedStyles 的 videoPage 类；之后 URL 变成视频页也不会重跑那段逻辑。
  // 页面级 CSS 全部以 `html.bewly-design.videoPage...` 为前缀，缺类 = 布局变量写了但视觉不生效。
  // 这里在 mount 时补齐（与主流程条件一致：仅当用户开启「适配其它页面样式」时加 bewly-design）。
  if (settings.value.adaptToOtherPageStyles)
    document.documentElement.classList.add('bewly-design')
  document.documentElement.classList.add('videoPage')

  hostEl = document.createElement('div')
  hostEl.id = HOST_ID

  const shadow = hostEl.attachShadow({ mode: 'open' })
  const styleEl = document.createElement('style')
  styleEl.textContent = shadowCss
  shadow.appendChild(styleEl)

  const mountPoint = document.createElement('div')
  shadow.appendChild(mountPoint)
  document.body.appendChild(hostEl)
  // 推荐轨道需要按可见性临时打开宿主命中（见 recommendRail/index.ts 的注释）
  bindRailHost(hostEl)

  vueApp = createApp(VideoPageOverlay)
  vueApp.mount(mountPoint)

  // iframe 内（首页空格预览的抽屉）整体降级（第 43 轮）：
  // 抽屉视口远小于整页，fixedLayout / commentColumn / 轨道 / 工具栏都按整页视口分配，
  // 在抽屉里必然挤压错乱 —— 这里不 setup 这些功能，只保留评论增强与广告清理。
  viewportDegraded = shouldDegradeForViewport()
  // 第 119 轮：按视口铺满版式 —— **放在 mount() 最前面**。
  //
  // 原来在 mount() 末尾（第 481 行），而 565×1397 这类窄视口下 mount() 中途会抛错，
  // 整条 setup 链在到达那一行之前就断了（真机实测：`setupVideoFit` 里的诊断一条都没写进
  // `documentElement.dataset`，同批次的 infoBar / fixedLayout 也确实没生效）。
  // 挪到最前面后不受后续任何 setup 抛错影响；computeLayout 自己会在极端视口给 ok=false。
  disposeVideoFit = setupVideoFit()

  // 快捷键在 iframe 内也会和外层抽屉抢空格 / 方向键，一并关闭。
  if (!viewportDegraded && !isInIframe() && settings.value.videoPageShortcuts)
    disposeShortcuts = setupShortcuts()

  // 评论区增强（排序 / 只看 UP / 长评论折叠）：没有评论区时组件自身不渲染
  disposeComments = setupComments()

  // 第 110 轮：自绘评论区（接口 /x/v2/reply + 完全自绘）。
  // 异步探测：拿得到 aid 与第一页评论才接管；任何一步失败都**完全不碰原生 DOM**，
  // 下面的 commentList（上一版自绘）继续按原逻辑工作，e2e 的合同页也照旧走原生。
  void setupCommentDrawn()

  // 真机诊断（第 34 轮）：**读 DOM 属性**，因为 content script 在 isolated world，
  // 给 window 赋的函数页面控制台看不到。
  //   document.documentElement.dataset.bewlyCommentsStyle  → 形如 "2/2;fs=14px"
  // window 钩子保留给 content script 自身调试用。
  ;(window as unknown as Record<string, unknown>).__bewlyCommentsStyleStat = getCommentStyleStat

  if (!viewportDegraded) {
    // 简介收拢为工具栏按钮 + 自绘 tooltip（第 32 轮）：没有简介时自身不注入
    setupDescPopover()

    // 工具栏原生入口「选集 / 快捷键」（第 33 轮）：把右下角浮动按钮挪进原生工具栏
    setupToolbarActions()
    // 评论区移到播放器右侧、与播放器同高（第 27 轮）：找不到结构 / 窄屏会自动回退
    disposeCommentColumn = setupCommentColumn()
  }

  // 广告清理（第 28 轮）：CSS 清单 + MutationObserver 兜底动态插入
  setupAdGuard()

  // 第 78 轮阶段 1：自绘信息栏（标题 + meta）。渲染成功才隐藏原生节点，读不到数据自动回退。
  if (!viewportDegraded)
    disposeInfoBar = setupInfoBar()

  // 第 79 轮阶段 2：自绘标签行 + UP 卡。
  // 注意 setup 必须在这里调用（不能只在 restoreAfterNarrowViewport 里）——
  // setupUpCard() 内部负责 startBridge() 装数据桥监听，漏掉就会永远拿不到 owner.face。
  if (!viewportDegraded) {
    disposeTagsBar = setupTagsBar()
    disposeUpCard = setupUpCard()
  }

  // 固定单页布局（第 28 轮）：窗口太小 / 番剧页 / 迷你态会自动回退到原生可滚动布局。
  // iframe 内不启用（抽屉视口不是整页视口）。
  if (!viewportDegraded)
    disposeFixedLayout = setupFixedLayout()

  // 第 113 轮：按视口铺满版式（铺满画面 / 无页面滚动 / 推荐轨道置底）。
  // 全部效果挂在 html.bewly-video-fit 上：compute 给 ok=false 时不接管，
  // 去掉这个类即完整回退到旧布局（fixedLayout.ts 一行未改）。
  // 第 113 轮：按视口铺满版式 —— **暂不启用**。
  //
  // 宽屏已有正面效果（1920×1080 / 1280×800 实测 scrollHeight==clientHeight、
  // scrollWidth==clientWidth，无页面滚动），但还有两个未修的问题：
  //   ① 窄屏（<1280）compute 给 ok=false → 完全不接管，页面仍是原生滚动（565×1397 实测
  //      scrollHeight 4945 / clientHeight 1391、scrollWidth 1080 / clientWidth 559）；
  //   ② 接线后 2 个既有 e2e 红：
  //      - 「滚动后收成迷你浮窗，P 还原」（html 缺 bewly-video-mini）
  //      - 「窄屏切到上下分区」（评论列 columnVisible=false）
  // 模块（videoPage/layout/**）保留，修好这两点后把下面一行放开即可。

  // 播放器 / 评论区分隔条（第 46 轮）：iframe 降级时不渲染
  if (!viewportDegraded)
    disposeSplitter = setupSplitter()

  window.addEventListener('scroll', handleScroll, { passive: true })
  window.addEventListener('resize', handleScroll, { passive: true })

  // 先同步一次（打舞台标记 / 探测集数列表），再恢复影院模式
  sync()

  // 设置页可能在播放页打开期间修改开关，这里实时响应（设置存在浏览器存储里，跨上下文同步）
  stopSettingsWatch = watch(
    () => [
      settings.value.videoPageShortcuts,
      settings.value.videoPageMiniPlayer,
      settings.value.videoPageRecommendRail,
      settings.value.videoPageFixedLayout,
    ] as const,
    ([shortcutsEnabled, miniEnabled, recommendRailEnabled]) => {
      // 推荐轨道开关：关掉时立刻还原原生列表
      if (!recommendRailEnabled)
        syncRecommendRail({ enabled: false })
      if (!isInIframe() && shortcutsEnabled && !disposeShortcuts) {
        disposeShortcuts = setupShortcuts()
      }
      else if (!shortcutsEnabled && disposeShortcuts) {
        disposeShortcuts()
        disposeShortcuts = null
      }

      // 关掉迷你播放器时立刻还原
      if (!miniEnabled && ui.mini)
        setMini(false)

      updateScrollState()
      safeSync('syncRecommendRail', () => syncRecommendRail({ enabled: settings.value.videoPageRecommendRail }))
      // 固定布局开关：立刻生效 / 立刻还原（iframe 内不写布局）
      if (!viewportDegraded)
        syncFixedLayout()
    },
  )

  // 自动连播默认关，只在同一标签页里记忆用户的开启状态
  if (ui.selectionNav)
    restoreAutoplayPreference()

  syncTimer = window.setInterval(sync, SYNC_INTERVAL)
  updateScrollState()
}

function unmount(): void {
  stopMountRetry()
  if (!hostEl)
    return

  if (syncTimer !== null) {
    window.clearInterval(syncTimer)
    syncTimer = null
  }
  if (scrollFrame) {
    window.cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
  }
  if (stopSettingsWatch) {
    stopSettingsWatch()
    stopSettingsWatch = null
  }
  if (disposeShortcuts) {
    disposeShortcuts()
    disposeShortcuts = null
  }
  // 第 119 轮：铺满版式必须在卸载时拆掉（原来只在窄屏降级路径里拆，
  // 离开视频页时布局残留 —— lint 也因此报 disposeVideoFit 只赋值不使用）
  if (disposeVideoFit) {
    disposeVideoFit()
    disposeVideoFit = null
  }
  if (disposeComments) {
    disposeComments()
    disposeComments = null
  }
  // 第 172 轮：先拆评论区搬运（它会用别名找右列），再摘别名，顺序不能反
  if (disposeCommentColumn) {
    disposeCommentColumn()
    disposeCommentColumn = null
  }
  clearPlaylistPageAdaptation()
  // 第 110 轮：自绘评论区（接口版）卸载并还原原生列表样式
  teardownCommentDrawn()
  // 第 33 轮 wrap 版本：简介按钮被移进 #bewly-toolbar-actions wrapper，
  // 所以先拆 toolbar（它会把简介按钮放回 wrapper 原位、再整体移除 wrapper），
  // 然后再拆 descPopover（移除按钮本身）。顺序反过来也不会漏清理，但会少一次「放回原位」。
  teardownToolbarActions()
  teardownPlayerScreenMode()
  teardownDescPopover()
  if (disposeFixedLayout) {
    disposeFixedLayout()
    disposeFixedLayout = null
  }
  if (disposeSplitter) {
    disposeSplitter()
    disposeSplitter = null
  }
  if (disposeInfoBar) {
    disposeInfoBar()
    disposeInfoBar = null
  }
  if (disposeTagsBar) {
    disposeTagsBar()
    disposeTagsBar = null
  }
  if (disposeUpCard) {
    disposeUpCard()
    disposeUpCard = null
  }
  if (disposeToolbar) {
    disposeToolbar()
    disposeToolbar = null
  }
  if (disposeDescPanel) {
    disposeDescPanel()
    disposeDescPanel = null
  }
  if (disposeCommentList) {
    disposeCommentList()
    disposeCommentList = null
  }
  teardownAdGuard()

  window.removeEventListener('scroll', handleScroll)
  window.removeEventListener('resize', handleScroll)

  teardownRecommendRail()

  unbindVideoEnded()
  if (endedTimer !== null) {
    window.clearTimeout(endedTimer)
    endedTimer = null
  }
  document.documentElement.classList.remove('bewly-video-mini')
  delete document.documentElement.dataset.bewlyVideoDensity
  viewportDegraded = false
  document.documentElement.style.removeProperty('--bvp-mini-placeholder')
  clearStagePlaceholder()
  clearPlayerStage()
  stageEl = null
  unmountSelectionOverlay()
  clearToastTimer()

  if (vueApp) {
    vueApp.unmount()
    vueApp = null
  }

  bindRailHost(null)
  hostEl.remove()
  hostEl = null
  resetUiState()
}

/** 轮询同步播放器与页面状态（播放器是异步渲染的，且会随分 P 切换被替换） */
function sync(): void {
  if (!hostEl)
    return

  const kind = getNativePlaybackKind()
  if (kind === 'none') {
    teardownVideoPage()
    // 第 49 轮：本页暂时不是视频页，但可能稍后变成（iframe 抽屉 / SPA 跳转）→ 继续等 URL 就绪
    startMountRetry()
    return
  }

  ui.isBangumi = kind === 'bangumi'

  // 第 52 轮：视频页密度（relaxed / comfortable / compact）→ html 属性，页面与 shadow 用属性选择器覆盖间距令牌。
  // 每拍同步、值不变不写；密度只改间距不改字号（字阶是另一套体系）。
  {
    const density = settings.value.videoPageDensity || 'comfortable'
    if (document.documentElement.dataset.bewlyVideoDensity !== density)
      document.documentElement.dataset.bewlyVideoDensity = density
  }

  // iframe 内（抽屉预览）整体降级：每拍重算，抽屉开 / 关都能正确切换（第 43 轮）。
  safeSync('syncViewportDegradation', syncViewportDegradation)

  if (document.hidden)
    return

  const video = getVideoEl()
  const wrap = getPlayerWrapEl()

  ui.ready = Boolean(video && wrap)

  // 舞台标记只在元素变化时写一次：番剧页的影院 / 迷你布局靠这个属性命中
  if (wrap !== stageEl) {
    stageEl = wrap
    markPlayerStage(wrap)
  }

  // iframe 内只保留「不写布局」的增强（评论折叠按钮 / 只看 UP / 登录入口），
  // 其余固定布局、轨道、工具栏、播放器模式一律不写入。
  if (viewportDegraded) {
    // 第 172 轮：降级路径同样需要别名（评论区搬运在下面会用到右列锚点）
    safeSync('syncPlaylistPageAdaptation', syncPlaylistPageAdaptation)
    safeSync('syncComments', syncComments)
    // 第 123 轮：**降级路径也要同步评论区搬运**。
    // 原来这里直接 return，导致下面第 780 行的 syncCommentColumn 永远不执行 ——
    // 而铺满布局的 stacked 模式已经把下方 846px 留给「右列」，
    // #commentapp 却还留在 467px 的左列里被压成 0 高（用户看到「评论区不见了」）。
    // commentColumn 自己会在 shouldEnable 里判断宽度（bewly-video-fit 时门槛 400）。
    safeSync('syncCommentColumn', syncCommentColumn)
    return
  }

  // 番剧 / 电影才有集数列表；没有时切集快捷键与帮助项都隐藏
  ui.episodeNav = kind === 'bangumi' && hasEpisodeNavigation()

  // 选集（播放列表 / 分P）：没有选集结构时面板、快捷键、自动连播全部不出现
  // 三类页面互斥：番剧页走集数列表，/list/* 走播放列表，普通多P 视频走分P
  syncSelectionState(kind === 'video'
    ? getSelectionContext()
    : null)

  // 播放器可能被分 P / 换集替换，ended 监听需要跟着重绑
  bindVideoEnded()

  if (video) {
    ui.currentTime = Number.isFinite(video.currentTime)
      ? video.currentTime
      : 0
    ui.duration = Number.isFinite(video.duration)
      ? video.duration
      : 0
    ui.muted = video.muted
    ui.paused = video.paused
  }

  // 赋值相同字符串不会触发 Vue 更新，这里可以直接每拍刷新
  ui.title = getVideoTitle()
  ui.upName = getUploaderName()
  // 标题 2 行截断后补全文提示（第 34 轮）
  syncVideoTitleAttribute()
  ui.danmakuOn = isDanmakuEnabled()

  // 播放器显示模式（第 37 轮）：网页全屏 / 宽屏 / 普通。必须先于轨道与布局同步，
  // 让 rail 决定是否渲染、fixedLayout 决定是否给右列留位置。
  const modeChanged = syncPlayerScreenMode()

  // 推荐视频轨道（第 27 轮）：读不到卡片时内部会保持原生列表不动
  safeSync('syncRecommendRail', () => syncRecommendRail({ enabled: settings.value.videoPageRecommendRail }))
  const railVisible = Boolean(railState.placement && railState.cards.length)
  if (ui.recommendRailVisible !== railVisible)
    ui.recommendRailVisible = railVisible

  // 第 172 轮：播放列表型页面（/list/watchlater、/list/ml…）用的是
  // `.playlist-container--left/right` 而不是 `.left-container / .right-container`。
  // 这里先补别名 class（幂等、不搬节点），让下面的 fixedLayout / commentColumn /
  // 页面级 CSS 全部照常命中。**必须在布局与评论列同步之前**。
  safeSync('syncPlaylistPageAdaptation', syncPlaylistPageAdaptation)

  // 第 78 轮阶段 1 + 第 79 轮 2a/2b：自绘块必须在布局之前同步
  // （隐藏原生节点会改变左列块高度实测；UP 卡在评论列内，不影响 dock 预算但保持一致顺序）
  safeSync('syncInfoBar', syncInfoBar)
  safeSync('syncTagsBar', syncTagsBar)
  safeSync('syncUpCard', syncUpCard)
  // 第 80 轮阶段 3：工具栏 / 简介会隐藏原生节点（改高度实测），评论区自绘在评论列内
  safeSync('syncToolbar', syncToolbar)
  safeSync('syncDescPanel', syncDescPanel)
  // 第 110 轮：自绘评论区（接口版）每拍同步：换视频 / 宿主重建时自动还原或补注入
  const commentDrawnState = safeSyncResult('syncCommentDrawn', syncCommentDrawn)
  // 上一版自绘列表只在「接口版没有接管」时工作：接口版一旦接管，就停掉它并移除其容器，
  // 避免页面上同时出现两条评论列表（接口失败时它照旧工作，e2e 的合同页也依赖它）。
  if (commentDrawnState === 'active') {
    safeSync('syncCommentList(stop)', () => {
      if (disposeCommentList) {
        disposeCommentList()
        disposeCommentList = null
      }
    })
  }
  else {
    safeSync('syncCommentList', syncCommentList)
  }

  // 固定单页布局（第 29 轮）：**唯一**的布局所有者。
  // ⚠️ 第 36 轮起把它提到评论区同步之前：评论区 / 轨道 / 简介任何一处抛异常都不能阻止
  // 布局类落地（真机回归就是「评论组件没挂载 → 固定布局也没生效 → 整页塌」）。
  syncFixedLayout()

  // 分隔条（第 46 轮）：位置靠布局变量，这里只同步无障碍属性 / 提示
  safeSync('syncSplitter', syncSplitter)

  // 模式刚切换：立即再校正一次评论列（隐藏 / 恢复后高度与位置都变了）
  if (modeChanged)
    safeSync('syncCommentColumn(modeChanged)', syncCommentColumn)

  // 评论区：标记 UP / 注入筛选按钮 / 折叠长评论。包一层 try/catch，
  // 保证单点异常不会中断整拍（下面还有评论列校正与布局刷新）。
  safeSync('syncComments', syncComments)

  // 简介按钮（第 32 轮）：切视频 / 切分P 后重读文本，变空则撤掉自己
  safeSync('refreshDescPopover', refreshDescPopover)

  // 工具栏入口（第 33 轮）：切视频 / 切分P 后工具栏会被 B 站重建，这里每拍补齐
  safeSync('refreshToolbarActions', refreshToolbarActions)

  // 评论区右列布局：B 站可能重渲染 #commentapp / 右栏，每拍校正一次（不满足条件时内部直接还原）
  safeSync('syncCommentColumn', syncCommentColumn)
}

function handleScroll(): void {
  if (scrollFrame)
    return
  scrollFrame = window.requestAnimationFrame(() => {
    scrollFrame = 0
    updateScrollState()
  })
}

function updateScrollState(): void {
  setCompact(window.scrollY > COMPACT_THRESHOLD)

  // 迷你播放器开关关闭时不再收缩播放器
  if (!settings.value.videoPageMiniPlayer) {
    if (ui.mini)
      setMini(false)
    return
  }

  // 固定单页布局下页面不滚动，不需要迷你播放器
  if (ui.fixedLayout) {
    if (ui.mini)
      setMini(false)
    return
  }

  if (!ui.ready)
    return

  // 刚点过「还原播放器」：平滑滚动途中的中间态不应该再次判定为「滚出视口」，
  // 否则会立刻重新收成迷你播放器（实测就是这个竞态导致 P 看起来无效）
  if (isMiniRestoreSuppressed())
    return

  if (ui.mini) {
    if (!isMiniRestoreSuppressed() && window.scrollY < miniEnteredAt - MINI_RESTORE_MARGIN)
      setMini(false)
    return
  }

  const wrap = getPlayerWrapEl()
  if (!wrap)
    return

  // B 站原生「小窗播放」已经接管时不再叠加我们自己的浮窗
  if (isNativeMiniPlayerActive()) {
    if (ui.mini)
      setMini(false)
    return
  }

  // 播放器只剩顶部一条（sticky 布局）或完全滚出视口（普通布局）时收成右下角浮窗
  if (wrap.getBoundingClientRect().bottom < MINI_ENTER_BOTTOM) {
    miniEnteredAt = window.scrollY
    setMini(true)
  }
}
// #region 播放列表（/list/*）

function restoreAutoplayPreference(): void {
  if (autoplayPreferenceLoaded)
    return
  autoplayPreferenceLoaded = true
  ui.playlistAutoplay = readStoredAutoplay()
}

function sameSelectionItems(a: SelectionItemView[], b: SelectionItemView[]): boolean {
  if (a.length !== b.length)
    return false
  return a.every((item, index) => item.index === b[index].index
    && item.title === b[index].title
    && item.active === b[index].active)
}

/**
 * 同步播放列表到 UI 状态。
 *
 * 每 500ms 只读一次 DOM；内容（长度 / 标题 / 当前项）完全一致时不写 reactive 状态，
 * 避免面板每拍重渲染。
 */
function syncSelectionState(selection: SelectionContext | null): void {
  if (!selection) {
    unmountSelectionOverlay()
    if (ui.selectionNav)
      ui.selectionNav = false
    if (ui.selectionKind !== 'none')
      ui.selectionKind = 'none'
    if (ui.selectionPanelOpen)
      ui.selectionPanelOpen = false
    if (ui.selectionItems.length)
      ui.selectionItems = []
    if (ui.selectionCurrentIndex !== -1)
      ui.selectionCurrentIndex = -1
    return
  }

  if (!ui.selectionNav)
    ui.selectionNav = true
  if (ui.selectionKind !== selection.kind)
    ui.selectionKind = selection.kind

  mountSelectionOverlay()
  restoreAutoplayPreference()

  const next = selection.items.map<SelectionItemView>((el, index) => ({
    index,
    title: getSelectionItemTitle(el),
    active: index === selection.index,
  }))

  if (ui.selectionCurrentIndex !== selection.index)
    ui.selectionCurrentIndex = selection.index

  if (!sameSelectionItems(ui.selectionItems, next))
    ui.selectionItems = next
}

function mountSelectionOverlay(): void {
  if (hasNativeOverlay(SELECTION_HOST_ID))
    return
  mountNativeOverlay({
    hostId: SELECTION_HOST_ID,
    component: PlaylistPanel,
    css: selectionPanelCss,
    hostAttributes: { 'data-bewly-video-selection': '' },
  })
}

function unmountSelectionOverlay(): void {
  if (!hasNativeOverlay(SELECTION_HOST_ID))
    return
  unmountNativeOverlay(SELECTION_HOST_ID)
}

function bindVideoEnded(): void {
  const video = getVideoEl()
  if (video === boundVideoEl)
    return

  unbindVideoEnded()

  boundVideoEl = video
  if (!video)
    return

  boundEndedHandler = () => handleVideoEnded()
  video.addEventListener('ended', boundEndedHandler)
}

function unbindVideoEnded(): void {
  if (boundVideoEl && boundEndedHandler)
    boundVideoEl.removeEventListener('ended', boundEndedHandler)
  boundVideoEl = null
  boundEndedHandler = null
}

/**
 * 自动连播：视频播完后切下一个。
 *
 * B 站自己也可能在 ended 后弹「自动连播」提示，这里延后一拍再动作，
 * 让原生逻辑先跑；节点里没有下一个可用项时 advanceToNextItem 会关闭自动连播并提示。
 */
function handleVideoEnded(): void {
  if (!ui.playlistAutoplay || ui.selectionKind !== 'playlist')
    return

  if (endedTimer !== null)
    window.clearTimeout(endedTimer)
  endedTimer = window.setTimeout(() => {
    endedTimer = null
    if (!ui.playlistAutoplay || ui.selectionKind !== 'playlist')
      return
    advanceToNextItem()
  }, 400)
}

// #endregion
