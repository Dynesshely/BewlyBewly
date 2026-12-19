import type { BrowserContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { launchExtension, patchExtensionSettings, seedFakeLoginCookies, skipIfExtensionMissing, stubBackgroundJson, stubPageJson, waitForServiceWorker } from './utils'

const HISTORY_API = '/x/web-interface/history/cursor'
const DYNAMIC_API = '/x/polymer/web-dynamic/v1/feed/all'
const CHANNEL_API = '/x/web-interface/region/feed/rcmd'
const SPACE_VIDEOS_API = '/x/space/wbi/arc/search'
const searchNav = {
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
}

async function openFixture(context: BrowserContext, body = '<main id="app"></main>') {
  await patchExtensionSettings(context, { language: 'en' })
  await stubBackgroundJson(context, [
    {
      match: 'bilibili.com',
      body: { code: -101 },
    },
  ])
  const page = await context.newPage()
  await page.route(/^https:\/\//, (route) => {
    if (route.request().resourceType() !== 'document')
      return route.abort()
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><body>${body}</body></html>`,
    })
  })
  return page
}

function historyItems(start: number, count: number) {
  const now = Math.floor(Date.now() / 1000)
  return Array.from({ length: count }, (_, index) => {
    const id = start + index
    return {
      title: `History fixture ${id}`,
      cover: 'https://i0.hdslb.com/fixture.jpg',
      author_name: 'Fixture account',
      history: {
        oid: id,
        bvid: `BV1Test${String(id).padStart(5, '0')}`,
        business: 'archive',
        cid: id,
      },
      view_at: now - id,
      progress: 10,
      duration: 120,
    }
  })
}

function dynamicItem(id: string, text: string) {
  return {
    id_str: id,
    type: 'DYNAMIC_TYPE_WORD',
    modules: {
      module_author: { mid: 1, name: 'Fixture account', face: '' },
      module_dynamic: {
        desc: { text },
      },
    },
  }
}

test.describe('浏览反馈', () => {
  skipIfExtensionMissing()

  test('历史翻页失败保留已有卡片，窄屏能按原游标重试', async () => {
    const context = await launchExtension({
      viewport: { width: 390, height: 720 },
    })
    const finishRetry = Promise.withResolvers<void>()
    const requests: number[] = []
    try {
      await seedFakeLoginCookies(context)
      const page = await openFixture(context)
      await stubPageJson(page, [
        {
          match: '/x/v2/history/shadow',
          body: { code: 0, data: false },
        },
      ])
      await page.route(url => url.pathname === HISTORY_API, async (route) => {
        const cursor = Number(new URL(route.request().url()).searchParams.get('max'))
        requests.push(cursor)
        const attempt = requests.filter(value => value === cursor).length
        const headers = {
          'access-control-allow-origin': 'https://www.bilibili.com',
          'access-control-allow-credentials': 'true',
        }
        if (attempt === 1) {
          await route.fulfill({
            headers,
            json: { code: -500, message: 'Fixture history error' },
          })
          return
        }
        if (cursor !== 0)
          await finishRetry.promise
        const data = cursor === 0
          ? {
              list: historyItems(1, 20),
              cursor: { max: 4321, view_at: 12345, business: 'archive' },
            }
          : {
              list: historyItems(21, 1),
              cursor: { max: 0, view_at: 0, business: 'archive' },
            }
        await route.fulfill({
          headers,
          json: { code: 0, data },
        })
      })

      await page.goto('https://www.bilibili.com/history?page=History')
      const list = page.locator('.bewly-list-page')
      const alert = list.getByRole('alert')
      const retry = alert.getByRole('button', { name: 'Retry' })
      const cards = list.locator('[data-video-card]')
      await expect(alert).toContainText('Fixture history error')
      await expect(alert).not.toHaveClass(/is-compact/)
      await retry.click()
      await expect(cards).toHaveCount(20)
      await list.evaluate((element) => {
        const scroll = element.closest('.bewly-scroll-container')!
        scroll.scrollTop = scroll.scrollHeight
      })

      await expect(alert).toHaveClass(/is-compact/)
      await expect(cards).toHaveCount(20)
      expect(await alert.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await retry.focus()
      await retry.press('Enter')
      await expect(retry).toHaveAttribute('aria-disabled', 'true')
      await expect(retry).toBeFocused()
      await expect.poll(() => requests.length).toBe(4)
      await retry.press('Enter')
      finishRetry.resolve()
      await expect(alert).toHaveCount(0)
      await expect(cards).toHaveCount(21)
      expect(requests).toEqual([0, 0, 4321, 4321])
    }
    finally {
      finishRetry.resolve()
      await context.close()
    }
  })

  test('收藏夹列表和内容分别重试，翻页失败保留当前收藏夹和卡片', async () => {
    const context = await launchExtension({
      viewport: { width: 390, height: 720 },
    })
    try {
      await seedFakeLoginCookies(context)
      const page = await openFixture(context)
      let folderRequests = 0
      const contentRequests: string[] = []
      await stubPageJson(page, [
        {
          match: '/x/v3/fav/folder/created/list-all',
          body: () => {
            if (++folderRequests === 1)
              return { code: -500, message: 'Fixture folders error' }
            return {
              code: 0,
              data: {
                list: [
                  { id: 1001, title: 'Empty folder', media_count: 0 },
                  { id: 1002, title: 'Selected folder', media_count: 21 },
                ],
              },
            }
          },
        },
        {
          match: '/x/v3/fav/resource/list',
          body: (url: string) => {
            const params = new URL(url).searchParams
            const folderId = params.get('media_id')
            const pageNumber = Number(params.get('pn'))
            const key = `${folderId}:${pageNumber}`
            const alreadyRequested = contentRequests.includes(key)
            contentRequests.push(key)
            if (folderId === '1001') {
              return {
                code: 0,
                data: { medias: null, has_more: false },
              }
            }
            if (!alreadyRequested)
              return { code: -500, message: `Fixture contents error ${pageNumber}` }
            const medias = Array.from({
              length: pageNumber === 1
                ? 20
                : 1,
            }, (_, index) => {
              const id = 2000 + (pageNumber - 1) * 20 + index
              return {
                id,
                type: 2,
                title: `Favorite video ${id}`,
                bvid: `BVE2EFAV${id}`,
              }
            })
            return {
              code: 0,
              data: { medias, has_more: pageNumber === 1 },
            }
          },
        },
      ])

      await page.goto('https://www.bilibili.com/?page=Favorites')
      const list = page.locator('[data-bewly-lists-drawn="favorites"]')
      const alert = list.getByRole('alert')
      const retry = alert.getByRole('button', { name: 'Retry' })
      const cards = list.locator('[data-bewly-list-card]')
      const activeFolder = list.locator('.lists-fav-side__link.is-active')
      await expect(alert).toContainText('Fixture folders error')
      await retry.click()
      await expect(list.getByText('This folder is empty')).toBeVisible()
      await list.getByRole('button', { name: /^Selected folder\b/ }).click()
      await expect(alert).toContainText('Fixture contents error 1')
      await expect(alert).not.toHaveClass(/is-compact/)
      await retry.click()
      await expect(cards).toHaveCount(20)
      const loadMore = list.getByRole('button', { name: 'Load more' })
      // 若触底观察器已经加载下一页，就会直接出现错误提示。
      await loadMore.or(alert.filter({ hasText: 'Fixture contents error 2' })).evaluate((element) => {
        if (element instanceof HTMLButtonElement)
          element.click()
      })
      await expect(alert).toContainText('Fixture contents error 2')
      await expect(alert).toHaveClass(/is-compact/)
      await expect(cards).toHaveCount(20)
      await expect(loadMore).toHaveCount(0)
      await retry.click()
      await expect(cards).toHaveCount(21)
      await expect(alert).toHaveCount(0)
      await expect(activeFolder).toContainText('Selected folder')
      expect(folderRequests).toBe(2)
      expect(contentRequests).toEqual([
        '1001:1',
        '1002:1',
        '1002:1',
        '1002:2',
        '1002:2',
      ])
    }
    finally {
      await context.close()
    }
  })

  test('综合热门翻页按原页重试，空结果有明确入口', async () => {
    const context = await launchExtension()
    try {
      const page = await openFixture(context, '<main id="app">Native popular</main>')
      const endpoint = '/x/web-interface/popular'
      const video = (aid: number) => ({
        aid,
        title: `Popular video ${aid}`,
        bvid: `BV1Popular${aid}`,
        pic: 'https://i0.hdslb.com/fixture.jpg',
      })
      const signedOut = {
        match: 'bilibili.com',
        body: { code: -101 },
      }
      await stubBackgroundJson(context, [
        {
          match: `${endpoint}?pn=1&`,
          body: {
            code: 0,
            data: {
              list: [
                video(1),
              ],
              no_more: false,
            },
          },
        },
        {
          match: `${endpoint}?pn=2&`,
          body: { code: -500, message: 'Fixture popular error' },
        },
        signedOut,
      ])
      const url = 'https://www.bilibili.com/v/popular/all'
      await page.goto(url)
      const root = page.locator('#bewly-popular-root')
      const cards = root.locator('[data-video-card]')
      const alert = root.getByRole('alert')
      await expect(alert).toContainText('Fixture popular error')
      await expect(alert).toHaveClass(/is-compact/)
      await expect(cards).toHaveText([/Popular video 1/])
      await expect(root.getByRole('button', { name: 'Load more' })).toHaveCount(0)

      await stubBackgroundJson(context, [
        {
          match: `${endpoint}?pn=1&`,
          body: {
            code: 0,
            data: { list: [], no_more: true },
          },
        },
        {
          match: `${endpoint}?pn=2&`,
          body: {
            code: 0,
            data: {
              list: [
                video(1),
                video(2),
              ],
              no_more: true,
            },
          },
        },
        signedOut,
      ])
      await alert.getByRole('button', { name: 'Retry' }).click()
      await expect(cards).toHaveText([/Popular video 1/, /Popular video 2/])
      await expect(alert).toHaveCount(0)

      await page.reload()
      const empty = root.locator('.feedback-state')
      await expect(empty).toHaveText(/Nothing here yet/)
      await expect(empty.getByRole('button', { name: 'Browse the ranking' })).toBeVisible()
      const nativeUrl = `${url}?bewly_native=1`
      await expect(empty.getByRole('link', { name: 'Open the original page' })).toHaveAttribute('href', nativeUrl)
      await page.goto(nativeUrl)
      await expect(page.getByText('Native popular')).toBeVisible()
      await expect(root).toHaveCount(0)
    }
    finally {
      await context.close()
    }
  })

  test('排行榜切换分区不等待旧榜单', async () => {
    const context = await launchExtension()
    try {
      const page = await openFixture(context)
      const worker = await waitForServiceWorker(context)
      await worker.evaluate(() => {
        const fetchBeforeStub = globalThis.fetch
        const scope = globalThis as typeof globalThis & { releaseRank?: () => void }
        globalThis.fetch = async (input, init) => {
          const url = new URL(input instanceof Request
            ? input.url
            : input)
          if (url.pathname !== '/x/web-interface/ranking/v2')
            return fetchBeforeStub(input, init)
          const animation = url.searchParams.get('rid') === '1'
          if (!animation) {
            await new Promise<void>((resolve) => {
              scope.releaseRank = resolve
            })
          }
          return Response.json({
            code: 0,
            data: {
              list: [
                {
                  aid: animation ? 2 : 1,
                  bvid: animation ? 'BV1Rank2' : 'BV1Rank1',
                  title: animation ? 'Animation rank' : 'Old rank',
                  pic: 'https://i0.hdslb.com/fixture.jpg',
                  owner: { mid: 1, name: 'Fixture account' },
                  stat: { view: 1, danmaku: 1 },
                },
              ],
            },
          })
        }
      })

      await page.goto('https://www.bilibili.com/v/popular/rank/all')
      await expect.poll(() => worker.evaluate(() => 'releaseRank' in globalThis)).toBe(true)
      const root = page.locator('#bewly-popular-root')
      await root.locator('.popular-region-tab[href$="/douga"]').click()
      const rows = root.locator('.popular-rank-row')
      await expect(rows).toHaveText([/Animation rank/])
      await worker.evaluate(() => (globalThis as typeof globalThis & { releaseRank?: () => void }).releaseRank?.())
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(rows).toHaveText([/Animation rank/])
    }
    finally {
      await context.close()
    }
  })

  test('每周必看快速切换期号后，重试仍请求当前期', async () => {
    const context = await launchExtension()
    const releaseOldIssue = Promise.withResolvers<void>()
    try {
      const page = await openFixture(context)
      const detailApi = '/x/web-interface/popular/series/one'
      await stubPageJson(page, [
        {
          match: '/x/web-interface/popular/series/list',
          body: {
            code: 0,
            data: {
              list: [
                { number: 2, subject: 'Latest issue' },
                { number: 1, subject: 'Older issue' },
              ],
            },
          },
        },
      ])
      const requests: number[] = []
      await page.route(url => url.pathname === detailApi, async (route) => {
        const issue = Number(new URL(route.request().url()).searchParams.get('number'))
        const alreadyRequested = requests.includes(issue)
        requests.push(issue)
        const headers = {
          'access-control-allow-origin': 'https://www.bilibili.com',
          'access-control-allow-credentials': 'true',
        }
        if (issue === 2)
          await releaseOldIssue.promise
        if (issue === 1 && !alreadyRequested) {
          await route.fulfill({
            headers,
            json: { code: -500, message: 'Fixture weekly error' },
          })
          return
        }
        const video = {
          aid: issue,
          bvid: `BV1Weekly${issue}`,
          title: `Weekly video ${issue}`,
          pic: 'https://i0.hdslb.com/fixture.jpg',
        }
        await route.fulfill({
          headers,
          json: {
            code: 0,
            data: {
              config: { subject: `Issue ${issue}` },
              list: [video],
            },
          },
        })
      })
      await page.goto('https://www.bilibili.com/v/popular/weekly')
      await expect.poll(() => requests).toEqual([2])
      const root = page.locator('#bewly-popular-root')
      const select = root.getByRole('combobox', { name: 'Choose an issue' })
      await select.selectOption('1')
      const alert = root.getByRole('alert')
      await expect(alert).toContainText('Fixture weekly error')
      await expect(alert.getByRole('link')).toHaveAttribute('href', 'https://www.bilibili.com/v/popular/weekly?bewly_native=1')
      await alert.getByRole('button', { name: 'Retry' }).click()
      const cards = root.locator('[data-video-card]')
      await expect(cards).toHaveText([/Weekly video 1/])
      const oldResponse = page.waitForResponse(response =>
        response.url().includes(detailApi) && new URL(response.url()).searchParams.get('number') === '2',
      )
      releaseOldIssue.resolve()
      await (await oldResponse).finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(cards).toHaveText([/Weekly video 1/])
      await expect(select).toHaveValue('1')
      expect(requests).toEqual([2, 1, 1])
    }
    finally {
      releaseOldIssue.resolve()
      await context.close()
    }
  })

  test('空间收藏夹保留深链，切夹和翻页重试不会混入旧结果', async () => {
    const context = await launchExtension()
    const releaseOldFolder = Promise.withResolvers<void>()
    try {
      await seedFakeLoginCookies(context)
      const page = await openFixture(context)
      const resourcesApi = '/x/v3/fav/resource/list'
      const requests: string[] = []
      let folderRequests = 0
      let profileRequests = 0
      await stubPageJson(page, [
        searchNav,
        {
          match: '/x/space/wbi/acc/info',
          body: () => {
            ++profileRequests
            return {
              code: 0,
              data: { mid: 123456, name: 'Fixture creator', face: '' },
            }
          },
        },
        {
          match: SPACE_VIDEOS_API,
          body: {
            code: 0,
            data: {
              list: { vlist: [] },
            },
          },
        },
        {
          match: '/x/relation/stat',
          body: {
            code: 0,
            data: { follower: 1, following: 1 },
          },
        },
        {
          match: '/x/v3/fav/folder/created/list',
          body: () => {
            if (++folderRequests === 1)
              return { code: -500, message: 'Fixture sidebar error' }
            return {
              code: 0,
              data: {
                list: [
                  { id: 1001, title: 'Another folder', media_count: 1 },
                  { id: 1002, title: 'Deep-linked folder', media_count: 2 },
                ],
              },
            }
          },
        },
      ])
      await page.route(url => url.pathname === resourcesApi, async (route) => {
        const params = new URL(route.request().url()).searchParams
        const folder = Number(params.get('media_id'))
        const pn = Number(params.get('pn'))
        const order = params.get('order')
        const key = `${folder}:${order}:${pn}`
        const seen = requests.includes(key)
        requests.push(key)
        const headers = {
          'access-control-allow-origin': 'https://space.bilibili.com',
          'access-control-allow-credentials': 'true',
        }
        if (folder === 1001)
          await releaseOldFolder.promise
        if (pn === 2 && !seen) {
          await route.fulfill({
            headers,
            json: { code: -500, message: 'Fixture folder page error' },
          })
          return
        }
        const id = folder * 10 + pn
        const name = folder === 1001
          ? 'Stale favorite'
          : `${order} favorite ${pn}`
        await route.fulfill({
          headers,
          json: {
            code: 0,
            data: {
              info: { title: 'Fixture folder', media_count: 2 },
              medias: [
                {
                  id,
                  bvid: `BV1SpaceFav${id}`,
                  type: 2,
                  title: name,
                  cover: 'https://i0.hdslb.com/fixture.jpg',
                },
              ],
              has_more: order === 'view' && pn === 1,
            },
          },
        })
      })
      const rootUrl = 'https://space.bilibili.com/123456'
      const folderUrl = `${rootUrl}/favlist?fid=1002`
      await page.goto(folderUrl)
      const root = page.locator('#bewly-space-drawn-root')
      const cards = root.locator('.space-fav__main [data-video-card]')
      const alert = root.getByRole('alert')
      await expect(alert).toContainText('Fixture sidebar error')
      await expect(cards).toHaveText([/mtime favorite 1/])
      await expect(page).toHaveURL(folderUrl)
      await alert.getByRole('button', { name: 'Retry' }).click()

      await root.getByRole('button', { name: /Another folder/ }).click()
      await expect.poll(() => requests.includes('1001:mtime:1')).toBe(true)
      await expect(page).toHaveURL(`${rootUrl}/favlist?fid=1001`)
      await root.getByRole('button', { name: /Deep-linked folder/ }).click()
      await expect(cards).toHaveText([/mtime favorite 1/])

      const lateResponse = page.waitForResponse(response =>
        response.url().includes(resourcesApi) && new URL(response.url()).searchParams.get('media_id') === '1001',
      )
      releaseOldFolder.resolve()
      await (await lateResponse).finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(cards).toHaveText([/mtime favorite 1/])
      await root.getByRole('tab', { name: 'Most played' }).click()
      await expect(cards).toHaveText([/view favorite 1/])
      const loadMore = root.getByRole('button', { name: 'Load more' })
      await loadMore.or(alert.filter({ hasText: 'Fixture folder page error' })).evaluate((element) => {
        if (element instanceof HTMLButtonElement)
          element.click()
      })
      await expect(alert).toContainText('Fixture folder page error')
      await expect(alert).toHaveClass(/is-compact/)
      await expect(cards).toHaveText([/view favorite 1/])
      await alert.getByRole('button', { name: 'Retry' }).click()
      await expect(cards).toHaveText([/view favorite 1/, /view favorite 2/])
      await expect(page).toHaveURL(folderUrl)
      await expect(root.getByRole('link', { name: 'Open in native page' }))
        .toHaveAttribute('href', `${folderUrl}&bewly_native=1`)
      expect(folderRequests).toBe(2)
      expect(profileRequests).toBe(1)
      expect(requests).toEqual([
        '1002:mtime:1',
        '1001:mtime:1',
        '1002:mtime:1',
        '1002:view:1',
        '1002:view:2',
        '1002:view:2',
      ])

      await root.getByRole('tab', { name: 'Home' }).click()
      await expect(page).toHaveURL(rootUrl)
      await expect(root.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true')
      await expect(root.getByText('No uploads yet')).toBeVisible()
    }
    finally {
      releaseOldFolder.resolve()
      await context.close()
    }
  })

  test('空间投稿按原页重试，切换排序与主标签不会串列表', async () => {
    const context = await launchExtension()
    const releaseOldSort = Promise.withResolvers<void>()
    try {
      await seedFakeLoginCookies(context)
      const page = await openFixture(context, '<main id="app">Native space</main>')
      await stubPageJson(page, [
        searchNav,
        {
          match: '/x/space/wbi/acc/info',
          body: {
            code: 0,
            data: {
              mid: 123456,
              name: 'Fixture creator',
              face: '',
              sign: '',
            },
          },
        },
        {
          match: '/x/relation/stat',
          body: {
            code: 0,
            data: { follower: 1, following: 1 },
          },
        },
        {
          match: '/x/polymer/web-dynamic/v1/feed/space',
          body: {
            code: 0,
            data: { items: [], has_more: false },
          },
        },
      ])
      const requests: string[] = []
      const item = (aid: number, title: string) => ({
        aid,
        title,
        bvid: `BV1Space${aid}`,
        pic: 'https://i0.hdslb.com/fixture.jpg',
      })
      await page.route(url => url.pathname === SPACE_VIDEOS_API, async (route) => {
        const params = new URL(route.request().url()).searchParams
        const sort = params.get('order')
        const pn = Number(params.get('pn'))
        const key = `${sort}:${pn}`
        const attempt = requests.filter(request => request === key).length + 1
        requests.push(key)
        const headers = {
          'access-control-allow-origin': 'https://space.bilibili.com',
          'access-control-allow-credentials': 'true',
        }
        if (sort === 'pubdate' && pn === 2 && attempt === 1) {
          await route.fulfill({
            headers,
            json: { code: -500, message: 'Fixture uploads error' },
          })
          return
        }
        if (sort === 'click') {
          if (attempt === 1) {
            await releaseOldSort.promise
          }
          else {
            await route.fulfill({
              headers,
              json: { code: -500, message: 'Fixture sort error' },
            })
            return
          }
        }
        let video = item(pn, `Latest video ${pn}`)
        if (sort === 'stow')
          video = item(3, `Favorited video ${attempt}`)
        if (sort === 'click')
          video = item(4, 'Old result')
        await route.fulfill({
          headers,
          json: {
            code: 0,
            data: {
              list: {
                vlist: [video],
              },
              page: {
                count: sort === 'pubdate'
                  ? 21
                  : 1,
                pn,
                ps: 20,
              },
            },
          },
        })
      })

      const spaceUrl = 'https://space.bilibili.com/123456'
      await page.goto(spaceUrl)
      const root = page.locator('#bewly-space-drawn-root')
      const cards = root.locator('.space-grid [data-video-card]')
      const alert = root.getByRole('alert')
      await expect(alert).toContainText('Fixture uploads error')
      await expect(alert).toHaveClass(/is-compact/)
      await expect(cards).toHaveText([/Latest video 1/])
      await alert.getByRole('button', { name: 'Retry' }).click()
      await expect(cards).toHaveText([/Latest video 1/, /Latest video 2/])

      const played = root.getByRole('tab', { name: 'Most played' })
      const favorited = root.getByRole('tab', { name: 'Most favorited' })
      await played.click()
      await expect.poll(() => requests.at(-1)).toBe('click:1')
      await favorited.click()
      await expect(cards).toHaveText([/Favorited video 1/])
      const oldResponse = page.waitForResponse(response =>
        response.url().includes(SPACE_VIDEOS_API) && new URL(response.url()).searchParams.get('order') === 'click',
      )
      releaseOldSort.resolve()
      await (await oldResponse).finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(cards).toHaveText([/Favorited video 1/])

      await root.getByRole('tab', { name: 'Dynamics' }).click()
      await expect(root.getByText('No dynamics yet')).toBeVisible()
      await root.getByRole('tab', { name: 'Home' }).click()
      await expect(favorited).toHaveAttribute('aria-selected', 'true')
      await expect(cards).toHaveText([/Favorited video 2/])

      await played.click()
      await expect(alert).toContainText('Fixture sort error')
      await expect(alert).not.toHaveClass(/is-compact/)
      await alert.getByRole('link', { name: 'Open in the original page' }).click()
      await expect(page).toHaveURL(`${spaceUrl}?bewly_native=1`)
      await expect(page.getByText('Native space')).toBeVisible()
      await expect(root).toHaveCount(0)
      expect(requests).toEqual([
        'pubdate:1',
        'pubdate:2',
        'pubdate:2',
        'click:1',
        'stow:1',
        'stow:1',
        'click:1',
      ])
    }
    finally {
      releaseOldSort.resolve()
      await context.close()
    }
  })

  test('分区翻页失败保留卡片并重试原页，空分区可打开原版', async () => {
    const context = await launchExtension()
    try {
      const page = await openFixture(context, '<main id="app" class="feedchannel">Native channel</main>')
      const requests: number[] = []
      let empty = false
      const video = (id: number) => ({
        aid: id,
        bvid: `BV1Channel${id}`,
        title: `Channel video ${id}`,
        cover: 'https://i0.hdslb.com/fixture.jpg',
      })
      await stubPageJson(page, [
        {
          match: CHANNEL_API,
          body: (url: string) => {
            const id = Number(new URL(url).searchParams.get('display_id'))
            requests.push(id)
            if (id === 3 && requests.filter(value => value === 3).length === 1)
              return { code: -500, message: 'Fixture channel error' }
            const archives = empty || id === 4
              ? []
              : id === 2
                ? [
                    video(1),
                  ]
                : [
                    video(1),
                    video(2),
                  ]
            return {
              code: 0,
              data: { archives },
            }
          },
        },
      ])

      await page.goto('https://www.bilibili.com/c/douga/')
      const root = page.locator('#bewly-channel-drawn-root')
      const alert = root.getByRole('alert')
      const cards = root.locator('[data-video-card]')
      await expect(alert).toContainText('Fixture channel error')
      await expect(alert).toHaveClass(/is-compact/)
      await expect(cards).toHaveText([/Channel video 1/])
      await expect(root.getByRole('button', { name: 'Load more' })).toHaveCount(0)
      await alert.getByRole('button', { name: 'Retry' }).click()
      await expect(cards).toHaveText([/Channel video 1/, /Channel video 2/])
      await expect(root.getByText('No more videos')).toBeVisible()
      expect(requests).toEqual([2, 3, 3, 4])

      empty = true
      await page.goto('https://www.bilibili.com/c/douga/?fixture=empty')
      const emptyState = root.locator('.feedback-state')
      await expect(emptyState).toHaveAttribute('role', 'status')
      await emptyState.getByRole('link', { name: 'Open in the original page' }).click()
      await expect(page).toHaveURL('https://www.bilibili.com/c/douga/?fixture=empty&bewly_native=1')
      await expect(page.getByText('Native channel')).toBeVisible()
      await expect(root).toHaveCount(0)
      expect(requests).toEqual([2, 3, 3, 4, 2])
    }
    finally {
      await context.close()
    }
  })

  test('动态翻页失败按原游标重试，频道错误可返回原版', async () => {
    const context = await launchExtension()
    try {
      await seedFakeLoginCookies(context)
      const page = await openFixture(context)
      const offsets: Array<string | null> = []
      let videoRequests = 0
      await stubPageJson(page, [
        searchNav,
        {
          match: DYNAMIC_API,
          body: (url: string) => {
            const params = new URL(url).searchParams
            if (params.get('type') === 'video') {
              ++videoRequests
              return { code: -500, message: 'Fixture video error' }
            }
            if (params.get('page') === '1') {
              return {
                code: 0,
                data: {
                  items: [
                    dynamicItem('1', 'First dynamic'),
                  ],
                  offset: 'first-offset',
                  has_more: true,
                },
              }
            }
            offsets.push(params.get('offset'))
            if (offsets.length === 1)
              return { code: -500, message: 'Fixture dynamic error' }
            return {
              code: 0,
              data: {
                items: [
                  dynamicItem('2', 'Second dynamic'),
                ],
                has_more: false,
              },
            }
          },
        },
      ])

      await page.goto('https://t.bilibili.com/')
      const root = page.locator('#bewly-dynamic-drawn-root')
      const alert = root.getByRole('alert')
      const cards = root.locator('.dynamic-card')
      await expect(alert).toContainText('Fixture dynamic error')
      await expect(alert).toHaveClass(/is-compact/)
      await expect(cards).toHaveText([/First dynamic/])
      await alert.getByRole('button', { name: 'Retry' }).click()
      await expect(cards).toHaveText([/First dynamic/, /Second dynamic/])
      expect(offsets).toEqual(['first-offset', 'first-offset'])

      await root.getByRole('tab', { name: 'Videos' }).click()
      await expect(alert).toContainText('Fixture video error')
      await expect(alert).not.toHaveClass(/is-compact/)
      await alert.getByRole('link', { name: 'Open in the original page' }).click()
      await expect(page).toHaveURL('https://t.bilibili.com/?tab=video&bewly_native=1')
      await expect(page.locator('#app')).not.toHaveCSS('display', 'none')
      await expect(root).toHaveCount(0)
      expect(videoRequests).toBe(1)
    }
    finally {
      await context.close()
    }
  })

  test('快速切回原频道时，迟到的分页不能覆盖当前动态', async () => {
    const context = await launchExtension()
    const releaseAppend = Promise.withResolvers<void>()
    try {
      await seedFakeLoginCookies(context)
      const page = await openFixture(context)
      let allRequests = 0
      await stubPageJson(page, [searchNav])
      await page.route(url => url.pathname === DYNAMIC_API, async (route) => {
        const params = new URL(route.request().url()).searchParams
        const append = params.get('page') === '2'
        const current = params.get('type') === 'all' && !append
          ? ++allRequests
          : 0
        if (append)
          await releaseAppend.promise
        const item = append
          ? dynamicItem('2', 'Stale dynamic')
          : current === 1
            ? dynamicItem('1', 'Initial dynamic')
            : dynamicItem('3', 'Current dynamic')
        await route.fulfill({
          headers: {
            'access-control-allow-origin': 'https://t.bilibili.com',
            'access-control-allow-credentials': 'true',
          },
          json: {
            code: 0,
            data: {
              items: [item],
              offset: 'first-offset',
              has_more: current === 1,
            },
          },
        })
      })
      const appendRequest = page.waitForRequest(request =>
        request.url().includes(DYNAMIC_API) && new URL(request.url()).searchParams.get('page') === '2',
      )
      await page.goto('https://t.bilibili.com/')
      await appendRequest
      const root = page.locator('#bewly-dynamic-drawn-root')
      const cards = root.locator('.dynamic-card')
      await root.getByRole('tab', { name: 'Videos' }).click()
      await root.getByRole('tab', { name: 'All' }).click()
      await expect(cards).toHaveText([/Current dynamic/])

      const appendResponse = page.waitForResponse(response =>
        response.url().includes(DYNAMIC_API) && new URL(response.url()).searchParams.get('page') === '2',
      )
      releaseAppend.resolve()
      await (await appendResponse).finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(cards).toHaveText([/Current dynamic/])
    }
    finally {
      releaseAppend.resolve()
      await context.close()
    }
  })

  test('搜索原版出口保留关键词、筛选和页码，返回时恢复自绘搜索', async () => {
    const context = await launchExtension()
    try {
      const page = await openFixture(context)
      const url = 'https://search.bilibili.com/all?keyword=fixture&page=2&order=pubdate&duration=2'
      let searches = 0
      await stubPageJson(page, [
        searchNav,
        {
          match: '/x/web-interface/wbi/search/type',
          body: () => {
            searches += 1
            return {
              code: 0,
              data: { page: 2, result: [] },
            }
          },
        },
      ])
      await page.goto(url)
      const root = page.locator('#bewly-search-drawn-root')
      const empty = root.locator('.feedback-state')
      await expect(empty).toHaveAttribute('role', 'status')
      await empty.locator('a[href*="bewly_native"]').click()
      await expect(page).toHaveURL(`${url}&bewly_native=1`)
      await expect(page.locator('#bewly-search-enhance')).toBeAttached()
      await expect(root).toHaveCount(0)
      expect(searches).toBe(1)
      await page.evaluate(() => history.back())
      await expect(page).toHaveURL(url)
      await expect(empty).toHaveAttribute('role', 'status')
    }
    finally {
      await context.close()
    }
  })

  test('搜索翻页失败时保留旧结果，重试请求失败的页码', async () => {
    const context = await launchExtension()
    try {
      const page = await openFixture(context)
      const requests: number[] = []
      await stubPageJson(page, [
        searchNav,
        {
          match: '/x/web-interface/wbi/search/type',
          body: (url: string) => {
            const index = Number(new URL(url).searchParams.get('page'))
            requests.push(index)
            if (requests.length === 2)
              return { code: -500, message: 'Fixture search error' }
            const result = [
              {
                aid: index,
                bvid: `BV1Fixture0${index}`,
                title: `Search result page ${index}`,
                pic: 'https://i0.hdslb.com/fixture.jpg',
              },
            ]
            return {
              code: 0,
              data: {
                page: index,
                numPages: 2,
                numResults: 2,
                result,
              },
            }
          },
        },
      ])
      const initialUrl = 'https://search.bilibili.com/all?keyword=fixture&page=2'
      await page.goto(initialUrl)
      const root = page.locator('#bewly-search-drawn-root')
      const card = root.locator('[data-video-card]')
      await expect(card).toContainText('Search result page 2')
      const historyLength = await page.evaluate(() => history.length)
      const firstPage = root.getByRole('button', { name: 'Go to page 1' })
      await firstPage.focus()
      await firstPage.press('Enter')
      const alert = root.getByRole('alert')
      const retry = alert.getByRole('button', { name: 'Retry' })
      await expect(alert).toHaveClass(/is-compact/)
      await expect(card).toContainText('Search result page 2')
      await expect(page).toHaveURL(initialUrl)
      expect(await page.evaluate(() => history.length)).toBe(historyLength)
      await expect(retry).toBeFocused()
      await retry.press('Enter')
      await expect(card).toContainText('Search result page 1')
      await expect(alert).toHaveCount(0)
      await expect(page).toHaveURL('https://search.bilibili.com/all?keyword=fixture')
      await expect(root.locator('.search-drawn-summary')).toBeFocused()
      expect(await page.evaluate(() => history.length)).toBe(historyLength + 1)

      await page.evaluate(() => history.back())
      await expect(page).toHaveURL(initialUrl)
      await expect(card).toContainText('Search result page 2')
      expect(requests).toEqual([2, 1, 1])
    }
    finally {
      await context.close()
    }
  })

  test('窄屏搜索可直接调整筛选、重置和跳页', async () => {
    const context = await launchExtension({
      viewport: { width: 320, height: 720 },
    })
    try {
      const page = await openFixture(context)
      const requests: string[] = []
      await stubPageJson(page, [
        searchNav,
        {
          match: '/x/web-interface/wbi/search/type',
          body: (url: string) => {
            const params = new URL(url).searchParams
            const pn = Number(params.get('page'))
            const order = params.get('order') || 'totalrank'
            requests.push(`${order}:${pn}`)
            return {
              code: 0,
              data: {
                page: pn,
                numPages: 4,
                numResults: 80,
                result: [
                  {
                    aid: pn,
                    bvid: `BV1Mobile${pn}`,
                    title: `${order} result ${pn}`,
                    pic: 'https://i0.hdslb.com/fixture.jpg',
                  },
                ],
              },
            }
          },
        },
      ])
      const url = 'https://search.bilibili.com/all?keyword=fixture'
      await page.goto(url)
      const root = page.locator('#bewly-search-drawn-root')
      const card = root.locator('[data-video-card]')
      const sort = root.getByRole('combobox', { name: 'Sort by' })
      const pager = root.getByRole('combobox', { name: 'Result pagination' })
      const clear = root.getByRole('button', { name: 'Clear filters' })
      await expect(sort).toBeVisible()
      await expect(root.getByRole('combobox', { name: 'Duration' })).toBeVisible()
      await expect(root.getByRole('combobox', { name: 'Category' })).toBeVisible()
      await expect(clear).toHaveCount(0)
      await sort.selectOption('pubdate')
      await expect(card).toHaveText(/pubdate result 1/)
      await expect(page).toHaveURL(`${url}&order=pubdate`)
      await expect(clear).toBeVisible()
      await clear.click()
      await expect(sort).toHaveValue('totalrank')
      await expect(card).toHaveText(/totalrank result 1/)
      await pager.selectOption('4')
      await expect(page).toHaveURL(`${url}&page=4`)
      await expect(pager).toHaveValue('4')
      await expect(card).toHaveText(/totalrank result 4/)
      expect(await root.locator('.search-filters, .search-pagination').evaluateAll(elements =>
        elements.every(element => element.scrollWidth <= element.clientWidth),
      )).toBe(true)
      expect(requests).toEqual([
        'totalrank:1',
        'pubdate:1',
        'totalrank:1',
        'totalrank:4',
      ])
    }
    finally {
      await context.close()
    }
  })
})
