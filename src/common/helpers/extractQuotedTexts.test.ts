import { describe, it, expect } from 'vitest'
import { extractQuotedTexts } from './extractQuotedTexts'

describe('extractQuotedTexts', () => {
  it('разбирает одну подпись в кавычках', () => {
    expect(extractQuotedTexts('"привет"')).toEqual(['привет'])
  })

  it('разбирает несколько подписей через запятую', () => {
    expect(extractQuotedTexts('"привет", "как дела"')).toEqual(['привет', 'как дела'])
  })

  it('возвращает undefined для текста без кавычек', () => {
    expect(extractQuotedTexts('привет')).toBeUndefined()
  })

  it('возвращает undefined для пустого текста', () => {
    expect(extractQuotedTexts('')).toBeUndefined()
  })

  it('отбрасывает нестроковые элементы массива', () => {
    // photo.text может содержать числа или null - потребитель не должен падать на них
    expect(extractQuotedTexts('"a", 1, "b"')).toEqual(['a', 'b'])
    expect(extractQuotedTexts('"a", null, "b"')).toEqual(['a', 'b'])
  })

  it('восстанавливает экранированные кавычки', () => {
    expect(extractQuotedTexts('"он сказал \\"да\\""')).toEqual(['он сказал "да"'])
  })

  it('на битом JSON не теряет текст целиком: запасной путь по запятым', () => {
    // \x - невалидный JSON-escape, поэтому срабатывает запасной разбор по ", "
    expect(extractQuotedTexts('"a", "b\\x", "c"')).toEqual(['a', 'b\\x', 'c'])
  })
})
