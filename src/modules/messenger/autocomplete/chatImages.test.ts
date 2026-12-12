import {describe, it, expect, vi} from 'vitest'
import {BoundedCache, buildImagePart, loadImageDataUrl, MAX_IMAGE_SIDE, selectRecentImageUrls} from './chatImages'
import {ChatMessage} from './chatHistory'

function message(id: string, urls: Array<string | undefined>): ChatMessage {
  return {
    id,
    authorName: 'Аня',
    sentAtMs: Number(id.replace(/\D/g, '')) || 0,
    isOut: false,
    text: '',
    attachments: urls.map(url => ({type: 'photo', url})),
  }
}

describe('chatImages: выбор URL', () => {
  it('берёт последние уникальные картинки, не больше лимита', () => {
    const messages = [
      message('1', ['a', 'b']),
      message('2', ['b', 'c']),
      message('3', ['d', undefined]),
    ]

    expect(selectRecentImageUrls(messages, 2)).toEqual(['c', 'd'])
    expect(selectRecentImageUrls(messages, 0)).toEqual([])
    expect(selectRecentImageUrls(messages, 10)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('игнорирует не-фото вложения', () => {
    const sticker: ChatMessage = {
      ...message('1', []),
      attachments: [{type: 'sticker'}, {type: 'video', url: 'v'}],
    }

    expect(selectRecentImageUrls([sticker], 5)).toEqual([])
  })
})

describe('chatImages: BoundedCache', () => {
  it('вытесняет самые старые записи', () => {
    const cache = new BoundedCache<string>(2)
    cache.set('a', '1')
    cache.set('b', '2')
    cache.set('c', '3')

    expect(cache.size).toBe(2)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('c')).toBe('3')
  })

  it('удаляет одну запись', () => {
    const cache = new BoundedCache<string>(2)
    cache.set('a', '1')
    cache.set('b', '2')

    expect(cache.delete('a')).toBe(true)
    expect(cache.delete('a')).toBe(false)
    expect(cache.size).toBe(1)
    expect(cache.get('b')).toBe('2')
  })
})

describe('chatImages: loadImageDataUrl', () => {
  const signal = () => new AbortController().signal

  function deps(overrides: Partial<Parameters<typeof loadImageDataUrl>[2]> = {}) {
    return {
      fetch: vi.fn(async () => ({ok: true, blob: async () => new Blob(['x'])}) as unknown as Response),
      decode: vi.fn(async () => ({width: 1600, height: 800}) as ImageBitmap),
      draw: vi.fn(() => 'data:image/jpeg;base64,AAA'),
      ...overrides,
    }
  }

  it('уменьшает картинку и кладёт в кэш', async () => {
    const loader = deps()
    const cache = new BoundedCache<string>(2)

    await expect(loadImageDataUrl('https://img/1', signal(), loader, cache)).resolves.toBe('data:image/jpeg;base64,AAA')
    expect(loader.draw).toHaveBeenCalledWith(expect.anything(), MAX_IMAGE_SIDE, MAX_IMAGE_SIDE / 2)

    await loadImageDataUrl('https://img/1', signal(), loader, cache)
    expect(loader.fetch).toHaveBeenCalledTimes(1)
  })

  it('ошибка сети - undefined, маркер вложения остаётся', async () => {
    const loader = deps({fetch: vi.fn(async () => { throw new Error('CORS') })})
    await expect(loadImageDataUrl('https://img/1', signal(), loader, new BoundedCache(2))).resolves.toBeUndefined()
  })

  it('отмена пробрасывается', async () => {
    const loader = deps({fetch: vi.fn(async () => { throw new DOMException('Aborted', 'AbortError') })})
    await expect(loadImageDataUrl('https://img/1', signal(), loader, new BoundedCache(2)))
      .rejects.toMatchObject({name: 'AbortError'})
  })
})

describe('chatImages: сборка части', () => {
  it('делает image_url-часть', () => {
    expect(buildImagePart('data:image/png;base64,AAA')).toEqual({
      type: 'image_url',
      image_url: {url: 'data:image/png;base64,AAA'},
    })
  })
})
