/**
 * 收藏面板的文案（第 154 轮）。
 *
 * 为什么不复用 `../i18n.ts`：面板的键与应用级词典的演进节奏不同，
 * 而且本轮写作用域限定在 `favPanel/**`，改 `i18n.ts` 会与其它模块冲突。
 * 这里复用同一套语言解析与回退规则（{@link getModuleMessages} + {@link resolveModuleLocale}），
 * 四种语言的键集合保持一致。
 */
import type { ModuleLocale } from '~/utils/moduleI18n'

import { settings } from '~/logic'
import { getModuleMessages, resolveModuleLocale } from '~/utils/moduleI18n'

export interface FavPanelMessages {
  /** 面板 aria-label */
  dialogLabel: string
  title: string
  close: string
  loading: string
  loginTitle: string
  loginHint: string
  retry: string
  empty: string
  newFolder: string
  newFolderPlaceholder: string
  create: string
  cancel: string
  save: string
  saving: string
  /** 形如「已选 {count} 个」（勾 0 个时显示「保存后取消收藏」） */
  selectedCount: string
  noSelection: string
  /** 形如「{count} 条」 */
  mediaCount: string
  savedToast: string
  removedToast: string
  noChangeToast: string
  createFailed: string
  saveFailed: string
}

const CMN_CN: FavPanelMessages = {
  dialogLabel: '收藏到收藏夹',
  title: '收藏',
  close: '关闭',
  loading: '正在加载收藏夹…',
  loginTitle: '登录后才能收藏',
  loginHint: '请先在 B 站登录，回来再点一次「收藏」',
  retry: '重试',
  empty: '还没有收藏夹，先新建一个吧',
  newFolder: '新建收藏夹',
  newFolderPlaceholder: '收藏夹名称（最多 20 字）',
  create: '新建',
  cancel: '取消',
  save: '保存',
  saving: '保存中…',
  selectedCount: '已选 {count} 个收藏夹',
  noSelection: '未选中任何收藏夹',
  mediaCount: '{count} 条',
  savedToast: '已收藏到所选收藏夹',
  removedToast: '已取消收藏',
  noChangeToast: '收藏夹没有变化',
  createFailed: '新建收藏夹失败',
  saveFailed: '保存失败',
}

const CMN_TW: FavPanelMessages = {
  dialogLabel: '收藏到收藏夾',
  title: '收藏',
  close: '關閉',
  loading: '正在載入收藏夾…',
  loginTitle: '登入後才能收藏',
  loginHint: '請先在 B 站登入，回來再點一次「收藏」',
  retry: '重試',
  empty: '還沒有收藏夾，先新建一個吧',
  newFolder: '新建收藏夾',
  newFolderPlaceholder: '收藏夾名稱（最多 20 字）',
  create: '新建',
  cancel: '取消',
  save: '儲存',
  saving: '儲存中…',
  selectedCount: '已選 {count} 個收藏夾',
  noSelection: '未選中任何收藏夾',
  mediaCount: '{count} 條',
  savedToast: '已收藏到所選收藏夾',
  removedToast: '已取消收藏',
  noChangeToast: '收藏夾沒有變化',
  createFailed: '新建收藏夾失敗',
  saveFailed: '儲存失敗',
}

const JYUT: FavPanelMessages = {
  dialogLabel: '收藏到收藏夾',
  title: '收藏',
  close: '閂',
  loading: '載緊收藏夾…',
  loginTitle: '登入咗先可以收藏',
  loginHint: '請先喺 B 站登入，返嚟再撳一次「收藏」',
  retry: '再試',
  empty: '仲未有收藏夾，先開一個啦',
  newFolder: '開新收藏夾',
  newFolderPlaceholder: '收藏夾名（最多 20 字）',
  create: '開',
  cancel: '取消',
  save: '儲存',
  saving: '儲存緊…',
  selectedCount: '已揀 {count} 個收藏夾',
  noSelection: '未揀任何收藏夾',
  mediaCount: '{count} 條',
  savedToast: '已收藏到所揀嘅收藏夾',
  removedToast: '已取消收藏',
  noChangeToast: '收藏夾冇變化',
  createFailed: '開新收藏夾失敗',
  saveFailed: '儲存失敗',
}

const EN: FavPanelMessages = {
  dialogLabel: 'Save to favorites',
  title: 'Favorite',
  close: 'Close',
  loading: 'Loading favorites…',
  loginTitle: 'Sign in to favorite',
  loginHint: 'Sign in on Bilibili, then click Favorite again',
  retry: 'Retry',
  empty: 'No favorites yet — create one first',
  newFolder: 'New folder',
  newFolderPlaceholder: 'Folder name (20 chars max)',
  create: 'Create',
  cancel: 'Cancel',
  save: 'Save',
  saving: 'Saving…',
  selectedCount: '{count} selected',
  noSelection: 'Nothing selected',
  mediaCount: '{count} items',
  savedToast: 'Saved to the selected favorites',
  removedToast: 'Removed from favorites',
  noChangeToast: 'No changes to favorites',
  createFailed: 'Failed to create the folder',
  saveFailed: 'Failed to save',
}

const MESSAGES: Record<ModuleLocale, FavPanelMessages> = {
  'cmn-CN': CMN_CN,
  'cmn-TW': CMN_TW,
  jyut: JYUT,
  en: EN,
}

export function getFavPanelMessages(language?: string): FavPanelMessages {
  return getModuleMessages<FavPanelMessages>(
    MESSAGES,
    resolveModuleLocale(language ?? settings.value.language),
    CMN_CN,
  )
}

/** 简单的 {name} 占位符替换 */
export function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values)
    .reduce((text, [key, value]) => text.replace(`{${key}}`, String(value)), template)
}
