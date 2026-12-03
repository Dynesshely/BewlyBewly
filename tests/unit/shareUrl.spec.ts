import { describe, expect, it } from 'vitest'

import { cleanShareUrl } from '../../src/contentScripts/videoPage/sharePanel/shareUrl'

describe('cleanShareUrl：分享链接去掉追踪信息（第 171 轮）', () => {
  it('清掉 trackid 等追踪参数，只留最简视频链接', () => {
    expect(cleanShareUrl(
      'https://www.bilibili.com/video/BV1KMsP6DE4o/?trackid=web_related_0.router-related-2479604-9shrk.1796271554794.14',
    )).toBe('https://www.bilibili.com/video/BV1KMsP6DE4o/')
  })

  it('多个追踪参数一起清掉', () => {
    expect(cleanShareUrl(
      'https://www.bilibili.com/video/BV1GJ411x7h7?spm_id_from=333.788.videopod.1&vd_source=abc123&share_source=copy_web&share_medium=android&bbid=XYZ&ts=1699999999',
    )).toBe('https://www.bilibili.com/video/BV1GJ411x7h7/')
  })

  it('分P 的 p 是内容而非追踪，p>1 时保留', () => {
    expect(cleanShareUrl(
      'https://www.bilibili.com/video/BV1GJ411x7h7?p=3&vd_source=abc',
    )).toBe('https://www.bilibili.com/video/BV1GJ411x7h7/?p=3')
  })

  it('p=1 是默认值，一并去掉', () => {
    expect(cleanShareUrl('https://www.bilibili.com/video/BV1xx?p=1&spm_id_from=x'))
      .toBe('https://www.bilibili.com/video/BV1xx/')
  })

  it('hash 与结尾多余斜杠都清理', () => {
    expect(cleanShareUrl('https://www.bilibili.com/video/BV1xx/?t=1#reply123'))
      .toBe('https://www.bilibili.com/video/BV1xx/')
  })

  it('番剧链接保留路径与 ep 号', () => {
    expect(cleanShareUrl('https://www.bilibili.com/bangumi/play/ep123456?share_source=copy'))
      .toBe('https://www.bilibili.com/bangumi/play/ep123456/')
  })

  it('相对地址按 B 站补全', () => {
    expect(cleanShareUrl('/video/BV1xx?vd_source=y')).toBe('https://www.bilibili.com/video/BV1xx/')
  })

  it('站外链接原样返回（不能改别人的 URL）', () => {
    const raw = 'https://example.com/watch?v=1&trackid=abc'
    expect(cleanShareUrl(raw)).toBe(raw)
  })

  it('空值与无法解析的输入不抛错', () => {
    expect(cleanShareUrl('')).toBe('')
    expect(cleanShareUrl('   ')).toBe('')
  })

  it('已经是干净链接时保持幂等', () => {
    const clean = 'https://www.bilibili.com/video/BV1xx/'
    expect(cleanShareUrl(clean)).toBe(clean)
    expect(cleanShareUrl(cleanShareUrl(clean))).toBe(clean)
  })
})
