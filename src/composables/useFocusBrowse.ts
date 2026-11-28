import { onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from 'vue-toastification'
import { comboMatches, resolveShortcut, SHORTCUT_ACTIONS } from '~/constants/shortcuts'
import { HOME_DRAWN_PENDING_ATTR, HOME_DRAWN_ROOT_ID } from '~/contentScripts/views/HomeDrawn/constants'
import { settings } from '~/logic'
import api from '~/utils/api'
import { getCSRF, isHomePage } from '~/utils/main'
import emitter from '~/utils/mitt'

/**
 * 聚焦浏览模式（Cover Flow 式）。
 *
 * 进入后把当前页的视频卡片从网格重排为一条横向 3D 轨道：
 * - active 卡片固定在屏幕中央，左右各露出相邻卡片（带缩放/倾斜/景深）；
 * - 滚轮 / 左右方向键切换，轨道平滑滑动；
 * - 退出后恢复原网格布局。
 *
 * 实现方式：给卡片容器打 `data-bewly-focus` 标记，卡片用绝对定位 + transform 摆位，
 * 不改动原有 DOM 顺序，也不影响筛选/排序逻辑。
 */

const FOCUS_ATTR = 'data-bewly-focus'
const ACTIVE_ATTR = 'data-keyboard-active'
const FOCUS_CLASS = 'bewly-focus-browse'

const MAX_VISIBLE = 5
/** 卡片之间的水平间隙（px） */
const CARD_GAP = 18
/** 侧卡绕 Y 轴的翻转角度（度）：恢复 Cover Flow / 3D Flip 的纵深观感 */
const FLIP_DEG = 20
/** 侧卡向屏幕内侧后退的距离（px），越远退得越多 */
const FLIP_DEPTH = 110
/** 侧卡自身的透视距离（px） */
const FLIP_PERSPECTIVE = 1600

let rootEl: HTMLElement | null = null
let cardEls: HTMLElement[] = []
let activeIndex = 0
let activeUrl = ''
let rafId = 0
let resizeObserver: ResizeObserver | null = null
let cleanupObserver: (() => void) | null = null

/* #region 状态持久化（第 81 轮）：记住上次是否处于聚焦模式 */

/**
 * 自动进入本次页面加载只尝试一次。
 *
 * - 用户手动进入 / 退出过，就不再自动进入（避免「退出后又因为 settings 变化被拉回来」的抖动）；
 * - 切子标签 / 路由变化触发的被动退出也会消费掉这次机会，避免用户切个 tab 回来又被自动拉进聚焦模式；
 * - 刷新页面会重新加载模块，标志随之重置。
 */
let autoEnterConsumed = false

/** 自动进入的轮询（等卡片渲染完） */
let autoEnterTimer: ReturnType<typeof setInterval> | null = null
/** 自动进入的事件驱动兜底（卡片 / 首页自绘层出现时立刻推进） */
let autoEnterObserver: MutationObserver | null = null
/** 自动进入的等待截止时间（毫秒时间戳） */
let autoEnterDeadline = 0
/** 自动进入已经尝试了几次（首轮 + 一次重试，第 168 轮） */
let autoEnterTries = 0

/** 首页自绘层接管后「重锚」聚焦舞台的盯梢定时器（第 168 轮） */
let takeoverTimer: ReturnType<typeof setInterval> | null = null
let takeoverDeadline = 0

/** 自动进入轮询间隔 */
const AUTO_ENTER_INTERVAL = 250
/**
 * 自动进入的最长等待。
 *
 * ⚠️ 第 168 轮：原来是 40 × 250ms = **10s** 硬上限。首页自绘（HomeDrawn）先拉接口
 * 再渲染卡片，慢的时候会超过 10s；到点静默放弃后 autoEnterConsumed 仍为 false，
 * 但也再没有任何地方会重新排期 → 本次加载永远停在网格视图。
 */
const AUTO_ENTER_MAX_WAIT = 30_000
/** 自动进入最多尝试次数：首轮 + 失败后重试一次（第 168 轮） */
const AUTO_ENTER_MAX_TRIES = 2
/** 重锚盯梢的间隔 / 上限 */
const TAKEOVER_WATCH_INTERVAL = 200
const TAKEOVER_WATCH_MAX_WAIT = 60_000

/** 进入聚焦模式时的 pathname：只有这个路径真的变了才退出（search / hash 变化不算） */
let focusEntryPathname = ''

function stopAutoEnterTimer() {
  if (autoEnterTimer) {
    clearInterval(autoEnterTimer)
    autoEnterTimer = null
  }
}

/** 停掉自动进入的等待（轮询 + 事件驱动兜底一起停） */
function stopAutoEnterWait() {
  stopAutoEnterTimer()
  autoEnterObserver?.disconnect()
  autoEnterObserver = null
}

/** 停掉「首页自绘层接管后重锚聚焦舞台」的盯梢 */
function stopTakeoverWatch() {
  if (takeoverTimer) {
    clearInterval(takeoverTimer)
    takeoverTimer = null
  }
}

/**
 * 首页自绘层是否正在挂载（正在拉首屏接口）。
 *
 * 由 HomeDrawn/mount.ts 在预取期间挂在 `<html>` 上。见 tryAutoEnter 的说明。
 */
function isHomeDrawnPending(): boolean {
  return document.documentElement.hasAttribute(HOME_DRAWN_PENDING_ATTR)
}

/** 写持久化值；settings 尚未加载完成（默认值）时也不报错 */
function persistFocusBrowse(enabled: boolean): void {
  try {
    if (settings.value.focusBrowseEnabled !== enabled)
      settings.value.focusBrowseEnabled = enabled
  }
  catch {
    // settings 不可写时静默：功能仍然可用，只是不记忆
  }
}

/* #endregion */

/** 首页 API 自绘（HomeDrawn）的根与滚动容器（第 116 轮） */
const HOME_DRAWN_ROOT_SELECTOR = '#bewly-home-drawn-root'
const HOME_DRAWN_SCROLL_SELECTOR = '#bewly-home-drawn-root .bewly-home-shell'

function getScrollRoot(): HTMLElement | null {
  // HomeDrawn 接管首页时，滚动容器是 light DOM 的 .bewly-home-shell
  const drawn = document.querySelector<HTMLElement>(HOME_DRAWN_SCROLL_SELECTOR)
  if (drawn)
    return drawn
  const root = document.querySelector('#bewly')?.shadowRoot
  return root?.querySelector<HTMLElement>('.bewly-scroll-container') ?? null
}

/** shadow 内的样式作用域根（main.scss 注入在 shadow 里，无法匹配外层 html 的类） */
function getWrapper(): HTMLElement | null {
  const root = document.querySelector('#bewly')?.shadowRoot
  return root?.querySelector<HTMLElement>('#bewly-wrapper') ?? null
}

/**
 * 收集卡片。
 *
 * ⚠️ 第 116 轮修：原来**只查 `#bewly` shadow root**。但首页从第 103 轮起是
 * **API 拉取 + 完全自绘**（HomeDrawn），卡片渲染在 light DOM 的
 * `#bewly-home-drawn-root` 覆盖层里 → 这里返回空数组 →
 * **3D 翻转聚焦视图在首页完全不生效**（用户说的「聚焦视图没有在自绘页面生效」）。
 */
function collectCards(): HTMLElement[] {
  const drawnCards = Array.from(
    document.querySelectorAll<HTMLElement>(`${HOME_DRAWN_ROOT_SELECTOR} [data-video-card]`),
  )
  if (drawnCards.length)
    return drawnCards
  const root = document.querySelector('#bewly')?.shadowRoot
  if (!root)
    return []
  return Array.from(root.querySelectorAll<HTMLElement>('[data-video-card]'))
}

/**
 * 按 URL 找回 active 卡片索引（DOM 被重新渲染时使用）。
 *
 * 刻意不再回退到 data-keyboard-active 属性：
 * 卡片是绝对定位、Vue 重渲染会复用节点，旧属性可能残留在别的卡片上
 * （实测加载更多后属性留在第 0 张，导致视图直接跳回开头）。
 * URL 无从匹配时（例如骨架卡还没拿到链接）宁可保持索引不变。
 */
function findActiveIndex(cards: HTMLElement[]): number {
  if (activeUrl) {
    const idx = cards.findIndex(card => card.getAttribute('data-video-url') === activeUrl)
    if (idx >= 0)
      return idx
  }
  return Math.min(activeIndex, Math.max(0, cards.length - 1))
}

/** 把 data-keyboard-active 收敛到当前 active 卡片上（重渲染后清理残留） */
function syncActiveAttr() {
  cardEls.forEach((card, index) => {
    if (index === activeIndex) {
      if (!card.hasAttribute(ACTIVE_ATTR))
        card.setAttribute(ACTIVE_ATTR, '')
    }
    else if (card.hasAttribute(ACTIVE_ATTR)) {
      card.removeAttribute(ACTIVE_ATTR)
    }
  })
}

/** 找到卡片所在的网格容器（把它的定位上下文变成聚焦模式的舞台） */
function resolveStage(cards: HTMLElement[]): HTMLElement | null {
  const first = cards[0]
  if (!first)
    return null
  let el: HTMLElement | null = first.parentElement
  while (el && el !== document.body) {
    if (el.children.length > 1 && el.querySelectorAll('[data-video-card]').length > 1)
      return el
    el = el.parentElement
  }
  return first.parentElement
}

let transitionsSettled = false
/** 距末尾多少张时预取下一页 */
const PREFETCH_DISTANCE = 2
/** 上次请求加载的时间，避免一次滚动触发多次加载 */
let lastLoadRequestAt = 0
/** 加载完成后是否要顺延到下一张（用户继续向前浏览） */
let pendingAdvance = 0
/** 顺延那一次不要再触发预取，否则会连续翻页加载 */
let suppressPrefetch = false

/** 统一卡片高度（偶数）；0 表示需要重新测量 */
let cardHeight = 0

function applyTransforms() {
  // wrapper 可能被 Vue 重新渲染替换，每次都确保聚焦类存在（信息条隐藏等规则依赖它）
  getWrapper()?.classList.add(FOCUS_CLASS)
  // 卡片 DOM 可能被 Vue 重新渲染替换，每次都重新收集，避免操作 detached 节点
  const fresh = collectCards()
  if (!fresh.length)
    return
  if (fresh.length !== cardEls.length || fresh.some((card, i) => card !== cardEls[i])) {
    cardEls = fresh
    activeIndex = findActiveIndex(fresh)
    syncActiveAttr()
  }
  // 骨架卡在数据到达后才有 URL，这里回填，避免下一步 realign 失去锚点
  const currentCard = cardEls[activeIndex]
  const currentUrl = currentCard?.getAttribute('data-video-url')
  if (currentUrl)
    activeUrl = currentUrl
  const cards = cardEls
  const stage = rootEl
  const stageRect = stage?.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  /**
   * 第 150 轮：首页「继续观看」轨道占据顶部一段高度。
   *
   * 聚焦舞台是 100vh、卡片按 vh/2 居中，轨道出现后卡片仍按整屏居中，
   * 视觉上会顶到轨道下方、下方留出一大块空白。这里把「轨道底边」当作可视区顶界，
   * 让卡片在「轨道以下到视口底部」这段区域里居中。
   */
  const topBound = (() => {
    const railEl = document.querySelector<HTMLElement>('.cw')
    if (!railEl)
      return 0
    const rect = railEl.getBoundingClientRect()
    if (rect.height <= 0 || rect.bottom <= 0 || rect.bottom >= vh)
      return 0
    return Math.round(rect.bottom)
  })()
  const availH = Math.max(0, vh - topBound)
  // 主卡宽度：约占视口宽度的 46%，封面 16:9，信息区由卡片自身高度决定（不裁切）
  // 封面宽度取 16 的倍数：封面按 16:9 渲染，高度（w * 9 / 16）必为整数，
  // 卡片内所有信息行的 y 坐标都落在整数像素上，文字不会被亚像素重采样。
  // 卡片高度约等于「封面 16:9 + 信息区」，空间不够时先收窄卡片，避免压到轨道
  const maxCoverW = Math.max(240, Math.round((availH - 190) * 16 / 9))
  const rawW = Math.min(vw * 0.4, 840, maxCoverW)
  const coverW = Math.floor(rawW / 16) * 16
  // 卡片四周留白（封面、头像、文字都不再贴边）
  const pad = 16
  const mainW = coverW + pad * 2
  // 卡片绝对定位在舞台内，换算成视口中心坐标
  // 舞台中心取整数像素：translate(-50%,-50%) 的基准必须是整数，否则仍是亚像素
  const centerX = Math.round(stageRect
    ? vw / 2 - stageRect.left
    : vw / 2)
  const centerY = Math.round(stageRect
    ? (topBound + vh) / 2 - stageRect.top - 6
    : (topBound + vh) / 2 - 6)

  cards.forEach((card, index) => {
    const offset = index - activeIndex
    const abs = Math.abs(offset)
    const isActive = offset === 0
    // 超出可见范围的卡片也要摆在轨道上的正确位置（只是不可见），
    // 否则它从文档流位置过渡到目标位置时会"飞"进来。
    const beyond = abs >= MAX_VISIBLE

    card.style.visibility = beyond
      ? 'hidden'
      : 'visible'
    card.style.pointerEvents = isActive && !beyond
      ? 'auto'
      : 'none'

    // 整行卡片同尺寸（scale 恒为 1）：不缩放，保证整行观感连续
    const scale = 1
    // 位移 = 卡片宽 + 间隙：卡片之间不重叠，形成一条真正的整行
    const translateX = offset * (mainW + CARD_GAP)
    // 3D Flip：侧卡朝屏幕中心翻转并向后退出纵深，主卡正对视线。
    // 主卡刻意不参与 3D 变换 —— 它是唯一需要看清文字的卡片，
    // 落在 3D 合成上下文里会被重采样而发虚。
    const rotateY = isActive
      ? 0
      : (offset > 0
          ? -FLIP_DEG
          : FLIP_DEG)
    const translateZ = isActive
      ? 0
      : -Math.min(abs, 3) * FLIP_DEPTH
    // 不透明度保持一致（避免侧卡"半透明"失去整行感），主次由压暗层区分
    const opacity = 1

    // ===== 唯一的位置来源：left/top 永远固定在舞台中心，位移全部走 transform =====
    // 这样切换时 left/top 不变，只有 transform 有过渡 → 纯水平翻页，不再抖动
    card.style.position = 'absolute'
    card.style.left = `${centerX}px`
    card.style.top = `${centerY}px`
    card.style.width = `${mainW}px`
    card.style.height = cardHeight
      ? `${cardHeight}px`
      : 'auto'
    card.style.margin = '0'
    card.style.boxSizing = 'border-box'
    card.style.padding = `${pad}px`
    card.style.borderRadius = '20px'
    card.style.background = 'var(--bew-elevated)'
    card.style.overflow = 'hidden'
    card.style.backdropFilter = 'none'
    card.style.filter = 'none'
    card.style.transformOrigin = 'center center'

    // 描边与阴影随 active 平滑变化
    card.style.outline = isActive
      ? '1.5px solid color-mix(in oklab, var(--bew-theme-color), transparent 72%)'
      : '0 solid transparent'
    card.style.outlineOffset = '0'
    card.style.boxShadow = isActive
      ? '0 24px 64px rgb(0 0 0 / 18%), 0 6px 16px rgb(0 0 0 / 8%)'
      : '0 12px 30px rgb(0 0 0 / 32%)'

    card.style.transform = isActive
      ? 'translate(-50%, -50%)'
      : `translate(-50%, -50%) translateX(${translateX}px) perspective(${FLIP_PERSPECTIVE}px) translateZ(${translateZ}px) rotateY(${rotateY}deg) scale(${scale})`
    card.style.opacity = String(beyond
      ? 0
      : opacity)
    card.style.setProperty('--bew-focus-dim', String(isActive
      ? 0
      : Math.min(0.6, 0.28 + (abs - 1) * 0.16)))

    // 主卡不建立独立合成层，保证文字清晰；侧卡走合成层换取动画性能
    if (isActive) {
      card.style.willChange = 'auto'
      card.style.backfaceVisibility = 'visible'
    }
    else {
      card.style.willChange = 'transform, opacity'
      card.style.backfaceVisibility = 'hidden'
    }

    // 首次布局禁用过渡（避免从文档流位置"飞入"），之后才有平移动画
    card.style.transition = transitionsSettled
      ? 'transform 380ms cubic-bezier(.22,.61,.36,1), opacity 380ms ease, box-shadow 380ms ease, outline-color 380ms ease'
      : 'none'
    card.setAttribute('data-bewly-focus-ready', '')
  })

  // 排版尺度：以网格卡片宽度（约 357px）为 1.0 基准。
  // 刻意只做很温和的放大（最多 1.15 倍）——大封面配克制字号更精致，
  // 真正的视觉提升来自留白与间距，而不是把字撑大。
  const layoutScale = Math.min(1.15, Math.max(1, 0.85 + (mainW / 357) * 0.15))
  applyTypographyVars(layoutScale)

  // 所有卡片宽度已就位，此时测量高度才有意义
  normalizeCardHeights()
}

/** 记录被隐藏的非卡片元素，退出时恢复 */
let hiddenElements: HTMLElement[] = []

/**
 * 舞台里除了视频卡片，还可能有 banner、直播、活动等模块。
 * 这些元素不在轨道上，会按普通文档流撑满宽度，看起来像"巨大的卡片"。
 * 这里保留卡片祖先链，其余分支全部隐藏，退出时恢复。
 */
function hideNonCardBranches(stage: HTMLElement, cards: HTMLElement[]) {
  const keep = new Set<Element>()
  for (const card of cards) {
    let el: Element | null = card
    while (el && el !== stage) {
      keep.add(el)
      el = el.parentElement
    }
  }

  const walk = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      // 卡片本身保留，且绝不进入卡片内部（否则卡片内容会被隐藏、高度塌陷）
      if (child.hasAttribute('data-video-card'))
        continue
      if (keep.has(child)) {
        walk(child)
        continue
      }
      const el = child as HTMLElement
      if (el.dataset.bewlyFocusHidden === undefined) {
        el.dataset.bewlyFocusHidden = el.style.display || ''
        hiddenElements.push(el)
      }
      el.style.display = 'none'
    }
  }
  walk(stage)
}

