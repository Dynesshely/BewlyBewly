/**
 * 视频页「收藏面板」的接口层（第 154 轮）。
 *
 * # 为什么单独写一份而不是 import `views/ListsDrawn/fetcher.ts`
 *
 * 列表页那套 fetcher 直接服务于「收藏页」的整页渲染（分页、失效视频卡片、批量删除…），
 * 视频页只需要「按 aid 查收藏夹勾选状态 + 一次 deal 提交」这一小块。
 * 这边复用它的**HTTP 范式**（同源页面内 fetch + credentials、300ms 串行闸门、
 * 12s 超时、风控码重试、cookie bili_jct 当 csrf、code !== 0 抛错），
 * 但不引入它的类型与页面耦合 —— 两处互不影响，改一边不会碰坏另一边。
 *
 * # 真机实测（2026-11-25，CDP 9333，登录态 mid=1961641805，BV1GJ411x7h7 / aid=80433022）
 *
 *   GET  /x/web-interface/nav
 *        → { code: 0, data: { mid, isLogin: true } }；未登录时 code -101 / isLogin false
 *   GET  /x/v3/fav/folder/created/list-all?up_mid&rid&type=2
 *        → data.list[] = { id, fid, mid, attr, title, fav_state, media_count,
 *                          is_kid_playlist, kid_playlist_desc }，data.season
 *        **带 rid 时 fav_state 是「当前视频是否在该夹里」**：收藏前 0、收藏后 1（实测来回切换）
 *        不带 rid 时 fav_state 恒 0、media_count 仍准确（新建后立即为 0）
 *   POST /x/v3/fav/resource/deal   rid + type=2 + add_media_ids + del_media_ids + csrf
 *        → 一次调用可以**同时**加与删（实测 add=新夹 & del=默认夹 → 两边的 fav_state 同时翻转）
 *        → 成功时 data.success_num 实测为 0（不代表失败，别拿它判断）；rid=0 → -400
 *   POST /x/v3/fav/folder/add      title + privacy=0 + csrf
 *        → data = 新收藏夹对象（含 id / media_count=0）；空标题 → -400；
 *          **标题上限 20 字**：20 字 code 0，21 字 code 11001「名称超过字数限制」
 *   POST /x/v3/fav/folder/del      media_ids + csrf —— 本轮只用于清理测试夹，面板不提供删夹
 *
 * 写操作统一串行（{@link enqueueWrite}）：deal / folder/add 逐条排队，避免连点打出并发写。
 */

const API_ORIGIN = 'https://api.bilibili.com'

/** 单次请求超时（与列表页 fetcher 一致） */
const REQUEST_TIMEOUT = 12_000

/** 两次请求的最小间隔：连发同接口有概率吃风控 */
const REQUEST_MIN_GAP = 300

/** 风控类错误码：读操作等 1.2s 重试一次通常就恢复 */
const RISK_CONTROL_CODES = [-352, -412, -509]

/** 未登录类错误码（-101 账号未登录、-111 csrf 校验失败） */
const LOGIN_REQUIRED_CODES = new Set([-101, -111])

/** 收藏夹名称长度上限（真机实测 20 通过、21 报 11001） */
export const FAV_FOLDER_TITLE_MAX = 20

/** 收藏夹列表接口的 web_location（与原生页面一致） */
const FAV_FOLDER_WEB_LOCATION = '333.1387'

/** 视频资源的 type（普通视频 = 2） */
const RESOURCE_TYPE_VIDEO = 2

/** 接口返回非 0 code 时抛出，调用方按 code 区分登录 / 风控 / 其它 */
export class FavApiError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'FavApiError'
    this.code = code
  }
}

/** 这个错误是不是「需要登录」 */
export function isLoginRequiredError(error: unknown): boolean {
  return error instanceof FavApiError && LOGIN_REQUIRED_CODES.has(error.code)
}

/** 这个错误是不是风控 */
export function isRiskControlError(error: unknown): boolean {
  return error instanceof FavApiError && RISK_CONTROL_CODES.includes(error.code)
}

/** 面板里展示的一句错误文案（不清空、不静默） */
export function describeError(error: unknown): string {
  if (error instanceof FavApiError) {
    if (LOGIN_REQUIRED_CODES.has(error.code))
      return '登录状态已失效，请刷新页面后重新登录'
    if (RISK_CONTROL_CODES.includes(error.code))
      return `请求被风控拦截（${error.code}），请稍后重试`
    return error.message || `接口返回 ${error.code}`
  }
  if (error instanceof Error)
    return error.message
  return String(error)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

/** 串行闸门：保证两次请求之间至少 {@link REQUEST_MIN_GAP} 毫秒 */
let lastRequestAt = 0

async function waitForRequestSlot(): Promise<void> {
  const elapsed = Date.now() - lastRequestAt
  if (elapsed < REQUEST_MIN_GAP)
    await sleep(REQUEST_MIN_GAP - elapsed)
  lastRequestAt = Date.now()
}

/** 写操作串行队列：所有 POST 排队执行，前一条结束才发下一条 */
let writeChain: Promise<unknown> = Promise.resolve()

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task)
  // 队列自身不因失败中断
  writeChain = run.then(() => undefined, () => undefined)
  return run
}

/** csrf 从 cookie `bili_jct` 取（与列表页同一套） */
function csrfToken(): string {
  return document.cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/)?.[1] ?? ''
}

/** 通用响应体 */
interface BiliResponse<T> {
  code?: number
  message?: string
  data?: T
}

