import {describe, it, expect, vi, afterEach} from 'vitest'
import {ApiError, cleanVariant, createVariantParser, getContextLength, parseFallbackVariants, requestVariants, resetContextLengthCache, shouldRetryWithSmallerContext, splitSseBuffer} from './openaiClient'
import {withTimeout} from './errors'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  resetContextLengthCache()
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
})

describe('openaiClient: очистка и решения', () => {
  it('убирает кавычки и повтор черновика', () => {
    expect(cleanVariant('"продолжение"', '')).toBe('продолжение')
    expect(cleanVariant('привет, как дела', 'привет, ')).toBe('как дела')
    expect(cleanVariant('  ', '')).toBe('')
  })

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
})