function restoreHiddenBranches() {
  for (const el of hiddenElements) {
    el.style.display = el.dataset.bewlyFocusHidden || ''
    delete el.dataset.bewlyFocusHidden
  }
  hiddenElements = []
}

/**
 * 聚焦模式下的排版尺度。
 *
 * 主卡宽度是网格卡片的 2 倍多，如果字号/间距不变，信息区会显得又小又挤、紧贴左边缘。
 * 这里按主卡宽度做亚线性放大，并把结果写进 CSS 变量供 main.scss 使用。
 */
function applyTypographyVars(scale: number) {
  const el = document.documentElement
  el.style.setProperty('--bew-focus-scale', scale.toFixed(3))
  // 标题：16 → 18px（上限克制，避免标题换行挤压右侧信息）
  el.style.setProperty('--bew-focus-title', `${Math.round(16 * scale)}px`)
  // 次要信息（UP 名、播放量）：14px 保持
  el.style.setProperty('--bew-focus-sm', '14px')
  // 胶囊标签
  el.style.setProperty('--bew-focus-xs', '12px')
  // 信息区左右内边距
  el.style.setProperty('--bew-focus-pad', '20px')
  // 信息区与封面的间距
  el.style.setProperty('--bew-focus-gap', '18px')
  // 头像尺寸：34 → 39px（与 18px 标题比例更协调）
  el.style.setProperty('--bew-focus-avatar', `${Math.round(34 * (scale + 0.25))}px`)
}

