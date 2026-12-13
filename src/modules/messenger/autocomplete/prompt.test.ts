import {describe, it, expect} from 'vitest'
import {buildMoodInstruction, buildPrompt, buildResponseFormat, buildSystemPrompt, estimatePromptTokens, footerReserve, formatChatMessage, splitMoodLines, splitMoodTag, stickerListBudget, trimHistory, truncateStickerCaptions} from './prompt'
import {ChatMessage} from './chatHistory'

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'vk:1:1',
    authorName: 'Аня',
    sentAtMs: 1,
    isOut: false,
    text: 'привет',
    attachments: [],
    ...overrides,
  }
}

describe('prompt: formatChatMessage', () => {
  it('собирает имя, текст, вложения и ответ', () => {
    const line = formatChatMessage(message({
      text: 'смотри',
      attachments: [
        {type: 'photo', caption: 'кот'},
        {type: 'sticker'},
        {type: 'video', caption: 'ролик'},
      ],
      reply: 'Аня: вопрос',
    }))

    expect(line).toBe('Аня: смотри [фото: кот] [стикер] [видео: ролик] (ответ на: Аня: вопрос)')
  })

  it('без текста оставляет имя и маркеры', () => {
    expect(formatChatMessage(message({text: '', attachments: [{type: 'photo'}]}))).toBe('Аня [фото]')
  })
})

describe('prompt: trimHistory', () => {
  it('оставляет самые новые сообщения и отбрасывает старые', () => {
    const messages = [1, 2, 3, 4, 5].map(index => message({id: `id${index}`, text: `сообщение ${index}`}))
    // каждая строка "Аня: сообщение N\n" = 16 символов
    const trimmed = trimHistory(messages, 34)

    expect(trimmed.messages.map(m => m.id)).toEqual(['id4', 'id5'])
    expect(trimmed.dropped).toBe(3)
  })

  it('режет единственное слишком длинное сообщение по бюджету', () => {
    const long = message({text: 'а'.repeat(500)})
    const trimmed = trimHistory([long], 100)

    expect(trimmed.truncated).toBe(true)
    expect(trimmed.messages[0].text.endsWith('…')).toBe(true)
    // бюджет считается по итоговой строке транскрипта, а не по одному тексту
    expect(formatChatMessage(trimmed.messages[0]).length + 1).toBeLessThanOrEqual(100)
  })

  it('нулевой бюджет - пустая история', () => {
    expect(trimHistory([message()], 0).messages).toEqual([])
  })
})

