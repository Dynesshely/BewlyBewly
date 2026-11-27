/**
 * 视频播放页（自绘）评论区数据获取（第 110 轮）。
 *
 * # 真机结论（2026-11-19，CDP 9333 页面上下文，登录态 mid=1961641805，BV1GJ411x7h7 / aid=80433022）
 *
 * | 项 | 实测 |
 * |---|---|
 * | `GET /x/v2/reply?type=1&oid=<aid>&pn=1&ps=20&sort=2` | ✅ code 0、20 条、`data.page.count = 241443` |
 * | `sort` 取值 | `2` = 按热度（默认）、`0` = 按时间、`1` 与 2 结果相同；其它值不保证 |
 * | `ps` 上限 | **20**。ps=10/20 正常；**ps=21 起返回 -400 "ps out of bounds"**（不是 50，别照抄新版接口） |
 * | `pn` 翻页 | 有效：pn=1 first=3760801399，pn=2 first=143475134160，两页无重叠；**pn ≥ 500 返回 -400 "max offset exceeded"**（深翻页到此为止） |
 * | `data.top` | 本视频为空对象（无置顶）；`data.top_replies` 空数组。实现按两个字段兼容 |
 * | `data.replies[]` | `member.avatar` 才是头像（`member.face` 不下发）、`member.level_info.current_level` 是等级、`member.vip.vipStatus`=1 是大会员 |
 * | `up_action` | `{ like: boolean, reply: boolean }` —— UP 主是否点赞 / 回复过这条评论 |
 * | `content.message` | **保留 \\n 换行**（首条「坏消息：被骗了\\n好消息：真好听」），组件必须 pre-wrap |
 * | `content.emote` | `{ "[doge]": { url } }`；`content.pictures[].img_src` 是图片评论 |
 * | `reply_control` | `time_desc`（「2180天前发布」）、`sub_reply_entry_text`（「共2301条回复」）、`location`（IP 属地） |
 * | `replies[]` 预览 | 主评论里**直接带 2-3 条**楼中楼，无需额外请求；字段与主评论相同 |
 * | `GET /x/v2/reply/reply?root=<主评论rpid>&pn=1&ps=20` | ✅ code 0；`data.page.count` = 该楼总回复数；**root 必须是真实 rpid**（root=1 → code 12006） |
 * | 楼中楼 `ps` | 20/30/50 都返回 20 条（服务端固定 20），故本模块统一 ps=20 |
 * | 楼中楼 `pn` | 有效：pn=116 返回 2 条（共 2301 条 → 116 页），`page.count` 固定 |
 * | 新版 `/x/v2/reply/wbi/main` | 页面上下文**不带签名返回 -403**，必须走 `wbiGet`；本轮不用它（旧版 pn 分页已足够且无需签名） |
 *
 * # 为什么不用 wbi
 *
 * 旧版 `/x/v2/reply` 与 `/x/v2/reply/reply` 在**登录态 + 页面上下文**下不带签名也能通，
 * 少一层 nav 请求、少一次 md5 计算；新版 wbi/main 需要签名且 cursor 翻页更绕，本轮不引入。
 *
 * # 风控
 *
 * 同一接口连发会 -352。这里做两件事：
 *   1. 全局最小请求间隔（{@link REQUEST_MIN_GAP}，900ms），串行闸门；
 *   2. 遇到 -352 / -412 / -799 时按指数退避重试（最多 {@link MAX_RETRY} 次）。
 */
import type { CommentItem, CommentPage, CommentSort, FetchCommentsOptions, ReplyPage, VideoBrief } from './types'
import { dedupeById, normalizeComment } from './utils'

const API_ORIGIN = 'https://api.bilibili.com'

/** 主评论接口（旧版，pn 分页，登录态无需签名） */
const REPLY_API = `${API_ORIGIN}/x/v2/reply`
/** 楼中楼接口 */
const REPLY_SUB_API = `${API_ORIGIN}/x/v2/reply/reply`
/** 视频信息（拿 aid / owner / 评论总数）：不需要签名也能通，摸不到时再退回页面桥数据 */
const VIEW_API = `${API_ORIGIN}/x/web-interface/view`

/**
 * 两次请求之间的最小间隔（毫秒）。
 *
 * 真机连发 `/x/v2/reply` 间隔 < 1s 会吃 -352；900ms 是「翻页 / 切排序时用户感知不到卡顿」
 * 与「不触发风控」之间的折中（与任务要求一致）。
 */