/** 退出时清理排版变量 */
function clearTypographyVars() {
  const el = document.documentElement
  for (const name of [
    '--bew-focus-scale',
    '--bew-focus-title',
    '--bew-focus-sm',
    '--bew-focus-xs',
    '--bew-focus-pad',
    '--bew-focus-gap',
    '--bew-focus-avatar',
  ]) {
    el.style.removeProperty(name)
  }
}

/**
 * 主卡垂直方向精确居中。
 * 卡片高度是 auto，用 translateY(-50%) 会得到小数像素坐标，文字被重采样而发糊。
 * 这里实测高度后直接用整数 top 定位，保证落在像素网格上。
 */
/**
 * 卡片高度规整。
 *
 * 所有卡片都用 translate(-50%, -50%) 居中，-50% 等于高度的一半。
 * 高度为奇数时这一半带 0.5px，文字会落在半像素上被重采样而发糊。
 * 这里统一把高度取成偶数，保证 translate 的偏移是整数像素。
 */
/**
 * 统一所有卡片的高度。
 *
 * 每次布局都按当前内容重新测量：标题行数、发布时间胶囊等会让不同卡片的内容高度不同，
 * 一旦沿用第一次缓存的高度，内容更高的卡片就会被裁切（胶囊溢出到卡片外）。
 * 取所有卡片的最大自然高度可以保证任何一张卡都不会被裁切，
 * 同时统一高度让切换时不会出现高度突跳。
 */
