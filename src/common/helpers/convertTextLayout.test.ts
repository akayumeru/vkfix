import { describe, it, expect } from 'vitest'
import { switchLayout } from './convertTextLayout'

describe('switchLayout (Ctrl+Q)', () => {
  it('переводит русскую раскладку в английскую', () => {
    expect(switchLayout('привет')).toBe('ghbdtn')
  })

  it('переводит английскую раскладку в русскую', () => {
    expect(switchLayout('ghbdtn')).toBe('привет')
  })

  it('переводит пунктуацию раскладки', () => {
    expect(switchLayout('?')).toBe(',')
    expect(switchLayout('@')).toBe('"')
    expect(switchLayout('$')).toBe(';')
  })

  it('не путает символ, который есть и ключом, и значением таблицы', () => {
    // проверка приоритета: прямая таблица смотрится раньше обратной
    expect(switchLayout(',')).toBe('б')
    expect(switchLayout('.')).toBe('ю')
    expect(switchLayout(';')).toBe('ж')
  })

  it('оставляет символы вне раскладок без изменений', () => {
    expect(switchLayout('123 !')).toBe('123 !')
  })

  it('не меняет заглавные латинские буквы: они вне таблицы', () => {
    expect(switchLayout('Q')).toBe('Q')
  })

  it('переводит строчные буквы, сохраняя остальной текст', () => {
    expect(switchLayout('rjn!')).toBe('кот!')
  })
})