const REQUEST_MIN_GAP = 900

/** 风控类 code：遇到就退避重试 */
const RETRY_CODES = new Set([-352, -412, -799])
/** 最多重试次数（不含首次） */
const MAX_RETRY = 2
/** 重试退避基数（毫秒），第 n 次重试等 n * RETRY_BASE */
const RETRY_BASE = 1200
/** 单次请求超时（毫秒） */
const REQUEST_TIMEOUT = 12_000

/** 评论最大字数（B 站限制；超长会被接口拒） */
export const MAX_COMMENT_LENGTH = 1000

/** 接口失败：带 code 与可读 message，页面据此显示错误态 */
export class CommentApiError extends Error {
  readonly code: number
  constructor(message: string, code = -1) {
    super(message)
    this.name = 'CommentApiError'
    this.code = code
  }
}

let lastRequestAt = 0

/**
 * 当前视频的 UP 主 mid（归一化时用来打「UP 主」标记）。
 *
 * 放进模块级：主评论与楼中楼走同一个判定，保证两层徽章一致；
 * 由挂载层（commentDrawn.ts）在拿到视频信息后写入。
 */
let ownerMidCache = ''

/** 设置当前视频的 UP 主 mid（挂载层在拿到视频信息后调用；空串表示未知） */
export function setCommentOwnerMid(mid: string): void {
  ownerMidCache = mid
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

/** 等够最小间隔再放行（串行闸门：并发调用会排队） */
let gate: Promise<void> = Promise.resolve()
function waitForSlot(): Promise<void> {
  gate = gate.then(async () => {
    const elapsed = Date.now() - lastRequestAt
    if (elapsed < REQUEST_MIN_GAP)
      await sleep(REQUEST_MIN_GAP - elapsed)
    lastRequestAt = Date.now()
  })
  return gate
}

function withQuery(base: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '')
      continue
    search.set(key, String(value))
  }
  return `${base}?${search.toString()}`
}

interface RawPayload<T> {
  code: number
  message?: string
  data?: T
}

/**
 * 发一次 GET 并**原样返回 payload**（不在这里判 code）：
 * 分类讨论（重试 / 无更多）交给调用方。
 */
async function requestRaw<T>(url: string): Promise<RawPayload<T>> {
  await waitForSlot()
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    const response = await fetch(url, {
      credentials: 'include',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    })
    if (!response.ok)
      throw new CommentApiError(`HTTP ${response.status}`, response.status)
    const text = await response.text()
    try {
      return JSON.parse(text) as RawPayload<T>
    }
    catch {
      throw new CommentApiError('接口返回的不是合法 JSON')
    }
  }
  catch (error) {
    if (error instanceof CommentApiError)
      throw error
    if ((error as Error)?.name === 'AbortError')
      throw new CommentApiError('请求超时，请稍后重试')
    // 浏览器原文是英文（TypeError: Failed to fetch），不往 UI 透传
    throw new CommentApiError('网络请求失败，请稍后重试')
  }
  finally {
    window.clearTimeout(timer)
  }
}

/** 带风控重试的请求：一次成功即返回；风控 code 退避重试，其它 code 直接抛 */
async function requestJson<T>(url: string): Promise<T> {
  let attempt = 0
  for (;;) {
    const payload = await requestRaw<T>(url)
    if (payload.code === 0)
      return (payload.data ?? null) as T
    if (RETRY_CODES.has(payload.code) && attempt < MAX_RETRY) {
      attempt += 1
      await sleep(RETRY_BASE * attempt)
      continue
    }
    throw new CommentApiError(payload.message || `接口返回 code ${payload.code}`, payload.code)
  }
}

/** 排序 → 接口 sort 参数（真机：2 热度 / 0 时间） */
export function sortToParam(sort: CommentSort): number {
  return sort === 'latest'
    ? 0
    : 2
}

interface RawReplyPage {
  replies?: Record<string, any>[] | null
  top?: Record<string, any> | Record<string, any>[] | null
  top_replies?: Record<string, any>[] | null
  page?: { count?: number, num?: number, size?: number } | null
}

/**
 * 拉一页主评论。
 *
 * 置顶处理：`data.top` 可能是单条对象、也可能是数组（不同视频返回不同）；
 * `data.top_replies` 是数组。依次兼容，置顶条目排在列表最前、按 rpid 去重。
 */
