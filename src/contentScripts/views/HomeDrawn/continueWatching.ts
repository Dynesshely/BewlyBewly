/**
 * 首页「继续观看」的数据层。
 *
 * 数据源：`GET /x/web-interface/history/cursor?max=0&view_at=0&business=&ps=24&type=all`
 * （与 ListsDrawn 的历史页同一个接口；不带 wbi 签名也 code 0，这里仍走 `wbiGet` 与全仓一致）。
 *
 * 只保留「看了一半」的视频：
 * - `business === 'archive'`（排除直播 / 专栏 / 番剧，它们的进度语义不同）；
 * - `progress > 0` 且 `duration > 0`；
 * - 距离结尾不足 10 秒的算「已看完」，不再打扰（用户已经看完了）；
 * - 最多 8 条，足够一行滑完。
 *
 * 任何失败都返回空数组：首页主体（推荐流）不能因为这一条辅助信息挂掉。
 */
import { wbiGet } from '~/utils/wbi'

const HISTORY_CURSOR_PATH = '/x/web-interface/history/cursor'
const MAX_ITEMS = 8
const FINISH_TOLERANCE = 10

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

/** 一条「继续观看」条目（已归一化） */
export interface ContinueWatchingItem {
  key: string
  bvid: string
  /** 打开地址（多 P 会自动带上 ?p=） */
  url: string
  title: string
  cover: string
  author: string
  /** 已看秒数 */
  progress: number
  /** 总时长（秒）；0 表示接口没给，卡片不显示进度文案 */
  duration: number
  /** 0~1，用于进度条宽度与文案 */
  ratio: number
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

  const cover = raw.covers?.[0] || raw.cover || ''
  const page = Number(raw.history?.page ?? 0)
  const ratio = Math.min(1, Math.max(0, progress / duration))

  return {
    key: `${bvid}:${page}`,
    bvid,
    url: `https://www.bilibili.com/video/${bvid}${page > 1
      ? `?p=${page}`
      : ''}`,
    title,
    cover,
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
      if (items.length >= MAX_ITEMS)
        break
    }
    return items
  }
  catch {
    return []
  }
}
