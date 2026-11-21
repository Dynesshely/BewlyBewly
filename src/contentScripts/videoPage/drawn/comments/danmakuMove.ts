/**
 * 把原生「弹幕列表」搬进评论区的「弹幕」标签页（第 128 轮）。
 *
 * # 真机结构（2026-11-20 实测，BV1Nisz6EEuH）
 *
 *   .video-pod-above-modules > .video-pod-above-modules__inner
 *     > #danmukuBox.danmaku-box > .danmaku-wrap > .bpx-docker...
 *       > .bpx-player-collapse.bui-collapse > .bui-collapse-wrap
 *           .bui-collapse-header      ← 折叠条「弹幕列表 ▾」
 *           .bui-collapse-body > .bpx-player-wraplist > ... > .bpx-player-dm-container
 *
 * # 两个坑
 *
 * 1. **默认是折叠的**：`.bui-collapse-wrap` 带 `bui-collapse-wrap-folded`，
 *    `.bui-collapse-body` 高度为 0、`.bpx-player-dm-wrap` 是 `display:none`；
 * 2. **列表懒加载**：不展开的话文案停在「弹幕列表填充中...」，永远没有数据。
 *
 * 所以搬之前必须先**触发展开**（点 header）并移除 folded 类，等一拍再测量。
 */

/** 候选选择器（B 站改版时按顺序退让） */
const DANMAKU_WRAP_SELECTORS = [
  // 真机实测（2026-11-20）：新版结构里 wrap 的父级是 `.bui-area`，
  // 不再是 `.bpx-player-collapse` —— 所以这里**不能写死中间层**，
  // 用「祖先链里出现 danmukuBox / video-pod-above-modules」来判定。
  '.video-pod-above-modules .bui-collapse-wrap',
  '#danmukuBox .bui-collapse-wrap',
  '.danmaku-box .bui-collapse-wrap',
  '.danmaku-wrap .bui-collapse-wrap',
] as const

const FOLDED_CLASS = 'bui-collapse-wrap-folded'

export interface MovedDanmaku {
  /** 把节点放回原位（幂等） */
  restore: () => void
}

/**
 * 找到原生弹幕列表的折叠容器。
 *
 * 第 147 轮修：页面里可能同时存在**不止一个** `.bui-collapse-wrap`（播放器侧 + 评论区侧），
 * 以前按选择器顺序取第一个，命中的可能是一个 0 尺寸的隐藏副本，于是
 * 「评论」标签下真正露在评论区底部的那条折叠条永远没被隐藏（用户截图里那条灰条）。
 * 现在优先取**有实际尺寸**的那个，再退回第一个命中。
 */
export function findDanmakuWrap(): HTMLElement | null {
  const visible: HTMLElement[] = []
  const all: HTMLElement[] = []
  for (const selector of DANMAKU_WRAP_SELECTORS) {
    const el = document.querySelector<HTMLElement>(selector)
    if (!el)
      continue
    all.push(el)
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0)
      visible.push(el)
  }
  if (visible.length)
    return visible[0]
  if (all.length)
    return all[0]
  // 兜底：按「折叠条文案包含弹幕」找 —— B 站改版时这条通常还能命中
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.bui-collapse-wrap'))) {
    const header = el.querySelector<HTMLElement>('.bui-collapse-header')
    const text = (header?.textContent ?? '').replace(/\s+/g, '')
    if (text.includes('弹幕'))
      return el
  }
  return null
}

/**
 * 展开折叠容器，触发懒加载。
 *
 * ⚠️ 第 130 轮：**不能只在 `folded` 时展开**。
 * 真机踩到的顺序是：B 站先把 wrap 渲染成「已展开但 body 还没填充」的中间态，
 * 我们搬走时 `folded` 类已经不在 → 跳过展开 → body 高度 0 → 懒加载永不触发，
 * 搬到 tab 里只有几百字符的「弹幕列表 / 屏蔽设定」骨架文案。
 * 所以这里**无条件**点一次 header（点开→点回，净效果是展开并触发加载），
 * 再清掉 body 上可能存在的内联尺寸限制。
 */
