import { isSearchPage } from './searchPage/dom'
import { isSpacePage } from './spacePage/dom'
import { isNativeVideoPage } from './videoPage/dom'

/** 这些增强只在自己的页面加载，公共入口只保留 URL 判定。 */
export function setupPageModules(): () => void {
  const teardown: (() => void)[] = []
  let disposed = false

  function report(module: string, error: unknown) {
    console.warn(`[bewly] ${module} setup failed`, error)
  }

  async function setupSearch() {
    try {
      const drawn = await import('./views/Search/mount')
      if (disposed)
        return
      teardown.push(drawn.teardownSearchDrawnPage)
      const takenOver = await drawn.setupSearchDrawnPage()
      if (disposed)
        drawn.teardownSearchDrawnPage()
      if (takenOver)
        return
    }
    catch (error) {
      report('search results', error)
    }
    if (disposed)
      return

    const native = await import('./searchPage')
    if (disposed)
      return
    teardown.push(native.teardownSearchEnhance)
    native.setupSearchEnhance()
  }

  async function setupSpace() {
    try {
      const drawn = await import('./views/Space/mount')
      if (disposed)
        return
      teardown.push(drawn.teardownSpaceDrawnPage)
      const takenOver = await drawn.setupSpaceDrawnPage()
      if (disposed)
        drawn.teardownSpaceDrawnPage()
      if (takenOver)
        return
    }
    catch (error) {
      report('space feed', error)
    }
    if (disposed)
      return

    const native = await import('./spacePage')
    if (disposed)
      return
    teardown.push(native.teardownSpacePage)
    native.setupSpacePage()
  }

  if (isSearchPage())
    void setupSearch().catch(error => report('native search', error))
  if (isSpacePage())
    void setupSpace().catch(error => report('native space', error))

  async function setupPlayback() {
    const video = await import('./videoPage')
    if (disposed)
      return
    teardown.push(video.teardownVideoPage)
    video.setupVideoPage()
  }

  let watchingPlayback = false
  let loadedPlayback = false
  let iframeTimer: number | undefined
  let routeTimer: number | undefined
  const navigation = (window as Window & { navigation?: EventTarget }).navigation

  function stopWatchingPlayback() {
    if (!watchingPlayback)
      return
    watchingPlayback = false
    window.removeEventListener('popstate', checkPlayback)
    window.removeEventListener('hashchange', checkPlayback)
    window.removeEventListener('historyChange', schedulePlaybackCheck)
    navigation?.removeEventListener('currententrychange', checkPlayback)
    window.clearInterval(iframeTimer)
    window.clearTimeout(routeTimer)
  }

  function checkPlayback() {
    if (disposed || loadedPlayback || !isNativeVideoPage())
      return
    loadedPlayback = true
    stopWatchingPlayback()
    void setupPlayback().catch(error => report('video playback', error))
  }

  function schedulePlaybackCheck() {
    // 页面世界的 History API 包装会先发事件，之后才写入 URL。
    window.clearTimeout(routeTimer)
    routeTimer = window.setTimeout(checkPlayback, 0)
  }

  if (isNativeVideoPage()) {
    checkPlayback()
  }
  else {
    watchingPlayback = true
    window.addEventListener('popstate', checkPlayback)
    window.addEventListener('hashchange', checkPlayback)
    window.addEventListener('historyChange', schedulePlaybackCheck)
    navigation?.addEventListener('currententrychange', checkPlayback)
    // 抽屉 iframe 可能从 about:blank 起步，保留原有轮询兜底。
    if (window.self !== window.top)
      iframeTimer = window.setInterval(checkPlayback, 500)
  }

  return () => {
    disposed = true
    stopWatchingPlayback()
    teardown.splice(0).forEach(cleanup => cleanup())
  }
}
