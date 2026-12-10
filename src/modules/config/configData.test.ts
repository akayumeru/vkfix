import {describe, it, expect} from 'vitest'
import {configFieldsMeta, configSections} from './configData'
import {Icon28MagicWandOutline} from 'vue-vkontakte-icons'

describe('configData', () => {
  it('каждый ключ ровно в одной секции', () => {
    const seen = new Map<string, string>()

    for (const section of configSections) {
      for (const key of section.fieldKeys) {
        expect(seen.has(key), `${key} дублируется в ${section.id} и ${seen.get(key)}`).toBe(false)
        seen.set(key, section.id)
      }
    }
  })

  it('состав секций: Мессенджер - фото-стикеры, Нейросеть - автодополнение', () => {
    const messenger = configSections.find(section => section.id === 'messenger')
    const neural = configSections.find(section => section.id === 'neural')

    expect(messenger?.fieldKeys).toEqual([
      'messenger.photo-stickers',
      'messenger.photo-stickers.albums',
    ])
    expect(neural?.id).toBe('neural')
    expect(neural?.icon).toBe(Icon28MagicWandOutline)
    expect(neural?.fieldKeys).toEqual([
      'messenger.tab-autocomplete',
      'messenger.tab-autocomplete.api-url',
      'messenger.tab-autocomplete.api-key',
      'messenger.tab-autocomplete.model',
      'messenger.tab-autocomplete.variants',
      'messenger.tab-autocomplete.history-messages',
      'messenger.tab-autocomplete.max-context-chars',
      'messenger.tab-autocomplete.max-suggestion-tokens',
      'messenger.tab-autocomplete.send-images',
      'messenger.tab-autocomplete.max-images',
      'messenger.tab-autocomplete.request-extra',
    ])
  })

  it('у каждого поля есть метаданные, лишних метаданных нет', () => {
    const sectionKeys = new Set(configSections.flatMap(section => section.fieldKeys))

    for (const key of sectionKeys) {
      expect(configFieldsMeta[key], key).toBeDefined()
    }

    expect(Object.keys(configFieldsMeta).sort()).toEqual([...sectionKeys].sort())
  })
})
