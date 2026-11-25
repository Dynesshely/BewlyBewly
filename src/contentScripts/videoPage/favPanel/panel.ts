/**
 * 视频页「收藏」自绘面板（第 154 轮）。
 *
 * # 背景
 *
 * 之前点自绘收藏按钮 = 转发生成原生 `.video-fav` 的 click，依赖 B 站自己的收藏夹弹窗。
 * 用户反馈该弹窗偶现不显示（点了没反应），所以这里改为**完全自绘**：
 * 自己拉收藏夹列表、自己提交 deal，不再触碰原生弹窗。
 *
 * # 交互
 *
 * - 锚定在收藏按钮上方（空间不够自动翻到下方），带箭头指向按钮；
 * - 列表 = 我的全部收藏夹（名称 + 条目数），当前视频已收藏的夹显示勾选；
 * - 多选 → 「保存」一次性提交（新增 + 移除合并成**一次** deal 调用）；
 * - 「新建收藏夹」内联表单，创建成功后自动勾选；
 * - 点击外部 / Esc 关闭；Tab 在面板内循环（弹出层焦点不外泄）；
 * - 未登录只显示登录提示，不发任何写请求、不弹任何原生东西；
 * - 加载中 / 失败（含风控 -352 / -412）都有明确文案与「重试」入口。
 *
 * # 与工具栏的边界
 *
 * 本文件**不 import toolbar**：状态变化通过 `onSaved` 回调交回调用方
 * （由调用方更新 is-active、bumpStatDelta、toast），避免循环依赖。
 * 样式在页面级 `videoPage.scss` 的「收藏面板」段（面板挂在 document.body，
 * 不在 shadow 树里，样式必须是页面级的）。
 */
import type { FavFolder } from './api'

import { showToast } from '../actions'
import {
  createFavFolder,
  dealFavorite,
  describeError,
  FAV_FOLDER_TITLE_MAX,
  fetchFavFolders,
  fetchLoginMid,
  isLoginRequiredError,
} from './api'
import { formatMessage, getFavPanelMessages } from './i18n'

const PANEL_ID = 'bewly-fav-panel'
/** 面板与锚点按钮之间的间距（箭头高度） */
const GAP = 12
/** 视口边缘留白 */
const EDGE = 8

function messages() {
  return getFavPanelMessages()
}

/** 保存成功后的回调：调用方据此更新按钮激活态与信息栏增量 */
export interface FavPanelCallbacks {
  /** 解析当前视频 aid（面板打开后才需要，避免无谓请求） */
  resolveAid: () => Promise<number | null>
  /**
   * 重新解析锚点按钮。
   *
   * 工具栏会按激活态签名整块重绘（点收藏后状态可能变化），旧的按钮节点会脱离文档；
   * 面板每次定位都拿一次新节点，避免「因为按钮被替换就把面板关掉」。
   */
  resolveAnchor: () => HTMLElement | null
  /**
   * 保存成功。
   *
   * @param favorited 保存后「该视频是否在任一收藏夹里」
   */
  onSaved: (favorited: boolean) => void
}

/** 面板状态机 */
type PanelState
  = | { kind: 'loading' }
    | { kind: 'login' }
    | { kind: 'error', message: string }
    | { kind: 'ready' }

/** 当前 URL 上的 bvid（SPA 切换视频时 URL 会变，面板据此自检） */
function bvidFromUrl(): string {
  return location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1] ?? ''
}

interface Session {
  anchor: HTMLElement
  callbacks: FavPanelCallbacks
  /** 打开面板时的 bvid：切视频后面板必须收起，否则保存会写到上一个视频 */
  bvid: string
  aid: number | null
  mid: number | null
  folders: FavFolder[]
  /** 打开时的勾选集合（算增量用） */
  initial: Set<number>
  selected: Set<number>
  state: PanelState
  saving: boolean
  /** 新建表单是否展开 */
  creating: boolean
  /** 新建表单里已输入的名称（重渲染后回填） */
  createTitle: string
  createError: string
  saveError: string
}

