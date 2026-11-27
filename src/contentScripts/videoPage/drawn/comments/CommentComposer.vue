<script setup lang="ts">
/**
 * 自绘评论输入框（第 110 轮，第 155 轮重做视觉）。
 *
 * # 为什么必须自绘（真机实测，2026-11-19）
 *
 * 本轮原始设计是「隐藏原生列表、保留原生输入框」。但真机验证表明扩展接管后
 * **原生 `bili-comments` 从未挂载**，页面上没有任何发评论入口。
 * 所以自绘层提供自己的输入框：已登录 → 头像 + 自适应 textarea + 字数 + 发布（Ctrl/⌘+Enter）；
 * 未登录 / 读不到 csrf → 「登录后可以发评论」+ 去登录。
 *
 * 数据走 `/x/v2/reply/add`（需要 cookie 里的 `bili_jct`）。
 *
 * # 第 155 轮重做（用户反馈「发送区看起来还是原生的」）
 *
 * 旧版是一块裸 textarea：浏览器默认 resize 手柄、灰底、没有作者身份感。
 * 现在改成「卡片 + 自己的头像 + 透明自适应输入 + 右下角胶囊按钮」，
 * 并把原生 resize 手柄关掉（用户看起来像没接管）。
 */
import type { CommentTarget } from './fetcher'
import type { CommentItem } from './types'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { addComment, fetchSelfProfile, MAX_COMMENT_LENGTH } from './fetcher'
import { fillNamed, useCommentDrawnI18n } from './i18n'

/** 回复态目标：`root` 是整楼根（主评论 rpid）；回复主评论自己时 rpid === root */
export interface ComposerReplyTo {
  /** 被回复那条的 rpid（楼中楼条目的 parent） */
  rpid: string
  /** 被回复者的昵称（占位文案用） */
  name: string
  /** 整楼根评论 rpid（楼中楼条目的 root） */
  root: string
}

const props = defineProps<{
  aid: number
  /**
   * 回复态（第 167 轮）。
   *
   * null → 发主评论；非 null → 走楼中楼（`root` / `parent`）。
   * 二级页（楼中楼）里由 CommentList 恒给一个「回复根评论」的目标，
   * 用户点某条楼中楼的「回复」时换成那条。
   */
  replyTo?: ComposerReplyTo | null
  /**
   * 回复态是否可取消（默认 true）。
   *
   * 二级页（楼中楼）里输入框的「回复楼主」是这一页的**基线态**而不是用户选的回复目标，
   * 取消它没有意义（取消完还是它），所以父级在那里传 false，把「取消回复」藏起来。
   */
  canCancelReply?: boolean
}>()

const emit = defineEmits<{
  /** 发表成功：把新评论交给列表本地插入（不等下一次刷新） */
  (e: 'posted', payload: { rpid: string, item: CommentItem | null, target: CommentTarget | null }): void
  /**
   * 用户点「取消回复」：退出回复态。
   *
   * 事件名按本轮约定写成 kebab-case（`cancel-reply`），与 DOM 上的
   * `data-bcd-cancel-reply` / 模板里的 `@cancel-reply` 保持同一套叫法；
   * 仓库其余事件是 camelCase，这里显式豁免命名规则。
   */
  (e: 'cancel-reply'): void
}>()

const { t } = useCommentDrawnI18n()

const value = ref('')
const submitting = ref(false)
const errorText = ref('')
const loggedIn = ref(false)
const ready = ref(false)
const avatar = ref('')
const uname = ref('')
const focused = ref(false)
const textareaRef = ref<HTMLTextAreaElement | null>(null)

const countText = computed(() => `${value.value.length}/${MAX_COMMENT_LENGTH}`)
const canSubmit = computed(() => Boolean(value.value.trim()) && !submitting.value)
const nearLimit = computed(() => value.value.length > MAX_COMMENT_LENGTH - 100)
const initial = computed(() => (uname.value || '?').slice(0, 1).toUpperCase())

/** 是否处于回复态（第 167 轮） */
const replying = computed(() => Boolean(props.replyTo?.rpid))
/** 被回复者昵称（空时退回匿名） */
const replyName = computed(() => props.replyTo?.name || t.value.anonymous)
/** 回复态提示条 / 占位文案 */
const replyLabel = computed(() => fillNamed(t.value.replyTo, { name: replyName.value }))
/** 输入框占位：回复态说「回复 @某某」，否则沿用「发一条友善的评论」 */
const placeholderText = computed(() => replying.value
  ? replyLabel.value
  : t.value.composerPlaceholder)

