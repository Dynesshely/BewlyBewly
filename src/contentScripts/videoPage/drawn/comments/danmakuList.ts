/**
 * 视频页「弹幕」标签页的自绘数据层（第 158 轮）。
 *
 * # 为什么不再搬原生
 *
 * 第 128~147 轮试过把 B 站原生的 `.bui-collapse-wrap`（better-scroll 虚拟列表）搬进评论区：
 * 搬 DOM 后尺寸被算成 257184px 高、整体偏移 top=1761px（顶到视口外），
 * 最后只能退化成「fixed 覆盖层盖在 slot 上」的遮盖方案（见已删除的 `danmakuMove.ts`）。
 * 既然评论区整块已经自绘，弹幕列表就没必要再借原生那一套 —— 直接走官方接口自绘。
 *
 * # 接口实测（2026-11-26，CDP 9333，BV1GJ411x7h7 / aid=80433022 / cid=137649199，已登录）
 *
 * | 项 | 实测 |
 * |---|---|
 * | `GET /x/v1/dm/list.so?oid=<cid>` | ✅ 200、`content-type: text/xml`、129337 字节、117ms |
 * | 返回体 | `<?xml …?><i><chatserver>…</chatserver><chatid>137649199</chatid><maxlimit>1000</maxlimit>…<d p="…">正文</d>…</i>` |
 * | 条数 | **1200 条**（XML 头 `maxlimit` 写 1000；**不是全集**，B 站只下发一段） |
 * | `p` 字段 | 9 段：`time,mode,fontsize,color,ctime,pool,midHash,dmid,weight` |
 * | 时间范围 | 0.000 ~ 212.328 秒；`ctime` 1600067772 ~ 1795277153 |
 * | 正文 | 空正文 0 条、含换行 0 条（换行在该接口里被压平） |
 * | 顺序 | **不是按时间排的**（0.6 / 9.4 / 35.4 … 0.97 / 0.00），必须本地按 `time` 升序重排 |
 * | 去重 | `dmid` 1200 个全唯一 |
 * | `GET /x/v2/dm/web/seg.so?type=1&oid=<cid>&pid=<aid>&segment_index=1` | ✅ 200、`application/octet-stream`、1212774 字节、417ms、protobuf 二进制（首字节 `0A 6D 08` = `DmSegMobileReply.elems`） |
 *
 * # 为什么选 list.so 而不是 seg.so
 *
 * seg.so 是 protobuf 分段全集（这一集 1212774 字节，约 15 万条），得自己写 varint 解析；
 * 而且 15 万条用纯 DOM 列表渲染必须再写一套虚拟滚动 —— 本轮明确要「纯 DOM/原生」。
 * list.so 一次给 1200 条、是 XML（`DOMParser` 直接解），足够填满「弹幕」标签页；
 * 视频**总弹幕数**另外从 `__INITIAL_STATE__.videoData.stat.danmaku` 补（真机 152531），
 * 工具条按「已加载 1200 / 全站 15.3 万」显示，不会让人误以为列表是全集。
 *
 * # cid 从哪来（三级）
 *
 * content script 在 isolated world，读不到页面的 `window.__INITIAL_STATE__`，
 * 只能从**内联 `<script>` 文本**里抠。真机（2026-11-26，新版视频页 `pageVersion: new_video`）
 * 实测这三级：
 *
 * 1. **数据桥 `bewly-video-data`**（`src/inject/index.js` 的 payload 直接带 `cid` 与
 *    `stat.danmaku`）：DOM 事件跨 world 共享，实测**唯一稳定可用**的一级 ——
 *    本轮真机就是靠它拿到 `cid=137649199` / `stat.danmaku=152531`；
 * 2. **内联 `__INITIAL_STATE__` JSON**（`videoPage/infoBar.ts` 那套括号平衡截取）：
 *    旧版视频页可用；新版页面的内联 script 里只剩 `window.__INITIAL_STATE__ && …` 的**引用**，
 *    没有数据本体（实测 3 段命中 key 的 script 分别只有 5923 / 289 / 1440 字节），parse 不到；
 * 3. **内联 `window.__playinfo__`** 里的 `data.last_play_cid`：新版页面一定有（真机 =
 *    `137649199`），作为桥没到时的同步兜底。
 *
 * 三级都拿不到就抛 {@link DanmakuApiError}，由组件显示明确的「拿不到 cid」空态 + 重试，
 * 绝不静默空白。
 */
