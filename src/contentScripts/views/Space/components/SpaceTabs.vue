<script setup lang="ts">
/**
 * 主页主标签行（主页 / 动态 / 合集和系列 / 收藏夹）。
 *
 * 第 161 轮：自绘空间页此前只有投稿网格，原生顶栏那四个入口全被隐藏了，
 * 用户反馈「个人主页中对自己主页的其他功能都加回来」。这里把它们还原成一行主标签。
 *
 * 切换只改父组件的内部状态 + 写地址栏查询参数（`?tab=dynamic`），**不整页跳转**：
 * 原生是 SPA 子路由，但自绘页要是改 pathname，mount.ts 的接管闸门
 * （isSpaceHomePath 只看 pathname）会判定「离开主页」而把整个覆盖层拆掉。
 */
import type { SpaceMainTabId } from '../constants'
import { computed } from 'vue'
import { useSpaceI18n } from '../i18n'

const props = defineProps<{
  /** 当前主标签 */
  active: SpaceMainTabId
  /** 是否显示「收藏夹」（只有自己主页才有意义） */
  showFavorites: boolean
}>()

const emit = defineEmits<{ (e: 'select', tab: SpaceMainTabId): void }>()

const { t } = useSpaceI18n()

const tabs = computed(() => {
  const all: { id: SpaceMainTabId, label: string }[] = [
    { id: 'home', label: t.value.mainTabHome },
    { id: 'dynamic', label: t.value.mainTabDynamic },
    { id: 'lists', label: t.value.mainTabLists },
    { id: 'fav', label: t.value.mainTabFav },
  ]
  return props.showFavorites
    ? all
    : all.filter(tab => tab.id !== 'fav')
})
</script>

<template>
  <nav class="space-tabs" role="tablist" :aria-label="t.mainTabsAria">
    <button
      v-for="tab in tabs"
      :key="tab.id"
      class="space-tabs__tab"
      :class="{ 'is-active': tab.id === active }"
      type="button"
      role="tab"
      :aria-selected="tab.id === active"
      :data-space-tab="tab.id"
      @click="emit('select', tab.id)"
    >
      {{ tab.label }}
    </button>
  </nav>
</template>
