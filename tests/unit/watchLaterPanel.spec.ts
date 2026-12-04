import { describe, expect, it } from 'vitest'

// 注意：不能用 '~/...' 别名 —— vitest 的 root 是 src/，而本文件在仓库根的 tests/unit/，
// 别名解析不覆盖仓库外的模块；这里统一用相对路径导入被测源码。
import { markCurrentWatchLater, normalizeWatchLater, upgradeHttps } from '../../src/contentScripts/videoPage/drawn/watchLater/api'
import {
  formatDuration,
  formatIndex,
  formatProgress,
  formatViews,
  progressPercent,
  watchLaterHref,
} from '../../src/contentScripts/videoPage/drawn/watchLater/format'

/**
 * 「稍后再看」分页（第 172 轮）纯函数校验。
 *
 * 只测**不发请求、不读 DOM** 的部分：归一化与格式化，
 * 这样最容易出错的几个点（http 封面、已看秒数 → 百分比、当前视频判定、空结构）
 * 都能在 CI 里锁死。
 *
 * 夹具取自真机响应的结构（2026-12-04），但数值全部改写，不带真实视频信息。
 */

/** 真机结构的最小复刻：两条，封面故意用 http:// */
function fixture() {
  return {
    code: 0,
    data: {
      count: 2,
      list: [
        {
          aid: 100000000000001,
          bvid: 'BV1example001',
          title: '第一个示例视频',
          pic: 'http://i2.hdslb.com/bfs/archive/a.jpg',
          duration: 194,
          progress: 11,
          add_at: 1795043696,
          owner: { mid: 1, name: '示例 UP 主甲' },
          stat: { view: 663 },
        },
        {
          aid: 100000000000002,
          bvid: 'BV1example002',
          title: '第二个示例视频',
          pic: 'https://i2.hdslb.com/bfs/archive/b.jpg',
          duration: 3725,
          progress: 0,
          add_at: 1795043000,
          owner: { mid: 2, name: '示例 UP 主乙' },
          stat: { view: 12345678 },
        },
      ],
    },
  }
}

describe('稍后再看归一化（watchLater/api）', () => {
  it('http 封面升级成 https（协议相对地址也要升级）', () => {
    expect(upgradeHttps('http://i2.hdslb.com/a.jpg')).toBe('https://i2.hdslb.com/a.jpg')
    expect(upgradeHttps('//i2.hdslb.com/a.jpg')).toBe('https://i2.hdslb.com/a.jpg')
    expect(upgradeHttps('https://i2.hdslb.com/a.jpg')).toBe('https://i2.hdslb.com/a.jpg')
    expect(upgradeHttps('')).toBe('')
  })

  it('归一化成 { total, items[] }，字段与 https 封面齐全', () => {
    const data = normalizeWatchLater(fixture(), 'BV1example001')
    expect(data.total).toBe(2)
    expect(data.items).toHaveLength(2)
    expect(data.items[0]).toEqual({
      aid: 100000000000001,
      bvid: 'BV1example001',
      title: '第一个示例视频',
      cover: 'https://i2.hdslb.com/bfs/archive/a.jpg',
      duration: 194,
      progress: 11,
      owner: '示例 UP 主甲',
      views: 663,
      addedAt: 1795043696,
      isCurrent: true,
    })
    for (const item of data.items)
      expect(item.cover.startsWith('https://')).toBe(true)
  })

  it('当前视频按 bvid 匹配，只标一条；取不到 bvid 时全不标', () => {
    const flags = (bvid: string) =>
      normalizeWatchLater(fixture(), bvid).items.map(item => item.isCurrent)
    expect(flags('BV1example002')).toEqual([false, true])
    expect(flags('')).toEqual([false, false])
  })

  it('markCurrentWatchLater 只重标 isCurrent，不改其它字段', () => {
    const base = normalizeWatchLater(fixture(), '')
    const re = markCurrentWatchLater(base, 'BV1example002')
    expect(re.items.map(item => item.isCurrent)).toEqual([false, true])
    expect(re.total).toBe(base.total)
    expect(re.items[0].title).toBe(base.items[0].title)
  })

  it('没有 bvid 的条目被丢弃，total 仍取接口 count', () => {
    const broken = fixture()
    broken.data.list[0] = { title: '没有 bvid' } as any
    broken.data.count = 9
    const data = normalizeWatchLater(broken, '')
    expect(data.items).toHaveLength(1)
    expect(data.items[0].bvid).toBe('BV1example002')
    expect(data.total).toBe(9)
  })

  it('结构不完整 → 空列表（不抛异常）', () => {
    expect(normalizeWatchLater(null, '')).toEqual({ total: 0, items: [] })
    expect(normalizeWatchLater({}, '')).toEqual({ total: 0, items: [] })
    expect(normalizeWatchLater({ code: -101 }, '')).toEqual({ total: 0, items: [] })
    expect(normalizeWatchLater({
      data: { list: 'nope', count: null },
    }, '')).toEqual({ total: 0, items: [] })
  })

  it('count 缺失时用条目数兜底；缺失的数值字段归零 / null', () => {
    const data = normalizeWatchLater({
      data: {
        list: [
          { aid: 1, bvid: 'BV1example003', title: '' },
        ],
      },
    }, '')
    expect(data.total).toBe(1)
    expect(data.items[0]).toMatchObject({
      title: 'BV1example003',
      cover: '',
      duration: null,
      progress: 0,
      owner: '',
      views: null,
      addedAt: null,
      isCurrent: false,
    })
  })
})

