import {describe, it, expect} from 'vitest'
import {insertionText, isLiteralEcho, joinSuggestion, repeatsSent, toSuggestionVariants, unquote} from './variants'

describe('variants', () => {
  it('unquote снимает обрамляющие кавычки', () => {
    expect(unquote('"продолжение"')).toBe('продолжение')
    expect(unquote('«ёлки»')).toBe('ёлки')
    expect(unquote('"')).toBe('"')
    expect(unquote('  ')).toBe('')
  })

  it('insertionText срезает черновик дословно и сохраняет стык посреди слова', () => {
    expect(insertionText('Тогда до встречи у метро в 11', 'Тогда до встречи у метр', '')).toBe('о в 11')
    expect(insertionText('Привет, как дела', 'Привет,', '')).toBe(' как дела')
    expect(insertionText('тогда до встречи', 'Тогда до', '')).toBe(' встречи')
    expect(insertionText('Привет', 'Привет', '')).toBe('')
  })

  it('insertionText срезает текст после каретки, которым модель закончила вариант', () => {
    expect(insertionText('Приеду в субботу к обеду', '', 'в субботу к обеду')).toBe('Приеду ')
    expect(insertionText('в субботу к обеду', '', 'в субботу к обеду')).toBe('')
    expect(insertionText('Скажи, что приеду в субботу', 'Скажи, что', ' в субботу')).toBe(' приеду')
  })

  it('insertionText находит искажённый повтор черновика по его хвосту', () => {
    expect(insertionText('Хоро, сравнение с октябрём добавлю', 'Хорошо, сравнение с октябрём', '')).toBe(' добавлю')
  })

  it('insertionText отбрасывает вариант, где текст после каретки стоит не в конце', () => {
    expect(insertionText('в субботу к обеду буду', '', 'в субботу к обеду')).toBe('')
  })

  it('insertionText не путает текст после каретки с таким же текстом внутри черновика', () => {
    expect(insertionText('Буду в субботу, если успею в субботу', 'Буду в субботу, если', 'в субботу')).toBe(' успею ')
  })

  it('insertionText ищет искажённый повтор только по ограниченному хвосту длинного черновика', () => {
    const draft = 'а'.repeat(5000) + ' и сравнение с октябрём'
    expect(insertionText('б' + draft.slice(1) + ' добавлю', draft, '')).toBe(' добавлю')
  })

  it('toSuggestionVariants отбрасывает смесь алфавитов в слове и иероглифы в русском тексте', () => {
    const result = toSuggestionVariants(['вSaturday к обеду', 'в пятницу', 'iPhone в чате'], {draft: '', draftAfter: '', limit: 3, keyPrefix: 1})
    expect(result.map(item => item.text)).toEqual(['в пятницу', 'iPhone в чате'])
    const cjk = toSuggestionVariants(['если 是水 знак', '你好'], {draft: '', draftAfter: '', limit: 3, keyPrefix: 1})
    expect(cjk.map(item => item.text)).toEqual(['你好'])
  })

  it('insertionText стыкует голое продолжение через joinSuggestion', () => {
    expect(insertionText('дела', 'Привет, как', '')).toBe(' дела')
  })

  it('joinSuggestion не склеивает слова и не добавляет лишний пробел', () => {
    expect(joinSuggestion('Привет, как', 'дела', '')).toBe(' дела')
    expect(joinSuggestion('Привет, ', 'как', 'дела')).toBe('как ')
    expect(joinSuggestion('Привет, ', 'как', ' дела')).toBe('как')
    expect(joinSuggestion('', 'привет', '')).toBe('привет')
    expect(joinSuggestion('Привет', '!', '')).toBe('!')
    expect(joinSuggestion('Привет', 'мир', '!')).toBe(' мир')
  })

  it('joinSuggestion срезает перекрытие вместо пробела в середине слова', () => {
    expect(joinSuggestion('прив', 'привет', '')).toBe('ет')
    expect(joinSuggestion('привет', 'привет, как', '')).toBe(', как')
    expect(joinSuggestion('дом', 'домик', '')).toBe('ик')
    expect(joinSuggestion('привет', 'привет', '')).toBe('')
    // перекрытие в один символ - это уже два слова
    expect(joinSuggestion('я', 'яблоко', '')).toBe(' яблоко')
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

  it('toSuggestionVariants режет склеенные настроения, снимает тег и повтор черновика', () => {
    const result = toSuggestionVariants(
      ['[полезное] Привет, как дела\n[смешное] Привет, как жизнь молодая', '[тёплое] "обнимаю"'],
      {draft: 'Привет, как', draftAfter: '', limit: 3, keyPrefix: 7},
    )

    expect(result.map(item => [item.text, item.moodLabel])).toEqual([
      [' дела', 'Полезное'],
      [' жизнь молодая', 'Смешное'],
      [' обнимаю', 'Тёплое'],
    ])
    expect(result[0].variantKey).toBe('7:0:Привет, как дела')
  })

  it('toSuggestionVariants отбрасывает пустые и лишние варианты', () => {
    const result = toSuggestionVariants(['Привет', 'раз', 'два'], {draft: 'Привет', draftAfter: '', limit: 2, keyPrefix: 1})
    expect(result.map(item => item.text)).toEqual([' раз'])
  })

  it('repeatsSent ловит повтор отправленного целиком и длинным началом', () => {
    const sent = ['Маркк, какой у тебя знак зодиака? видимо это важно для эйяаров ъ', 'ок']
    expect(repeatsSent('маркк какой у тебя знак зодиака видимо это важно для всех', sent)).toBe(true)
    expect(repeatsSent('Ок!', sent)).toBe(true)
    expect(repeatsSent('ок, возьму угли', sent)).toBe(false)
    expect(repeatsSent('Ну что, Маркк, ответишь?', sent)).toBe(false)
  })

  it('toSuggestionVariants отбрасывает повтор отправленного только при пустом черновике', () => {
    const sent = ['Маркк, какой у тебя знак зодиака? видимо это важно']
    const variants = ['Маркк, какой у тебя знак зодиака? видимо это важно для гороскопа', 'Ну что, ответишь?']
    expect(toSuggestionVariants(variants, {draft: '', draftAfter: '', limit: 3, keyPrefix: 1, sent}).map(item => item.text))
      .toEqual(['Ну что, ответишь?'])
    expect(toSuggestionVariants(variants, {draft: 'Маркк, какой', draftAfter: '', limit: 3, keyPrefix: 1, sent})).toHaveLength(2)
  })

  it('запрос стикера из того же ответа отделяется от текста, "-" - без стикера', () => {
    const raw = ['[полезное] Привет\u0000ору кот', '[смешное] Пока\u0000-', '[тёплое] Ага']
    const variants = toSuggestionVariants(raw, {draft: '', draftAfter: '', limit: 3, keyPrefix: 1})
    expect(variants.map(item => [item.text, item.stickerChoice])).toEqual([['Привет', 'ору кот'], ['Пока', undefined], ['Ага', undefined]])
  })
})

describe('variants: isLiteralEcho', () => {
  it('отбрасывает буквальный повтор слова', () => {
    expect(isLiteralEcho(['Заткнись.'], 'уже распределили, заткнись')).toBe(true)
    expect(isLiteralEcho(['Привет!'], 'привет')).toBe(true)
    expect(isLiteralEcho(['терпение'], 'терпим: терпение')).toBe(true)
  })

  it('не трогает осмысленные реакции и многословные пересечения', () => {
    // многословная подпись, пересекающаяся со словами сообщения, - ещё реакция
    expect(isLiteralEcho(['не смешно'], 'это не смешно')).toBe(false)
    expect(isLiteralEcho(['умный кот'], 'умный кот пришёл')).toBe(false)
    expect(isLiteralEcho(['Заткнись.'], 'как дела?')).toBe(false)
  })

  it('границы: несколько подписей, эмодзи, пустое сообщение', () => {
    expect(isLiteralEcho(['ору', 'заткнись'], 'заткнись')).toBe(true)
    expect(isLiteralEcho(['😂😂'], 'заткнись')).toBe(false)
    expect(isLiteralEcho(['привет'], '')).toBe(false)
  })
})
