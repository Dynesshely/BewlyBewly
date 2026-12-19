import type { BrowserContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { extensionBuilt, launchExtension, skipReason, stubBackgroundJson } from './utils'

async function openFixture(context: BrowserContext) {
  const page = await context.newPage()
  await page.route(/^https:\/\//, (route) => {
    if (route.request().resourceType() !== 'document')
      return route.abort()
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><main id="app"><div id="playerWrap"><video></video></div></main></body></html>',
    })
  })
  return page
}

test.describe('页面增强按需加载', () => {
  test.skip(!extensionBuilt(), skipReason())

  test('非播放页不解析播放模块，站内切到播放列表后才挂载', async () => {
    const context = await launchExtension()
    try {
      await stubBackgroundJson(context, [
        {
          match: 'bilibili.com',
          body: { code: -101 },
        },
      ])
      const page = await openFixture(context)
      const cdp = await context.newCDPSession(page)
      const playbackScripts = new Set<string>()
      cdp.on('Debugger.scriptParsed', ({ url }) => {
        if (/^chrome-extension:\/\/[^/]+\/dist\/contentScripts\/esm\/chunks\/videoPage-[\w-]+\.js$/.test(url))
          playbackScripts.add(url)
      })
      await cdp.send('Debugger.enable')

      await page.goto('https://www.bilibili.com/404')
      await expect(page.locator('#bewly')).toBeAttached()
      expect(playbackScripts.size).toBe(0)

      await page.evaluate(() => history.pushState({}, '', '/list/watchlater/?oid=12345'))
      await expect(page.locator('#bewly-video-page')).toHaveCount(1)
      expect(playbackScripts.size).toBe(1)
    }
    finally {
      await context.close()
    }
  })

  test('搜索与用户空间仍会回退到原生增强', async () => {
    const context = await launchExtension()
    try {
      await stubBackgroundJson(context, [
        {
          match: 'bilibili.com',
          body: { code: -101 },
        },
      ])
      const page = await openFixture(context)
      await page.goto('https://search.bilibili.com/upuser?keyword=fixture')
      await expect(page.locator('#bewly-search-enhance')).toBeAttached()
      await expect(page.locator('#bewly-search-drawn-root')).toHaveCount(0)

      await page.goto('https://space.bilibili.com/123456')
      await expect(page.locator('[data-bewly-space-overlay]')).toBeAttached()
      await expect(page.locator('#bewly-space-drawn-root')).toHaveCount(0)
    }
    finally {
      await context.close()
    }
  })
})
