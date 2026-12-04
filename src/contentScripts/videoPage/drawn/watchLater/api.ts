import type {
  WatchLaterData,
  WatchLaterItem,
  WatchLaterResult,
} from './types'

/**
 * 「稍后再看」数据层（第 172 轮）。
 *
 * # 数据源
 *
 * GET https://api.bilibili.com/x/v2/history/toview（credentials: 'include'，需要登录）。
 * 真机（2026-12-04，登录态）返回 code 0、data.count = 8、data.list 按 add_at 倒序；
 * 未登录时 code 非 0（典型 -101），此时 loadWatchLater 返回 ok: false + kind: 'login'，
 * 面板显示「未登录」空态文案，**不隐藏 tab、也不向调用方抛异常**。
 *
 * # 缓存
 *
 * 结果（含失败）缓存 60s：评论区每次切回这个 tab 都会调 ensureWatchLater，
 * 不缓存的话每切一次就发一次请求，既浪费也更容易吃风控。
 * 失败也缓存是为了避免「未登录 / 断网」时反复轰炸接口；用户点刷新（force）会跳过缓存。
 *
 * 缓存里存的是归一化结果；isCurrent 在**每次读取时**按当前地址栏的 bvid 重新标记，
 * 这样 SPA 换视频后即使命中缓存，高亮也不会停留在上一个视频。
 */

/** 稍后再看列表接口 */
const TO_VIEW_API = 'https://api.bilibili.com/x/v2/history/toview'
/** 单条移除 */
const TO_VIEW_DEL_API = 'https://api.bilibili.com/x/v2/history/toview/del'
/** 清空 */
const TO_VIEW_CLEAR_API = 'https://api.bilibili.com/x/v2/history/toview/clear'
/** 单次请求超时（毫秒） */
const REQUEST_TIMEOUT = 12_000
/** 结果缓存有效期（毫秒） */
export const WATCH_LATER_CACHE_TTL = 60_000

interface CacheEntry {
  at: number
  result: WatchLaterResult
}

let cache: CacheEntry | null = null
let inflight: Promise<WatchLaterResult> | null = null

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
 * 真机 pic 是 http://i2.hdslb.com/...（既不是协议相对地址也不是 https），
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

/**
 * 从当前地址栏取 bvid。
 *
 * 第 173 轮：播放列表页（/list/watchlater/?oid=…&bvid=…）路径里没有 BV，
 * 但**查询串带 bvid**；再兜一层「标题链接」。三级都取不到才返回空串
 * （归一化时所有条目的 isCurrent 都是 false，不瞎标）。
 */
export function currentBvidFromLocation(): string {
  if (typeof location === 'undefined')
    return ''

  const fromPath = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1]
  if (fromPath)
    return fromPath

  try {
    const fromQuery = new URL(location.href).searchParams.get('bvid')
    if (fromQuery && /^BV[0-9A-Za-z]+$/.test(fromQuery))
      return fromQuery
  }
  catch {
    // URL 解析失败就走 DOM 兜底
  }

  if (typeof document === 'undefined')
    return ''
  const href = document.querySelector<HTMLAnchorElement>(
    '.video-info-title a[href*="/video/BV"], #viewbox_report a[href*="/video/BV"]',
  )?.getAttribute('href')
  return href?.match(/(BV[0-9A-Za-z]+)/)?.[1] ?? ''
}

/**
 * 按当前视频重新标记 isCurrent（不改变其它字段）。
 *
 * 缓存命中、SPA 换视频、以及 load 之后都走这里，保证「高亮哪一条」永远由地址栏决定。
 */
export function markCurrentWatchLater(
  data: WatchLaterData,
  currentBvid: string = currentBvidFromLocation(),
): WatchLaterData {
  return {
    ...data,
    items: data.items.map(item => ({
      ...item,
      isCurrent: Boolean(currentBvid) && item.bvid === currentBvid,
    })),
  }
}

/**
 * 接口原始响应 → 组件可直接消费的形状。
 *
 * 永远返回 { total, items }（不抛异常、不返回 null）：
 * 结构不对时退化成空列表，由 loadWatchLater 用 code 判断失败原因；
 * 没有 bvid 的条目既不能跳转也不能标当前视频，直接丢弃，不渲染死链接。
 *
 * 不传 currentBvid 时从地址栏推导（单测可显式传入，避免依赖 location）。
 */
export function normalizeWatchLater(
  payload: unknown,
  currentBvid: string = currentBvidFromLocation(),
): WatchLaterData {
  const root = payload as any
  const data = root?.data ?? root
  const rawList: any[] = Array.isArray(data?.list)
    ? data.list
    : []
  const items: WatchLaterItem[] = []
  for (const raw of rawList) {
    const bvid = str(raw?.bvid)
    if (!bvid)
      continue
    const aid = num(raw?.aid) ?? 0
    items.push({
      aid,
      bvid,
      title: str(raw?.title) || bvid,
      cover: upgradeHttps(str(raw?.pic)),
      duration: num(raw?.duration),
      progress: num(raw?.progress) ?? 0,
      owner: str(raw?.owner?.name),
      views: num(raw?.stat?.view),
      addedAt: num(raw?.add_at),
      isCurrent: Boolean(currentBvid) && bvid === currentBvid,
    })
  }
  return {
    total: num(data?.count) ?? items.length,
    items,
  }
}

/** 把「为什么有 / 没有列表」写进 <html data-bewly-watchlater>（content script 的 console 用户看不到） */
function mark(reason: string): void {
  if (typeof document !== 'undefined')
    document.documentElement.dataset.bewlyWatchLater = reason
}

