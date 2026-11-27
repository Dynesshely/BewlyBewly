import type { ModuleLocale } from '~/utils/moduleI18n'
/**
 * 分享面板文案（第 159 轮，四种语言）。
 */
import { computed } from 'vue'
import { settings } from '~/logic'
import { getModuleMessages, resolveModuleLocale } from '~/utils/moduleI18n'

export interface SharePanelMessages {
  title: string
  linkLabel: string
  /** 「复制带标题的链接」字段名（格式 `【标题】链接`） */
  titleLinkLabel: string
  embedLabel: string
  copy: string
  copied: string
  copyFailed: string
  toLabel: string
  wechat: string
  wechatHint: string
  qq: string
  weibo: string
  close: string
}

const CMN_CN: SharePanelMessages = {
  title: '分享',
  linkLabel: '视频链接',
  titleLinkLabel: '带标题的链接',
  embedLabel: '嵌入代码',
  copy: '复制',
  copied: '已复制',
  copyFailed: '复制失败，请手动选择',
  toLabel: '分享到',
  wechat: '微信',
  wechatHint: '微信不支持网页直接分享：已复制链接，粘贴给好友即可',
  qq: 'QQ',
  weibo: '微博',
  close: '关闭',
}

const CMN_TW: SharePanelMessages = {
  title: '分享',
  linkLabel: '影片連結',
  titleLinkLabel: '帶標題的連結',
  embedLabel: '嵌入程式碼',
  copy: '複製',
  copied: '已複製',
  copyFailed: '複製失敗，請手動選取',
  toLabel: '分享到',
  wechat: '微信',
  wechatHint: '微信不支援網頁直接分享：已複製連結，貼給好友即可',
  qq: 'QQ',
  weibo: '微博',
  close: '關閉',
}

const JYUT: SharePanelMessages = {
  title: '分享',
  linkLabel: '條片連結',
  titleLinkLabel: '連標題嘅連結',
  embedLabel: '嵌入代碼',
  copy: '複製',
  copied: '複製咗',
  copyFailed: '複製唔到，請自己揀返',
  toLabel: '分享去',
  wechat: '微信',
  wechatHint: '微信唔支援網頁直接分享：已經複製咗連結，貼俾朋友就得',
  qq: 'QQ',
  weibo: '微博',
  close: '閂',
}

const EN: SharePanelMessages = {
  title: 'Share',
  linkLabel: 'Video link',
  titleLinkLabel: 'Link with title',
  embedLabel: 'Embed code',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed, please select manually',
  toLabel: 'Share to',
  wechat: 'WeChat',
  wechatHint: 'WeChat has no web share: the link is copied, paste it to your friends',
  qq: 'QQ',
  weibo: 'Weibo',
  close: 'Close',
}

const MESSAGES: Record<ModuleLocale, SharePanelMessages> = {
  'cmn-CN': CMN_CN,
  'cmn-TW': CMN_TW,
  jyut: JYUT,
  en: EN,
}

export function useSharePanelI18n() {
  const t = computed<SharePanelMessages>(() =>
    getModuleMessages<SharePanelMessages>(MESSAGES, resolveModuleLocale(settings.value.language), CMN_CN),
  )
  return { t }
}