let session: Session | null = null
let panelEl: HTMLElement | null = null
let arrowEl: HTMLElement | null = null
let outsideHandler: ((event: Event) => void) | null = null
let keyHandler: ((event: KeyboardEvent) => void) | null = null
let repositionHandler: (() => void) | null = null
/** 重新定位的 rAF 句柄（滚动时合并） */
let layoutFrame = 0

function isConnected(node: Element | null | undefined): node is HTMLElement {
  return Boolean(node?.isConnected)
}

/** 收藏夹条目数文案：「142 条」 */
function countLabel(count: number): string {
  return formatMessage(messages().mediaCount, { count })
}

/* #region 渲染 */

function renderShell(): HTMLElement {
  const el = document.createElement('div')
  el.id = PANEL_ID
  el.className = 'bvp-fav'
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-modal', 'false')
  el.setAttribute('aria-label', messages().dialogLabel)
  // tabindex=-1 让面板本身可聚焦（打开时先落在容器上，读屏会先念标题）
  el.tabIndex = -1
  return el
}

function render(): void {
  if (!panelEl || !session)
    return
  const t = messages()
  const state = session.state
  panelEl.textContent = ''

  // 箭头
  const arrow = document.createElement('span')
  arrow.className = 'bvp-fav__arrow'
  arrow.setAttribute('aria-hidden', 'true')
  arrowEl = arrow
  panelEl.appendChild(arrow)

  // 头部
  const head = document.createElement('div')
  head.className = 'bvp-fav__head'
  const title = document.createElement('span')
  title.className = 'bvp-fav__title'
  title.textContent = t.title
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'bvp-fav__close'
  close.title = t.close
  close.setAttribute('aria-label', t.close)
  close.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
  close.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    closePanel(true)
  })
  head.append(title, close)
  panelEl.appendChild(head)

  // 主体
  const body = document.createElement('div')
  body.className = 'bvp-fav__body'
  panelEl.appendChild(body)

  if (state.kind === 'loading') {
    const loading = document.createElement('div')
    loading.className = 'bvp-fav__hint'
    loading.textContent = t.loading
    body.appendChild(loading)
    return
  }

  if (state.kind === 'login') {
    body.appendChild(buildLoginState())
    return
  }

  if (state.kind === 'error') {
    body.appendChild(buildErrorState(state.message))
    return
  }

  // ready：列表
  if (!session.folders.length) {
    const empty = document.createElement('div')
    empty.className = 'bvp-fav__hint'
    empty.textContent = t.empty
    body.appendChild(empty)
  }
  else {
    const list = document.createElement('div')
    list.className = 'bvp-fav__list'
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', t.dialogLabel)
    for (const folder of session.folders)
      list.appendChild(buildFolderRow(folder))
    body.appendChild(list)
  }

  panelEl.appendChild(buildFoot())
}

function buildLoginState(): HTMLElement {
  const t = messages()
  const wrap = document.createElement('div')
  wrap.className = 'bvp-fav__state'
  wrap.innerHTML = `<div class="bvp-fav__state-title">${t.loginTitle}</div><div class="bvp-fav__state-hint">${t.loginHint}</div>`
  return wrap
}

function buildErrorState(message: string): HTMLElement {
  const t = messages()
  const wrap = document.createElement('div')
  wrap.className = 'bvp-fav__state'
  wrap.setAttribute('role', 'alert')
  const text = document.createElement('div')
  text.className = 'bvp-fav__state-hint'
  text.textContent = message
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.className = 'bvp-fav__retry'
  retry.textContent = t.retry
  retry.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    void load()
  })
  wrap.append(text, retry)
  return wrap
}

function buildFolderRow(folder: FavFolder): HTMLElement {
  const row = document.createElement('label')
  row.className = 'bvp-fav__row'
  row.dataset.folderId = String(folder.id)

  const input = document.createElement('input')
  input.type = 'checkbox'
  input.className = 'bvp-fav__check'
  input.checked = session?.selected.has(folder.id) ?? false
  input.addEventListener('change', () => {
    if (!session)
      return
    if (input.checked)
      session.selected.add(folder.id)
    else
      session.selected.delete(folder.id)
    // 只更新脚注与勾选框样式，不整树重建（保住焦点）
    row.classList.toggle('is-checked', input.checked)
    updateFoot()
  })

  const box = document.createElement('span')
  box.className = 'bvp-fav__box'
  box.setAttribute('aria-hidden', 'true')
  box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'

  const name = document.createElement('span')
  name.className = 'bvp-fav__name'
  name.textContent = folder.title
  name.title = folder.title

  const count = document.createElement('span')
  count.className = 'bvp-fav__count'
  count.textContent = countLabel(folder.mediaCount)

  row.classList.toggle('is-checked', input.checked)
  row.append(input, box, name, count)
  return row
}

