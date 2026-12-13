import { Component } from 'vue'
import {
  Icon28ServicesOutline,
  Icon20PictureOutline,
  Icon28MessagesOutline,
  Icon20Users3Outline,
  Icon28AdvertisingOutline,
  Icon28MagicWandOutline,
} from 'vue-vkontakte-icons'
import { GlobalConfig, getDefaultValue } from '../../GlobalConfig'

export interface ConfigFieldInfo {
  key: string
  label: string
  type: 'checkbox' | 'text'
  icon: string
  description?: string
  /** Прятать значение под паролем (ключи, токены) */
  secret?: boolean
  /** Дефолт показывать подсказкой, а не значением (поле «Модель»: пусто = первая доступная) */
  defaultAsPlaceholder?: boolean
}

export interface ConfigSectionInfo {
  id: string
  title: string
  icon: Component
  fieldKeys: string[]
}

// Группировка полей по секциям
export const configSections: ConfigSectionInfo[] = [
  {
    id: 'general',
    title: 'Общие настройки',
    icon: Icon28ServicesOutline,
    fieldKeys: ['logging'],
  },
  {
    id: 'photo-viewer',
    title: 'Просмотрщик фото',
    icon: Icon20PictureOutline,
    fieldKeys: [
      'fixImagesZooming',
      'pvExpand',
      'pvExpandRightMonitorDefault',
      'pvExpandLeftMonitorDefault',
      'pvPhotoSwitchWheel',
      'pvPhotoAlbumForSinglePost',
      'pvPhotoAlbumAtPostEnd',
      'pvPhotoMoreActCommunityKeeper',
      'pvPhotoMoreActAlbum',
    ],
  },
  {
    id: 'messenger',
    title: 'Мессенджер',
    icon: Icon28MessagesOutline,
    fieldKeys: [
      'messenger.photo-stickers',
      'messenger.photo-stickers.albums',
    ],
  },
  {
    id: 'neural',
    title: 'Нейросеть',
    icon: Icon28MagicWandOutline,
    fieldKeys: [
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
    ],
  },
  {
    id: 'groups',
    title: 'Сообщества',
    icon: Icon20Users3Outline,
    fieldKeys: ['groupInfoTeleport'],
  },
  {
    id: 'other',
    title: 'Прочее',
    icon: Icon28AdvertisingOutline,
    fieldKeys: ['switchTextLayout', 'clipsAutoUnmute', 'exportCommunityKeeperBtn'],
  },
]