import { getVideoEl } from '../../dom'

/** 官方弹幕 XML 接口（一次一段，非全集） */
const DANMAKU_XML_API = 'https://api.bilibili.com/x/v1/dm/list.so'
/** 单次请求超时（毫秒） */
const REQUEST_TIMEOUT = 12_000
/** 等数据桥 cid 的最长时间（毫秒） */
const BRIDGE_WAIT_MS = 1_200

/** 一条弹幕（组件只消费这些字段，原始 XML 不往外泄） */
export interface DanmakuItem {
  /** dmid（`p` 第 8 段；真机 1200 个全唯一） */
  id: string
  /** 出现时间（秒，浮点；`p` 第 1 段） */
  time: number
  /** 正文（DOMParser 已解码实体） */
  content: string
  /** 发送时间（秒级时间戳；`p` 第 5 段） */
  sentAt: number
  /** 弹幕模式：1/2/3 滚动、4 底部、5 顶部（`p` 第 2 段） */
  mode: number
  /** 颜色（RGB 十进制；`p` 第 4 段） */
  color: number
}

/** 一次加载的结果 */
export interface DanmakuLoadResult {
  /** 本次数据对应的 cid */
  cid: number
  /** 已按时间升序排好的条目 */
  items: DanmakuItem[]
  /** 视频总弹幕数（`stat.danmaku`，拿不到为 null） */
  siteTotal: number | null
}

/** 弹幕加载失败：带 code 与可读 message，组件据此显示错误态 */
export class DanmakuApiError extends Error {
  readonly code: number
  constructor(message: string, code = -1) {
    super(message)
    this.name = 'DanmakuApiError'
    this.code = code
  }
}

// ============================ cid ============================

/** `__INITIAL_STATE__` 解析缓存（按 bvid + p 键控；切视频 / 切 P 会失效） */
let stateCacheKey = ''
let stateCache: Record<string, any> | null = null

/**
 * 从内联 `<script>` 文本里截出 `__INITIAL_STATE__` 的 JSON 对象。
 *
 * 与 `videoPage/infoBar.ts` 的 `parseInitialState` 同一套做法（那边没导出、写作用域也不允许改它）：
 * 先找 key，再从左花括号开始做「字符串感知 + 括号平衡」扫描，最后 `JSON.parse`。
 * 页面里可能有多段含该 key 的 script，逐段尝试直到解析成功。
 */
function sliceBalancedObject(text: string, start: number): string | null {
  if (start < 0)
    return null
  let depth = 0
  let inString = false
  let quote = ''
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === quote)
        inString = false
      continue
    }
    if (ch === '"' || ch === '\'') {
      inString = true
      quote = ch
      continue
    }
    if (ch === '{') {
      depth += 1
    }
    else if (ch === '}') {
      depth -= 1
      if (depth === 0)
        return text.slice(start, i + 1)
    }
  }
  return null
}

/** 解析内联 `__INITIAL_STATE__`（新版视频页只剩引用、没有数据，parse 不到就返回 null） */
function parseInitialState(): Record<string, any> | null {
  for (const script of Array.from(document.querySelectorAll('script:not([src])'))) {
    const text = script.textContent ?? ''
    if (!text.includes('__INITIAL_STATE__'))
      continue
    const keyAt = text.indexOf('__INITIAL_STATE__')
    const start = text.indexOf('{', keyAt)
    const slice = sliceBalancedObject(text, start)
    if (!slice)
      continue
    try {
      return JSON.parse(slice) as Record<string, any>
    }
    catch {
      continue
    }
  }
  return null
}

/**
 * 从内联 `window.__playinfo__` 里取 cid（新版视频页的同步兜底）。
 *
 * 真机 `__playinfo__.data` 的键里**没有** `cid` / `aid`，但有 `last_play_cid`
 * （= 137649199，与 `__INITIAL_STATE__.cid` 一致）。这段内联脚本 74KB，体积可控。
 */
