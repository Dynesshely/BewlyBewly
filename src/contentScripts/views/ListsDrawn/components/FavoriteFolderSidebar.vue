<script setup lang="ts">
/**
 * 收藏页左侧收藏夹列表（自绘）。
 *
 * 与原来的「胶囊行」（listShared/ListCategoryChips）相比，这里换成了左侧栏布局：
 * 需求要「左侧收藏夹列表 + 右侧内容网格」，胶囊行在宽屏下会浪费一行高度。
 *
 * 行为：
 * - 点击切换收藏夹（当前项高亮 + aria-current）；
 * - 每个收藏夹右侧「更多」菜单：重命名 / 删除（删除有二次确认，文案说明视频不会被删除）；
 * - 底部「+ 新建收藏夹」行内输入：Enter 提交 / Esc 取消 / 空标题禁用；
 * - 写操作由父级执行，失败时保留当前表单和草稿。
 * - 焦点管理：重命名 / 新建输入打开时把焦点移进去，Esc 取消。
 */
import { nextTick, useId } from 'vue'

interface FolderEntry { id: number, title: string, count: number }

const props = withDefaults(defineProps<{
  folders: FolderEntry[]
  selectedId?: number
  pending?: boolean
  creating?: boolean
  renameFolder: (id: number, title: string) => Promise<boolean>
  removeFolder: (id: number) => Promise<boolean>
  /** 文案（父级统一从 ListsDrawn/i18n 取，避免每个组件各建一份词典） */
  labels: {
    title: string
    create: string
    placeholder: string
    manage: string
    save: string
    rename: string
    remove: string
    removeTitle: string
    removeDesc: string
    cancel: string
    working: string
  }
}>(), {
  selectedId: undefined,
  pending: false,
  creating: false,
})

const emit = defineEmits<{
  (e: 'select', id: number): void
  (e: 'openCreate'): void
  (e: 'cancelCreate'): void
  (e: 'create', title: string): void
}>()

const panel = ref<{ id: number, mode: 'actions' | 'rename' | 'remove' }>()
const activeFolder = computed(() => props.folders.find(folder => folder.id === panel.value?.id))
const panelId = useId()
const sidebarRef = ref<HTMLElement>()
const listRef = ref<HTMLElement>()
const panelRef = ref<HTMLElement>()
const addRef = ref<HTMLButtonElement>()
const submitting = ref(false)
const renameDraft = ref('')
const renameInputRef = ref<HTMLInputElement | null>(null)
const createInputRef = ref<HTMLInputElement | null>(null)
const draft = ref('')
let restoreCreateFocus = false

function focusPanel() {
  void nextTick(() => panelRef.value?.querySelector<HTMLElement>('[data-folder-focus]')?.focus())
}

function closePanel(restoreFocus = true) {
  const id = panel.value?.id
  panel.value = undefined
  if (!restoreFocus || id === undefined)
    return
  void nextTick(() => {
    const trigger = sidebarRef.value?.querySelector<HTMLButtonElement>(`[data-folder-actions="${id}"]`)
    const selected = sidebarRef.value?.querySelector<HTMLButtonElement>('[aria-current="true"]')
    const target = trigger ?? selected ?? addRef.value
    target?.focus()
  })
}

function togglePanel(id: number) {
  if (panel.value?.id === id) {
    closePanel()
    return
  }
  if (props.creating)
    emit('cancelCreate')
  panel.value = { id, mode: 'actions' }
  focusPanel()
}

function startRename() {
  if (!activeFolder.value)
    return
  panel.value = { id: activeFolder.value.id, mode: 'rename' }
  renameDraft.value = activeFolder.value.title
  void nextTick(() => {
    renameInputRef.value?.focus()
    renameInputRef.value?.select()
  })
}

function askRemove() {
  if (!panel.value)
    return
  panel.value = { id: panel.value.id, mode: 'remove' }
  focusPanel()
}

async function submitAction(mode: 'rename' | 'remove') {
  const folder = activeFolder.value
  const name = renameDraft.value.trim()
  if (!folder || props.pending || submitting.value || (mode === 'rename' && !name))
    return

  submitting.value = true
  try {
    const ok = mode === 'rename'
      ? name === folder.title || await props.renameFolder(folder.id, name)
      : await props.removeFolder(folder.id)
    if (ok)
      closePanel()
    else
      focusPanel()
  }
  finally {
    submitting.value = false
  }
}

function cancelPanel() {
  if (!submitting.value)
    closePanel()
}

function selectFolder(id: number) {
  closePanel(false)
  emit('select', id)
}

watch([
  () => props.creating,
  () => props.pending,
], ([creating, pending], [wasCreating]) => {
  if (creating && !wasCreating) {
    restoreCreateFocus = false
    draft.value = ''
    createInputRef.value?.focus()
  }
  else if (!creating && wasCreating) {
    restoreCreateFocus = !panel.value
  }
  if (restoreCreateFocus && !pending) {
    restoreCreateFocus = false
    addRef.value?.focus()
  }
}, { flush: 'post' })

