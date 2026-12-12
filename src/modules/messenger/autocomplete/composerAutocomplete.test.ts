import {describe, it, expect, vi} from 'vitest'
import {clearSuggestedImagesFor} from './composerAutocomplete'
import {
  canAdoptComposer,
  chooseEscapeLayer,
  emptyRequestDelay,
  freshHiddenVariants,
  IDLE_STATE,
  isDraftStillValid,
  isPickerOpenIn,
  loadingMessage,
  nextPanelChoice,
  nextSelection,
  PickerRootLike,
  reduceSuggestion,
  resolveCtrlSpaceAction,
  resolveDigitSelect,
  resolveFocusOut,
  resolveFocusRestore,
  resolveKeyAction,
  resolvePanelMode,
  resolveSuggestionToggle,
  shouldAcceptSuggestion,
  shouldRequest,
  SuggestionState,
  tickLoading,
  timeoutMessage,
  variantView,
} from './suggestionState'
import {isAbortError, withTimeout} from './errors'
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

describe('composerAutocomplete: resolveKeyAction', () => {
  const visible = {panelOpen: true, variantsCount: 2}

  it('Tab принимает вариант и из панели, и из ghost', () => {
    expect(resolveKeyAction({key: 'Tab'}, visible)).toBe('accept')
    expect(resolveKeyAction({key: 'Tab'}, {...visible, panelOpen: false})).toBe('accept')
    expect(resolveKeyAction({key: 'Tab'}, {...visible, variantsCount: 0})).toBe('none')
    expect(resolveKeyAction({key: 'Tab', shiftKey: true}, visible)).toBe('none')
  })

  it('стрелки листают варианты, Enter не перехватывается', () => {
    expect(resolveKeyAction({key: 'ArrowDown'}, visible)).toBe('next')
    expect(resolveKeyAction({key: 'ArrowUp'}, visible)).toBe('prev')
    expect(resolveKeyAction({key: 'Enter'}, visible)).toBe('none')
  })

  it('стрелки перехватываются и при info/loading без вариантов', () => {
    expect(resolveKeyAction({key: 'ArrowDown'}, {panelOpen: true, variantsCount: 0}))
      .toBe('next')
    expect(resolveKeyAction({key: 'ArrowUp'}, {panelOpen: false, variantsCount: 0}))
      .toBe('none')
  })

  it('при одном ghost стрелки двигают каретку, а не листают варианты', () => {
    expect(resolveKeyAction({key: 'ArrowUp'}, {...visible, panelOpen: false})).toBe('none')
    expect(resolveKeyAction({key: 'ArrowDown'}, {...visible, panelOpen: false})).toBe('none')
  })

  it('Ctrl+Space - только точная комбинация', () => {
    expect(resolveKeyAction({key: ' ', code: 'Space', ctrlKey: true}, visible)).toBe('request')
    expect(resolveKeyAction({key: ' ', code: 'Space', ctrlKey: true, shiftKey: true}, visible)).toBe('none')
    expect(resolveKeyAction({key: ' ', code: 'Space'}, visible)).toBe('none')
  })

  it('Esc закрывает только открытую панель, при одном ghost уходит VK', () => {
    expect(resolveKeyAction({key: 'Escape'}, visible)).toBe('dismiss')
    expect(resolveKeyAction({key: 'Escape'}, {...visible, panelOpen: false})).toBe('none')
    expect(resolveKeyAction({key: 'Escape'}, {panelOpen: false, variantsCount: 0})).toBe('none')
  })
})

describe('composerAutocomplete: chooseEscapeLayer', () => {
  const none = {panelVisible: false, galleryVisible: false, stickersVisible: false, stickersInContext: true}

  it('приоритет: подсказка → галерея → стикеры → VK', () => {
    expect(chooseEscapeLayer({...none, panelVisible: true, galleryVisible: true, stickersVisible: true})).toBe('autocomplete')
    expect(chooseEscapeLayer({...none, galleryVisible: true, stickersVisible: true})).toBe('gallery')
    expect(chooseEscapeLayer({...none, stickersVisible: true})).toBe('stickers')
    expect(chooseEscapeLayer(none)).toBe('pass')
  })

  it('в чужом оверлее VK стикеры Esc не перехватывают', () => {
    expect(chooseEscapeLayer({...none, stickersVisible: true, stickersInContext: false})).toBe('pass')
  })
})

