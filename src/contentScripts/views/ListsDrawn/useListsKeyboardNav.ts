/**
 * 列表页（历史 / 稍后再看 / 收藏）的 vim 式 j / k 浏览，以及批量选择的 X 开关。
 *
 * # j / k
 *
 * 卡片高亮 / 滚动 / Enter 打开都由 App.vue 的 `useKeyboardCardNavigation` 统一处理
 * （它认得 shadow root 里带 `data-video-card` 的卡片，列表页正好复用 `VideoCard`），
 * 但**方向键之外它不认 j / k**。列表页是典型的长列表浏览场景，用户按 j / k 时
 * 页面毫无反应 —— 属于「提示里没写、但按下去应该有」的心智负担。
 *
 * # X（第 146 轮）
 *
 * 三个列表页统一用 X 进入 / 退出批量选择。它和 j / k 共用同一套「不接管」判定：
 * 输入框 / 可编辑区 / 浮层打开时完全不生效（见 `shortcutGuards`）。
 *
 * # 做法：把 j / k 翻译成 ArrowDown / ArrowUp
 *
 * 不在本模块复制第二份「高亮 + 滚动 + 卡片信息」逻辑，只把按键语义翻译过去，
 * 让全局那套唯一的导航继续工作（高亮属性、`data-bewly-list-card` 的强制渲染、
 * 底部卡片信息条、Enter / Space / W 等动作全部自动一致）。
 *
 * 用 `event.isTrusted` 区分「用户真实按键」与「本 handler 自己派发的合成按键」，
 * 因此不会递归；输入框 / 可编辑区 / 浮层打开时完全不接管。
 */

import { onBeforeUnmount, onMounted } from 'vue'
import { settings } from '~/logic'
import { isOverlayOpen, isTypingContext } from './shortcutGuards'

export interface ListsKeyboardNavOptions {
  /** X：进入 / 退出批量选择（不传则不接管 X） */
  onToggleSelect?: () => void
}

function isJKey(key: string): boolean {
  return key === 'j' || key === 'J'
}

function isKKey(key: string): boolean {
  return key === 'k' || key === 'K'
}

function isXKey(key: string): boolean {
  return key === 'x' || key === 'X'
}

export function useListsKeyboardNav(options: ListsKeyboardNavOptions = {}): void {
  function handleKeydown(event: KeyboardEvent): void {
    // 只处理真实按键：本 handler 派发的合成 ArrowDown/ArrowUp 直接放行给全局导航
    if (!event.isTrusted)
      return
    if (event.defaultPrevented || event.isComposing)
      return
    if (event.ctrlKey || event.metaKey || event.altKey)
      return
    if (event.shiftKey)
      return
    if (isTypingContext(event) || isOverlayOpen())
      return

    // X：批量选择开关（与键盘导航开关无关，属于页面级操作）
    if (isXKey(event.key)) {
      if (!options.onToggleSelect)
        return
      event.preventDefault()
      event.stopPropagation()
      options.onToggleSelect()
      return
    }

    if (!isJKey(event.key) && !isKKey(event.key))
      return
    // 键盘导航被用户关掉 / 正在聚焦浏览：不吞按键（否则 j/k 会静默失效）
    if (!settings.value.keyboardNavEnabled)
      return
    if (document.documentElement.classList.contains('bewly-focus-browse'))
      return

    // 吃掉原始按键，再把等价的方向键交给全局导航（capture 阶段先于全局的冒泡监听）
    event.preventDefault()
    event.stopPropagation()
    window.dispatchEvent(new KeyboardEvent('keydown', {
      key: isJKey(event.key)
        ? 'ArrowDown'
        : 'ArrowUp',
      bubbles: true,
      cancelable: true,
    }))
  }

  onMounted(() => window.addEventListener('keydown', handleKeydown, true))
  onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown, true))
}
