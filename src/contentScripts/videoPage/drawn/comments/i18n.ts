/**
 * 自绘评论区的模块内文案（第 110 轮）。
 *
 * 不进 `src/_locales`（本轮写作用域不允许改），沿用 `views/MessageDrawn` / `views/Space`
 * 的模块内 i18n 方案：语言由 `resolveModuleLocale(settings.language)` 解析，
 * 四种语言的键集合由 `CommentDrawnMessages` 类型约束保证完全一致。
 */
import type { ModuleLocale } from '~/utils/moduleI18n'

import { computed } from 'vue'
import { settings } from '~/logic'
import { getModuleMessages, resolveModuleLocale } from '~/utils/moduleI18n'

/** 时间文案（`{n}` 会被替换成数字） */
export interface CommentTimeLabels {
  justNow: string
  minutesAgo: string
  hoursAgo: string
  daysAgo: string
}

/**
 * 自绘弹幕列表的文案（第 158 轮）。
 *
 * 与评论列表分开一组：弹幕是表格式三列（时间 / 内容 / 发送时间），
 * 需要的文案完全不同（表头、总条数、搜索、刷新、空态）。
 */
export interface DanmakuLabels {
  /** 工具条：总条数（`{loaded}` 已加载、`{total}` 全站总数） */
  countText: string
  /** 视频总弹幕数拿不到时的条数文案（只用 `{loaded}`） */
  countTextOnly: string
  /** 搜索激活时的条数文案（`{loaded}` 匹配数 / `{all}` 已加载总数） */
  filteredText: string
  /** 表格三列表头 */
  colTime: string
  colContent: string
  colSentAt: string
  /** 搜索框 */
  searchPlaceholder: string
  searchClear: string
  /** 搜索无结果 */
  searchEmpty: string
  /** 刷新按钮 */
  refresh: string
  /** 空态（接口成功但 0 条） */
  emptyTitle: string
  emptyDescription: string
  /** 拿不到 cid 的空态 */
  noCidTitle: string
  noCidDescription: string
  /** 加载失败 */
  errorTitle: string
  retry: string
  /** 时间列的无障碍名称（`{time}` 是 mm:ss） */
  seekTo: string
}

/**
 * 「合集」分页的文案（第 170 轮）。
 *
 * 只在视频属于某个 UP 主合集（ugc_season）时用得到：没有合集就没有 tab，
 * 因此这里不需要「空态 / 失败态」文案（失败与无合集在 UI 上等价）。
 */
export interface SeasonLabels {
  /** 主面板第三个 tab 的文字 */
  tab: string
  /** 合集头副标题：`{count}` 是条目总数 */
  count: string
  /** 「播放全部」按钮（跳第一个视频） */
  playAll: string
  /** 条目播放量：`{count}` 是格式化后的播放量（如 106.3万） */
  viewCount: string
  /** 当前视频上的「正在播放」标记 */
  current: string
  /** 条目无障碍名称：`{title}` 是视频标题 */
  episodeAria: string
}

/**
 * 「稍后再看」分页的文案（第 172 轮）。
 *
 * 与合集不同，这个 tab **恒出现**（普通视频页与 /list/watchlater/ 都要有）：
 * 未登录 / 接口失败时显示对应的空态文案，而不是隐藏 tab。
 */
export interface WatchLaterLabels {
  /** 主面板第四个 tab 的文字 */
  tab: string
  /** 面板头标题 */
  title: string
  /** 面板头副标题：`{count}` 是总数 */
  count: string
  /** 刷新按钮 / 刷新中 */
  refresh: string
  refreshing: string
  refreshFailed: string
  /** 清空按钮 + 二次确认 */
  clear: string
  clearConfirm: string
  clearConfirmYes: string
  clearConfirmNo: string
  cleared: string
  clearFailed: string
  /** 单条移除 */
  remove: string
  removeAria: string
  removed: string
  removeFailed: string
  /** 状态文案 */
  loading: string
  emptyTitle: string
  emptyDescription: string
  loginTitle: string
  loginDescription: string
  errorTitle: string
  errorDescription: string
  retry: string
  /** 条目内文案 */
  current: string
  views: string
  progressPercent: string
  progressDone: string
  itemAria: string
}

