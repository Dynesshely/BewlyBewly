import type { ApiTransportFailure } from './apiTransport'
import type { API_COLLECTION } from '~/background/messageListeners/api'
import browser from 'webextension-polyfill'
import emitter from '~/utils/mitt'
import { apiTransportFailure, isApiTransportFailure } from './apiTransport'

/** B 站接口通用响应结构；具体 data 类型由各调用处按接口断言 */
export interface APIResult<T = any> {
  code: number
  message: string
  data?: T
  transportError?: ApiTransportFailure['transportError']
  [key: string]: any
}

type CamelCase<S extends string> = S extends `${infer P1}_${infer P2}${infer P3}`
  ? `${Lowercase<P1>}${Uppercase<P2>}${CamelCase<P3>}`
  : Lowercase<S>

type APIFunction<T = typeof API_COLLECTION> = {
  [K in keyof T as CamelCase<string & K>]: {
    // @ts-expect-error allow params
    [P in keyof T[K]]: T[K][P] extends (...args: any[]) => any ? T[K][P] : Lowercase<T[K][P]['_fetch']['method']> extends 'get' ? (options?: Partial<T[K][P]['params']>) => Promise<any> : (options?: Partial<T[K][P]['params'] & T[K][P]['_fetch']['body']>) => Promise<any>
  }
}

async function sendRequest(query: string, options?: object): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      browser.runtime.sendMessage({ ...options, contentScriptQuery: query }),
      new Promise<ApiTransportFailure>((resolve) => {
        timer = setTimeout(() => resolve(apiTransportFailure('timeout')), 3000)
      }),
    ])
    return result ?? apiTransportFailure('no-response')
  }
  catch {
    return apiTransportFailure('channel')
  }
  finally {
    clearTimeout(timer)
  }
}

// eslint-disable-next-line ts/no-unsafe-declaration-merging
export interface APIClient extends APIFunction<typeof API_COLLECTION> {

}

// eslint-disable-next-line ts/no-unsafe-declaration-merging
export class APIClient {
  private readonly cache = new Map<string | symbol, any>()

  constructor() {
    // @ts-expect-error ignore
    return new Proxy({}, {
      get: (_, namespace) => { // namespace
        if (this.cache.has(namespace)) {
          return this.cache.get(namespace)
        }
        else {
          const api = new Proxy({}, {
            get(_, p) {
              return async (options?: object) => {
                const query = String(p)
                const result = await sendRequest(query, options)
                if (isApiTransportFailure(result)) {
                  console.warn(`[BewlyBewly] API request failed: ${query}`, result.transportError)
                  emitter.emit('api-error', {
                    query,
                    ...result.transportError,
                  })
                }
                return result
              }
            },
          })
          this.cache.set(namespace, api)
          return api
        }
      },
    })
  }
}

const api = new APIClient()

export default api
