import {describe, it, expect, vi, afterEach} from 'vitest'
import {APIInteractor} from '../../../classes/ApiInteractor'
import {
  compareMessages,
  fromApiItem,
  fromStoreItem,
  lastConfirmedCmid,
  mergeMessages,
  prefetchHistory,
  readFromStore,
  readHistory,
  resetHistoryCache,
  vkHistoryApi,
  waitAtMost,
  watchHistory,
  HistoryApi,
} from './chatHistory'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetHistoryCache()
})

function apiItem(id: number, cmid: number, text: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    conversation_message_id: cmid,
    peer_id: 1,
    from_id: 2,
    text,
    date: 1_700_000_000,
    out: false,
    attachments: [],
    ...extra,
  }
}

function fakeApi(pages: Record<number, unknown[][]>): HistoryApi & { calls: Array<{peerId: number; startMessageId?: number}> } {
  const calls: Array<{peerId: number; startMessageId?: number}> = []
  return {
    calls,
    async getHistory({peerId, startMessageId}) {
      calls.push({peerId, startMessageId})
      const queue = pages[peerId] ?? []
      const items = queue.shift() ?? []
      return {items, profiles: [{id: 2, first_name: 'Аня', last_name: 'Иванова'}], groups: []}
    },
  }
}

describe('chatHistory: адаптеры', () => {
  it('из store item достаёт текст, имя, вложения и ответ', () => {
    const peers = new Map<number, unknown>([[7, {kind: 'User', firstName: 'Аня', lastName: 'Иванова'}]])
    const message = fromStoreItem({
      cmid: 42,
      peerId: 1,
      authorId: 7,
      isOut: false,
      sentAt: 1_700_000_000_000,
      chunks: [{kind: 'text', text: 'привет '}, {kind: 'text', text: 'как дела'}],
      attaches: {
        photos: {0: {sizes: new Map([['o', {url: 'https://img/o.jpg'}]])}},
        sticker: 5,
      },
      replyMessage: {authorId: 7, chunks: [{kind: 'text', text: 'вопрос'}]},
    }, peers)

    expect(message).toMatchObject({
      id: 'vk:1:42',
      authorName: 'Аня Иванова',
      sentAtMs: 1_700_000_000_000,
      isOut: false,
      text: 'привет как дела',
      attachments: [
        {type: 'photo', url: 'https://img/o.jpg'},
        {type: 'sticker'},
      ],
      reply: 'Аня Иванова: вопрос',
    })
  })

  it('голосовое несёт расшифровку и из стора, и из API', () => {
    const store = fromStoreItem({
      cmid: 1, peerId: 1, isOut: false, chunks: [],
      attaches: {
        0: {kind: 'Voice', duration: 17, transcription: {state: 'done', text: 'давно хотел сказать'}},
        1: {kind: 'Voice', transcription: {state: 'done'}},
      },
    })
    expect(store?.attachments).toEqual([
      {type: 'audio_message', caption: 'давно хотел сказать'},
      {type: 'audio_message', caption: undefined},
    ])

    const api = fromApiItem(apiItem(1, 2, '', {attachments: [{type: 'audio_message', audio_message: {transcript: 'привет'}}]}))
    expect(api?.attachments).toEqual([{type: 'audio_message', caption: 'привет'}])
  })

  it('из API item: «Я» для исходящих, секунды → миллисекунды, лучший размер фото', () => {
    const message = fromApiItem(apiItem(100, 9, 'привет', {
      out: true,
      attachments: [{type: 'photo', photo: {sizes: [
        {width: 100, height: 100, url: 'https://img/s.jpg'},
        {width: 800, height: 600, url: 'https://img/o.jpg'},
      ]}}],
      reply_message: {from_id: -10, text: 'старое'},
    }), [{id: 2, first_name: 'Аня', last_name: 'Иванова'}], [{id: 10, name: 'Работа'}])

    expect(message).toMatchObject({
      id: 'vk:1:9',
      apiId: 100,
      authorName: 'Я',
      sentAtMs: 1_700_000_000_000,
      isOut: true,
      attachments: [{type: 'photo', url: 'https://img/o.jpg'}],
      reply: 'Работа: старое',
    })
  })

  it('слияние: стор приоритетнее при равном id, порядок по времени', () => {
    const api = fromApiItem(apiItem(1, 1, 'из API'))
    const store = fromStoreItem({cmid: 1, peerId: 1, sentAt: 1_700_000_001_000, chunks: [{text: 'из стора'}]})
    const merged = mergeMessages([api!], [store!])

    expect(merged).toHaveLength(1)
    expect(merged[0].text).toBe('из стора')
  })

  it('слияние: при равном времени порядок числовой по id, а не лексикографический', () => {
    const nine = fromApiItem(apiItem(9, 9, 'девять'))!
    const ten = fromApiItem(apiItem(10, 10, 'десять'))!

    expect(compareMessages(nine, ten)).toBeLessThan(0)
    expect(mergeMessages([ten], [nine]).map(m => m.text)).toEqual(['девять', 'десять'])
  })
})

