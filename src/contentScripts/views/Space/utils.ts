/**
 * 空间页（自绘）的纯函数层：路由解析、接口条目 → `VideoCard`、去重、格式化。
 *
 * 全部是无副作用的纯函数，方便真机断言与以后的单测。
 */
import type { SpaceMainTabId } from './constants'
import type { FavFolderApiItem, FavFolderCard, SeasonMeta, SeriesArchiveBrief, SeriesCard, SeriesMeta } from './drawnTypes'
import type { ArcSearchItem, SpaceRelationStat, SpaceUpInfo } from './types'
import type { Author, Video } from '~/components/VideoCard/types'
import { numFormatter } from '~/utils/dataFormatter'
import {
  DEFAULT_SPACE_MAIN_TAB,
  NATIVE_SPACE_BASE_URL,
  SPACE_MAIN_TABS,
  SPACE_TAB_QUERY_KEY,
} from './constants'

/** 空间页各类子路由（`/2`、`/2/upload`、`/2/dynamic`…） */
const SPACE_PATH_RE = /^\/(\d+)(?:\/([^/?#]+))?/

/**
 * 从 `location.pathname` 解析 UP 的 mid。
 *
 * 真机确认：主空间页是 `/2`、`/2/upload`、`/2/lists` 这类；`/v/note-list` 是笔记页，
 * 没有视频列表，返回 null（不接管）。
 */
export function parseSpaceMid(pathname: string = location.pathname, hostname: string = location.hostname): number | null {
  if (!/(?:^|\.)space\.bilibili\.com$/i.test(hostname))
    return null
  if (/^\/v\/note-list/.test(pathname))
    return null
  const matched = SPACE_PATH_RE.exec(pathname)
  if (!matched)
    return null
  const mid = Number.parseInt(matched[1], 10)
  return Number.isFinite(mid) && mid > 0
    ? mid
    : null
}

/** 空间页子路由的 slug（`/2/upload` → `upload`；`/2` → 空串） */
export function parseSpaceTab(pathname: string = location.pathname): string {
  const matched = SPACE_PATH_RE.exec(pathname)
  return matched?.[2] ?? ''
}

/**
 * 本模块只在「主页」（`/<mid>`）接管。
 *
 * 原生空间页的其它子路由（动态 / 投稿 / 合集 / 追番 / 关注粉丝）各是一套完全不同的布局，
 * 本轮只做主页视频列表；其它子路由**完全不接管**，保证原生页面可用。
 */
export function isSpaceHomePath(pathname: string = location.pathname): boolean {
  return parseSpaceTab(pathname) === ''
}

/**
 * 第 162 轮：本模块接管的子路由白名单。
 *
 * 真机（2026-11-26）确认：`/<mid>` 之外，`/<mid>/favlist?fid=`、`/<mid>/lists`、
 * `/<mid>/dynamic`、`/<mid>/upload` 都是同一套空间站外壳 + 不同内容区，
 * 原生 favlist 页（aside 收藏夹列表 + 封面头 + 排序 tab + 卡片网格）完全可以自绘。
 * 其它子路由（`/follows`、`/fans`、`/bangumi`、`/v/note-list` 等）各是一套独立布局，
 * 继续**不接管**，保证原生页面可用。
 */
export const SPACE_OWNED_TABS = [
  '',
  'favlist',
  'lists',
  'dynamic',
  'upload',
] as const
export type SpaceOwnedTab = typeof SPACE_OWNED_TABS[number]

/**
 * 路由指纹（第 162 轮）：`slug|fid`。
 *
 * SPA 在 /<mid> → /<mid>/favlist?fid=… → /<mid>/dynamic 之间切换时 pathname 变了，
 * 但 mid 没变 —— 只比较 mid 会让页面停在旧标签。用这个指纹判断「是否需要重建」。
 */
export function spaceRouteKey(): string {
  return `${parseSpaceTab()}|${new URLSearchParams(location.search).get('fid') ?? ''}`
}

/** 当前子路由是否归本模块接管 */
export function isSpaceOwnedPath(pathname: string = location.pathname): boolean {
  const tab = parseSpaceTab(pathname)
  // /<mid>/upload/video 这类二级子路由也算 upload 家族（SPACE_PATH_RE 只抓到第一段）
  return (SPACE_OWNED_TABS as readonly string[]).includes(tab)
}

/** 子路由 slug → 主标签（`/favlist` → 收藏夹 etc.） */
export function spaceTabFromSlug(slug: string): SpaceMainTabId {
  switch (slug) {
    case 'dynamic':
      return 'dynamic'
    case 'lists':
      return 'lists'
    case 'favlist':
      return 'favlist'
    default:
      return 'home'
  }
}

/**
 * 接口里的图片地址统一补成绝对地址。
 *
 * 真机返回过三种写法：`//i0.hdslb.com/…`（协议相对）、`http://i1.hdslb.com/…`、
 * `https://archive.biliimg.com/…`。空间页是 https，把 http 也升到 https ——
 * 图床全都支持，避免任何混合内容拦截（动态页那边踩过同一个坑）。
 */
export function normalizeUrl(url?: string): string {
  if (!url)
    return ''
  const trimmed = url.trim()
  if (!trimmed)
    return ''
  if (trimmed.startsWith('//'))
    return `https:${trimmed}`
  if (trimmed.startsWith('http://'))
    return `https://${trimmed.slice('http://'.length)}`
  return trimmed
}

/**
 * `length` 字段（"24:11"）→ 秒。
 *
 * `VideoCard` 的时长角标优先用 `duration`（数字，走 `calcCurrentTime`），
 * 没有数字时退回 `durationStr`；这里两个都给，保证角标一定能显示。
 */
export function parseDuration(length?: string): number | undefined {
  if (!length)
    return undefined
  const parts = length.split(':').map(part => Number.parseInt(part, 10))
  if (parts.some(part => !Number.isFinite(part)))
    return undefined
  if (parts.length === 3)
    return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2)
    return parts[0] * 60 + parts[1]
  return undefined
}

/** 当前页面 UP 的最小信息（用来补 `arc/search` 不返回的字段） */
export interface SpaceUpBrief {
  mid?: number
  name?: string
  face?: string
}

/**
 * `arc/search` 条目 → `VideoCard` 需要的结构。
 *
 * 卡片要的六件事都给全：封面（组件自己裁 16:9）/ 标题（组件两行截断）/
 * UP（`author`）/ 播放量（`view`，组件走 `numFormatter` 出「万 / 亿」）/
 * 时长（`duration` 秒）/ 发布时间（`publishedTimestamp` 秒，组件出「N 天前」）。
 *
 * `authorFace`：`arc/search` 不返回头像，用**当前页面 UP 的头像**兜底
 * （本页所有投稿都属于这个 UP，语义正确，也避免掉进「空 src 的破图请求」）。
 * `authorUrl` 显式给空间页地址，避免组件按 `mid` 拼出 `//space.bilibili.com/...`
 * 与站点协议不一致。
 */
export function toVideoCard(item: ArcSearchItem, up: SpaceUpBrief | null): Video {
  const author: Author = {
    name: item.author || up?.name || '',
    mid: item.mid ?? up?.mid,
    authorFace: up?.face
      ? normalizeUrl(up.face)
      : '',
    authorUrl: `${NATIVE_SPACE_BASE_URL}/${item.mid ?? up?.mid ?? ''}`,
  }
  return {
    id: item.aid ?? 0,
    aid: item.aid,
    bvid: item.bvid,
    title: item.title ?? '',
    desc: item.description,
    cover: normalizeUrl(item.pic),
    duration: parseDuration(item.length),
    durationStr: item.length,
    publishedTimestamp: item.created,
    view: item.play,
    danmaku: item.video_review,
    author,
    // 右键菜单会读这个字段；空间页接口没有三连点数据来源，给空数组即可
    threePointV2: [],
  }
}

/** 条目的稳定键（去重：优先 bvid，其次 aid） */
export function videoKey(item: ArcSearchItem): string {
  return item.bvid || `av${item.aid ?? ''}`
}

/** 追加去重：接口相邻两页偶发回同一条（尤其是刚投的稿） */
export function appendVideos(current: ArcSearchItem[], incoming: ArcSearchItem[]): ArcSearchItem[] {
  const seen = new Set(current.map(videoKey))
  const merged = [...current]
  for (const item of incoming) {
    const key = videoKey(item)
    if (seen.has(key))
      continue
    seen.add(key)
    merged.push(item)
  }
  return merged
}

/**
 * 是否还有下一页。
 *
 * 主判据是页码：**`pn > ceil(count / ps)` 时停止**（`count` = 接口 `data.page.count`，
 * 也就是该 UP 的总投稿数）。真机验证：mid=2 时 count=43、ps=20 → 共 3 页，
 * 第 3 页只回 3 条，第 4 页为空。
 *
 * 之所以用页码而不是「已加载条数」：`appendVideos` 会去掉相邻页的重复条目，
 * 用条数判断会低估、多拉一页；用页码判断与接口分页语义一致。
 *
 * 接口没给 `count`（=0）时退化为「这一页不满就到底」+「空页就到底」。
 */
export function hasMorePages(pn: number, ps: number, total: number, lastPageCount: number): boolean {
  if (lastPageCount === 0)
    return false
  if (total > 0)
    return pn < Math.ceil(total / ps)
  return lastPageCount >= ps
}

/**
 * UP 头图地址（自绘页顶部背景）。
 *
 * 优先 `top_photo_v2.l_200h_img`（原生空间页用的就是 200 高度裁切版），
 * 其次 `l_img`，最后退回旧字段 `top_photo`（真机是 `bfs/space/xxx.png` 相对路径，
 * 要补 `https://i0.hdslb.com/`）。
 *
 * 都没有时返回空串 —— 页面不渲染头图，只留页面底色（与改动前的深色底一致）。
 */
export function bannerUrl(info: SpaceUpInfo | null): string {
  const v2 = info?.top_photo_v2
  const fromV2 = normalizeUrl(v2?.l_200h_img || v2?.l_img)
  if (fromV2)
    return fromV2
  const legacy = info?.top_photo
  if (!legacy)
    return ''
  return legacy.startsWith('http') || legacy.startsWith('//')
    ? normalizeUrl(legacy)
    : `https://i0.hdslb.com/${legacy.replace(/^\/+/, '')}`
}

/** 头像地址补尺寸参数（真机原生用的是 `@128w_128h_1c_1s`） */
export function faceWithSize(face: string, size = 128): string {
  const url = normalizeUrl(face)
  if (!url)
    return ''
  return url.includes('@')
    ? url
    : `${url}@${size}w_${size}h_1c_1s`
}

/**
 * 认证文案：机构认证用 `title`（真机是「bilibili创始人（站长）」），
 * 个人认证用 `title` 或 `desc`；未认证返回空串（整行不渲染）。
 */
export function officialText(info: SpaceUpInfo | null): string {
  const official = info?.official
  if (!official || !official.type)
    return ''
  const title = (official.title ?? '').trim()
  const desc = (official.desc ?? '').trim()
  return title || desc
}

/** 粉丝 / 关注数：接口失败时返回 null，页面据此隐藏这两项而不是显示 0 */
export function normalizeRelationStat(raw: unknown): SpaceRelationStat | null {
  if (!raw || typeof raw !== 'object')
    return null
  const data = raw as { follower?: unknown, following?: unknown }
  const follower = Number(data.follower)
  const following = Number(data.following)
  if (!Number.isFinite(follower) || !Number.isFinite(following))
    return null
  return { follower, following }
}
/* #region 主标签（第 161 轮） */

/**
 * 从 URL 解析主标签。
 *
 * 白名单校验：`?tab=` 是用户可编辑的地址栏输入，任何非预期值都退回「主页」，
 * 保证不会因为一个乱写的参数把页面渲染成空白。
 */
export function parseSpaceMainTab(search: string = location.search): SpaceMainTabId {
  // 第 162 轮：先看 pathname 的 slug。子路由（/favlist、/dynamic…）是用户直接访问的地址，
  // 优先级高于 ?tab=；否则从收藏夹子页切回主页时会被残留的查询参数骗回旧标签。
  const slug = parseSpaceTab()
  if (slug && (SPACE_OWNED_TABS as readonly string[]).includes(slug))
    return spaceTabFromSlug(slug)
  const value = new URLSearchParams(search).get(SPACE_TAB_QUERY_KEY)
  if (value && (SPACE_MAIN_TABS as string[]).includes(value))
    return value as SpaceMainTabId
  return DEFAULT_SPACE_MAIN_TAB
}

/**
 * 主标签 → 地址栏查询串（不含问号）。
 *
 * 主页不加参数，保持 `/1961641805` 这个原生也认得的干净地址；
 * 其它标签写 `?tab=dynamic` 这类。
 */
export function buildSpaceTabSearch(tab: SpaceMainTabId): string {
  return tab === DEFAULT_SPACE_MAIN_TAB
    ? ''
    : `?${SPACE_TAB_QUERY_KEY}=${encodeURIComponent(tab)}`
}

/* #endregion */

/* #region 合集 / 系列 / 收藏夹 → 卡片模型（第 161 轮） */

/** 合集子页地址：space.bilibili.com/<mid>/lists/<id>?type=season */
export function seasonPageUrl(mid: number, seasonId: number): string {
  return `${NATIVE_SPACE_BASE_URL}/${mid}/lists/${seasonId}?type=season`
}

/** 系列子页地址：space.bilibili.com/<mid>/lists/<id>?type=series */
export function seriesPageUrl(mid: number, seriesId: number): string {
  return `${NATIVE_SPACE_BASE_URL}/${mid}/lists/${seriesId}?type=series`
}

/** 收藏夹子页地址：space.bilibili.com/<mid>/favlist?fid=<id> */
export function favFolderPageUrl(mid: number, fid: number): string {
  return `${NATIVE_SPACE_BASE_URL}/${mid}/favlist?fid=${fid}`
}

/**
 * 取列表里最近的一条封面（列表接口不直接给每个合集的封面时兜底）。
 *
 * 真机里 `meta.cover` 是有的（合集是 archive.biliimg.com、系列是 i1.hdslb.com 的 http 地址），
 * 但空合集 / 无封面时它可能是空串，此时退到第一条 archive 的封面。
 */
function coverFromArchives(archives: SeriesArchiveBrief[] | undefined): string {
  return normalizeUrl(archives?.[0]?.pic)
}

/** 合集条目 → 渲染模型 */
export function toSeasonCard(item: { meta?: SeasonMeta, archives?: SeriesArchiveBrief[] }, mid: number, play?: number | null): SeriesCard | null {
  const meta = item.meta
  const id = Number(meta?.season_id)
  if (!meta || !Number.isFinite(id) || id <= 0)
    return null
  return {
    id,
    kind: 'season',
    title: (meta.title || meta.name || '').replace(/^合集·/, ''),
    cover: normalizeUrl(meta.cover) || coverFromArchives(item.archives),
    count: Number(meta.total) || 0,
    playText: formatPlayCount(play),
    href: seasonPageUrl(mid, id),
  }
}

/** 系列条目 → 渲染模型 */
export function toSeriesCard(item: { meta?: SeriesMeta, archives?: SeriesArchiveBrief[] }, mid: number, play?: number | null): SeriesCard | null {
  const meta = item.meta
  const id = Number(meta?.series_id)
  if (!meta || !Number.isFinite(id) || id <= 0)
    return null
  return {
    id,
    kind: 'series',
    title: (meta.title || meta.name || '').replace(/^系列·/, ''),
    cover: normalizeUrl(meta.cover) || coverFromArchives(item.archives),
    count: Number(meta.total) || 0,
    playText: formatPlayCount(play),
    href: seriesPageUrl(mid, id),
  }
}

/**
 * 播放量文案。
 *
 * `null / undefined` 表示「没拿到」（汇总失败或超过上限没去汇总），显示「—」；
 * 拿到 0 就老实显示 0，不把 0 当成「没有数据」。
 */
export function formatPlayCount(play?: number | null): string {
  if (play === undefined || play === null || !Number.isFinite(play))
    return '—'
  return numFormatter(play).trim()
}

/** 收藏夹条目 → 渲染模型（attr bit0 = 私密） */
export function toFavFolderCard(item: FavFolderApiItem, mid: number): FavFolderCard | null {
  const id = Number(item.id)
  if (!Number.isFinite(id) || id <= 0)
    return null
  return {
    id,
    title: item.title || String(id),
    cover: normalizeUrl(item.cover),
    count: Number(item.media_count) || 0,
    isPrivate: (Number(item.attr) & 1) === 1,
    href: favFolderPageUrl(mid, id),
  }
}

/* #endregion */

/**
 * 收藏夹条目 → `VideoCard`（第 162 轮）。
 *
 * 收藏夹接口的字段形状与 arc/search 不同：封面是 `cover`、时长是秒数 `duration`、
 * 作者在 `upper` 里、播放量在 `cnt_info.play`。这里统一映射成 VideoCard 的结构。
 */
export function toFavVideoCard(item: {
  bvid?: string
  title?: string
  cover?: string
  duration?: number
  upper?: { mid?: number, name?: string, face?: string }
  cnt_info?: { play?: number, danmaku?: number, collect?: number }
  pubtime?: number
  id?: number
  type?: number
}): Video {
  const author: Author = {
    name: item.upper?.name ?? '',
    mid: item.upper?.mid,
    authorFace: normalizeUrl(item.upper?.face),
    authorUrl: item.upper?.mid
      ? `${NATIVE_SPACE_BASE_URL}/${item.upper.mid}`
      : '',
  }
  return {
    id: item.id ?? 0,
    aid: item.id,
    bvid: item.bvid,
    title: item.title ?? '',
    cover: normalizeUrl(item.cover),
    duration: item.duration,
    publishedTimestamp: item.pubtime,
    view: item.cnt_info?.play,
    danmaku: item.cnt_info?.danmaku,
    author,
    threePointV2: [],
  }
}
