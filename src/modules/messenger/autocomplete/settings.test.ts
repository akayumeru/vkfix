import {afterEach, describe, it, expect, vi} from 'vitest'
import {GlobalConfig} from '../../../GlobalConfig'
import {clampInt, computeCharBudget, parseRequestExtra, readAutocompleteSettings} from './settings'

afterEach(() => {
  vi.restoreAllMocks()
})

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
      textVariants: true,
      apiUrl: 'http://127.0.0.1:47831/v1',
      apiKey: '',
      model: 'qwen4-35b-a3b-gsq-rco-iq3_s',
      variants: 3,
      historyMessages: 200,
      maxContextChars: 64000,
      maxSuggestionTokens: 160,
      sendImages: false,
      maxImages: 2,
      imageSuggestions: false,
      maxImageSuggestions: 2,
      autoPanel: false,
    })
    expect(settings.requestExtra).toEqual({chat_template_kwargs: {enable_thinking: false}})
  })
})

describe('settings: нормализация значений из хранилища', () => {
  it('пустая строка обязательного текста заменяется дефолтом, модель и ключ могут быть пустыми', () => {
    vi.spyOn(GlobalConfig.Config, 'get').mockReturnValue('')

    const settings = readAutocompleteSettings()

    // Пустая модель - валидное значение: запрос подставит первую доступную
    expect(settings.model).toBe('')
    expect(settings.apiUrl).toBe('http://127.0.0.1:47831/v1')
    expect(settings.apiKey).toBe('')
    expect(settings.requestExtra).toEqual({chat_template_kwargs: {enable_thinking: false}})
  })

  it('boolean в текстовом ключе не превращается в "true"', () => {
    vi.spyOn(GlobalConfig.Config, 'get').mockReturnValue(true)

    const settings = readAutocompleteSettings()

    expect(settings.model).toBe('qwen4-35b-a3b-gsq-rco-iq3_s')
    expect(settings.enabled).toBe(true)
  })

  it('строка "true" включает checkbox', () => {
    vi.spyOn(GlobalConfig.Config, 'get').mockReturnValue('true')

    const settings = readAutocompleteSettings()

    expect(settings.enabled).toBe(true)
    expect(settings.sendImages).toBe(true)
    expect(settings.autoPanel).toBe(true)
  })
})