/** 浏览器 cookie 里的 CSRF token（写接口都要带它） */
export function readCsrfToken(): string {
  if (typeof document === 'undefined')
    return ''
  return document.cookie.match(/(?:^|;\s*)bili_jct=([^;]*)/)?.[1] ?? ''
}

/**
 * 缓存命中时的返回值：重新按当前 bvid 标记 isCurrent。
 *
 * 失败结果原样返回（没有 items 可标记）。
 */
function fromCache(result: WatchLaterResult): WatchLaterResult {
  return result.ok
    ? {
        ok: true,
        data: markCurrentWatchLater(result.data),
      }
    : result
}

/**
 * 拉取稍后再看列表（带超时 / 并发去重 / 60s 缓存）。
 *
 * options.force = true 时跳过缓存（面板「刷新」按钮）。
 * 返回成功 { ok: true, data } / 失败 { ok: false, kind, reason }，**不抛异常**。
 */
export async function loadWatchLater(options: { force?: boolean } = {}): Promise<WatchLaterResult> {
  const now = Date.now()
  if (!options.force && cache && now - cache.at < WATCH_LATER_CACHE_TTL)
    return fromCache(cache.result)
  if (inflight)
    return inflight

  const task = (async (): Promise<WatchLaterResult> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
    try {
      const response = await fetch(TO_VIEW_API, {
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
        headers: { accept: 'application/json' },
      })
      if (!response.ok) {
        mark(`error(http=${response.status})`)
        return { ok: false, kind: 'http', reason: `HTTP ${response.status}` }
      }
      const payload: any = await response.json()
      const code = num(payload?.code) ?? -1
      const message = str(payload?.message) || `code ${code}`
      if (code !== 0) {
        // 未登录（-101 / -400 / -403）单独归类，面板据此显示登录空态
        const kind = code === -101 || code === -400 || code === -403
          ? 'login'
          : 'api'
        mark(`error(code=${code})`)
        return {
          ok: false,
          kind,
          reason: message,
          code,
        }
      }
      const data = normalizeWatchLater(payload)
      mark(`ok(total=${data.total},items=${data.items.length})`)
      return { ok: true, data }
    }
    catch (error) {
      // 超时 / 断网 / 解析失败：一律收敛成失败结果，页面保持原样
      const aborted = (error as { name?: string })?.name === 'AbortError'
      mark(aborted ? 'error(timeout)' : 'error(fetch)')
      return {
        ok: false,
        kind: 'network',
        reason: aborted
          ? 'timeout'
          : (error as Error)?.message ?? 'network error',
      }
    }
    finally {
      clearTimeout(timer)
    }
  })()

  inflight = task
  try {
    const result = await task
    // 失败也缓存：未登录 / 断网时不要每次切 tab 都重试；刷新按钮 force 可绕过
    cache = {
      at: Date.now(),
      result,
    }
    return result
  }
  finally {
    if (inflight === task)
      inflight = null
  }
}

/** 写接口的通用 POST（表单体） */
async function postForm(url: string, body: Record<string, string>): Promise<{ ok: boolean, reason?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(body).toString(),
    })
    if (!response.ok)
      return { ok: false, reason: `HTTP ${response.status}` }
    const payload: any = await response.json()
    if (payload?.code !== 0)
      return { ok: false, reason: str(payload?.message) || `code ${num(payload?.code) ?? '?'}` }
    return { ok: true }
  }
  catch (error) {
    return { ok: false, reason: (error as Error)?.message ?? 'network error' }
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * 从稍后再看移除一个视频（POST /x/v2/history/toview/del，带 aid + csrf）。
 *
 * 真机（2026-12-04）：不存在的 aid 也返回 { code: 0, message: "OK" }（幂等），
 * 缺 csrf 返回 { code: -111, message: "CSRF 校验失败" }。
 * 这里成功与否都只返回结果对象，删除失败由组件回滚乐观更新并 toast。
 */
export async function deleteWatchLater(aid: number): Promise<{ ok: boolean, reason?: string }> {
  if (!Number.isFinite(aid) || aid <= 0)
    return { ok: false, reason: 'invalid aid' }
  const csrf = readCsrfToken()
  if (!csrf)
    return { ok: false, reason: 'no csrf' }
  return postForm(TO_VIEW_DEL_API, {
    aid: String(aid),
    csrf,
    viewed: 'false',
  })
}

/**
 * 清空稍后再看（POST /x/v2/history/toview/clear，带 csrf）。
 *
 * ⚠️ 这是破坏性操作：面板里的「清空」有二次确认，验证流程不真调它（避免清掉用户数据）。
 */
export async function clearAllWatchLater(): Promise<{ ok: boolean, reason?: string }> {
  const csrf = readCsrfToken()
  if (!csrf)
    return { ok: false, reason: 'no csrf' }
  return postForm(TO_VIEW_CLEAR_API, { csrf })
}

/** 缓存里移除一条（乐观更新成功后调用，避免切走再切回又看到它） */
export function removeFromWatchLaterCache(aid: number): void {
  if (!cache?.result.ok)
    return
  const data = cache.result.data
  const items = data.items.filter(item => item.aid !== aid)
  if (items.length === data.items.length)
    return
  cache = {
    at: cache.at,
    result: {
      ok: true,
      data: {
        total: Math.max(0, data.total - 1),
        items,
      },
    },
  }
}

/** 缓存清空（清空成功后调用） */
export function clearWatchLaterCache(): void {
  if (cache?.result.ok) {
    cache = {
      at: cache.at,
      result: {
        ok: true,
        data: { total: 0, items: [] },
      },
    }
  }
}

/** 丢弃整个缓存（刷新 / 调试 / 单测用） */
export function invalidateWatchLaterCache(): void {
  cache = null
}