export async function fetchComments(aid: number, options: FetchCommentsOptions): Promise<CommentPage> {
  const { sort, page } = options
  const ps = options.ps ?? 20
  if (!aid)
    throw new CommentApiError('缺少 aid，无法请求评论')

  const url = withQuery(REPLY_API, {
    type: 1,
    oid: aid,
    pn: page,
    ps,
    sort: sortToParam(sort),
  })
  const data = await requestJson<RawReplyPage>(url)

  const rawList: Record<string, any>[] = Array.isArray(data?.replies)
    ? data.replies
    : []

  const topRaw: Record<string, any>[] = []
  if (Array.isArray(data?.top))
    topRaw.push(...data.top.filter(Boolean))
  else if (data?.top && typeof data.top === 'object' && (data.top as Record<string, any>).rpid)
    topRaw.push(data.top as Record<string, any>)
  if (Array.isArray(data?.top_replies))
    topRaw.push(...data.top_replies.filter(Boolean))

  // 置顶只跟着第 1 页走：后续页接口不再下发，避免翻页时把置顶重复插到列表中间
  const head = page === 1
    ? topRaw
    : []
  const items: CommentItem[] = dedupeById(
    [
      ...head,
      ...rawList,
    ].map(raw => normalizeComment(raw, ownerMidCache)),
  )

  const total = typeof data?.page?.count === 'number'
    ? data.page.count
    : null

  // 真机的 page.count 是精确总数；hasMore 只用「本页拿满 + 未超过总数」判断
  const hasMore = rawList.length >= ps && (total === null || page * ps < total)

  return { items, total, hasMore, page }
}

/** 一页楼中楼 */
export async function fetchReplies(aid: number, rootRpid: string, page = 1, ps = 20): Promise<ReplyPage> {
  if (!aid || !rootRpid)
    throw new CommentApiError('缺少 oid / root，无法请求楼中楼')

  const url = withQuery(REPLY_SUB_API, {
    type: 1,
    oid: aid,
    root: rootRpid,
    pn: page,
    ps,
  })
  const data = await requestJson<RawReplyPage>(url)
  const rawList: Record<string, any>[] = Array.isArray(data?.replies)
    ? data.replies
    : []
  const items = dedupeById(rawList.map(raw => normalizeComment(raw, ownerMidCache)))
  const total = typeof data?.page?.count === 'number'
    ? data.page.count
    : null
  const hasMore = rawList.length >= ps && (total === null || page * ps < total)

  return { items, hasMore, page, total }
}

/** 视频基础信息缓存（同一视频不重复请求） */
const briefCache = new Map<string, VideoBrief>()
/** 进行中的视频信息请求（并发去重） */
const briefInflight = new Map<string, Promise<VideoBrief | null>>()

interface RawViewData {
  aid?: number
  bvid?: string
  owner?: { mid?: number } | null
  stat?: { reply?: number } | null
}

/**
 * 取视频基础信息（aid / UP 主 mid / 评论总数）。
 *
 * 优先级：
 *   1. 页面桥数据（`bewly-video-data` 事件里已经有 aid / bvid / owner.mid，零请求）；
 *   2. `/x/web-interface/view?bvid=`（旧接口，不需要 wbi 签名）；
 *   3. URL 里的 bvid + aid 拿不到 → 返回 null（**调用方必须据此放弃自绘接管**）。
 *
 * 为什么不用 `videoPage/drawn/meta.ts` 的 `fetchVideoMeta`：那个走 wbi 且只按 bvid 缓存，
 * 这里需要的是「能拿到 aid 就够」，走轻量旧接口可以少一次 nav + md5，失败率更低。
 */
export async function fetchVideoBrief(bvid: string): Promise<VideoBrief | null> {
  if (!bvid)
    return null
  const hit = briefCache.get(bvid)
  if (hit)
    return hit
  const running = briefInflight.get(bvid)
  if (running)
    return running

  const task = (async (): Promise<VideoBrief | null> => {
    try {
      const data = await requestJson<RawViewData>(withQuery(VIEW_API, { bvid }))
      const aid = typeof data?.aid === 'number'
        ? data.aid
        : 0
      if (!aid)
        return null
      const brief: VideoBrief = {
        aid,
        bvid: typeof data?.bvid === 'string' && data.bvid
          ? data.bvid
          : bvid,
        ownerMid: data?.owner?.mid
          ? String(data.owner.mid)
          : '',
        replyCount: typeof data?.stat?.reply === 'number'
          ? data.stat.reply
          : null,
      }
      briefCache.set(bvid, brief)
      return brief
    }
    catch {
      return null
    }
    finally {
      briefInflight.delete(bvid)
    }
  })()

  briefInflight.set(bvid, task)
  return task
}