export function expandDanmaku(wrap: HTMLElement): void {
  const header = wrap.querySelector<HTMLElement>('.bui-collapse-header')
  const body = wrap.querySelector<HTMLElement>('.bui-collapse-body')

  /**
   * ⚠️ 第 130 轮：header.click() 是 **toggle**，多次调用会互相抵消。
   * 真机踩过：延迟补点 3 次（1s/2s/4s）→ body 高度最后变成 **0**（被点回折叠态）。
   * 所以这里改成**幂等**：只在「当前是折叠态」时点一次，点完再检查 body，
   * 高度还是 0 就再点一次；绝不无条件连点。
   */
  // ⚠️ 判定**只认 folded 类**，不能用「body 高度 < 8」——
  // 弹幕列表展开后如果数据没填充（B 站加载器在节点被搬走后不工作），body 高度本来就是 0，
  // 用高度判折叠会导致每次重试都点一下、反复 toggle，最终停在折叠态（真机验证过）。
  if (header && wrap.classList.contains(FOLDED_CLASS)) {
    try {
      header.click()
    }
    catch {
      // header 绑的是自定义事件时 click 可能抛错，退回去掉类
    }
  }
  wrap.classList.remove(FOLDED_CLASS)

  // 清掉 body 上可能存在的内联尺寸限制
  if (body) {
    body.style.removeProperty('height')
    body.style.removeProperty('display')
  }
  const dmWrap = wrap.querySelector<HTMLElement>('.bpx-player-dm-wrap')
  if (dmWrap) {
    dmWrap.style.removeProperty('display')
    dmWrap.style.removeProperty('height')
  }
}

/**
 * 把弹幕列表搬进 `container`，返回 restore。
 *
 * 找不到节点时返回 null（调用方据此显示「该视频没有弹幕列表」）。
 */
export async function moveDanmakuInto(container: HTMLElement): Promise<MovedDanmaku | null> {
  const wrap = findDanmakuWrap()
  if (!wrap)
    return null
  if (wrap.parentElement === container) {
    return {
      restore: () => {},
    }
  }

  /**
   * 第 131 轮（方向 B）：**先加载完再搬**。
   *
   * 第 130 轮的教训：搬走之后再展开，B 站的弹幕加载器**不再填充**
   * （大概率靠 getBoundingClientRect / IntersectionObserver 判断可见性，
   * 节点一旦离开原容器就认为不可见）。所以顺序必须是
   *   「在原位置展开 → 轮询等列表出现数据行 → 再搬」。
   */
  const hasData = (): boolean => {
    const list = wrap.querySelector<HTMLElement>('.bpx-player-dm-container')
    if (!list)
      return false
    return list.childElementCount > 0 && (list.textContent ?? '').replace(/\s+/g, '').length > 40
  }

  // 1) 在原位置展开
  expandDanmaku(wrap)

  // 2) 等数据填充（最多 8 秒）
  for (let i = 0; i < 32 && !hasData(); i += 1)
    await new Promise(resolve => setTimeout(resolve, 250))

  const originalParent = wrap.parentElement
  const originalNext = wrap.nextSibling

  // 记录原位置后先展开（顺序很重要：展开会改内部结构，但不会换父级）
  expandDanmaku(wrap)

  // 搬进来时去掉原生的定位 / 尺寸约束，让它填满我们的面板
  wrap.dataset.bewlyDanmakuMoved = ''
  wrap.style.setProperty('position', 'static', 'important')
  wrap.style.setProperty('width', '100%', 'important')
  wrap.style.setProperty('height', '100%', 'important')
  wrap.style.setProperty('margin', '0', 'important')
  wrap.style.setProperty('border-radius', '0', 'important')
  wrap.style.setProperty('box-shadow', 'none', 'important')

  // 折叠条钉成 40px 单行、箭头 16px。
  // B 站原样式在容器被拉到 height:100% 之后，header 是 display:block 且 SVG 无尺寸约束
  // → 箭头被拉伸成 790×790、header 撑到 814px、列表体被挤出视口（用户只看到一个巨大的「>」）。
  // 这里用**内联 !important**：CSS 选择器再提特异性也压不过 B 站自己的 !important 规则。
  const header = wrap.querySelector<HTMLElement>('.bui-collapse-header')
  if (header) {
    header.style.setProperty('display', 'flex', 'important')
    header.style.setProperty('align-items', 'center', 'important')
    header.style.setProperty('box-sizing', 'border-box', 'important')
    header.style.setProperty('height', '40px', 'important')
    header.style.setProperty('min-height', '40px', 'important')
    header.style.setProperty('max-height', '40px', 'important')
    header.style.setProperty('padding', '0 12px', 'important')
    header.style.setProperty('overflow', 'hidden', 'important')
    for (const svg of Array.from(header.querySelectorAll<SVGElement>('svg'))) {
      svg.style.setProperty('width', '16px', 'important')
      svg.style.setProperty('height', '16px', 'important')
      svg.style.setProperty('min-width', '16px', 'important')
      svg.style.setProperty('min-height', '16px', 'important')
      svg.style.setProperty('max-width', '16px', 'important')
      svg.style.setProperty('max-height', '16px', 'important')
    }
  }

  container.appendChild(wrap)

  /**
   * 第 132 轮（方向 A）：搬完后**主动触发一次滚动**。
   *
   * 真机观察：B 站的弹幕列表按**可见性分页加载**，容器 610px 高只够它加载首屏一小段，
   * 之后它认为「已加载完」就停住，视觉上停在空态插画。
   * 这里改完父级后主动滚一下容器，逼它重新走一遍 IntersectionObserver / 可见性计算，
   * 把当前可视区对应的那批行渲染出来。
   */
  const nudgeScroll = (): void => {
    const candidates = [
      wrap.querySelector<HTMLElement>('.bpx-player-dm-wrap'),
      wrap.querySelector<HTMLElement>('.bpx-player-wraplist'),
      wrap.querySelector<HTMLElement>('.bui-collapse-body'),
      wrap.querySelector<HTMLElement>('.bpx-player-dm-container'),
    ]
    for (const el of candidates) {
      if (!el)
        continue
      const top = el.scrollTop
      el.scrollTop = top + 1
      // 下一帧再滚回去，避免真的改变用户看到的滚动位置
      requestAnimationFrame(() => {
        el.scrollTop = top
      })
    }
  }
  nudgeScroll()
  for (const delay of [600, 1800, 3600])
    window.setTimeout(nudgeScroll, delay)

  // 折叠条的文案改成「弹幕列表」并保留可点击（用户仍能收起来）
  return {
    restore: () => {
      wrap.removeAttribute('data-bewly-danmaku-moved')
      wrap.style.removeProperty('position')
      wrap.style.removeProperty('width')
      wrap.style.removeProperty('height')
      wrap.style.removeProperty('margin')
      wrap.style.removeProperty('border-radius')
      wrap.style.removeProperty('box-shadow')
      if (originalParent && wrap.parentElement !== originalParent)
        originalParent.insertBefore(wrap, originalNext)
    },
  }
}

