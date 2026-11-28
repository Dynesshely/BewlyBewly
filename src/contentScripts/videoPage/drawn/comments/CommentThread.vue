<script setup lang="ts">
/**
 * 单条主评论（第 110 轮，自绘）。
 *
 * 结构（自上而下）：
 *   [头像 32 圆] 昵称 · Lv6 · 大会员 · UP 主徽章 · 置顶
 *                正文（pre-wrap 保留换行 / 表情图片 / 图片评论）
 *                时间 · IP 属地 · [UP 主点赞/回复标记] · 👍 点赞按钮
 *                楼中楼预览（接口在主评论里自带的 2 条，不额外请求）
 *                「共 N 条回复」→ **打开评论区的二级页**（第 163 轮；不再内联展开）
 *
 * # 第 163 轮的两处改动
 *
 * 1. 点赞从纯文本改成真按钮：带 aria-pressed / title / disabled（请求中）。
 *    点击只 emit('toggleLike')，**状态与请求全部由 CommentList 统一管**
 *    （列表项与二级页的根评论是同一份数据，父级改一次两处同步）。
 * 2. 「共 N 条回复」由内联展开改成 emit('openReplies')，由 CommentList 切二级页；
 *    本组件不再自己请求楼中楼（fetchReplies 的调用点上移到父级）。
 *
 * # 第 167 轮：新增「回复」按钮
 *
 * 只 emit('reply', item) —— 回复态（root / parent 怎么算、输入框怎么切）全部由父级管：
 * 一级列表里 root = 这条的 rpid；二级页的楼中楼条目回的是「这一楼」，root 用二级页根评论。
 */
import type { CommentItem } from './types'
import { computed } from 'vue'
import { openImageViewer } from '../../imageViewer'
import { fillNamed, fillTemplate, useCommentDrawnI18n } from './i18n'
import { avatarFallback, formatCommentTime, formatCount, splitMessage } from './utils'

const props = defineProps<{
  item: CommentItem
  /** 视频 aid（二级页里打开图片预览等场景保留；楼中楼请求已上移到父级） */
  aid: number
  /** 点赞请求进行中：按钮禁用，避免连点把乐观更新叠成两次 */
  likePending?: boolean
  /**
   * 隐藏楼中楼预览与「共 N 条回复」入口。
   *
   * 二级页里的楼中楼条目用它：它们本身是某一楼的回复，再给一个「共 N 条回复」
   * 会把人引到不存在的下一级（接口没有任意深度的子楼分页）。
   */
  hideReplies?: boolean
}>()

const emit = defineEmits<{
  /** 点击点赞按钮：父级做乐观更新 + 请求 + 失败回滚 */
  (e: 'toggleLike', item: CommentItem): void
  /** 点击「共 N 条回复」：父级切到二级页 */
  (e: 'openReplies', item: CommentItem): void
  /** 点击「回复」：父级切换输入框的回复态（第 167 轮） */
  (e: 'reply', item: CommentItem): void
}>()

const { t } = useCommentDrawnI18n()

/** 第 155 轮：评论图片在当前页面内预览（带正文、缩放/旋转/切换），不再新标签打开 */
function openPictures(index: number): void {
  openImageViewer({
    urls: props.item.pictures,
    index,
    caption: props.item.message,
  })
}

/** 预览条数：接口在主评论里自带 2-3 条，只展示前 2 条（与需求一致） */
const previewReplies = computed(() => props.item.replies.slice(0, 2))

/** 「共 N 条回复」里的 N */
const replyTotal = computed(() => {
  if (props.item.rcount > 0)
    return props.item.rcount
  return props.item.replies.length
})

/** 正文片段（文本 + 表情图片） */
const segments = computed(() => splitMessage(props.item.message, props.item.emote))

const likeText = computed(() => formatCount(props.item.like))
const timeText = computed(() => formatCommentTime(props.item.ctime, t.value.time))
const repliesLabel = computed(() => fillTemplate(t.value.repliesCount, replyTotal.value))

/**
 * 点赞按钮的 title / aria-label：已赞说「取消点赞」，未赞说「点赞」，并带上当前数字。
 * 只靠 emoji 传达语义对读屏器不友好，必须给文字。
 */
const likeTitle = computed(() => {
  const action = props.item.liked
    ? t.value.likeRemove
    : t.value.likeAdd
  return likeText.value
    ? fillNamed(t.value.likeTitleWithCount, { action, count: likeText.value })
    : action
})

