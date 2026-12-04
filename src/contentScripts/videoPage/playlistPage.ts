/**
 * 播放列表型播放页（`/list/watchlater/`、`/list/ml…`、`/list/…`）的 DOM 适配（第 172 轮）。
 *
 * ## 为什么需要这一层
 *
 * 普通视频页（`/video/BV…`）的结构：
 * ```
 * #mirror-vdcon
 *   ├─ .left-container          ← 信息栏 / 播放器 / 工具栏 / 简介 / 标签 / #commentapp
 *   └─ .right-container         ← 作者卡 / 弹幕 / 推荐
 *        └─ .right-container-inner
 * ```
 *
 * 稍后再看页（`/list/watchlater/?oid=…`）**换了一整套类名**：
 * ```
 * #mirror-vdcon
 *   ├─ .playlist-container--left  ← 信息栏 / 播放器 / 工具栏 / 简介 / 标签 / #commentapp
 *   └─ .playlist-container--right ← 作者卡 / 弹幕 / 选集列表 / 推荐
 * ```
 *
 * 而整套增强（fixedLayout 的两列 grid、commentColumn 把 #commentapp 搬进右列、
 * 评论列全高面板……）都按 `.left-container` / `.right-container` 找锚点。
 * 类名对不上 → 固定布局量不到左列块 → 播放器尺寸错位（真机 1579×888 超出内容宽 1541），
 * 评论区也完全不接管。
 *
 * ## 做法：只补**别名 class**，不搬节点、不改结构
 *
 * `.playlist-container--left` 额外加 `left-container`，
 * `.playlist-container--right` 额外加 `right-container`。
 * 这样上面那些模块与页面级 CSS **一行都不用改**就能命中，
 * 卸载 / 离开该页时再把别名摘掉（绝不动 B 站自己的类名）。
 *
 * 为什么不复制一份样式：两套类名在 scss 里有 40 处引用，
 * 别名能让「所有现有规则自动适用」，也避免以后新增规则时漏一处。
 */

const MIRROR_ID = 'mirror-vdcon'

/** 别名：稍后再看页的左列（对应普通视频页的 `.left-container`） */
export const LIST_LEFT_CLASS = 'left-container'
/** 别名：稍后再看页的右列（对应普通视频页的 `.right-container`） */
export const LIST_RIGHT_CLASS = 'right-container'

/** 我们加上去的别名（用于精准还原，绝不误删 B 站自己的类） */
const ALIASES = [
  { selector: '.playlist-container--left', cls: LIST_LEFT_CLASS },
  { selector: '.playlist-container--right', cls: LIST_RIGHT_CLASS },
] as const

/** 页面级标记：`<html data-bewly-list-page>`，方便 CSS / 诊断区分 */
const LIST_PAGE_ATTR = 'data-bewly-list-page'

/** 是否处于「播放列表型」播放页 */
export function isPlaylistPlaybackPage(url: string = location.href): boolean {
  return /^https?:\/\/(?:www\.)?bilibili\.com\/list\//i.test(url)
}

/** 是否稍后再看播放页 */
export function isWatchLaterPage(url: string = location.href): boolean {
  return /^https?:\/\/(?:www\.)?bilibili\.com\/list\/watchlater/i.test(url)
}

/**
 * 每拍调用（`index.ts` 的 sync，**必须在 fixedLayout / commentColumn 之前**）。
 *
 * 幂等：类已在就不重复写；不在播放列表页时自动还原。
 */
export function syncPlaylistPageAdaptation(): void {
  if (!isPlaylistPlaybackPage()) {
    clearPlaylistPageAdaptation()
    return
  }

  const mirror = document.getElementById(MIRROR_ID)
  if (!mirror) {
    clearPlaylistPageAdaptation()
    return
  }

  for (const { selector, cls } of ALIASES) {
    const el = mirror.querySelector<HTMLElement>(selector)
    if (!el)
      continue
    if (!el.classList.contains(cls))
      el.classList.add(cls)
  }

  if (document.documentElement.getAttribute(LIST_PAGE_ATTR) === null) {
    document.documentElement.setAttribute(LIST_PAGE_ATTR, isWatchLaterPage()
      ? 'watchlater'
      : 'list')
  }
  else if (document.documentElement.getAttribute(LIST_PAGE_ATTR) !== (isWatchLaterPage()
    ? 'watchlater'
    : 'list')) {
    document.documentElement.setAttribute(LIST_PAGE_ATTR, isWatchLaterPage()
      ? 'watchlater'
      : 'list')
  }
}

/** 还原：摘掉我们加的别名与页面标记（幂等） */
export function clearPlaylistPageAdaptation(): void {
  if (document.documentElement.getAttribute(LIST_PAGE_ATTR) !== null)
    document.documentElement.removeAttribute(LIST_PAGE_ATTR)

  // 只按**B 站自己的选择器**找节点再摘别名：绝不能按 `.left-container` 找，
  // 那样会把普通视频页上 B 站原生的类也一并删掉。
  for (const { selector, cls } of ALIASES) {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      el.classList.remove(cls)
    })
  }
}
