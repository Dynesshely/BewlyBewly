<script setup lang="ts">
/**
 * 自绘分享面板（第 159 轮）。
 *
 * 位置：以分享按钮为锚点，优先在**上方**弹出；上方空间不足时翻到下方。
 * 关闭：点击外部 / Esc / 关闭按钮；Tab 在面板内循环。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { showToast } from '../actions'
import { useSharePanelI18n } from './i18n'
import { cleanShareUrl } from './shareUrl'

const props = defineProps<{
  url: string
  title: string
  anchor: HTMLElement
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const { t } = useSharePanelI18n()

const rootRef = ref<HTMLElement | null>(null)
const placement = ref<'top' | 'bottom'>('top')
const coords = ref({ top: 0, left: 0 })
/** 箭头相对面板左边缘的位置：面板被视口夹住时，箭头仍然指向按钮 */
const arrowLeft = ref<number | null>(null)
const copied = ref<'link' | 'embed' | 'titleLink' | ''>('')

/**
 * 第 171 轮：**所有**分享出口都用清洗后的链接。
 *
 * `props.url` 是地址栏原值（带 `trackid` / `spm_id_from` / `vd_source` 等追踪参数），
 * 复制 / 微信 / QQ / 微博 / 嵌入代码一律走 `shareUrl`，只保留最简视频访问链接。
 * 地址栏本身不动：页面还要靠那些参数做统计与推荐。
 */
const shareUrl = computed(() => cleanShareUrl(props.url))

const embedCode = computed(() => `<iframe src="//player.bilibili.com/player.html?bvid=${extractBvid(shareUrl.value)}" scrolling="no" border="0" framespacing="0" allowfullscreen="true"></iframe>`)

function extractBvid(url: string): string {
  const m = /(BV\w+)/.exec(url)
  return m ? m[1] : ''
}

/** 嵌入代码里的 bvid 拿不到时不要拼出一个空 src（宁可整段不给） */

function position(): void {
  const el = rootRef.value
  const anchor = props.anchor
  if (!el || !anchor || !anchor.isConnected)
    return
  const a = anchor.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  const gap = 10
  const vh = window.innerHeight
  const canTop = a.top - rect.height - gap >= 8
  placement.value = canTop ? 'top' : 'bottom'
  const top = canTop
    ? a.top - rect.height - gap
    : a.bottom + gap
  let left = a.left + a.width / 2 - rect.width / 2
  left = Math.min(Math.max(8, left), window.innerWidth - rect.width - 8)
  coords.value = {
    top: Math.min(Math.max(8, top), vh - rect.height - 8),
    left,
  }
  // 面板被视口夹住时（分享按钮靠左），箭头仍然指向按钮中心
  const anchorCenter = a.left + a.width / 2
  arrowLeft.value = Math.min(Math.max(16, anchorCenter - left), rect.width - 16)
}

/** 第 164 轮：「复制带标题的链接」——原版复制按钮就是这个格式 `【标题】链接` */
const titleLink = computed(() => {
  const title = (props.title || '').trim()
  return title
    ? `【${title}】${shareUrl.value}`
    : shareUrl.value
})

async function copy(text: string, kind: 'link' | 'embed' | 'titleLink'): Promise<void> {
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  }
  catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      ok = document.execCommand('copy')
      ta.remove()
    }
    catch {
      ok = false
    }
  }
  if (!ok) {
    showToast(t.value.copyFailed)
    return
  }
  copied.value = kind
  showToast(t.value.copied)
  window.setTimeout(() => {
    if (copied.value === kind)
      copied.value = ''
  }, 1600)
}