watch(() => props.selectedId, () => {
  const list = listRef.value
  const selected = list?.querySelector('[aria-current="true"]')?.closest('.lists-fav-side__item')
  if (!list || !selected)
    return
  const viewport = list.getBoundingClientRect()
  const row = selected.getBoundingClientRect()
  list.scrollBy({
    left: row.left < viewport.left
      ? row.left - viewport.left
      : Math.max(0, row.right - viewport.right),
    top: row.top < viewport.top
      ? row.top - viewport.top
      : Math.max(0, row.bottom - viewport.bottom),
  })
}, { flush: 'post' })

function submitCreate() {
  const value = draft.value.trim()
  if (props.pending || !value)
    return
  emit('create', value)
}

function openCreate() {
  closePanel(false)
  emit('openCreate')
}

function cancelCreate() {
  if (!props.pending)
    emit('cancelCreate')
}
</script>

<template>
  <aside ref="sidebarRef" class="lists-fav-side" :aria-label="labels.title">
    <h2 class="lists-fav-side__title">
      {{ labels.title }}
    </h2>

    <ul ref="listRef" class="lists-fav-side__list">
      <li v-for="folder in folders" :key="folder.id" class="lists-fav-side__item">
        <button
          type="button"
          class="lists-fav-side__link"
          :class="{ 'is-active': folder.id === selectedId }"
          :aria-current="folder.id === selectedId ? 'true' : undefined"
          :disabled="pending"
          @click="selectFolder(folder.id)"
        >
          <span class="lists-fav-side__name" :title="folder.title">{{ folder.title }}</span>
          <span class="lists-fav-side__count">{{ folder.count }}</span>
        </button>

        <button
          type="button"
          class="lists-fav-side__more"
          :data-folder-actions="folder.id"
          :aria-expanded="panel?.id === folder.id"
          :aria-controls="panel?.id === folder.id ? panelId : undefined"
          :aria-label="labels.manage.replace('{name}', folder.title)"
          :title="labels.manage.replace('{name}', folder.title)"
          :disabled="pending"
          @click="togglePanel(folder.id)"
        >
          <span class="i-mingcute:more-2-line" aria-hidden="true" />
        </button>
      </li>
    </ul>

    <div
      v-if="panel && activeFolder"
      :id="panelId"
      ref="panelRef"
      class="lists-fav-side__panel"
      role="group"
      :aria-labelledby="`${panelId}-title`"
      @keydown.esc.stop.prevent="cancelPanel"
    >
      <p :id="`${panelId}-title`" class="lists-fav-side__panel-title">
        {{ panel.mode === 'remove' ? labels.removeTitle.replace('{name}', activeFolder.title) : activeFolder.title }}
      </p>

      <form v-if="panel.mode === 'rename'" class="lists-fav-side__form" @submit.prevent="submitAction('rename')">
        <input
          ref="renameInputRef"
          v-model="renameDraft"
          type="text"
          data-folder-focus
          :aria-label="labels.rename"
          :readonly="pending"
        >
        <div class="lists-fav-side__buttons">
          <button type="button" :disabled="submitting" @click="cancelPanel">
            {{ labels.cancel }}
          </button>
          <button type="submit" class="is-primary" :disabled="pending || !renameDraft.trim()">
            {{ pending ? labels.working : labels.save }}
          </button>
        </div>
      </form>

      <template v-else-if="panel.mode === 'remove'">
        <p class="lists-fav-side__panel-desc">
          {{ labels.removeDesc }}
        </p>
        <div class="lists-fav-side__buttons">
          <button type="button" data-folder-focus :disabled="submitting" @click="cancelPanel">
            {{ labels.cancel }}
          </button>
          <button type="button" class="is-danger" :disabled="pending" @click="submitAction('remove')">
            {{ pending ? labels.working : labels.remove }}
          </button>
        </div>
      </template>

      <div v-else class="lists-fav-side__buttons">
        <button type="button" data-folder-focus :disabled="pending" @click="startRename">
          {{ labels.rename }}
        </button>
        <button type="button" class="is-danger" :disabled="pending" @click="askRemove">
          {{ labels.remove }}
        </button>
        <button type="button" @click="cancelPanel">
          {{ labels.cancel }}
        </button>
      </div>
    </div>

    <form
      v-if="creating"
      class="lists-fav-side__create lists-fav-side__form"
      @submit.prevent="submitCreate"
      @keydown.esc.stop.prevent="cancelCreate"
    >
      <input
        ref="createInputRef"
        v-model="draft"
        type="text"
        :placeholder="labels.placeholder"
        :aria-label="labels.create"
        :readonly="pending"
      >
      <div class="lists-fav-side__buttons">
        <button type="button" :disabled="pending" @click="cancelCreate">
          {{ labels.cancel }}
        </button>
        <button type="submit" class="is-primary" :disabled="pending || !draft.trim()">
          {{ pending ? labels.working : labels.create }}
        </button>
      </div>
    </form>

    <button
      v-else-if="!panel"
      ref="addRef"
      type="button"
      class="lists-fav-side__add"
      :disabled="pending"
      @click="openCreate"
    >
      <span class="i-tabler:plus" aria-hidden="true" />
      <span>{{ labels.create }}</span>
    </button>
  </aside>
</template>
