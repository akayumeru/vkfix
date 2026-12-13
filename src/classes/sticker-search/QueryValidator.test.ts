import {describe, it, expect} from 'vitest'
import {QueryValidator} from './QueryValidator'
import {DEFAULT_SEARCH_CONFIG} from './config'

const validator = new QueryValidator(DEFAULT_SEARCH_CONFIG.validation)

describe('QueryValidator: длина запроса не ограничена', () => {
  it('длинное сообщение проходит: значимые слова отберёт движок', () => {
    const long = 'боюсь восьмерку включать вдруг кипеть будет сильн ь на самом деле надо было проверить раньше'
    expect(long.length).toBeGreaterThan(50)
    expect(validator.validate(long)).toEqual({isValid: true})
  })
})

describe('QueryValidator: прежние отказы', () => {
  it('пустой, команда, ссылка, цифры и однобуквенный запрос отклоняются', () => {
    expect(validator.validate('')?.isValid).toBe(false)
    expect(validator.validate('/start')?.isValid).toBe(false)
    expect(validator.validate('смотри https: пример')?.isValid).toBe(false)
    expect(validator.validate('12345')?.isValid).toBe(false)
    expect(validator.validate('а')?.isValid).toBe(false)
  })

  it('обычный текст и эмодзи проходят', () => {
    expect(validator.validate('привет как дела')).toEqual({isValid: true})
    expect(validator.validate('😀')).toEqual({isValid: true})
  })
})