function normalizeCardHeights() {
  if (cardHeight) {
    for (const card of cardEls)
      card.style.height = `${cardHeight}px`
    return
  }
  // 两阶段测量：先把所有卡片恢复 auto（写入），再统一读取（一次重排），
  // 避免逐张卡片写-读交替触发 N 次强制同步布局。
  for (const card of cardEls)
    card.style.height = 'auto'
  let maxHeight = 0
  for (const card of cardEls) {
    const height = card.offsetHeight
    if (height > maxHeight)
      maxHeight = height
  }
  if (!maxHeight)
    return
  // 偶数高度保证 translate(-50%, -50%) 的偏移是整数像素，文字不糊
  cardHeight = Math.ceil(maxHeight / 2) * 2
  for (const card of cardEls)
    card.style.height = `${cardHeight}px`
}

function applyStageStyle(stage: HTMLElement) {
  stage.setAttribute(FOCUS_ATTR, '')
  stage.style.position = 'relative'
  stage.style.height = '100vh'
  stage.style.minHeight = '100vh'
  // 纯二维轨道：不使用 perspective / preserve-3d，
  // 既避免主卡被拖进 3D 合成上下文而发糊，也让滑动画面上没有透视变形
  stage.style.transformStyle = 'flat'
  stage.style.overflow = 'visible'
  stage.style.display = 'block'
}

function resetStage(stage: HTMLElement | null) {
  if (!stage)
    return
  stage.removeAttribute(FOCUS_ATTR)
  stage.style.cssText = ''
}

function resetCards() {
  cardEls.forEach((card) => {
    card.style.cssText = ''
    card.removeAttribute('data-bewly-focus-ready')
  })
  // 兜底：把所有残留卡片（含被替换后未跟踪的）都清理
  document.querySelector('#bewly')?.shadowRoot?.querySelectorAll('[data-bewly-focus-ready]').forEach(card => card.removeAttribute('data-bewly-focus-ready'))
}

/**
 * 进入聚焦模式。
 *
 * `options.persist`：是否把「已进入」写进 settings（默认 true）。
 * 切页面等被动场景传 false，避免把用户「只是切了个 tab」记成「想用聚焦模式」。
 *
 * @returns 是否**真的**进入了聚焦模式。
 *
 * ⚠️ 第 168 轮：原来返回 void，拿不到卡片 / 定位容器时**静默 return**，
 * 调用方（自动进入）既无法判断失败也无法重试 —— 用户看到的就是「刷新后没进 3D Flip」。
 * 现在把结果显式返回给调用方，由它决定是否重试。
 */
