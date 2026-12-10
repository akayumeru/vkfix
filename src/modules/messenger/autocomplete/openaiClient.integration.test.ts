import {describe, it, expect} from 'vitest'
import {requestVariants} from './openaiClient'

const apiUrl = process.env.VKFIX_OPENAI_URL
const apiKey = process.env.VKFIX_OPENAI_KEY
const model = process.env.VKFIX_OPENAI_MODEL
const enabled = Boolean(apiUrl && apiKey && model)

/**
 * Живой прогон против OpenAI-совместимого сервера.
 * Запускается только с VKFIX_OPENAI_URL/KEY/MODEL в окружении - в обычном npm test skip.
 */
describe.skipIf(!enabled)('openaiClient: живой сервер', () => {
  const settings = {
    apiUrl: apiUrl!,
    apiKey: apiKey!,
    model: model!,
    maxSuggestionTokens: 128,
    requestExtra: {chat_template_kwargs: {enable_thinking: false}},
  }

  it('получает варианты обычным запросом', async () => {
    const variants = await requestVariants({
      settings,
      messages: [
        {role: 'system', content: 'Верни JSON-массив из одного короткого продолжения фразы. Только JSON.'},
        {role: 'user', content: 'Черновик: Привет, как'},
      ],
      signal: new AbortController().signal,
    })

    expect(Array.isArray(variants)).toBe(true)
  }, 60000)

  it('принимает image-часть', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

    const variants = await requestVariants({
      settings,
      messages: [{
        role: 'user',
        content: [
          {type: 'text', text: 'Ответь JSON-массивом из одного короткого слова. Только JSON.'},
          {type: 'image_url', image_url: {url: png}},
        ],
      }],
      signal: new AbortController().signal,
    })

    expect(Array.isArray(variants)).toBe(true)
  }, 60000)
})
