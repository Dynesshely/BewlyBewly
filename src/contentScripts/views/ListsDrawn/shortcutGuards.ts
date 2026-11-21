/**
 * 列表页快捷键的「不该接管」判定（j / k / x / Esc 共用）。
 *
 * 两种场景必须放行给页面 / 浏览器：
 * 1. 输入态：过滤框、收藏夹重命名输入框、contenteditable —— 按 x 是在打字，不是快捷键；
 * 2. 浮层打开：设置窗、命令面板、快捷键说明、iframe 抽屉 —— 浮层有自己的 Esc / 按键语义。
 *
 * 与 App.vue 的 hasShadowOverlay 口径保持一致（列表页渲染在 #bewly 的 shadow root 里）。
 */

/**
 * 浮层选择器（与 App.vue 的 hasShadowOverlay 一致）。
 *
 * 额外补一个列表页自己的「本页快捷键」说明面板 `.bewly-list-help`：
 * App.vue 只认识全局那套浮层，而这里必须让 X / Esc 在说明面板打开时也让位，
 * 否则按 Esc 想关面板会顺手把整页的选择模式一起退掉。
 */
const OVERLAY_SELECTOR = '.dialog, #settings-window, .command-palette-mask, .keyboard-help-mask, .bewly-iframe-drawer, .bewly-list-help'

/** 事件路径上是否有输入态元素（穿透 shadow DOM 的 composedPath） */
export function isTypingContext(event: KeyboardEvent): boolean {
  const path = typeof event.composedPath === 'function'
    ? event.composedPath()
    : []
  for (const node of path) {
    if (!(node instanceof HTMLElement))
      continue
    if (node.isContentEditable || node.matches?.('input, textarea, select'))
      return true
  }
  const active = document.activeElement as HTMLElement | null
  return Boolean(active && active !== document.body && active.matches?.('input, textarea, select, [contenteditable="true"]'))
}

/** 是否有浮层打开 */
export function isOverlayOpen(): boolean {
  const root = document.querySelector('#bewly')?.shadowRoot
  return Boolean(root?.querySelector(OVERLAY_SELECTOR))
}

/** 聚焦元素是否在列表操作条内部（Esc 由操作条自己处理，避免和全局 Esc 抢） */
export function isInsideBatchBar(event: KeyboardEvent): boolean {
  return event.composedPath().some(node => node instanceof HTMLElement && node.classList?.contains('lists-batch-bar'))
}