describe('chatHistory: prefetch и кэш', () => {
  it('ходит по страницам курсором из сырого id, а не conversation_message_id', async () => {
    const api = fakeApi({
      1: [
        [apiItem(100, 10, 'новое'), apiItem(99, 9, 'среднее')],
        [apiItem(98, 8, 'старое')],
      ],
    })

    // count ограничен лимитом 3: первая страница просит 3, сервер отдаёт 2
    const entry = await prefetchHistory(1, {api, historyMessages: 3})

    expect(entry.messages).toHaveLength(3)
    expect(api.calls).toEqual([
      {peerId: 1, startMessageId: undefined},
      {peerId: 1, startMessageId: 99},
    ])
  })

  it('ошибка страницы сохраняет уже загруженное', async () => {
    let call = 0
    const api: HistoryApi = {
      async getHistory() {
        call += 1
        if (call === 1) {
          return {items: [apiItem(10, 1, 'раз'), apiItem(9, 2, 'два')]}
        }
        throw new Error('network')
      },
    }

    const entry = await prefetchHistory(1, {api, historyMessages: 4})

    expect(entry.messages).toHaveLength(2)
  })

  it('LRU: после пяти чатов самый старый вытесняется', async () => {
    const calls = new Map<number, number>()
    const api: HistoryApi = {
      async getHistory({peerId}) {
        calls.set(peerId, (calls.get(peerId) ?? 0) + 1)
        return {items: []}
      },
    }

    for (const peerId of [1, 2, 3, 4, 5]) {
      await prefetchHistory(peerId, {api})
    }

    await prefetchHistory(6, {api}) // вытесняет самый старый - peer 1
    await prefetchHistory(1, {api})
    expect(calls.get(1)).toBe(2)
  })

  it('два одновременных вызова используют одну загрузку (single-flight)', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const api: HistoryApi = {
      async getHistory() {
        calls += 1
        await gate
        return {items: []}
      },
    }

    const first = prefetchHistory(1, {api})
    const second = prefetchHistory(1, {api})
    release()
    await Promise.all([first, second])

    expect(calls).toBe(1)
  })

  it('не переиспользует отменённую загрузку', async () => {
    const controller = new AbortController()
    let calls = 0
    const api: HistoryApi = {
      async getHistory({signal}) {
        calls += 1
        if (calls === 1) {
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
          })
        }
        return {items: []}
      },
    }

    const first = prefetchHistory(1, {api, signal: controller.signal}).catch(() => undefined)
    controller.abort()
    // до того, как finally удалит отменённую запись
    const second = prefetchHistory(1, {api})
    await Promise.all([first, second])

    expect(calls).toBe(2)
  })

  it('TTL: через 10 минут кэш перезапрашивается', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    let calls = 0
    const api: HistoryApi = {
      async getHistory() {
        calls += 1
        return {items: []}
      },
    }

    await prefetchHistory(1, {api, now: () => Date.now()})
    await prefetchHistory(1, {api, now: () => Date.now()})
    expect(calls).toBe(1)

    vi.setSystemTime(11 * 60 * 1000)
    await prefetchHistory(1, {api, now: () => Date.now()})
    expect(calls).toBe(2)
  })

  it('TTL: полный кэш тоже перечитывается и не растёт сверх лимита', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const api = fakeApi({
      1: [
        [apiItem(100, 10, 'один')],
        [apiItem(100, 10, 'один'), apiItem(101, 11, 'два')],
      ],
    })

    await prefetchHistory(1, {api, historyMessages: 1, now: () => Date.now()})
    expect(api.calls).toHaveLength(1)

    vi.setSystemTime(11 * 60 * 1000)
    const refreshed = await prefetchHistory(1, {api, historyMessages: 1, now: () => Date.now()})

    // кэш был полон, но устарел - страницу всё равно перечитали
    expect(api.calls).toHaveLength(2)
    expect(api.calls[1].startMessageId).toBeUndefined()
    // и урезали до лимита, оставив самое новое
    expect(refreshed.messages.map(m => m.text)).toEqual(['два'])
  })

  it('TTL: частые чтения не продлевают срок', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const api = fakeApi({
      1: [
        [apiItem(100, 10, 'один'), apiItem(99, 9, 'два')],
        [apiItem(100, 10, 'один'), apiItem(99, 9, 'два')],
      ],
    })

    // лимит 1: в кэше остаётся nextCursor, запись не «выгружена целиком»
    await prefetchHistory(1, {api, historyMessages: 1, now: () => Date.now()})
    expect(api.calls).toHaveLength(1)

    // чтения каждую минуту не должны обновлять fetchedAt
    for (let minute = 1; minute <= 9; minute++) {
      vi.setSystemTime(minute * 60 * 1000)
      await prefetchHistory(1, {api, historyMessages: 1, now: () => Date.now()})
    }
    expect(api.calls).toHaveLength(1)

    // ровно 10 минут от первой загрузки - TTL истёк, несмотря на частые чтения
    vi.setSystemTime(10 * 60 * 1000)
    await prefetchHistory(1, {api, historyMessages: 1, now: () => Date.now()})
    expect(api.calls).toHaveLength(2)
  })

  it('отмена прерывает загрузку', async () => {
    const controller = new AbortController()
    const api: HistoryApi = {
      getHistory: ({signal}) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    }

    const promise = prefetchHistory(1, {api, signal: controller.signal})
    controller.abort()

    await expect(promise).rejects.toMatchObject({name: 'AbortError'})
  })
})