/** 发一次请求并解析；HTTP 非 2xx 抛普通 Error */
async function requestJson<T>(url: string, init?: RequestInit): Promise<BiliResponse<T>> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    const response = await fetch(url, {
      credentials: 'include',
      headers: { accept: 'application/json' },
      signal: controller.signal,
      ...init,
    })
    if (!response.ok)
      throw new Error(`HTTP ${response.status}`)
    return await response.json() as BiliResponse<T>
  }
  finally {
    window.clearTimeout(timer)
  }
}

/**
 * GET 一个接口并返回 `data`。
 *
 * 风控 code 等 1.2s 重试一次（只读接口，重试安全）。
 */
async function getJson<T>(path: string, params: Record<string, string | number | undefined | null>): Promise<T> {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '')
      continue
    search.append(key, String(value))
  }
  const query = search.toString()
  const url = `${API_ORIGIN}${path}${query
    ? `?${query}`
    : ''}`

  await waitForRequestSlot()
  let payload = await requestJson<T>(url)
  if (payload.code !== 0 && RISK_CONTROL_CODES.includes(Number(payload.code))) {
    await sleep(1200)
    await waitForRequestSlot()
    payload = await requestJson<T>(url)
  }

  if (payload.code !== 0)
    throw new FavApiError(Number(payload.code) || -1, payload.message || `API code ${payload.code}`)
  if (payload.data === undefined)
    throw new Error('接口没有返回 data')
  return payload.data
}

/**
 * POST 一个表单接口（写操作）并返回 `data`。
 *
 * csrf 取不到就**不发请求**（直接按未登录处理），避免打出一条注定失败的请求；
 * 写操作**不自动重试**（重放可能重复写入）。
 */
async function postForm<T>(
  path: string,
  body: Record<string, string | number | undefined | null>,
): Promise<T> {
  const csrf = csrfToken()
  if (!csrf)
    throw new FavApiError(-101, 'login required')

  const form = new URLSearchParams()
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null)
      continue
    form.append(key, String(value))
  }
  form.set('csrf', csrf)

  await waitForRequestSlot()
  const payload = await requestJson<T>(`${API_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: form.toString(),
  })
  if (payload.code !== 0)
    throw new FavApiError(Number(payload.code) || -1, payload.message || `API code ${payload.code}`)
  return payload.data as T
}

/** 打开面板时查一次当前登录用户（未登录返回 null） */
export async function fetchLoginMid(): Promise<number | null> {
  const data = await getJson<{ mid?: number, isLogin?: boolean }>('/x/web-interface/nav', {})
  const mid = Number(data?.mid ?? 0)
  if (!mid || data?.isLogin === false)
    return null
  return mid
}

/** 收藏夹（真机字段，见文件头） */
export interface FavFolder {
  id: number
  title: string
  /** 当前视频是否在这个夹里（1 = 已收藏） */
  favState: boolean
  mediaCount: number
}

interface FavFolderApiItem {
  id?: number
  title?: string
  fav_state?: number
  media_count?: number
}

/**
 * 拉当前用户的全部收藏夹，并带上「当前视频是否已收藏」的状态。
 *
 * `rid` 传当前视频 aid；不传时 fav_state 恒 0（真机实测）。
 */
export async function fetchFavFolders(mid: number, aid: number): Promise<FavFolder[]> {
  const data = await getJson<{ list?: FavFolderApiItem[] }>('/x/v3/fav/folder/created/list-all', {
    up_mid: mid,
    rid: aid,
    type: RESOURCE_TYPE_VIDEO,
    web_location: FAV_FOLDER_WEB_LOCATION,
  })
  const list = Array.isArray(data?.list)
    ? data.list
    : []
  return list
    .filter(item => Number(item?.id) > 0)
    .map(item => ({
      id: Number(item.id),
      title: String(item.title ?? ''),
      favState: Number(item.fav_state ?? 0) === 1,
      mediaCount: Number(item.media_count ?? 0),
    }))
}

/**
 * 提交一次收藏变更：`add_media_ids` 加、`del_media_ids` 删，可在同一次调用里同时给出。
 *
 * 两个都为空时直接返回（不发无意义的请求）。
 */
export async function dealFavorite(aid: number, addIds: number[], delIds: number[]): Promise<void> {
  if (!addIds.length && !delIds.length)
    return
  await enqueueWrite(async () => {
    await postForm('/x/v3/fav/resource/deal', {
      rid: aid,
      type: RESOURCE_TYPE_VIDEO,
      add_media_ids: addIds.join(','),
      del_media_ids: delIds.join(','),
    })
  })
}

/** 新建收藏夹，返回创建出来的收藏夹（真机：data 就是新夹对象） */
export async function createFavFolder(title: string): Promise<FavFolder> {
  const name = title.trim()
  if (!name)
    throw new FavApiError(-400, '收藏夹名称不能为空')
  if (name.length > FAV_FOLDER_TITLE_MAX)
    throw new FavApiError(11001, `收藏夹名称不能超过 ${FAV_FOLDER_TITLE_MAX} 个字`)

  return enqueueWrite(async () => {
    const data = await postForm<FavFolderApiItem>('/x/v3/fav/folder/add', {
      title: name,
      privacy: 0,
    })
    const id = Number(data?.id ?? 0)
    if (!id)
      throw new Error('新建成功但接口没有返回收藏夹 id')
    return {
      id,
      title: String(data?.title ?? name),
      favState: false,
      mediaCount: Number(data?.media_count ?? 0),
    }
  })
}
