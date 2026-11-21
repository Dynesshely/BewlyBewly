<script setup lang="ts">
import { useFeedbackMessages } from './i18n'
/**
 * 统一的图片加载失败占位（第 19 轮）。
 *
 * 由 `Picture.vue` 在 `<img>` error 后渲染，也可以单独用于自定义图片（如灯箱）。
 * 设计约束：
 * - 占位填充父容器（宽高 100%），父容器尺寸由调用方决定 —— 不改变原图占位，避免布局跳动；
 * - 虚线边框 + 图标，图标按媒体类型区分（图片 / 视频 / 头像）；
 * - 纯 CSS，无动画 / 无网络请求（reduced-motion 天然兼容）；
 * - 颜色只用 --bew-*：暗色下自动适配，prefers-contrast / forced-colors 下加深边界；
 * - 可读性：`role="img"` + `aria-label`，读屏能读到「图片加载失败」而不是空白。
 */
const props = withDefaults(defineProps<{
  /** 媒体类型：决定图标与默认无障碍文案 */
  kind?: 'image' | 'video' | 'avatar'
  /** 可选文字（小尺寸场景建议不传，只显示图标） */
  text?: string
  /** 自定义无障碍名称 */
  ariaLabel?: string
}>(), {
  kind: 'image',
  text: '',
  ariaLabel: '',
})

const KIND_ICON: Record<'image' | 'video' | 'avatar', string> = {
  image: 'i-mingcute:image-line',
  video: 'i-mingcute:video-line',
  avatar: 'i-mingcute:user-3-line',
}

const messages = useFeedbackMessages()

/** 默认无障碍名称按 module i18n 的四种语言取，调用方传 ariaLabel 时优先用调用方的 */
const kindLabels = computed<Record<'image' | 'video' | 'avatar', string>>(() => ({
  image: messages.value.imageFallback,
  video: messages.value.videoFallback,
  avatar: messages.value.avatarFallback,
}))

const fallbackLabel = computed(() => props.ariaLabel || kindLabels.value[props.kind])
</script>

<template>
  <span
    class="bewly-image-fallback"
    :class="[`is-${kind}`, { 'has-text': Boolean(text) }]"
    role="img"
    :aria-label="fallbackLabel"
  >
    <span class="bewly-image-fallback__icon" :class="KIND_ICON[kind]" aria-hidden="true" />
    <span v-if="text" class="bewly-image-fallback__text">{{ text }}</span>
  </span>
</template>

<style scoped lang="scss">
.bewly-image-fallback {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 100%;
  overflow: hidden;
  color: var(--bew-text-3);
  text-align: center;
  /* 柔和渐变 + 主题色微光：空图位不再是一块生硬的灰底或虚线框 */
  background:
    radial-gradient(
      120% 90% at 18% 0%,
      color-mix(in oklab, var(--bew-theme-color-60) 12%, transparent),
      transparent 62%
    ),
    linear-gradient(160deg, var(--bew-fill-1), var(--bew-fill-2));
  border: 1px solid color-mix(in oklab, var(--bew-border-color) 55%, transparent);
  border-radius: inherit;
}

/* 斜向柔光，给大面积占位一点材质感（纯装饰，不响应交互） */
.bewly-image-fallback::after {
  position: absolute;
  inset: 0;
  pointer-events: none;
  content: "";
  background: linear-gradient(
    115deg,
    transparent 38%,
    color-mix(in oklab, var(--bew-text-1) 4%, transparent) 50%,
    transparent 62%
  );
}

.bewly-image-fallback__icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  font-size: 20px;
  line-height: 1;
  color: var(--bew-text-2);
  background: color-mix(in oklab, var(--bew-bg) 62%, transparent);
  border-radius: 50%;
  box-shadow: 0 1px 2px rgb(0 0 0 / 10%);
}

.bewly-image-fallback.is-avatar .bewly-image-fallback__icon {
  width: 26px;
  height: 26px;
  font-size: 14px;
}

.bewly-image-fallback.has-text .bewly-image-fallback__icon {
  width: 34px;
  height: 34px;
  margin-bottom: 2px;
  font-size: 17px;
}

.bewly-image-fallback__text {
  display: -webkit-box;
  max-width: 82%;
  overflow: hidden;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--bew-text-2);
  text-overflow: ellipsis;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

/* 小尺寸（头像、列表缩略图）收紧留白 */
.bewly-image-fallback:not(.has-text) .bewly-image-fallback__icon {
  box-shadow: none;
}

/* #region 暗色：图标与文字抬一档 */
.dark .bewly-image-fallback {
  color: var(--bew-text-2);
  border-color: color-mix(in oklab, var(--bew-text-4) 70%, transparent);
}

.dark .bewly-image-fallback__icon {
  background: color-mix(in oklab, var(--bew-bg) 45%, transparent);
}

/* #region 高对比度 / 强制颜色 */
@media (prefers-contrast: more) {
  .bewly-image-fallback {
    color: var(--bew-text-2);
    border-color: var(--bew-text-3);
  }
}

@media (forced-colors: active) {
  .bewly-image-fallback {
    color: CanvasText;
    background: Canvas;
    border: 1px solid CanvasText;
  }

  .bewly-image-fallback__icon {
    background: Canvas;
    border: 1px solid CanvasText;
    box-shadow: none;
  }
}
/* #endregion */
</style>