describe('chatHistory: ожидание с таймаутом', () => {
  it('waitAtMost возвращает undefined по таймауту, не отменяя промис', async () => {
    vi.useFakeTimers()
    const never = new Promise<number>(() => undefined)
    const result = waitAtMost(never, 3000)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(result).resolves.toBeUndefined()
  })

  it('readHistory не зависает, если prefetch медленнее 3 секунд', async () => {
    vi.useFakeTimers()
    const api: HistoryApi = {
      getHistory: () => new Promise(() => undefined),
    }
    const promise = readHistory(1, {api})
    await vi.advanceTimersByTimeAsync(3000)
    await expect(promise).resolves.toEqual({messages: [], title: undefined})
  })
})

describe('chatHistory: Redux-стор', () => {
  it('асинхронно читает MECommonContext и собирает сообщения с именем чата', async () => {
    vi.stubGlobal('MECommonContext', Promise.resolve({
      store: {
        getState: () => ({
          convos: new Map([[1, {
            history: {
              confirmed: [{
                kind: 'Node',
                item: {cmid: 5, peerId: 1, chunks: [{text: 'привет'}], sentAt: 1_700_000_000_000},
              }],
            },
          }]]),
          peers: new Map([
            [1, {kind: 'Chat', title: 'Рабочий чат'}],
            [42, {kind: 'User', firstName: 'Иван', lastName: 'Менделеев'}],
          ]),
          ownerId: 42,
        }),
      },
    }))

    const context = await readFromStore(1)
    expect(context?.messages).toHaveLength(1)
    expect(context?.title).toBe('Рабочий чат')
    // владелец аккаунта - чтобы модель отличала его сообщения от собеседников
    expect(context?.ownerName).toBe('Иван Менделеев')
    expect(context?.ownerId).toBe(42)
  })

  it('владелец известен даже при пустой истории; без id имени нет', async () => {
    vi.stubGlobal('MECommonContext', Promise.resolve({
      store: {
        getState: () => ({
          convos: new Map(),
          peers: new Map([[42, {kind: 'User', firstName: 'Иван'}]]),
          ownerId: 42,
        }),
      },
    }))
    expect((await readFromStore(1))?.ownerName).toBe('Иван')

    vi.stubGlobal('MECommonContext', Promise.resolve({
      store: {getState: () => ({convos: new Map(), peers: new Map()})},
    }))
    const noOwner = await readFromStore(1)
    expect(noOwner?.ownerId).toBeUndefined()
    expect(noOwner?.ownerName).toBeUndefined()
  })

  it('readHistory несёт владельца и в путь DOM-фолбэка', async () => {
    vi.stubGlobal('MECommonContext', Promise.resolve({
      store: {
        getState: () => ({
          convos: new Map([[1, {history: {confirmed: []}}]]),
          peers: new Map([[42, {kind: 'User', firstName: 'Иван', lastName: 'Менделеев'}]]),
          ownerId: 42,
        }),
      },
    }))
    const api: HistoryApi = {async getHistory() { return {items: []} }}

    // сообщений нет ни в сторе, ни в API, DOM недоступен - но владелец сохраняется
    const context = await readHistory(1, {api})
    expect(context.messages).toEqual([])
    expect(context.ownerName).toBe('Иван Менделеев')
    expect(context.ownerId).toBe(42)
  })

  it('не зависает, если контекст не разрешается', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('MECommonContext', new Promise(() => undefined))

    const promise = readFromStore(1)
    await vi.advanceTimersByTimeAsync(1500)

    await expect(promise).resolves.toBeUndefined()
  })
})