describe('composerAutocomplete: freshHiddenVariants', () => {
  const hidden = {draftKey: '1|a', variants: [], selected: 0}

  it('отдаёт только варианты текущей каретки', () => {
    expect(freshHiddenVariants(hidden, '1|a')).toBe(hidden)
    expect(freshHiddenVariants(hidden, '1|b')).toBeNull()
    expect(freshHiddenVariants(null, '1|a')).toBeNull()
  })
})

describe('composerAutocomplete: resolveSuggestionToggle', () => {
  it('текст виден или идёт запрос → показать стикеры', () => {
    expect(resolveSuggestionToggle({textVisible: true, textBusy: false, hasFreshHiddenVariants: false, hasVariants: true}))
      .toBe('show-stickers')
    expect(resolveSuggestionToggle({textVisible: false, textBusy: true, hasFreshHiddenVariants: true, hasVariants: false}))
      .toBe('show-stickers')
  })

  it('готовые варианты при закрытой панели → раскрыть панель без запроса', () => {
    expect(resolveSuggestionToggle({textVisible: false, textBusy: false, hasFreshHiddenVariants: false, hasVariants: true}))
      .toBe('show-text-panel')
  })

  it('иначе текст: готовый из hidden без запроса или новый запрос', () => {
    expect(resolveSuggestionToggle({textVisible: false, textBusy: false, hasFreshHiddenVariants: true, hasVariants: false}))
      .toBe('show-text-restored')
    expect(resolveSuggestionToggle({textVisible: false, textBusy: false, hasFreshHiddenVariants: false, hasVariants: false}))
      .toBe('show-text-request')
  })
})

describe('composerAutocomplete: resolvePanelMode и nextPanelChoice', () => {
  const base = {autoPanel: false, panelChoice: 'auto' as const, hasContent: true, hasVariants: true}

  it('авто-режим: только ghost, панель - по явному вызову или настройке', () => {
    expect(resolvePanelMode(base)).toBe('ghost-only')
    expect(resolvePanelMode({...base, panelChoice: 'open'})).toBe('panel')
    expect(resolvePanelMode({...base, autoPanel: true})).toBe('panel')
  })

  it('Esc закрывает панель, но ghost остаётся - даже с автопоказом панели', () => {
    expect(resolvePanelMode({...base, panelChoice: 'closed'})).toBe('ghost-only')
    expect(resolvePanelMode({...base, panelChoice: 'closed', autoPanel: true})).toBe('ghost-only')
    expect(resolvePanelMode({...base, panelChoice: 'closed', hasVariants: false})).toBe('hidden')
  })

  it('без вариантов панель не открывается без явного вызова', () => {
    expect(resolvePanelMode({...base, hasVariants: false})).toBe('hidden')
    expect(resolvePanelMode({...base, hasVariants: false, panelChoice: 'open'})).toBe('panel')
  })

  it('пустое содержимое прячет всё', () => {
    expect(resolvePanelMode({...base, hasContent: false, hasVariants: false})).toBe('hidden')
  })

  it('выбор панели сбрасывается к настройке только в hidden', () => {
    expect(nextPanelChoice('open', 'hidden')).toBe('auto')
    expect(nextPanelChoice('closed', 'hidden')).toBe('auto')
    expect(nextPanelChoice('open', 'panel')).toBe('open')
    expect(nextPanelChoice('closed', 'ghost-only')).toBe('closed')
  })
})

describe('composerAutocomplete: suggested', () => {
  it('clearSuggestedImagesFor эмитит [] и возвращает пустую карту, не мутируя вход', () => {
    const onSuggestedImages = vi.fn()
    const images = new Map([['k', sticker(1)]])

    const next = clearSuggestedImagesFor({searchStickers: () => [], onSuggestedImages}, images)

    expect(onSuggestedImages).toHaveBeenCalledWith([])
    expect(next.size).toBe(0)
    expect(images.size).toBe(1)
  })

  it('пустая карта не дёргает каталог', () => {
    const onSuggestedImages = vi.fn()
    const images = new Map<string, PhotoSticker>()

    expect(clearSuggestedImagesFor({searchStickers: () => [], onSuggestedImages}, images)).toBe(images)
    expect(onSuggestedImages).not.toHaveBeenCalled()
  })
})

