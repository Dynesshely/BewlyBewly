/**
 * 「稍后再看」面板的纯格式化工具（第 172 轮）。
 *
 * 与 ../season/format、../comments/utils 的分工一致：组件只做渲染，
 * 所有「数字 → 文案」的换算都在这里，便于单测直接断言纯函数（不发请求、不读 DOM）。
 */

/** 两位补零 */
function pad(value: number): string {
  return String(Math.max(0, Math.trunc(value))).padStart(2, '0')
}

/**
 * 时长格式化（秒 → mm:ss / h:mm:ss）。
 *
 * 真机 duration = 194 → 03:14；3725 → 1:02:05。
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
 * 播放量格式化：与信息栏 / 合集面板一致（1.0万 / 1.2亿，保留一位小数）。
 *
 * 0 播放返回 '0'（列表里仍有意义），非法值返回空串（组件不渲染该段文案）。
 */
export function formatViews(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return ''
  if (value >= 1e8)
    return `${(value / 1e8).toFixed(1)}亿`
  if (value >= 1e4)
    return `${(value / 1e4).toFixed(1)}万`
  return String(Math.trunc(value))
}

/**
 * 已看进度百分比（0–100 的整数）。
 *
 * - progress <= 0 → 0（没看过，不显示进度条与文案）；
 * - 有 duration 时按 progress / duration 四舍五入，部分观看钳在 1–99，
 *   满 100 由 formatProgress 转成「已看完」；
 * - duration 缺失 → 0（无法算百分比，宁可不显示，也不瞎猜）。
 */
export function progressPercent(
  progress: number | null | undefined,
  duration: number | null | undefined,
): number {
  if (typeof progress !== 'number' || !Number.isFinite(progress) || progress <= 0)
    return 0
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0)
    return 0
  const percent = Math.round((progress / duration) * 100)
  return Math.min(100, Math.max(1, percent))
}

/** 进度文案的模板（由 i18n 注入；默认值是简体中文，便于单测与兜底） */
export interface WatchLaterProgressTexts {
  /** 部分观看：`{percent}` 会被替换成整数百分比 */
  percent: string
  /** 已看完 */
  done: string
}

/** 默认模板（简体中文） */
export const DEFAULT_PROGRESS_TEXTS: WatchLaterProgressTexts = {
  percent: '已看 {percent}%',
  done: '已看完',
}

/**
 * 进度文案：`已看 x%` 或 `已看完`；没看过 / 算不出百分比返回空串。
 *
 * 组件传入当前语言的模板（四种语言齐备），单测不传时用中文默认值。
 */
export function formatProgress(
  progress: number | null | undefined,
  duration: number | null | undefined,
  texts: WatchLaterProgressTexts = DEFAULT_PROGRESS_TEXTS,
): string {
  const percent = progressPercent(progress, duration)
  if (percent <= 0)
    return ''
  if (percent >= 100)
    return texts.done
  return texts.percent.replace(/\{percent\}/g, String(percent))
}

/**
 * 条目链接（**当前标签页**跳转的目标）。
 *
 * 模板里的 href 与实际跳转都走这一个函数：
 * e2e 可以只断言 a.getAttribute('href') 而不真的触发导航。
 */
export function watchLaterHref(bvid: string): string {
  return bvid
    ? `/video/${bvid}/`
    : ''
}

/** 序号（1 起，两位补零） */
export function formatIndex(index: number): string {
  return pad(index)
}
