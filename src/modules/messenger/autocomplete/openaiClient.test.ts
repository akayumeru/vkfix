import {describe, it, expect, vi, afterEach} from 'vitest'
import {answerTokenBudget, ApiError, createVariantParser, getContextLength, parseFallbackVariants, requestVariants, resetContextLengthCache, resetModelListCache, resetResponseFormatSupport, resolveAvailableModel, shouldRetryWithSmallerContext, splitSseBuffer, variantTextFromObject, variantTextsFromObject} from './openaiClient'
import {withTimeout} from './errors'
import {Logger} from '../../../classes/Logger'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  resetContextLengthCache()
  resetModelListCache()
})

const settings = {
  apiUrl: 'http://localhost:1/v1',
  apiKey: 'test',
  model: 'qwen4',
  maxSuggestionTokens: 64,
  requestExtra: {},
}

function sseEvent(content: string): string {
  return `data: ${JSON.stringify({choices: [{delta: {content}}]})}\n\n`
}

function sseResponse(chunks: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })

  return new Response(stream, {status: 200, headers: {'Content-Type': 'text/event-stream'}})
}

describe('openaiClient: SSE', () => {
  it('разделяет буфер на payload и хвост, понимает CRLF', () => {
    const result = splitSseBuffer('data: a\r\n\r\ndata: b\r\n\r\ndata: хво')
    expect(result.payloads).toEqual(['a', 'b'])
    expect(result.rest).toBe('data: хво')
  })
})

describe('openaiClient: инкрементальный парсер вариантов', () => {
  it('отдаёт вариант только после закрывающей кавычки', () => {
    const parser = createVariantParser()

    expect(parser.push('["пер')).toEqual([])
    expect(parser.push('вый", "вто')).toEqual(['первый'])
    expect(parser.push('рой"]')).toEqual(['первый', 'второй'])
    expect(parser.finish()).toEqual(['первый', 'второй'])
  })

  it('понимает экранированные кавычки и перевод строки', () => {
    const parser = createVariantParser()
    parser.push('["он сказал \\"да\\"\\nи ушёл"]')
    expect(parser.finish()).toEqual(['он сказал "да"\nи ушёл'])
  })

  it('не-JSON ответ отдаёт одним вариантом', () => {
    const parser = createVariantParser()
    parser.push('просто текст')
    expect(parser.finish()).toEqual(['просто текст'])
  })

  it('оборванный JSON-стрим не превращается в битый вариант', () => {
    const parser = createVariantParser()
    parser.push('["Привет, как де')
    expect(parser.finish()).toEqual([])
  })

  it('ключи объектов не считаются вариантами', () => {
    const parser = createVariantParser()
    parser.push('[{"[полезное]": "первый"}, {"[смешное]": "второй"}]')
    expect(parser.finish()).toEqual(['первый', 'второй'])
  })

  it('объект с настроением и текстом отдаёт текст с тегом настроения', () => {
    const parser = createVariantParser()
    parser.push('[{"mood": "полезное", "text": "привет"}]')
    expect(parser.finish()).toEqual(['[полезное] привет'])
  })

  it('ответ по схеме: варианты внутри обёртки отдаются по мере закрытия объектов', () => {
    const parser = createVariantParser()
    expect(parser.push('{"variants": [{"mood": "смешное", "text": "а"}, {"mood": "тёплое", "te')).toEqual(['[смешное] а'])
    parser.push('xt": "б"}]}')
    expect(parser.finish()).toEqual(['[смешное] а', '[тёплое] б'])
  })

  it('объект-обёртка с вложенным массивом не теряет варианты', () => {
    const parser = createVariantParser()
    parser.push('[{"variants": ["а", "б"]}]')
    expect(parser.finish()).toEqual(['а', 'б'])
  })

  it('объект может приходить частями, скобки и кавычки внутри строк не ломают разбор', () => {
    const parser = createVariantParser()
    expect(parser.push('[{"text": "a { b } \\" c')).toEqual([])
    expect(parser.push('"}]')).toEqual(['a { b } " c'])
  })

  it('снимает markdown-обёртку при финальном разборе', () => {
    expect(parseFallbackVariants('```json\n["а", "б"]\n```')).toEqual(['а', 'б'])
  })

  it('не калечит свободный текст со скобками', () => {
    expect(parseFallbackVariants('Привет [Иван] как дела')).toEqual(['Привет [Иван] как дела'])
  })

  it('достаёт массив из объекта, даже если в хвосте есть скобки', () => {
    // старый срез по первой [ и последней ] давал невалидный JSON и весь объект одним вариантом
    expect(parseFallbackVariants('{"variants":["а","б"],"note":"см. [c]"}')).toEqual(['а', 'б'])
  })

  it('явный пустой массив не превращается в вариант "[]"', () => {
    expect(parseFallbackVariants('[]')).toEqual([])
    expect(parseFallbackVariants('[1,2]')).toEqual([])
    expect(parseFallbackVariants('[""]')).toEqual([])
    expect(parseFallbackVariants('{"variants":[]}')).toEqual([])
  })

  it('массив объектов отдаёт значения, а не ключи', () => {
    expect(parseFallbackVariants('[{"[полезное]": "а"}, {"[смешное]": "б"}]')).toEqual(['а', 'б'])
  })
})