/** 底部区域（选择摘要 + 新建 + 保存）；`updateFoot` 只改摘要与按钮态 */
function buildFoot(): HTMLElement {
  const t = messages()
  const foot = document.createElement('div')
  foot.className = 'bvp-fav__foot'

  // 新建收藏夹
  if (session?.creating) {
    foot.appendChild(buildCreateForm())
    return foot
  }

  const summary = document.createElement('span')
  summary.className = 'bvp-fav__summary'
  // 初次渲染就要有文案（updateFoot 靠 querySelector 找节点，而 foot 这时还没入树）
  summary.textContent = session?.selected.size
    ? formatMessage(t.selectedCount, { count: session.selected.size })
    : t.noSelection
  foot.appendChild(summary)

  const create = document.createElement('button')
  create.type = 'button'
  create.className = 'bvp-fav__link'
  create.textContent = t.newFolder
  create.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (!session)
      return
    session.creating = true
    session.createError = ''
    render()
    panelEl?.querySelector<HTMLInputElement>('.bvp-fav__input')?.focus()
  })

  const saveBtn = document.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'bvp-fav__save'
  saveBtn.dataset.role = 'save'
  saveBtn.textContent = t.save
  saveBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    void save()
  })

  const actions = document.createElement('div')
  actions.className = 'bvp-fav__actions'
  actions.append(create, saveBtn)
  foot.appendChild(actions)

  // 错误提示行（保存失败时不清空、不静默）
  if (session?.saveError) {
    const err = document.createElement('div')
    err.className = 'bvp-fav__error'
    err.setAttribute('role', 'alert')
    err.textContent = session.saveError
    foot.insertBefore(err, foot.firstChild)
  }

  updateFoot()
  return foot
}

function buildCreateForm(): HTMLElement {
  const t = messages()
  const wrap = document.createElement('div')
  wrap.className = 'bvp-fav__create'

  const input = document.createElement('input')
  input.className = 'bvp-fav__input'
  input.type = 'text'
  input.maxLength = FAV_FOLDER_TITLE_MAX
  input.placeholder = t.newFolderPlaceholder
  input.setAttribute('aria-label', t.newFolderPlaceholder)
  // 创建失败会重渲染，把用户已输入的名称带回来
  input.value = session?.createTitle ?? ''
  // 面板开着时不许原生快捷键 / B 站委托抢键（document 捕获层已统一 stopPropagation，
  // 这里只处理 Enter 提交 / Esc 收起）
  input.addEventListener('input', () => {
    if (session)
      session.createTitle = input.value
  })
  input.addEventListener('keydown', (event) => {
    // 这里**不能** stopPropagation：Esc 要靠冒泡到面板（onPanelKeydown）才收得起来
    // （「不把按键交给 B 站快捷键」由面板那层统一挡）
    if (event.key === 'Enter') {
      event.preventDefault()
      void submitCreate()
    }
  })

  const create = document.createElement('button')
  create.type = 'button'
  create.className = 'bvp-fav__save'
  create.textContent = t.create
  create.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    void submitCreate()
  })

  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'bvp-fav__link'
  cancel.textContent = t.cancel
  cancel.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (session) {
      session.creating = false
      session.createTitle = ''
      session.createError = ''
      render()
    }
  })

  const actions = document.createElement('div')
  actions.className = 'bvp-fav__actions'
  actions.append(cancel, create)

  wrap.append(input, actions)

  if (session?.createError) {
    const err = document.createElement('div')
    err.className = 'bvp-fav__error'
    err.setAttribute('role', 'alert')
    err.textContent = session.createError
    wrap.appendChild(err)
  }
  return wrap
}

