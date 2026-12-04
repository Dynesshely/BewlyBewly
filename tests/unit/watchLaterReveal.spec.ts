import { describe, expect, it } from 'vitest'

import { markCurrentWatchLater, normalizeWatchLater } from '../../src/contentScripts/videoPage/drawn/watchLater/api'
import { formatDuration, progressPercent, watchLaterHref } from '../../src/contentScripts/videoPage/drawn/watchLater/format'

function fixture() {
  return {
    code: 0,
    data: {
      count: 2,
      list: [
        {
          aid: 1,
          bvid: 'BV1example001',
          title: 'A',
          pic: 'http://i0.hdslb.com/a.jpg',
          duration: 194,
          progress: 11,
          owner: { mid: 1, name: 'up' },
          stat: { view: 100 },
          add_at: 200,
        },
        {
          aid: 2,
          bvid: 'BV1example002',
          title: 'B',
          pic: 'http://i0.hdslb.com/b.jpg',
          duration: 489,
          progress: 165,
          owner: { mid: 2, name: 'up2' },
          stat: { view: 200 },
          add_at: 100,
        },
      ],
    },
  }
}

describe('稍后再看分页（第 172 / 173 轮）', () => {
  it('归一化：封面升 https、条数与总数、按接口顺序', () => {
    const data = normalizeWatchLater(fixture(), '')
    expect(data.total).toBe(2)
    expect(data.items.map(item => item.bvid)).toEqual(['BV1example001', 'BV1example002'])
    for (const item of data.items)
      expect(item.cover.startsWith('https://')).toBe(true)
  })

  it('进度用「已看秒数 / 总时长」换算', () => {
    expect(progressPercent(11, 194)).toBe(6)
    expect(progressPercent(165, 489)).toBe(34)
    expect(progressPercent(0, 100)).toBe(0)
    // 看完 + 边界：不做 100% 以上的显示
    expect(progressPercent(200, 100)).toBe(100)
  })

  it('时长格式化', () => {
    expect(formatDuration(194)).toBe('03:14')
    // 0 秒 = 时长未知（不一致的条目），不渲染「00:00」误导用户
    expect(formatDuration(0)).toBe('')
  })

  it('跳转链接只认 bvid，不带追踪参数', () => {
    expect(watchLaterHref('BV1example001')).toBe('/video/BV1example001/')
    expect(watchLaterHref('')).toBe('')
  })

  it('markCurrentWatchLater 只重标 isCurrent', () => {
    const base = normalizeWatchLater(fixture(), '')
    const re = markCurrentWatchLater(base, 'BV1example002')
    expect(re.items.map(item => item.isCurrent)).toEqual([false, true])
    expect(re.total).toBe(base.total)
  })

  it('取不到 bvid 时全部不标（列表页旧行为，靠调用方传入兜底后的 bvid）', () => {
    const data = normalizeWatchLater(fixture(), '')
    expect(data.items.every(item => !item.isCurrent)).toBe(true)
  })
})
