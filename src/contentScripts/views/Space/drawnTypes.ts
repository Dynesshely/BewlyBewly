/**
 * 空间页（自绘）第 161 轮新增标签页的数据类型。
 *
 * 字段全部来自 2026-11-26 真机实测（CDP 9333，登录态 mid=1961641805，
 * 三个接口均为 code 0）。只声明用到的字段，其余保持宽松。
 *
 * 三个接口的真机形状：
 *
 *   GET /x/polymer/web-dynamic/v1/feed/space?host_mid&offset&features=itemOpusStyle
 *       → data = { offset, has_more, total, update_num, items[] }
 *       （items 的结构与动态页 feed/all 完全一致，类型直接复用 views/Dynamic/types）
 *
 *   GET /x/polymer/web-space/seasons_series_list?mid&page_num&page_size
 *       → data = { items_lists: { page: {page_num,page_size,total},
 *                                 seasons_list: [{ meta, archives[], recent_aids[] }],
 *                                 series_list:  [{ meta, archives[], recent_aids[] }] } }
 *
 *   GET /x/v3/fav/folder/created/list?up_mid&pn&ps
 *       → data = { count, list: [{ id, fid, mid, attr, title, cover, media_count, ... }],
 *                  has_more }
 *       **必须带 pn/ps**：只给 up_mid 时真机返回 -400「请求错误」。
 */

/** 合集 / 系列里的一条投稿（列表接口只回最近 6 条，字段是精简版） */
export interface SeriesArchiveBrief {
  aid?: number
  bvid?: string
  title?: string
  pic?: string
  ctime?: number
  pubdate?: number
  /** 秒 */
  duration?: number
  stat?: {
    /** 播放量 */
    view?: number
    danmaku?: number
  } | null
}

/** 合集（season）的 meta */
export interface SeasonMeta {
  /** 0 = 合集；1 = 系列（真机：series 的 meta.category 是 1） */
  category?: number
  cover?: string
  description?: string
  mid?: number
  /** 带前缀的名字，真机形如「合集·KitX 更新合集」 */
  name?: string
  ptime?: number
  season_id?: number
  /** 合集内视频总数 */
  total?: number
  /** 不带前缀的标题 */
  title?: string
}

/** 系列（series）的 meta */
export interface SeriesMeta {
  category?: number
  cover?: string
  description?: string
  ctime?: number
  last_update_ts?: number
  mid?: number
  mtime?: number
  /** 带前缀的名字，真机形如「系列·KitX 系列演示」 */
  name?: string
  series_id?: number
  /** 系列内视频总数 */
  total?: number
  title?: string
}

/** 合集 / 系列在列表里的条目（两者结构相同，meta 不同） */
export interface SeasonsSeriesItem<M = SeasonMeta | SeriesMeta> {
  archives?: SeriesArchiveBrief[]
  meta?: M
  recent_aids?: number[]
}

/** `seasons_series_list` 的 data */
export interface SeasonsSeriesData {
  items_lists?: {
    page?: {
      page_num?: number
      page_size?: number
      total?: number
    }
    seasons_list?: SeasonsSeriesItem<SeasonMeta>[]
    series_list?: SeasonsSeriesItem<SeriesMeta>[]
  }
}

/** `seasons_archives_list` / `series/archives` 的 data（只为汇总播放量） */
export interface SeriesArchivesData {
  archives?: SeriesArchiveBrief[]
  page?: {
    page_num?: number
    page_size?: number
    total?: number
  }
}

/** 我创建的收藏夹（`created/list` 的 data.list[]） */
export interface FavFolderApiItem {
  id?: number
  fid?: number
  mid?: number
  /** bit0 = 私密，bit1 = 默认收藏夹（与 VideoCardQuickActions/favoriteFolders.ts 同一约定） */
  attr?: number
  title?: string
  /** 封面；空收藏夹没有这个字段 */
  cover?: string
  media_count?: number
  view_count?: number
  is_top?: boolean
}

/** `created/list` 的 data */
export interface FavFolderListData {
  count?: number
  list?: FavFolderApiItem[]
  has_more?: boolean
}

/* #region 渲染层模型（与接口字段解耦） */

/** 合集 / 系列的渲染模型 */
export interface SeriesCard {
  /** season_id / series_id */
  id: number
  kind: 'season' | 'series'
  title: string
  cover: string
  /** 视频数（meta.total） */
  count: number
  /** 播放量文案；拿不到时为「—」（不编造数字） */
  playText: string
  /** 原生子页地址：space.bilibili.com/<mid>/lists/<id>?type=season|series */
  href: string
}

/** 收藏夹的渲染模型 */
export interface FavFolderCard {
  id: number
  title: string
  cover: string
  count: number
  /** attr bit0 */
  isPrivate: boolean
  /** space.bilibili.com/<mid>/favlist?fid=<id> */
  href: string
}

/* #endregion */