describe('openaiClient: variantTextFromObject', () => {
  it('известное поле важнее служебных, настроение становится тегом', () => {
    expect(variantTextFromObject({mood: 'полезное', text: 'привет'})).toBe('[полезное] привет')
    expect(variantTextFromObject({id: 1, text: 'привет'})).toBe('привет')
  })

  it('единственное строковое значение - это текст', () => {
    expect(variantTextFromObject({'[полезное]': 'а'})).toBe('а')
  })

  it('несколько неизвестных значений - неоднозначно', () => {
    expect(variantTextFromObject({mood: 'x', note: 'y'})).toBeUndefined()
  })

  it('строки вложенных массивов достаются отдельно', () => {
    expect(variantTextsFromObject({variants: ['а', 'б']})).toEqual(['а', 'б'])
    expect(variantTextsFromObject({text: 'в', variants: ['а']})).toEqual(['в'])
  })
})

describe('openaiClient: answerTokenBudget', () => {
  it('на каждый вариант свой лимит', () => {
    expect(answerTokenBudget({maxPerVariant: 160, variants: 3, promptTokens: 1000})).toBe(480)
  })

  it('держит потолок и минимум', () => {
    expect(answerTokenBudget({maxPerVariant: 1024, variants: 5, promptTokens: 0})).toBe(4096)
    expect(answerTokenBudget({maxPerVariant: 160, variants: 1, promptTokens: 0, contextLength: 200})).toBe(72)
  })

  it('клампится свободным местом окна модели', () => {
    expect(answerTokenBudget({maxPerVariant: 160, variants: 3, promptTokens: 8000, contextLength: 8300})).toBe(172)
  })
})

describe('openaiClient: решения', () => {
  it('ретрай только на переполнение контекста', () => {
    expect(shouldRetryWithSmallerContext(400, 'context length exceeded')).toBe(true)
    expect(shouldRetryWithSmallerContext(400, 'bad request')).toBe(false)
    expect(shouldRetryWithSmallerContext(500, 'context length')).toBe(false)
  })
})

describe('openaiClient: requestVariants', () => {
  it('стримит варианты по мере готовности', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      sseEvent('["пер'),
      sseEvent('вый", "вто'),
      sseEvent('рой"]'),
      'data: [DONE]\n\n',
    ])))

    const seen: string[][] = []
    const variants = await requestVariants({
      settings,
      messages: [{role: 'user', content: 'привет'}],
      signal: new AbortController().signal,
      onVariants: list => seen.push(list),
    })

    expect(variants).toEqual(['первый', 'второй'])
    expect(seen.at(-1)).toEqual(['первый', 'второй'])
    // промежуточные вызовы не должны содержать недописанный вариант
    expect(seen.flat().every(item => item === 'первый' || item === 'второй')).toBe(true)
  })

  it('одиночная половина эмодзи от обрезки не уходит на сервер', async () => {
    let body = ''
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      body = String(init.body)
      return sseResponse([sseEvent('["ок"]'), 'data: [DONE]\n\n'])
    }))

    // '😀'.slice(0, 1) - старшая половина пары, как после обрезки подписи посреди эмодзи
    await requestVariants({settings, messages: [{role: 'user', content: 'a' + '😀'.slice(0, 1)}], signal: new AbortController().signal})

    expect(body).not.toMatch(/\\ud83d/i)
    expect(body).toContain('a\uFFFD')
  })

  it('понимает сервер, который проигнорировал stream', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({choices: [{message: {content: '["один"]'}}]}),
      {status: 200},
    )))

    const variants = await requestVariants({
      settings,
      messages: [{role: 'user', content: 'привет'}],
      signal: new AbortController().signal,
    })

    expect(variants).toEqual(['один'])
  })

  it('сервер без поддержки response_format: повтор без схемы и дальше без неё', async () => {
    resetResponseFormatSupport()
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      bodies.push(body)
      return body.response_format
        ? new Response('unknown field response_format', {status: 400})
        : sseResponse([sseEvent('["ок"]'), 'data: [DONE]\n\n'])
    }))
    const request = () => requestVariants({
      settings,
      messages: [{role: 'user', content: 'привет'}],
      responseFormat: {type: 'json_schema'},
      signal: new AbortController().signal,
    })

    expect(await request()).toEqual(['ок'])
    expect(await request()).toEqual(['ок'])
    expect(bodies.map(body => 'response_format' in body)).toEqual([true, false, false])
  })

  it('ошибка не про response_format не повторяется без схемы', async () => {
    resetResponseFormatSupport()
    const fetchMock = vi.fn(async () => new Response('context length exceeded', {status: 400}))
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestVariants({
      settings,
      messages: [{role: 'user', content: 'привет'}],
      responseFormat: {type: 'json_schema'},
      signal: new AbortController().signal,
    })).rejects.toMatchObject({status: 400})
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('HTTP-ошибка - ApiError со статусом и телом', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('переполнено', {status: 400})))

    await expect(requestVariants({
      settings,
      messages: [{role: 'user', content: 'привет'}],
      signal: new AbortController().signal,
    })).rejects.toBeInstanceOf(ApiError)
  })

  it('обрабатывает последнее SSE-событие без завершающей пустой строки', async () => {
    const payload = `data: ${JSON.stringify({choices: [{delta: {content: '["хвост"]'}}]})}`
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([payload])))

    const variants = await requestVariants({
      settings,
      messages: [{role: 'user', content: 'привет'}],
      signal: new AbortController().signal,
    })

    expect(variants).toEqual(['хвост'])
  })

  it('зависший fetch отменяется по таймауту', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })))

    const scoped = withTimeout(new AbortController().signal, 20000)
    const promise = requestVariants({
      settings,
      messages: [{role: 'user', content: 'привет'}],
      signal: scoped.signal,
    })
    const expectation = expect(promise).rejects.toMatchObject({name: 'AbortError'})

    await vi.advanceTimersByTimeAsync(20000)
    await expectation
    scoped.clear()
  })
})

