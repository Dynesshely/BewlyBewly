import type { ShortcutActionId } from '~/constants/shortcuts'
import { onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from 'vue-toastification'
import { comboMatches, resolveShortcut, SHORTCUT_ACTIONS } from '~/constants/shortcuts'
import { HOME_DRAWN_ACTIVE_CLASS, HOME_DRAWN_PENDING_ATTR } from '~/contentScripts/views/HomeDrawn/constants'
import { settings } from '~/logic'
import { isAiFilterReady, recordAiHistory, scoreCards } from '~/utils/ai'
import api from '~/utils/api'
import { getCSRF } from '~/utils/main'
import emitter from '~/utils/mitt'

const CARD_SELECTOR = '[data-video-card]'
/** 第 115 轮：首页 API 自绘覆盖层里的卡片（不在 #bewly shadow root 内） */
const HOME_DRAWN_CARD_SELECTOR = '#bewly-home-drawn-root [data-video-card]'
// B 站原生页面（搜索页、原生首页模式）的卡片选择器
const NATIVE_CARD_SELECTOR = '.bili-video-card'
const ACTIVE_ATTR = 'data-keyboard-active'
const WHEEL_THRESHOLD = 55

/**
 * 自绘页面的滚动容器清单（第 169 轮收敛到一处）。
 *
 * 这些页面把内容放在自己的 `position: fixed` 覆盖层里、由 `*-shell` 元素滚动，
 * 页面级 `<html>` 并不滚动。全局「锁滚动翻卡」的捕获阶段监听如果把它们一起
 * preventDefault，就会表现为「滚轮完全没反应」。
 *
 * ⚠️ 新增自绘页时同步在这里加（shell 类名 + 覆盖层根 id）：
 *   首页 HomeDrawn / 空间页 Space / 搜索页 Search / 动态页 Dynamic /
 *   频道页 Channel / 热门 Popular / 消息 MessageDrawn / 直播 Live
 */
const DRAWN_SCROLL_SHELLS = [
  '.bewly-home-shell',
  '#bewly-home-drawn-root',
  '.bewly-space-shell',
  '#bewly-space-drawn-root',
  '.bewly-search-shell',
  '#bewly-search-drawn-root',
  '.bewly-dynamic-shell',
  '#bewly-dynamic-drawn-root',
  '.bewly-channel-shell',
  '#bewly-channel-drawn-root',
  '.bewly-popular-shell',
  '#bewly-popular-root',
  '.bewly-message-shell',
  '#bewly-message-drawn-root',
  '.bew-live-shell',
  '.bewly-drawn-shell',
].join(', ')
const NAV_STATE_KEY = 'bewly-keyboard-nav-state'

export type CardSortMode = 'default' | 'views' | 'duration' | 'newest'
export type CardFilterMode = 'all' | 'unwatched' | 'long' | 'followed'

export const cardSortMode = ref<CardSortMode>('default')
export const cardFilterMode = ref<CardFilterMode>('all')

const SORT_ORDER: CardSortMode[] = [
  'default',
  'views',
  'duration',
  'newest',
]
const FILTER_ORDER: CardFilterMode[] = ['all', 'unwatched', 'long', 'followed']

function parseViews(raw: string | null): number {
  if (!raw)
    return 0
  const text = raw.trim().replace(/,/g, '')
  const num = Number.parseFloat(text)
  if (Number.isNaN(num))
    return 0
  if (text.includes('亿'))
    return num * 1e8
  if (text.includes('万'))
    return num * 1e4
  return num
}

function parseDuration(raw: string | null): number {
  if (!raw)
    return 0
  return raw.split(':').reduce((acc, part) => acc * 60 + (Number.parseInt(part, 10) || 0), 0)
}

function parsePublished(raw: string | null): number {
  if (!raw)
    return 0
  const m = raw.match(/(\d+)\s*(分钟|小时|[天周年]|个月)/)
  if (m) {
    const value = Number.parseInt(m[1], 10)
    const unit: Record<string, number> = {
      分钟: 60,
      小时: 3600,
      天: 86400,
      周: 604800,
      个月: 2592000,
      年: 31536000,
    }
    return Date.now() - value * (unit[m[2]] ?? 0) * 1000
  }
  const ts = new Date(raw).getTime()
  return Number.isNaN(ts)
    ? 0
    : ts
}

function matchesFilter(card: HTMLElement): boolean {
  const filter = cardFilterMode.value
  if (filter === 'all')
    return true
  if (filter === 'followed')
    return card.getAttribute('data-video-followed') === '1'
  if (filter === 'long')
    return parseDuration(card.getAttribute('data-video-duration')) >= 600
  // unwatched：没有观看进度标记视为未看
  return card.getAttribute('data-video-progress') === null
}

/**
 * 首页视频卡片的键盘 / 滚轮导航。
 *
 * - 方向键 / 滚轮：切换 active 卡片
 * - Enter：在新标签页打开
 * - Space：在当前标签页打开
 *
 * 行为约定：
 * - 滚轮完全接管（capture + preventDefault + stopPropagation），页面本身不滚动；
 * - 每一次滚轮输入只切换一张卡片（累积 delta 达到阈值触发一次）；
 * - 切换后手动滚动滚动容器，保证 active 卡片始终进入视口。
 */
interface ScrollInstance {
  elements: () => { viewport: HTMLElement, scrollOffsetElement: HTMLElement }
  update?: () => boolean
}

export function useKeyboardCardNavigation(getOsInstance?: () => ScrollInstance | null | undefined) {
  const { t } = useI18n()
  let activeIndex = 0
  let wheelAccum = 0
  let viewportFollowFrame: number | null = null
  let restoreTimers: number[] = []
  let observer: MutationObserver | undefined
  let shadowRootEl: ShadowRoot | null = null

  /**
   * 收集可导航的卡片。
   *
   * 第 115 轮修：首页从第 103 轮起改成 **API 拉取 + 完全自绘**（HomeDrawn），
   * 卡片渲染在 light DOM 的 `#bewly-home-drawn-root` 覆盖层里，**不在 `#bewly` shadow root 内**。
   * 而原来只查 `shadowRootEl`，于是首页：
   *   · 方向键不切高亮（找不到卡片）
   *   · 没有 active 边框高亮
   *   · 页面不跟随高亮卡片滚动
   *   · 聚焦视图（Shift+F，基于同一套高亮）完全无效
   * 但 App.vue 的 `activeCardInfo` 仍能拿到「上一次残留的卡片信息」→
   * 底部出现一个只显示内容概述、却对应不到任何高亮卡片的胶囊（用户看到的那个 Chip）。
   */
  function getCards(): HTMLElement[] {
    // 第 115 轮：HomeDrawn **优先**。
    // 之前是「shadow root 优先」，但 HomeDrawn 接管后旧 Home 只是被隐藏、DOM 还在
    // （30 张卡仍在 shadow 里）→ 高亮被加在看不见的旧卡片上，
    // 于是「有滚动跟随、但看不到任何边框高亮」。
    const drawnCards = Array.from(
      document.querySelectorAll<HTMLElement>(HOME_DRAWN_CARD_SELECTOR),
    )
    if (drawnCards.length)
      return drawnCards
    const bewlyCards = Array.from(shadowRootEl?.querySelectorAll<HTMLElement>(CARD_SELECTOR) ?? [])
    if (bewlyCards.length)
      return bewlyCards
    // 搜索页等原生页面：回退到 B 站原生卡片
    return Array.from(document.querySelectorAll<HTMLElement>(NATIVE_CARD_SELECTOR))
  }

  /** 仅返回当前可见（未被筛选隐藏）的卡片 */
  function getVisibleCards(): HTMLElement[] {
    return getCards().filter(card => card.style.display !== 'none')
  }

  function findActiveIndex(cards: HTMLElement[]): number {
    return cards.findIndex(card => card.hasAttribute(ACTIVE_ATTR))
  }

  /** 首页 API 自绘（HomeDrawn）的滚动容器选择器（第 115 轮） */
  const HOME_DRAWN_SCROLL_SELECTOR = '#bewly-home-drawn-root .bewly-home-shell'

  function getInstance(): ScrollInstance | null {
    // 第 115 轮：HomeDrawn 接管首页时，**页面滚动容器是它自己的 shell**（light DOM），
    // 不是 #bewly shadow 里的 .bewly-scroll-container。原来一律用后者 →
    // 方向键切高亮后「页面不跟随滚动」，聚焦视图也因为滚不动而看起来没生效。
    const drawnShell = document.querySelector<HTMLElement>(HOME_DRAWN_SCROLL_SELECTOR)
    if (drawnShell) {
      return {
        elements: () => ({ viewport: drawnShell, scrollOffsetElement: drawnShell }),
        update: () => false,
      }
    }
    try {
      return getOsInstance?.() ?? null
    }
    catch {
      return null
    }
  }

  /**
   * 应用内浮层选择器（与 App.vue 的 hasShadowOverlay 口径保持一致）。
   *
   * 注意：设置页的根元素是 #settings-window，并没有 .dialog 类，
   * 旧实现只认 .dialog，导致设置页 / 命令面板 / 帮助面板 / iframe 抽屉打开时
   * 键盘导航仍接管滚轮与方向键（设置页因此滚不动）。
   */
  const OVERLAY_SELECTOR = '.dialog, #settings-window, .command-palette-mask, .keyboard-help-mask, .bewly-iframe-drawer'

  /** 有浮层打开时不接管滚轮 / 键盘：把事件完全放行给浮层自己处理 */
  function hasOpenModal(): boolean {
    return !!shadowRootEl?.querySelector(OVERLAY_SELECTOR)
  }

  /**
   * 事件路径里是否包含浮层。
   *
   * shadow DOM 里的事件冒泡到 document 时 target 会被重定向到宿主元素，
   * 光靠 event.target + isEditableTarget 会漏判（例如在设置页搜索框里打字），
   * 因此用 composedPath() 逐个检查祖先节点。
   */
  function isEventInsideOverlay(event: Event): boolean {
    const path = typeof event.composedPath === 'function'
      ? event.composedPath()
      : []
    for (const node of path) {
      if (node instanceof Element && node.closest(OVERLAY_SELECTOR))
        return true
    }
    return false
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    if (!el)
      return false
    if (el.isContentEditable)
      return true
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
      return true
    return !!el.closest?.('input, textarea, select, [contenteditable="true"]')
  }

  /** 焦点在按钮/链接等可交互元素上时，Enter / Space 交给原生行为 */
  function isFocusOnInteractiveElement(): boolean {
    let active = document.activeElement
    while (active?.shadowRoot?.activeElement)
      active = active.shadowRoot.activeElement
    if (!active || active === document.body || active === document.documentElement)
      return false
    const tag = active.tagName
    return tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA'
      || tag === 'SELECT' || (active as HTMLElement).isContentEditable
  }

  function applyActive(cards: HTMLElement[], index: number) {
    cards.forEach((card, i) => {
      if (i === index) {
        card.setAttribute(ACTIVE_ATTR, '')
        card.setAttribute('aria-current', 'true')
      }
      else {
        card.removeAttribute(ACTIVE_ATTR)
        card.removeAttribute('aria-current')
      }
    })
  }

  /**
   * 滚动滚动容器，让 active 卡片完全可见（即时滚动，避免与页面滚动叠加）。
   */
  function scrollCardIntoView(card: HTMLElement) {
    const instance = getInstance()
    if (!instance)
      return

    const elements = instance.elements()
    const viewport = elements.viewport
    const scrollEl = elements.scrollOffsetElement ?? viewport
    const viewportRect = viewport.getBoundingClientRect()
    const cardRect = card.getBoundingClientRect()
    // 顶部留出 sticky tab 栏与间距，底部留一点呼吸空间
    const topPadding = 96
    const bottomPadding = 32
    const currentTop = viewport.scrollTop

    let targetTop = currentTop
    if (cardRect.top < viewportRect.top + topPadding)
      targetTop = currentTop - (viewportRect.top + topPadding - cardRect.top)
    else if (cardRect.bottom > viewportRect.bottom - bottomPadding)
      targetTop = currentTop + (cardRect.bottom - (viewportRect.bottom - bottomPadding))

    if (targetTop === currentTop)
      return

    const clamped = Math.max(0, targetTop)
    // 写入权威 viewport，然后让 OverlayScrollbars 同步内部状态
    viewport.scrollTop = clamped
    try {
      instance.update?.()
    }
    catch {
      // ignore
    }
    scrollEl.scrollTop = clamped

    // 下一帧断言目标卡片已进入视口；若被外部逻辑重置（重渲染/布局变化），再校正一次
    requestAnimationFrame(() => {
      try {
        const currentViewport = instance.elements().viewport
        const vpRect = currentViewport.getBoundingClientRect()
        const rect = card.getBoundingClientRect()
        const visible = rect.bottom > vpRect.top && rect.top < vpRect.bottom
        if (!visible && Math.abs(currentViewport.scrollTop - clamped) > 1)
          currentViewport.scrollTop = clamped
      }
      catch {
        // ignore
      }
    })
  }

  function extractCardInfo(card: HTMLElement) {
    const title = (card.getAttribute('data-video-title') || card.querySelector('h3, [class*="title"]')?.textContent?.trim()) ?? ''
    const meta = card.textContent?.replace(/\s+/g, ' ').trim().slice(0, 160) ?? ''
    return {
      title: title || meta.slice(0, 60),
      meta,
      url: card.getAttribute('data-video-url') || '',
      author: card.getAttribute('data-video-author') || '',
      view: card.getAttribute('data-video-view') || '',
      duration: card.getAttribute('data-video-duration') || '',
      reason: card.querySelector('.video-reason')?.textContent?.trim() || '',
      aiScore: card.getAttribute('data-ai-score') || '',
      aiCategory: card.getAttribute('data-ai-category') || '',
    }
  }

  function focusSearchBar() {
    const root = document.querySelector('#bewly')?.shadowRoot
    const input = root?.querySelector<HTMLInputElement>('#search-wrap input, .search-bar input, input[type="text"]')
    input?.focus()
  }

  /** 按当前筛选/排序取卡片，并同步高亮到结果第一张 */
  function applyFilterAndSort(shouldScroll = true) {
    const cards = getCards()
    if (!cards.length)
      return
    const kept = cards.filter((card: HTMLElement) => matchesFilter(card))
    const hidden = cards.filter((card: HTMLElement) => !kept.includes(card))
    hidden.forEach(card => card.style.display = 'none')
    kept.forEach((card: HTMLElement) => {
      if (card.style.display === 'none')
        card.style.removeProperty('display')
    })

    const sorted = [...kept]
    const sort = cardSortMode.value
    if (sort !== 'default') {
      sorted.sort((a: HTMLElement, b: HTMLElement) => {
        if (sort === 'views')
          return parseViews(b.getAttribute('data-video-view')) - parseViews(a.getAttribute('data-video-view'))
        if (sort === 'duration')
          return parseDuration(b.getAttribute('data-video-duration')) - parseDuration(a.getAttribute('data-video-duration'))
        return parsePublished(b.getAttribute('data-video-published')) - parsePublished(a.getAttribute('data-video-published'))
      })
    }

    // 通过 order 属性让 DOM 顺序与排序结果一致（仅影响 flex/grid 顺序）
    cards.forEach((card: HTMLElement, index: number) => card.style.order = String(sorted.includes(card)
      ? sorted.indexOf(card)
      : 10000 + index))

    const first = sorted[0]
    if (first) {
      const index = cards.indexOf(first)
      activeIndex = index
      applyActive(cards, index)
      if (shouldScroll)
        scrollCardIntoView(first)
    }
    emitter.emit('keyboard-filter-change', {
      sort: cardSortMode.value,
      filter: cardFilterMode.value,
      visible: kept.length,
      total: cards.length,
    })
  }

  /** 用 AI 评分对当前页卡片重排并打标（失败静默保持原状） */
  async function runAiFilter() {
    if (!isAiFilterReady())
      return
    const cards = getVisibleCards()
    if (!cards.length)
      return
    emitter.emit('ai-filter-start', { total: cards.length })
    const metas = cards.map(card => ({
      id: card.getAttribute('data-video-url') || '',
      title: card.getAttribute('data-video-title') || '',
      author: card.getAttribute('data-video-author') || '',
      duration: card.getAttribute('data-video-duration') || '',
      view: card.getAttribute('data-video-view') || '',
      reason: card.querySelector('.video-reason')?.textContent?.trim() || '',
    })).filter(meta => meta.id)
    const scores = await scoreCards(metas)
    const scored = Object.values(scores)
    if (!scored.length) {
      emitter.emit('ai-filter-done', { ok: false })
      return
    }
    // 排序 + 角标 + 可选只保留「推荐」
    const onlyRecommended = settings.value.aiFilterOnlyRecommended
    cards.sort((a, b) => (scores[b.getAttribute('data-video-url') || '']?.score ?? -1) - (scores[a.getAttribute('data-video-url') || '']?.score ?? -1))
    let visibleCount = 0
    cards.forEach((card) => {
      const score = scores[card.getAttribute('data-video-url') || '']
      if (score) {
        card.setAttribute('data-ai-score', String(score.score))
        card.setAttribute('data-ai-category', score.category)
      }
      const isRecommended = score?.category === '推荐'
      if (onlyRecommended && score && !isRecommended)
        card.style.display = 'none'
      else
        card.style.removeProperty('display')
      if (card.style.display !== 'none') {
        card.style.order = String(visibleCount)
        visibleCount++
      }
    })
    const first = cards.find(card => card.style.display !== 'none') ?? cards[0]
    const all = getCards()
    const index = all.indexOf(first)
    if (index >= 0) {
      activeIndex = index
      applyActive(all, index)
      scrollCardIntoView(first)
    }
    emitter.emit('ai-filter-done', { ok: true, count: scored.length, visible: visibleCount })
    void recordAiHistory({
      at: Date.now(),
      total: cards.length,
      scored: scored.length,
      kept: visibleCount,
    })
    void recordAiHistory({
      at: Date.now(),
      total: cards.length,
      scored: scored.length,
      kept: visibleCount,
    })
  }

  function setActive(index: number) {
    const cards = getVisibleCards()
    if (!cards.length)
      return

    const next = Math.min(cards.length - 1, Math.max(0, index))
    activeIndex = next
    applyActive(cards, next)
    scrollCardIntoView(cards[next])
    if (document.activeElement?.matches(HOME_DRAWN_CARD_SELECTOR))
      cards[next].focus({ preventScroll: true })
    emitter.emit('keyboard-active-card', extractCardInfo(cards[next]))
  }

  /** 卡片列表变化（无限加载、组件重建）后补回高亮 */
  /** 键盘模式切换时清理或恢复高亮 */
  function clearActiveHighlight() {
    shadowRootEl?.querySelectorAll(`[${ACTIVE_ATTR}]`).forEach(el => el.removeAttribute(ACTIVE_ATTR))
  }

  function ensureActive() {
    if (!settings.value.keyboardNavEnabled)
      return
    const cards = getCards()
    if (!cards.length)
      return
    if (activeIndex >= cards.length)
      activeIndex = cards.length - 1
    if (findActiveIndex(cards) < 0)
      applyActive(cards, activeIndex)
  }

  /** 第一行卡片数量，用于上下方向键跨行移动 */
  function getColumns(cards: HTMLElement[]): number {
    if (cards.length < 2)
      return 1
    const firstTop = Math.round(cards[0].getBoundingClientRect().top)
    let count = 0
    for (const card of cards) {
      if (Math.round(card.getBoundingClientRect().top) !== firstTop)
        break
      count++
    }
    return Math.max(1, count)
  }

  /** 取卡片对应的视频地址 */
  function getCardUrl(card: HTMLElement | undefined): string {
    return card?.dataset.videoUrl
      || card?.querySelector<HTMLAnchorElement>('a[href*="/video/"]')?.href
      || ''
  }

  function getCurrentCard(): HTMLElement | undefined {
    const cards = getVisibleCards()
    const current = findActiveIndex(cards)
    return cards[current >= 0
      ? current
      : activeIndex]
  }

  /**
   * 按设置里的打开方式打开当前卡片：
   * - newTab：新标签页
   * - currentTab：当前标签页真实跳转
   * - preview：页面内预览抽屉（iframe）
   */
  function openActive(mode: 'newTab' | 'currentTab' | 'preview') {
    const card = getCurrentCard()
    const url = getCardUrl(card)
    if (!url)
      return
    if (mode === 'preview') {
      emitter.emit('open-video-preview', url)
    }
    else {
      if (mode === 'currentTab' && card?.matches(HOME_DRAWN_CARD_SELECTOR)) {
        card.focus({ preventScroll: true })
        emitter.emit('save-home-visit')
      }
      window.open(url, mode === 'newTab'
        ? '_blank'
        : '_self')
    }
  }

  /** 从卡片里解析出 aid（原生卡片没有 data-video-aid，退回 bvid 查询） */
  async function resolveAid(card: HTMLElement | undefined): Promise<number> {
    const direct = Number(card?.getAttribute('data-video-aid') || 0)
    if (direct > 0)
      return direct
    const bvid = getCardUrl(card).match(/\/video\/(BV\w+)/)?.[1]
    if (!bvid)
      return 0
    try {
      const res = await api.video.getVideoInfo({ bvid })
      if (res.code === 0)
        return res.data.aid
    }
    catch {
      // ignore
    }
    return 0
  }

  /** 把当前卡片加入「稍后再看」 */
  async function addActiveToWatchLater() {
    const toast = useToast()
    const aid = await resolveAid(getCurrentCard())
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

  /** 当前事件命中了哪个自定义动作 */
  function resolveAction(event: KeyboardEvent): ShortcutActionId | null {
    const overrides = settings.value.keyboardShortcuts
    for (const action of SHORTCUT_ACTIONS) {
      if (comboMatches(resolveShortcut(action.id, overrides), event))
        return action.id
    }
    return null
  }

  /** 打开当前卡片右键菜单（原生卡片 / Bewly 卡片均尽力触发） */
  function openContextMenu(card: HTMLElement | undefined) {
    if (!card)
      return
    const rect = card.getBoundingClientRect()
    card.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + 20,
      clientY: rect.top + 20,
    }))
  }

  function isFocusBrowseMode(): boolean {
    return document.documentElement.classList.contains('bewly-focus-browse')
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing)
      return

    const overrides = settings.value.keyboardShortcuts

    // 命令面板是全局入口：聚焦浏览模式下、键盘导航关闭时都要可用
    if (comboMatches(resolveShortcut('commandPalette', overrides), event)) {
      event.preventDefault()
      emitter.emit('toggle-command-palette')
      return
    }
    // 其余按键交给聚焦浏览模式自己处理
    if (isFocusBrowseMode())
      return
    // 键盘模式关闭：不接管其他按键，恢复原版鼠标点选
    if (!settings.value.keyboardNavEnabled)
      return
    // 帮助面板自身的开关必须在面板打开时也能生效，否则打开后按同一个键关不掉。
    // 注意：这段必须放在浮层判断之前；面板没开时由下面 action switch 的 toggleHelp 负责打开。
    const helpPanelOpen = Boolean(
      shadowRootEl?.querySelector('.keyboard-help-mask, .keyboard-help-panel'),
    )
    if (helpPanelOpen && comboMatches(resolveShortcut('toggleHelp', overrides), event)) {
      event.preventDefault()
      emitter.emit('toggle-keyboard-help')
      return
    }
    // 浮层打开时放行所有导航键（方向键 / PageDown / Space / Enter 交给原生行为）；
    // 同时用 composedPath 兜底（shadow DOM 的 target 会被重定向到宿主，isEditableTarget 可能失效）。
    if (hasOpenModal() || isEventInsideOverlay(event) || isEditableTarget(event.target))
      return

    const cards = getVisibleCards()
    if (!cards.length)
      return

    const current = findActiveIndex(cards)
    const base = current >= 0
      ? current
      : activeIndex
    const columns = getColumns(cards)

    // 方向键 / Home / End 是导航语义（网格模式要按列数换算），保持固定
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault()
        setActive(base + 1)
        return
      case 'ArrowLeft':
        event.preventDefault()
        setActive(base - 1)
        return
      case 'ArrowDown':
        event.preventDefault()
        setActive(base + columns)
        return
      case 'ArrowUp':
        event.preventDefault()
        setActive(base - columns)
        return
      case 'Home':
        event.preventDefault()
        setActive(0)
        return
      case 'End':
        event.preventDefault()
        setActive(cards.length - 1)
        return
      default:
        break
    }

    const action = resolveAction(event)
    if (!action)
      return

    // Enter / Space 落在按钮、链接等可交互元素上时交给原生行为
    if ((action === 'openNewTab' || action === 'openInPage') && isFocusOnInteractiveElement())
      return

    event.preventDefault()

    switch (action) {
      case 'openNewTab':
        openActive(settings.value.keyboardEnterAction)
        break
      case 'openInPage':
        openActive(settings.value.keyboardSpaceAction)
        break
      case 'watchLater':
        void addActiveToWatchLater()
        break
      case 'contextMenu':
        openContextMenu(cards[base])
        break
      case 'cycleSort': {
        const next = SORT_ORDER[(SORT_ORDER.indexOf(cardSortMode.value) + 1) % SORT_ORDER.length]
        cardSortMode.value = next
        applyFilterAndSort()
        break
      }
      case 'cycleFilter': {
        const next = FILTER_ORDER[(FILTER_ORDER.indexOf(cardFilterMode.value) + 1) % FILTER_ORDER.length]
        cardFilterMode.value = next
        applyFilterAndSort()
        break
      }
      case 'toggleInfo':
        emitter.emit('toggle-card-info-detail')
        break
      case 'queueCard':
        if (cards[base])
          emitter.emit('queue-card', extractCardInfo(cards[base]))
        break
      case 'aiFilter':
        void runAiFilter()
        break
      case 'focusSearch':
        focusSearchBar()
        break
      case 'toggleHelp':
        emitter.emit('toggle-keyboard-help')
        break
      case 'toggleFocusBrowse':
        emitter.emit('command-toggle-focus-browse')
        break
      default:
        break
    }
  }

  function normalizeWheelDelta(event: WheelEvent): number {
    if (event.deltaMode === 1)
      return event.deltaY * 40
    if (event.deltaMode === 2)
      return event.deltaY * 800
    return event.deltaY
  }

  /** 页面正常滚动时，让高亮跟随视口内第一张卡片（不触发滚动跟随） */
  function followActiveToViewport() {
    const instance = getInstance()
    const cards = getCards()
    if (!instance || !cards.length)
      return
    try {
      const vpRect = instance.elements().viewport.getBoundingClientRect()
      const visible = cards.find((card) => {
        if (card.style.display === 'none')
          return false
        const rect = card.getBoundingClientRect()
        return rect.bottom > vpRect.top + 96 && rect.top < vpRect.bottom - 32
      })
      if (!visible)
        return
      const index = cards.indexOf(visible)
      if (index >= 0 && index !== findActiveIndex(cards)) {
        activeIndex = index
        applyActive(cards, index)
      }
    }
    catch {
      // ignore
    }
  }

  function handleWheel(event: WheelEvent) {
    // 浮层（设置 / 命令面板 / 帮助 / iframe 抽屉）打开时完全放行滚轮：
    // 交给浮层自己的滚动容器，键盘卡片导航既不 preventDefault 也不切换卡片。
    if (hasOpenModal() || isEventInsideOverlay(event))
      return
    // 第 157 轮：继续观看轨道是独立的横向滚动区，滚轮应交给它自己，不要被卡片导航吞掉
    if (event.target instanceof Element && event.target.closest('.cw__viewport, .cw__rail, .cw'))
      return
    // 第 161 轮：自绘页面（个人主页 / 首页自绘层等）有自己的滚动容器，
    // 全局「锁滚动翻卡」会把它们的滚轮一起吞掉，用户看到的就是「滚轮滚不动」。
    // 第 169 轮：把清单补齐 —— 之前只列了空间页 / 首页，搜索结果页的
    // `.bewly-search-shell` 不在其中，于是「搜索结果页滚轮失效」。
    // 新增自绘页时**必须**把它的 shell / root 加到这里（见下方 shell 清单）。
    if (event.target instanceof Element && event.target.closest(DRAWN_SCROLL_SHELLS))
      return
    // 聚焦浏览模式自己处理滚轮
    if (isFocusBrowseMode())
      return
    // 键盘模式关闭：不接管滚轮，恢复原版滚动
    if (!settings.value.keyboardNavEnabled)
      return
    // 模式二：不接管滚轮，页面正常滚动，高亮跟随视口内卡片
    if (!settings.value.keyboardNavLockScroll) {
      if (viewportFollowFrame === null) {
        viewportFollowFrame = requestAnimationFrame(() => {
          viewportFollowFrame = null
          if (settings.value.keyboardNavEnabled && !settings.value.keyboardNavLockScroll)
            followActiveToViewport()
        })
      }
      return
    }
    if (isEditableTarget(event.target))
      return

    const cards = getCards()
    if (!cards.length)
      return

    // 完全接管滚轮：页面不滚动，只做卡片切换
    event.preventDefault()
    event.stopPropagation()

    wheelAccum += normalizeWheelDelta(event)
    if (Math.abs(wheelAccum) < WHEEL_THRESHOLD)
      return

    const direction = wheelAccum > 0
      ? 1
      : -1
    // 每一下输入只切换一次，丢弃余量避免一次滚动跳过多张
    wheelAccum = 0

    const current = findActiveIndex(cards)
    const base = current >= 0
      ? current
      : activeIndex
    setActive(base + direction)
  }

  function saveNavigationState() {
    if (document.documentElement.classList.contains(HOME_DRAWN_ACTIVE_CLASS))
      return
    try {
      const cards = getCards()
      const instance = getInstance()
      const active = cards.findIndex(card => card.hasAttribute(ACTIVE_ATTR))
      const url = active >= 0
        ? cards[active].getAttribute('data-video-url')
        : null
      sessionStorage.setItem(NAV_STATE_KEY, JSON.stringify({
        scrollTop: instance?.elements().viewport.scrollTop ?? 0,
        url,
      }))
    }
    catch {
      // ignore
    }
  }

  function restoreNavigationState() {
    const html = document.documentElement
    if (html.classList.contains(HOME_DRAWN_ACTIVE_CLASS) || html.hasAttribute(HOME_DRAWN_PENDING_ATTR))
      return
    try {
      const raw = sessionStorage.getItem(NAV_STATE_KEY)
      if (!raw)
        return
      const state = JSON.parse(raw) as { scrollTop?: number, url?: string | null }
      const cards = getCards()
      if (!cards.length)
        return
      const index = state.url
        ? cards.findIndex(card => card.getAttribute('data-video-url') === state.url)
        : -1
      if (index >= 0) {
        activeIndex = index
        applyActive(cards, index)
        scrollCardIntoView(cards[index])
        return
      }
      const instance = getInstance()
      if (instance && state.scrollTop)
        instance.elements().viewport.scrollTop = state.scrollTop
    }
    catch {
      // ignore
    }
  }

  emitter.on('command-cycle-sort', () => {
    const next = SORT_ORDER[(SORT_ORDER.indexOf(cardSortMode.value) + 1) % SORT_ORDER.length]
    cardSortMode.value = next
    applyFilterAndSort()
  })
  emitter.on('command-cycle-filter', () => {
    const next = FILTER_ORDER[(FILTER_ORDER.indexOf(cardFilterMode.value) + 1) % FILTER_ORDER.length]
    cardFilterMode.value = next
    applyFilterAndSort()
  })
  watch(() => settings.value.keyboardNavEnabled, (enabled) => {
    syncKeyboardModeFlag()
    if (enabled) {
      ensureActive()
    }
    else {
      clearActiveHighlight()
    }
  })

  emitter.on('command-focus-search', () => focusSearchBar())
  function syncKeyboardModeFlag() {
    document.documentElement.toggleAttribute('data-keyboard-nav-disabled', !settings.value.keyboardNavEnabled)
  }

  emitter.on('command-toggle-keyboard-mode', () => {
    settings.value.keyboardNavEnabled = !settings.value.keyboardNavEnabled
    syncKeyboardModeFlag()
    if (!settings.value.keyboardNavEnabled)
      clearActiveHighlight()
    else
      ensureActive()
  })
  emitter.on('command-run-ai-filter', () => {
    void runAiFilter()
  })
  function restoreHomeHighlight(card: HTMLElement) {
    if (!settings.value.keyboardNavEnabled)
      return
    const cards = getVisibleCards()
    const index = cards.indexOf(card)
    if (index < 0)
      return
    activeIndex = index
    applyActive(cards, index)
    emitter.emit('keyboard-active-card', extractCardInfo(card))
  }

  onMounted(() => {
    syncKeyboardModeFlag()
    shadowRootEl = document.querySelector('#bewly')?.shadowRoot ?? null
    window.addEventListener('keydown', handleKeydown)
    window.addEventListener('pagehide', saveNavigationState)
    emitter.on('restore-home-card-highlight', restoreHomeHighlight)
    // capture 阶段接管，先于 OverlayScrollbars 内部的 wheel 处理
    document.addEventListener('wheel', handleWheel, { capture: true, passive: false })
    // 从播放页返回后恢复滚动位置与高亮卡片
    restoreTimers = [600, 1500].map(delay => window.setTimeout(restoreNavigationState, delay))

    if (shadowRootEl) {
      observer = new MutationObserver(() => ensureActive())
      observer.observe(shadowRootEl, { childList: true, subtree: true })
      ensureActive()
    }
  })

  onUnmounted(() => {
    emitter.off('command-cycle-sort')
    emitter.off('command-cycle-filter')
    emitter.off('command-focus-search')
    emitter.off('command-toggle-keyboard-mode')
    emitter.off('command-run-ai-filter')
    emitter.off('restore-home-card-highlight', restoreHomeHighlight)
    window.removeEventListener('keydown', handleKeydown)
    window.removeEventListener('pagehide', saveNavigationState)
    document.removeEventListener('wheel', handleWheel, { capture: true })
    if (viewportFollowFrame !== null)
      cancelAnimationFrame(viewportFollowFrame)
    restoreTimers.forEach(timer => window.clearTimeout(timer))
    observer?.disconnect()
    shadowRootEl?.querySelectorAll(ACTIVE_ATTR).forEach(el => el.removeAttribute(ACTIVE_ATTR))
  })
}