/**
 * 路线 A（第 133 轮）：**不搬 DOM**，只在切到「弹幕」标签时把弹幕列表
 * 用 `position: fixed` 定位到评论区里那块 slot 的位置和尺寸。
 *
 * # 为什么放弃搬 DOM
 *
 * 第 128~132 轮试过把 `.bui-collapse-wrap` 整块 append 进 `.bcd-danmaku-slot`：
 * 数据能加载出来（960 万字符 / 10707 行），但 better-scroll 的虚拟列表在换父级后
 * 尺寸算成 **257184px 高、整体偏移 top=1761px**，直接被顶到视口外，纯 CSS 压不住
 * （ul 的 transform 是单位矩阵，偏移来自父级布局）。
 *
 * 所以改为：**节点留在原位不动**，只把它的可视区域「搬」到 tab 里 ——
 * 用 fixed 定位覆盖到 slot 上。这样 B 站的尺寸计算环境完全不变。
 */
export interface DanmakuOverlay {
  /** 把弹幕列表定位到 target 元素的位置上并显示 */
  show: (target: HTMLElement) => void
  /** 从 target 位置撤走，恢复原位 */
  hide: () => void
  /** 彻底清理（卸载时调用） */
  destroy: () => void
}

const OVERLAY_ATTR = 'data-bewly-danmaku-overlay'

/**
 * 第 147 轮：把原生弹幕面板的配色接到我们的主题上。
 *
 * 真机问题：覆盖层显示后，面板仍是 B 站原生皮肤 —— 折叠条 `#f1f2f3`、列表体纯白、
 * 表头白底。浅色主题下像一块没擦干净的灰白贴片，深色主题下直接是刺眼的白块
 * （用户反馈「有一片区域的颜色还在，消不掉」）。
 *
 * 做法：只对覆盖层子树覆盖 **背景 / 边框 / 文字色**，不动尺寸与结构
 * （better-scroll 的尺寸链前面几轮已经调稳，这里不碰）。
 */
