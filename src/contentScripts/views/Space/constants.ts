/**
 * 空间页（自绘）的静态配置。
 *
 * # 真机事实（2026-11-18 CDP 只读 dump，`https://space.bilibili.com/2`）
 *
 * 空间页是 Vue SPA，DOM 骨架：
 *
 *   body
 *     ├ HEADER#biliMainHeader           原生 B 站顶栏（64px）
 *     ├ DIV#app                          整个空间页
 *     │   ├ DIV.space-theme-bg           fixed z-index:-1 背景层
 *     │   ├ DIV.header.space-header      头图 + UP 信息（200px）
 *     │   ├ DIV.nav-bar.space-navbar     sticky top:0 z-index:99 的 tab 行（64px）
 *     │   └ MAIN.space-main.route_home
 *     │       ├ DIV.space-home → section.home-section → .section-wrap.video-section
 *     │       │     └ .items.full > .items__item > .bili-video-card
 *     │       └ DIV.space-float
 *     └ DIV#bewly                        Bewly 自己的 shadow root 浮层（顶栏在这里）
 *
 * 视频列表本身**没有任何接口不可达的理由**，但 B 站列表的懒加载 / 虚拟化 / 排序
 * 都绑在原生 Vue 组件上，无法可靠接管 DOM（第 99 轮已经踩过一次网格化的坑），
 * 所以本模块改为「API 拉数据 + 我们自己的 VideoCard 渲染 + 覆盖层」，与
 * `views/Channel` / `views/Popular` 同一模式。
 */

/** 自绘覆盖层容器 id（调试 / e2e / Lead 接线都按它定位） */
export const SPACE_DRAWN_ROOT_ID = 'bewly-space-drawn-root'

/**
 * 挂在 `<html>` 上的「本模块已接管」标记。
 *
 *   1. 页面级样式（背景色等）只在接管时生效；
 *   2. `spacePage` 增强层与其它模块可用它判断「已被自绘接管，别再叠一层」。
 */
export const SPACE_DRAWN_ACTIVE_CLASS = 'bewly-space-drawn'

/** 原生 DOM 被隐藏时打的标记属性（只还原本模块动过的节点） */
export const SPACE_DRAWN_HIDDEN_ATTR = 'data-bewly-space-drawn-hidden'

/**
 * 接管后需要隐藏的原生 DOM（类名来自真机 dump）。
 *
 * 除了页面容器与原生顶栏，也把原生视频卡本身置为 `display: none`：
 * Bewly 既有的键盘卡片导航（`useKeyboardCardNavigation` 的 `NATIVE_CARD_SELECTOR`）
 * 按「inline display !== 'none'」判断卡片是否可见，只隐藏 `#app` 父节点时它仍会枚举到
 * 这些卡，方向键 / Enter 会被看不见的原生卡吃掉。
 */
export const NATIVE_PAGE_SELECTOR = [
  '#app',
  '#biliMainHeader',
  '.footer.bili-footer',
  '#client-app',
  '#app .bili-video-card',
  '#app .items__item',
  '#app .bili-skeleton-card',
  '#app .bili-cover-card',
].join(', ')

/** 每页视频数（真机原生首屏 25 条，这里用 20，接口支持任意 ps） */
export const SPACE_PAGE_SIZE = 20

/** 首屏骨架数量（刚好铺满常见 4–6 列 × 2–3 行） */
export const SPACE_SKELETON_COUNT = 12

/** 排序方式（= 接口的 `order` 参数，真机确认三个值都可用） */
export type SpaceSortId = 'pubdate' | 'click' | 'stow'

export const SPACE_SORTS: SpaceSortId[] = ['pubdate', 'click', 'stow']

/** 默认排序：最新发布（与原生「视频」区块默认一致） */
export const DEFAULT_SPACE_SORT: SpaceSortId = 'pubdate'

/** 原生空间页根地址（错误态里的回退链接拼接用） */
export const NATIVE_SPACE_BASE_URL = 'https://space.bilibili.com'

/** 接口路径（相对 `https://api.bilibili.com`，交给 `wbiGet` 拼） */
export const ARC_SEARCH_PATH = '/x/space/wbi/arc/search'
export const ACC_INFO_PATH = '/x/space/wbi/acc/info'
/** 粉丝 / 关注数：非 wbi 接口，不需要签名 */
export const RELATION_STAT_PATH = '/x/relation/stat'
/** 关注 / 取关：POST，csrf 放表单体里（与页面自身请求一致） */
export const RELATION_MODIFY_PATH = '/x/relation/modify'

