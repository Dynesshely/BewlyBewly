import type { DynamicFeedData, DynamicFeedPage } from '../Dynamic/types'
import type { SpaceSortId } from './constants'
import type { FavFolderApiItem, FavFolderListData, SeasonsSeriesData, SeriesArchiveBrief, SeriesArchivesData } from './drawnTypes'
/**
 * 空间页（自绘）的数据获取。
 *
 * # 接口与签名
 *
 * 三个接口都在 `api.bilibili.com`，其中两个 **必须 wbi 签名**（真机 2026-11-18 实测）：
 *
 *   GET /x/space/wbi/arc/search?mid&pn&ps&order&platform=web   投稿列表（签名）
 *   GET /x/space/wbi/acc/info?mid&platform=web                  UP 信息（签名）
 *   GET /x/relation/stat?vmid                                  粉丝 / 关注数（不需签名）
 *   POST /x/relation/modify                                    关注 / 取关（csrf 放表单体）
 *
 * 签名本身不在这里实现：本模块统一调用 `~/utils/wbi` 的 `wbiGet`（另一路 agent 的基建）。
 * `wbiGet` 返回响应体的 `data`，`code !== 0` 抛 `WbiApiError`（带 `code`），
 * HTTP 非 2xx / data 缺失抛普通 `Error`；内部固定 `credentials: 'include'`。
 *
 * # 真机要点（写进代码的约束）
 *
 * - **最小参数集就够**：`mid/pn/ps/order/platform`，不需要 `dm_img_*` 指纹、
 *   不需要 `x-bili-locale-json`（两者都测过，结果一致）；
 * - **连续快速请求会 -352 风控**：间隔 1s 以上就恢复，所以这里给 arc/search 加了一个
 *   「最小请求间隔」串行闸门，滚动加载自然不会更快，但排序切换连点时会用到；
 * - **必须带 cookie**：无 cookie 时同一请求是 -403（登录态）/ -352（未登录），
 *   由 `wbiGet` 内部的 `credentials: 'include'` 保证；
 * - 未登录时 `is_followed` 恒为 false，关注按钮会先检查 csrf 再决定是否可点。
 */
import type { ArcSearchData, SpaceRelationStat, SpaceRelationStatResult, SpaceUpInfo, SpaceVideoPage } from './types'
import { getCSRF } from '~/utils/cookie'
import { wbiGet } from '~/utils/wbi'
import { ACC_INFO_PATH, ARC_SEARCH_PATH, FAV_RESOURCE_PAGE_SIZE, FAV_RESOURCE_PATH, RELATION_ACT_FOLLOW, RELATION_ACT_UNFOLLOW, RELATION_MODIFY_PATH, RELATION_RE_SRC, RELATION_STAT_PATH, SPACE_DYNAMIC_FEED_PATH, SPACE_DYNAMIC_MIN_GAP, SPACE_FAV_FOLDER_PATH, SPACE_PAGE_SIZE, SPACE_SEASON_ARCHIVES_PATH, SPACE_SEASONS_SERIES_PATH, SPACE_SERIES_AGGREGATE_GAP, SPACE_SERIES_ARCHIVES_PATH, SPACE_SERIES_PAGE_SIZE } from './constants'
import { normalizeRelationStat } from './utils'

/** 两次 arc/search 之间的最小间隔（真机：低于 ~600ms 连发会 -352） */
const ARC_SEARCH_MIN_GAP = 900

/** 串行闸门用的时间戳 */
let lastArcSearchAt = 0

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

/** 等够最小间隔再发请求（只作用于 arc/search） */
async function waitForArcSearchSlot(): Promise<void> {
  const elapsed = Date.now() - lastArcSearchAt
  if (elapsed < ARC_SEARCH_MIN_GAP)
    await sleep(ARC_SEARCH_MIN_GAP - elapsed)
  lastArcSearchAt = Date.now()
}

/** 取一页投稿列表 */
export async function fetchSpaceVideos(
  mid: number,
  sort: SpaceSortId,
  pn: number,
  ps: number = SPACE_PAGE_SIZE,
): Promise<SpaceVideoPage> {
  await waitForArcSearchSlot()

  const data = await wbiGet<ArcSearchData>(ARC_SEARCH_PATH, {
    mid,
    pn,
    ps,
    order: sort,
    platform: 'web',
  })

  const items = Array.isArray(data?.list?.vlist)
    ? data.list.vlist
    : []
  const total = Number(data?.page?.count) || 0
  return {
    items,
    total,
    pn: Number(data?.page?.pn) || pn,
    ps: Number(data?.page?.ps) || ps,
  }
}

/** 取 UP 信息（失败由调用方决定是否回退原生） */
export async function fetchSpaceUpInfo(mid: number): Promise<SpaceUpInfo> {
  const data = await wbiGet<SpaceUpInfo>(ACC_INFO_PATH, { mid, platform: 'web' })
  if (!data || !data.mid)
    throw new Error('API returned no up info')
  return data
}