// Метаданные полей
export const configFieldsMeta: Record<string, ConfigFieldInfo> = {
  logging: {
    key: 'logging',
    label: 'Логирование в консоль',
    type: 'checkbox',
    icon: '📝'
  },
  fixImagesZooming: {
    key: 'fixImagesZooming',
    label: 'Исправить зумирование картинок при нестандартном масштабировании в Windows',
    type: 'checkbox',
    icon: '🖼️'
  },

  pvExpand: {
    key: 'pvExpand',
    label: 'Кнопка "Расширить" при просмотре фото',
    type: 'checkbox',
    icon: '🔲',
    description: 'Работает только с исправленным зумированием'
  },
  pvExpandRightMonitorDefault: {
    key: 'pvExpandRightMonitorDefault',
    label: 'Авторасширение на основном (правом) мониторе',
    type: 'checkbox',
    icon: '🖥️'
  },
  pvExpandLeftMonitorDefault: {
    key: 'pvExpandLeftMonitorDefault',
    label: 'Авторасширение на дополнительном (левом) мониторе',
    type: 'checkbox',
    icon: '🖥️'
  },
  pvPhotoSwitchWheel: {
    key: 'pvPhotoSwitchWheel',
    label: 'Переключение фото колёсиком мыши',
    type: 'checkbox',
    icon: '🎡'
  },
  pvPhotoAlbumForSinglePost: {
    key: 'pvPhotoAlbumForSinglePost',
    label: 'Листать весь альбом, если в записи одна фотография',
    type: 'checkbox',
    icon: '📷',
    description: 'Открывает все фотографии альбома вместо одной фотографии из записи'
  },
  pvPhotoAlbumAtPostEnd: {
    key: 'pvPhotoAlbumAtPostEnd',
    label: 'Листать альбом после последней фотографии в записи',
    type: 'checkbox',
    icon: '📚',
    description: 'Когда пролистали все фотографии записи, следующее переключение продолжает альбом сразу после её блока, пропуская просмотренные фото - работает и колесом, и стрелками, и кликами'
  },
  pvPhotoMoreActCommunityKeeper: {
    key: 'pvPhotoMoreActCommunityKeeper',
    label: 'Кнопка "Открыть в Хранителе Групп"',
    type: 'checkbox',
    icon: '👥'
  },
  pvPhotoMoreActAlbum: {
    key: 'pvPhotoMoreActAlbum',
    label: 'Кнопка "Открыть в альбоме"',
    type: 'checkbox',
    icon: '📁'
  },

  exportCommunityKeeperBtn: {
    key: 'exportCommunityKeeperBtn',
    label: 'Кнопка "Создать бэкап из всех сообществ"',
    type: 'checkbox',
    icon: '💾',
    description: 'Возле приложения Хранитель Групп'
  },
  'messenger.photo-stickers': {
    key: 'messenger.photo-stickers',
    label: 'Всплывающие подсказки из фотографий с описанием',
    type: 'checkbox',
    icon: '🎭',
    description: "Дополнительно: в чате по нажатию на Ctrl+Space открывается модальное окно со всеми доступными фотографиями."
  },
  'messenger.photo-stickers.albums': {
    key: 'messenger.photo-stickers.albums',
    label: 'ID альбомов для подсказок (через запятую)',
    type: 'text',
    icon: '🗂️',
    description: 'Сохранённые фотографии: -15. Оставьте пустым для всех альбомов'
  },
  'messenger.tab-autocomplete': {
    key: 'messenger.tab-autocomplete',
    label: 'Подсказки нейросети (OpenAI API)',
    type: 'checkbox',
    icon: '✨',
    description: 'Лента подсказок над полем ввода по истории чата: клик - выбрать, Esc - закрыть, Ctrl+Shift+Space - открыть вручную. Что в ней показывать - опции ниже. По умолчанию выключено'
  },
  'messenger.tab-autocomplete.text-variants': {
    key: 'messenger.tab-autocomplete.text-variants',
    label: 'Текстовые варианты',
    type: 'checkbox',
    icon: '💬',
    description: 'Варианты сообщения карточками и ghost-текстом в поле: Tab - принять. По умолчанию включено'
  },
  'messenger.tab-autocomplete.api-url': {
    key: 'messenger.tab-autocomplete.api-url',
    label: 'API URL (OpenAI-совместимый)',
    type: 'text',
    icon: '🌐',
    description: 'Например, http://127.0.0.1:47831/v1 для локального сервера'
  },
  'messenger.tab-autocomplete.api-key': {
    key: 'messenger.tab-autocomplete.api-key',
    label: 'API-ключ',
    type: 'text',
    icon: '🔑',
    secret: true,
    description: 'Хранится локально в настройках скрипта и не попадает в репозиторий'
  },
  'messenger.tab-autocomplete.model': {
    key: 'messenger.tab-autocomplete.model',
    label: 'Модель',
    type: 'text',
    icon: '🤖',
    defaultAsPlaceholder: true,
    description: 'Id модели из GET /v1/models. Пусто - первая доступная модель сервера'
  },
  'messenger.tab-autocomplete.variants': {
    key: 'messenger.tab-autocomplete.variants',
    label: 'Сколько вариантов предлагать (1-5)',
    type: 'text',
    icon: '🔢'
  },
  'messenger.tab-autocomplete.history-messages': {
    key: 'messenger.tab-autocomplete.history-messages',
    label: 'Сколько сообщений истории загружать (20-1000)',
    type: 'text',
    icon: '🗨️'
  },
  'messenger.tab-autocomplete.max-context-chars': {
    key: 'messenger.tab-autocomplete.max-context-chars',
    label: 'Бюджет контекста, символов (1000-500000)',
    type: 'text',
    icon: '📏',
    description: 'Больше истории - умнее подсказки, но первый запрос в чате дольше (дальше работает кэш промпта)'
  },
  'messenger.tab-autocomplete.max-suggestion-tokens': {
    key: 'messenger.tab-autocomplete.max-suggestion-tokens',
    label: 'Максимум токенов на вариант (16-1024)',
    type: 'text',
    icon: '✂️'
  },
  'messenger.tab-autocomplete.send-images': {
    key: 'messenger.tab-autocomplete.send-images',
    label: 'Отправлять картинки из чата модели',
    type: 'checkbox',
    icon: '🖼️',
    description: 'Дороже по контексту и медленнее: картинки скачиваются, уменьшаются и кодируются. По умолчанию выключено'
  },
  'messenger.tab-autocomplete.max-images': {
    key: 'messenger.tab-autocomplete.max-images',
    label: 'Сколько последних картинок отправлять (0-5)',
    type: 'text',
    icon: '🖼️'
  },
  'messenger.tab-autocomplete.image-suggestions': {
    key: 'messenger.tab-autocomplete.image-suggestions',
    label: 'Фото-стикеры',
    type: 'checkbox',
    icon: '🎯',
    description: 'Модель подбирает фото-стикеры к ответу в том же запросе; они показываются в ленте и попапе. Нужны включённые фото-стикеры. По умолчанию выключено'
  },
  'messenger.tab-autocomplete.max-image-suggestions': {
    key: 'messenger.tab-autocomplete.max-image-suggestions',
    label: 'Сколько фото-стикеров подбирать (0-5)',
    type: 'text',
    icon: '🎯'
  },
  'messenger.tab-autocomplete.auto-panel': {
    key: 'messenger.tab-autocomplete.auto-panel',
    label: 'Открывать панель вариантов автоматически',
    type: 'checkbox',
    icon: '📋',
    description: 'По умолчанию панель открывается только по Ctrl+Shift+Space, а автоматические подсказки показываются ghost-текстом в поле'
  },
  'messenger.tab-autocomplete.request-extra': {
    key: 'messenger.tab-autocomplete.request-extra',
    label: 'Дополнительные поля запроса (JSON)',
    type: 'text',
    icon: '🧩',
    description: 'По умолчанию отключает reasoning у Qwen4: {"chat_template_kwargs":{"enable_thinking":false}}'
  },
  switchTextLayout: {
    key: 'switchTextLayout',
    label: 'Переключение раскладки на Ctrl+Q',
    type: 'checkbox',
    icon: '⌨️',
    description: 'Для введённого или выделенного текста в любом редактируемом месте'
  },
  clipsAutoUnmute: {
    key: 'clipsAutoUnmute',
    label: 'Включать звук при открытии клипов',
    type: 'checkbox',
    icon: '🔊',
    description: 'Только для клипов, открытых на весь экран. Если звук выключен вручную, обратно он не включается'
  },
  groupInfoTeleport: {
    key: 'groupInfoTeleport',
    label: 'Заменить кнопку "Подробная информация" в сообществах',
    type: 'checkbox',
    icon: 'ℹ️'
  }
}

