/**
 * 首页「继续观看 / 稍后再看」轨道的数据层 + 两个数据源共用的格式化函数。
 *
 * 数据源（继续观看）：`GET /x/web-interface/history/cursor?max=0&view_at=0&business=&ps=24&type=all`
 * （与 ListsDrawn 的历史页同一个接口；不带 wbi 签名也 code 0，这里仍走 `wbiGet` 与全仓一致）。
 *
 * 只保留「看了一半」的视频：
 * - `business === 'archive'`（排除直播 / 专栏 / 番剧，它们的进度语义不同）；
 * - `progress > 0` 且 `duration > 0`；
 * - 距离结尾不足 10 秒的算「已看完」，不再打扰（用户已经看完了）；
 * - 最多 8 条，足够一行滑完。
 *
 * 任何失败都返回空数组：首页主体（推荐流）不能因为这一条辅助信息挂掉。
 *
 * 第 174 轮起，封面归一化与时长格式化被抽成 `resolveRailCoverUrl` / `formatRailTime`
 * 两个导出函数：`watchLaterRail.ts`（稍后再看数据层）与 `components/ContinueWatching.vue`
 * （卡片渲染）都从这里引用，避免两份实现漂移。
 */
import { wbiGet } from '~/utils/wbi'

const HISTORY_CURSOR_PATH = '/x/web-interface/history/cursor'
const FINISH_TOLERANCE = 10

/** 轨道最多展示条数（继续观看 / 稍后再看两个数据源一致） */
export const RAIL_MAX_ITEMS = 8

interface RawHistoryItem {
  title?: string
  long_title?: string
  cover?: string
  covers?: string[] | null
  author_name?: string
  author_mid?: number
  progress?: number
  duration?: number
  view_at?: number
  business?: string
  history?: {
    oid?: number
    bvid?: string
    page?: number
    business?: string
  }
}

interface RawHistoryData {
  list?: RawHistoryItem[]
}

/** 一条轨道条目（继续观看 / 稍后再看归一化后形状完全一致） */
export interface ContinueWatchingItem {
  key: string
  bvid: string
  /** 打开地址（多 P 会自动带上 ?p=） */
  url: string
  title: string
  cover: string
  author: string
  /** 已看秒数；0 表示没看过 / 已看完（稍后再看的 `progress === -1` 也归一到 0） */
  progress: number
  /** 总时长（秒）；0 表示接口没给，卡片不显示时长与进度 */
  duration: number
  /** 0~1，用于进度条宽度与「已看」文案；0 表示不显示进度条与进度文案 */
  ratio: number
}

/**
 * 封面地址归一化 + 补尺寸参数。
 *
 * 历史 / 稍后再看接口真机返回的都是 **http://** 明文地址，页面是 https ——
 * 直接用会被混合内容策略拦掉（整排封面全灰）。这里统一升到 https，并补一次
 * 480w 的缩略图参数（与列表页 resolveCoverUrl 的口径一致，避开跨页模块耦合
 * 所以本模块自己实现一份）。函数是幂等的：已经 https / 已带 @ 参数时原样返回，
 * 组件渲染时再调一次也安全。
 */
export function resolveRailCoverUrl(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim()
  if (!value)
    return ''
  let url = value
  if (url.startsWith('//'))
    url = `https:${url}`
  else if (url.startsWith('http://'))
    url = `https://${url.slice(7)}`
  else if (!url.startsWith('https://'))
    url = `https://i0.hdslb.com/${url.replace(/^\/+/, '')}`
  return url.includes('@')
    ? url
    : `${url}@480w_270h_1c`
}

/**
 * 时长格式化：不足 1 小时用 `mm:ss`，否则 `h:mm:ss`。
 *
 * 轨道卡片的时长角标与「已看 xx」文案共用（进度与总时长是同一单位，口径必须一致）。
 */
export function formatRailTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0
    ? `${h}:${mm}:${ss}`
    : `${mm}:${ss}`
}

function normalize(raw: RawHistoryItem): ContinueWatchingItem | null {
  const business = raw.business ?? raw.history?.business
  if (business && business !== 'archive')
    return null

  const bvid = raw.history?.bvid
  if (!bvid)
    return null

  const progress = Number(raw.progress ?? 0)
  const duration = Number(raw.duration ?? 0)
  if (!(progress > 0) || !(duration > 0))
    return null
  if (progress >= duration - FINISH_TOLERANCE)
    return null

  const title = raw.title || raw.long_title || ''
  if (!title)
    return null

  const page = Number(raw.history?.page ?? 0)
  const ratio = Math.min(1, Math.max(0, progress / duration))

  return {
    key: `${bvid}:${page}`,
    bvid,
    url: `https://www.bilibili.com/video/${bvid}${page > 1
      ? `?p=${page}`
      : ''}`,
    title,
    cover: resolveRailCoverUrl(raw.covers?.[0] || raw.cover || ''),
    author: raw.author_name || '',
    progress,
    duration,
    ratio,
  }
}

/** 拉取「继续观看」列表；失败返回空数组（不抛错，首页不受影响） */
export async function fetchContinueWatching(): Promise<ContinueWatchingItem[]> {
  try {
    const data = await wbiGet<RawHistoryData>(HISTORY_CURSOR_PATH, {
      max: 0,
      view_at: 0,
      business: '',
      ps: 24,
      type: 'all',
    })
    const list = Array.isArray(data?.list)
      ? data.list
      : []
    const seen = new Set<string>()
    const items: ContinueWatchingItem[] = []
    for (const raw of list) {
      const item = normalize(raw)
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