/**
 * 取粉丝 / 关注数。
 *
 * **不是 wbi 接口**，显式传 `{ sign: false }`（多带 w_rid / wts 不会 -400，
 * 但没必要赌，且 wts 会被计入风控时间窗）。
 *
 * 这个请求是「可选增强」：失败返回 null，页面隐藏这两项而不是整页回退。
 */
export async function fetchSpaceRelationStat(mid: number): Promise<SpaceRelationStatResult> {
  try {
    const data = await wbiGet<SpaceRelationStat>(RELATION_STAT_PATH, { vmid: mid }, { sign: false })
    return normalizeRelationStat(data)
  }
  catch (error) {
    console.warn('[bewly] space drawn: relation/stat failed, skip follower counts', error)
    return null
  }
}

/** 关注动作的结果 */
export type FollowActionResult
  = | { ok: true, followed: boolean }
    | { ok: false, reason: 'login' | 'api', message: string }

/**
 * 关注 / 取消关注。
 *
 * 直接用同源 POST：B 站这个接口是表单提交 + `csrf=bili_jct`，
 * 与页面自身的请求完全一致（`views/videoPage` 的 UP 卡也转发给原生按钮，
 * 但空间页自绘后原生按钮已被隐藏，只能自己发）。
 *
 * 未登录（拿不到 csrf）时**不发请求**，返回 `login` 让 UI 提示。
 */