/** 只刷新底部摘要 / 保存按钮（勾选时不重建整棵 DOM） */
function updateFoot(): void {
  if (!panelEl || !session)
    return
  const t = messages()
  const summary = panelEl.querySelector<HTMLElement>('.bvp-fav__summary')
  if (summary) {
    summary.textContent = session.selected.size
      ? formatMessage(t.selectedCount, { count: session.selected.size })
      : t.noSelection
  }
  const saveBtn = panelEl.querySelector<HTMLButtonElement>('.bvp-fav__save[data-role="save"]')
  if (saveBtn) {
    saveBtn.disabled = session.saving
    saveBtn.textContent = session.saving
      ? t.saving
      : t.save
  }
}

/* #endregion */

/* #region 数据 */

async function load(): Promise<void> {
  const current = session
  if (!current)
    return
  current.state = { kind: 'loading' }
  current.saveError = ''
  render()

  // 没有登录 cookie 时直接给登录提示，连请求都不发（避免一条注定 -101 的请求）
  if (!/(?:^|;\s*)DedeUserID=/.test(document.cookie)) {
    current.state = { kind: 'login' }
    render()
    return
  }

  let aid = current.aid
  if (!aid) {
    try {
      aid = await current.callbacks.resolveAid()
    }
    catch {
      aid = null
    }
    current.aid = aid
  }
  if (!aid) {
    current.state = { kind: 'error', message: '无法识别当前视频的 aid，请刷新页面后重试' }
    render()
    return
  }

  try {
    if (!current.mid)
      current.mid = await fetchLoginMid()
    if (!current.mid) {
      current.state = { kind: 'login' }
      render()
      return
    }
    const folders = await fetchFavFolders(current.mid, aid)
    // 期间面板被关掉 / 重开成另一个 session：这次结果作废，不能写进新 session
    if (session !== current)
      return
    session.folders = folders
    session.initial = new Set(folders.filter(folder => folder.favState).map(folder => folder.id))
    session.selected = new Set(session.initial)
    session.state = { kind: 'ready' }
    render()
    layout()
  }
  catch (error) {
    if (session !== current)
      return
    if (isLoginRequiredError(error)) {
      current.state = { kind: 'login' }
    }
    else {
      current.state = {
        kind: 'error',
        message: describeError(error),
      }
    }
    render()
    layout()
  }
}

async function save(): Promise<void> {
  if (!session || session.saving || session.state.kind !== 'ready')
    return
  const aid = session.aid
  if (!aid) {
    session.saveError = '无法识别当前视频的 aid'
    render()
    return
  }

  const current = session
  const add: number[] = []
  const del: number[] = []
  for (const id of current.selected) {
    if (!current.initial.has(id))
      add.push(id)
  }
  for (const id of current.initial) {
    if (!current.selected.has(id))
      del.push(id)
  }
  const favorited = current.selected.size > 0

  // 没有增删就不用发请求（否则未收藏时点「保存」会得到一句误导性的「已取消收藏」）
  if (!add.length && !del.length) {
    showToast(messages().noChangeToast)
    closePanel(true)
    return
  }

  current.saving = true
  current.saveError = ''
  updateFoot()

  try {
    await dealFavorite(aid, add, del)
    const t = messages()
    showToast(favorited
      ? t.savedToast
      : t.removedToast)
    const callbacks = current.callbacks
    closePanel(true)
    callbacks.onSaved(favorited)
  }
  catch (error) {
    if (session !== current)
      return
    current.saving = false
    current.saveError = describeError(error)
    render()
  }
}

