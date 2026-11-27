import browser from 'webextension-polyfill'

/**
 * Inject one of the per-page compiled stylesheets at runtime.
 *
 * Page styles are no longer bundled into the main content-script style.css;
 * they are compiled separately by scripts/build-pages-styles.mjs and injected
 * only on the page that needs them.
 *
 * # 第 166 轮：改成「fetch 后注入 <style>」
 *
 * 原来用 `<link rel="stylesheet" href="chrome-extension://…/videoPage.css">`。
 * 扩展重载（edge://extensions 点「重新加载」）后 URL 完全没变，浏览器会继续用
 * **旧缓存**里的 CSS —— 而 content script 已经是新代码：新 JS 写的新变量 + 旧 CSS 的规则，
 * 页面就塌成「标题跑到播放器上方、右侧出现原生弹幕列表和相关推荐」那种样子（用户真机反馈）。
 *
 * 现在改成 `fetch(…, { cache: 'no-store' })` 拿文本再塞进 <style>：
 * - 每次都是磁盘上的最新产物，重载扩展即刻生效；
 * - fetch 失败时退回原来的 <link>（并带 `?v=<时间戳>` 击穿缓存）。
 *
 * @param name file name without extension, e.g. 'homePage'
 */
export function injectPageStyle(name: string): Promise<void> {
  const url = browser.runtime.getURL(`dist/styles/pages/${name}.css`)

  const fallbackLink = (): void => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    // 时间戳只是缓存击穿用，不参与任何逻辑
    link.href = `${url}?v=${Date.now()}`
    link.onload = () => {}
    link.onerror = () => {}
    document.documentElement.appendChild(link)
  }

  return new Promise((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled)
        return
      settled = true
      resolve()
    }

    let request: Promise<Response>
    try {
      request = fetch(url, { cache: 'no-store' })
    }
    catch {
      fallbackLink()
      done()
      return
    }

    request
      .then((response) => {
        if (!response.ok)
          throw new Error(`HTTP ${response.status}`)
        return response.text()
      })
      .then((css) => {
        if (!css.trim()) {
          fallbackLink()
          done()
          return
        }
        const style = document.createElement('style')
        style.dataset.bewlyPageStyle = name
        style.textContent = css
        document.documentElement.appendChild(style)
        done()
      })
      .catch(() => {
        // fetch 被拦 / 404 / 空响应：退回 <link>，至少不会比改动前更差
        fallbackLink()
        done()
      })
  })
}
