import { expect, test } from '@playwright/test'

import { HOME_FIXTURE, launchExtension, patchExtensionSettings, routeBilibiliDocument, seedFakeLoginCookies, skipIfExtensionMissing, stubBackgroundJson } from './utils'

/**
 * 后台消息通道冒烟测试（在线）。
 *
 * 依赖真实 B 站接口，默认跳过；用 E2E_ONLINE=1 运行。
 */
test.describe('后台消息通道', () => {
  skipIfExtensionMissing()
  test.skip(!process.env.E2E_ONLINE, '需要在线环境（设置 E2E_ONLINE=1）')

  test('getRecommendVideos 返回真实数据', async () => {
    test.setTimeout(180_000)

    const context = await launchExtension()

    try {
      const page = await context.newPage()
      await page.goto('https://www.bilibili.com/', { waitUntil: 'domcontentloaded' })
      await expect(page.locator('#bewly')).toHaveCount(1, { timeout: 60_000 })
      await page.waitForTimeout(5_000)

      const session = await page.context().newCDPSession(page)
      const contexts: any[] = []
      session.on('Runtime.executionContextCreated', e => contexts.push(e.context))
      await session.send('Runtime.enable')
      await page.waitForTimeout(1_500)

      const target = contexts.find(c => c.name === 'BewlyBewly')
      expect(target).toBeTruthy()

      const result = await session.send('Runtime.evaluate', {
        expression: '(async () => { try { const r = await chrome.runtime.sendMessage({ contentScriptQuery: \'getRecommendVideos\' }); return JSON.stringify({ code: r && r.code, count: r && r.data && r.data.item ? r.data.item.length : 0 }) } catch (e) { return \'ERR: \' + (e && e.message) } })()',
        contextId: target!.id,
        awaitPromise: true,
        returnByValue: true,
      })

      const value = result.result?.value as string
      expect(value.startsWith('ERR')).toBe(false)
      const parsed = JSON.parse(value)
      expect(parsed.code).toBe(0)
      expect(parsed.count).toBeGreaterThan(0)
    }
    finally {
      await context.close()
    }
  })
})

test.describe('后台请求错误反馈', () => {
  skipIfExtensionMissing()

  test('稍后再看弹层区分 HTTP 错误、真实空列表与登录失效', async () => {
    const context = await launchExtension()
    try {
      await seedFakeLoginCookies(context)
      await patchExtensionSettings(context, { language: 'en' })
      const nav = {
        match: '/x/web-interface/nav',
        body: {
          code: 0,
          data: {
            mid: 123456,
            uname: 'Fixture account',
            level_info: { current_level: 1 },
          },
        },
      }
      const watchLater = '/x/v2/history/toview'
      await stubBackgroundJson(context, [
        nav,
        { match: watchLater, status: 502, body: {} },
        {
          match: 'bilibili.com',
          body: { code: 0, data: {} },
        },
      ])
      const page = await context.newPage()
      await routeBilibiliDocument(page, HOME_FIXTURE)
      await page.goto('https://www.bilibili.com/', { waitUntil: 'domcontentloaded' })

      const toggle = page.locator('#bewly .right-side-item > a[href="https://www.bilibili.com/watchlater/list"]')
      const popover = page.locator('#bewly .right-side-item:has(> a[href="https://www.bilibili.com/watchlater/list"]) .bew-popover')
      await toggle.hover()
      const error = popover.getByRole('alert')
      await expect(error).toContainText('HTTP 502')

      await stubBackgroundJson(context, [
        nav,
        {
          match: watchLater,
          body: {
            code: 0,
            data: { count: 0, list: [] },
          },
        },
        {
          match: 'bilibili.com',
          body: { code: 0, data: {} },
        },
      ])
      await error.getByRole('button', { name: 'Retry' }).click()
      await expect(popover.locator('img[src$="/assets/empty.png"]')).toBeVisible()
      await expect(error).toHaveCount(0)
      await expect(popover).not.toContainText('Please log in first')

      await page.mouse.move(20, 300)
      await expect(popover).toHaveCount(0)
      await stubBackgroundJson(context, [
        nav,
        {
          match: watchLater,
          status: 401,
          body: { code: -101 },
        },
        {
          match: 'bilibili.com',
          body: { code: 0, data: {} },
        },
      ])
      await toggle.hover()
      await expect(popover).toContainText('Please log in first')
      await expect(error).toHaveCount(0)
    }
    finally {
      await context.close()
    }
  })
})
