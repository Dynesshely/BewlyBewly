/**
 * 空间页（自绘）的模块内文案（简中 / 繁中 / 粤语 / 英文）。
 *
 * 不进 `src/_locales`（本轮写入范围不允许改），沿用 `views/Channel` / `views/Popular`
 * 的模块内 i18n 方案：语言由 `resolveModuleLocale(settings.language)` 解析，
 * 四种语言的键集合必须完全一致。
 */
import type { ModuleLocale } from '~/utils/moduleI18n'

import { computed } from 'vue'
import { settings } from '~/logic'
import { getModuleMessages, resolveModuleLocale } from '~/utils/moduleI18n'

export interface SpaceMessages {
  /** 排序分组无障碍名称 */
  sortAria: string
  sortLatest: string
  sortPlay: string
  sortFav: string
  /** 视频总数文案，`{count}` 是已格式化数字 */
  videoCount: string
  loading: string
  loadMore: string
  retry: string
  errorTitle: string
  /** 错误态里的回退入口：在原版页面打开 */
  errorNative: string
  emptyTitle: string
  emptyDescription: string
  /** 空态主按钮：在原版页面打开（空态也给一个明确的下一步） */
  emptyNative: string
  /** 空态次按钮：重新加载 */
  emptyReload: string
  /** 错误态二级出路说明（重试之外还能做什么） */
  errorFallbackHint: string
  /** 关注 / 已关注 / 互相关注 */
  follow: string
  followed: string
  followMutual: string
  /** 关注失败提示 */
  followLogin: string
  followFailed: string
  /** 粉丝 / 关注 标签 */
  fans: string
  following: string
  /** 等级前缀，`{level}` 为数字 */
  level: string
  /** 大会员徽标文案 */
  vip: string
  /** 列表到底了 */
  end: string
  /* #region 第 161 轮：主标签与三个新标签页 */
  /** 主标签行无障碍名称 */
  mainTabsAria: string
  mainTabHome: string
  mainTabDynamic: string
  mainTabLists: string
  mainTabFav: string
  /** 动态空态 */
  dynamicEmptyTitle: string
  dynamicEmptyDescription: string
  /** 合集空态 */
  listsEmptyTitle: string
  listsEmptyDescription: string
  /** 收藏夹空态 */
  favEmptyTitle: string
  favEmptyDescription: string
  /** 合集 / 系列分段标题，`{count}` 为条数 */
  sectionSeasons: string
  sectionSeries: string
  /** 收藏夹卡片上的「私密」标记 */
  favPrivate: string
  /** 卡片元信息：`{count}` 视频数 / 收藏数 */
  seriesVideoCount: string
  favItemCount: string
  /** 播放量前缀，`{count}` 为已格式化数字 */
  playCount: string
  /** 卡片跳转的无障碍名称，`{title}` 为卡片标题 */
  openSeries: string
  openFavFolder: string
  /** 动态卡片上的三项计数（与动态页操作栏同名） */
  forward: string
  comment: string
  like: string
  /** 动态卡片「查看详情」 */
  openDetail: string
  /** 动态图片按钮的无障碍名称，`{index}` 为序号 */
  viewImage: string
  /* #endregion */
  /* #region 收藏夹子页（第 162 轮） */
  favMineTitle: string
  favOrderRecent: string
  favOrderPlay: string
  favOrderPub: string
  favOrderAria: string
  favSearchPlaceholder: string
  favLoading: string
  favLoadingMore: string
  favLoadMore: string
  favNoMore: string
  favNoMatch: string
  favErrorTitle: string
  favRetry: string
  favOpenNative: string
  /* #endregion */
}