function cidFromPlayInfo(): number {
  for (const script of Array.from(document.querySelectorAll('script:not([src])'))) {
    const text = script.textContent ?? ''
    if (!text.includes('__playinfo__'))
      continue
    const keyAt = text.indexOf('__playinfo__')
    const slice = sliceBalancedObject(text, text.indexOf('{', keyAt))
    if (!slice)
      continue
    try {
      const data = (JSON.parse(slice) as Record<string, any>)?.data ?? {}
      const cid = positiveNumber(data.last_play_cid, data.cid)
      if (cid)
        return cid
    }
    catch {
      continue
    }
  }
  return 0
}

function currentPageKey(): string {
  const bvid = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1] ?? ''
  const p = new URLSearchParams(location.search).get('p') ?? '1'
  return `${bvid}#${p}`
}

/** 取当前视频的 `__INITIAL_STATE__`（同一次播放内只解析一次） */
function readInitialState(): Record<string, any> | null {
  const key = currentPageKey()
  if (stateCacheKey === key && stateCache)
    return stateCache
  const parsed = parseInitialState()
  stateCacheKey = key
  stateCache = parsed
  return parsed
}

function positiveNumber(...values: unknown[]): number {
  for (const value of values) {
    const num = typeof value === 'number'
      ? value
      : Number(value)
    if (Number.isFinite(num) && num > 0)
      return num
  }
  return 0
}

/** 从 `__INITIAL_STATE__` 里取 cid（顶层 cid → videoData.cid → cidMap 当前 P） */
function cidFromState(state: Record<string, any> | null): number {
  if (!state)
    return 0
  const direct = positiveNumber(state.cid, state.videoData?.cid)
  if (direct)
    return direct
  const p = positiveNumber(state.p) || 1
  const map = state.cidMap
  if (map && typeof map === 'object') {
    const entry = (map as Record<string, any>)[String(p)] ?? (map as Record<string, any>)[p]
    const mapped = positiveNumber(entry?.cid, entry)
    if (mapped)
      return mapped
  }
  return 0
}

/** 视频总弹幕数（真机 `videoData.stat.danmaku` = 152531） */
function siteTotalFromState(state: Record<string, any> | null): number | null {
  if (!state)
    return null
  const value = Number(state.videoData?.stat?.danmaku ?? state.stat?.danmaku)
  return Number.isFinite(value) && value >= 0
    ? value
    : null
}

/** 从数据桥 payload 里取的信息（`src/inject/index.js` 的 collectBewlyVideoData） */
interface BridgeInfo {
  cid: number
  siteTotal: number | null
}

/**
 * 等 page-world 的数据桥推一次视频数据（**新版视频页唯一稳定的 cid 来源**）。
 *
 * 桥是普通 `CustomEvent`，跨 world 共享；先主动索要一次（`bewly-video-data-request`），
 * 超时返回 `cid: 0` —— 调用方据此走「拿不到 cid」的空态。
 * payload 里的 `stat.danmaku` 顺便当作全站弹幕数（isolated world 读不到 `__INITIAL_STATE__`）。
 */
function infoFromBridge(timeout = BRIDGE_WAIT_MS): Promise<BridgeInfo> {
  return new Promise<BridgeInfo>((resolve) => {
    let settled = false

    function finish(info: BridgeInfo): void {
      if (settled)
        return
      settled = true
      window.removeEventListener('bewly-video-data', onData)
      resolve(info)
    }

    function onData(event: Event): void {
      const detail = (event as CustomEvent)?.detail as Record<string, any> | null
      const cid = positiveNumber(detail?.cid)
      if (!cid)
        return
      const stat = Number(detail?.stat?.danmaku)
      finish({
        cid,
        siteTotal: Number.isFinite(stat) && stat >= 0
          ? stat
          : null,
      })
    }

    window.addEventListener('bewly-video-data', onData)
    try {
      window.dispatchEvent(new CustomEvent('bewly-video-data-request'))
    }
    catch {
      // 页面禁用了 CustomEvent 构造时忽略，纯等超时
    }
    window.setTimeout(finish, timeout, { cid: 0, siteTotal: null })
  })
}

/** 一次解析出来的上下文（cid + 全站总数） */
export interface DanmakuContext {
  cid: number
  siteTotal: number | null
}

