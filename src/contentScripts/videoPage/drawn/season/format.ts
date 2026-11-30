/**
 * 「合集」面板的纯格式化工具（第 170 轮）。
 *
 * 与评论区的 ./utils 分工一致：组件只做渲染，所有「数字 → 文案」的换算都在这里，
 * 便于单测 / e2e 直接断言纯函数（不发请求、不读 DOM）。
 */

/** 两位补零 */
function pad(value: number): string {
  return String(Math.max(0, Math.trunc(value))).padStart(2, '0')
}

/**
 * 时长格式化（秒 → mm:ss / h:mm:ss）。
 *
 * 真机 arc.duration = 106 → 01:46（与 B 站原生选集角标一致）。
 * 非法 / 缺失时长返回空串，组件据此不渲染角标（而不是显示 00:00）。
 */
export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0)
    return ''
  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  if (hours > 0)
    return `${hours}:${pad(minutes)}:${pad(rest)}`
  return `${pad(minutes)}:${pad(rest)}`
}

/**
 * 播放量格式化：与信息栏 / 评论区一致（1.0万 / 1.2亿，保留一位小数）。
 *
 * 这里**不复用** ../comments/utils 的 formatCount：那个对 0 返回空串（评论区不显示
 * 「赞 -」），而合集条目在 0 播放时仍应显示 0，语义不同。
 */
export function formatViewCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return ''
  if (value >= 1e8)
    return `${(value / 1e8).toFixed(1)}亿`
  if (value >= 1e4)
    return `${(value / 1e4).toFixed(1)}万`
  return String(Math.trunc(value))
}

/**
 * 条目链接（**当前标签页**跳转的目标）。
 *
 * 模板里的 <a href> 与实际跳转都走这一个函数：
 * e2e 可以只断言 a.getAttribute('href') 而不真的触发导航。
 */
export function seasonHref(bvid: string): string {
  return `/video/${bvid}`
}

/** 序号（1 起，两位补零，跨分区连续编号） */
export function formatIndex(index: number): string {
  return pad(index)
}
