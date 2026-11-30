import type { DirectLinkResult } from './directLink'
import { addSearchHistory } from '~/components/SearchBar/searchHistoryProvider'
import { settings } from '~/logic'
import { isHomePage } from '~/utils/main'

/**
 * 普通链接（直达链接 / 视频）的打开方式：沿用设置里的 `searchBarLinkOpenMode`。
 *
 * 只有「跳转搜索结果」被强制改成新标签页（见 {@link SEARCH_RESULT_TARGET}），
 * 其余跳转仍尊重用户设置。
 */
function resolveLinkTarget(): '_blank' | '_self' {
  const mode = settings.value.searchBarLinkOpenMode
  if (mode === 'currentTabIfNotHomepage') {
    return isHomePage()
      ? '_blank'
      : '_self'
  }
  if (mode === 'currentTab')
    return '_self'
  return '_blank'
}

/**
 * 搜索结果页的打开方式（第 169 轮：**固定新标签页**）。
 *
 * 用户要求「跳转搜索结果时统一在新标签页打开而不是当前标签页」。
 * 技术上也更合理：自绘搜索页是整页覆盖层，在当前标签页跳走 = 覆盖层连同滚动位置一起丢掉。
 */
const SEARCH_RESULT_TARGET = '_blank'

export function openUrl(url: string) {
  if (!url)
    return
  window.open(url, resolveLinkTarget())
}

/** 走 B 站搜索，并写入搜索历史（与搜索栏行为一致） */
export async function navigateToSearch(keyword: string) {
  const term = keyword.trim()
  if (!term)
    return
  window.open(`//search.bilibili.com/all?keyword=${encodeURIComponent(term)}`, SEARCH_RESULT_TARGET)
  try {
    await addSearchHistory({
      value: term,
      timestamp: Date.now(),
    })
  }
  catch {
    // 搜索历史依赖 B 站的 cols iframe，拿不到就静默跳过
  }
}

export function openDirectLink(target: DirectLinkResult) {
  openUrl(target.url)
}
