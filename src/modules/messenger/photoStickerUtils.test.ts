import {describe, it, expect} from 'vitest'
import {EMPTY_STICKER_POPUP, reduceStickerPopup, StickerPopupState, visiblePopupStickers} from './photoStickerUtils'
import {PhotoSticker} from './types'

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

const shown: StickerPopupState = {stickers: [sticker(1)], popupSuppressed: false, generation: 3}

describe('photoStickerUtils: reduceStickerPopup', () => {
  it('ввод поднимает поколение и снимает подавление, не трогая стикеры', () => {
    const next = reduceStickerPopup({...shown, popupSuppressed: true}, {type: 'input'})

    expect(next.generation).toBe(4)
    expect(next.popupSuppressed).toBe(false)
    expect(next.stickers).toEqual(shown.stickers)
  })

  it('Esc очищает стикеры, подавляет попап и поднимает поколение', () => {
    const next = reduceStickerPopup(shown, {type: 'escape'})

    expect(next).toEqual({stickers: [], popupSuppressed: true, generation: 4})
  })

  it('показ текущего поколения применяется и снимает подавление', () => {
    const escaped = reduceStickerPopup(shown, {type: 'escape'})
    const next = reduceStickerPopup(escaped, {type: 'show', generation: escaped.generation, stickers: [sticker(2)]})

    expect(next.stickers.map(s => s.photo.id)).toEqual([2])
    expect(next.popupSuppressed).toBe(false)
  })

  it('поздний показ старого поколения после Esc игнорируется', () => {
    const escaped = reduceStickerPopup(shown, {type: 'escape'})
    const next = reduceStickerPopup(escaped, {type: 'show', generation: shown.generation, stickers: [sticker(2)]})

    expect(next).toBe(escaped)
  })

  it('пустой показ текущего поколения не возвращает старый список', () => {
    const next = reduceStickerPopup(shown, {type: 'show', generation: shown.generation, stickers: []})

    expect(next.stickers).toEqual([])
  })

  it('начальное состояние пустое', () => {
    expect(reduceStickerPopup(EMPTY_STICKER_POPUP, {type: 'show', generation: 0, stickers: [sticker(1)]}).stickers)
      .toHaveLength(1)
  })
})

describe('photoStickerUtils: visiblePopupStickers', () => {
  const visible = {popupSuppressed: false, suggestionPanelVisible: false, draftEmpty: false}

  it('пока видна панель подсказок - стикеров нет', () => {
    expect(visiblePopupStickers([sticker(1)], [sticker(2)], {...visible, suggestionPanelVisible: true}))
      .toEqual([])
  })

  it('без ввода в поле - стикеров нет', () => {
    expect(visiblePopupStickers([sticker(1)], [sticker(2)], {...visible, draftEmpty: true}))
      .toEqual([])
  })

  it('подавленный попап пуст', () => {
    expect(visiblePopupStickers([sticker(1)], [sticker(2)], {...visible, popupSuppressed: true}))
      .toEqual([])
  })

  it('предложенные первыми, дубли схлопываются по id фото', () => {
    const first = sticker(1)
    const second = sticker(2)
    const duplicate = sticker(1)

    expect(visiblePopupStickers([first], [second, duplicate], visible)).toEqual([first, second])
  })
})