describe('prompt: buildPrompt', () => {
  it('в system есть правило для каретки внутри черновика', () => {
    expect(buildSystemPrompt(3)).toContain('каретка ▌')
  })

  it('splitMoodTag снимает известный тег и не трогает неизвестный', () => {
    expect(splitMoodTag('[смешное] ахаха')).toMatchObject({text: 'ахаха', moodId: 'funny', moodLabel: 'Смешное'})
    expect(splitMoodTag('[что-то] текст')).toEqual({text: '[что-то] текст'})
    expect(splitMoodTag('без тега')).toEqual({text: 'без тега'})
  })

  it('splitMoodTag понимает формы без скобок', () => {
    expect(splitMoodTag('полезное: вот так')).toMatchObject({text: 'вот так', moodId: 'useful'})
    expect(splitMoodTag('.смешное ахаха')).toMatchObject({text: 'ахаха', moodId: 'funny'})
  })

  it('splitMoodLines режет один вариант с несколькими настроениями', () => {
    expect(splitMoodLines('[полезное] раз\nпродолжение\n[смешное] два')).toEqual([
      '[полезное] раз\nпродолжение',
      '[смешное] два',
    ])
    expect(splitMoodLines('без тегов')).toEqual(['без тегов'])
    expect(splitMoodLines('')).toEqual([])
  })

  it('buildMoodInstruction перечисляет ровно N тегов', () => {
    expect(buildMoodInstruction(2)).toContain('полезное, смешное.')
    expect(buildMoodInstruction(2)).not.toContain('тёплое')
  })

  it('добавляет контекст ответа перед черновиком', () => {
    const prompt = buildPrompt({
      draftBefore: 'точь',
      replyTo: 'Оно слишком ублюдочное',
      messages: [message()],
      maxChars: 4000,
      variants: 1,
    })

    const user = prompt.messages[1].content as string
    expect(user).toContain('Ответ на: Оно слишком ублюдочное')
    expect(user.endsWith('Черновик: точь')).toBe(true)
    expect(prompt.replyChars).toBe('Оно слишком ублюдочное'.length)
  })

  it('для пустого поля просит хотя бы один вариант', () => {
    const prompt = buildPrompt({
      draftBefore: '',
      messages: [message()],
      maxChars: 4000,
      variants: 3,
    })

    expect(prompt.messages[0].content as string).toContain('хотя бы один вариант')
    expect(prompt.messages[1].content as string).toContain('Поле пустое')
  })

  it('не просит готовый ответ, если после каретки есть текст', () => {
    const prompt = buildPrompt({
      draftBefore: '',
      draftAfter: 'как дела',
      messages: [message()],
      maxChars: 4000,
      variants: 3,
    })

    const user = prompt.messages[1].content as string
    expect(user.endsWith('Черновик (▌ - каретка): ▌как дела')).toBe(true)
    expect(user).not.toContain('Поле пустое')
  })

  it('кладёт черновик в конец, остаток после каретки - за маркером каретки', () => {
    const prompt = buildPrompt({
      draftBefore: 'начало',
      draftAfter: 'хвост',
      messages: [message({text: 'контекст'})],
      title: 'Аня',
      maxChars: 4000,
      variants: 3,
    })

    const user = prompt.messages[1].content as string
    expect(user).toContain('Чат: Аня')
    expect(user).toContain('Аня: контекст')
    expect(user.endsWith('Черновик (▌ - каретка): начало▌хвост')).toBe(true)

    const system = prompt.messages[0].content as string
    expect(system).toContain('1-3 вариантов')
  })

  it('ставит image-части после истории, но до черновика', () => {
    const prompt = buildPrompt({
      draftBefore: 'да',
      messages: [],
      maxChars: 4000,
      variants: 1,
      imageDataUrls: ['data:image/jpeg;base64,AAA'],
    })

    const content = prompt.messages[1].content
    expect(Array.isArray(content)).toBe(true)
    if (Array.isArray(content)) {
      expect(content[0]).toMatchObject({type: 'text', text: expect.stringMatching(/Фото из чата:$/)})
      expect(content[1]).toEqual({type: 'image_url', image_url: {url: 'data:image/jpeg;base64,AAA'}})
      expect(content[2]).toEqual({type: 'text', text: expect.stringMatching(/Черновик: да$/)})
    }
  })

    it('укладывается в бюджет: часть истории отбрасывается', () => {
    const messages = Array.from({length: 100}, (_, index) =>
      message({id: `id${index}`, text: 'x'.repeat(80)}))
    const prompt = buildPrompt({
      draftBefore: 'черновик',
      messages,
      maxChars: 1000,
      variants: 1,
    })

    expect(prompt.usedMessages).toBeLessThan(100)
    expect(prompt.droppedMessages).toBeGreaterThan(0)
    expect(prompt.messages[1].content.toString().length).toBeLessThanOrEqual(1000)
    expect(estimatePromptTokens(prompt)).toBeGreaterThan(0)
  })
})

describe('prompt: стабильный префикс для prompt-cache', () => {
  const history = Array.from({length: 60}, (_, index) =>
    message({id: `id${index}`, text: `сообщение ${index} `.repeat(6)}))

  function historyPart(draft: string): string {
    const prompt = buildPrompt({draftBefore: draft, messages: history, maxChars: 4000, variants: 3})
    return (prompt.messages[1].content as string).split('\n\nЧерновик:')[0]
  }

  it('бюджет истории не зависит от длины черновика', () => {
    expect(historyPart('короткий')).toBe(historyPart('короткий '.repeat(30)))
  })

  it('длинный черновик по-прежнему учитывается целиком', () => {
    const prompt = buildPrompt({
      draftBefore: 'а'.repeat(1200),
      messages: history,
      maxChars: 4000,
      variants: 1,
    })

    const total = (prompt.messages[0].content as string).length + (prompt.messages[1].content as string).length
    expect(total).toBeLessThanOrEqual(4000)
  })

  it('footerReserve: половина свободного места на маленьком бюджете', () => {
    // 1000 - 850 = 150 свободных -> не больше 75
    expect(footerReserve(1000, 850)).toBe(75)
  })

  it('footerReserve: десятая часть в середине и потолок 2000', () => {
    expect(footerReserve(4000)).toBe(400)
    expect(footerReserve(10000)).toBe(1000)
    expect(footerReserve(64000)).toBe(2000)
  })
})

