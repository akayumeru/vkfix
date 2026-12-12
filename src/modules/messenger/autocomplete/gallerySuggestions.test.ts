import {describe, it, expect} from 'vitest'
import {
  EMPTY_GALLERY_HISTORY,
  GalleryHistoryState,
  gallerySlots,
  mergeSuggestedStickers,
  reduceGalleryHistory,
} from './gallerySuggestions'
import {PhotoSticker} from '../types'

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

const state: GalleryHistoryState = {peerId: 10, requestId: 2, loading: false, outcome: 'ready', stickers: [sticker(1)]}

describe('gallerySuggestions: reduceGalleryHistory', () => {
  it('старт запроса не стирает показанный список', () => {
    const next = reduceGalleryHistory(state, {
      peerId: 10, requestId: 3, loading: true,
    }, 10)

    expect(next).toEqual({peerId: 10, requestId: 3, loading: true, outcome: 'idle', stickers: state.stickers})
  })

  it('ошибка без списка оставляет показанное', () => {
    const next = reduceGalleryHistory(state, {
      peerId: 10, requestId: 3, loading: false,
    }, 10)

    expect(next).toEqual({peerId: 10, requestId: 3, loading: false, outcome: 'ready', stickers: state.stickers})
  })

  it('ошибка без показанного списка - исход «не удалось»', () => {
    const next = reduceGalleryHistory({...EMPTY_GALLERY_HISTORY, peerId: 10}, {
      peerId: 10, requestId: 3, loading: false,
    }, 10)

    expect(next.outcome).toBe('unavailable')
  })

  it('пустой завершённый список - исход «пусто»', () => {
    const next = reduceGalleryHistory(state, {
      peerId: 10, requestId: 3, loading: false, stickers: [],
    }, 10)

    expect(next.outcome).toBe('empty')
    expect(next.stickers).toEqual([])
  })

  it('применяет событие текущего peer и нового запроса', () => {
    const next = reduceGalleryHistory(state, {
      peerId: 10, requestId: 3, loading: false, stickers: [sticker(2)],
    }, 10)

    expect(next).toEqual({peerId: 10, requestId: 3, loading: false, outcome: 'ready', stickers: [sticker(2)]})
  })

  it('игнорирует чужой peer', () => {
    const event = {peerId: 11, requestId: 3, loading: false, stickers: [sticker(2)]}

    expect(reduceGalleryHistory(state, event, 10)).toBe(state)
  })

  it('игнорирует устаревший requestId', () => {
    const event = {peerId: 10, requestId: 1, loading: false, stickers: [sticker(2)]}

    expect(reduceGalleryHistory(state, event, 10)).toBe(state)
  })

  it('reset очищает состояние независимо от peer', () => {
    const next = reduceGalleryHistory(state, {reset: true, requestId: 9, loading: false, stickers: []}, 10)

    expect(next).toEqual({...EMPTY_GALLERY_HISTORY, requestId: 9})
  })
})

describe('gallerySuggestions: mergeSuggestedStickers', () => {
  it('история первая, дубли схлопываются, картинки к вариантам не теряются', () => {
    const merged = mergeSuggestedStickers(
      [sticker(1), sticker(2)],
      [sticker(2), sticker(3), sticker(4)],
    )

    expect(merged.map(item => item.photo.id)).toEqual([1, 2, 3, 4])
  })

  it('без истории отдаёт варианты как есть', () => {
    const variants = [sticker(3)]

    expect(mergeSuggestedStickers([], variants)).toEqual(variants)
  })
})

describe('gallerySuggestions: gallerySlots', () => {
  const base = {suggestedLoading: false, searchQuery: '', suggestedCount: 0, resultCount: 0}

  it('во время подбора резервирует 5 скелетонов и показывает статус', () => {
    expect(gallerySlots({...base, suggestedLoading: true, resultCount: 10}))
      .toEqual({skeletons: 5, status: true, empty: false, note: null})
  })

  it('не резервирует скелетоны, если подсказки уже есть', () => {
    expect(gallerySlots({...base, suggestedLoading: true, suggestedCount: 2}))
      .toEqual({skeletons: 0, status: true, empty: false, note: null})
  })

  it('при поиске прячет статус и скелетоны, но не пустое состояние', () => {
    expect(gallerySlots({...base, suggestedLoading: true, searchQuery: 'кот'}))
      .toEqual({skeletons: 0, status: false, empty: true, note: null})
  })

  it('после завершения без результатов показывает «Нет стикеров»', () => {
    expect(gallerySlots(base)).toEqual({skeletons: 0, status: false, empty: true, note: null})
  })

  it('завершённый подбор с результатами - без пустого состояния', () => {
    expect(gallerySlots({...base, resultCount: 3})).toEqual({skeletons: 0, status: false, empty: false, note: null})
  })

  it('объясняет пустой и неудачный подбор', () => {
    expect(gallerySlots({...base, resultCount: 3, suggestedOutcome: 'empty'}).note)
      .toBe('Ничего не подобралось')
    expect(gallerySlots({...base, resultCount: 3, suggestedOutcome: 'unavailable'}).note)
      .toBe('Не удалось подобрать')
  })

  it('молчит при выключенном подборе, поиске и загрузке', () => {
    expect(gallerySlots({...base, suggestedEnabled: false, suggestedOutcome: 'empty'}).note).toBeNull()
    expect(gallerySlots({...base, searchQuery: 'кот', suggestedOutcome: 'empty'}).note).toBeNull()
    expect(gallerySlots({...base, suggestedLoading: true, suggestedOutcome: 'empty'}).note).toBeNull()
  })
})