function onLike(): void {
  if (props.likePending)
    return
  emit('toggleLike', props.item)
}

function onOpenReplies(): void {
  emit('openReplies', props.item)
}

/** 回复按钮的无障碍名称：「回复 @某某」 */
const replyAria = computed(() => fillNamed(t.value.replyTo, {
  name: props.item.uname || t.value.anonymous,
}))

function onReply(): void {
  emit('reply', props.item)
}
</script>

<template>
  <article class="bcd-thread" :class="{ 'is-up': item.isUp }" :data-rpid="item.rpid">
    <div class="bcd-thread__avatar">
      <img
        v-if="item.avatar"
        class="bcd-thread__avatar-img"
        :src="item.avatar"
        :alt="item.uname"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
      <span v-else class="bcd-thread__avatar-fallback" aria-hidden="true">{{ avatarFallback(item.uname) }}</span>
    </div>

    <div class="bcd-thread__main">
      <div class="bcd-thread__head">
        <span class="bcd-thread__name" :title="item.uname">{{ item.uname || t.anonymous }}</span>
        <span v-if="item.level > 0" class="bcd-thread__level">Lv{{ item.level }}</span>
        <span v-if="item.vip" class="bcd-thread__vip">{{ t.vipBadge }}</span>
        <span v-if="item.isUp" class="bcd-thread__badge bcd-thread__badge--up">{{ t.upBadge }}</span>
        <span v-if="item.isTop" class="bcd-thread__badge">{{ t.topBadge }}</span>
      </div>

      <div class="bcd-thread__text">
        <template v-for="(segment, index) in segments" :key="index">
          <img
            v-if="segment.type === 'emote' && segment.url"
            class="bcd-thread__emote"
            :src="segment.url"
            :alt="segment.value"
            loading="lazy"
            referrerpolicy="no-referrer"
          >
          <span v-else>{{ segment.value }}</span>
        </template>
      </div>

      <div
        v-if="item.pictures.length"
        class="bcd-thread__pictures"
        :class="item.pictures.length === 1 ? 'bcd-thread__pictures--single' : 'bcd-thread__pictures--multi'"
      >
        <button
          v-for="(src, index) in item.pictures"
          :key="index"
          type="button"
          class="bcd-thread__picture"
          :aria-label="`${t.picturesPreview} ${index + 1} / ${item.pictures.length}`"
          @click="openPictures(index)"
        >
          <img :src="src" alt="" loading="lazy" referrerpolicy="no-referrer">
        </button>
      </div>

      <div class="bcd-thread__meta">
        <span v-if="timeText" class="bcd-thread__time">{{ timeText }}</span>
        <span v-if="item.location" class="bcd-thread__location">{{ item.location }}</span>
        <span v-if="item.upLiked" class="bcd-thread__flag">{{ t.upLiked }}</span>
        <span v-if="item.upReplied" class="bcd-thread__flag">{{ t.upReplied }}</span>
        <span class="bcd-thread__spacer" />
        <!--
          第 167 轮：回复按钮。root / parent 由父级按「一级列表 vs 二级页」算，
          这里只带上被回复条目的 rpid 与昵称。
        -->
        <button
          type="button"
          class="bcd-thread__reply-btn"
          :aria-label="replyAria"
          :title="replyAria"
          :data-rpid="item.rpid"
          data-bcd-reply
          @click="onReply"
        >
          {{ t.reply }}
        </button>
        <!--
          第 163 轮：点赞从 <span> 变成真按钮。
          - aria-pressed 表达「已赞 / 未赞」两态；
          - title / aria-label 说明点下去会发生什么（避免只靠 emoji 传达语义）；
          - disabled 由父级 likePending 控制，防连点叠乐观更新。
        -->
        <button
          type="button"
          class="bcd-thread__like"
          :class="{ 'is-active': item.liked }"
          :aria-pressed="item.liked ? 'true' : 'false'"
          :aria-label="likeTitle"
          :title="likeTitle"
          :disabled="Boolean(likePending)"
          :data-rpid="item.rpid"
          data-bcd-like
          @click="onLike"
        >
          <span class="bcd-thread__like-icon" aria-hidden="true">👍</span>
          <span v-if="likeText" class="bcd-thread__like-count">{{ likeText }}</span>
        </button>
      </div>

      <!-- 楼中楼预览：接口自带，不额外请求（二级页里的楼中楼条目不再显示预览） -->
      <ul v-if="!hideReplies && previewReplies.length" class="bcd-thread__replies">
        <li v-for="reply in previewReplies" :key="reply.rpid" class="bcd-thread__reply">
          <span class="bcd-thread__reply-name">{{ reply.uname }}</span>
          <span class="bcd-thread__reply-colon">：</span>
          <span class="bcd-thread__reply-text">{{ reply.message }}</span>
        </li>
      </ul>

      <!--
        第 163 轮：「共 N 条回复」不再内联展开（长楼会把整个列表撑爆），
        改为交给 CommentList 切二级页。data-rpid 供父级记录位置 / 返回时恢复焦点。
      -->
      <button
        v-if="!hideReplies && replyTotal > 0"
        type="button"
        class="bcd-thread__more"
        :data-rpid="item.rpid"
        :title="repliesLabel"
        data-bcd-open-replies
        @click="onOpenReplies"
      >
        {{ repliesLabel }}
      </button>
    </div>
  </article>