const SKIN_STYLE_ID = 'bewly-danmaku-overlay-skin'
const SKIN_CSS = `
/*
 * 第 148 轮：折叠容器被收走以后，它的**外层** .danmaku-wrap 仍以 44px 高度留在评论区底部，
 * 自带 #f1f2f3 底色 —— 用户看到的就是那条「空的灰条」。这里把外层彻底压平：
 * 覆盖层是 fixed 定位，不受父级高度影响，所以压成 0 不影响弹幕标签页。
 */
html.bewly-comment-drawn .danmaku-wrap {
  height: 0 !important;
  min-height: 0 !important;
  padding: 0 !important;
  margin: 0 !important;
  overflow: hidden !important;
  background: transparent !important;
}

[data-bewly-danmaku-overlay] .bui-collapse-header,
[data-bewly-danmaku-overlay] .bui-collapse-body,
[data-bewly-danmaku-overlay] .bpx-player-dm-function,
[data-bewly-danmaku-overlay] .bpx-player-dm-wrap,
[data-bewly-danmaku-overlay] .bpx-player-dm-container,
[data-bewly-danmaku-overlay] .bui-dropdown-wrap,
[data-bewly-danmaku-overlay] .bui-area {
  background: transparent !important;
}
[data-bewly-danmaku-overlay] .bui-collapse-header {
  color: var(--bew-text-1) !important;
  background: var(--bew-fill-1) !important;
  border-bottom: 1px solid var(--bew-border-color) !important;
  border-radius: 10px 10px 0 0 !important;
}
[data-bewly-danmaku-overlay] .bui-collapse-header * {
  color: var(--bew-text-2) !important;
}
[data-bewly-danmaku-overlay] .bui-collapse-body {
  border-radius: 0 0 10px 10px !important;
}
[data-bewly-danmaku-overlay] .bpx-player-dm-function {
  color: var(--bew-text-3) !important;
  border-bottom: 1px solid var(--bew-border-color) !important;
}
[data-bewly-danmaku-overlay] .bpx-player-dm-wrap,
[data-bewly-danmaku-overlay] .bpx-player-dm-container {
  color: var(--bew-text-1) !important;
}
[data-bewly-danmaku-overlay] .bpx-player-dm-wrap li,
[data-bewly-danmaku-overlay] .bpx-player-dm-wrap li *,
[data-bewly-danmaku-overlay] .bpx-player-dm-container li,
[data-bewly-danmaku-overlay] .bpx-player-dm-container li * {
  color: var(--bew-text-2) !important;
}
[data-bewly-danmaku-overlay] .bpx-player-dm-wrap li,
[data-bewly-danmaku-overlay] .bpx-player-dm-container li {
  border-bottom: 1px solid color-mix(in oklab, var(--bew-border-color) 45%, transparent) !important;
}
[data-bewly-danmaku-overlay] .bpx-player-dm-wrap li:hover,
[data-bewly-danmaku-overlay] .bpx-player-dm-container li:hover {
  background: var(--bew-fill-1) !important;
}
[data-bewly-danmaku-overlay] .bui-dropdown-display,
[data-bewly-danmaku-overlay] .bui-dropdown-name {
  color: var(--bew-text-2) !important;
}
`

/**
 * 把除了 `keep` 以外的弹幕折叠容器全部收进视口外。
 *
 * 同一页面上播放器侧与评论区侧各有一份折叠容器，其中一份是我们 overlay 的操作对象，
 * 另一份如果不处理，就会以「弹幕列表 ⋮」的灰条形式留在评论区底部（第 147 轮用户截图）。
 */
function hideStrayDanmakuWraps(keep: HTMLElement): void {
  const wraps = document.querySelectorAll<HTMLElement>('.bui-collapse-wrap')
  wraps.forEach((el) => {
    if (el === keep || !el.isConnected)
      return
    const header = el.querySelector<HTMLElement>('.bui-collapse-header')
    const text = (header?.textContent ?? '').replace(/\s+/g, '')
    if (!text.includes('弹幕'))
      return
    el.style.setProperty('position', 'fixed', 'important')
    el.style.setProperty('left', '-20000px', 'important')
    el.style.setProperty('top', '0px', 'important')
    el.style.setProperty('width', '1px', 'important')
    el.style.setProperty('height', '1px', 'important')
    el.style.setProperty('visibility', 'hidden', 'important')
    el.style.setProperty('pointer-events', 'none', 'important')
    el.style.setProperty('z-index', '-1', 'important')
  })
}

function ensureOverlaySkin(): void {
  if (document.getElementById(SKIN_STYLE_ID))
    return
  const style = document.createElement('style')
  style.id = SKIN_STYLE_ID
  style.textContent = SKIN_CSS
  document.head.appendChild(style)
}