async function submitCreate(): Promise<void> {
  const current = session
  if (!current)
    return
  const input = panelEl?.querySelector<HTMLInputElement>('.bvp-fav__input')
  const title = (input?.value ?? '').trim()
  const t = messages()

  if (!title) {
    current.createError = t.newFolderPlaceholder
    render()
    return
  }
  if (title.length > FAV_FOLDER_TITLE_MAX) {
    current.createError = `收藏夹名称不能超过 ${FAV_FOLDER_TITLE_MAX} 个字`
    render()
    return
  }

  try {
    const folder = await createFavFolder(title)
    if (session !== current)
      return
    current.folders = [
      ...current.folders.filter(item => item.id !== folder.id),
      // 真机：新建后的夹 media_count = 0、fav_state = 0，先加进列表并自动勾选
      { ...folder, mediaCount: 0, favState: false },
    ]
    current.selected.add(folder.id)
    current.creating = false
    current.createTitle = ''
    current.createError = ''
    current.state = { kind: 'ready' }
    render()
    layout()
  }
  catch (error) {
    if (session !== current)
      return
    current.createError = `${t.createFailed}：${describeError(error)}`
    render()
    layout()
  }
}

/* #endregion */

/* #region 定位 / 关闭 / 焦点 */

/** 当前锚点：优先原节点，被工具栏重绘掉了就重新解析 */
function currentAnchor(): HTMLElement | null {
  if (!session)
    return null
  if (isConnected(session.anchor))
    return session.anchor
  const fresh = session.callbacks.resolveAnchor()
  if (fresh) {
    session.anchor = fresh
    return fresh
  }
  return null
}

function layout(): void {
  if (!panelEl || !session)
    return
  // 切视频（SPA 换 bvid）后面板里的 aid / 勾选态都属于上一个视频，直接收起
  if (session.bvid && bvidFromUrl() && session.bvid !== bvidFromUrl()) {
    closePanel(false)
    return
  }
  const anchor = currentAnchor()
  if (!anchor) {
    // 按钮彻底不存在（切集 / 卸载）：面板跟着收起，不留下孤儿浮层
    closePanel(false)
    return
  }

  const rect = anchor.getBoundingClientRect()
  // 先量尺寸（宽度由 CSS 固定，高度受 max-height 限制）
  const width = panelEl.offsetWidth
  const height = panelEl.offsetHeight

  const fitsAbove = rect.top - GAP - height >= EDGE
  const fitsBelow = rect.bottom + GAP + height <= window.innerHeight - EDGE
  // 默认放上方（工具栏在播放器下方，上方空间天然更大）；都放不下时按剩余空间多的那侧
  const placeAbove = fitsAbove || !fitsBelow

  const top = placeAbove
    ? rect.top - GAP - height
    : rect.bottom + GAP
  const centerX = rect.left + rect.width / 2
  const maxLeft = window.innerWidth - width - EDGE
  const left = Math.min(Math.max(EDGE, centerX - width / 2), Math.max(EDGE, maxLeft))

  panelEl.style.left = `${Math.round(left)}px`
  panelEl.style.top = `${Math.round(Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE)))}px`
  panelEl.dataset.placement = placeAbove
    ? 'top'
    : 'bottom'

  if (arrowEl) {
    const arrowLeft = Math.min(Math.max(14, centerX - left), Math.max(14, width - 14))
    arrowEl.style.left = `${Math.round(arrowLeft)}px`
  }
}

function scheduleLayout(): void {
  if (layoutFrame)
    return
  layoutFrame = window.requestAnimationFrame(() => {
    layoutFrame = 0
    layout()
  })
}

/** 面板内可聚焦元素（按 DOM 顺序） */
function focusable(): HTMLElement[] {
  if (!panelEl)
    return []
  return Array.from(panelEl.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
  ))
}

function bindGlobal(): void {
  outsideHandler = (event: Event) => {
    const target = event.target
    if (!(target instanceof Node) || !session)
      return
    if (panelEl?.contains(target))
      return
    // 锚点按钮自己的点击交给调用方的 toggle，避免「先关再开」
    if (currentAnchor()?.contains(target))
      return
    closePanel(false)
  }
  document.addEventListener('pointerdown', outsideHandler, true)

  keyHandler = (event: KeyboardEvent) => {
    if (!session)
      return
    // 这里**只处理 Tab**（焦点锁），Esc 与「不冒泡给原生快捷键」都在面板自身的
    // keydown 监听里做 —— capture 阶段 stopPropagation 会挡住 target 上的监听器，
    // 输入框的 Enter 提交就再也收不到了（第 154 轮真机踩过）。
    if (event.key !== 'Tab' || !panelEl)
      return
    // 焦点锁在面板内
    const items = focusable()
    if (!items.length) {
      event.preventDefault()
      panelEl.focus()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === panelEl)) {
      event.preventDefault()
      last.focus()
    }
    else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }
  document.addEventListener('keydown', keyHandler, true)

  repositionHandler = () => {
    if (session)
      scheduleLayout()
  }
  window.addEventListener('resize', repositionHandler, { passive: true })
  window.addEventListener('scroll', repositionHandler, { passive: true, capture: true })
}