/** 从页面桥事件里读到的视频信息（`videoPage/index.ts` 的数据桥） */
export interface BridgeVideoData {
  bvid?: string
  aid?: number
  isLogin?: boolean
  owner?: { mid?: string | number }
}

/** 把桥数据归一化成 VideoBrief（缺 aid 时返回 null，让调用方走接口） */
export function briefFromBridge(data: BridgeVideoData | null | undefined): VideoBrief | null {
  if (!data)
    return null
  const aid = typeof data.aid === 'number' && data.aid > 0
    ? data.aid
    : 0
  if (!aid)
    return null
  return {
    aid,
    bvid: data.bvid ?? '',
    ownerMid: data.owner?.mid !== undefined
      ? String(data.owner.mid)
      : '',
    replyCount: null,
  }
}

// ============================ 发评论 ============================

/** 读 cookie（content script 与页面同源，非 httpOnly 的 bili_jct / DedeUserID 可读） */
function readCookie(name: string): string {
  return document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1] ?? ''
}

/** 当前登录用户（发评论后本地插入用） */
export interface SelfProfile {
  mid: string
  uname: string
  face: string
  level: number
}

let selfProfileCache: SelfProfile | null = null
let selfRequested = false

/** 取当前登录用户；未登录返回 null（调用方据此显示「登录后可评论」） */
export async function fetchSelfProfile(): Promise<SelfProfile | null> {
  if (selfProfileCache)
    return selfProfileCache
  if (selfRequested)
    return null
  selfRequested = true
  try {
    const data = await requestJson<{
      isLogin?: boolean
      mid?: number
      uname?: string
      face?: string
      level_info?: { current_level?: number }
    }>(withQuery(`${API_ORIGIN}/x/web-interface/nav`, {}))
    if (!data?.isLogin)
      return null
    const mid = data.mid
      ? String(data.mid)
      : readCookie('DedeUserID')
    if (!mid)
      return null
    selfProfileCache = {
      mid,
      uname: data.uname ?? '',
      face: data.face ?? '',
      level: data.level_info?.current_level ?? 0,
    }
    return selfProfileCache
  }
  catch {
    return null
  }
}

/**
 * 楼中楼的定位：`root` 是整楼的根（主评论 rpid），`parent` 是直接回复的那条。
 *
 * 语义（真机 2026-11-27 实测复核，见下方 {@link addComment} 的表）：
 *   - 回复主评论自己：`root = parent = 主评论 rpid`；
 *   - 回复楼中楼里的某条：`root = 主评论 rpid`、`parent = 被回复那条的 rpid`。
 */
export interface CommentTarget {
  root: string
  parent: string
}

/** `/x/v2/reply/add` 的失败文案（按 code 分类，其余透传接口 message） */
export function addCommentErrorTip(code: number, message?: string): string {
  if (code === -101)
    return '请先登录后再发评论'
  if (code === -111)
    return '登录状态异常，请刷新页面后重试'
  if (code === -352)
    return '操作太频繁，请稍后再试'
  if (code === 12002)
    return '该视频已关闭评论区'
  if (code === 12061)
    return '这条评论已被删除'
  return message
    ? `发表失败：${message}`
    : `发表失败（code ${code}）`
}

/** 发表结果：成功时带上服务端回传的完整评论（已归一化），供列表本地插入 */
export interface AddCommentResult {
  ok: boolean
  /** 新评论 rpid（字符串）；接口没给时为空串 */
  rpid: string
  /** 失败文案（成功时是原文，调用方不用它） */
  message: string
  /** 服务端回传的 `data.reply` 归一化后的条目；拿不到时为 null */
  item: CommentItem | null
}