const targets = computed(() => [
  {
    key: 'wechat',
    label: t.value.wechat,
    icon: 'i-mingcute:wechat-line',
    onClick: () => copy(shareUrl.value, 'link'),
  },
  {
    key: 'qq',
    label: t.value.qq,
    icon: 'i-mingcute:qq-line',
    href: `https://connect.qq.com/widget/shareqq/index.html?url=${encodeURIComponent(shareUrl.value)}&title=${encodeURIComponent(props.title)}`,
  },
  {
    key: 'weibo',
    label: t.value.weibo,
    icon: 'i-mingcute:weibo-line',
    href: `https://service.weibo.com/share/share.php?url=${encodeURIComponent(shareUrl.value)}&title=${encodeURIComponent(props.title)}`,
  },
])

function onDocumentPointerDown(event: PointerEvent): void {
  const el = rootRef.value
  const target = event.target
  if (!el || !(target instanceof Node))
    return
  if (el.contains(target) || props.anchor.contains(target))
    return
  emit('close')
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key !== 'Tab')
    return
  const el = rootRef.value
  if (!el)
    return
  const focusables = Array.from(el.querySelectorAll<HTMLElement>('button, a[href], input'))
  if (!focusables.length)
    return
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  }
  else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

let resizeObserver: ResizeObserver | null = null

onMounted(async () => {
  await nextTick()
  position()
  const el = rootRef.value
  if (el && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => position())
    resizeObserver.observe(el)
  }
  window.addEventListener('resize', position)
  window.addEventListener('scroll', position, true)
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onKeyDown, true)
  el?.querySelector<HTMLElement>('.bvp-share__close')?.focus({ preventScroll: true })
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', position)
  window.removeEventListener('scroll', position, true)
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onKeyDown, true)
})
</script>

