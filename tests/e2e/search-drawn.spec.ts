import { expect, test } from '@playwright/test'
import { extensionBuilt, launchExtension, patchExtensionSettings, skipReason, stubBackgroundJson, stubPageJson } from './utils'

const SEARCH_URL = 'https://search.bilibili.com/all?keyword=fixture&page=2&order=pubdate&duration=2'
const SEARCH_ENDPOINT = '/x/web-interface/wbi/search/type'

test.describe('自绘搜索结果', () => {
  test.skip(!extensionBuilt(), skipReason())

  for (const backForwardCache of [true, false]) {
    test(`从视频返回搜索结果（${backForwardCache ? 'BFCache' : '重新加载文档'}）`, async () => {
      const context = await launchExtension({
        backForwardCache,
        viewport: { width: 900, height: 700 },
      })
      const releaseFirstPage = Promise.withResolvers<void>()
      const firstPageRequested = Promise.withResolvers<void>()
      let secondPageRequests = 0

      try {
        await patchExtensionSettings(context, { videoCardLinkOpenMode: 'currentTab' })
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
        await page.route('https://**.bilibili.com/**', (route) => {
          if (route.request().resourceType() !== 'document')
            return route.abort()
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><body><main id="app"></main></body></html>',
          })
        })
        await page.route('https://i0.hdslb.com/**', route => route.abort())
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
        ])
        await page.route(url => url.pathname === SEARCH_ENDPOINT, async (route) => {
          const params = new URL(route.request().url()).searchParams
          const index = Number(params.get('page'))
          if (index === 1) {
            firstPageRequested.resolve()
            await releaseFirstPage.promise
          }
          else {
            secondPageRequests += 1
          }
          const result = Array.from({ length: 24 }, (_, i) => {
            const id = index * 100 + i + 1
            const bvid = `BV1Test${String(id).padStart(5, '0')}`
            return {
              aid: id,
              bvid,
              title: `Search fixture ${id}`,
              pic: 'https://i0.hdslb.com/fixture.jpg',
            }
          })
          await route.fulfill({
            headers: {
              'access-control-allow-origin': 'https://search.bilibili.com',
              'access-control-allow-credentials': 'true',
            },
            json: {
              code: 0,
              data: {
                page: index,
                pagesize: 24,
                numResults: 48,
                numPages: 2,
                result,
              },
            },
          })
        })

        await page.goto(SEARCH_URL)
        const root = page.locator('#bewly-search-drawn-root')
        const shell = root.locator('.bewly-search-shell')
        const cards = root.locator('[data-search-card]')
        const active = root.locator('[data-bewly-page-active]')
        const currentPage = root.locator('[aria-current="page"]')
        await expect(cards).toHaveCount(24)
        await expect(currentPage).toHaveText('2')
        await page.keyboard.press('End')
        for (let i = 0; i < 9; i++)
          await page.keyboard.press('ArrowUp')
        await expect(active).toHaveAttribute('data-video-title', 'Search fixture 215')
        await shell.evaluate((el) => {
          const card = el.querySelector('[data-bewly-page-active]')!
          el.scrollTop += card.getBoundingClientRect().top - el.getBoundingClientRect().top - 130
        })
        const activeOffset = () => active.evaluate(card =>
          card.getBoundingClientRect().top - card.closest('.bewly-search-shell')!.getBoundingClientRect().top,
        )
        const offset = await activeOffset()

        await Promise.all([
          page.waitForURL('**/video/BV1Test00215**'),
          page.keyboard.press('Enter'),
        ])
        await page.evaluate(() => history.back())
        await expect(page).toHaveURL(SEARCH_URL)
        await expect(page.locator('html')).toHaveAttribute('data-restored-from-cache', String(backForwardCache))
        await expect(cards.first()).toContainText('Search fixture 201')
        await expect(active).toHaveAttribute('data-video-title', 'Search fixture 215')
        await expect(active).toBeFocused()
        await expect.poll(async () => Math.abs(await activeOffset() - offset)).toBeLessThanOrEqual(8)
        expect(secondPageRequests).toBe(1)
        await page.keyboard.press('ArrowUp')
        await expect(active).toHaveAttribute('data-video-title', 'Search fixture 214')
        await expect(active).toBeFocused()

        if (!backForwardCache) {
          // 模拟站内路由先写地址再加载；分页按钮本身会等成功后才写入历史。
          await page.evaluate(() => {
            const url = new URL(location.href)
            url.searchParams.delete('page')
            history.pushState({}, '', url)
          })
          await firstPageRequested.promise
          await page.evaluate(() => history.back())
          await expect(page).toHaveURL(SEARCH_URL)
          await expect(currentPage).toHaveText('2')
          const staleResponse = page.waitForResponse(response => new URL(response.url()).pathname === SEARCH_ENDPOINT)
          releaseFirstPage.resolve()
          await (await staleResponse).finished()
          await expect(cards.first()).toContainText('Search fixture 201')
          expect(secondPageRequests).toBe(1)

          await page.reload()
          await expect(cards.first()).toContainText('Search fixture 201')
          await expect.poll(() => shell.evaluate(el => el.scrollTop)).toBe(0)
          expect(secondPageRequests).toBe(2)
        }
      }
      finally {
        releaseFirstPage.resolve()
        await context.close()
      }
    })
  }
})