/**
 * 解析当前视频的 cid 与总弹幕数，三级依次尝试：
 *
 * 1. 内联 `__INITIAL_STATE__`（旧版视频页；新版只剩引用，parse 不到）；
 * 2. 内联 `__playinfo__.data.last_play_cid`（新版一定有，同步、零请求）；
 * 3. 数据桥 `bewly-video-data`（最稳，还带 `stat.danmaku`；最多等 {@link BRIDGE_WAIT_MS}）。
 *
 * 三级都拿不到返回 `cid: 0`。
 */
export async function resolveDanmakuContext(): Promise<DanmakuContext> {
  const state = readInitialState()
  const fromState = cidFromState(state)
  if (fromState) {
    return {
      cid: fromState,
      siteTotal: siteTotalFromState(state),
    }
  }

  const playInfoCid = cidFromPlayInfo()
  const bridge = await infoFromBridge()
  if (bridge.cid)
    return bridge

  if (playInfoCid)
    return { cid: playInfoCid, siteTotal: null }

  return { cid: 0, siteTotal: null }
}

// ============================ XML 解析 ============================

/** 最简实体解码（DOMParser 失败时的正则兜底路径用） */
function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&apos;/g, '\'')
    .replace(/&amp;/g, '&')
}

/** `p` 字段 → `DanmakuItem`（9 段：time,mode,fontsize,color,ctime,pool,midHash,dmid,weight） */
function itemFromAttrs(p: string, content: string, index: number): DanmakuItem | null {
  const parts = p.split(',')
  const time = Number.parseFloat(parts[0])
  if (!Number.isFinite(time) || time < 0)
    return null
  const text = content.trim()
  if (!text)
    return null
  return {
    id: parts[7] || `dm-${index}`,
    time,
    content: text,
    sentAt: Number(parts[4]) || 0,
    mode: Number(parts[1]) || 0,
    color: Number(parts[3]) || 0,
  }
}

function parseDanmakuXml(xml: string): DanmakuItem[] {
  const items: DanmakuItem[] = []
  const doc = new DOMParser().parseFromString(xml, 'text/xml')
  const nodes = doc.getElementsByTagName('d')
  if (nodes.length) {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]
      const item = itemFromAttrs(node.getAttribute('p') ?? '', node.textContent ?? '', i)
      if (item)
        items.push(item)
    }
    return items
  }
  // 兜底：DOMParser 报 parsererror（B 站偶发返回被截断 / 非严格 XML）时按正则扫一遍
  const re = /<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g
  for (let match = re.exec(xml); match; match = re.exec(xml)) {
    const item = itemFromAttrs(match[1], decodeEntities(match[2]), items.length)
    if (item)
      items.push(item)
  }
  return items
}

/** 按出现时间升序（接口原始顺序是随机的，真机实测如此） */
function sortByTime(items: DanmakuItem[]): DanmakuItem[] {
  return items
    .slice()
    .sort((a, b) => (a.time - b.time) || (a.sentAt - b.sentAt) || a.id.localeCompare(b.id))
}

/**
 * 拉一次弹幕 XML。
 *
 * 请求失败 / 返回体不是 XML / 一条都解析不出来，都抛 {@link DanmakuApiError}，
 * 组件据此显示「加载失败 + 重试」，不吞错。
 */
export async function fetchDanmakuXml(cid: number): Promise<DanmakuItem[]> {
  if (!cid || !Number.isFinite(cid))
    throw new DanmakuApiError('缺少 cid，无法请求弹幕', -1)

  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    const response = await fetch(`${DANMAKU_XML_API}?oid=${cid}`, {
      credentials: 'include',
      signal: controller.signal,
      headers: { accept: 'text/xml,application/xml' },
    })
    if (!response.ok)
      throw new DanmakuApiError(`HTTP ${response.status}`, response.status)

    const buffer = await response.arrayBuffer()
    const xml = new TextDecoder('utf-8').decode(buffer)
    if (!xml.includes('<d ') && !xml.includes('<d p=')) {
      // 真机正常返回一定带 <d …>；没有就是被风控 / 返回了错误 JSON
      const hint = xml.slice(0, 160).replace(/\s+/g, ' ').trim()
      throw new DanmakuApiError(hint
        ? `接口没有返回弹幕：${hint}`
        : '接口没有返回弹幕')
    }

    const items = sortByTime(parseDanmakuXml(xml))
    if (!items.length)
      throw new DanmakuApiError('接口返回了 0 条弹幕')
    return items
  }
  catch (error) {
    if (error instanceof DanmakuApiError)
      throw error
    if ((error as Error)?.name === 'AbortError')
      throw new DanmakuApiError('弹幕请求超时，请稍后重试')
    throw new DanmakuApiError((error as Error)?.message || '弹幕网络请求失败')
  }
  finally {
    window.clearTimeout(timer)
  }
}