export interface CommentDrawnMessages {
  /** 排序 tab */
  sortHot: string
  /** 主面板 tab：评论（第 128 轮） */
  commentsTab: string
  /** 主面板 tab：弹幕（第 128 轮） */
  danmakuTab: string
  /** 弹幕列表缺失时的提示（第 128 轮，第 158 轮起改为自绘列表的兜底文案） */
  danmakuMissing: string
  /** 第 158 轮：自绘弹幕列表的表头与状态文案 */
  danmaku: DanmakuLabels
  /** 第 170 轮：合集分页 */
  season: SeasonLabels
  /** 第 172 轮：稍后再看分页 */
  watchLater: WatchLaterLabels
  sortLatest: string
  /** `{count}` 是总条数文本 */
  total: string
  // 列表状态
  loadingMore: string
  noMore: string
  emptyTitle: string
  emptyDescription: string
  emptyUpTitle: string
  emptyUpDescription: string
  errorTitle: string
  retry: string
  // 单条评论
  anonymous: string
  upBadge: string
  topBadge: string
  vipBadge: string
  upLiked: string
  upReplied: string
  /** `{count}` 是楼中楼条数 */
  repliesCount: string
  collapseReplies: string
  repliesLoading: string
  repliesLoadMore: string
  // 点赞（第 163 轮）
  /** 未赞时的按钮文字 / 无障碍名称 */
  likeAdd: string
  /** 已赞时的按钮文字 / 无障碍名称 */
  likeRemove: string
  /** 点赞按钮的 title：`{action}` 是「点赞」/「取消点赞」，`{count}` 是数字文案 */
  likeTitleWithCount: string
  /** 未登录时的操作提示 */
  loginRequired: string
  // 楼中楼二级页（第 163 轮）
  /** 二级页顶部返回按钮 */
  backToComments: string
  /** 二级页标题：`{name}` 是楼主昵称 */
  subpageTitle: string
  /** 二级页无回复 */
  subpageEmpty: string
  /** 二级页加载失败（`{message}` 是接口原因） */
  subpageFailed: string
  /** 只看 UP 主（自绘 tab 旁的开关） */
  onlyUp: string
  onlyUpOn: string
  onlyUpOff: string
  onlyUpUnavailable: string
  // 发评论
  composerPlaceholder: string
  composerSubmit: string
  composerSubmitting: string
  composerLoginHint: string
  composerLogin: string
  composerPosted: string
  // 回复指定评论（第 167 轮）
  /** 一级列表 / 二级页每条评论的回复按钮文字 */
  reply: string
  /** 回复按钮的无障碍名称 + 回复态提示条文案：`{name}` 是对方昵称 */
  replyTo: string
  /** 回复态下的「取消回复」按钮 */
  cancelReply: string
  /** 楼中楼回复发送成功后的 toast */
  replyPosted: string
  /** 图片预览按钮的无障碍名称前缀 */
  picturesPreview: string
  // 时间
  time: CommentTimeLabels
}

