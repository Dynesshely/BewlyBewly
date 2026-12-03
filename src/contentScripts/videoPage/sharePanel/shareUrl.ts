/**
 * 分享链接清洗（第 171 轮）。
 *
 * 背景：B 站会在地址栏不断追写追踪参数，例如
 *   https://www.bilibili.com/video/BV1KMsP6DE4o/?trackid=web_related_0.router-related-2479604-9shrk.1796271554794.14
 * 从推荐位 / 搜索页 / 首页点进来的链接都带着 `trackid`、`spm_id_from`、`vd_source`、
 * `share_source`、`share_medium`、`bbid`、`ts`、`unique_k`、`from_source` 等等。
 * 直接复制出去既难看又泄露来源路径，用户要求**分享出去只留最简访问链接**。
 *
 * 规则：
 * 1. 只改「分享用的字符串」，**绝不改地址栏**（页面靠这些参数做统计/推荐，动了会破功能）；
 * 2. 保留站点 + 路径 + 结尾斜杠（`/video/BV…/`、`/bangumi/play/ep…`），丢掉 hash 与全部查询串；
 * 3. **`p` 例外**：分P 视频的 `p=2` 是内容（分享到第 3 个分P），不是追踪，`p > 1` 时保留；
 * 4. 认不出形态时退回「原样」——宁可多带参数，也不能把分享链接拼坏。
 */

/** 可以安全去掉的追踪参数（只用于文档说明；实现是「除 p 外全丢」） */
export const TRACKING_PARAMS_EXAMPLE = [
  'trackid',
  'spm_id_from',
  'vd_source',
  'share_source',
  'share_medium',
  'share_plat',
  'share_session_id',
  'share_tag',
  'share_times',
  'bbid',
  'ts',
  'unique_k',
  'from_source',
  'from_spmid',
  'seid',
  'broadcast_type',
  'is_room_feed',
] as const

/** 允许保留的查询参数（有内容语义，不是追踪） */
const KEEP_PARAMS = ['p'] as const

/** 输出统一用 https */
const ORIGIN = 'https://www.bilibili.com'

/**
 * 判断是不是可以清洗的 B 站地址。
 *
 * 只认 `bilibili.com` 与 `b23.tv`（短链没有路径语义，清洗要交回服务端跳转）；
 * 其它域名（含站外）一律原样返回。
 */
function isBilibiliUrl(url: URL): boolean {
  return /(?:^|\.)bilibili\.com$/i.test(url.hostname)
}

/**
 * 把任意视频页链接压成最简形式。
 *
 * @param raw 原始链接（可能是相对地址 / 协议相对地址 / 带 hash）
 * @returns 最简链接；无法解析或不属于 B 站时返回原始字符串
 */
export function cleanShareUrl(raw: string): string {
  const input = (raw || '').trim()
  if (!input)
    return ''

  let url: URL
  try {
    url = new URL(input, ORIGIN)
  }
  catch {
    return input
  }

  if (!isBilibiliUrl(url))
    return input

  // 只保留内容参数（目前只有分P 的 p），其余全是追踪
  const kept = new URLSearchParams()
  for (const key of KEEP_PARAMS) {
    const value = url.searchParams.get(key)
    if (value === null)
      continue
    // p=1 是默认值，带了也没意义
    if (key === 'p' && (!/^\d+$/.test(value) || Number(value) <= 1))
      continue
    kept.set(key, value)
  }

  // 路径统一带结尾斜杠：/video/BV1xx/ 与 B 站自己用的形态一致
  let path = url.pathname.replace(/\/+$/, '')
  if (path)
    path += '/'

  const query = kept.toString()
  return `${ORIGIN}${path}${query
    ? `?${query}`
    : ''}`
}