// ============================ 组合加载（缓存 + 并发去重） ============================

/** 按 cid 缓存已加载的弹幕（切 tab 不重复请求；验证要求「接口只发一次」） */
const danmakuCache = new Map<number, DanmakuLoadResult>()
/** 进行中的请求（并发调用共用同一个 Promise） */
const danmakuInflight = new Map<number, Promise<DanmakuLoadResult>>()

/** 清掉缓存（切视频 / 卸载时调用；按 cid 键控，不清也不会串数据） */
export function clearDanmakuCache(): void {
  danmakuCache.clear()
  danmakuInflight.clear()
  stateCacheKey = ''
  stateCache = null
}

/**
 * 加载当前视频的弹幕（cid 自动解析）。
 *
 * - cid 拿不到：抛 {@link DanmakuApiError}，message 是「拿不到 cid」的说明；
 * - 同一 cid 已加载：直接返回缓存（**不再发请求**）；
 * - 同一 cid 正在加载：复用同一个 Promise。
 */
export async function loadDanmaku(): Promise<DanmakuLoadResult> {
  const { cid, siteTotal } = await resolveDanmakuContext()
  if (!cid)
    throw new DanmakuApiError('读不到视频 cid，无法加载弹幕列表')

  const cached = danmakuCache.get(cid)
  if (cached)
    return cached

  const running = danmakuInflight.get(cid)
  if (running)
    return running

  const task = (async (): Promise<DanmakuLoadResult> => {
    try {
      const items = await fetchDanmakuXml(cid)
      const result: DanmakuLoadResult = { cid, items, siteTotal }
      danmakuCache.set(cid, result)
      return result
    }
    finally {
      danmakuInflight.delete(cid)
    }
  })()

  danmakuInflight.set(cid, task)
  return task
}

/** 强制重新拉一次（刷新按钮用，跳过缓存） */
export async function reloadDanmaku(): Promise<DanmakuLoadResult> {
  danmakuCache.clear()
  danmakuInflight.clear()
  return loadDanmaku()
}

// ============================ 格式化 / 播放器 ============================

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 弹幕出现时间 → 表格式时间列。
 *
 * 真机时间范围 0.000 ~ 212.328 秒，按 `mm:ss` 显示（超过 1 小时自动进位成 `h:mm:ss`）。
 */
export function formatDanmakuTime(seconds: number): string {
  const safe = Number.isFinite(seconds)
    ? seconds
    : 0
  const total = Math.max(0, Math.floor(safe))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  if (hours > 0)
    return `${hours}:${pad2(minutes)}:${pad2(rest)}`
  return `${pad2(minutes)}:${pad2(rest)}`
}

/** 发送时间 → `yy-mm-dd hh:mm`（真机 ctime 跨度 2020~2026） */
export function formatDanmakuSentAt(ctime: number): string {
  if (!Number.isFinite(ctime) || ctime <= 0)
    return ''
  const date = new Date(ctime * 1000)
  if (Number.isNaN(date.getTime()))
    return ''
  const year = String(date.getFullYear()).slice(2)
  return `${year}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/**
 * 点击时间列：把播放器跳到该时间点。
 *
 * 与 `videoPage/actions.ts` 的 `seekBy` 同一套取值方式（`dom.ts` 的 `getVideoEl`，
 * 覆盖普通视频页 / 番剧页 / 迷你播放器），但这里不加 toast、不额外依赖 actions 模块。
 * 播放器还没就绪时返回 false，组件据此忽略这一下点击。
 */
export function seekPlayerTo(seconds: number): boolean {
  const video = getVideoEl()
  if (!video || !Number.isFinite(seconds))
    return false
  const duration = Number.isFinite(video.duration)
    ? video.duration
    : 0
  const target = duration > 0
    ? Math.min(Math.max(seconds, 0), duration)
    : Math.max(seconds, 0)
  video.currentTime = target
  return true
}
