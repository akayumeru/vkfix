import {describe, it, expect, vi, afterEach} from 'vitest'
import {changedConfigValues, configFieldsMeta, configSections, getConfigValue, normalizeFieldValue, setConfigValue} from './configData'
import {GlobalConfig} from '../../GlobalConfig'
import {LOCAL_UPSCALE_MODES} from '../upscaleApi'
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

  it('состав секций: Мессенджер - фото-стикеры, Нейросеть - подсказки и их опции', () => {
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
      'messenger.tab-autocomplete.text-variants',
      'messenger.tab-autocomplete.image-suggestions',
      'messenger.tab-autocomplete.max-image-suggestions',
      'messenger.tab-autocomplete.api-url',
      'messenger.tab-autocomplete.api-key',
      'messenger.tab-autocomplete.model',
      'messenger.tab-autocomplete.variants',
      'messenger.tab-autocomplete.history-messages',
      'messenger.tab-autocomplete.max-context-chars',
      'messenger.tab-autocomplete.max-suggestion-tokens',
      'messenger.tab-autocomplete.send-images',
      'messenger.tab-autocomplete.max-images',
      'messenger.tab-autocomplete.auto-panel',
      'messenger.tab-autocomplete.request-extra',
    ])
  })

  it('группы секций точно разбивают fieldKeys без дублей, апскейл - группа внутри просмотрщика фото', () => {
    for (const section of configSections) {
      if (!section.groups) {
        continue
      }
      const grouped = section.groups.flatMap(group => group.fieldKeys)
      expect(new Set(grouped).size, section.id).toBe(grouped.length)
      expect(new Set(grouped), section.id).toEqual(new Set(section.fieldKeys))
    }

    expect(configSections.find(section => section.id === 'local-upscale')).toBeUndefined()
    const photoViewer = configSections.find(section => section.id === 'photo-viewer')
    const upscaleGroup = photoViewer?.groups?.find(group => group.id === 'local-upscale')
    expect(upscaleGroup?.title).toBe('Локальный апскейл (GMagpie)')
    expect(upscaleGroup?.fieldKeys).toEqual(['localUpscaleEnabled', 'localUpscaleMode', 'localUpscaleResolution', 'localUpscaleAddress'])
  })

  it('опции режима апскейла и allowlist совпадают множествами в обе стороны', () => {
    const optionValues = (configFieldsMeta['localUpscaleMode'].options ?? []).map(option => option.value).filter(value => value !== '')
    const allowlist = LOCAL_UPSCALE_MODES.filter(value => value !== '')
    expect(new Set(optionValues)).toEqual(new Set(allowlist))
  })

  it('у каждого поля есть метаданные, лишних метаданных нет', () => {
    const sectionKeys = new Set(configSections.flatMap(section => section.fieldKeys))

    for (const key of sectionKeys) {
      expect(configFieldsMeta[key], key).toBeDefined()
    }

    expect(Object.keys(configFieldsMeta).sort()).toEqual([...sectionKeys].sort())
  })

  it('нормализует значение по типу поля', () => {
    const model = configFieldsMeta['messenger.tab-autocomplete.model']
    // boolean из старого хранилища не должен отображаться как "true"
    expect(normalizeFieldValue(model, true)).toBe('qwen4-35b-a3b-gsq-rco-iq3_s')
    expect(normalizeFieldValue(model, null as unknown as string)).toBe('qwen4-35b-a3b-gsq-rco-iq3_s')
    expect(normalizeFieldValue(model, 'custom-model')).toBe('custom-model')

    const toggle = configFieldsMeta['messenger.tab-autocomplete']
    expect(normalizeFieldValue(toggle, false)).toBe(false)
    expect(normalizeFieldValue(toggle, 'true')).toBe(true)

    const mode = configFieldsMeta['localUpscaleMode']
    expect(normalizeFieldValue(mode, 'acnet')).toBe('acnet')
    expect(normalizeFieldValue(mode, '')).toBe('')
    expect(normalizeFieldValue(mode, 'original')).toBe('')
    expect(normalizeFieldValue(mode, true)).toBe('')

    const resolution = configFieldsMeta['localUpscaleResolution']
    expect(normalizeFieldValue(resolution, '4k')).toBe('4k')
    expect(normalizeFieldValue(resolution, '')).toBe('')
    expect(normalizeFieldValue(resolution, '1080p')).toBe('')
    expect(normalizeFieldValue(resolution, true)).toBe('')
  })

  it('нормализует значение и при записи в хранилище', () => {
    const set = vi.spyOn(GlobalConfig.Config, 'set').mockImplementation(() => undefined)

    setConfigValue('messenger.tab-autocomplete.model', true)
    expect(set).toHaveBeenCalledWith('messenger.tab-autocomplete.model', 'qwen4-35b-a3b-gsq-rco-iq3_s')

    setConfigValue('messenger.tab-autocomplete', 'true')
    expect(set).toHaveBeenCalledWith('messenger.tab-autocomplete', true)

    set.mockRestore()
  })
})

describe('configData: дефолт не подставляется как значение', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('у модели несохранённый текст пуст, остальные поля показывают дефолт', () => {
    vi.spyOn(GlobalConfig.Config, 'peek').mockReturnValue(undefined)

    expect(getConfigValue('messenger.tab-autocomplete.model')).toBe('')
    // прочие текстовые поля работают как раньше - дефолт виден значением
    expect(getConfigValue('messenger.tab-autocomplete.api-url')).toBe('http://127.0.0.1:47831/v1')
    // включённая по умолчанию галочка по-прежнему выглядит включённой
    expect(getConfigValue('pvPhotoSwitchWheel')).toBe(true)
  })

  it('сохранённое пустое значение остаётся пустым', () => {
    vi.spyOn(GlobalConfig.Config, 'peek').mockReturnValue('')

    expect(getConfigValue('messenger.tab-autocomplete.model')).toBe('')
  })

  it('boolean в текстовом поле превращается в строку дефолта', () => {
    vi.spyOn(GlobalConfig.Config, 'peek').mockReturnValue(true)

    expect(getConfigValue('messenger.tab-autocomplete.model')).toBe('qwen4-35b-a3b-gsq-rco-iq3_s')
  })
})

describe('configData: changedConfigValues', () => {
  const initial = {a: 'x', b: true, c: ''}

  it('без изменений ничего не пишется', () => {
    expect(changedConfigValues(initial, {...initial})).toEqual([])
  })

  it('изменённый текст, галочка и сброс к дефолту считаются изменением', () => {
    expect(changedConfigValues(initial, {a: 'y', b: false, c: 'z'}))
      .toEqual([['a', 'y'], ['b', false], ['c', 'z']])
  })

  it('возврат к исходному значению не пишется', () => {
    expect(changedConfigValues(initial, {a: 'y', b: true, c: ''}))
      .toEqual([['a', 'y']])
  })
})
