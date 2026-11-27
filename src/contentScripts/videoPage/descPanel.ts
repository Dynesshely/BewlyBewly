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
/** 默认展开：简介直接全文显示（超长内部滚动） */
let expanded = true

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
  const signature = `${desc}|${expanded ? 1 : 0}`
  if (signature === lastSignature) {
    hideNatives(host)
    return
  }
  lastSignature = signature
  box.textContent = ''

  // 第 163 轮：默认**展开显示全文**（用户反馈有足够空间），超长时块内垂直滚动；
  // 「收起」只是把内容折回两行，方便临时让位。
  const text = document.createElement('div')
  text.className = `bvp-desc__text${expanded ? ' is-expanded' : ''}`
  // 保留换行（简介里常用换行分段）
  text.textContent = desc
  box.appendChild(text)

  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'bvp-desc__toggle'
  toggle.textContent = expanded ? '收起简介' : '展开全文'
  toggle.addEventListener('click', (event) => {
    event.stopPropagation()
    expanded = !expanded
    lastSignature = ''
    syncDescPanel()
  })
  box.appendChild(toggle)

  // 文案确实短到不溢出时，隐藏切换按钮（默认展开，避免出现无意义的「收起」）
  requestAnimationFrame(() => {
    if (!toggle.isConnected || toggle.dataset.checked === '1')
      return
    toggle.dataset.checked = '1'
    const overflowing = text.scrollHeight > text.clientHeight + 4
    toggle.hidden = !overflowing && text.scrollHeight < 60
    if (expanded && !overflowing)
      expanded = true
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
  expanded = false
}