</template>

<style scoped>
/* 第 147 轮：评论区排版 —— 更大的呼吸感、悬停反馈、楼中楼不再是一整块灰底 */
.bcd-thread {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 14px 6px;
  border-bottom: 1px solid color-mix(in oklab, var(--bew-fill-1) 80%, transparent);
  border-radius: 8px;
  transition: background-color 0.15s ease;
}

.bcd-thread:hover {
  background: color-mix(in oklab, var(--bew-fill-1) 55%, transparent);
}

.bcd-thread:last-child {
  border-bottom: 0;
}

.bcd-thread.is-up {
  background: color-mix(in srgb, var(--bew-theme-color, hsl(195 100% 42%)) 4%, transparent);
}

.bcd-thread__avatar {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 36px;
  height: 36px;
  overflow: hidden;
  font-size: 13px;
  color: var(--bew-text-3);
  background: var(--bew-fill-1);
  border-radius: 50%;
}

.bcd-thread__avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  /* 双保险：容器已 overflow:hidden + border-radius，但 B 站全局 img 规则
     可能把 overflow 裁切干掉，这里给图片自己也加圆角 */
  border-radius: 50%;
}

.bcd-thread__avatar-fallback {
  line-height: 1;
}

.bcd-thread__main {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.bcd-thread__head {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.bcd-thread__name {
  max-width: 100%;
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  color: var(--bew-text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bcd-thread__level,
.bcd-thread__badge,
.bcd-thread__vip {
  flex: 0 0 auto;
  padding: 0 4px;
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  color: var(--bew-text-3);
  background: var(--bew-fill-1);
  border-radius: 3px;
}

.bcd-thread__vip {
  color: var(--bew-theme-color, hsl(340 70% 68%));
}

.bcd-thread__badge--up {
  color: #fff;
  background: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
}

.bcd-thread__text {
  font-size: 14px;
  line-height: 1.72;
  color: var(--bew-text-1);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.bcd-thread__emote {
  display: inline-block;
  width: 20px;
  height: 20px;
  vertical-align: text-bottom;
}

/**
 * 评论图片。
 *
 * ⚠️ 第 112 轮修：原来写的是 `repeat(auto-fill, minmax(88px, 1fr))`，
 * 单图时会撑满整行（实测一张图占满 566px 宽的整条评论区，用户截图里的
 * GTA6 logo 就是这个问题）。改成：
 *   - 单图：最大 320px，高度上限 240px（object-fit: cover）
 *   - 多图：网格，容器最大 480px
 */
.bcd-thread__pictures {
  display: grid;
  gap: 8px;
  margin-top: 6px;
}

.bcd-thread__pictures--single {
  grid-template-columns: minmax(0, 320px);
}

.bcd-thread__pictures--multi {
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  max-width: 480px;
}

.bcd-thread__picture {
  display: block;
  overflow: hidden;
  border-radius: 6px;
  background: var(--bew-fill-1);
}

.bcd-thread__picture img {
  display: block;
  width: 100%;
  max-height: 240px;
  object-fit: cover;
  border-radius: 6px;
}

.bcd-thread__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  font-size: 12px;
  color: var(--bew-text-3);
}

.bcd-thread__spacer {
  flex: 1 1 auto;
}

/**
 * 点赞按钮（第 163 轮）。
 *
 * B 站全局 CSS 会给 button 塞背景 / 边框（第 112 轮「共 N 条回复」被渲染成白方块
 * 即此原因），所以这里的关键属性都带 !important。
 * 激活态只换主题色（不加动画），prefers-reduced-motion 下连过渡也去掉。
 */
/**
 * 回复按钮（第 167 轮）。
 *
 * 与点赞按钮同口径：B 站全局 button 样式会塞背景 / 边框，关键属性带 !important。
 */
/**
 * 第 168 轮：类名从 `.bcd-thread__reply` 改为 `.bcd-thread__reply-btn`。
 *
 * 原来按钮和「楼中楼条目」共用同一个类名，按钮的 `display: inline-flex` +
 * `height: 20px` + `line-height: 1` 把每条楼中楼压成 20px 高、正文互相重叠
 * （用户截图里的「子评论挤在一起」）。
 */
.bcd-thread__reply-btn {
  display: inline-flex;
  gap: 4px;
  align-items: center;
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

.bcd-thread__reply-btn:hover {
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%))) !important;
  background: var(--bew-fill-1) !important;
}

.bcd-thread__like {
  display: inline-flex;
  gap: 4px;
  align-items: center;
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

.bcd-thread__like:hover:not(:disabled) {
  color: var(--bew-text-1) !important;
  background: var(--bew-fill-1) !important;
}

/* 已赞：主题色（数字也一起变，避免只有 emoji 变色） */
.bcd-thread__like.is-active,
.bcd-thread__like.is-active .bcd-thread__like-count {
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%))) !important;
}

