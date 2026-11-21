<script setup lang="ts">
/**
 * 批量操作条（稍后再看 / 历史 / 收藏三页共用）。
 *
 * 三页的文案与结构必须完全一致，所以「已选 N / 全选 / 取消选择 / 执行 / 退出 / 进度 / 结果」
 * 全部收在这一个组件里，页面只传计数、忙碌态、动作文案与提示。
 *
 * # 键盘与可访问性
 *
 * - 根节点是 `role="toolbar"`，按钮全部是原生 `<button>`，Tab 可达、focus-visible 可见；
 * - 挂载期间监听 window 的 Esc（capture 阶段）：输入框 / 浮层打开时不生效，
 *   与 X 快捷键共用同一套判定；
 * - 进度与结果放在 `role="status" aria-live="polite"` 里，读屏能听到「已处理 3/10」；
 * - 写操作在途时所有按钮禁用（防重复提交），动作按钮带 aria-busy。
 */
import { onBeforeUnmount, onMounted } from 'vue'
import { useListsI18n } from '../i18n'
import { isOverlayOpen, isTypingContext } from '../shortcutGuards'

const props = withDefaults(defineProps<{
  /** 已选条数 */
  selectedCount: number
  /** 当前列表是否已全选 */
  allSelected: boolean
  /** 写操作在途 */
  busy: boolean
  /** 在途进度（done / total）；不在途时传 null */
  progress?: { done: number, total: number } | null
  /** 上一轮失败后的结果（成功 N / 失败 M）；全部成功时为 null */
  result?: { removed: number, failed: number } | null
  /** 执行按钮文案（删除所选 / 取消收藏所选） */
  actionLabel: string
  /** 执行中按钮文案（正在删除… / 正在取消收藏…） */
  actionBusyLabel: string
  /** 操作条右侧的用法提示 */
  hint: string
}>(), {
  progress: null,
  result: null,
})

const emit = defineEmits<{
  (e: 'toggleAll'): void
  (e: 'clear'): void
  (e: 'action'): void
  (e: 'exit'): void
}>()

const { tl } = useListsI18n()

/** 状态文案：在途显示进度，失败后显示结果，其余为空 */
const statusText = computed(() => {
  if (props.busy) {
    const done = props.progress?.done ?? 0
    const total = props.progress?.total ?? props.selectedCount
    return tl('batchProgress', { done, total })
  }
  if (props.result && props.result.failed > 0) {
    return tl('batchResultPartial', {
      ok: props.result.removed,
      failed: props.result.failed,
    })
  }
  return ''
})

const statusIsError = computed(() => !props.busy && (props.result?.failed ?? 0) > 0)

/**
 * Esc 退出选择模式。
 *
 * 用 capture 阶段并在浮层 / 输入框里放行：用户正在重命名收藏夹时按 Esc
 * 应该收起重命名框，而不是把整页的选择模式一起关掉。
 */
function handleWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing)
    return
  if (event.defaultPrevented)
    return
  if (isTypingContext(event) || isOverlayOpen())
    return
  event.preventDefault()
  event.stopPropagation()
  emit('exit')
}

onMounted(() => window.addEventListener('keydown', handleWindowKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', handleWindowKeydown, true))
</script>

<template>
  <div
    class="lists-batch-bar"
    :class="{ 'is-busy': busy }"
    role="toolbar"
    :aria-label="tl('batchToolbar')"
  >
    <span class="lists-batch-bar__count" aria-live="polite">
      {{ tl('selectedCount', { count: selectedCount }) }}
    </span>

    <button
      type="button"
      class="lists-batch-bar__btn"
      :disabled="busy || selectedCount === 0"
      @click="emit('toggleAll')"
    >
      {{ allSelected ? tl('deselectAll') : tl('selectAll') }}
    </button>

    <button
      type="button"
      class="lists-batch-bar__btn"
      :disabled="busy || selectedCount === 0"
      @click="emit('clear')"
    >
      {{ tl('batchClear') }}
    </button>

    <button
      type="button"
      class="lists-batch-bar__btn is-danger"
      :class="{ 'is-busy': busy }"
      :disabled="busy || selectedCount === 0"
      :aria-busy="busy"
      @click="emit('action')"
    >
      {{ busy ? actionBusyLabel : actionLabel }}
    </button>

    <span
      v-if="statusText"
      class="lists-batch-bar__status"
      :class="{ 'is-error': statusIsError }"
      role="status"
      aria-live="polite"
    >
      {{ statusText }}
    </span>

    <span class="lists-batch-bar__hint">{{ hint }}</span>

    <button
      type="button"
      class="lists-batch-bar__exit"
      :disabled="busy"
      :aria-label="tl('exitSelect')"
      :title="`${tl('exitSelect')} (Esc)`"
      @click="emit('exit')"
    >
      <span class="i-mingcute:close-line" aria-hidden="true" />
    </button>
  </div>
</template>
