import {describe, it, expect, vi, afterEach} from 'vitest'
import {APIInteractor} from './ApiInteractor'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Ветка с веб-токеном: MECommonContext недоступен, токен есть в localStorage */
function stubTokenBranch(): void {
  vi.stubGlobal('MECommonContext', undefined)
  vi.stubGlobal('unsafeWindow', {
    localStorage: {
      getItem: () => JSON.stringify({access_token: 'test-token'}),
    },
  })
}

describe('ApiInteractor: signal', () => {
  it('прокидывает signal в fetch', async () => {
    stubTokenBranch()
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({response: {ok: true}}), {status: 200}))
    vi.stubGlobal('fetch', fetchMock)

    const controller = new AbortController()
    await APIInteractor.callApi({method: 'users.get', data: {user_ids: 1}, signal: controller.signal})

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.signal).toBe(controller.signal)
  })

  it('без signal ведёт себя как раньше', async () => {
    stubTokenBranch()
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({response: {ok: true}}), {status: 200}))
    vi.stubGlobal('fetch', fetchMock)

    await APIInteractor.callApi({method: 'users.get'})

    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.signal).toBeUndefined()
  })

  it('отменяет VK-запрос через abord()', async () => {
    const abord = vi.fn()
    const request = vi.fn(() => ({response: Promise.resolve({ok: true}), abord}))
    vi.stubGlobal('MECommonContext', Promise.resolve({browserEnv: {api: {request}}}))

    const controller = new AbortController()
    const promise = APIInteractor.callApi({method: 'messages.getHistory', signal: controller.signal})
    controller.abort()
    await promise

    expect(abord).toHaveBeenCalledTimes(1)
  })

  it('captcha-ретрай не стартует после отмены', async () => {
    vi.useFakeTimers()
    stubTokenBranch()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({error: {error_code: 6}}), {status: 200}))
    vi.stubGlobal('fetch', fetchMock)

    const controller = new AbortController()
    const promise = APIInteractor.callApi({method: 'users.get', signal: controller.signal})
    await vi.advanceTimersByTimeAsync(0) // первый fetch отработал, началась пауза
    controller.abort()

    await expect(promise).rejects.toMatchObject({name: 'AbortError'})
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