/**
 * Приводит значение настройки к типу поля: text - всегда строка
 * (иначе в поле попадало boolean-значение из старого хранилища и
 * отображалось как "true"), checkbox - boolean.
 */
export function normalizeFieldValue(field: ConfigFieldInfo, value: boolean | string): boolean | string {
  if (field.type === 'checkbox') {
    return value === true || value === 'true'
  }

  return typeof value === 'string' ? value : String(getDefaultValue(field.key, 'text') ?? '')
}

/**
 * Получить значение поля из GM_config
 */
export function getConfigValue(key: string): boolean | string {
  const meta = configFieldsMeta[key]
  const stored = GlobalConfig.Config.peek(key)
  if (stored === undefined && meta?.defaultAsPlaceholder) {
    // Дефолт показываем подсказкой, а не значением
    return ''
  }

  const value = stored ?? GlobalConfig.Config.get(key)
  return meta ? normalizeFieldValue(meta, value) : value
}

/**
 * Поля, которые пользователь реально изменил с момента открытия окна:
 * незатронутые не перезаписываются при сохранении.
 */
export function changedConfigValues(
  initial: Record<string, boolean | string>,
  current: Record<string, boolean | string>,
): Array<[string, boolean | string]> {
  return Object.entries(current).filter(([key, value]) => initial[key] !== value)
}

/**
 * Установить значение поля в GM_config
 */
export function setConfigValue(key: string, value: boolean | string): void {
  const meta = configFieldsMeta[key]
  GlobalConfig.Config.set(key, meta ? normalizeFieldValue(meta, value) : value)
}

/**
 * Получить все поля для секции
 */
export function getSectionFields(sectionId: string): ConfigFieldInfo[] {
  const section = configSections.find(s => s.id === sectionId)
  if (!section) return []
  
  return section.fieldKeys
    .map(key => configFieldsMeta[key])
    .filter(Boolean)
}
