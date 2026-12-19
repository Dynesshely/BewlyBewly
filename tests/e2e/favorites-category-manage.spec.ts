import type { Page } from '@playwright/test'

import { expect, test } from '@playwright/test'

import {
  clickDockItem,
  launchExtension,
  openHomeFixture,
  patchExtensionSettings,
  seedFakeLoginCookies,
  skipIfExtensionMissing,
  stubPageJson,
  waitForStableCardCount,
} from './utils'

/**
 * 收藏页收藏夹管理（新建）+ 窄屏布局的 stub e2e。
 *
 * 第 145 轮：收藏页换成 ListsDrawn 自绘实现（左侧收藏夹列表 + 右侧卡片网格），
 * 旧用例断言的是胶囊行（.bewly-list-chip），且接口桩打在 background service worker 上。
 * 新实现直接在 content script 里 fetch，SW 桩完全拦不到 —— 因此这里：
 *
 * - 接口桩改用 `stubPageJson`（page.route，后注册先执行，能覆盖 fixture 的通配 handler）；
 * - 断言改成侧栏语义：`.lists-fav-side__item` 数量、`.lists-fav-side__link.is-active`；
 * - 窄屏用例从「胶囊单行」改成「侧栏横排 + 网格 2 列 + 无横向溢出」，测试意图不降级。
 */
/** 新建的收藏夹标题（中英共用，断言时不依赖界面语言） */
const CREATED_FOLDER_TITLE = 'E2E New Folder'
/** 「已创建」toast：跟随界面语言，用双语正则匹配（CI 默认英文） */
const CREATE_OK_RE = /Folder created|收藏夹已创建/i
/** 「创建失败」toast：同上 */
const CREATE_FAIL_RE = /Failed to create folder|创建收藏夹失败/i

const FOLDER_LIST_API = '/x/v3/fav/folder/created/list-all'
const FOLDER_ADD_API = '/x/v3/fav/folder/add'
const RESOURCE_LIST_API = '/x/v3/fav/resource/list'

interface FavFolder {
  id: number
  title: string
  attr: number
  media_count: number
  fav_state: number
  fid: number
}

/** 只统计收藏夹本身（侧栏里的每一行） */
function folderCount(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector('#bewly')?.shadowRoot?.querySelectorAll('.lists-fav-side__item').length ?? 0)
}

/** 当前选中的收藏夹标题（侧栏高亮项） */
function activeFolderTitle(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.querySelector('#bewly')?.shadowRoot?.querySelector('.lists-fav-side__link.is-active')
    return active?.textContent?.trim() ?? ''
  })
}

interface FavoritesStubState {
  folders: FavFolder[]
  createFails: boolean
  /** 当前收藏夹要返回的媒体（按 media_id 索引；缺省为空夹） */
  medias: Record<number, unknown[]>
  nextId: number
}

function initialFolders(): FavFolder[] {
  return [
    {
      id: 1001,
      title: 'E2E 收藏夹 A',
      attr: 0,
      media_count: 1,
      fav_state: 0,
      fid: 1001,
    },
    {
      id: 1002,
      title: 'E2E 收藏夹 B',
      attr: 0,
      media_count: 0,
      fav_state: 0,
      fid: 1002,
    },
  ]
}

/**
 * 收藏接口的**有状态** page 桩：
 * - list-all 返回内存里的收藏夹数组；
 * - add 追加一条（或按开关返回 -500）；
 * - resource/list 按 media_id 返回预置媒体。
 */
async function installFavoritesStub(page: Page, state: FavoritesStubState): Promise<void> {
  await stubPageJson(page, [
    {
      match: FOLDER_LIST_API,
      body: () => ({
        code: 0,
        message: '0',
        data: { list: state.folders, count: state.folders.length },
      }),
    },
    {
      match: FOLDER_ADD_API,
      body: () => {
        if (state.createFails)
          return { code: -500, message: 'E2E 创建失败', data: null }
        const id = state.nextId++
        const folder: FavFolder = {
          id,
          title: CREATED_FOLDER_TITLE,
          attr: 0,
          media_count: 0,
          fav_state: 0,
          fid: id,
        }
        state.folders.push(folder)
        return { code: 0, message: '0', data: folder }
      },
    },
    {
      match: RESOURCE_LIST_API,
      body: (requestUrl: string) => {
        const mediaId = Number(new URL(requestUrl).searchParams.get('media_id')) || 0
        const folder = state.folders.find(item => item.id === mediaId)
        const medias = state.medias[mediaId] ?? []
        return {
          code: 0,
          message: '0',
          data: {
            info: {
              id: mediaId,
              cover: '',
              title: folder?.title ?? '',
              media_count: folder?.media_count ?? medias.length,
            },
            // 真机空收藏夹是 null（不是 []）
            medias: medias.length > 0
              ? medias
              : null,
            has_more: false,
          },
        }
      },
    },
  ])
}