onMounted(async () => {
  const self = await fetchSelfProfile()
  loggedIn.value = Boolean(self)
  avatar.value = self?.face ?? ''
  uname.value = self?.uname ?? ''
  ready.value = true
  resize()
  window.addEventListener('resize', resize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', resize)
})

/** 自适应高度：2~8 行之间，避免把评论区挤没 */
function resize(): void {
  void nextTick(() => {
    const el = textareaRef.value
    if (!el)
      return
    el.style.height = 'auto'
    const line = 20
    const max = line * 8
    el.style.height = `${Math.min(max, Math.max(line * 2, el.scrollHeight))}px`
  })
}

watch(value, () => {
  // 用户重新输入就撤掉上一条错误文案，避免「已经改过了还挂着旧报错」
  if (errorText.value)
    errorText.value = ''
  resize()
})

// 进入 / 切换回复态：清掉上一条的错误文案，并把输入框聚焦（不滚动页面）
watch(() => props.replyTo?.rpid, (next, prev) => {
  if (next === prev)
    return
  errorText.value = ''
  if (next)
    textareaRef.value?.focus({ preventScroll: true })
})

async function submit(): Promise<void> {
  if (!canSubmit.value)
    return
  submitting.value = true
  errorText.value = ''
  // 提交时把回复目标拍成快照：请求期间 props 可能被上游清空 / 改成别的目标
  const target: CommentTarget | null = replying.value && props.replyTo
    ? {
        root: String(props.replyTo.root),
        parent: String(props.replyTo.rpid),
      }
    : null
  const result = await addComment(props.aid, value.value, target ?? undefined)
  submitting.value = false
  if (!result.ok) {
    // 失败保留输入与回复态，只显示错误文案
    errorText.value = result.message || t.value.errorTitle
    return
  }
  value.value = ''
  resize()
  emit('posted', { rpid: result.rpid, item: result.item, target })
}

/** 「取消回复」：退出回复态（保留已输入的正文，避免用户白打一段字） */
function onCancelReply(): void {
  // 事件名按本轮约定是 kebab-case（见 emit 声明处的说明），显式豁免命名规则
  // eslint-disable-next-line vue/custom-event-name-casing
  emit('cancel-reply')
  textareaRef.value?.focus({ preventScroll: true })
}

/** 供父级调用：把焦点放进输入框（点「回复」后直接开打，不滚动页面） */
function focusInput(): void {
  textareaRef.value?.focus({ preventScroll: true })
}

defineExpose({ focusInput })

/** Ctrl / ⌘ + Enter 快捷发布 */
function onKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault()
    void submit()
  }
}
</script>

<template>
  <!--
    第 167 轮：`data-bcd-composer` 是「输入框存在」的稳定断言点；
    `is-replying` 是回复态的视觉态（左侧 2px 主题色竖线 + 提示条）。
  -->
  <form
    class="bcd-compose"
    :class="{ 'is-focused': focused, 'is-replying': replying }"
    :data-bcd-replying="replying ? '1' : '0'"
    data-bcd-composer
    @submit.prevent="submit"
  >
    <template v-if="!ready">
      <span class="bcd-compose__hint">{{ t.loadingMore }}</span>
    </template>

    <template v-else-if="loggedIn">
      <div class="bcd-compose__avatar" :title="uname">
        <img
          v-if="avatar" :src="avatar" alt="" loading="lazy" referrerpolicy="no-referrer"
          @error="avatar = ''"
        >
        <span v-else aria-hidden="true">{{ initial }}</span>
      </div>

      <div class="bcd-compose__main">
        <!-- 回复态提示条：文案 + 取消（二级页里恒显示「回复 @楼主」） -->
        <div v-if="replying" class="bcd-compose__reply" data-bcd-reply-state>
          <span class="bcd-compose__reply-text" :title="replyLabel">{{ replyLabel }}</span>
          <button
            v-if="canCancelReply !== false"
            type="button"
            class="bcd-compose__reply-cancel"
            :title="t.cancelReply"
            :aria-label="t.cancelReply"
            data-bcd-cancel-reply
            @click="onCancelReply"
          >
            {{ t.cancelReply }}
          </button>
        </div>
        <textarea
          ref="textareaRef"
          v-model="value"
          class="bcd-compose__input"
          rows="2"
          :maxlength="MAX_COMMENT_LENGTH"
          :placeholder="placeholderText"
          @focus="focused = true"
          @blur="focused = false"
          @keydown="onKeydown"
        />
        <div class="bcd-compose__row">
          <span class="bcd-compose__count" :class="{ 'is-near-limit': nearLimit }">{{ countText }}</span>
          <span v-if="errorText" class="bcd-compose__error" role="alert">{{ errorText }}</span>
          <button type="submit" class="bcd-compose__submit" :disabled="!canSubmit">
            {{ submitting ? t.composerSubmitting : t.composerSubmit }}
          </button>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="bcd-compose__avatar bcd-compose__avatar--guest" aria-hidden="true">
        <span class="i-mingcute:user-3-line" />
      </div>
      <div class="bcd-compose__main bcd-compose__main--guest">
        <span class="bcd-compose__hint">{{ t.composerLoginHint }}</span>
        <a class="bcd-compose__link" href="https://passport.bilibili.com/login" target="_blank" rel="noreferrer noopener">
          {{ t.composerLogin }}
        </a>
      </div>
    </template>
  </form>
</template>

<style scoped>
/**
 * 底部发送区（第 155 轮重做）。
 *
 * 结构：卡片（作者头像 + 输入 + 底部行）。仍然 sticky 贴底，
 * 背景用不透明 --bew-bg，避免下方评论透出来。
 */
