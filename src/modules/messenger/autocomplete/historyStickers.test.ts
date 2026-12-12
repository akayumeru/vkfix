import {describe, it, expect, vi} from 'vitest'
import {
  buildHistoryQueryMessages,
  buildHistorySelectionMessages,
  collectHistoryCandidates,
  createHistoryStickerService,
  formatHistoryForPrompt,
  HISTORY_CACHE_TTL,
  HISTORY_EMPTY_CACHE_TTL,
  HISTORY_QUERY_MAX_TOKENS,
  HistoryStickerDeps,
  parseRankedSelection,
  suggestHistoryStickers,
} from './historyStickers'
import {ChatMessage} from './chatHistory'
import {GalleryHistoryEvent} from './gallerySuggestions'
import {PhotoSticker} from '../types'

function message(id: string, text: string, authorName = 'Аня'): ChatMessage {
  return {id, authorName, sentAtMs: Number(id) || 0, isOut: false, text, attachments: []}
}

function sticker(id: number): PhotoSticker {
  return {
    photo: {
      id,
      owner_id: -15,
      album_id: -15,
      date: 0,
      orig_photo: {height: 1, width: 1, type: 'base', url: 'u'},
      sizes: [{height: 1, width: 1, type: 'x', url: 'u'}],
      text: 'x',
    },
    suggestions: ['x'],
    lowerSuggestions: ['x'],
    lowerWords: ['x'],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => { resolve = res })
  return {promise, resolve}
}

describe('historyStickers: промпт', () => {
  it('форматирует историю через prompt.ts и обрезает по бюджету', () => {
    const messages = [message('1', 'а'.repeat(200)), message('2', 'свежее')]
    const text = formatHistoryForPrompt(messages, 30)

    expect(text).toContain('Аня: свежее')
    expect(text).not.toContain('а'.repeat(200))
  })

  it('первый батч просит до N запросов и кладёт историю', () => {
    const [system, user] = buildHistoryQueryMessages([message('1', 'привет')], 3)

    expect(system.content).toContain('до 3 коротких поисковых запросов')
    expect(user.content).toContain('Аня: привет')
  })
})

describe('historyStickers: кандидаты', () => {
  it('идёт по кругу, дедуп по id фото', () => {
    const search = (query: string) => query === 'кот' ? [sticker(1), sticker(2)] : [sticker(2), sticker(3)]

    expect(collectHistoryCandidates(['кот', 'пёс'], search).map(s => s.photo.id)).toEqual([1, 2, 3])
    expect(collectHistoryCandidates([undefined, 'пёс'], search).map(s => s.photo.id)).toEqual([2, 3])
  })
})

describe('historyStickers: разбор выбора', () => {
  it('1-based, только валидные, дедуп, лимит', () => {
    expect(parseRankedSelection(['["3", "1", "3", "9"]'], 4, 2)).toEqual([2, 0])
    expect(parseRankedSelection(['0', '-', '5'], 4)).toEqual([])
    expect(parseRankedSelection([], 4)).toEqual([])
  })

  it('инструкция выбора стоит до длинного списка кандидатов', () => {
    const content = buildHistorySelectionMessages([sticker(1), sticker(2)])[0].content as string

    expect(content.indexOf('Выбери')).toBeLessThan(content.indexOf('Кандидаты'))
    expect(content).toContain('1. x')
    expect(content).toContain('2. x')
  })

  it('картинки кандидатов добавляются при send-images', () => {
    const content = buildHistorySelectionMessages([sticker(1)], ['data:image/jpeg;base64,AA'])[0].content

    expect(Array.isArray(content) && content.some(part => part.type === 'image_url')).toBe(true)
  })
})

describe('historyStickers: suggestHistoryStickers', () => {
  it('два батча: запросы → кандидаты → ранжирование', async () => {
    const requestBatch = vi.fn(async (_messages: unknown, maxTokens: number) =>
      maxTokens === HISTORY_QUERY_MAX_TOKENS ? ['кот', '-', 'пёс', '-', '-'] : ['2', '1'])
    const searchStickers = (query: string) =>
      query === 'кот' ? [sticker(1)] : query === 'пёс' ? [sticker(2), sticker(3)] : []

    const result = await suggestHistoryStickers(
      [message('1', 'привет')],
      {requestBatch, searchStickers},
      {},
      new AbortController().signal,
    )

    expect(result.map(s => s.photo.id)).toEqual([2, 1])
    expect(requestBatch).toHaveBeenCalledTimes(2)
  })

  it('отменённый сигнал - пусто и без запроса', async () => {
    const requestBatch = vi.fn()
    const controller = new AbortController()
    controller.abort()

    expect(await suggestHistoryStickers([message('1', 'привет')], {requestBatch, searchStickers: () => []}, {}, controller.signal))
      .toEqual([])
    expect(requestBatch).not.toHaveBeenCalled()
  })
})