/** 打开收藏页并装好有状态桩；createFails 控制新建是否失败 */
async function setupFavorites(fails: boolean) {
  const context = await launchExtension()
  await patchExtensionSettings(context, { language: 'en' })
  await seedFakeLoginCookies(context)
  const page = await context.newPage()
  await openHomeFixture(page, { minCards: 1 })
  await waitForStableCardCount(page, 2)

  const state: FavoritesStubState = {
    folders: initialFolders(),
    createFails: fails,
    medias: {},
    nextId: 1003,
  }
  await installFavoritesStub(page, state)

  await clickDockItem(page, /favorites|收藏/i)
  // 收藏页首屏需要先拉收藏夹列表 + 默认收藏夹内容，给足超时
  await expect.poll(() => folderCount(page), { timeout: 45_000 }).toBe(2)
  return { context, page, state }
}

/** 点「+ 新建收藏夹」、输入标题并回车提交 */
async function submitCreate(page: Page, title: string): Promise<void> {
  await page.locator('.lists-fav-side__add').click()
  const input = page.locator('.lists-fav-side__create input')
  await expect(input).toBeVisible({ timeout: 15_000 })
  await input.fill(title, { timeout: 15_000 })
  await input.press('Enter')
}

test.describe('收藏页收藏夹管理', () => {
  skipIfExtensionMissing()

  test('新建收藏夹成功后侧栏 +1 并选中新夹', async () => {
    test.setTimeout(180_000)
    const { context, page } = await setupFavorites(false)

    try {
      await submitCreate(page, CREATED_FOLDER_TITLE)

      // 文案跟随界面语言（CI 默认英文），用双语正则匹配
      await expect(page.locator('.Vue-Toastification__toast', { hasText: CREATE_OK_RE }))
        .toHaveCount(1, { timeout: 20_000 })
      await expect.poll(() => folderCount(page), { timeout: 45_000 }).toBe(3)
      // 选中态由新夹标题判断；标题是测试自己写的英文，与界面语言无关
      await expect.poll(() => activeFolderTitle(page), { timeout: 15_000 })
        .toContain(CREATED_FOLDER_TITLE)
      await expect(page.locator('.lists-fav-side__add')).toBeFocused()
    }
    finally {
      await context.close()
    }
  })

  test('新建收藏夹失败时出现 toast 且侧栏数量不变', async () => {
    test.setTimeout(180_000)
    const { context, page } = await setupFavorites(true)

    try {
      await submitCreate(page, 'E2E Failing Folder')

      await expect(page.locator('.Vue-Toastification__toast', { hasText: CREATE_FAIL_RE }))
        .toHaveCount(1, { timeout: 20_000 })
      // 失败时不能新增收藏夹；用轮询兜住「失败后短暂重渲染」的场景
      await expect.poll(() => folderCount(page), { timeout: 15_000 }).toBe(2)
      await expect(page.locator('.lists-fav-side__create input')).toHaveValue('E2E Failing Folder')
    }
    finally {
      await context.close()
    }
  })

  test('手机宽度下管理操作不会被裁掉，键盘可取消或重试重命名', async () => {
    const { context, page, state } = await setupFavorites(false)
    try {
      await page.setViewportSize({ width: 390, height: 720 })
      let attempts = 0
      const submittedNames: string[] = []
      await page.route(url => url.pathname === '/x/v3/fav/folder/edit', async (route) => {
        const form = new URLSearchParams(route.request().postData() ?? '')
        const title = form.get('title') ?? ''
        submittedNames.push(title)
        const headers = {
          'access-control-allow-origin': 'https://www.bilibili.com',
          'access-control-allow-credentials': 'true',
        }
        if (++attempts === 1) {
          await route.fulfill({
            headers,
            json: { code: -500, message: 'Fixture rename failed' },
          })
          return
        }
        state.folders[0].title = title
        await route.fulfill({
          headers,
          json: { code: 0 },
        })
      })

      const side = page.locator('.lists-fav-side')
      const trigger = side.locator('[data-folder-actions="1001"]')
      const panel = side.locator('.lists-fav-side__panel')
      await trigger.focus()
      await trigger.press('Enter')
      await expect(trigger).toHaveAttribute('aria-expanded', 'true')
      await expect(panel.getByRole('button', { name: 'Rename' })).toBeFocused()
      expect(await panel.evaluate((element) => {
        const list = element.parentElement!.querySelector('.lists-fav-side__list')!
        const box = element.getBoundingClientRect()
        return box.top >= list.getBoundingClientRect().bottom && box.right <= window.innerWidth
      })).toBe(true)

      await panel.getByRole('button', { name: 'Delete folder' }).click()
      const cancel = panel.getByRole('button', { name: 'Cancel' })
      await expect(cancel).toBeFocused()
      await cancel.press('Escape')
      await expect(panel).toHaveCount(0)
      await expect(trigger).toBeFocused()

      await trigger.press('Enter')
      await panel.getByRole('button', { name: 'Rename' }).press('Enter')
      const input = panel.getByRole('textbox', { name: 'Rename' })
      await expect(input).toBeFocused()
      await input.fill('Renamed folder')
      await input.press('Enter')
      await expect.poll(() => attempts).toBe(1)
      await expect(input).toHaveValue('Renamed folder')
      await expect(input).toBeFocused()
      await expect(panel.getByRole('button', { name: 'Save' })).toBeEnabled()
      await input.press('Enter')
      await expect(panel).toHaveCount(0)
      await expect(trigger).toHaveAccessibleName('Manage folder: Renamed folder')
      await expect(trigger).toBeFocused()
      expect(submittedNames).toEqual(['Renamed folder', 'Renamed folder'])
    }
    finally {
      await context.close()
    }
  })
})