describe('composerAutocomplete: shouldRequest', () => {
  const base = {
    manual: false,
    enabled: true,
    focused: true,
    selectionCollapsed: true,
    composing: false,
    editing: false,
    pickerOpen: false,
    draftLength: 5,
    wholeEmpty: false,
    focusTrigger: true,
    alreadyShown: false,
  }

  it('базовые guard\'ы блокируют и ручной запрос', () => {
    for (const patch of [
      {enabled: false},
      {focused: false},
      {selectionCollapsed: false},
      {composing: true},
      {editing: true},
      {pickerOpen: true},
    ]) {
      expect(shouldRequest({...base, ...patch, manual: true})).toBe(false)
    }
  })

  it('автоматически - от двух символов до каретки, пустой - по фокусу', () => {
    expect(shouldRequest(base)).toBe(true)
    expect(shouldRequest({...base, draftLength: 1})).toBe(false)
    // каретка в начале непустого текста - это не «пустой composer»
    expect(shouldRequest({...base, draftLength: 0, focusTrigger: true})).toBe(false)
    expect(shouldRequest({...base, wholeEmpty: true, draftLength: 0, focusTrigger: false})).toBe(false)
    expect(shouldRequest({...base, wholeEmpty: true, draftLength: 0, focusTrigger: true})).toBe(true)
  })


  it('уже показанные подсказки не запрашиваются повторно, ручной - да', () => {
    expect(shouldRequest({...base, alreadyShown: true})).toBe(false)
    expect(shouldRequest({...base, alreadyShown: true, manual: true})).toBe(true)
    expect(shouldRequest({...base, alreadyShown: true, wholeEmpty: true, draftLength: 0, focusTrigger: true}))
      .toBe(false)
  })
})

describe('composerAutocomplete: фокус', () => {
  it('готовые подсказки при потере фокуса только прячутся', () => {
    expect(resolveFocusOut('ready', 3, false)).toBe('hide-only')
    expect(resolveFocusOut('ready', 0, false)).toBe('invalidate')
    expect(resolveFocusOut('loading', 0, false)).toBe('invalidate')
    expect(resolveFocusOut('streaming', 1, false)).toBe('invalidate')
  })

  it('в свёрнутом окне потеря фокуса ничего не трогает', () => {
    expect(resolveFocusOut('loading', 0, true)).toBe('keep')
    expect(resolveFocusOut('ready', 3, true)).toBe('keep')
  })

  const restore = {
    status: 'ready' as const,
    variantsCount: 3,
    hasRequestKey: true,
    sameDraft: true,
    editing: false,
  }

  it('возврат фокуса на тот же черновик возвращает варианты', () => {
    expect(resolveFocusRestore(restore)).toBe('restore')
  })

  it('несовпадение черновика сбрасывает сохранённое состояние', () => {
    expect(resolveFocusRestore({...restore, sameDraft: false})).toBe('invalidate')
    expect(resolveFocusRestore({...restore, sameDraft: false, hasRequestKey: false})).toBe('default')
  })

  it('редактирование и отсутствие вариантов не восстанавливают', () => {
    expect(resolveFocusRestore({...restore, editing: true})).toBe('default')
    expect(resolveFocusRestore({...restore, status: 'idle', variantsCount: 0})).toBe('default')
  })
})

describe('composerAutocomplete: isPickerOpenIn', () => {
  function root(matches: Record<string, boolean[]>): PickerRootLike {
    return {
      querySelectorAll: selector => (matches[selector] ?? []).map(visible => ({
        getClientRects: () => (visible ? [{}] : []),
      })),
    }
  }

  it('постоянный триггер стикеров не считается пикером', () => {
    // .StickerEmojiMenuPopper - всегда видимая кнопка, но в списке селекторов её нет
    expect(isPickerOpenIn(root({'.StickerEmojiMenuPopper': [true]}))).toBe(false)
  })

  it('открытый контент пикера блокирует, закрытый - нет', () => {
    expect(isPickerOpenIn(root({'.StickerEmojiMenuPopper__content': [false]}))).toBe(false)
    expect(isPickerOpenIn(root({'.StickerEmojiMenuPopper__content': [true]}))).toBe(true)
    expect(isPickerOpenIn(root({'.ConvoComposer__mentionAutocomplete': [true]}))).toBe(true)
  })
})