describe('chatHistory: новые сообщения', () => {
  function convos(peerId: number, cmids: number[], pending = 0) {
    return new Map([[peerId, {
      history: {
        confirmed: [{kind: 'GapNode', fromCmid: 1, toCmid: 2}, ...cmids.map(cmid => ({kind: 'Node', item: {cmid}}))],
        pending: Array.from({length: pending}, () => ({kind: 'PendingNode', item: {}})),
      },
    }]])
  }

  it('lastConfirmedCmid берёт последний Node и пропускает разрывы', () => {
    expect(lastConfirmedCmid(convos(1, [3, 4]), 1)).toBe(4)
    expect(lastConfirmedCmid(convos(1, []), 1)).toBeUndefined()
    expect(lastConfirmedCmid(convos(1, [3]), 2)).toBeUndefined()
  })

  it('watchHistory срабатывает на подтверждённое сообщение, но не на pending и не на смену чата', async () => {
    let state = {convos: convos(1, [3])}
    let listener = () => {}
    vi.stubGlobal('MECommonContext', Promise.resolve({
      store: {getState: () => state, subscribe: (fn: () => void) => { listener = fn }},
    }))
    let peerId = 1
    const onChange = vi.fn()
    await watchHistory(() => peerId, onChange)

    // отправка: поле очищено, сообщение ещё в pending
    state = {convos: convos(1, [3], 1)}
    listener()
    expect(onChange).not.toHaveBeenCalled()

    // подтверждение сервером
    state = {convos: convos(1, [3, 4])}
    listener()
    expect(onChange).toHaveBeenCalledTimes(1)

    // посторонний dispatch (набор текста, онлайн) не считается новым сообщением
    listener()
    expect(onChange).toHaveBeenCalledTimes(1)

    // переход в другой чат - не новое сообщение
    peerId = 2
    state = {convos: new Map([...convos(1, [3, 4]), ...convos(2, [9])])}
    listener()
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})

describe('chatHistory: VK API', () => {
  it('ошибка VK API не выдаётся за пустую историю', async () => {
    vi.spyOn(APIInteractor, 'callApi').mockResolvedValue({error: {error_code: 5, error_msg: 'auth'}} as never)

    await expect(vkHistoryApi.getHistory({peerId: 1, count: 10})).rejects.toThrow(/VK API error/)
  })

  it('после ошибки первой страницы следующий вызов снова идёт в сеть', async () => {
    let calls = 0
    const api: HistoryApi = {
      async getHistory() {
        calls += 1
        if (calls === 1) {
          throw new Error('boom')
        }
        return {items: [apiItem(2, 2, 'ок')]}
      },
    }

    await prefetchHistory(1, {api, historyMessages: 1})
    await prefetchHistory(1, {api, historyMessages: 1})

    expect(calls).toBe(2)
  })
})
