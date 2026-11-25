/**
 * 视频页自绘分享面板（第 159 轮）。
 *
 * 为什么不用原版：点自绘「分享」原来是转发原生 `.video-share` 的 click，
 * 但原生分享弹层是播放器里的 `.bpx-player-share-panel`（实测 `visibility:hidden` 且是空节点，
 * 内容由播放器脚本按需注入），在扩展接管 + 固定布局下经常不出现 —— 用户看到的就是「点了没反应」。
 *
 * 这里改成完全自绘：
 * - 锚定在分享按钮上方（空间不足翻到下方），箭头跟随；
 * - 视频链接 / 嵌入代码两栏，各自一键复制（`navigator.clipboard`，失败回退 `execCommand`）；
 * - 分享目标：微信（复制链接 + 提示）、QQ / 微博 / QQ 空间 / 贴吧（带 URL 模板新标签打开）；
 * - 点击外部 / Esc 关闭并把焦点还给按钮；`role="dialog"` + aria-label。
 */
import { h, render } from 'vue'
import SharePanel from './SharePanel.vue'

const PANEL_HOST_ID = 'bewly-share-panel-host'

let host: HTMLElement | null = null
let vnode: ReturnType<typeof h> | null = null
let anchorEl: HTMLElement | null = null

function ensureHost(): HTMLElement {
  if (host && host.isConnected)
    return host
  host = document.createElement('div')
  host.id = PANEL_HOST_ID
  document.body.appendChild(host)
  return host
}

export interface SharePanelOptions {
  anchor: HTMLElement
  url: string
  title: string
  /** 关闭时回调（焦点归还 / 按钮 aria-expanded 复位） */
  onClose?: () => void
}

export function isSharePanelOpen(): boolean {
  return Boolean(host && host.isConnected && host.childElementCount > 0)
}

export function closeSharePanel(): void {
  if (vnode) {
    render(null, host ?? ensureHost())
    vnode = null
  }
  host?.remove()
  host = null
  const anchor = anchorEl
  anchorEl = null
  anchor?.setAttribute('aria-expanded', 'false')
  try {
    anchor?.focus({ preventScroll: true })
  }
  catch {}
}

export function openSharePanel(options: SharePanelOptions): void {
  const wasOpen = isSharePanelOpen()
  closeSharePanel()
  if (wasOpen)
    return
  anchorEl = options.anchor
  anchorEl.setAttribute('aria-expanded', 'true')
  const mount = ensureHost()
  vnode = h(SharePanel, {
    url: options.url,
    title: options.title,
    anchor: options.anchor,
    onClose: () => {
      closeSharePanel()
      options.onClose?.()
    },
  })
  render(vnode, mount)
}

/** 页面切视频 / 卸载时清理 */
export function teardownSharePanel(): void {
  closeSharePanel()
}