const CMN_CN: CommentDrawnMessages = {
  sortHot: '按热度',
  commentsTab: '评论',
  danmakuTab: '弹幕',
  danmakuMissing: '这个视频没有弹幕列表',
  danmaku: {
    countText: '已加载 {loaded} 条 · 全站 {total} 条',
    countTextOnly: '已加载 {loaded} 条弹幕',
    filteredText: '匹配 {loaded} / {all} 条',
    colTime: '时间',
    colContent: '弹幕内容',
    colSentAt: '发送时间',
    searchPlaceholder: '搜索弹幕内容',
    searchClear: '清除搜索',
    searchEmpty: '没有匹配的弹幕',
    refresh: '刷新',
    emptyTitle: '这个视频还没有弹幕',
    emptyDescription: '等第一条弹幕出现吧。',
    noCidTitle: '拿不到视频 cid',
    noCidDescription: '页面数据还没就绪，稍后重试一次。',
    errorTitle: '弹幕加载失败',
    retry: '重试',
    seekTo: '跳转到 {time}',
  },
  season: {
    tab: '合集',
    count: '共 {count} 个视频',
    playAll: '播放全部',
    viewCount: '{count} 播放',
    current: '正在播放',
    episodeAria: '播放合集视频：{title}',
  },
  watchLater: {
    tab: '稍后再看',
    title: '稍后再看',
    count: '共 {count} 个视频',
    refresh: '刷新',
    refreshing: '刷新中…',
    refreshFailed: '刷新失败，请稍后再试',
    clear: '清空',
    clearConfirm: '确定清空稍后再看？清空后无法恢复。',
    clearConfirmYes: '清空',
    clearConfirmNo: '取消',
    cleared: '稍后再看已清空',
    clearFailed: '清空失败，列表已恢复',
    remove: '移除',
    removeAria: '从稍后再看移除：{title}',
    removed: '已从稍后再看移除',
    removeFailed: '移除失败，已恢复',
    loading: '加载中…',
    emptyTitle: '稍后再看是空的',
    emptyDescription: '在视频页点「稍后再看」，视频就会出现在这里。',
    loginTitle: '还没有登录',
    loginDescription: '登录后可以看到你的稍后再看列表。',
    errorTitle: '稍后再看加载失败',
    errorDescription: '加载失败：{reason}',
    retry: '重试',
    current: '正在播放',
    views: '{count} 播放',
    progressPercent: '已看 {percent}%',
    progressDone: '已看完',
    itemAria: '打开视频：{title}',
  },
  sortLatest: '按时间',
  total: '{count} 条评论',
  loadingMore: '加载中…',
  noMore: '没有更多了',
  emptyTitle: '还没有评论',
  emptyDescription: '快来抢个沙发吧。',
  emptyUpTitle: 'UP 主还没有评论',
  emptyUpDescription: '关掉「只看 UP 主」可以看到全部评论。',
  errorTitle: '评论加载失败',
  retry: '重试',
  anonymous: '匿名用户',
  upBadge: 'UP',
  topBadge: '置顶',
  vipBadge: '大会员',
  upLiked: 'UP 主觉得很赞',
  upReplied: 'UP 主回复过',
  repliesCount: '共 {count} 条回复',
  collapseReplies: '收起回复',
  repliesLoading: '加载回复中…',
  repliesLoadMore: '加载更多回复',
  likeAdd: '点赞',
  likeRemove: '取消点赞',
  likeTitleWithCount: '{action}（{count}）',
  loginRequired: '请先登录',
  backToComments: '← 返回评论列表',
  subpageTitle: '回复 @{name}',
  subpageEmpty: '这一楼还没有回复',
  subpageFailed: '回复加载失败：{message}',
  onlyUp: '只看 UP 主',
  onlyUpOn: '只看 UP 主评论',
  onlyUpOff: '显示全部评论',
  onlyUpUnavailable: '当前评论里没有 UP 主',
  composerPlaceholder: '发一条友善的评论',
  composerSubmit: '发布',
  composerSubmitting: '发布中…',
  composerLoginHint: '登录后可以发评论',
  composerLogin: '去登录',
  composerPosted: '评论已发布',
  reply: '回复',
  replyTo: '回复 @{name}',
  cancelReply: '取消回复',
  replyPosted: '回复已发送',
  picturesPreview: '预览图片',
  time: {
    justNow: '刚刚',
    minutesAgo: '{n} 分钟前',
    hoursAgo: '{n} 小时前',
    daysAgo: '{n} 天前',
  },
}

