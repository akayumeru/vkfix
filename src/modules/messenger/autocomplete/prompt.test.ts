import {describe, it, expect} from 'vitest'
import {buildPrompt, buildSystemPrompt, estimatePromptTokens, formatChatMessage, trimHistory} from './prompt'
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
  it('в system есть правило для каретки в начале непустого текста', () => {
    expect(buildSystemPrompt(3)).toContain('после каретки есть текст')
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
    expect(user).toContain('После каретки: как дела')
    expect(user).not.toContain('Поле пустое')
  })

  it('кладёт черновик в конец, остаток после каретки - отдельной строкой', () => {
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
    expect(user).toContain('После каретки: хвост')
    expect(user.endsWith('Черновик: начало')).toBe(true)

    const system = prompt.messages[0].content as string
    expect(system).toContain('1-3 вариантов')
  })

  it('добавляет image-части после текста', () => {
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
      expect(content[0].type).toBe('text')
      expect(content[1]).toEqual({type: 'text', text: 'Фото из чата:'})
      expect(content[2]).toEqual({type: 'image_url', image_url: {url: 'data:image/jpeg;base64,AAA'}})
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