function createDeps(overrides: Partial<HistoryStickerDeps> = {}) {
  const events: GalleryHistoryEvent[] = []
  const deps: HistoryStickerDeps = {
    getPeerId: () => 10,
    getCatalogVersion: () => 1,
    canRequest: () => true,
    readHistory: async () => [message('100', 'привет')],
    requestBatch: vi.fn(async (_messages: unknown, maxTokens: number) =>
      maxTokens === HISTORY_QUERY_MAX_TOKENS ? ['кот'] : ['1']),
    searchStickers: () => [sticker(1)],
    emit: event => events.push(event),
    now: () => 0,
    ...overrides,
  }

  return {deps, events}
}

describe('historyStickers: сервис', () => {
  it('гейт: без разрешения не запускает подбор, но снимает индикатор', async () => {
    const {deps, events} = createDeps({canRequest: () => false})

    await createHistoryStickerService(deps).request()

    expect(deps.requestBatch).not.toHaveBeenCalled()
    expect(events.at(-1)).toMatchObject({loading: false})
  })

  it('пустая история: без запроса к модели и без кэша', async () => {
    const readHistory = vi.fn(async () => [])
    const {deps} = createDeps({readHistory})
    const service = createHistoryStickerService(deps)

    await service.request()
    await service.request()

    expect(readHistory).toHaveBeenCalledTimes(2)
    expect(deps.requestBatch).not.toHaveBeenCalled()
  })

  it('кэш по peer: повторный запрос не ходит в модель', async () => {
    const {deps, events} = createDeps()
    const service = createHistoryStickerService(deps)

    await service.request()
    await service.request()

    expect(deps.requestBatch).toHaveBeenCalledTimes(2)
    expect(events.filter(event => !event.loading).at(-1)?.stickers.map(s => s.photo.id)).toEqual([1])
  })

  it('смена версии каталога - промах кэша', async () => {
    let version = 1
    const {deps} = createDeps({getCatalogVersion: () => version})
    const service = createHistoryStickerService(deps)

    await service.request()
    version = 2
    await service.request()

    expect(deps.requestBatch).toHaveBeenCalledTimes(4)
  })

  it('invalidate не отменяет подбор', async () => {
    const history = deferred<ChatMessage[]>()
    const {deps, events} = createDeps({readHistory: () => history.promise})
    const service = createHistoryStickerService(deps)

    const promise = service.request()
    service.invalidate()
    history.resolve([message('100', 'привет')])
    await promise

    expect(deps.requestBatch).toHaveBeenCalled()
    expect(events.at(-1)).toMatchObject({loading: false})
  })

  it('reset с тем же peer - no-op', async () => {
    const history = deferred<ChatMessage[]>()
    const {deps} = createDeps({readHistory: () => history.promise})
    const service = createHistoryStickerService(deps)

    const promise = service.request()
    service.reset(10)
    history.resolve([message('100', 'привет')])
    await promise

    expect(deps.requestBatch).toHaveBeenCalled()
  })

  it('reset с другим peer отменяет запрос и не применяет поздний ответ', async () => {
    const history = deferred<ChatMessage[]>()
    let scopedSignal: AbortSignal | undefined
    const {deps, events} = createDeps({
      readHistory: (_peer, signal) => {
        scopedSignal = signal
        return history.promise
      },
    })
    const service = createHistoryStickerService(deps)

    const promise = service.request()
    service.reset(20)
    expect(scopedSignal?.aborted).toBe(true)
    history.resolve([message('100', 'привет')])
    await promise

    expect(events.some(event => event.stickers?.length)).toBe(false)
    expect(events.some(event => event.reset)).toBe(true)

    // отменённый прогон не записал кэш: следующий запрос снова идёт в модель
    await service.request()
    expect(deps.requestBatch).toHaveBeenCalledTimes(2)
  })

  it('повторный request при идущем запросе переиспользует его', async () => {
    const history = deferred<ChatMessage[]>()
    const readHistory = vi.fn(() => history.promise)
    const {deps} = createDeps({readHistory})
    const service = createHistoryStickerService(deps)

    const first = service.request()
    const second = service.request()
    expect(readHistory).toHaveBeenCalledTimes(1)

    history.resolve([message('100', 'привет')])
    await Promise.all([first, second])
  })

  it('ошибка модели не пишет кэш', async () => {
    let fail = true
    const requestBatch = vi.fn(async (_messages: unknown, maxTokens: number) => {
      if (fail) {
        throw new Error('boom')
      }
      return maxTokens === HISTORY_QUERY_MAX_TOKENS ? ['кот'] : ['1']
    })
    const {deps} = createDeps({requestBatch})
    const service = createHistoryStickerService(deps)

    await service.request()
    fail = false
    await service.request()

    expect(requestBatch).toHaveBeenCalledTimes(3)
  })

  it('clearPeer удаляет кэш и отменяет in-flight', async () => {
    const history = deferred<ChatMessage[]>()
    const readHistory = vi.fn()
      .mockImplementationOnce(() => history.promise as never)
      .mockImplementation(async () => [message('100', 'привет')])
    const {deps} = createDeps({readHistory})
    const service = createHistoryStickerService(deps)

    const promise = service.request()
    service.clearPeer(10)
    history.resolve([message('100', 'привет')])
    await promise

    await service.request()
    expect(readHistory).toHaveBeenCalledTimes(2)
    expect(deps.requestBatch).toHaveBeenCalledTimes(2)
  })

  it('поздний finally не снимает индикатор нового запроса', async () => {
    const firstHistory = deferred<ChatMessage[]>()
    const secondHistory = deferred<ChatMessage[]>()
    const readHistory = vi.fn()
      .mockImplementationOnce(() => firstHistory.promise)
      .mockImplementationOnce(() => secondHistory.promise)
    const {deps, events} = createDeps({readHistory})
    const service = createHistoryStickerService(deps)

    const first = service.request()
    service.reset(20)
    const second = service.request()
    firstHistory.resolve([message('100', 'привет')])
    await first

    const loadingAfterFirst = events.at(-1)
    expect(loadingAfterFirst?.loading).toBe(true)

    secondHistory.resolve([message('100', 'привет')])
    await second
    expect(events.at(-1)?.loading).toBe(false)
  })

  it('старт запроса не стирает список, ошибка тоже', async () => {
    let fail = false
    let messageId = 100
    const requestBatch = vi.fn(async (_messages: unknown, maxTokens: number) => {
      if (fail) {
        throw new Error('boom')
      }
      return maxTokens === HISTORY_QUERY_MAX_TOKENS ? ['кот'] : ['1']
    })
    // Подпись истории меняется - второй запрос не попадает в кэш первого
    const {deps, events} = createDeps({
      requestBatch,
      readHistory: async () => [message(String(messageId++), 'привет')],
    })
    const service = createHistoryStickerService(deps)

    await service.request()
    fail = true
    await service.request()

    expect(events[0].stickers).toBeUndefined()
    expect(events.at(-1)).toMatchObject({loading: false})
    expect(events.at(-1)?.stickers).toBeUndefined()
  })

  it('TTL кэша: непустой переиспользуется до 10 минут', async () => {
    let now = 0
    const {deps} = createDeps({now: () => now})
    const service = createHistoryStickerService(deps)

    await service.request()
    now = HISTORY_CACHE_TTL - 1
    await service.request()
    expect(deps.requestBatch).toHaveBeenCalledTimes(2)

    now = HISTORY_CACHE_TTL
    await service.request()
    expect(deps.requestBatch).toHaveBeenCalledTimes(4)
  })

  it('пустой ответ кэшируется только на минуту', async () => {
    let now = 0
    const requestBatch = vi.fn(async (_messages: unknown, maxTokens: number) =>
      maxTokens === HISTORY_QUERY_MAX_TOKENS ? ['кот'] : ['-'])
    const {deps} = createDeps({now: () => now, requestBatch})
    const service = createHistoryStickerService(deps)

    await service.request()
    now = HISTORY_EMPTY_CACHE_TTL
    await service.request()

    expect(requestBatch).toHaveBeenCalledTimes(4)
  })

  it('clearPeer снимает индикатор и не даёт позднему ответу примениться', async () => {
    const history = deferred<ChatMessage[]>()
    const {deps, events} = createDeps({readHistory: () => history.promise})
    const service = createHistoryStickerService(deps)

    const promise = service.request()
    service.clearPeer(10)
    expect(events.at(-1)).toMatchObject({loading: false})
    history.resolve([message('100', 'привет')])
    await promise
    expect(events.some(event => event.stickers?.length)).toBe(false)
  })
})