.bcd-compose {
  position: sticky;
  bottom: 0;
  z-index: 2;
  display: flex;
  flex: 0 0 auto;
  gap: 10px;
  align-items: flex-start;
  margin: 0 12px;
  padding: 10px;
  background: var(--bew-elevated, #fff);
  border: 1px solid var(--bew-border-color);
  border-radius: var(--bew-radius, 10px);
  box-shadow: var(--bew-shadow-1);
  /*
   * ⚠️ 这里**不要**把 border-color 放进 transition（第 167 轮实测）：
   * 页面 hidden（后台标签 / 窗口被遮挡）时 CSS transition 不推进，回复态的左边框
   * 会一直停在过渡起点（computed 读到默认灰色），截图里竖线就「没变色」。
   * 只保留阴影过渡，边框颜色切换走即时值。
   */
  transition: box-shadow 0.16s ease;
}

.bcd-compose.is-focused {
  border-color: color-mix(in oklab, var(--bew-theme-color, #00a1d6) 45%, var(--bew-border-color));
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--bew-theme-color, #00a1d6) 14%, transparent);
}

/**
 * 回复态（第 167 轮）：左侧 2px 主题色竖线 + 顶部提示条，和「发主评论」一眼可分。
 *
 * 竖线用 border 而不是伪元素：卡片的边框是 1px，这里只把左边加粗换色，
 * 高度自动跟随内容（提示条 + 自适应 textarea），不用算尺寸。
 *
 * ⚠️ 必须写在 `.is-focused` **之后**，并且显式给 `border-left-*`：
 * `.is-focused` 里的 `border-color` 简写会把左边框颜色一起改掉（实测真机截图上
 * 竖线变成了默认灰色）。两条选择器特异性相同，靠顺序决出胜负。
 */
.bcd-compose.is-replying,
.bcd-compose.is-replying.is-focused {
  border-left-width: 2px;
  border-left-style: solid;
  border-left-color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
}

.bcd-compose__reply {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  padding: 2px 2px 4px;
  border-bottom: 1px dashed color-mix(in oklab, var(--bew-theme-color, #00a1d6) 28%, transparent);
}

.bcd-compose__reply-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  font-weight: 600;
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* B 站全局 button 样式会塞背景 / 边框：这里的关键属性带 !important（与点赞按钮同口径） */
.bcd-compose__reply-cancel {
  flex: 0 0 auto;
  height: 20px;
  padding: 0 6px;
  font-size: 12px;
  line-height: 1;
  color: var(--bew-text-3) !important;
  cursor: pointer;
  background: transparent !important;
  background-image: none !important;
  border: 0 !important;
  border-radius: 10px !important;
  box-shadow: none !important;
  transition:
    color 0.15s ease,
    background-color 0.15s ease;
}

.bcd-compose__reply-cancel:hover {
  color: var(--bew-text-1) !important;
  background: var(--bew-fill-1) !important;
}

.bcd-compose__reply-cancel:focus-visible {
  outline: 2px solid var(--bew-theme-color, hsl(195 100% 42%));
  outline-offset: 2px;
}

.bcd-compose__avatar {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 34px;
  height: 34px;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  color: #fff;
  background: var(--bew-theme-color, #00a1d6);
  border-radius: 50%;
}

.bcd-compose__avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
}

.bcd-compose__avatar--guest {
  font-size: 16px;
  color: var(--bew-text-3);
  background: var(--bew-fill-1);
}

.bcd-compose__main {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.bcd-compose__main--guest {
  flex-direction: row;
  gap: 8px;
  align-items: center;
  min-height: 34px;
}

.bcd-compose__input {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 8px;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.6;
  color: var(--bew-text-1);
  resize: none;
  background: transparent;
  border: 0;
  border-radius: 8px;
  outline: none;
}

.bcd-compose__input::placeholder {
  color: var(--bew-text-3);
}

.bcd-compose__row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.bcd-compose__count {
  font-size: 12px;
  color: var(--bew-text-3);
  font-variant-numeric: tabular-nums;
}

.bcd-compose__count.is-near-limit {
  color: var(--bew-theme-color, #00a1d6);
}

.bcd-compose__error {
  flex: 1 1 auto;
  font-size: 12px;
  color: var(--bew-theme-color, hsl(0 70% 60%));
}

.bcd-compose__submit {
  height: 28px;
  padding: 0 16px;
  margin-left: auto;
  font-size: 12.5px;
  color: #fff;
  cursor: pointer;
  background: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
  border: 0;
  border-radius: 14px;
}

.bcd-compose__submit:hover:not(:disabled) {
  filter: brightness(1.06);
}

.bcd-compose__submit:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.bcd-compose__hint {
  font-size: 12.5px;
  color: var(--bew-text-3);
}

.bcd-compose__link {
  font-size: 12.5px;
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
}

@media (prefers-reduced-motion: reduce) {
  .bcd-compose,
  .bcd-compose__reply-cancel {
    transition: none;
  }
}
</style>