describe('prompt: кто пользователь', () => {
  const base = {draftBefore: 'привет', messages: [message()], maxChars: 4000, variants: 1}

  it('легенда с именем и id отличает пользователя от собеседников', () => {
    const user = buildPrompt({...base, ownerName: 'Иван Менделеев', ownerId: 171882202})
      .messages[1].content as string

    expect(user).toContain('«Я» - сообщения пользователя Иван Менделеев (id 171882202)')
    expect(user).toContain('остальные авторы - собеседники, даже если имя совпадает')
  })

  it('без данных - легенда без имени и id', () => {
    const user = buildPrompt(base).messages[1].content as string

    expect(user).toContain('«Я» - сообщения пользователя; остальные авторы - собеседники')
  })

  it('легенда в стабильном префиксе и не зависит от черновика', () => {
    const prefix = (draftBefore: string) => (buildPrompt({...base, draftBefore, ownerName: 'Иван', ownerId: 7})
      .messages[1].content as string).split('\n\nЧерновик:')[0]

    expect(prefix('а')).toBe(prefix('а'.repeat(200)))
  })
})

describe('prompt: стикер в том же ответе', () => {
  it('кандидаты с номерами идут в хвост, поле sticker - при включённом подборе', () => {
    expect(buildSystemPrompt(3)).not.toContain('sticker')
    expect(buildSystemPrompt(3, true)).toContain('"sticker"')

    const prompt = buildPrompt({draftBefore: '', messages: [], maxChars: 20000, variants: 3, stickerSuggestions: true, stickerCaptions: ['ору', 'ну и кринж']})
    expect(prompt.messages[0].content).toContain('"sticker"')
    const user = prompt.messages[1].content as string
    expect(user).toContain('1: ору\n2: ну и кринж')
    expect(user.indexOf('2: ну и кринж')).toBeLessThan(user.indexOf('Черновик:'))

    expect(JSON.stringify(buildResponseFormat(3, true))).toContain('"sticker"')
    expect(JSON.stringify(buildResponseFormat(3))).not.toContain('sticker')
  })

  it('без кандидатов поле sticker просит ключевые слова, а не номер', () => {
    const prompt = buildPrompt({draftBefore: 'привет', messages: [], maxChars: 4000, variants: 1, stickerSuggestions: true})

    expect(prompt.messages[0].content).toContain('"sticker"')
    expect(prompt.messages[0].content).toContain('2-4 ключевых слова')
    expect(prompt.messages[1].content as string).not.toContain('Фото-стикеры (номер: подпись)')
  })
})

describe('prompt: список стикеров и его бюджет', () => {
  const longCaptions = Array.from({length: 40}, (_, index) => `подпись стикера ${index} `.repeat(3))

  function captionsInPrompt(captions: string[]): number {
    const prompt = buildPrompt({
      draftBefore: 'привет',
      messages: [],
      maxChars: 12000,
      variants: 3,
      stickerSuggestions: true,
      stickerCaptions: captions,
    })
    const text = prompt.messages[1].content as string
    return (text.match(/^\d+: /gm) ?? []).length
  }

  it('длинный список обрезается по бюджету, короткий входит целиком', () => {
    expect(captionsInPrompt(['а', 'б', 'в'])).toBe(3)
    expect(captionsInPrompt(longCaptions)).toBeLessThan(longCaptions.length)
  })

  it('бюджет списка не зависит от черновика и учитывает шапку', () => {
    const input = {maxChars: 12000, variants: 3, title: 'Чат', ownerName: 'Иван', ownerId: 1, sticker: true}
    // с легендой владельца шапка длиннее - под список остаётся меньше
    expect(stickerListBudget(input)).toBeLessThan(stickerListBudget({...input, ownerName: undefined, ownerId: undefined}))
  })

  it('история получает свой минимум даже при огромном списке стикеров', () => {
    const captions = Array.from({length: 500}, (_, index) => `подпись ${index} `.repeat(5))
    const messages = Array.from({length: 300}, (_, index) => message({id: `id${index}`, text: 'х'.repeat(80)}))
    const prompt = buildPrompt({
      draftBefore: 'привет',
      messages,
      maxChars: 20000,
      variants: 3,
      stickerSuggestions: true,
      stickerCaptions: captions,
    })

    const user = prompt.messages[1].content as string
    const history = user.slice(user.indexOf('История (старые → новые):'), user.indexOf('\n\nФото-стикеры'))
    expect(history.length).toBeGreaterThan(7800)
  })

  it('длина списка в composer-обрезке совпадает с числом подписей в промпте', () => {
    const budget = stickerListBudget({maxChars: 12000, variants: 3, sticker: true})
    const shown = truncateStickerCaptions(longCaptions, budget)

    expect(captionsInPrompt(longCaptions)).toBe(shown.length)
  })
})