/**
 * 收藏夹页窄屏（768）走查用例。
 *
 * 新实现是「左侧收藏夹栏 + 右侧网格」，窄屏（<=900px）时侧栏变成顶部**横排**一条
 * （可横向滚动），因此断言口径改成：
 * - 卡片网格固定 2 列（768 档）；
 * - 两栏布局退化为单列（侧栏在上、网格在下）；
 * - 侧栏列表横向排列且不换行撑高；
 * - 收藏页容器 / #bewly 宿主没有横向溢出。
 * document 级别的横向滚动由 B 站原生头部的既有行为决定（不在本用例断言范围内），
 * 实测值写进 annotation 供对照。
 */
const NARROW_MEDIAS = Array.from({ length: 3 }, (_, index) => ({
  id: 2000 + index,
  type: 2,
  title: `E2E narrow card ${index + 1}`,
  cover: 'https://i0.hdslb.com/bfs/archive/e2e-narrow.jpg',
  intro: 'E2E',
  page: 1,
  duration: 120,
  upper: { mid: 1, name: 'E2E UP', face: '' },
  cnt_info: { collect: 0, play: 100, danmaku: 1 },
  link: `bilibili://video/2000${index}`,
  ctime: 1700000000,
  pubtime: 1700000000,
  fav_time: 1700000100 + index,
  bvid: `BVE2ENARROW${index}`,
  ugc: { first_cid: 3000 + index },
}))

