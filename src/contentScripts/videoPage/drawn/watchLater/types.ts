/**
 * 评论区「稍后再看」分页（第 172 轮）的数据类型。
 *
 * 数据来自 GET /x/v2/history/toview（credentials: 'include'），真机（2026-12-04，登录态）实测：
 *
 *   { code: 0, data: { count: 8, list: [{
 *       aid, bvid, title, pic: 'http://i2.hdslb.com/...', duration: 194, videos: 1,
 *       owner: { mid, name }, stat: { view, danmaku, reply, ... },
 *       progress: 11, add_at: 1795043696, cid, pubdate, short_link_v2, ...
 *   } ] } }
 *
 * 字段语义（均经真机核对）：
 *   - `pic` 永远是 http://，必须升 https，否则 https 页面按混合内容拦掉；
 *   - `progress` 是**已看秒数**（不是百分比），0 = 完全没看过；
 *   - `duration` 单位秒，与 progress 同量纲，可直接算百分比；
 *   - `list` 按 `add_at` 倒序（实测 8 条全部满足 add_at 递减）。
 */

/** 稍后再看里的一条视频（已归一化） */
export interface WatchLaterItem {
  /** 视频 aid（删除接口用） */
  aid: number
  /** 视频 bvid（跳转与「当前视频」判定都用它） */
  bvid: string
  /** 标题（取不到时退回 bvid，绝不渲染空条目） */
  title: string
  /** 封面（16:9，**已强制 https**；可能为空串） */
  cover: string
  /** 时长（秒；接口 duration，拿不到为 null） */
  duration: number | null
  /** 已看秒数（接口 progress；0 = 没看过） */
  progress: number
  /** UP 主昵称（接口 owner.name；可能为空串） */
  owner: string
  /** 播放量（接口 stat.view；拿不到为 null） */
  views: number | null
  /** 加入稍后再看的时间戳（秒；接口 add_at；拿不到为 null） */
  addedAt: number | null
  /** 是否就是当前正在看的这个视频（按 bvid 匹配；列表页没有 /video/ 路径 → 全 false） */
  isCurrent: boolean
}

/** 归一化后的列表（组件唯一的输入） */
export interface WatchLaterData {
  /** 接口给的总数（data.count；拿不到时退回条目数） */
  total: number
  items: WatchLaterItem[]
}

/** 面板状态机（与弹幕面板同口径：idle 未开始 / loading 请求中 / …） */
export type WatchLaterStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'login' | 'error'

/** 请求失败原因分类：未登录单独一类，面板据此显示不同的空态文案 */
export type WatchLaterFailureKind = 'login' | 'http' | 'network' | 'api'

/** loadWatchLater 的结果（失败不抛异常，调用方只看 ok） */
export type WatchLaterResult
  = | { ok: true, data: WatchLaterData }
    | { ok: false, kind: WatchLaterFailureKind, reason: string, code?: number }
