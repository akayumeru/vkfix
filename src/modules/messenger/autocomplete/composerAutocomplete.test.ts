import {describe, it, expect, vi} from 'vitest'
import {
  chooseEscapeLayer,
  IDLE_STATE,
  isDraftStillValid,
  isPickerOpenIn,
  joinSuggestion,
  PickerRootLike,
  reduceSuggestion,
  resolveKeyAction,
  shouldAcceptSuggestion,
  shouldRequest,
  SuggestionState,
  timeoutMessage,
} from './composerAutocomplete'
import {isAbortError, withTimeout} from './errors'

describe('composerAutocomplete: resolveKeyAction', () => {
  const visible = {panelVisible: true, variantsCount: 2, requestInFlight: false}

  it('Tab принимает только при видимой панели с вариантами', () => {
    expect(resolveKeyAction({key: 'Tab'}, visible)).toBe('accept')
    expect(resolveKeyAction({key: 'Tab'}, {...visible, variantsCount: 0})).toBe('none')
    expect(resolveKeyAction({key: 'Tab', shiftKey: true}, visible)).toBe('none')
  })

  it('стрелки листают варианты, Enter не перехватывается', () => {
    expect(resolveKeyAction({key: 'ArrowDown'}, visible)).toBe('next')
    expect(resolveKeyAction({key: 'ArrowUp'}, visible)).toBe('prev')
    expect(resolveKeyAction({key: 'Enter'}, visible)).toBe('none')
  })

  it('Ctrl+Space - только точная комбинация', () => {
    expect(resolveKeyAction({key: ' ', code: 'Space', ctrlKey: true}, visible)).toBe('request')
    expect(resolveKeyAction({key: ' ', code: 'Space', ctrlKey: true, shiftKey: true}, visible)).toBe('none')
    expect(resolveKeyAction({key: ' ', code: 'Space'}, visible)).toBe('none')
  })

  it('Esc срабатывает и во время невидимого запроса', () => {
    expect(resolveKeyAction({key: 'Escape'}, {...visible, panelVisible: false, requestInFlight: true}))
      .toBe('dismiss')
    expect(resolveKeyAction({key: 'Escape'}, {...visible, panelVisible: false})).toBe('none')
  })
})

describe('composerAutocomplete: chooseEscapeLayer', () => {
  it('приоритет: подсказка → галерея → VK', () => {
    expect(chooseEscapeLayer({panelVisible: true, requestInFlight: false, galleryVisible: true})).toBe('autocomplete')
    expect(chooseEscapeLayer({panelVisible: false, requestInFlight: true, galleryVisible: true})).toBe('autocomplete')
    expect(chooseEscapeLayer({panelVisible: false, requestInFlight: false, galleryVisible: true})).toBe('gallery')
    expect(chooseEscapeLayer({panelVisible: false, requestInFlight: false, galleryVisible: false})).toBe('pass')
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
    dismissedForDraft: false,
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

  it('dismissed блокирует авто, но не ручной запрос', () => {
    expect(shouldRequest({...base, dismissedForDraft: true})).toBe(false)
    expect(shouldRequest({...base, dismissedForDraft: true, manual: true})).toBe(true)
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
  function request(): SuggestionState {
    return reduceSuggestion(IDLE_STATE, {type: 'request', requestId: 1})
  }

  it('проходит путь request → variants → done', () => {
    let state = request()
    expect(state.status).toBe('loading')

    state = reduceSuggestion(state, {type: 'variants', requestId: 1, variants: ['а', 'б']})
    expect(state).toMatchObject({status: 'streaming', variants: ['а', 'б'], selected: 0})

    state = reduceSuggestion(state, {type: 'done', requestId: 1})
    expect(state.status).toBe('ready')
  })

  it('игнорирует чанки старого запроса', () => {
    const state = request()
    expect(reduceSuggestion(state, {type: 'variants', requestId: 999, variants: ['старое']}))
      .toMatchObject({status: 'loading', variants: []})
  })

  it('ручной запрос показывает «Загрузка…» до первого варианта', () => {
    const state = reduceSuggestion(IDLE_STATE, {type: 'request', requestId: 1, info: 'Загрузка…'})
    expect(state).toMatchObject({status: 'loading', info: 'Загрузка…'})
    expect(reduceSuggestion(state, {type: 'variants', requestId: 1, variants: ['а']}).status)
      .toBe('streaming')
  })

  it('без вариантов завершается в idle', () => {
    const state = reduceSuggestion(request(), {type: 'done', requestId: 1})
    expect(state).toEqual(IDLE_STATE)
  })

  it('next/prev листают по кругу, select проверяет индекс', () => {
    let state: SuggestionState = {status: 'ready', requestId: 1, variants: ['а', 'б', 'в'], selected: 0}
    state = reduceSuggestion(state, {type: 'prev'})
    expect(state.selected).toBe(2)
    state = reduceSuggestion(state, {type: 'next'})
    expect(state.selected).toBe(0)
    state = reduceSuggestion(state, {type: 'select', index: 1})
    expect(state.selected).toBe(1)
    state = reduceSuggestion(state, {type: 'select', index: 9})
    expect(state.selected).toBe(1)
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

  it('принятие запрещено при непустом выделении', () => {
    expect(shouldAcceptSuggestion(null, 'x', true)).toBe(true)
    expect(shouldAcceptSuggestion('a', 'a', false)).toBe(false)
    expect(shouldAcceptSuggestion('a', 'b', true)).toBe(false)
  })

  it('joinSuggestion не склеивает слова и не добавляет лишний пробел', () => {
    expect(joinSuggestion('Привет, как', 'дела', '')).toBe(' дела')
    expect(joinSuggestion('Привет, ', 'как', 'дела')).toBe('как ')
    expect(joinSuggestion('Привет, ', 'как', ' дела')).toBe('как')
    expect(joinSuggestion('', 'привет', '')).toBe('привет')
    expect(joinSuggestion('Привет', '!', '')).toBe('!')
    expect(joinSuggestion('Привет', 'мир', '!')).toBe(' мир')
  })

  it('joinSuggestion видит эмодзи и закрывающую пунктуацию', () => {
    // эмодзи - суррогатная пара: по code unit она не распознавалась бы
    expect(joinSuggestion('Привет 😀', 'как дела', '')).toBe(' как дела')
    expect(joinSuggestion('(привет)', 'мир', '')).toBe(' мир')
    expect(joinSuggestion('Привет', ', как дела', '')).toBe(', как дела')
    // запятая/двоеточие/точка с запятой на конце черновика - самый частый стык
    expect(joinSuggestion('Привет,', 'как дела', '')).toBe(' как дела')
    expect(joinSuggestion('Привет:', 'как дела', '')).toBe(' как дела')
    expect(joinSuggestion('Привет;', 'как дела', '')).toBe(' как дела')
    // дефис внутри слова пробел не добавляет
    expect(joinSuggestion('какой-', 'то', '')).toBe('то')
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