.bcd-thread__like-icon {
  font-size: 12px;
  filter: grayscale(1);
}

.bcd-thread__like.is-active .bcd-thread__like-icon {
  filter: none;
}

.bcd-thread__like-count {
  font-variant-numeric: tabular-nums;
}

.bcd-thread__like:disabled {
  cursor: progress;
  opacity: 0.6;
}

.bcd-thread__like:focus-visible,
.bcd-thread__reply-btn:focus-visible,
.bcd-thread__more:focus-visible {
  outline: 2px solid var(--bew-theme-color, hsl(195 100% 42%));
  outline-offset: 2px;
}

.bcd-thread__flag {
  padding: 0 4px;
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%)));
  background: var(--bew-fill-1);
  border-radius: 3px;
}

/**
 * 第 168 轮：楼中楼条目明确「一行一条、可换行」。
 *
 * 之前条目被误套上按钮样式（见上）导致压成 20px 高、正文重叠；现在：
 * - 列表纵向排列 + 6px 间距；
 * - 每条 `display: block`、`line-height: 1.6`、`white-space: pre-wrap`；
 * - 名字 / 冒号 / 正文在同一行内自然换行（inline 元素，不用 flex，避免长文本被压成单行）。
 */
.bcd-thread__replies {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--bew-text-2);
  list-style: none;
  width: fit-content;
  max-width: 100%;
  background: color-mix(in oklab, var(--bew-fill-1) 70%, transparent);
  border-left: 2px solid color-mix(in oklab, var(--bew-theme-color, #00a1d6) 32%, transparent);
  border-radius: 0 8px 8px 0;
}

.bcd-thread__reply {
  display: block;
  min-height: 0;
  line-height: 1.6;
  overflow-wrap: anywhere;
  white-space: normal;
}

.bcd-thread__reply-name {
  color: var(--bew-text-2);
}

.bcd-thread__reply-colon {
  color: var(--bew-text-3);
}

.bcd-thread__reply-text {
  color: var(--bew-text-1);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/**
 * 「共 N 条回复」/ 链接按钮。
 *
 * ⚠️ 第 112 轮修：B 站全局 CSS 给 `button` 设了背景/边框，把这里的
 * `background: none; border: 0` 覆盖掉，用户截图里「共 419 条回复」渲染成
 * 一块白色实心方块。这三个属性加 !important 压回去（只影响本组件的这两个类）。
 */
.bcd-thread__more {
  align-self: flex-start;
  padding: 0 !important;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.6;
  color: var(--bew-theme-color, var(--bew-bili-blue, hsl(195 100% 42%))) !important;
  cursor: pointer;
  background: transparent !important;
  background-image: none !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  outline: none;
}

.bcd-thread__more:hover {
  text-decoration: underline;
}

@media (prefers-reduced-motion: reduce) {
  .bcd-thread,
  .bcd-thread__like,
  .bcd-thread__reply-btn {
    transition: none;
  }
}
</style>
