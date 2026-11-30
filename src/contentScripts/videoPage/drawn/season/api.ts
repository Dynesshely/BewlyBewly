import type { SeasonData, SeasonEpisode, SeasonSection } from './types'

/**
 * 「合集」（ugc_season）数据获取与归一化（第 170 轮）。
 *
 * # 数据源
 *
 * 1. **page-world 桥 bewly-video-data**：核对过 src/inject/index.js 的 collectBewlyVideoData()，
 *    payload 里只有 bvid / aid / cid / title / stat / owner / pages / tags，
 *    **没有 ugc_season**（桥也不在本轮写作用域内），因此这里不试图从桥取；
 * 2. **GET /x/web-interface/view?bvid=<bvid>**：真机（2026-11-30，BV1Vt4x6PENC，登录态）
 *    返回 code 0，data.ugc_season 即合集；不属于任何合集的视频该字段**不存在**，
 *    所以「没有合集」与「接口失败」在归一化层都被收敛成 null → tab 不出现。
 *
 * # 缓存
 *
 * 按 bvid 键控（同一视频只请求一次；SPA 切视频后是新 bvid，自然换一份）。
 * 确认没有合集的 bvid 也缓存成 null：tab 本来就不出现、没有重试入口，
 * 不缓存的话每次挂载都会重发请求，反而更容易吃风控。
 */

/** 旧版视频信息接口（不需要 wbi 签名，与 comments/fetcher.ts 保持同一口径） */
const VIEW_API = 'https://api.bilibili.com/x/web-interface/view'
/** 单次请求超时（毫秒） */
const REQUEST_TIMEOUT = 12_000

/** 归一化结果缓存：null 表示「确认没有合集 / 取不到」 */
const cache = new Map<string, SeasonData | null>()
/** 进行中的请求（并发去重：同 bvid 只发一次） */
const inflight = new Map<string, Promise<SeasonData | null>>()

function str(value: unknown): string {
  return typeof value === 'string'
    ? value
    : ''
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : null
}

/**
 * 封面强制 https。
 *
 * 真机 arc.pic 是 http://i0.hdslb.com/...（既不是协议相对地址也不是 https），
 * 在 https 的 B 站页面里直接引用会被浏览器按混合内容拦掉 —— 必须升级。
 */
export function upgradeHttps(url: string): string {
  if (!url)
    return ''
  if (url.startsWith('//'))
    return `https:${url}`
  if (url.startsWith('http://'))
    return `https://${url.slice('http://'.length)}`
  return url
}

/** 把「为什么有 / 没有合集」写进 <html data-bewly-season>（content script 的 console 用户看不到） */
function mark(reason: string): void {
  document.documentElement.dataset.bewlySeason = reason
}

function normalizeEpisode(raw: any, currentBvid: string): SeasonEpisode | null {
  const bvid = str(raw?.bvid)
  // 没有 bvid 的条目既不能跳转也不能判定当前视频：直接丢弃，不渲染死链接
  if (!bvid)
    return null
  const arc = raw?.arc ?? {}
  const stat = arc?.stat ?? {}
  return {
    bvid,
    title: str(raw?.title) || str(arc?.title) || bvid,
    cover: upgradeHttps(str(arc?.pic)),
    duration: num(arc?.duration) ?? num(raw?.duration),
    view: num(stat?.view),
    isCurrent: bvid === currentBvid,
  }
}

/** 接口原始响应 → 组件可直接消费的形状；没有合集 / 结构不完整 → null */
export function normalizeSeason(bvid: string, raw: any): SeasonData | null {
  const data = raw?.data ?? raw
  const season = data?.ugc_season
  if (!season || typeof season !== 'object')
    return null

  const rawSections: any[] = Array.isArray(season.sections)
    ? season.sections
    : []
  const sections: SeasonSection[] = []
  for (const rawSection of rawSections) {
    const episodes: SeasonEpisode[] = (Array.isArray(rawSection?.episodes)
      ? rawSection.episodes
      : [])
      .map((episode: any) => normalizeEpisode(episode, bvid))
      .filter((episode: SeasonEpisode | null): episode is SeasonEpisode => Boolean(episode))
    // 整个分区都不可用（比如全被删除 / 仅 UP 可见）：不渲染空分区
    if (!episodes.length)
      continue
    sections.push({
      title: str(rawSection?.title),
      episodes,
    })
  }
  // 一个可用条目都没有 = 没有合集（tab 不出现，而不是空面板）
  if (!sections.length)
    return null

  const total = sections.reduce((sum, section) => sum + section.episodes.length, 0)
  return {
    id: num(season.id) ?? 0,
    title: str(season.title),
    cover: upgradeHttps(str(season.cover)),
    sections,
    total,
    currentBvid: bvid,
    firstBvid: sections[0].episodes[0]?.bvid ?? '',
  }
}

/**
 * 从当前地址栏取 bvid。
 *
 * CommentList 只拿到 aid（挂载层 commentDrawn.ts 不在本轮写作用域内，不能加 prop），
 * 而合集是按 bvid 组织的：这里用与挂载层完全相同的正则从 pathname 取，
 * 保证「面板里的当前条目判定」和「挂载层认为的当前视频」不会漂移。
 */
export function currentBvidFromLocation(): string {
  if (typeof location === 'undefined')
    return ''
  return location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1] ?? ''
}

/**
 * 取某个视频所属合集。
 *
 * 返回 null = 没有合集 / 接口失败（**两者在 UI 上等价：tab 不出现**）。
 */
export async function loadSeason(bvid: string): Promise<SeasonData | null> {
  if (!bvid)
    return null
  if (cache.has(bvid))
    return cache.get(bvid) ?? null
  const running = inflight.get(bvid)
  if (running)
    return running

  const task = (async (): Promise<SeasonData | null> => {
    try {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
      try {
        const response = await fetch(`${VIEW_API}?bvid=${encodeURIComponent(bvid)}`, {
          credentials: 'include',
          signal: controller.signal,
          headers: { accept: 'application/json' },
        })
        if (!response.ok) {
          mark(`error(http=${response.status})`)
          cache.set(bvid, null)
          return null
        }
        const payload: any = await response.json()
        if (payload?.code !== 0) {
          mark(`error(code=${payload?.code})`)
          cache.set(bvid, null)
          return null
        }
        const data = normalizeSeason(bvid, payload)
        cache.set(bvid, data)
        mark(data
          ? `ok(total=${data.total},sections=${data.sections.length})`
          : 'none')
        return data
      }
      finally {
        window.clearTimeout(timer)
      }
    }
    catch {
      // 超时 / 断网 / 解析失败：一律当作「没有合集」，页面保持原样
      mark('error(fetch)')
      cache.set(bvid, null)
      return null
    }
    finally {
      inflight.delete(bvid)
    }
  })()

  inflight.set(bvid, task)
  return task
}
