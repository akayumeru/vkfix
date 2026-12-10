import {describe, it, expect} from 'vitest'
import {clampInt, computeCharBudget, parseRequestExtra, readAutocompleteSettings} from './settings'

describe('settings: clampInt', () => {
  it('парсит и зажимает в диапазон', () => {
    expect(clampInt('42', 3, 1, 100)).toBe(42)
    expect(clampInt('999', 3, 1, 100)).toBe(100)
    expect(clampInt('-5', 3, 1, 100)).toBe(1)
    expect(clampInt('3.9', 3, 1, 100)).toBe(3)
    expect(clampInt('abc', 7, 1, 100)).toBe(7)
    expect(clampInt(undefined, 7, 1, 100)).toBe(7)
  })
})

describe('settings: parseRequestExtra', () => {
  it('разбирает объект и отбрасывает мусор', () => {
    expect(parseRequestExtra('{"a":1}')).toEqual({a: 1})
    expect(parseRequestExtra('не json')).toEqual({})
    expect(parseRequestExtra('[1,2]')).toEqual({})
    expect(parseRequestExtra('')).toEqual({})
    expect(parseRequestExtra(undefined)).toEqual({})
  })
})

describe('settings: computeCharBudget', () => {
  it('клампится по окну модели и по жёсткому потолку', () => {
    expect(computeCharBudget(64000, 262144)).toBe(64000)
    expect(computeCharBudget(1000000, 262144)).toBe(524288)
    expect(computeCharBudget(64000, undefined)).toBe(64000)
    expect(computeCharBudget(300000, undefined)).toBe(200000)
    expect(computeCharBudget(64000, 10000)).toBe(20000)
  })
})

describe('settings: дефолты', () => {
  it('при пустом хранилище все значения по умолчанию', () => {
    const settings = readAutocompleteSettings()

    expect(settings).toMatchObject({
      enabled: false,
      apiUrl: 'http://127.0.0.1:47831/v1',
      apiKey: '',
      model: 'qwen4-35b-a3b-gsq-rco-iq3_s',
      variants: 3,
      historyMessages: 200,
      maxContextChars: 64000,
      maxSuggestionTokens: 160,
      sendImages: false,
      maxImages: 2,
    })
    expect(settings.requestExtra).toEqual({chat_template_kwargs: {enable_thinking: false}})
  })
})