function unbindGlobal(): void {
  if (outsideHandler)
    document.removeEventListener('pointerdown', outsideHandler, true)
  if (keyHandler)
    document.removeEventListener('keydown', keyHandler, true)
  if (repositionHandler) {
    window.removeEventListener('resize', repositionHandler)
    window.removeEventListener('scroll', repositionHandler, true)
  }
  outsideHandler = null
  keyHandler = null
  repositionHandler = null
  if (layoutFrame) {
    window.cancelAnimationFrame(layoutFrame)
    layoutFrame = 0
  }
}

/** 关闭面板；`restoreFocus` 为真时把焦点还给锚点按钮 */
export function closePanel(restoreFocus = false): void {
  const anchor = session?.anchor ?? null
  anchor?.setAttribute('aria-expanded', 'false')
  unbindGlobal()
  panelEl?.remove()
  panelEl = null
  arrowEl = null
  session = null
  if (restoreFocus && anchor && anchor.isConnected)
    anchor.focus({ preventScroll: true })
}

/** 面板是否开着 */
export function isFavPanelOpen(): boolean {
  return Boolean(panelEl?.isConnected)
}

/** 对外关闭（离开视频页 / 卸载工具栏时调用，不抢焦点） */
export function closeFavPanel(): void {
  closePanel(false)
}

/* #endregion */

/**
 * 打开收藏面板；已经开着同一个锚点时关闭（按钮点第二次 = 收起）。
 *
 * @param anchor 收藏按钮（面板据此定位、并在关闭时归还焦点）
 * @param callbacks 解析 aid 与保存回调
 */
export async function openFavPanel(anchor: HTMLElement, callbacks: FavPanelCallbacks): Promise<void> {
  // 同一个按钮再点一次 = 收起（按钮可能已被重绘替换，所以按「面板是否开着」判断）
  if (isFavPanelOpen()) {
    closePanel(true)
    return
  }
  closePanel(false)

  session = {
    anchor,
    callbacks,
    bvid: bvidFromUrl(),
    aid: null,
    mid: null,
    folders: [],
    initial: new Set(),
    selected: new Set(),
    state: { kind: 'loading' },
    saving: false,
    creating: false,
    createTitle: '',
    createError: '',
    saveError: '',
  }
  panelEl = renderShell()
  document.body.appendChild(panelEl)
  anchor.setAttribute('aria-expanded', 'true')
  render()
  // 先落一个可见位置再量高度，避免从 (0,0) 跳一下
  layout()
  bindGlobal()

  // 焦点落到面板容器：读屏先念 dialog 名称，Tab 再进第一个控件
  panelEl.focus({ preventScroll: true })
  panelEl.addEventListener('keydown', onPanelKeydown)

  await load()
  if (panelEl)
    layout()
}

/**
 * 面板自身的键盘处理（bubble 阶段）。
 *
 * 放在这里而不是 document capture：target 上的监听器（输入框的 Enter 提交、
 * 按钮的 Enter 激活、checkbox 的空格）必须先跑完，这里只负责「不让按键继续冒到
 * B 站 window 层的播放器快捷键」，以及 Esc 的收起语义。
 */
function onPanelKeydown(event: KeyboardEvent): void {
  if (!session)
    return
  // 不 preventDefault：打字、空格勾选、Enter 提交这些默认行为要保留
  event.stopPropagation()
  if (event.key !== 'Escape')
    return
  event.preventDefault()
  // 新建表单里按 Esc = 只收起表单；其它位置 = 关闭面板
  if (session.creating) {
    session.creating = false
    session.createTitle = ''
    session.createError = ''
    render()
    panelEl?.focus({ preventScroll: true })
    return
  }
  closePanel(true)
}