const CMN_TW: CommentDrawnMessages = {
  sortHot: '按熱度',
  commentsTab: '評論',
  danmakuTab: '彈幕',
  danmakuMissing: '這個影片沒有彈幕列表',
  danmaku: {
    countText: '已載入 {loaded} 條 · 全站 {total} 條',
    countTextOnly: '已載入 {loaded} 條彈幕',
    filteredText: '符合 {loaded} / {all} 條',
    colTime: '時間',
    colContent: '彈幕內容',
    colSentAt: '發送時間',
    searchPlaceholder: '搜尋彈幕內容',
    searchClear: '清除搜尋',
    searchEmpty: '沒有符合的彈幕',
    refresh: '重新載入',
    emptyTitle: '這個影片還沒有彈幕',
    emptyDescription: '等第一條彈幕出現吧。',
    noCidTitle: '拿不到影片 cid',
    noCidDescription: '頁面資料還沒就緒，稍後再試一次。',
    errorTitle: '彈幕載入失敗',
    retry: '重試',
    seekTo: '跳轉到 {time}',
  },
  season: {
    tab: '合集',
    count: '共 {count} 部影片',
    playAll: '播放全部',
    viewCount: '{count} 次播放',
    current: '正在播放',
    episodeAria: '播放合集影片：{title}',
  },
  watchLater: {
    tab: '稍後再看',
    title: '稍後再看',
    count: '共 {count} 部影片',
    refresh: '重新載入',
    refreshing: '重新載入中…',
    refreshFailed: '重新載入失敗，請稍後再試',
    clear: '清空',
    clearConfirm: '確定清空稍後再看？清空後無法復原。',
    clearConfirmYes: '清空',
    clearConfirmNo: '取消',
    cleared: '稍後再看已清空',
    clearFailed: '清空失敗，列表已復原',
    remove: '移除',
    removeAria: '從稍後再看移除：{title}',
    removed: '已從稍後再看移除',
    removeFailed: '移除失敗，已復原',
    loading: '載入中…',
    emptyTitle: '稍後再看是空的',
    emptyDescription: '在影片頁點「稍後再看」，影片就會出現在這裡。',
    loginTitle: '還沒有登入',
    loginDescription: '登入後可以看到你的稍後再看列表。',
    errorTitle: '稍後再看載入失敗',
    errorDescription: '載入失敗：{reason}',
    retry: '重試',
    current: '正在播放',
    views: '{count} 次播放',
    progressPercent: '已看 {percent}%',
    progressDone: '已看完',
    itemAria: '開啟影片：{title}',
  },
  sortLatest: '按時間',
  total: '{count} 則留言',
  loadingMore: '載入中…',
  noMore: '沒有更多了',
  emptyTitle: '還沒有留言',
  emptyDescription: '快來搶個頭香吧。',
  emptyUpTitle: 'UP 主還沒有留言',
  emptyUpDescription: '關掉「只看 UP 主」可以看到全部留言。',
  errorTitle: '留言載入失敗',
  retry: '重試',
  anonymous: '匿名使用者',
  upBadge: 'UP',
  topBadge: '置頂',
  vipBadge: '大會員',
  upLiked: 'UP 主覺得很讚',
  upReplied: 'UP 主回覆過',
  repliesCount: '共 {count} 則回覆',
  collapseReplies: '收起回覆',
  repliesLoading: '載入回覆中…',
  repliesLoadMore: '載入更多回覆',
  likeAdd: '按讚',
  likeRemove: '取消按讚',
  likeTitleWithCount: '{action}（{count}）',
  loginRequired: '請先登入',
  backToComments: '← 返回留言列表',
  subpageTitle: '回覆 @{name}',
  subpageEmpty: '這一樓還沒有回覆',
  subpageFailed: '回覆載入失敗：{message}',
  onlyUp: '只看 UP 主',
  onlyUpOn: '只看 UP 主留言',
  onlyUpOff: '顯示全部留言',
  onlyUpUnavailable: '目前留言裡沒有 UP 主',
  composerPlaceholder: '發一則友善的留言',
  composerSubmit: '發佈',
  composerSubmitting: '發佈中…',
  composerLoginHint: '登入後可以發留言',
  composerLogin: '去登入',
  composerPosted: '留言已發佈',
  reply: '回覆',
  replyTo: '回覆 @{name}',
  cancelReply: '取消回覆',
  replyPosted: '回覆已發送',
  picturesPreview: '預覽圖片',
  time: {
    justNow: '剛剛',
    minutesAgo: '{n} 分鐘前',
    hoursAgo: '{n} 小時前',
    daysAgo: '{n} 天前',
  },
}

