/**
 * 视频播放页「合集」分页（第 170 轮）的数据类型。
 *
 * 数据来自 GET /x/web-interface/view?bvid=<bvid> 的 data.ugc_season
 * （真机 2026-11-30 验证，BV1Vt4x6PENC / 合集「deepseek入侵系列」）：
 *
 *   ugc_season: {
 *     id, title, cover,
 *     sections: [{ title, episodes: [{ bvid, title, aid, cid,
 *                  arc: { duration, pic, pubdate, stat: { view, danmaku, reply, ... } } }] }]
 *   }
 *
 * 原始结构里封面 arc.pic 可能是 http:// 开头（真机实测），必须升成 https，
 * 否则在 https 页面里会被浏览器按混合内容拦掉。归一化后组件只消费这里定义的字段。
 */

/** 合集里的一个视频（已归一化） */
export interface SeasonEpisode {
  /** 视频 bvid（跳转与「当前视频」判定都用它） */
  bvid: string
  /** 标题（取不到时退回 bvid，绝不渲染空条目） */
  title: string
  /** 封面（16:9，**已强制 https**；可能为空串） */
  cover: string
  /** 时长（秒；接口 arc.duration，拿不到为 null） */
  duration: number | null
  /** 播放量（接口 arc.stat.view，拿不到为 null） */
  view: number | null
  /** 是否就是当前正在看的这一集（按 bvid 匹配） */
  isCurrent: boolean
}

/** 合集的一个分区（「正片」「花絮」之类；合集可能只有一个分区） */
export interface SeasonSection {
  /** 分区标题（接口没给时是空串，组件据此不渲染分区标题） */
  title: string
  episodes: SeasonEpisode[]
}

/** 整个合集的归一化结果（组件唯一的输入） */
export interface SeasonData {
  /** 合集 id（接口 ugc_season.id；拿不到为 0，仅作调试用） */
  id: number
  /** 合集标题 */
  title: string
  /** 合集封面（已强制 https） */
  cover: string
  sections: SeasonSection[]
  /** 所有分区的条目总数（「共 N 个视频」） */
  total: number
  /** 打开面板时所属的视频 bvid */
  currentBvid: string
  /** 「播放全部」的目标：第一个分区的第一个条目（取不到时为空串） */
  firstBvid: string
}
