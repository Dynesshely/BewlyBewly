import { expect, test } from '@playwright/test'
import { extensionBuilt, launchExtension, patchExtensionSettings, seedFakeLoginCookies, skipReason, stubBackgroundJson, stubPageJson } from './utils'

function recommendation(id: number) {
  const bvid = `BV1Test${String(id).padStart(5, '0')}`
  return {
    id,
    bvid,
    goto: 'av',
    title: `Fixture video ${id}`,
    pic: 'https://i0.hdslb.com/fixture.jpg',
  }
}

test.describe('自绘首页', () => {
  test.skip(!extensionBuilt(), skipReason())

  test('首屏无需等待分页，刷新失败保留列表，迟到的分页不会覆盖刷新结果', async () => {
    const context = await launchExtension({
      viewport: { width: 390, height: 844 },
    })
    const nextPage = Promise.withResolvers<void>()
    let firstPageRequests = 0

    try {
      await seedFakeLoginCookies(context)
      const page = context.pages()[0] ?? await context.newPage()
      await page.route('https://www.bilibili.com/', route => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><body><main id="app"></main></body></html>',
      }))
      await page.route('https://api.bilibili.com/**', async (route) => {
        const url = new URL(route.request().url())
        const headers = {
          'access-control-allow-origin': 'https://www.bilibili.com',
          'access-control-allow-credentials': 'true',
        }
        if (url.pathname === '/x/web-interface/nav') {
          await route.fulfill({
            headers,
            json: {
              code: 0,
              data: {
                wbi_img: {
                  img_url: 'https://i0.hdslb.com/bfs/wbi/0123456789abcdef0123456789abcdef.png',
                  sub_url: 'https://i0.hdslb.com/bfs/wbi/abcdef0123456789abcdef0123456789.png',
                },
              },
            },
          })
          return
        }
        if (url.pathname === '/x/v2/history/toview') {
          const list = [31, 32, 33].map(recommendation)
          await route.fulfill({
            headers,
            json: {
              code: 0,
              data: { list },
            },
          })
          return
        }
        if (url.pathname !== '/x/web-interface/wbi/index/top/feed/rcmd') {
          await route.fulfill({
            headers,
            json: {
              code: 0,
              data: { list: [] },
            },
          })
          return
        }

        if (url.searchParams.get('fresh_idx') !== '1') {
          await nextPage.promise
          await route.fulfill({
            headers,
            json: {
              code: 0,
              data: {
                item: [
                  recommendation(99),
                ],
              },
            },
          })
          return
        }

        firstPageRequests += 1
        if (firstPageRequests === 2) {
          await route.fulfill({
            headers,
            json: { code: -500, message: 'fixture refresh error' },
          })
          return
        }
        const firstId = firstPageRequests === 1
          ? 1
          : 21
        const item = Array.from({ length: 12 }, (_, index) => recommendation(firstId + index))
        await route.fulfill({
          headers,
          json: {
            code: 0,
            data: {
              item: [...item, item[0]],
            },
          },
        })
      })

      await page.goto('https://www.bilibili.com/')
      const home = page.locator('#bewly-home-drawn-root')
      const cards = home.locator('[data-bewly-home-card]')
      const refresh = home.locator('.home-drawn-refresh')
      await expect(home.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(cards).toHaveCount(12)
      const shell = home.locator('.bewly-home-shell')
      expect(await shell.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      const activeTab = home.getByRole('tab', { selected: true })
      await activeTab.press('End')
      await expect(home.locator('#cw-tab-watchLater')).toBeFocused()
      await expect(home.locator('.cw-card')).toHaveCount(3)
      const rail = home.locator('.cw__viewport')
      const wheelConsumed = await rail.evaluate((el) => {
        const wheel = (deltaY: number) => !el.dispatchEvent(new WheelEvent('wheel', {
          deltaY,
          bubbles: true,
          cancelable: true,
        }))
        return [
          wheel(-100),
          wheel(100),
          el.scrollLeft > 0,
        ]
      })
      expect(wheelConsumed).toEqual([false, true, true])

      const paging = page.waitForRequest(request =>
        request.url().includes('/top/feed/rcmd') && new URL(request.url()).searchParams.get('fresh_idx') === '2',
      )
      await shell.evaluate(el => el.scrollTop = el.scrollHeight)
      await paging

      await refresh.click()
      await expect(home.getByRole('alert')).toContainText('fixture refresh error')
      await expect(cards.first()).toContainText('Fixture video 1')
      expect(await shell.evaluate(el => el.scrollTop)).toBeGreaterThan(0)

      await refresh.click()
      await expect(cards.first()).toContainText('Fixture video 21')
      await expect.poll(() => shell.evaluate(el => el.scrollTop)).toBe(0)
      const staleResponse = page.waitForResponse(response =>
        response.url().includes('/top/feed/rcmd') && new URL(response.url()).searchParams.get('fresh_idx') === '2',
      )
      nextPage.resolve()
      await (await staleResponse).finished()
      await expect(cards).toHaveCount(12)
      await expect(home.locator('[data-bewly-home-card="BV1Test00099"]')).toHaveCount(0)
    }
    finally {
      nextPage.resolve()
      await context.close()
    }
  })

  for (const backForwardCache of [true, false]) {
    test(`从视频后退恢复列表、滚动和键盘操作（${backForwardCache ? 'BFCache' : '重新加载文档'}）`, async () => {
      const context = await launchExtension({
        backForwardCache,
        viewport: { width: 900, height: 700 },
      })
      try {
        await seedFakeLoginCookies(context)
        await patchExtensionSettings(context, {
          keyboardSpaceAction: 'currentTab',
          videoCardLinkOpenMode: 'currentTab',
        })
        await stubBackgroundJson(context, [
          {
            match: 'bilibili.com',
            body: { code: -101 },
          },
        ])
        const page = context.pages()[0] ?? await context.newPage()
        await page.addInitScript(() => {
          window.addEventListener('pageshow', (event) => {
            document.documentElement.dataset.restoredFromCache = String(event.persisted)
          })
        })
        await page.route('https://www.bilibili.com/**', route => route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html><body><main id="app"></main></body></html>',
        }))
        await page.route('https://i0.hdslb.com/**', route => route.abort())
        await page.route('https://api.bilibili.com/**', route => route.abort())
        let firstPageRequests = 0
        await stubPageJson(page, [
          {
            match: '/x/web-interface/nav',
            body: {
              code: 0,
              data: {
                wbi_img: {
                  img_url: 'https://i0.hdslb.com/bfs/wbi/0123456789abcdef0123456789abcdef.png',
                  sub_url: 'https://i0.hdslb.com/bfs/wbi/abcdef0123456789abcdef0123456789.png',
                },
              },
            },
          },
          {
            match: '/x/web-interface/wbi/index/top/feed/rcmd',
            body: (requestUrl: string) => {
              const index = Number(new URL(requestUrl).searchParams.get('fresh_idx'))
              if (index === 1)
                firstPageRequests += 1
              const start = (index - 1) * 12 + (firstPageRequests - 1) * 100 + 1
              const item = index <= 2
                ? Array.from({ length: 12 }, (_, i) => recommendation(start + i))
                : []
              return {
                code: 0,
                data: { item },
              }
            },
          },
          {
            match: '/x/web-interface/history/cursor',
            body: {
              code: 0,
              data: { list: [] },
            },
          },
        ])

        await page.goto('https://www.bilibili.com/')
        const home = page.locator('#bewly-home-drawn-root')
        const shell = home.locator('.bewly-home-shell')
        const cards = home.locator('[data-bewly-home-card]')
        const active = home.locator('[data-keyboard-active]')
        await expect(cards.first()).toContainText('Fixture video 1')
        await shell.evaluate(el => el.scrollTop = el.scrollHeight)
        await expect(cards).toHaveCount(24)
        await page.keyboard.press('End')
        for (let i = 0; i < 6; i++)
          await page.keyboard.press('ArrowLeft')
        await expect(active).toHaveAttribute('data-video-title', 'Fixture video 18')
        await shell.evaluate((el) => {
          const card = el.querySelector('[data-keyboard-active]')!
          el.scrollTop += card.getBoundingClientRect().top - el.getBoundingClientRect().top - 180
        })
        const activeOffset = () => active.evaluate(card =>
          card.getBoundingClientRect().top - card.closest('.bewly-home-shell')!.getBoundingClientRect().top,
        )
        const offset = await activeOffset()

        await Promise.all([
          page.waitForURL('**/video/BV1Test00018**'),
          page.keyboard.press('Space'),
        ])
        await page.evaluate(() => history.back())
        await expect(page).toHaveURL('https://www.bilibili.com/')

        await expect(page.locator('html')).toHaveAttribute('data-restored-from-cache', String(backForwardCache))
        await expect(home).toHaveCount(1)
        await expect(cards).toHaveCount(24)
        await expect(active).toHaveAttribute('data-video-title', 'Fixture video 18')
        await expect(active).toBeFocused()
        await expect.poll(async () => Math.abs(await activeOffset() - offset)).toBeLessThanOrEqual(8)
        expect(firstPageRequests).toBe(1)
        await page.keyboard.press('ArrowLeft')
        await expect(active).toHaveAttribute('data-video-title', 'Fixture video 17')
        await expect(active).toBeFocused()

        if (!backForwardCache) {
          await page.evaluate(() => history.pushState(null, '', '?page=Search'))
          await expect(home).toHaveCount(0)
          await page.evaluate(() => history.back())
          await expect(page).toHaveURL('https://www.bilibili.com/')
          await expect(cards).toHaveCount(24)
          await expect(active).toHaveAttribute('data-video-title', 'Fixture video 17')
          expect(firstPageRequests).toBe(1)

          await page.reload()
          await expect(cards.first()).toContainText('Fixture video 101')
          await expect.poll(() => shell.evaluate(el => el.scrollTop)).toBe(0)
          expect(firstPageRequests).toBe(2)

          // 走鼠标同标签页入口，把快照时间拨到过期，再确认返回会请求新推荐。
          await Promise.all([
            page.waitForURL('**/video/BV1Test00101**'),
            cards.first().locator('a[href*="/video/"]').first().click(),
          ])
          const savedVisits = await page.evaluate(() => {
            const key = 'bewly-home-visits-v2'
            const visits = JSON.parse(sessionStorage.getItem(key) ?? '[]') as { savedAt: number }[]
            visits.forEach(visit => visit.savedAt = 0)
            sessionStorage.setItem(key, JSON.stringify(visits))
            return visits.length
          })
          expect(savedVisits).toBeGreaterThan(0)
          await page.evaluate(() => history.back())
          await expect(page).toHaveURL('https://www.bilibili.com/')
          await expect(cards.first()).toContainText('Fixture video 201')
          await expect.poll(() => shell.evaluate(el => el.scrollTop)).toBe(0)
          expect(firstPageRequests).toBe(3)
        }
      }
      finally {
        await context.close()
      }
    })
  }
})