describe('composerAutocomplete: reduceSuggestion', () => {
  const v = (text: string) => ({text, variantKey: text})

  function request(): SuggestionState {
    return reduceSuggestion(IDLE_STATE, {type: 'request', requestId: 1})
  }

  it('проходит путь request → variants → done', () => {
    let state = request()
    expect(state.status).toBe('loading')

    state = reduceSuggestion(state, {type: 'variants', requestId: 1, variants: [v('а'), v('б')]})
    expect(state.variants.map(item => item.text)).toEqual(['а', 'б'])
    expect(state).toMatchObject({status: 'streaming', selected: 0})

    state = reduceSuggestion(state, {type: 'done', requestId: 1})
    expect(state.status).toBe('ready')
  })

  it('игнорирует чанки старого запроса', () => {
    const state = request()
    expect(reduceSuggestion(state, {type: 'variants', requestId: 999, variants: [v('старое')]}))
      .toMatchObject({status: 'loading', variants: []})
  })

  it('ручной запрос показывает «Загрузка…» до первого варианта', () => {
    const state = reduceSuggestion(IDLE_STATE, {type: 'request', requestId: 1, info: 'Загрузка…'})
    expect(state).toMatchObject({status: 'loading', info: 'Загрузка…'})
    expect(reduceSuggestion(state, {type: 'variants', requestId: 1, variants: [v('а')]}).status)
      .toBe('streaming')
  })

  it('без вариантов завершается в idle', () => {
    const state = reduceSuggestion(request(), {type: 'done', requestId: 1})
    expect(state).toEqual(IDLE_STATE)
  })

  it('next/prev листают по кругу, select проверяет индекс', () => {
    let state: SuggestionState = {status: 'ready', requestId: 1, variants: [v('а'), v('б'), v('в')], selected: 0}
    state = reduceSuggestion(state, {type: 'prev'})
    expect(state.selected).toBe(2)
    state = reduceSuggestion(state, {type: 'next'})
    expect(state.selected).toBe(0)
    state = reduceSuggestion(state, {type: 'select', index: 1})
    expect(state.selected).toBe(1)
    state = reduceSuggestion(state, {type: 'select', index: 9})
    expect(state.selected).toBe(1)
  })

  it('variantView отдаёт ghost и элемент панели из одного варианта', () => {
    const variants = [{text: ' привет', moodLabel: 'Смешное', variantKey: '1:0:привет'}]
    expect(variantView(variants, 0)).toEqual({
      ghostText: ' привет',
      panelItem: {text: ' привет', moodLabel: 'Смешное', moodEmoji: undefined},
    })
    expect(variantView(variants, 5)).toEqual({
      ghostText: '',
      panelItem: {text: '', moodLabel: undefined, moodEmoji: undefined},
    })
  })

  it('info-состояние и reset', () => {
    expect(reduceSuggestion(request(), {type: 'info', text: 'нет ключа'}))
      .toMatchObject({status: 'info', info: 'нет ключа'})
    expect(reduceSuggestion(request(), {type: 'reset'})).toEqual(IDLE_STATE)
  })
})