<template>
  <div
    ref="rootRef"
    class="bvp-share"
    :class="`bvp-share--${placement}`"
    :style="{ top: `${coords.top}px`, left: `${coords.left}px` }"
    role="dialog"
    aria-modal="false"
    :aria-label="t.title"
    @click.stop
  >
    <span
      class="bvp-share__arrow"
      :style="arrowLeft === null ? undefined : { left: `${arrowLeft}px` }"
      aria-hidden="true"
    />

    <header class="bvp-share__head">
      <span class="bvp-share__title">{{ t.title }}</span>
      <button type="button" class="bvp-share__close" :aria-label="t.close" :title="t.close" @click="emit('close')">
        <span class="i-mingcute:close-line" aria-hidden="true" />
      </button>
    </header>

    <div class="bvp-share__field">
      <span class="bvp-share__label">{{ t.linkLabel }}</span>
      <div class="bvp-share__row">
        <input class="bvp-share__input" :value="url" readonly :aria-label="t.linkLabel" @focus="($event.target as HTMLInputElement).select()">
        <button type="button" class="bvp-share__copy" :class="{ 'is-copied': copied === 'link' }" @click="copy(url, 'link')">
          {{ copied === 'link' ? t.copied : t.copy }}
        </button>
      </div>
    </div>

    <div class="bvp-share__field">
      <span class="bvp-share__label">{{ t.titleLinkLabel }}</span>
      <div class="bvp-share__row">
        <input class="bvp-share__input" :value="titleLink" readonly :aria-label="t.titleLinkLabel" @focus="($event.target as HTMLInputElement).select()">
        <button type="button" class="bvp-share__copy" :class="{ 'is-copied': copied === 'titleLink' }" @click="copy(titleLink, 'titleLink')">
          {{ copied === 'titleLink' ? t.copied : t.copy }}
        </button>
      </div>
    </div>

    <div class="bvp-share__field">
      <span class="bvp-share__label">{{ t.embedLabel }}</span>
      <div class="bvp-share__row">
        <input class="bvp-share__input" :value="embedCode" readonly :aria-label="t.embedLabel" @focus="($event.target as HTMLInputElement).select()">
        <button type="button" class="bvp-share__copy" :class="{ 'is-copied': copied === 'embed' }" @click="copy(embedCode, 'embed')">
          {{ copied === 'embed' ? t.copied : t.copy }}
        </button>
      </div>
    </div>

    <div class="bvp-share__targets">
      <span class="bvp-share__label">{{ t.toLabel }}</span>
      <div class="bvp-share__grid">
        <template v-for="target in targets" :key="target.key">
          <a
            v-if="target.href"
            class="bvp-share__target"
            :href="target.href"
            target="_blank"
            rel="noopener noreferrer"
          >
            <span class="bvp-share__icon" :class="target.icon" aria-hidden="true" />
            <span class="bvp-share__name">{{ target.label }}</span>
          </a>
          <button
            v-else
            type="button"
            class="bvp-share__target"
            @click="target.onClick?.()"
          >
            <span class="bvp-share__icon" :class="target.icon" aria-hidden="true" />
            <span class="bvp-share__name">{{ target.label }}</span>
          </button>
        </template>
      </div>
      <p class="bvp-share__hint">
        {{ t.wechatHint }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.bvp-share {
  position: fixed;
  z-index: 2147483000;
  box-sizing: border-box;
  width: 340px;
  padding: 12px;
  color: var(--bew-text-1);
  background: var(--bew-elevated-solid, var(--bew-elevated, #fff));
  border: 1px solid var(--bew-border-color);
  border-radius: var(--bew-radius, 12px);
  box-shadow: var(--bew-shadow-3, 0 8px 24px rgb(0 0 0 / 18%));
  animation: bvp-share-in 140ms ease;
}

.bvp-share__arrow {
  position: absolute;
  left: 50%;
  width: 10px;
  height: 10px;
  background: inherit;
  border: 1px solid var(--bew-border-color);
  transform: translateX(-50%) rotate(45deg);
}

.bvp-share--top .bvp-share__arrow {
  bottom: -6px;
  border-top: 0;
  border-left: 0;
}

.bvp-share--bottom .bvp-share__arrow {
  top: -6px;
  border-right: 0;
  border-bottom: 0;
}

.bvp-share__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.bvp-share__title {
  font-size: 13px;
  font-weight: 600;
}

.bvp-share__close {
  display: grid;
  padding: 0;
  font-size: 14px;
  color: var(--bew-text-3);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 50%;
  place-items: center;
  width: 24px;
  height: 24px;
}

.bvp-share__close:hover {
  color: var(--bew-text-1);
  background: var(--bew-fill-1);
}

.bvp-share__field {
  margin-bottom: 10px;
}

.bvp-share__label {
  display: block;
  margin-bottom: 4px;
  font-size: 12px;
  color: var(--bew-text-3);
}

.bvp-share__row {
  display: flex;
  gap: 6px;
}

.bvp-share__input {
  box-sizing: border-box;
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  font-family: inherit;
  font-size: 12px;
  color: var(--bew-text-2);
  background: var(--bew-fill-1);
  border: 1px solid transparent;
  border-radius: 6px;
  outline: none;
}

.bvp-share__input:focus {
  border-color: var(--bew-theme-color, #00a1d6);
}

.bvp-share__copy {
  flex: 0 0 auto;
  height: 30px;
  padding: 0 12px;
  font-size: 12px;
  color: #fff;
  cursor: pointer;
  background: var(--bew-theme-color, #00a1d6);
  border: 0;
  border-radius: 6px;
}

.bvp-share__copy.is-copied {
  background: var(--bew-success, #2f9e44);
}

.bvp-share__targets {
  margin-top: 2px;
}

.bvp-share__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.bvp-share__target {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  padding: 8px 2px;
  font-size: 11px;
  color: var(--bew-text-2);
  text-decoration: none;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 8px;
}

.bvp-share__target:hover {
  color: var(--bew-text-1);
  background: var(--bew-fill-1);
}

.bvp-share__icon {
  font-size: 20px;
  color: var(--bew-text-2);
}

.bvp-share__name {
  line-height: 1.2;
}

.bvp-share__hint {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--bew-text-3);
}

@keyframes bvp-share-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .bvp-share {
    animation: none;
  }
}
</style>