export function enterFocusBrowse(options: { persist?: boolean } = {}): boolean {
  const { persist = true } = options
  if (document.documentElement.classList.contains(FOCUS_CLASS))
    return true
  const scrollRoot = getScrollRoot()
  cardEls = collectCards()
  if (!cardEls.length)
    return false
  rootEl = resolveStage(cardEls)
  if (!rootEl)
    return false
  cardHeight = 0

  // 记录 active
  activeIndex = Math.max(0, cardEls.findIndex(card => card.hasAttribute(ACTIVE_ATTR)))
  activeUrl = cardEls[activeIndex]?.getAttribute('data-video-url') || ''
  document.documentElement.classList.add(FOCUS_CLASS)
  getWrapper()?.classList.add(FOCUS_CLASS)
  scrollRoot?.style.setProperty('overflow', 'hidden')
  applyStageStyle(rootEl)
  hideNonCardBranches(rootEl, cardEls)
  transitionsSettled = false
  applyTransforms()
  // 下一帧开启过渡，之后的切换才有动画
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      transitionsSettled = true
    })
  })
  emitter.emit('focus-browse-change', { active: true, index: activeIndex })

  // 真正进入成功后才写持久化（找不到卡片 / 舞台时不应该「记住已进入」）
  autoEnterConsumed = true
  // 记录进入时的 pathname：之后只有它真的变了才退出（见 onHistoryChange）
  focusEntryPathname = location.pathname
  if (persist)
    persistFocusBrowse(true)

  // 首页自绘层可能晚于本次进入才接管：盯住它，接管后重锚到自绘层的卡片上（第 168 轮）
  watchHomeDrawnTakeover()

  resizeObserver = new ResizeObserver(() => {
    // 视口变化会改变卡片宽度 → 内容换行与高度都会变，必须重新量高度
    cardHeight = 0
    cancelAnimationFrame(rafId)
    rafId = requestAnimationFrame(() => applyTransforms())
  })
  resizeObserver.observe(document.documentElement)

  // 卡片被替换或追加时重新应用（Vue 重渲染会换掉 DOM 节点）
  let pending = false
  let lastCount = cardEls.length
  const mutationObserver = new MutationObserver(() => {
    if (pending)
      return
    pending = true
    requestAnimationFrame(() => {
      pending = false
      if (!rootEl || !document.documentElement.classList.contains(FOCUS_CLASS))
        return
      const next = collectCards()
      if (!next.length)
        return
      hideNonCardBranches(rootEl, next)
      // 只在卡片数量真的变化时才禁用过渡；否则每次 DOM 变动都重置会造成视觉"跳一下"
      if (next.length !== lastCount) {
        const previousCount = lastCount
        lastCount = next.length
        transitionsSettled = false
        // 卡片数量变化意味着内容整体变化，旧的统一高度不再可靠
        cardHeight = 0
        applyTransforms()
        // 新内容到达且用户正在向前浏览：顺延到下一张，保持连续体验
        if (pendingAdvance && cardEls.length > previousCount) {
          const advance = pendingAdvance
          pendingAdvance = 0
          suppressPrefetch = true
          focusMove(advance)
          suppressPrefetch = false
        }
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            transitionsSettled = true
          })
        })
      }
      else {
        // 内容异步补全（标题换行、封面信息）后可能撑破统一高度：
        // 一旦检测到裁切就重新量高度，避免发布时间胶囊再次溢出卡片
        if (cardHeight && next.some(card => card.scrollHeight > card.clientHeight + 1))
          cardHeight = 0
        applyTransforms()
      }
    })
  })
  mutationObserver.observe(rootEl, { childList: true, subtree: true })
  cleanupObserver = () => mutationObserver.disconnect()
  return true
}

/**
 * 退出聚焦模式。
 *
 * `options.persist`：是否把「已退出」写进 settings（默认 true）。
 * 切子标签 / 路由变化等被动退出传 false —— 用户只是切页面，不是「不想用聚焦模式」；
 * 刷新后仍会按上次的持久化值自动恢复。
 */
export function exitFocusBrowse(options: { persist?: boolean } = {}) {
  const { persist = true } = options
  if (!document.documentElement.classList.contains(FOCUS_CLASS))
    return
  const scrollRoot = getScrollRoot()
  document.documentElement.classList.remove(FOCUS_CLASS)
  // 清理所有可能残留聚焦类的元素（wrapper 可能已被替换）
  document.querySelector('#bewly')?.shadowRoot?.querySelectorAll(`.${FOCUS_CLASS}`).forEach(el => el.classList.remove(FOCUS_CLASS))
  transitionsSettled = false
  cardHeight = 0
  clearTypographyVars()
  restoreHiddenBranches()
  resetStage(rootEl)
  resetCards()
  scrollRoot?.style.removeProperty('overflow')
  resizeObserver?.disconnect()
  resizeObserver = null
  cleanupObserver?.()
  cleanupObserver = null
  rootEl = null
  cardEls = []
  emitter.emit('focus-browse-change', { active: false })

  // 退出成功后消费「自动进入」机会，并（默认）把状态写进 settings
  autoEnterConsumed = true
  stopTakeoverWatch()
  if (persist)
    persistFocusBrowse(false)
}

/**
 * 钉住「首页自绘层晚于聚焦模式接管」这一时机（第 168 轮）。
 *
 * 首页有两条渲染路径：旧 Home（`#bewly` shadow root 里）与 HomeDrawn（light DOM 覆盖层）。
 * HomeDrawn 先拉接口再渲染，**旧 Home 的卡片往往先出现** —— 自动进入这时会以旧 Home 的
 * 网格为舞台；HomeDrawn 随后接管并把旧首页整块隐藏，聚焦模式于是锚在一棵看不见的树上
 * （html 上仍有 `bewly-focus-browse`，但屏幕上就是普通网格）。
 *
 * 这里在进入聚焦模式后盯住覆盖层：一旦它带着卡片出现，且当前卡片不在它里面，就重锚一次。
 */
function watchHomeDrawnTakeover() {
  // 自绘层只在首页接管；其它页面进入聚焦模式时不必盯
  if (!isHomePage())
    return
  // 已经锚在自绘层里就不必盯：只有「旧首页卡片 → 自绘层接管」这一种错位要修
  if (document.getElementById(HOME_DRAWN_ROOT_ID))
    return
  stopTakeoverWatch()
  takeoverDeadline = Date.now() + TAKEOVER_WATCH_MAX_WAIT
  takeoverTimer = setInterval(reanchorFocusOnDrawn, TAKEOVER_WATCH_INTERVAL)
}

/** 首页自绘层接管后，把聚焦舞台重锚到它的卡片上 */
function reanchorFocusOnDrawn() {
  if (!isFocusBrowseActive() || Date.now() > takeoverDeadline) {
    stopTakeoverWatch()
    return
  }
  const drawn = document.getElementById(HOME_DRAWN_ROOT_ID)
  if (!drawn)
    return
  if (!drawn.querySelector('[data-video-card]'))
    return
  stopTakeoverWatch()
  // 卡片已经全部在自绘层里 → 本来就锚对了
  if (cardEls.length && cardEls.every(card => drawn.contains(card)))
    return
  if (rootEl && drawn.contains(rootEl))
    return
  console.warn('[bewly] focus browse: home drawn took over after focus entry, re-anchor focus stage')
  exitFocusBrowse({ persist: false })
  if (!enterFocusBrowse({ persist: false }))
    console.warn('[bewly] focus browse: re-anchor failed, fall back to grid view')
}

/**
 * 尝试自动进入一次。
 *
 * @returns true = 已进入 / 已经不需要再等；false = 还要继续等
 */