/**
 * 发表评论 / 楼中楼回复（`POST /x/v2/reply/add`）。
 *
 * # 真机实测（2026-11-27，CDP 9333，登录态 mid=1961641805，BV1GJ411x7h7 / aid=80433022）
 *
 * | 场景 | 结果 |
 * |---|---|
 * | 回复主评论（`root = parent = 3760801399`） | `code 0`；`data.reply.root = data.reply.parent = 3760801399`，rpid 325303050160 |
 * | 回复楼中楼某条（`root = 3760801399`、`parent = 4012538137`） | `code 0`；`data.reply.root = 3760801399`、`data.reply.parent = 4012538137`（**parent 就是被回复那条**） |
 * | 回复楼中楼某条时的正文 | 服务端**自动加前缀**「回复 @对方 :」，`data.reply.content.message` 里带；本地插入必须用回传正文，不要用输入框原文 |
 * | 假 csrf | `code -111`「CSRF 校验失败」 |
 * | 不带 cookie（含 csrf） | `code -101`「账号未登录」 |
 * | 成功后 `data` | `{ rpid, rpid_str, root, parent, success_toast, reply: <完整评论对象> }` —— `reply` 可直接走 `normalizeComment` |
 *
 * 请求体：`oid=<aid>&type=1&message=<text>&csrf=<bili_jct>`，楼中楼再带 `root` / `parent`
 * （与旧实现 `videoPage/commentList.ts` 第 541~570 行一致）。
 */
export async function addComment(aid: number, message: string, target?: CommentTarget): Promise<AddCommentResult> {
  const text = message.trim()
  if (!text) {
    return {
      ok: false,
      rpid: '',
      message: '',
      item: null,
    }
  }
  if (text.length > MAX_COMMENT_LENGTH) {
    return {
      ok: false,
      rpid: '',
      message: `评论不能超过 ${MAX_COMMENT_LENGTH} 字`,
      item: null,
    }
  }
  const csrf = readCookie('bili_jct')
  if (!csrf) {
    return {
      ok: false,
      rpid: '',
      message: '请先登录后再发评论',
      item: null,
    }
  }

  await waitForSlot()
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    const params: Record<string, string> = {
      oid: String(aid),
      type: '1',
      message: text,
      csrf,
    }
    // 楼中楼：两个字段必须**同时**带上，只给 root 会被服务端当成主评论（实测）
    if (target?.root && target?.parent) {
      params.root = String(target.root)
      params.parent = String(target.parent)
    }
    const response = await fetch(`${API_ORIGIN}/x/v2/reply/add`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
      signal: controller.signal,
    })
    const payload = await response.json() as {
      code?: number
      message?: string
      data?: { rpid?: number | string, reply?: Record<string, any> | null }
    }
    const code = typeof payload?.code === 'number'
      ? payload.code
      : -1
    if (code !== 0) {
      return {
        ok: false,
        rpid: '',
        message: addCommentErrorTip(code, payload?.message),
        item: null,
      }
    }
    const rpid = payload.data?.rpid !== undefined
      ? String(payload.data.rpid)
      : ''
    // 服务端回传的完整评论：字段与列表接口一致，直接归一化后本地插入（含「回复 @x :」前缀）
    const rawReply = payload.data?.reply && typeof payload.data.reply === 'object'
      ? payload.data.reply
      : null
    const item = rawReply
      ? normalizeComment(rawReply, ownerMidCache)
      : null
    return {
      ok: true,
      rpid: item?.rpid || rpid,
      message: text,
      item: item?.rpid ? item : null,
    }
  }
  catch (error) {
    return {
      ok: false,
      rpid: '',
      message: (error as Error)?.message || '发表失败',
      item: null,
    }
  }
  finally {
    window.clearTimeout(timer)
  }
}

// ============================ 点赞（第 163 轮） ============================