const JYUT: CommentDrawnMessages = {
  ...CMN_TW,
  sortHot: '按熱度',
  commentsTab: '留言',
  danmakuTab: '彈幕',
  danmakuMissing: '呢條片冇彈幕列表',
  danmaku: {
    countText: '已經載入 {loaded} 條 · 全站 {total} 條',
    countTextOnly: '已經載入 {loaded} 條彈幕',
    filteredText: '夾到 {loaded} / {all} 條',
    colTime: '時間',
    colContent: '彈幕內容',
    colSentAt: '發送時間',
    searchPlaceholder: '搵彈幕內容',
    searchClear: '清走搜尋',
    searchEmpty: '冇夾嘅彈幕',
    refresh: '再載入',
    emptyTitle: '呢條片仲未有彈幕',
    emptyDescription: '等第一條彈幕出現啦。',
    noCidTitle: '搵唔到條片嘅 cid',
    noCidDescription: '頁面資料仲未準備好，遲啲再試。',
    errorTitle: '彈幕載入失敗',
    retry: '再試一次',
    seekTo: '跳去 {time}',
  },
  season: {
    tab: '合集',
    count: '一共 {count} 條片',
    playAll: '播晒佢',
    viewCount: '{count} 次播放',
    current: '播緊呢條',
    episodeAria: '播合集條片：{title}',
  },
  watchLater: {
    tab: '遲啲睇',
    title: '遲啲睇',
    count: '一共 {count} 條片',
    refresh: '再載入',
    refreshing: '再載入緊…',
    refreshFailed: '再載入失敗，遲啲再試',
    clear: '清空',
    clearConfirm: '真係清空「遲啲睇」？清空咗就冇得返轉頭。',
    clearConfirmYes: '清空',
    clearConfirmNo: '唔好',
    cleared: '「遲啲睇」已經清空',
    clearFailed: '清空失敗，已經還原返個列表',
    remove: '移走',
    removeAria: '由「遲啲睇」移走：{title}',
    removed: '已經由「遲啲睇」移走',
    removeFailed: '移走失敗，已經還原',
    loading: '載入緊…',
    emptyTitle: '「遲啲睇」係空嘅',
    emptyDescription: '喺影片頁撳「遲啲睇」，條片就會出現喺呢度。',
    loginTitle: '仲未登入',
    loginDescription: '登入咗就見到你嘅「遲啲睇」清單。',
    errorTitle: '「遲啲睇」載入失敗',
    errorDescription: '載入失敗：{reason}',
    retry: '再試一次',
    current: '播緊呢條',
    views: '{count} 次播放',
    progressPercent: '睇咗 {percent}%',
    progressDone: '睇完喇',
    itemAria: '開影片：{title}',
  },
  sortLatest: '按時間',
  total: '{count} 條留言',
  loadingMore: '載入緊…',
  noMore: '冇更多喇',
  emptyTitle: '仲未有留言',
  emptyDescription: '快啲嚟搶個頭位啦。',
  emptyUpTitle: 'UP 主仲未留言',
  emptyUpDescription: '閂咗「淨係睇 UP 主」就見到晒所有留言。',
  errorTitle: '留言載入失敗',
  retry: '再試一次',
  upLiked: 'UP 主覺得好正',
  upReplied: 'UP 主回覆過',
  repliesCount: '一共 {count} 條回覆',
  collapseReplies: '收埋回覆',
  repliesLoading: '載入緊回覆…',
  repliesLoadMore: '載入多啲回覆',
  likeAdd: '畀個讚',
  likeRemove: '收返個讚',
  likeTitleWithCount: '{action}（{count}）',
  loginRequired: '請先登入',
  backToComments: '← 返去留言列表',
  subpageTitle: '回覆 @{name}',
  subpageEmpty: '呢一樓仲未有回覆',
  subpageFailed: '回覆載入失敗：{message}',
  onlyUp: '淨係睇 UP 主',
  onlyUpOn: '淨係顯示 UP 主留言',
  onlyUpOff: '顯示晒所有留言',
  onlyUpUnavailable: '而家啲留言冇 UP 主',
  composerPlaceholder: '留句好話啦',
  composerSubmit: '發佈',
  composerSubmitting: '發佈緊…',
  composerLoginHint: '登入咗就發得留言',
  composerLogin: '去登入',
  composerPosted: '留言發佈咗',
  reply: '回覆',
  replyTo: '回覆 @{name}',
  cancelReply: '唔覆喇',
  replyPosted: '回覆發送咗',
  picturesPreview: '睇圖',
  time: {
    justNow: '啱啱',
    minutesAgo: '{n} 分鐘前',
    hoursAgo: '{n} 個鐘前',
    daysAgo: '{n} 日前',
  },
}

