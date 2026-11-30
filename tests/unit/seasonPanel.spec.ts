import { describe, expect, it } from 'vitest'

// 注意：不能用 `~/...` 别名 —— vitest 的 root 是 src/，而本文件在仓库根的 tests/unit/，
// 别名解析不覆盖仓库外的模块；这里统一用相对路径导入被测源码。
import { normalizeSeason, upgradeHttps } from '../../src/contentScripts/videoPage/drawn/season/api'
import { formatDuration, formatIndex, formatViewCount, seasonHref } from '../../src/contentScripts/videoPage/drawn/season/format'

/**
 * 「合集」分页（第 170 轮）纯函数校验。
 *
 * 只测**不发请求、不读 DOM** 的部分：归一化与格式化，
 * 这样最容易出错的几个点（http 封面、时长格式、当前视频判定、空结构）都能在 CI 里锁死。
 *
 * 夹具取自真机响应（2026-11-30，BV1Vt4x6PENC「deepseek入侵系列」）的结构，
 * 但**只保留结构、数值全部改写**，避免把真实视频信息带进仓库。
 */

/** 真机结构的最小复刻：一个 section、两条 episode，封面故意用 http:// */
function fixture() {
  return {
    code: 0,
    data: {
      bvid: 'BV1example001',
      ugc_season: {
        id: 9271098,
        title: '示例合集',
        cover: 'http://i0.hdslb.com/bfs/archive/cover.jpg',
        sections: [
          {
            title: '正片',
            episodes: [
              {
                bvid: 'BV1example001',
                title: '第一集',
                arc: {
                  duration: 106,
                  pic: 'http://i0.hdslb.com/bfs/archive/a.jpg',
                  stat: { view: 1063081 },
                },
              },
              {
                bvid: 'BV1example002',
                title: '第二集',
                arc: {
                  duration: 3725,
                  pic: 'https://i2.hdslb.com/bfs/archive/b.jpg',
                  stat: { view: 55 },
                },
              },
            ],
          },
        ],
      },
    },
  }
}

describe('合集归一化（season/api）', () => {
  it('http 封面升级成 https（协议相对地址也要升级）', () => {
    expect(upgradeHttps('http://i0.hdslb.com/a.jpg')).toBe('https://i0.hdslb.com/a.jpg')
    expect(upgradeHttps('//i0.hdslb.com/a.jpg')).toBe('https://i0.hdslb.com/a.jpg')
    expect(upgradeHttps('https://i0.hdslb.com/a.jpg')).toBe('https://i0.hdslb.com/a.jpg')
    expect(upgradeHttps('')).toBe('')
  })

  it('归一化成 { title, cover, sections[].episodes[] }，封面全为 https', () => {
    const season = normalizeSeason('BV1example001', fixture())
    expect(season).not.toBeNull()
    expect(season!.title).toBe('示例合集')
    expect(season!.cover.startsWith('https://')).toBe(true)
    expect(season!.sections).toHaveLength(1)
    expect(season!.sections[0].title).toBe('正片')
    expect(season!.sections[0].episodes).toHaveLength(2)
    expect(season!.sections[0].episodes[0]).toMatchObject({
      bvid: 'BV1example001',
      title: '第一集',
      duration: 106,
      view: 1063081,
      isCurrent: true,
    })
    for (const episode of season!.sections[0].episodes)
      expect(episode.cover.startsWith('https://')).toBe(true)
    expect(season!.total).toBe(2)
    expect(season!.firstBvid).toBe('BV1example001')
  })

  it('当前视频按 bvid 匹配，只高亮一条', () => {
    const season = normalizeSeason('BV1example002', fixture())!
    const flags = season.sections.flatMap(section => section.episodes.map(episode => episode.isCurrent))
    expect(flags).toEqual([false, true])
  })

  it('没有 ugc_season → null（tab 不出现）', () => {
    expect(normalizeSeason('BV1example001', {
      code: 0,
      data: { bvid: 'BV1example001' },
    })).toBeNull()
    expect(normalizeSeason('BV1example001', null)).toBeNull()
    expect(normalizeSeason('BV1example001', {})).toBeNull()
  })

  it('章节全为空 / 条目全无 bvid → null，不渲染空面板', () => {
    const empty = fixture()
    empty.data.ugc_season.sections[0].episodes = []
    expect(normalizeSeason('BV1example001', empty)).toBeNull()

    const noBvid = fixture()
    noBvid.data.ugc_season.sections[0].episodes[0] = { title: '没有 bvid' } as any
    const season = normalizeSeason('BV1example001', noBvid)!
    expect(season.total).toBe(1)
    expect(season.sections[0].episodes[0].bvid).toBe('BV1example002')
  })

  it('多 section 时序号连续、firstBvid 取第一个分区的第一条', () => {
    const multi = fixture()
    multi.data.ugc_season.sections.push({
      title: '花絮',
      episodes: [
        {
          bvid: 'BV1example003',
          title: '花絮一',
          arc: {
            duration: 30,
            pic: '',
            stat: { view: 0 },
          },
        },
      ],
    })
    const season = normalizeSeason('BV1example001', multi)!
    expect(season.sections).toHaveLength(2)
    expect(season.total).toBe(3)
    expect(season.firstBvid).toBe('BV1example001')
  })
})

describe('合集格式化（season/format）', () => {
  it('时长：秒 → mm:ss / h:mm:ss', () => {
    expect(formatDuration(106)).toBe('01:46')
    expect(formatDuration(3725)).toBe('1:02:05')
    expect(formatDuration(59)).toBe('00:59')
    expect(formatDuration(3600)).toBe('1:00:00')
  })

  it('时长非法 / 缺失 → 空串（不显示角标）', () => {
    expect(formatDuration(null)).toBe('')
    expect(formatDuration(undefined)).toBe('')
    expect(formatDuration(0)).toBe('')
    expect(formatDuration(-5)).toBe('')
    expect(formatDuration(Number.NaN)).toBe('')
  })

  it('播放量：万 / 亿 与整数', () => {
    expect(formatViewCount(1063081)).toBe('106.3万')
    expect(formatViewCount(123456789)).toBe('1.2亿')
    expect(formatViewCount(55)).toBe('55')
    expect(formatViewCount(0)).toBe('0')
    expect(formatViewCount(null)).toBe('')
  })

  it('链接与序号', () => {
    expect(seasonHref('BV1example001')).toBe('/video/BV1example001')
    expect(formatIndex(1)).toBe('01')
    expect(formatIndex(12)).toBe('12')
  })
})
