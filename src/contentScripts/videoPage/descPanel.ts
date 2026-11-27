/**
 * 视频页「自绘简介」阶段 3（第 80 轮）。
 *
 * 数据：page-world 桥的 `desc`（完整简介）→ 原生 `#v_desc` 文本兜底。
 * 渲染：`#bewly-desc` 插进 `#v_desc` 容器内部（容器仍是左列直接子元素 → 高度预算不变），
 * 原生 `.basic-desc-info` 隐藏。默认两行摘要 + 「展开」；展开后内容 max-height 受限、内部滚动，
 * 避免撑高 dock 导致播放器跳动。
 */
const DESC_ID = 'bewly-desc'
const DESC_HOST_SELECTOR = '#v_desc'
const NATIVE_DESC_SELECTORS = ['.basic-desc-info', '.desc-info']

let bridgedDesc = ''
let bridgeListening = false
let lastSignature = ''
/**
 * 第 165 轮：简介不再有「展开 / 收起」状态 —— 恒定单行 + hover 浮层全文。
 * 旧的 `expanded` 变量已删除（保留声明会被 lint 判成未使用）。
 */
const hiddenNatives = new Map<HTMLElement, string>()

function onBridgeData(event: Event): void {
  const detail = (event as CustomEvent).detail as { desc?: string, bvid?: string } | null
  if (!detail)
    return
  const desc = typeof detail.desc === 'string'
    ? detail.desc
    : ''
  if (desc === bridgedDesc)
    return
  bridgedDesc = desc
  lastSignature = ''
  syncDescPanel()
}

function startBridge(): void {
  if (bridgeListening)
    return
  window.addEventListener('bewly-video-data', onBridgeData)
  bridgeListening = true
  window.dispatchEvent(new CustomEvent('bewly-video-data-request'))
}

function stopBridge(): void {
  if (!bridgeListening)
    return
  window.removeEventListener('bewly-video-data', onBridgeData)
  bridgeListening = false
}

function readDescFromDom(host: HTMLElement): string {
  for (const selector of NATIVE_DESC_SELECTORS) {
    const node = host.querySelector<HTMLElement>(selector)
    const text = node?.textContent?.trim()
    if (text)
      return text
  }
  // 第 163 轮：兜底不能直接读 host.textContent —— 我们自己的 `#bewly-desc`（含「收起简介」
  // 按钮文案）也在 host 里，会把自己渲染出来的字当成简介读回来（真机出现过简介只剩一个「-」）。
  const clone = host.cloneNode(true) as HTMLElement
  clone.querySelector(`#${DESC_ID}`)?.remove()
  return clone.textContent?.trim() ?? ''
}

function hideNatives(host: HTMLElement): void {
  for (const selector of NATIVE_DESC_SELECTORS) {
    for (const node of Array.from(host.querySelectorAll<HTMLElement>(selector))) {
      if (!hiddenNatives.has(node))
        hiddenNatives.set(node, node.style.display)
      node.style.setProperty('display', 'none', 'important')
    }
  }
}

function restoreNatives(): void {
  for (const [node, display] of hiddenNatives) {
    if (!node.isConnected) {
      hiddenNatives.delete(node)
      continue
    }
    if (display)
      node.style.display = display
    else
      node.style.removeProperty('display')
  }
  hiddenNatives.clear()
}

function renderDesc(host: HTMLElement, desc: string): void {
  let box = host.querySelector<HTMLElement>(`#${DESC_ID}`)
  if (!box) {
    box = document.createElement('div')
    box.id = DESC_ID
    host.insertBefore(box, host.firstChild)
  }
  const signature = desc
  if (signature === lastSignature) {
    hideNatives(host)
    return
  }
  lastSignature = signature
  box.textContent = ''

  /**
   * 第 165 轮：简介改成**单行压缩 + hover 浮层显示全文**。
   *
   * 为什么不再默认展开：简介展开后会把「详情 dock」撑高，dock 是固定高度预算的一部分，
   * 播放器宽度又由 `播放器高度 × 16/9` 反算 —— 简介一长，播放器就被压矮、直接导致
   * **拖动分隔条向右扩评论区时被卡住**（用户反馈）。所以简介占位恒定 1 行，内容走浮层。
   */
  const text = document.createElement('div')
  text.className = 'bvp-desc__text'
  // 保留换行（简介里常用换行分段）
  text.textContent = desc
  text.tabIndex = 0
  text.setAttribute('aria-label', desc)
  box.appendChild(text)

  // 浮层：hover / focus / 点击都显示，位置由 CSS 决定（固定详情区上方）
  const pop = document.createElement('div')
  pop.className = 'bvp-desc__pop'
  pop.setAttribute('role', 'tooltip')
  pop.textContent = desc
  box.appendChild(pop)

  // 浮层用 position: fixed 才能跳出详情区的 overflow 裁剪，所以要自己算位置：
  // 贴在简介行**上方**（空间不足翻到下方），水平与简介行左缘对齐。
  const place = (): void => {
    const r = text.getBoundingClientRect()
    const popH = Math.min(pop.scrollHeight || 160, Math.round(window.innerHeight * 0.46))
    const gap = 8
    const above = r.top - popH - gap >= 8
    const top = above
      ? r.top - popH - gap
      : r.bottom + gap
    pop.style.top = `${Math.round(Math.max(8, Math.min(top, window.innerHeight - popH - 8)))}px`
    const width = Math.min(680, Math.round(window.innerWidth * 0.6))
    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8)
    pop.style.left = `${Math.round(left)}px`
  }
  text.addEventListener('pointerenter', place)
  text.addEventListener('focus', place)
  // 点击也能看（触屏 / 键盘用户）
  text.addEventListener('click', () => {
    place()
    pop.classList.toggle('is-pinned')
  })

  hideNatives(host)
}

/** 首屏 / 切视频时调用；返回 false 表示本次未启用自绘 */
export function syncDescPanel(): boolean {
  const host = document.querySelector<HTMLElement>(DESC_HOST_SELECTOR)
  if (!host) {
    resetDescPanel()
    return false
  }
  /**
   * 第 163 轮：桥里的 `video.desc` 在新版视频页经常只有 "-"（占位），真正的简介文本在原生
   * `.basic-desc-info` 里。之前「桥优先」直接把页面简介渲染成 "-"，所以这里做一次质量判断：
   * 桥里的描述太短（<4 字）就改用 DOM 文本。
   */
  const domDesc = readDescFromDom(host)
  const bridgeDesc = bridgedDesc.trim()
  const desc = bridgeDesc.length > 3
    ? bridgedDesc
    : (domDesc || bridgedDesc)
  if (!desc) {
    resetDescPanel()
    return false
  }
  renderDesc(host, desc)
  return true
}

function resetDescPanel(): void {
  document.getElementById(DESC_ID)?.remove()
  restoreNatives()
  lastSignature = ''
}

export function setupDescPanel(): () => void {
  startBridge()
  syncDescPanel()
  return teardownDescPanel
}

export function teardownDescPanel(): void {
  stopBridge()
  resetDescPanel()
  bridgedDesc = ''
}