test.describe('收藏页窄屏（768）', () => {
  skipIfExtensionMissing()

  test('卡片 2 列、侧栏横排、收藏页无横向溢出', async () => {
    test.setTimeout(180_000)
    const context = await launchExtension()

    try {
      await seedFakeLoginCookies(context)
      const page = await context.newPage()
      // 先设视口再进页面：窄屏样式由媒体查询决定，晚设会让首帧按桌面布局渲染
      await page.setViewportSize({ width: 768, height: 900 })

      await openHomeFixture(page, { minCards: 1 })
      await waitForStableCardCount(page, 2)

      await installFavoritesStub(page, {
        folders: initialFolders().map(folder => ({
          ...folder,
          media_count: folder.id === 1001
            ? NARROW_MEDIAS.length
            : 0,
        })),
        createFails: false,
        medias: { 1001: NARROW_MEDIAS },
        nextId: 1003,
      })

      await clickDockItem(page, /favorites|收藏/i)
      await expect.poll(() => folderCount(page), { timeout: 45_000 }).toBe(2)

      // 等卡片网格出现（3 条收藏）
      await expect.poll(
        () => page.evaluate(() => document.querySelector('#bewly')?.shadowRoot?.querySelectorAll('[data-bewly-list-card]').length ?? 0),
        { timeout: 45_000, message: '收藏页应渲染 3 张卡片' },
      ).toBe(3)

      const layout = await page.evaluate(() => {
        const root = document.querySelector('#bewly')?.shadowRoot
        const grid = root?.querySelector('.bewly-list-grid') as HTMLElement | null
        const pageEl = root?.querySelector('.bewly-list-page') as HTMLElement | null
        const favLayout = root?.querySelector('.lists-fav-layout') as HTMLElement | null
        const sideList = root?.querySelector('.lists-fav-side__list') as HTMLElement | null
        const host = document.querySelector('#bewly') as HTMLElement | null
        const cards = Array.from(grid?.querySelectorAll('[data-bewly-list-card]') ?? []) as HTMLElement[]
        const columns = grid
          ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length
          : 0
        // 第一行卡片数：top 相同的卡片（网格换行判定）
        const firstRowTop = cards[0]
          ? Math.round(cards[0].getBoundingClientRect().top)
          : 0
        const firstRow = cards.filter(card => Math.abs(Math.round(card.getBoundingClientRect().top) - firstRowTop) <= 2).length

        return {
          columns,
          firstRow,
          cardWidth: cards[0]
            ? Math.round(cards[0].getBoundingClientRect().width)
            : 0,
          gridWidth: grid
            ? Math.round(grid.getBoundingClientRect().width)
            : 0,
          // 两栏布局在窄屏应退化为单列（侧栏在上、内容在下）
          favLayoutColumns: favLayout
            ? getComputedStyle(favLayout).gridTemplateColumns.split(' ').filter(Boolean).length
            : 0,
          sidebarDirection: sideList
            ? getComputedStyle(sideList).flexDirection
            : '',
          sidebarWrap: sideList
            ? getComputedStyle(sideList).flexWrap
            : '',
          sidebarHeight: sideList
            ? Math.round(sideList.getBoundingClientRect().height)
            : 0,
          sidebarScrollable: sideList
            ? sideList.scrollWidth > sideList.clientWidth
            : false,
          folderItems: root?.querySelectorAll('.lists-fav-side__item').length ?? 0,
          pageOverflow: pageEl
            ? pageEl.scrollWidth - pageEl.clientWidth
            : -1,
          hostOverflow: host
            ? host.scrollWidth - host.clientWidth
            : -1,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          viewportWidth: window.innerWidth,
        }
      })

      test.info().annotations.push({
        type: 'narrow-768',
        description: JSON.stringify(layout),
      })

      expect(layout.viewportWidth).toBe(768)
      // 768 档：2 列（grid-template-columns 两段 + 第一行两张卡片）
      expect(layout.columns, `768 下网格应为 2 列，实际 ${layout.columns} 列（${JSON.stringify(layout)}）`).toBe(2)
      expect(layout.firstRow, `768 下第一行应排 2 张卡片，实际 ${layout.firstRow}`).toBe(2)
      // 两栏布局退化为单列：侧栏横排成一条，不换行、不撑高
      expect(layout.favLayoutColumns).toBe(1)
      expect(layout.sidebarDirection).toBe('row')
      expect(layout.sidebarWrap).toBe('nowrap')
      expect(layout.sidebarHeight).toBeLessThan(80)
      expect(layout.folderItems).toBe(2)
      // 收藏页自身无横向溢出（document 级别受原生头部影响，只记录不断言）
      expect(layout.pageOverflow, '收藏页容器不应有横向溢出').toBeLessThanOrEqual(1)
      expect(layout.hostOverflow, '#bewly 宿主不应有横向溢出').toBeLessThanOrEqual(1)
    }
    finally {
      await context.close()
    }
  })
})
