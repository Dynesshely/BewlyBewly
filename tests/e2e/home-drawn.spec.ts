import { expect, test } from '@playwright/test'
import { extensionBuilt, launchExtension, seedFakeLoginCookies, skipReason } from './utils'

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
})