describe('openaiClient: getContextLength', () => {
  it('читает context_length из /v1/models и кэширует', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [
        {id: 'другая', context_length: 1000},
        {id: 'qwen4', context_length: 262144},
      ],
    }), {status: 200}))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getContextLength(settings)).resolves.toBe(262144)
    await expect(getContextLength(settings)).resolves.toBe(262144)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('не кэширует ошибку /v1/models', async () => {
    const fetchMock = vi.fn(async () => new Response('oops', {status: 500}))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getContextLength(settings)).resolves.toBeUndefined()
    await expect(getContextLength(settings)).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('ищет длину по фактически используемой модели, а не по list[0]', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [
        {id: 'другая', context_length: 1000},
        {id: 'только-эта', context_length: 262144},
      ],
    }), {status: 200})))

    // настроенной модели нет в списке: длину не выдумываем из list[0]
    await expect(getContextLength(settings)).resolves.toBeUndefined()
  })

  it('при пустой модели берёт длину первой доступной', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{id: 'только-эта', context_length: 131072}],
    }), {status: 200})))

    await expect(getContextLength({...settings, model: ''})).resolves.toBe(131072)
  })
})

describe('openaiClient: resolveAvailableModel', () => {
  it('непустая модель не запрашивает /v1/models', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(resolveAvailableModel(settings)).resolves.toBe('qwen4')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('пустая модель - первая доступная из списка', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{id: 'первая'}, {id: 'вторая'}],
    }), {status: 200})))

    await expect(resolveAvailableModel({...settings, model: ''})).resolves.toBe('первая')
  })

  it('пустая модель при ошибке списка остаётся пустой', async () => {
    const fetchMock = vi.fn(async () => new Response('oops', {status: 500}))
    vi.stubGlobal('fetch', fetchMock)
    const local = {...settings, model: ''}

    await expect(resolveAvailableModel(local)).resolves.toBe('')
    await expect(resolveAvailableModel(local)).resolves.toBe('')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('кэширует список моделей на 60 секунд', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [{id: 'a'}, {id: 'b'}],
    }), {status: 200}))
    vi.stubGlobal('fetch', fetchMock)
    const local = {...settings, model: ''}

    await resolveAvailableModel(local)
    await resolveAvailableModel(local)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date('2026-01-01T00:01:01Z'))
    await resolveAvailableModel(local)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('пробрасывает отмену запроса списка', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })))

    const controller = new AbortController()
    const promise = resolveAvailableModel({...settings, model: ''}, controller.signal)
    controller.abort()

    await expect(promise).rejects.toMatchObject({name: 'AbortError'})
  })

  it('requestVariants отправляет подставленную модель в теле', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({data: [{id: 'только-эта'}]}), {status: 200})
      }
      return sseResponse([sseEvent('["а"]'), 'data: [DONE]\n\n'])
    })
    vi.stubGlobal('fetch', fetchMock)

    const variants = await requestVariants({
      settings: {...settings, model: ''},
      messages: [{role: 'user', content: 'привет'}],
      signal: new AbortController().signal,
    })

    expect(variants).toEqual(['а'])
    const calls = fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit?]>
    const chatCall = calls.find(call => String(call[0]).includes('/chat/completions'))
    expect(JSON.parse(String(chatCall?.[1]?.body)).model).toBe('только-эта')
  })

  it('лог подстановки модели не повторяется', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{id: 'только-эта'}],
    }), {status: 200})))
    const info = vi.spyOn(Logger, 'info').mockImplementation(() => undefined)
    const local = {...settings, model: ''}

    await resolveAvailableModel(local)
    await resolveAvailableModel(local)

    expect(info.mock.calls.filter(call => String(call[0]).includes('первую доступную'))).toHaveLength(1)
    info.mockRestore()
  })
})