const CMN_CN: SpaceMessages = {
  sortAria: '视频排序',
  sortLatest: '最新发布',
  sortPlay: '最多播放',
  sortFav: '最多收藏',
  videoCount: '{count} 个视频',
  loading: '载入中…',
  loadMore: '加载更多',
  retry: '重试',
  errorTitle: '内容加载失败',
  errorNative: '在原版页面打开',
  emptyTitle: '还没有投稿',
  emptyDescription: '这个 UP 主暂时没有可展示的视频，稍后再来看看吧。',
  emptyNative: '在原版页面打开',
  emptyReload: '重新加载',
  errorFallbackHint: '重试还是不行？可以切到原版页面查看，或稍后再回来。',
  follow: '关注',
  followed: '已关注',
  followMutual: '互相关注',
  followLogin: '需要先登录 B 站账号',
  followFailed: '操作失败',
  fans: '粉丝',
  following: '关注',
  level: 'LV{level}',
  vip: '大会员',
  end: '没有更多了',
  mainTabsAria: '个人主页功能',
  mainTabHome: '主页',
  mainTabDynamic: '动态',
  mainTabLists: '合集和系列',
  mainTabFav: '收藏夹',
  dynamicEmptyTitle: '还没有动态',
  dynamicEmptyDescription: '这个 UP 主暂时没有发布过动态，稍后再来看看吧。',
  listsEmptyTitle: '还没有合集或系列',
  listsEmptyDescription: '这个 UP 主还没有创建合集和系列，可以直接看主页的投稿。',
  favEmptyTitle: '还没有收藏夹',
  favEmptyDescription: '收藏夹是私密数据，只会显示在自己主页上；这里没有内容就说明还没建过。',
  sectionSeasons: '合集（{count}）',
  sectionSeries: '系列（{count}）',
  favPrivate: '私密',
  seriesVideoCount: '{count} 个视频',
  favItemCount: '{count} 个条目',
  playCount: '{count} 播放',
  openSeries: '打开合集 {title}',
  openFavFolder: '打开收藏夹 {title}',
  forward: '转发',
  comment: '评论',
  like: '点赞',
  openDetail: '查看详情',
  viewImage: '查看图片 {index}',
  favMineTitle: '我创建的收藏夹',
  favOrderRecent: '最近收藏',
  favOrderPlay: '最多播放',
  favOrderPub: '最近投稿',
  favOrderAria: '收藏夹排序',
  favSearchPlaceholder: '搜索收藏内容',
  favLoading: '加载中…',
  favLoadingMore: '加载中…',
  favLoadMore: '加载更多',
  favNoMore: '没有更多了',
  favNoMatch: '没有匹配的内容',
  favErrorTitle: '收藏夹加载失败',
  favRetry: '重试',
  favOpenNative: '在原生页面打开',
}

const CMN_TW: SpaceMessages = {
  sortAria: '影片排序',
  sortLatest: '最新發佈',
  sortPlay: '最多播放',
  sortFav: '最多收藏',
  videoCount: '{count} 個影片',
  loading: '載入中…',
  loadMore: '載入更多',
  retry: '重試',
  errorTitle: '內容載入失敗',
  errorNative: '在原版頁面開啟',
  emptyTitle: '還沒有投稿',
  emptyDescription: '這個 UP 主暫時沒有可展示的影片，稍後再來看看吧。',
  emptyNative: '在原版頁面開啟',
  emptyReload: '重新載入',
  errorFallbackHint: '重試還是不行？可以切到原版頁面查看，或稍後再回來。',
  follow: '關注',
  followed: '已關注',
  followMutual: '互相關注',
  followLogin: '需要先登入 B 站帳號',
  followFailed: '操作失敗',
  fans: '粉絲',
  following: '關注',
  level: 'LV{level}',
  vip: '大會員',
  end: '沒有更多了',
  mainTabsAria: '個人主頁功能',
  mainTabHome: '主頁',
  mainTabDynamic: '動態',
  mainTabLists: '合集和系列',
  mainTabFav: '收藏夾',
  dynamicEmptyTitle: '還沒有動態',
  dynamicEmptyDescription: '這個 UP 主暫時沒有發佈過動態，稍後再來看看吧。',
  listsEmptyTitle: '還沒有合集或系列',
  listsEmptyDescription: '這個 UP 主還沒有建立合集和系列，可以直接看主頁的投稿。',
  favEmptyTitle: '還沒有收藏夾',
  favEmptyDescription: '收藏夾是私密資料，只會顯示在自己主頁上；這裡沒有內容就說明還沒建立過。',
  sectionSeasons: '合集（{count}）',
  sectionSeries: '系列（{count}）',
  favPrivate: '私密',
  seriesVideoCount: '{count} 個影片',
  favItemCount: '{count} 個項目',
  playCount: '{count} 播放',
  openSeries: '開啟合集 {title}',
  openFavFolder: '開啟收藏夾 {title}',
  forward: '轉發',
  comment: '評論',
  like: '點讚',
  openDetail: '查看詳情',
  viewImage: '查看圖片 {index}',
  favMineTitle: '我建立的收藏夾',
  favOrderRecent: '最近收藏',
  favOrderPlay: '最多播放',
  favOrderPub: '最近投稿',
  favOrderAria: '收藏夾排序',
  favSearchPlaceholder: '搜尋收藏內容',
  favLoading: '載入中…',
  favLoadingMore: '載入中…',
  favLoadMore: '載入更多',
  favNoMore: '沒有更多了',
  favNoMatch: '沒有符合的內容',
  favErrorTitle: '收藏夾載入失敗',
  favRetry: '重試',
  favOpenNative: '在原版頁面開啟',
}