export function createDanmakuOverlay(): DanmakuOverlay | null {
  const wrap = findDanmakuWrap()
  if (!wrap)
    return null

  // 定位用的外层：正常状态下它不占位、不影响 B 站布局
  const anchor = wrap.parentElement
  const anchorStyle = anchor?.getAttribute('style') ?? null

  /**
   * ⚠️ 第 135 轮：overlay 路径**没走** `moveDanmakuInto`，所以那里给 header 设的内联样式不会生效。
   * 真机：`.bui-collapse-header` 高度 **720px**（占满整个 overlay），把列表体推到 top=949。
   * 这里在 overlay 创建时单独钉一遍。
   */
  const headerEl = wrap.querySelector<HTMLElement>('.bui-collapse-header')
  if (headerEl) {
    headerEl.style.setProperty('display', 'flex', 'important')
    headerEl.style.setProperty('align-items', 'center', 'important')
    headerEl.style.setProperty('box-sizing', 'border-box', 'important')
    headerEl.style.setProperty('height', '40px', 'important')
    headerEl.style.setProperty('min-height', '40px', 'important')
    headerEl.style.setProperty('max-height', '40px', 'important')
    headerEl.style.setProperty('padding', '0 12px', 'important')
    headerEl.style.setProperty('overflow', 'hidden', 'important')
    for (const svg of Array.from(headerEl.querySelectorAll<SVGElement>('svg'))) {
      svg.style.setProperty('width', '16px', 'important')
      svg.style.setProperty('height', '16px', 'important')
      svg.style.setProperty('max-width', '16px', 'important')
      svg.style.setProperty('max-height', '16px', 'important')
    }
  }

  ensureOverlaySkin()
  // 创建时就清掉同页其它副本，避免「评论」标签下露出灰条
  hideStrayDanmakuWraps(wrap)

  let shown = false
  const prevStyle = {
    position: wrap.style.getPropertyValue('position'),
    top: wrap.style.getPropertyValue('top'),
    left: wrap.style.getPropertyValue('left'),
    width: wrap.style.getPropertyValue('width'),
    height: wrap.style.getPropertyValue('height'),
    zIndex: wrap.style.getPropertyValue('z-index'),
  }

  const sync = (target: HTMLElement): void => {
    const r = target.getBoundingClientRect()
    wrap.style.setProperty('position', 'fixed', 'important')
    wrap.style.setProperty('left', `${Math.round(r.left)}px`, 'important')
    wrap.style.setProperty('top', `${Math.round(r.top)}px`, 'important')
    wrap.style.setProperty('width', `${Math.round(r.width)}px`, 'important')
    wrap.style.setProperty('height', `${Math.round(r.height)}px`, 'important')
    wrap.style.setProperty('z-index', '2147480000', 'important')
    wrap.setAttribute(OVERLAY_ATTR, '')
  }

  let raf = 0
  let target: HTMLElement | null = null
  const loop = (): void => {
    if (!shown || !target)
      return
    sync(target)
    raf = window.requestAnimationFrame(loop)
  }

  return {
    show: (slot: HTMLElement) => {
      if (!wrap.isConnected)
        return
      target = slot
      shown = true
      hideStrayDanmakuWraps(wrap)
      // 先展开，否则 fixed 上去是空白的折叠条
      expandDanmaku(wrap)
      // 第 145 轮：hide() 会把容器藏到视口外，这里必须把可见性恢复回来
      wrap.style.removeProperty('visibility')
      wrap.style.removeProperty('pointer-events')
      sync(slot)
      raf = window.requestAnimationFrame(loop)
    },
    hide: () => {
      shown = false
      target = null
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      wrap.removeAttribute(OVERLAY_ATTR)
      /**
       * 第 145 轮：**不再恢复成文档流里的 static**。
       *
       * 真机问题：切回「评论」标签后，原生折叠条「弹幕列表 ⋮」会重新落回评论区底部，
       * 在评论输入框下方常驻一条 91×23 的空条，既挤占空间又像是渲染残留。
       * 现在统一收进「fixed + 视口外 + visibility:hidden」：容器仍在 DOM、尺寸环境不变
       * （better-scroll 依赖它），但既不占位也不可见；show() 时再恢复。
       */
      wrap.style.setProperty('position', 'fixed', 'important')
      wrap.style.setProperty('left', prevStyle.left || '-20000px', 'important')
      wrap.style.setProperty('top', prevStyle.top || '0px', 'important')
      wrap.style.setProperty('width', prevStyle.width || '1px', 'important')
      wrap.style.setProperty('height', prevStyle.height || '1px', 'important')
      wrap.style.setProperty('visibility', 'hidden', 'important')
      wrap.style.setProperty('pointer-events', 'none', 'important')
      wrap.style.setProperty('z-index', '-1', 'important')
    },
    destroy: () => {
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      wrap.removeAttribute(OVERLAY_ATTR)
      wrap.removeAttribute('style')
      if (anchor && anchorStyle !== null)
        anchor.setAttribute('style', anchorStyle)
    },
  }
}