/** 关注动作（`act` 参数，B 站约定） */
export const RELATION_ACT_FOLLOW = 1
export const RELATION_ACT_UNFOLLOW = 2
/** 关注来源（`re_src`，11 = 个人空间页，与原生一致） */
export const RELATION_RE_SRC = 11
/* #region 主标签（第 161 轮：把「动态 / 合集和系列 / 收藏夹」加回自绘主页） */
//
// 原生空间页的这几个入口原本是 SPA 子路由（/2/dynamic、/2/lists、/2/favlist）。
// 自绘页不整页跳转，改用 **同一个 pathname + ?tab=** 的查询参数：
//   /1961641805             → 主页（投稿网格）
//   /1961641805?tab=dynamic → 动态
//   /1961641805?tab=lists   → 合集和系列
//   /1961641805?tab=fav     → 收藏夹（仅自己主页）
// 用查询参数而不是子路由，是因为 mount.ts 的接管闸门（isSpaceHomePath）只看 pathname：
// 换成子路由会被判定成「离开主页」而拆掉整个覆盖层。查询参数则完全不动接管逻辑，
// 刷新后也能按 URL 恢复。
/** 'favlist' 是子路由 /favlist?fid= 的自绘页（与主页 ?tab=fav 的收藏夹卡片列表区分） */
export type SpaceMainTabId = 'home' | 'dynamic' | 'lists' | 'fav' | 'favlist'

/** 主标签顺序（与原生顶栏一致：主页 / 动态 / 合集和系列 / 收藏夹） */
export const SPACE_MAIN_TABS: SpaceMainTabId[] = ['home', 'dynamic', 'lists', 'fav']

/** 默认主标签 */
export const DEFAULT_SPACE_MAIN_TAB: SpaceMainTabId = 'home'

/** 地址栏里的查询参数名 */
export const SPACE_TAB_QUERY_KEY = 'tab'

/** 动态列表（空间页版本）：真机 2026-11-26 实测 code 0、12 条/页、offset 游标翻页无重叠 */
export const SPACE_DYNAMIC_FEED_PATH = '/x/polymer/web-dynamic/v1/feed/space'

/** 合集和系列列表：真机 code 0，data.items_lists.{page,seasons_list,series_list} */
export const SPACE_SEASONS_SERIES_PATH = '/x/polymer/web-space/seasons_series_list'

/** 合集详情（只为汇总播放量；接口 seasons_archives_list） */
export const SPACE_SEASON_ARCHIVES_PATH = '/x/polymer/web-space/seasons_archives_list'

/** 系列详情（只为汇总播放量；旧版 series/archives） */
export const SPACE_SERIES_ARCHIVES_PATH = '/x/series/archives'

/** 我创建的收藏夹：真机 code 0；created/list 比 list-all 多给 cover / media_count / attr */
export const SPACE_FAV_FOLDER_PATH = '/x/v3/fav/folder/created/list'

/** 合集 / 系列列表每页条数 */
export const SPACE_SERIES_PAGE_SIZE = 20

/** 动态的两两请求最小间隔（真机 < 1s 连发会吃 -352） */
export const SPACE_DYNAMIC_MIN_GAP = 900

/**
 * 播放量汇总的请求上限。
 *
 * 列表接口只给最近 6 条 archives，拿不到整个合集的播放量，必须逐个调详情接口再求和。
 * 一个 UP 动辄几十个合集，全量请求会直接吃风控，所以只对「条目数不超过这个值」时
 * 自动汇总；超出的批次显示「—」，不给一个编造的数字。
 *
 * 真机实测：合集 ≤ 100 条、系列 ≤ 100 条都能一次拿全（seasons_archives_list 的
 * page_size 上限就是 100，超出会截断，此时求和是**偏小**的），所以阈值取 100，
 * 且只在条目数确实 ≤ 100 时汇总，避免给出一个少算的数字。
 */
export const SPACE_SERIES_AGGREGATE_LIMIT = 100

/** 汇总请求之间的间隔（比动态松一点：实测 300ms 稳定） */
export const SPACE_SERIES_AGGREGATE_GAP = 300
/* #endregion */

/* #region 收藏夹子页（第 162 轮） */
/** 收藏夹列表页：`/x/v3/fav/resource/list?media_id&pn&ps&platform=web&order&type=0` */
export const FAV_RESOURCE_PATH = '/x/v3/fav/resource/list'
/** 每页条数（与原生收藏夹一致） */
export const FAV_RESOURCE_PAGE_SIZE = 20
/** 排序：最近收藏 / 最多播放 / 最近投稿（= 接口的 order 参数，真机三个都可用） */
export type FavOrderId = 'mtime' | 'view' | 'pubtime'
export const FAV_ORDERS: FavOrderId[] = ['mtime', 'view', 'pubtime']
export const DEFAULT_FAV_ORDER: FavOrderId = 'mtime'
/* #endregion */