function tryAutoEnter(): boolean {
  if (autoEnterConsumed || isFocusBrowseActive()) {
    stopAutoEnterWait()
    return true
  }
  // 等待期间用户关掉了设置项（设置页 / 导入配置）→ 放弃自动进入
  if (!settings.value.focusBrowseEnabled) {
    autoEnterConsumed = true
    stopAutoEnterWait()
    return true
  }
  // 首页自绘层正在拉首屏接口：此刻旧首页的卡片随后会被整块隐藏，
  // 现在进入就会把舞台锚在看不见的旧网格上（第 168 轮根因）→ 等它挂载完
  if (isHomeDrawnPending())
    return false
  if (!collectCards().length)
    return false
  if (enterFocusBrowse({ persist: false })) {
    stopAutoEnterWait()
    return true
  }
  // 卡片在、但舞台/定位容器还拿不到：允许重试一次（第 168 轮）
  autoEnterTries += 1
  if (autoEnterTries >= AUTO_ENTER_MAX_TRIES) {
    console.warn('[bewly] focus browse: auto enter failed, fall back to grid view')
    stopAutoEnterWait()
  }
  return false
}

/**
 * 通知页面加载更多内容。
 *
 * 聚焦模式下卡片是绝对定位在舞台里的，触底哨兵（reachBottomSentinel）被隐藏、
 * 滚动容器也不再有滚动，原生 IntersectionObserver 永远不会触发，
 * 所以这里显式发出请求，由 App.vue 转给当前页的 handleReachBottom。
 */
function requestMoreCards(willAdvance: boolean) {
  const now = Date.now()
  if (now - lastLoadRequestAt >= 1000) {
    lastLoadRequestAt = now
    emitter.emit('focus-browse-reach-end', cardEls.length)
  }
  // 只有用户确实想继续往前（已经顶到末尾）时才自动顺延；
  // 单纯预取不应该在数据到达后把视图往前推一张。
  if (willAdvance)
    pendingAdvance = 1
}

/** 切换 active（聚焦模式下由键盘/滚轮调用） */
export function focusMove(delta: number) {
  if (!document.documentElement.classList.contains(FOCUS_CLASS))
    return
  const next = Math.max(0, Math.min(cardEls.length - 1, activeIndex + delta))
  if (!suppressPrefetch && delta > 0) {
    // 顶到末尾：请求加载，等新内容到达后自动顺延一张
    if (next === activeIndex)
      requestMoreCards(true)
    // 接近末尾：只预取，不移动视图
    else if (next >= cardEls.length - 1 - PREFETCH_DISTANCE)
      requestMoreCards(false)
  }
  if (next === activeIndex)
    return
  cardEls[activeIndex]?.removeAttribute(ACTIVE_ATTR)
  activeIndex = next
  const card = cardEls[activeIndex]
  activeUrl = card?.getAttribute('data-video-url') || ''
  card?.setAttribute(ACTIVE_ATTR, '')
  applyTransforms()
  emitter.emit('keyboard-active-card', {
    title: card?.getAttribute('data-video-title') || '',
    meta: '',
    url: card?.getAttribute('data-video-url') || '',
    author: card?.getAttribute('data-video-author') || '',
    view: card?.getAttribute('data-video-view') || '',
    duration: card?.getAttribute('data-video-duration') || '',
  })
  emitter.emit('focus-browse-change', { active: true, index: activeIndex })
}

/**
 * 浮层（命令面板 / 快捷键帮助 / 设置 / 预览抽屉 / 对话框）打开时不接管按键与滚轮。
 *
 * 设置面板的根节点没有 .dialog 类（它是独立的全屏 fixed 布局，内部用 OverlayScrollbars
 * 自己滚动），所以这里显式用 #settings-window 识别——否则聚焦模式的捕获阶段 wheel
 * 会 preventDefault，把设置页的滚动一起吞掉。
 */
function hasOpenOverlay(): boolean {
  const root = document.querySelector('#bewly')?.shadowRoot
  return !!root?.querySelector('.command-palette-mask, .keyboard-help-mask, #settings-window, .dialog, .bewly-iframe-drawer')
}

/** 事件真实目标是否是可编辑元素（shadow DOM 会把 target 重定向到宿主） */
function isEditableEvent(event: KeyboardEvent): boolean {
  const path = event.composedPath?.() ?? []
  const el = (path[0] ?? event.target) as HTMLElement | null
  if (!el || el.nodeType !== 1)
    return false
  if ((el as HTMLElement).isContentEditable)
    return true
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
    return true
  return !!el.closest?.('input, textarea, select, [contenteditable="true"]')
}

/**
 * 事件是否落在「其它模块自己处理的键盘区域」里。
 *
 * 典型是视频页下部的推荐轨道（#bewly-video-page 的 shadow 里）：它自己监听 ←/→，
 * 聚焦模式若在捕获阶段把它们抢走会造成回归。这里按 composedPath 判定并放行。
 */
function isEventFromOtherKeyboardUi(event: KeyboardEvent): boolean {
  const path = event.composedPath?.() ?? []
  return path.some((node) => {
    if (!(node instanceof HTMLElement))
      return false
    if (node.id === 'bewly-video-page')
      return true
    return node.hasAttribute('data-bvp-rail') || node.classList.contains('bvp-rail')
  })
}

/** 取当前 active 卡片的视频地址 */
function getActiveCardUrl(): string {
  const card = cardEls[activeIndex]
  return activeUrl
    || card?.getAttribute('data-video-url')
    || card?.querySelector<HTMLAnchorElement>('a[href*="/video/"]')?.getAttribute('href')
    || ''
}

/** 按指定方式打开当前 active 卡片 */
export function openFocusActiveCard(mode: 'newTab' | 'currentTab' | 'preview') {
  if (!isFocusBrowseActive())
    return
  const url = getActiveCardUrl()
  if (!url)
    return
  if (mode === 'preview') {
    emitter.emit('open-video-preview', url)
  }
  else {
    window.open(url, mode === 'newTab'
      ? '_blank'
      : '_self')
  }
}

/** 当前事件命中了哪个自定义动作 */
function resolveFocusAction(event: KeyboardEvent): string | null {
  const overrides = settings.value.keyboardShortcuts
  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === 'commandPalette')
      continue
    if (comboMatches(resolveShortcut(action.id, overrides), event))
      return action.id
  }
  return null
}

export function isFocusBrowseActive(): boolean {
  return document.documentElement.classList.contains(FOCUS_CLASS)
}

export function getFocusIndex(): number {
  return activeIndex
}