export async function modifySpaceRelation(mid: number, followed: boolean): Promise<FollowActionResult> {
  const csrf = getCSRF()
  if (!csrf)
    return { ok: false, reason: 'login', message: 'login required' }

  const body = new URLSearchParams({
    fid: String(mid),
    act: String(followed ? RELATION_ACT_UNFOLLOW : RELATION_ACT_FOLLOW),
    re_src: String(RELATION_RE_SRC),
    csrf,
  })

  try {
    const response = await fetch(`https://api.bilibili.com${RELATION_MODIFY_PATH}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'accept': 'application/json',
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: body.toString(),
    })
    if (!response.ok)
      return { ok: false, reason: 'api', message: `HTTP ${response.status}` }

    const payload = await response.json() as { code?: number, message?: string }
    if (payload.code !== 0)
      return { ok: false, reason: 'api', message: payload.message || `API code ${String(payload.code)}` }

    return { ok: true, followed: !followed }
  }
  catch (error) {
    return {
      ok: false,
      reason: 'api',
      message: error instanceof Error
        ? error.message
        : String(error),
    }
  }
}
/* #region 第 161 轮：动态 / 合集和系列 / 收藏夹 */

/** 动态列表的请求间隔闸门（与 arc/search 分开计时：两者风控窗口互不影响） */
let lastDynamicAt = 0

async function waitForDynamicSlot(): Promise<void> {
  const elapsed = Date.now() - lastDynamicAt
  if (elapsed < SPACE_DYNAMIC_MIN_GAP)
    await sleep(SPACE_DYNAMIC_MIN_GAP - elapsed)
  lastDynamicAt = Date.now()
}

/**
 * 取一页空间页动态。
 *
 * 真机（2026-11-26）：`GET /x/polymer/web-dynamic/v1/feed/space?host_mid&offset&features=itemOpusStyle`
 * → code 0，`items` 12 条/页，`data.has_more` 决定继续，`data.offset` 是下一页游标；
 * 连翻 3 页（12 / 12 / 3）逐条比对 **零重叠**，与动态页 feed/all 的游标语义一致。
 * `total` 字段真机恒为字符串 "0"，不能用来判断条数。
 *
 * 签名：带 `wts` + 假 `w_rid` 与完全不带签名都返回 code 0（两条都实测），
 * 与 feed/all 一样走 wbiGet 的默认签名，保持仓库既有基建。
 */
export async function fetchSpaceDynamics(
  mid: number,
  offset?: string,
): Promise<DynamicFeedPage> {
  await waitForDynamicSlot()
  const data = await wbiGet<DynamicFeedData>(SPACE_DYNAMIC_FEED_PATH, {
    host_mid: mid,
    offset: offset || undefined,
    features: 'itemOpusStyle',
    platform: 'web',
    timezone_offset: -new Date().getTimezoneOffset(),
  })
  const items = Array.isArray(data?.items)
    ? data.items
    : []
  return {
    items,
    offset: data?.offset,
    hasMore: Boolean(data?.has_more),
  }
}

/** 取合集 / 系列列表（一次拿两段） */
export async function fetchSpaceSeasonsSeries(mid: number): Promise<SeasonsSeriesData> {
  return wbiGet<SeasonsSeriesData>(SPACE_SEASONS_SERIES_PATH, {
    mid,
    page_num: 1,
    page_size: SPACE_SERIES_PAGE_SIZE,
  })
}

/**
 * 汇总一个合集 / 系列的播放量。
 *
 * 列表接口的 `archives` 只给最近 6 条，`meta` 里没有播放量字段，
 * 要显示「合集总播放」只能调详情接口再 `stat.view` 求和：
 *   - 合集：`GET /x/polymer/web-space/seasons_archives_list?mid&season_id&page_num=1&page_size=100`
 *   - 系列：`GET /x/series/archives?mid&series_id&only_normal=true&sort=desc&pn=1&ps=100`
 * 两者真机都返回完整 archives（合集 10/10 条、系列 13/13 条，page.total 对得上）。
 *
 * 失败一律返回 null（调用方显示「—」），因为这只是卡片上的一项次要信息，
 * 不该让整张卡进错误态。
 */
export async function fetchSeriesPlayCount(
  mid: number,
  kind: 'season' | 'series',
  id: number,
): Promise<number | null> {
  try {
    await sleep(SPACE_SERIES_AGGREGATE_GAP)
    const data = kind === 'season'
      ? await wbiGet<SeriesArchivesData>(SPACE_SEASON_ARCHIVES_PATH, {
          mid,
          season_id: id,
          page_num: 1,
          page_size: 100,
        })
      : await wbiGet<SeriesArchivesData>(SPACE_SERIES_ARCHIVES_PATH, {
          mid,
          series_id: id,
          only_normal: 'true',
          sort: 'desc',
          pn: 1,
          ps: 100,
        })
    const archives: SeriesArchiveBrief[] = Array.isArray(data?.archives)
      ? data.archives
      : []
    if (!archives.length)
      return null
    return archives.reduce((sum, item) => sum + (Number(item.stat?.view) || 0), 0)
  }
  catch (error) {
    console.warn('[bewly] space drawn: series play count failed, show dash', error)
    return null
  }
}

/**
 * 取「我创建的收藏夹」。
 *
 * 真机（2026-11-26）：`GET /x/v3/fav/folder/created/list?up_mid&pn&ps`
 *   - **必须带 pn / ps**：只给 up_mid 时是 -400「请求错误」（`list-all` 反而接受）；
 *   - 相比 `created/list-all` 多给 `cover`（封面）与 `attr`（bit0 私密 / bit1 默认夹），
 *     正好是卡片要显示的字段，所以这里用 created/list。
 *   - 他人主页请求同样 code 0，只是列表为空（公开收藏夹不在这里下发）。
 */
export async function fetchSpaceFavFolders(mid: number): Promise<FavFolderApiItem[]> {
  const data = await wbiGet<FavFolderListData>(SPACE_FAV_FOLDER_PATH, {
    up_mid: mid,
    pn: 1,
    ps: SPACE_SERIES_PAGE_SIZE,
    web_location: '333.1387',
  })
  return Array.isArray(data?.list)
    ? data.list
    : []
}
/* #endregion */

/**
 * 收藏夹内容（第 162 轮）：`GET /x/v3/fav/resource/list`。
 *
 * 真机（2026-11-26，media_id=1323676005）：
 *   - `ps=20` 时 pn=1 回 19 条（B 站按页给的不总是满页），`has_more` 才是权威判据；
 *   - `order` 支持 mtime / view / pubtime（最近收藏 / 最多播放 / 最近投稿）；
 *   - `keyword` 服务端支持，但本页用它做本地过滤即可，避免每敲一个字发一次请求。
 */
export interface FavResourceItem {
  id?: number
  bvid?: string
  title?: string
  cover?: string
  duration?: number
  upper?: { mid?: number, name?: string, face?: string }
  cnt_info?: { collect?: number, play?: number, danmaku?: number }
  pubtime?: number
  ctime?: number
  fav_time?: number
  attr?: number
  type?: number
}

export interface FavResourcePage {
  items: FavResourceItem[]
  hasMore: boolean
  total: number
  info?: { id?: number, title?: string, cover?: string, media_count?: number, attr?: number, upper?: { mid?: number, name?: string } }
}

export async function fetchFavResources(
  mediaId: number,
  pn: number,
  order: string,
): Promise<FavResourcePage> {
  const data = await wbiGet<{
    info?: FavResourcePage['info']
    medias?: FavResourceItem[]
    has_more?: boolean
  }>(FAV_RESOURCE_PATH, {
    media_id: mediaId,
    pn,
    ps: FAV_RESOURCE_PAGE_SIZE,
    platform: 'web',
    order,
    type: 0,
    web_location: '333.1387',
  })
  const items = Array.isArray(data?.medias)
    ? data.medias
    : []
  return {
    items,
    hasMore: Boolean(data?.has_more),
    total: Number(data?.info?.media_count) || items.length,
    info: data?.info,
  }
}
