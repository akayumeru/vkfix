import {describe, expect, it, vi} from 'vitest'
import {
  buildQueryMessages,
  buildSelectionMessages,
  collectCandidates,
  parseQueryBatch,
  parseSelectionBatch,
  SELECTION_PROMPT_CHARS,
  suggestImages,
} from './imageSuggestions'
import {PhotoSticker} from '../types'

function sticker(id: number, suggestions = [`стикер ${id}`]): PhotoSticker {
  return {
    photo: {
      id,
      owner_id: -1,
      album_id: -15,
      date: 0,
      text: suggestions.join(' '),
      orig_photo: {height: 10, width: 10, type: 'base', url: `https://img/${id}`},
      sizes: [{height: 10, width: 10, type: 'x', url: `https://img/${id}`}],
    },
    suggestions,
    lowerSuggestions: suggestions.map(value => value.toLowerCase()),
    lowerWords: suggestions.flatMap(value => value.toLowerCase().split(/\s+/)),
  }
}

describe('imageSuggestions: разбор батчей', () => {
  it('parseQueryBatch: "-", пусто и мусор - undefined, лишнее обрезается', () => {
    expect(parseQueryBatch(['"кот смешной"', '-', '  ', 'ещё'], 3))
      .toEqual(['кот смешной', undefined, undefined])
    expect(parseQueryBatch([], 2)).toEqual([undefined, undefined])
  })

  it('parseQueryBatch: отдельный массив на каждый вариант разбирается по группам', () => {
    // модель ответила тремя массивами подряд - берём первую строку каждой группы
    expect(parseQueryBatch(['а1', 'а2', 'б1', 'б2', 'в1', 'в2'], 3)).toEqual(['а1', 'б1', 'в1'])
    expect(parseQueryBatch(['а', 'б', 'в'], 3)).toEqual(['а', 'б', 'в'])
    expect(parseQueryBatch(['а', 'б', 'в', 'г'], 3)).toEqual(['а', 'б', 'в'])
  })

  it('parseSelectionBatch: только индекс своего варианта при раскладке по кругу', () => {
    // collectCandidates кладёт по кругу: [в0, в1, в0, в1]
    const candidates = [0, 1, 0, 1].map((variantIndex, index) => ({variantIndex, sticker: sticker(index)}))
    expect(parseSelectionBatch(['2', '1'], candidates, 2)).toEqual([2, 1])
    expect(parseSelectionBatch(['1', '0'], candidates, 2)).toEqual([undefined, undefined])
    expect(parseSelectionBatch(['-', '3.'], candidates, 2)).toEqual([undefined, 3])
    expect(parseSelectionBatch([], candidates, 2)).toEqual([undefined, undefined])
  })
})

describe('imageSuggestions: кандидаты', () => {
  const catalog = [sticker(1), sticker(2), sticker(3), sticker(4), sticker(5)]
  const search = (query: string) => catalog.filter(item => item.suggestions[0].includes(query))

  it('collectCandidates идёт по кругу: по одному на вариант, потом вторые', () => {
    const byQuery: Record<string, PhotoSticker[]> = {'кот': [sticker(1), sticker(2)], 'пёс': [sticker(3), sticker(4)]}
    const found = collectCandidates(['кот', 'пёс'], query => byQuery[query], {perVariant: 2, maxCandidates: 3})
    expect(found.map(item => item.sticker.photo.id)).toEqual([1, 3, 2])
  })

  it('дедуп по id и лимит', () => {
    const found = collectCandidates(['стикер', 'стикер'], () => [sticker(1), sticker(2)], {maxCandidates: 4})
    expect(found.map(item => item.sticker.photo.id)).toEqual([1, 2])
    expect(collectCandidates([undefined], search)).toEqual([])
  })
})

describe('imageSuggestions: промпты', () => {
  const variants = [{variantKey: '1:0', text: 'привет, как дела'}]

  it('buildQueryMessages просит массив строк по числу вариантов', () => {
    const messages = buildQueryMessages(variants)
    expect(messages[0].content).toContain('JSON-массив строк')
    expect(messages[0].content).toContain('(1)')
    expect(messages[1].content).toContain('1. привет, как дела')
  })

  it('buildSelectionMessages ограничен по длине', () => {
    const long = [{variantKey: '1:0', text: 'а'.repeat(500)}]
    const candidates = Array.from({length: 60}, (_, index) => ({
      variantIndex: 0,
      sticker: sticker(index, ['о'.repeat(200)]),
    }))
    const messages = buildSelectionMessages(candidates, long)
    const text = messages[0].content as string
    expect(text.length).toBeLessThanOrEqual(SELECTION_PROMPT_CHARS)
    expect(text.endsWith('…')).toBe(true)
  })

  it('buildSelectionMessages добавляет картинки отдельными частями', () => {
    const candidates = [{variantIndex: 0, sticker: sticker(1)}]
    const messages = buildSelectionMessages(candidates, variants, ['data:image/jpeg;base64,AA'])
    const content = messages[0].content as Array<{type: string}>
    expect(content.map(part => part.type)).toEqual(['text', 'text', 'image_url'])
  })
})

describe('imageSuggestions: suggestImages', () => {
  const variants = [
    {variantKey: '1:0:кот', text: 'кот'},
    {variantKey: '1:1:пёс', text: 'пёс'},
  ]

  it('два батча и карта по variantKey с лимитом', async () => {
    const requestBatch = vi.fn()
      .mockResolvedValueOnce(['кот', 'пёс'])
      .mockResolvedValueOnce(['0', '2'])
    const searchStickers = vi.fn((query: string) => [sticker(query === 'кот' ? 1 : 2)])
    const result = await suggestImages(
      variants,
      {requestBatch, searchStickers},
      {maxImages: 1},
      new AbortController().signal,
    )

    expect(requestBatch).toHaveBeenCalledTimes(2)
    expect([...result.keys()]).toEqual(['1:0:кот'])
    expect(result.get('1:0:кот')?.photo.id).toBe(1)
  })

  it('второй кандидат варианта принимается, хотя кандидаты разложены по кругу', async () => {
    const catalog = [sticker(1, ['кот']), sticker(2, ['кот']), sticker(3, ['пёс']), sticker(4, ['пёс'])]
    const requestBatch = vi.fn()
      .mockResolvedValueOnce(['кот', 'пёс'])
      // кандидаты: 0 кот(в1), 1 пёс(в2), 2 кот(в1), 3 пёс(в2)
      .mockResolvedValueOnce(['2', '1'])

    const result = await suggestImages(
      variants,
      {requestBatch, searchStickers: (query: string) => catalog.filter(item => item.suggestions[0] === query)},
      {maxImages: 2},
      new AbortController().signal,
    )

    expect([...result.values()].map(item => item.photo.id)).toEqual([2, 3])
  })

  it('пустой каталог и ошибки - пустая карта', async () => {
    const result = await suggestImages(
      variants,
      {requestBatch: async () => ['кот', 'пёс'], searchStickers: () => []},
      {maxImages: 2},
      new AbortController().signal,
    )
    expect(result.size).toBe(0)
  })

  it('загружает картинки кандидатов только при loadImage', async () => {
    const requestBatch = vi.fn()
      .mockResolvedValueOnce(['кот', '-'])
      .mockResolvedValueOnce(['0', '-'])
    const loadImage = vi.fn(async () => 'data:image/jpeg;base64,AA')

    await suggestImages(
      variants,
      {requestBatch, searchStickers: () => [sticker(1)], loadImage},
      {maxImages: 2},
      new AbortController().signal,
    )

    expect(loadImage).toHaveBeenCalledTimes(1)
  })
})