/** 在 App 层安装：监听开关、快捷键与尺寸变化 */
export function useFocusBrowse() {
  const { t } = useI18n()

  /** 把当前 active 卡片加入「稍后再看」 */
  async function addActiveToWatchLater() {
    const toast = useToast()
    const card = cardEls[activeIndex]
    let aid = Number(card?.getAttribute('data-video-aid') || 0)
    if (!aid) {
      const bvid = getActiveCardUrl().match(/\/video\/(BV\w+)/)?.[1]
      if (bvid) {
        try {
          const info = await api.video.getVideoInfo({ bvid })
          if (info.code === 0)
            aid = info.data.aid
        }
        catch {
          // ignore
        }
      }
    }
    if (!aid) {
      toast.error(t('keyboard_toast.watch_later_failed'))
      return
    }
    try {
      const res = await api.watchlater.saveToWatchLater({
        aid,
        csrf: getCSRF(),
      })
      if (res.code === 0)
        toast.success(t('keyboard_toast.watch_later_ok'))
      else
        toast.error(res.message || t('keyboard_toast.watch_later_failed'))
    }
    catch {
      toast.error(t('keyboard_toast.watch_later_failed'))
    }
  }

  /**
   * 聚焦模式的按键在 window 的**捕获阶段**优先接管（方向键 + Space / Enter）。
   *
   * 为什么不用冒泡阶段的 onKeydown：
   * 1. B 站首页轮播 / 其它脚本会监听 ←/→ 并 preventDefault（即使轮播已被聚焦模式隐藏，
   *    它们的 keydown 监听仍挂在文档上），onKeydown 开头有 `event.defaultPrevented` 早退 →
   *    ←/→ 被吞掉，表现成「只有左右键不生效」。
   * 2. Space / Enter 更严重：卡片的原生 `<a>` 激活发生在冒泡阶段之前，
   *    B 站监听也可能先 preventDefault → 我们 return → 默认行为照做 →
   *    主页面 SPA pushState 到视频页（第 81 轮 route-check 因此退出聚焦，e2e 抓到）。
   *    必须在捕获阶段 preventDefault + stopPropagation，才能保证「只开抽屉、不跳主页面」。
   *
   * 只拦「打开类」动作（openNewTab / openInPage）与方向键，其余动作仍走冒泡阶段，
   * 避免把 toast / API 这类逻辑搬两遍。
   */
  function onFocusKeydownCapture(event: KeyboardEvent) {
    if (!isFocusBrowseActive())
      return
    // 刻意不看 event.defaultPrevented：页面脚本（轮播 / 卡片）可能已经把它置 true，
    // 聚焦模式下这些按键必须仍归我们处理；浮层与输入框已在下面单独放行。
    if (event.isComposing)
      return
    // 命令面板 / 设置 / 预览抽屉等浮层打开时全部放行
    if (hasOpenOverlay())
      return
    // 输入框内打字时不接管
    if (isEditableEvent(event))
      return
    // 视频页推荐轨道等模块自己的键盘区域：让给它自己处理
    if (isEventFromOtherKeyboardUi(event))
      return

    // Esc 也必须在捕获阶段判断：抽屉 / 面板关闭的**同一事件**里，捕获阶段它们还开着（放行），
    // 冒泡阶段却已关闭（hasOpenOverlay 变 false）→ 会误退出聚焦模式。
    // 统一在捕获阶段按「事件发生时的浮层状态」决定是否退出。
    if (event.key === 'Escape') {
      event.preventDefault()
      exitFocusBrowse()
      return
    }

    // Enter / Space 对应「打开当前卡片」：必须在捕获阶段挡掉默认行为，
    // 否则卡片 / B 站原生监听会先激活，主页面被 SPA 导航到视频页。
    const action = resolveFocusAction(event)
    if (action === 'openNewTab' || action === 'openInPage') {
      event.preventDefault()
      event.stopPropagation()
      openFocusActiveCard(action === 'openNewTab'
        ? settings.value.keyboardEnterAction
        : settings.value.keyboardSpaceAction)
      return
    }
    // 其它自定义动作仍交给冒泡阶段的 onKeydown（那里有 toast / API 等完整分支）
    if (action)
      return

    // Space / Enter 兜底（不看改键匹配结果）：聚焦模式下这两个键必须由我们接管，
    // 否则聚焦的卡片（<a>）会被浏览器原生激活 → B 站 SPA 导航到视频页 → 整页跳走。
    // 真机实测：resolveFocusAction 未命中时就会走到这里，卡片被激活导致 URL 变化。
    const isSpace = event.key === ' ' || event.code === 'Space'
    const isEnter = event.key === 'Enter' || event.code === 'NumpadEnter'
    if (isSpace || isEnter) {
      event.preventDefault()
      event.stopPropagation()
      openFocusActiveCard(isEnter
        ? settings.value.keyboardEnterAction
        : settings.value.keyboardSpaceAction)
      return
    }

    switch (event.key) {
      // 轨道是横向单行：←/→ 直接切上一张 / 下一张（与滚轮方向一致）
      case 'ArrowLeft':
        event.preventDefault()
        event.stopPropagation()
        focusMove(-1)
        break
      case 'ArrowRight':
        event.preventDefault()
        event.stopPropagation()
        focusMove(1)
        break
      // 轨道没有纵向维度：↑/↓ 保持原有的「上一张 / 下一张」手感，不做列数换算
      case 'ArrowUp':
        event.preventDefault()
        event.stopPropagation()
        focusMove(-1)
        break
      case 'ArrowDown':
        event.preventDefault()
        event.stopPropagation()
        focusMove(1)
        break
      default:
        break
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (!isFocusBrowseActive())
      return
    // 命令面板等浮层打开时，按键交给浮层自己处理（否则 Esc 会同时退出聚焦模式）
    if (hasOpenOverlay() || event.defaultPrevented || event.isComposing)
      return
    // 输入框内打字时不接管方向键与空格
    if (isEditableEvent(event))
      return
    // Esc 已在捕获阶段处理（见 onFocusKeydownCapture），这里不再重复
    // 可自定义动作（Enter / Space 的打开方式由设置决定）
    const action = resolveFocusAction(event)
    if (action) {
      event.preventDefault()
      switch (action) {
        // openNewTab / openInPage 已在捕获阶段处理（防止卡片原生激活导致主页面跳转）
        case 'watchLater':
          void addActiveToWatchLater()
          break
        case 'toggleHelp':
          emitter.emit('toggle-keyboard-help')
          break
        case 'toggleFocusBrowse':
          exitFocusBrowse()
          break
        default:
          break
      }
      return
    }
    // 方向键与 Space / Enter 在「捕获阶段」处理（见 onFocusKeydownCapture）：
    // B 站首页的轮播等脚本会在 document 上对 ←/→ preventDefault，
    // 冒泡阶段再处理就已经被 event.defaultPrevented 拦掉了。
    // Home / End 与网格模式保持一致
    if (event.key === 'Home') {
      event.preventDefault()
      focusMove(-cardEls.length)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      focusMove(cardEls.length)
    }
  }

  /**
   * 第 157 轮：聚焦视图在 window **捕获阶段**吞掉滚轮，导致鼠标悬停在
   * 「继续观看」轨道上时，滚轮仍然只翻 3D Flip 卡片、轨道本身一点不动。
   *
   * 这里先判断事件目标是否落在自己的横向滚动区域里：是就让行（不 preventDefault、
   * 不 stopPropagation），交给该区域的 wheel 处理；否则才当作翻卡。
   */
  function isOwnScrollRegion(target: EventTarget | null): boolean {
    return target instanceof Element
      && Boolean(target.closest('.cw__viewport, .cw__rail, .cw'))
  }

  function onWheel(event: WheelEvent) {
    if (!isFocusBrowseActive() || hasOpenOverlay())
      return
    if (isOwnScrollRegion(event.target))
      return
    event.preventDefault()
    event.stopPropagation()
    if (Math.abs(event.deltaY) < 25)
      return
    focusMove(event.deltaY > 0
      ? 1
      : -1)
  }

  emitter.on('command-toggle-focus-browse', () => {
    if (isFocusBrowseActive())
      exitFocusBrowse()
    else
      enterFocusBrowse()
  })

  /**
   * 页面加载后若上次是「进入」状态，等卡片渲染完再自动进入（第 81 轮）。
   *
   * 第 168 轮重写（用户反馈「刷新后经常卡在网格视图」）：
   * - 不再用「40 × 250ms = 10s」的固定上限：首页自绘先拉接口再渲染，慢的时候超过 10s。
   *   现在上限 30s，并且**事件驱动 + 轮询双管齐下**（卡片 / 自绘层一出现就推进）；
   * - 首页自绘层正在拉接口时先不进入（见 tryAutoEnter），避免把舞台锚在随后被隐藏的旧首页上；
   * - 进入失败不再静默：enterFocusBrowse 返回布尔，失败后重试一次，彻底失败才 warn 并放行网格视图。
   */
  function scheduleAutoEnter() {
    if (autoEnterConsumed || isFocusBrowseActive())
      return
    // 只在首页恢复：这个持久化字段的语义是「首页是否处于聚焦模式」，
    // 在列表页 / 视频页刷新时不应该凭空进入封面流。
    if (!isHomePage())
      return
    if (!settings.value.focusBrowseEnabled)
      return

    stopAutoEnterWait()
    autoEnterTries = 0
    autoEnterDeadline = Date.now() + AUTO_ENTER_MAX_WAIT
    // 兜底轮询：覆盖「卡片 / 自绘层何时出现」这类没有事件可挂的等待
    autoEnterTimer = setInterval(() => {
      if (Date.now() > autoEnterDeadline) {
        console.warn('[bewly] focus browse: auto enter timeout, cards/stage not ready')
        stopAutoEnterWait()
        return
      }
      tryAutoEnter()
    }, AUTO_ENTER_INTERVAL)
    // 事件驱动：首页自绘层挂载完成（pending 标记消失）/ 覆盖层插入 body 时立刻推进
    autoEnterObserver = new MutationObserver(() => {
      if (Date.now() > autoEnterDeadline)
        return
      tryAutoEnter()
    })
    try {
      autoEnterObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: [HOME_DRAWN_PENDING_ATTR],
      })
      if (document.body)
        autoEnterObserver.observe(document.body, { childList: true })
    }
    catch {
      // 观察不到时退回纯轮询
    }
    tryAutoEnter()
  }

  /** 预览抽屉是否打开（抽屉打开期间 App / IframeDrawer 会改主页面 URL，那不是路由跳转） */
  function isIframeDrawerOpen(): boolean {
    return Boolean(document.querySelector('#bewly')?.shadowRoot?.querySelector('.bewly-iframe-drawer'))
  }

  /**
   * 路由变化 → 退出聚焦（不改持久化值）。
   *
   * 第 82 轮重写：改用 `historyChange` 事件（第 40 轮 inject/index.js 包装了 pushState /
   * replaceState 并派发该事件；content script 能收到），不再 500ms 轮询。
   *
   * 判定只看 **pathname**：
   * - 打开预览抽屉时 App / IframeDrawer 会 pushState 到视频页、关闭时再 replaceState 回首页，
   *   这不是路由跳转 → 抽屉打开期间直接忽略；
   * - B 站给 URL 补追踪参数、锚点变化只改 search / hash → 忽略；
   * - 真的跳到另一个 pathname（首页 → /history、/video/BVxxx 等）→ 退出聚焦。
   *
   * 整页导航不派发 historyChange，但那种情况页面会重载，聚焦状态由持久化值决定。
   */
  function onHistoryChange() {
    if (!isFocusBrowseActive())
      return
    if (isIframeDrawerOpen())
      return
    if (location.pathname === focusEntryPathname)
      return
    exitFocusBrowse({ persist: false })
  }

  onMounted(() => {
    window.addEventListener('keydown', onFocusKeydownCapture, { capture: true })
    window.addEventListener('keydown', onKeydown)
    window.addEventListener('wheel', onWheel, { capture: true, passive: false })

    // 第 81 轮：恢复上次的聚焦模式（settings 可能晚于挂载才读出来，所以同时监听变化）
    watch(() => settings.value.focusBrowseEnabled, (enabled) => {
      if (enabled)
        scheduleAutoEnter()
    })
    scheduleAutoEnter()
    // 第 82 轮：路由变化（pushState / replaceState / 浏览器前进后退）→ 只在 pathname 变化时退出聚焦
    window.addEventListener('historyChange', onHistoryChange)
    window.addEventListener('popstate', onHistoryChange)
  })

  onUnmounted(() => {
    window.removeEventListener('keydown', onFocusKeydownCapture, { capture: true })
    window.removeEventListener('keydown', onKeydown)
    window.removeEventListener('wheel', onWheel, { capture: true })
    emitter.off('command-toggle-focus-browse')
    window.removeEventListener('historyChange', onHistoryChange)
    window.removeEventListener('popstate', onHistoryChange)
    stopAutoEnterWait()
    stopTakeoverWatch()
    // 组件卸载（切页面 / 关闭标签页）不属于「用户主动退出」，不改持久化值
    exitFocusBrowse({ persist: false })
  })
}