const EN: CommentDrawnMessages = {
  sortHot: 'Top',
  commentsTab: 'Comments',
  danmakuTab: 'Danmaku',
  danmakuMissing: 'No danmaku list for this video',
  danmaku: {
    countText: '{loaded} loaded · {total} in total',
    countTextOnly: '{loaded} danmaku loaded',
    filteredText: '{loaded} of {all} matched',
    colTime: 'Time',
    colContent: 'Danmaku',
    colSentAt: 'Sent at',
    searchPlaceholder: 'Search danmaku',
    searchClear: 'Clear search',
    searchEmpty: 'No danmaku matches',
    refresh: 'Refresh',
    emptyTitle: 'No danmaku for this video yet',
    emptyDescription: 'Wait for the first danmaku to show up.',
    noCidTitle: 'Video cid unavailable',
    noCidDescription: 'Page data is not ready yet, please retry in a moment.',
    errorTitle: 'Failed to load danmaku',
    retry: 'Retry',
    seekTo: 'Jump to {time}',
  },
  season: {
    tab: 'Collection',
    count: '{count} videos',
    playAll: 'Play all',
    viewCount: '{count} views',
    current: 'Now playing',
    episodeAria: 'Play collection video: {title}',
  },
  watchLater: {
    tab: 'Watch later',
    title: 'Watch later',
    count: '{count} videos',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    refreshFailed: 'Failed to refresh, please try again',
    clear: 'Clear',
    clearConfirm: 'Clear your Watch later? This cannot be undone.',
    clearConfirmYes: 'Clear',
    clearConfirmNo: 'Cancel',
    cleared: 'Watch later cleared',
    clearFailed: 'Failed to clear, list restored',
    remove: 'Remove',
    removeAria: 'Remove from Watch later: {title}',
    removed: 'Removed from Watch later',
    removeFailed: 'Failed to remove, restored',
    loading: 'Loading…',
    emptyTitle: 'Your Watch later is empty',
    emptyDescription: 'Videos you save with “Watch later” will show up here.',
    loginTitle: 'Not signed in',
    loginDescription: 'Sign in to see your Watch later list.',
    errorTitle: 'Failed to load Watch later',
    errorDescription: 'Failed to load: {reason}',
    retry: 'Retry',
    current: 'Now playing',
    views: '{count} views',
    progressPercent: '{percent}% watched',
    progressDone: 'Watched',
    itemAria: 'Open video: {title}',
  },
  sortLatest: 'Newest',
  total: '{count} comments',
  loadingMore: 'Loading…',
  noMore: 'No more comments',
  emptyTitle: 'No comments yet',
  emptyDescription: 'Be the first to comment.',
  emptyUpTitle: 'The uploader has not commented',
  emptyUpDescription: 'Turn off "Uploader only" to see all comments.',
  errorTitle: 'Failed to load comments',
  retry: 'Retry',
  anonymous: 'Anonymous',
  upBadge: 'UP',
  topBadge: 'Pinned',
  vipBadge: 'Premium',
  upLiked: 'Liked by the uploader',
  upReplied: 'Replied by the uploader',
  repliesCount: '{count} replies',
  collapseReplies: 'Hide replies',
  repliesLoading: 'Loading replies…',
  repliesLoadMore: 'Load more replies',
  likeAdd: 'Like',
  likeRemove: 'Unlike',
  likeTitleWithCount: '{action} ({count})',
  loginRequired: 'Please sign in first',
  backToComments: '← Back to comments',
  subpageTitle: 'Replies to @{name}',
  subpageEmpty: 'No replies in this thread yet',
  subpageFailed: 'Failed to load replies: {message}',
  onlyUp: 'Uploader only',
  onlyUpOn: 'Showing uploader comments only',
  onlyUpOff: 'Showing all comments',
  onlyUpUnavailable: 'No uploader comments in the loaded list',
  composerPlaceholder: 'Write a friendly comment',
  composerSubmit: 'Post',
  composerSubmitting: 'Posting…',
  composerLoginHint: 'Sign in to comment',
  composerLogin: 'Sign in',
  composerPosted: 'Comment posted',
  reply: 'Reply',
  replyTo: 'Reply to @{name}',
  cancelReply: 'Cancel reply',
  replyPosted: 'Reply posted',
  picturesPreview: 'Preview image',
  time: {
    justNow: 'just now',
    minutesAgo: '{n} min ago',
    hoursAgo: '{n} h ago',
    daysAgo: '{n} d ago',
  },
}

const MESSAGES: Record<ModuleLocale, CommentDrawnMessages> = {
  'cmn-CN': CMN_CN,
  'cmn-TW': CMN_TW,
  jyut: JYUT,
  en: EN,
}

/** 当前界面语言下的自绘评论区文案（跟随设置实时变化） */
export function useCommentDrawnI18n() {
  const t = computed<CommentDrawnMessages>(() =>
    getModuleMessages(MESSAGES, resolveModuleLocale(settings.value.language)),
  )
  return { t }
}

/** 简单占位符替换（`{count}` / `{n}`） */
export function fillTemplate(template: string, value: number | string): string {
  return template.replace(/\{(?:count|n)\}/g, String(value))
}

/**
 * 具名占位符替换（第 158 轮）：`{loaded}` / `{total}` / `{time}` 这类多占位文案。
 *
 * 缺失的键原样保留（`{total}` 拿不到时组件会换成 {@link DanmakuLabels.countTextOnly}，
 * 不会显示成空格）。数字按千分位分组，与工具条的「15.3 万」形成互补。
 */
export function fillNamed(template: string, values: Record<string, number | string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
    if (!(key in values))
      return whole
    const value = values[key]
    return typeof value === 'number'
      ? value.toLocaleString('en-US')
      : String(value)
  })
}
