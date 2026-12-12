/**
 * 首页「稍后再看」轨道的数据层（第 174 轮）。
 *
 * 数据源：`GET https://api.bilibili.com/x/v2/history/toview`
 * （全量、不分页、不需要 wbi 签名，只要 cookie；真机 2026-12-12 验证 code 0）。
 *
 * 归一化成与「继续观看」**完全相同的卡片形状**（`ContinueWatchingItem`），
 * 这样两个 tab 共用一套卡片组件与滚动 / 箭头 / 键盘逻辑：
 * - 封面：`pic`（真机是 `http://i0.hdslb.com/...`，也有 `//` 开头的）→ 复用
 *   `resolveRailCoverUrl` 升 https 并补 480w 参数；
 * - 作者：`owner.name`；
 * - 时长：`duration`（秒）；
 * - 进度：真机语义 `progress === -1` 表示没看过 / 已看完，其余是已看秒数。
 *   统一把 `<= 0` 归一到 0，`ratio = progress / duration`；ratio 为 0 时卡片
 *   不显示进度条与进度文案（`ContinueWatching.vue` 里按 ratio 判断）；
 * - 分 P：真机的 `page` 是对象（`{ page: 1, part, cid, ... }`），历史接口则是数字，
 *   这里两种都兼容；`page > 1` 时地址带 `?p=`；
 * - 最多 8 条；任何失败 / 未登录（code -101）都返回空数组，不抛错。
 */
import type { ContinueWatchingItem } from './continueWatching'
import { RAIL_MAX_ITEMS, resolveRailCoverUrl } from './continueWatching'

const TOVIEW_URL = 'https://api.bilibili.com/x/v2/history/toview'

/** 稍后再看原生列表页：卡片来源为空时的跳转入口 */
export const WATCH_LATER_LIST_URL = 'https://www.bilibili.com/list/watchlater/'

interface RawWatchLaterPage {
  page?: number
  cid?: number
}

interface RawWatchLaterItem {
  aid?: number
  bvid?: string
  title?: string
  /** 封面（真机 `http://i0.hdslb.com/bfs/archive/xxx.jpg`） */
  pic?: string
  /** 竖版封面兜底 */
  cover43?: string
  /** 时长（秒） */
  duration?: number
  /** 已看秒数；**-1 表示没看过 / 已看完**（真机确认） */
  progress?: number
  /** 分 P 信息；历史接口是数字、稍后再看接口是对象，两种都兼容 */
  page?: number | RawWatchLaterPage | null
  owner?: {
    name?: string
  } | null
}

interface RawWatchLaterData {
  code?: number
  message?: string
  data?: {
    count?: number
    list?: RawWatchLaterItem[]
  }
}

/** 取分 P 页码；取不到当 1（单 P 视频） */
function pageOf(raw: RawWatchLaterItem): number {
  const page = raw.page
  if (typeof page === 'number') {
    return page > 0
      ? Math.floor(page)
      : 1
  }
  if (page && typeof page === 'object' && typeof page.page === 'number') {
    return page.page > 0
      ? Math.floor(page.page)
      : 1
  }
  return 1
}

/** 单条归一化；标题 / bvid 缺失时丢弃（列表里偶尔混入无效条目） */
export function normalizeWatchLaterItem(raw: RawWatchLaterItem): ContinueWatchingItem | null {
  const bvid = raw.bvid?.trim()
  const title = raw.title?.trim()
  if (!bvid || !title)
    return null

  const page = pageOf(raw)
  const duration = Math.max(0, Number(raw.duration ?? 0) || 0)
  const watched = Number(raw.progress ?? 0) || 0
  const progress = watched > 0
    ? watched
    : 0
  const ratio = duration > 0
    ? Math.min(1, progress / duration)
    : 0

  return {
    key: `later:${bvid}:${page}`,
    bvid,
    url: `https://www.bilibili.com/video/${bvid}${page > 1
      ? `?p=${page}`
      : ''}`,
    title,
    cover: resolveRailCoverUrl(raw.pic || raw.cover43 || ''),
    author: raw.owner?.name?.trim() || '',
    progress,
    duration,
    ratio,
  }
}

/** 拉取「稍后再看」轨道条目；失败 / 未登录返回空数组（不抛错，首页不受影响） */
export async function fetchWatchLaterRail(): Promise<ContinueWatchingItem[]> {
  try {
    const response = await fetch(TOVIEW_URL, { credentials: 'include' })
    if (!response.ok)
      return []
    const payload = await response.json() as RawWatchLaterData
    if (payload?.code !== 0)
      return []
    const rawList = payload?.data?.list
    const list = Array.isArray(rawList)
      ? rawList
      : []
    const seen = new Set<string>()
    const items: ContinueWatchingItem[] = []
    for (const raw of list) {
      const item = normalizeWatchLaterItem(raw)
      if (!item || seen.has(item.key))
        continue
      seen.add(item.key)
      items.push(item)
      if (items.length >= RAIL_MAX_ITEMS)
        break
    }
    return items
  }
  catch {
    return []
  }
}
