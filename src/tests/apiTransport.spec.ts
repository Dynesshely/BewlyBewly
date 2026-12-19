import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import browser from 'webextension-polyfill'
import auth from '~/background/messageListeners/api/auth'
import video from '~/background/messageListeners/api/video'
import watchLater from '~/background/messageListeners/api/watchLater'
import { apiListenerFactory } from '~/background/utils'
import api from '~/utils/api'

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      sendMessage: vi.fn(),
    },
  },
}))

const sendMessage = vi.mocked(browser.runtime.sendMessage)
const listen = apiListenerFactory({
  ...auth,
  ...video,
  ...watchLater,
})
const fetch = vi.fn<typeof globalThis.fetch>()
const emptyList = {
  code: 0,
  data: { count: 0, list: [] },
}

function sendToBackground(contentScriptQuery: string): Promise<unknown> {
  const response = Promise.withResolvers<unknown>()
  expect(listen({ contentScriptQuery }, undefined, response.resolve)).toBe(true)
  return response.promise
}

beforeEach(() => {
  sendMessage.mockReset()
  fetch.mockReset()
  vi.stubGlobal('fetch', fetch)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('后台 API 传输', () => {
  it('明确只读的接口遇到网络错误时只重试一次，保留真实空列表', async () => {
    fetch.mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(Response.json(emptyList))
    await expect(sendToBackground('getAllWatchLaterList')).resolves.toEqual(emptyList)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    'dislikeVideo',
    'undoDislikeVideo',
    'saveToWatchLater',
    'logout',
  ])('写操作 %s 在网络失败后不会重放', async (name) => {
    fetch.mockRejectedValueOnce(new TypeError('offline'))
    await expect(sendToBackground(name)).resolves.toMatchObject({
      transportError: { kind: 'network' },
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('未登录 JSON 保留业务码；网关错误和坏 JSON 分开返回', async () => {
    const loggedOut = { code: -101, message: 'not logged in' }
    fetch.mockResolvedValueOnce(Response.json(loggedOut, { status: 401 }))
      .mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('Invalid JSON'))

    await expect(sendToBackground('getAllWatchLaterList')).resolves.toEqual(loggedOut)
    await expect(sendToBackground('getAllWatchLaterList')).resolves.toMatchObject({
      transportError: { kind: 'http', status: 502 },
    })
    await expect(sendToBackground('getAllWatchLaterList')).resolves.toMatchObject({
      transportError: { kind: 'invalid-response' },
    })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('后台超时中止请求，不再发起重试', async () => {
    vi.useFakeTimers()
    fetch.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    const result = sendToBackground('getAllWatchLaterList')
    await vi.advanceTimersByTimeAsync(3000)
    await expect(result).resolves.toMatchObject({
      transportError: { kind: 'timeout' },
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('忽略不属于 API 的消息，注销结果只回复一次', async () => {
    const reply = vi.fn()
    expect(listen(null, undefined, reply)).toBe(false)
    expect(listen({ contentScriptQuery: 'openLinkInBackground' }, undefined, reply)).toBe(false)
    fetch.mockResolvedValueOnce(Response.json({ code: 0 }))
    const response = Promise.withResolvers<unknown>()
    expect(listen({ contentScriptQuery: 'logout' }, undefined, (value) => {
      reply(value)
      response.resolve(value)
    })).toBe(true)
    await expect(response.promise).resolves.toEqual({ code: 0 })
    expect(reply).toHaveBeenCalledTimes(1)
  })
})

describe('内容脚本 API 客户端', () => {
  it('不重发无响应的消息，成功和通道失败均清理定时器', async () => {
    vi.useFakeTimers()
    sendMessage.mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(emptyList)
      .mockRejectedValueOnce(new Error('channel closed'))

    await expect(api.watchlater.saveToWatchLater()).resolves.toMatchObject({
      transportError: { kind: 'no-response' },
    })
    expect(sendMessage).toHaveBeenCalledTimes(1)
    await expect(api.watchlater.getAllWatchLaterList()).resolves.toEqual(emptyList)
    await expect(api.watchlater.getAllWatchLaterList()).resolves.toMatchObject({
      transportError: { kind: 'channel' },
    })
    expect(sendMessage).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('消息通道无回音时按时返回超时，且不重发', async () => {
    vi.useFakeTimers()
    sendMessage.mockReturnValueOnce(new Promise(() => {}))
    const result = api.watchlater.getAllWatchLaterList()
    await vi.advanceTimersByTimeAsync(3000)
    await expect(result).resolves.toMatchObject({
      transportError: { kind: 'timeout' },
    })
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
