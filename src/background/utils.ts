import type Browser from 'webextension-polyfill'
import browser from 'webextension-polyfill'
import { apiTransportFailure } from '../utils/apiTransport'

const REQUEST_TIMEOUT = 2800

const AHS = {
  J_D: [
    (response: Response) => response.json(),
  ],
}

interface Message {
  contentScriptQuery: string
  [key: string]: any
}

interface API {
  url: string
  _fetch: {
    method: string
    headers?: Record<string, string>
    body?: any
  }
  params?: Record<string, any>
  afterHandle: ((value: any) => unknown)[]
  /** 仅对明确只读的接口开启；历史上有 GET 接口会修改状态。 */
  retryOnNetworkError?: boolean
}

type APIFunction = (message: Message, sender?: Browser.Runtime.MessageSender, sendResponse?: (response: unknown) => void) => unknown
type APIMAP = Record<string, API | APIFunction>

function apiListenerFactory(apiMap: APIMAP) {
  return (message: unknown, sender?: Browser.Runtime.MessageSender, sendResponse?: (response: unknown) => void) => {
    const msg = message as Message | null
    const query = msg?.contentScriptQuery
    if (!msg || typeof query !== 'string' || !Object.hasOwn(apiMap, query))
      return false

    const api = apiMap[query]
    const reportFailure = () => {
      console.warn(`[bewly] Background API failed: ${query}`)
      sendResponse?.(apiTransportFailure('internal'))
    }
    if (typeof api === 'function') {
      void Promise.resolve().then(() => api(msg, sender, sendResponse)).catch(reportFailure)
      return true
    }

    // MV3 下显式 return true 保持消息通道；声明式 API 统一在这里回复一次。
    const storeId = sender?.tab?.cookieStoreId
    // eslint-disable-next-line node/prefer-global/process
    const response = process.env.FIREFOX && storeId
      ? browser.cookies.getAll({ storeId }).then(cookies => doRequest(msg, api, cookies))
      : doRequest(msg, api)
    void response.then(data => sendResponse?.(data), reportFailure)
    return true
  }
}

async function fetchResponse(url: string, options: RequestInit, canRetry: boolean): Promise<Response> {
  try {
    return await fetch(url, options)
  }
  catch (error) {
    if (!canRetry || options.signal?.aborted)
      throw error
    return fetch(url, options)
  }
}

function hasResultCode(value: unknown): value is { code: number } {
  return typeof value === 'object' && value !== null && 'code' in value
    && typeof value.code === 'number' && Number.isFinite(value.code)
}

async function doRequest(message: Message, api: API, cookies?: Browser.Cookies.Cookie[]) {
  const { contentScriptQuery, ...rest } = message
  const { method, headers, body } = api._fetch
  const isGet = method.toLowerCase() === 'get'
  const targetParams = { ...api.params }
  const targetBody = { ...body }
  for (const key of Object.keys(rest)) {
    if (body && body[key] !== undefined)
      targetBody[key] = rest[key]
    else
      targetParams[key] = rest[key]
  }

  let url = api.url
  if (Object.keys(targetParams).length) {
    const params = new URLSearchParams()
    for (const key of Object.keys(targetParams)) {
      if (targetParams[key])
        params.append(key, targetParams[key])
    }
    url += `?${params.toString()}`
  }

  const requestHeaders = { ...headers }
  if (cookies)
    requestHeaders['firefox-multi-account-cookie'] = cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ')
  const controller = new AbortController()
  const options: RequestInit = { method, headers: requestHeaders, signal: controller.signal }
  if (!isGet) {
    options.body = requestHeaders['Content-Type']?.includes('application/x-www-form-urlencoded')
      ? new URLSearchParams(targetBody)
      : JSON.stringify(targetBody)
  }

  // 读接口的可选重试和正文读取共用同一个截止时间。
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
  try {
    let response: Response
    try {
      response = await fetchResponse(url, options, isGet && api.retryOnNetworkError === true)
    }
    catch {
      return apiTransportFailure(controller.signal.aborted ? 'timeout' : 'network')
    }

    try {
      let result: unknown = response
      for (const handle of api.afterHandle)
        result = await handle(result)
      if (hasResultCode(result) && (response.ok || result.code !== 0))
        return result
    }
    catch {
      if (controller.signal.aborted)
        return apiTransportFailure('timeout')
    }
    return response.ok
      ? apiTransportFailure('invalid-response')
      : apiTransportFailure('http', response.status)
  }
  finally {
    clearTimeout(timer)
  }
}

export { AHS, apiListenerFactory, type APIMAP }