describe('composerAutocomplete: защита от устаревшей подсказки', () => {
  it('isDraftStillValid сверяет черновик на момент запроса', () => {
    expect(isDraftStillValid(null, 'любой')).toBe(true)
    expect(isDraftStillValid('привет', 'привет')).toBe(true)
    expect(isDraftStillValid('привет', 'привет, как')).toBe(false)
  })

  it('nextSelection принимает только валидный индекс', () => {
    expect(nextSelection(1, 2, 3)).toBe(2)
    expect(nextSelection(1, 9, 3)).toBe(1)
    expect(nextSelection(1, -1, 3)).toBe(1)
    expect(nextSelection(1, 1.5, 3)).toBe(1)
  })

  it('resolveCtrlSpaceAction: открытая панель - refresh, готовые - show, иначе request', () => {
    expect(resolveCtrlSpaceAction({panelVisible: true, hasFreshVariants: true})).toBe('refresh')
    expect(resolveCtrlSpaceAction({panelVisible: true, hasFreshVariants: false})).toBe('refresh')
    expect(resolveCtrlSpaceAction({panelVisible: false, hasFreshVariants: true})).toBe('show')
    expect(resolveCtrlSpaceAction({panelVisible: false, hasFreshVariants: false})).toBe('request')
  })

  it('emptyRequestDelay: 0 без прошлого запроса и остаток cooldown', () => {
    expect(emptyRequestDelay(undefined, 1000)).toBe(0)
    expect(emptyRequestDelay(1000, 3000)).toBe(3000)
    expect(emptyRequestDelay(1000, 6000)).toBe(0)
  })

  it('принятие запрещено при непустом выделении', () => {
    expect(shouldAcceptSuggestion(null, 'x', true)).toBe(true)
    expect(shouldAcceptSuggestion('a', 'a', false)).toBe(false)
    expect(shouldAcceptSuggestion('a', 'b', true)).toBe(false)
  })

  it('withTimeout отменяет сигнал обычным AbortError и сообщает фазу', async () => {
    vi.useFakeTimers()
    let phase: 'context' | 'model' | undefined
    const scoped = withTimeout(new AbortController().signal, 20000, () => {
      phase = 'context'
    })

    const reason = new Promise(resolve => {
      scoped.signal.addEventListener('abort', () => resolve(scoped.signal.reason), {once: true})
    })

    expect(scoped.signal.aborted).toBe(false)
    vi.advanceTimersByTime(20000)

    expect(scoped.signal.aborted).toBe(true)
    expect(isAbortError(await reason)).toBe(true)
    expect(timeoutMessage(phase)).toBe('Таймаут сбора контекста')
    expect(timeoutMessage('model')).toBe('Таймаут ответа модели')

    scoped.clear()
    vi.useRealTimers()
  })
})

describe('composerAutocomplete: resolveDigitSelect', () => {  it('цифра выбирает вариант по индексу', () => {
    expect(resolveDigitSelect({key: '1'}, 3)).toBe(0)
    expect(resolveDigitSelect({key: '3'}, 3)).toBe(2)
    expect(resolveDigitSelect({key: '9', code: 'Numpad9'}, 9)).toBe(8)
  })

  it('вне количества, с модификаторами и не цифра - не перехватываем', () => {
    expect(resolveDigitSelect({key: '4'}, 3)).toBeNull()
    expect(resolveDigitSelect({key: '2', ctrlKey: true}, 3)).toBeNull()
    expect(resolveDigitSelect({key: 'а'}, 3)).toBeNull()
    expect(resolveDigitSelect({key: '0'}, 3)).toBeNull()
    // Numpad без NumLock: key - навигация, хотя code выглядит цифрой
    expect(resolveDigitSelect({key: 'End', code: 'Numpad1'}, 3)).toBeNull()
  })
})

describe('composerAutocomplete: индикатор хода', () => {
  it('сообщение зависит от фазы и секунд', () => {
    expect(loadingMessage('request', 0)).toBe('Запрашиваю… 0 с')
    expect(loadingMessage('context', 7)).toBe('Собираю контекст… 7 с')
    expect(loadingMessage('model', 12)).toBe('Жду модель… 12 с')
  })

  it('тик обновляет info только у идущего запроса', () => {
    const state: SuggestionState = {status: 'loading', requestId: 5, variants: [], selected: 0, info: 'Загрузка…'}
    expect(tickLoading(state, 5, 'model', 3)).toMatchObject({status: 'loading', info: 'Жду модель… 3 с'})
    // варианты пришли - индикатор больше не нужен
    expect(tickLoading({...state, status: 'streaming'}, 5, 'model', 3)).toBeNull()
    // ответ уже другого запроса
    expect(tickLoading({...state, requestId: 6}, 5, 'model', 3)).toBeNull()
  })

  it('Ctrl+Space не забирает поле у чужих инпутов и галереи', () => {
    const base = {activeEditable: false, overlayOpen: false, galleryOpen: false}
    expect(canAdoptComposer(base)).toBe(true)
    expect(canAdoptComposer({...base, activeEditable: true})).toBe(false)
    expect(canAdoptComposer({...base, galleryOpen: true})).toBe(false)
    expect(canAdoptComposer({...base, overlayOpen: true})).toBe(false)
  })
})