/**
 * 点赞 / 取消点赞（`POST /x/v2/reply/action`）。
 *
 * # 真机实测（2026-11-27，CDP 9333，登录态 mid=1961641805，BV1GJ411x7h7 / aid=80433022）
 *
 * | 场景 | 结果 |
 * |---|---|
 * | 未赞 → `action=1`（带真实 csrf） | `code 0`，`data: { suc_pic: '', suc_toast: '', is_folded_reply: false }`；接口回读 `like +1`、`action: 1` |
 * | 已赞 → `action=0` | `code 0`；接口回读 `action: 0`（实测 `like` 回读到 +1，服务端计数异步，不能拿它校验） |
 * | 未赞 → `action=0`（幂等） | `code 0`，状态不变 |
 * | 已赞 → 再 `action=1`（幂等） | `code 0`，状态不变（**不重复计数**） |
 * | 缺 csrf / 假 csrf | `code -111`「CSRF 校验失败」 |
 * | 不带 cookie | `code -101`「账号未登录」 |
 * | 不存在的 rpid（带真实 csrf） | `code 0`（服务端不报错，谨慎：不要把 rpid 当校验手段） |
 *
 * 请求体：`oid=<aid>&type=1&rpid=<rpid>&action=1|0&csrf=<cookie bili_jct>`（与旧实现
 * `videoPage/commentList.ts` 第 509~539 行一致）。
 *
 * # 为什么不走 `waitForSlot` 闸门
 *
 * 900ms 的串行闸门是给「列表翻页」防 -352 的；点赞是用户主动点击、天然有间隔，
 * 再排 900ms 会让「点一下要等一秒」非常明显，也会让失败回滚慢半拍。
 * 这里只保留超时控制，风控交给失败文案（-352 → 提示稍后再试）。
 */
export interface LikeActionResult {
  ok: boolean
  /** 失败时的可读文案（已按 code 分类） */
  message: string
  /** 接口原始 code：成功 0；网络 / 解析失败为 -1 */
  code: number
}

/** 是否已有登录态（content script 与页面同源，非 httpOnly 的 DedeUserID 可读） */
export function isCommentLoggedIn(): boolean {
  return Boolean(readCookie('DedeUserID'))
}

/** 点赞失败的文案（与旧实现的 errorTip 同口径，措辞按评论场景调整） */
export function likeErrorTip(code: number, message?: string): string {
  if (code === -101)
    return '请先登录'
  if (code === -111)
    return '登录状态异常，请刷新页面后重试'
  if (code === -352)
    return '操作太频繁，请稍后再试'
  if (code === -400)
    return '请求参数有误'
  return message
    ? `操作失败：${message}`
    : `操作失败（code ${code}）`
}

/**
 * 点赞 / 取消点赞。
 *
 * 调用方负责**乐观更新**（先改 UI 再调这里），失败时用返回值回滚并 toast。
 * 未登录 / 无 csrf 时**不发请求**，直接返回失败（符合「未登录点击只提示」的要求）。
 */
export async function toggleCommentLike(aid: number, rpid: string, like: boolean): Promise<LikeActionResult> {
  if (!aid || !rpid)
    return { ok: false, message: '缺少 aid / rpid，无法点赞', code: -1 }
  const csrf = readCookie('bili_jct')
  if (!isCommentLoggedIn() || !csrf) {
    return {
      ok: false,
      message: isCommentLoggedIn()
        ? '登录状态异常，请刷新页面后重试'
        : '请先登录',
      code: -101,
    }
  }

  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    const body = new URLSearchParams({
      oid: String(aid),
      type: '1',
      rpid,
      action: like ? '1' : '0',
      csrf,
    })
    const response = await fetch(`${API_ORIGIN}/x/v2/reply/action`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
      signal: controller.signal,
    })
    if (!response.ok)
      return { ok: false, message: `操作失败（HTTP ${response.status}）`, code: response.status }
    const payload = await response.json() as { code?: number, message?: string }
    const code = typeof payload?.code === 'number'
      ? payload.code
      : -1
    if (code !== 0) {
      return {
        ok: false,
        message: likeErrorTip(code, payload?.message),
        code,
      }
    }
    return { ok: true, message: '', code: 0 }
  }
  catch (error) {
    // 浏览器抛的 TypeError('Failed to fetch') / 'NetworkError' 是英文且随浏览器语言变化，
    // 不直接透传给用户（评论区其它报错同样统一成中文短句）。
    const aborted = (error as Error)?.name === 'AbortError'
    return {
      ok: false,
      message: aborted
        ? '操作超时，请稍后重试'
        : '网络异常，点赞失败，请稍后重试',
      code: -1,
    }
  }
  finally {
    window.clearTimeout(timer)
  }
}

/** 清掉缓存（切视频 / 卸载时用；按 bvid 键控，不清也不会串数据） */
export function clearCommentCaches(): void {
  briefCache.clear()
  briefInflight.clear()
  ownerMidCache = ''
  selfProfileCache = null
  selfRequested = false
}