const JYUT: SpaceMessages = {
  ...CMN_TW,
  sortAria: '影片排序',
  sortLatest: '最新發佈',
  loading: '載入緊…',
  retry: '再試一次',
  errorNative: '喺原版頁面開啟',
  emptyDescription: '呢個 UP 主暫時冇嘢可以睇，遲啲再嚟睇下。',
  emptyNative: '喺原版頁面開啟',
  emptyReload: '再載入一次',
  errorFallbackHint: '再試都唔得？可以切去原版頁面睇，或者遲啲再返嚟。',
  followLogin: '要登入咗 B 站帳號先得',
  followFailed: '搞唔到',
  fans: '粉絲',
  following: '關注',
  favMineTitle: '我開嘅收藏夾',
  favOrderRecent: '最近收藏',
  favOrderPlay: '最多播放',
  favOrderPub: '最近投稿',
  favOrderAria: '收藏夾排序',
  favSearchPlaceholder: '搵收藏內容',
  favLoading: '載入緊…',
  favLoadingMore: '載入緊…',
  favLoadMore: '載入多啲',
  favNoMore: '冇喇',
  favNoMatch: '搵唔到啱嘅內容',
  favErrorTitle: '收藏夾載入失敗',
  favRetry: '再試',
  favOpenNative: '去原版頁面開',
}

const EN: SpaceMessages = {
  sortAria: 'Video sorting',
  sortLatest: 'Latest',
  sortPlay: 'Most played',
  sortFav: 'Most favorited',
  videoCount: '{count} videos',
  loading: 'Loading…',
  loadMore: 'Load more',
  retry: 'Retry',
  errorTitle: 'Failed to load content',
  errorNative: 'Open in the original page',
  emptyTitle: 'No uploads yet',
  emptyDescription: 'This creator has no videos to show right now. Check back later.',
  emptyNative: 'Open in the original page',
  emptyReload: 'Reload',
  errorFallbackHint: 'Still failing? Try the original page, or come back later.',
  follow: 'Follow',
  followed: 'Following',
  followMutual: 'Mutual',
  followLogin: 'Please sign in to Bilibili first',
  followFailed: 'Action failed',
  fans: 'Followers',
  following: 'Following',
  level: 'LV{level}',
  vip: 'Premium',
  end: 'No more videos',
  mainTabsAria: 'Profile sections',
  mainTabHome: 'Home',
  mainTabDynamic: 'Dynamics',
  mainTabLists: 'Collections',
  mainTabFav: 'Favorites',
  dynamicEmptyTitle: 'No dynamics yet',
  dynamicEmptyDescription: 'This creator has not posted any dynamics yet. Check back later.',
  listsEmptyTitle: 'No collections yet',
  listsEmptyDescription: 'This creator has no collections or series yet. Browse the uploads on the home tab instead.',
  favEmptyTitle: 'No favorites yet',
  favEmptyDescription: 'Favorites are private data and only show on your own profile. An empty list means none were created.',
  sectionSeasons: 'Collections ({count})',
  sectionSeries: 'Series ({count})',
  favPrivate: 'Private',
  seriesVideoCount: '{count} videos',
  favItemCount: '{count} items',
  playCount: '{count} plays',
  openSeries: 'Open collection {title}',
  openFavFolder: 'Open favorites folder {title}',
  forward: 'Forward',
  comment: 'Comments',
  like: 'Likes',
  openDetail: 'View details',
  viewImage: 'View image {index}',
  favMineTitle: 'My favorite folders',
  favOrderRecent: 'Recently added',
  favOrderPlay: 'Most played',
  favOrderPub: 'Recently published',
  favOrderAria: 'Sort favorites',
  favSearchPlaceholder: 'Search favorites',
  favLoading: 'Loading…',
  favLoadingMore: 'Loading…',
  favLoadMore: 'Load more',
  favNoMore: 'No more items',
  favNoMatch: 'No matching items',
  favErrorTitle: 'Failed to load favorites',
  favRetry: 'Retry',
  favOpenNative: 'Open in native page',
}

const MESSAGES: Record<ModuleLocale, SpaceMessages> = {
  'cmn-CN': CMN_CN,
  'cmn-TW': CMN_TW,
  'jyut': JYUT,
  'en': EN,
}

/** 当前界面语言下的空间页文案（跟随设置实时变化） */
export function useSpaceI18n() {
  const t = computed<SpaceMessages>(() =>
    getModuleMessages(MESSAGES, resolveModuleLocale(settings.value.language)),
  )
  const levelText = (level?: number) => {
    if (!level || level <= 0)
      return ''
    return t.value.level.replace('{level}', String(level))
  }
  return { t, levelText }
}