describe('稍后再看格式化（watchLater/format）', () => {
  it('时长：秒 → mm:ss / h:mm:ss，194 → 03:14', () => {
    expect(formatDuration(194)).toBe('03:14')
    expect(formatDuration(59)).toBe('00:59')
    expect(formatDuration(3725)).toBe('1:02:05')
    expect(formatDuration(3600)).toBe('1:00:00')
    expect(formatDuration(null)).toBe('')
    expect(formatDuration(undefined)).toBe('')
    expect(formatDuration(0)).toBe('')
    expect(formatDuration(-5)).toBe('')
    expect(formatDuration(Number.NaN)).toBe('')
  })

  it('播放量：万 / 亿 与整数', () => {
    expect(formatViews(663)).toBe('663')
    expect(formatViews(12345678)).toBe('1234.6万')
    expect(formatViews(123456789)).toBe('1.2亿')
    expect(formatViews(0)).toBe('0')
    expect(formatViews(null)).toBe('')
  })

  it('已看百分比：progress 是秒数，0 不显示，满 100 封顶', () => {
    expect(progressPercent(11, 194)).toBe(6)
    expect(progressPercent(0, 194)).toBe(0)
    expect(progressPercent(194, 194)).toBe(100)
    expect(progressPercent(400, 194)).toBe(100)
    expect(progressPercent(1, 100000)).toBe(1)
    expect(progressPercent(11, null)).toBe(0)
    expect(progressPercent(11, 0)).toBe(0)
  })

  it('进度文案：已看 x% / 已看完 / 空串，并按语言替换模板', () => {
    expect(formatProgress(11, 194)).toBe('已看 6%')
    expect(formatProgress(100, 100)).toBe('已看完')
    expect(formatProgress(0, 194)).toBe('')
    expect(formatProgress(11, null)).toBe('')
    expect(formatProgress(11, 194, { percent: '{percent}% watched', done: 'Watched' }))
      .toBe('6% watched')
  })

  it('链接带尾斜杠（当前标签页跳转目标）与序号', () => {
    expect(watchLaterHref('BV1example001')).toBe('/video/BV1example001/')
    expect(watchLaterHref('')).toBe('')
    expect(formatIndex(1)).toBe('01')
    expect(formatIndex(12)).toBe('12')
  })
})
