/**
 * 视频互动计数的「本次会话增量」（第 153 轮）。
 *
 * 需求：点赞 / 投币 / 收藏按钮上**不再显示数字**，只在 icon 上变色；
 * 数字变化以 `+1` / `+2` 的尾缀出现在播放器下方的视频信息栏里。
 *
 * 这里只存增量，真实基数仍来自 API（bridgedStat）。
 */
export type StatDeltaKind = 'like' | 'coin' | 'favorite' | 'share'

export const statDelta: Record<StatDeltaKind, number> = {
  like: 0,
  coin: 0,
  favorite: 0,
  share: 0,
}

/** 更新增量并通知信息栏重绘（负数表示撤销） */
export function bumpStatDelta(kind: StatDeltaKind, delta: number): void {
  if (!delta)
    return
  statDelta[kind] += delta
  window.dispatchEvent(new CustomEvent('bewly-stat-delta'))
}

export function resetStatDeltas(): void {
  statDelta.like = 0
  statDelta.coin = 0
  statDelta.favorite = 0
  statDelta.share = 0
  window.dispatchEvent(new CustomEvent('bewly-stat-delta'))
}
