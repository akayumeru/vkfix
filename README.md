# VK Fix

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE.md)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-blue.svg)](https://www.typescriptlang.org/)
[![Vue.js](https://img.shields.io/badge/Vue.js-3.5-42b883.svg)](https://vuejs.org/)
[![Vite](https://img.shields.io/badge/Vite-7-purple.svg)](https://vite.dev/)
[![Tests](https://img.shields.io/badge/tests-Vitest-yellow.svg)](https://vitest.dev/)
[![Latest release](https://img.shields.io/github/v/release/akayumeru/vkfix)](https://github.com/akayumeru/vkfix/releases)

> **VKFix** - userscript для улучшения интерфейса ВКонтакте. Современная альтернатива VK Opt с гибкой настройкой
> каждого модуля.

## Оглавление

- [Возможности](#возможности)
- [Установка](#установка)
- [Разработка](#разработка)
- [Тестирование](#тестирование)
- [Архитектура](#архитектура)
- [Документация](#документация)
- [Вклад в проект](#вклад-в-проект)
- [Лицензия](#лицензия)

---

## Возможности

Все функции включаются и выключаются в окне настроек скрипта; часть из них по умолчанию отключена.

### Просмотрщик фотографий

| Функция | Описание |
| --- | --- |
| **Расширение фото** | Кнопка «Расширить/Сузить» для просмотра фото в полном размере внутри просмотрщика. Поддержка авторасширения на основном или дополнительном мониторе |
| **Переключение колёсиком** | Навигация между фотографиями прокруткой колёсика мыши |
| **Фикс зумирования** | Корректное отображение изображений при нестандартном масштабировании Windows (DPI > 100%) |
| **Листание альбома для одиночных фото** | Если в записи одна фотография, просмотрщик открывает весь альбом, а не одно фото |
| **Продолжение альбома после записи** | После последней фотографии записи следующее переключение продолжает альбом сразу после её блока, пропуская просмотренные фото. Работает колесом, стрелками и кликами |
| **Открыть в Хранителе Групп** | Дополнительный пункт в меню просмотрщика для открытия фото в приложении «Хранитель Групп» |
| **Открыть в альбоме** | Быстрый переход к фотографии в родном альбоме из просмотрщика |

### Мессенджер

| Функция | Описание |
| --- | --- |
| **Фото-стикеры (умные подсказки)** | Всплывающие подсказки с фотографиями при вводе текста. Поиск по описанию к фото с поддержкой семантического анализа, нечёткого поиска (fuzzy matching), синонимов и основ слов |
| **Подсказки нейросети** | Лента карточек над полем по истории чата через OpenAI-совместимый API; опции - текстовые варианты и фото-стикеры: клик - выбрать, Tab - принять ghost, Ctrl+Shift+Space - открыть вручную, Esc - закрыть. По умолчанию выключено |
| **Галерея всех фото (Ctrl+Space)** | Модальное окно со всеми доступными фото-стикерами, поиском по описанию и панелью быстрой фильтрации по эмодзи |
| **Кэширование фотографий** | IndexedDB для локального кэширования альбомов, что ускоряет загрузку подсказок |
| **Настраиваемые альбомы** | ID конкретных альбомов для подсказок (поддержка системных альбомов, например сохранённых фотографий). Пустое значение - все альбомы |

### Сообщества

| Функция | Описание |
| --- | --- |
| **Телепортация информации о группе** | Содержимое модального окна «Подробная информация» подгружается прямо на страницу сообщества |

### Прочее

| Функция | Описание |
| --- | --- |
| **Переключение раскладки (Ctrl+Q)** | Автоматическое переключение раскладки клавиатуры для введённого или выделенного текста в любом редактируемом поле |
| **Автовключение звука клипов** | Включает звук при открытии клипа на весь экран, если пользователь не выключил его вручную |
| **Экспорт бэкапа сообществ** | Кнопка «Создать бэкап из всех сообществ» в приложении «Хранитель Групп» для экспорта списка сообществ в JSON |
| **Логирование** | Подробный лог работы скрипта в консоли браузера для отладки |

---

## Установка

### Требования

- Браузер на базе Chromium (Chrome, Яндекс.Браузер, Edge и т.д.) или Firefox
- Менеджер userscript-ов: [Tampermonkey](https://www.tampermonkey.net/) или
  [Violentmonkey](https://violentmonkey.github.io/)

### Установка из релиза

1. Установите Tampermonkey/Violentmonkey в ваш браузер
2. Скачайте файл `vkfix.user.js` из последнего [релиза](https://github.com/akayumeru/vkfix/releases)
3. Откройте файл - менеджер userscript предложит установить его
4. Нажмите «Установить»

---

## Разработка

### Стек технологий

- **TypeScript 5.6** - типизированный JavaScript
- **Vue 3.5** - реактивные компоненты интерфейса (настройки, стикеры)
- **VueUse** - коллекция Vue-композиционных функций
- **Naive UI** - UI-компоненты для окна настроек
- **Vite 7** - сборка проекта
- **Vitest** - фреймворк для тестирования
- **es-toolkit** - утилиты для работы с данными (debounce и др.)
- **vue-vkontakte-icons** - иконки VK UI

### Быстрый старт

```bash
# Установка зависимостей
npm install

# Сборка в режиме разработки (с автопересборкой при изменениях)
npm start

# Production-сборка
npm run build
```

Собранный файл `vkfix.user.js` появится в папке `dist/`.

### Настройка Tampermonkey для разработки

1. Создайте новый скрипт в Tampermonkey
2. Вставьте заготовку:

```js
// ==UserScript==
// @name        VK Fix (dev)
// @description Скрипт для улучшения интерфейса ВКонтакте
// @author      Ivan Petrov (LazyTechwork)
// @license     MIT
// @version     0.0.0
// @match       https://vk.com/*
// @match       https://vk.ru/*
// @match       https://cargo.tau.vk.ru/*
// @require     file://<ПУТЬ_ДО_ПРОЕКТА>/dist/vkfix.user.js
// @grant       GM_getValue
// @grant       GM_setValue
// @grant       GM_addStyle
// @grant       unsafeWindow
// ==/UserScript==
```

3. Замените `<ПУТЬ_ДО_ПРОЕКТА>` на абсолютный путь к папке проекта (например, `C:/projects/vkfix`)
4. Разрешите Tampermonkey доступ к локальным файлам в настройках расширения браузера
5. Запустите `npm start` для автоматической пересборки `dist/vkfix.user.js`

### Доступные команды

| Команда | Описание |
| --- | --- |
| `npm run build` | Production-сборка |
| `npm start` | Разработка с автопересборкой (watch-режим) |
| `npm run dev` | Запуск Vite dev server |
| `npm run type-check` | Проверка типов TypeScript и Vue-компонентов |
| `npm test` | Однократный запуск тестов |
| `npm run test:watch` | Тесты в режиме watch |
| `npm run test:ui` | Тесты с UI |
| `npm run test:coverage` | Тесты с отчётом покрытия |

---

## Тестирование

Проект использует **Vitest**. Тесты лежат рядом с модулями в файлах `*.test.ts`:

- **Поиск стикеров** - `AdvancedStickerFilter.test.ts`, `AdvancedStickerFilter.negative.test.ts`,
  `AdvancedStickerFilter.emoji.test.ts`, `StickerSearch.regression.test.ts`, `SemanticSearch.test.ts`,
  `SemanticMap.test.ts`, `FuzzyMatcher.test.ts`, `Stemmer.test.ts`, `EmojiSearch.test.ts`
- **Автодополнение сообщений** - `composerAutocomplete.test.ts`, `chatHistory.test.ts`,
  `chatImages.test.ts`, `prompt.test.ts`, `openaiClient.test.ts`, `settings.test.ts`,
  `suggestionUi.test.ts`
- **Утилиты и модули** - `switchKeyboardLayout.test.ts`, `convertTextLayout.test.ts`,
  `extractQuotedTexts.test.ts`, `clipsAutoUnmute.test.ts`, `photoStickerEmoji.test.ts`,
  `ApiInteractor.test.ts`

`npm test` прогоняет весь набор один раз, `npm run test:watch` - в режиме наблюдения,
`npm run test:coverage` - с отчётом покрытия.

---

## Архитектура

### Структура проекта

```
src/
├── classes/                     # Базовые классы и утилиты
│   ├── sticker-search/          # Движок поиска фото-стикеров
│   │   ├── config.ts            # Конфигурация поиска и стоп-слова
│   │   ├── EmojiChars.ts        # Разбор эмодзи
│   │   ├── FuzzyMatcher.ts      # Нечёткий поиск (Дамерау-Левенштейн)
│   │   ├── IndexBuilder.ts      # Построение поисковых индексов
│   │   ├── PrefixIndex.ts       # Индекс префиксов и общего начала слов
│   │   ├── QueryValidator.ts    # Валидация запроса
│   │   ├── SearchEngine.ts      # Оркестрация поиска и ранжирование
│   │   ├── SemanticMap.ts       # Семантическая карта синонимов
│   │   ├── Stemmer.ts           # Выделение основы слова
│   │   ├── TextNormalizer.ts    # Нормализация текста
│   │   └── types.ts             # Типы движка
│   ├── AdvancedStickerFilter.ts # Публичный фасад поиска
│   ├── ApiInteractor.ts         # Взаимодействие с VK API
│   ├── LocationState.ts         # Отслеживание состояния URL
│   ├── Logger.ts                # Логирование
│   ├── PhotoCache.ts            # Кэширование фото в IndexedDB
│   └── VKLocation.ts            # Утилиты для работы с URL VK
│
├── common/                      # Общие утилиты
│   ├── helpers/
│   │   ├── convertTextLayout.ts
│   │   ├── extractPath.ts
│   │   ├── extractQuotedTexts.ts
│   │   ├── layoutLetters.ts
│   │   ├── querySelectorWithTimeout.ts
│   │   ├── saveTemplateAsFile.ts
│   │   ├── sleep.ts
│   │   └── switchKeyboardLayout.ts
│   └── consts.ts                # Константы
│
├── modules/                     # Основные модули
│   ├── config/                  # Окно настроек (Vue)
│   │   ├── configData.ts        # Секции и метаданные полей
│   │   ├── VConfigButton.vue    # Кнопка открытия настроек
│   │   ├── VConfigField.vue     # Поле конфигурации
│   │   └── VConfigPopup.vue     # Модальное окно настроек
│   ├── messenger/               # Мессенджер
│   │   ├── autocomplete/       # Автодополнение сообщений по Tab
│   │   │   ├── chatHistory.ts  # История: Redux-стор → VK API → DOM
│   │   │   ├── chatImages.ts   # Картинки вложений для send-images
│   │   │   ├── composerAutocomplete.ts # Клавиши, состояния, запросы
│   │   │   ├── errors.ts       # Проверки отмены
│   │   │   ├── openaiClient.ts # OpenAI-совместимый клиент
│   │   │   ├── prompt.ts       # Промпт и обрезка по бюджету
│   │   │   ├── settings.ts     # Настройки автодополнения
│   │   │   └── suggestionUi.ts # Ghost-текст и панель вариантов
│   │   ├── composerText.ts      # Текст composer'а (общий с фото-стикерами)
│   │   ├── messenger.ts         # Основная логика фото-стикеров
│   │   ├── photoStickerEmoji.ts # Подбор эмодзи для панели фильтрации
│   │   ├── photoStickerUtils.ts # Ключи и ссылки фотографий
│   │   ├── types.ts             # TypeScript-типы
│   │   ├── VPhotoSticker.vue
│   │   ├── VPhotoStickersGallery.vue
│   │   └── VPhotoStickersPopup.vue
│   ├── mutations/
│   │   └── locationMutations.ts
│   ├── appActions.ts            # Дополнения к приложениям (бэкап сообществ)
│   ├── clipsAutoUnmute.ts       # Звук клипов при открытии
│   ├── fixImagesZooming.ts      # Исправление зумирования изображений
│   ├── groupInfoTeleport.ts     # Телепортация информации о группе
│   ├── newPhotoViewer.ts        # Работа с новым просмотрщиком фото
│   ├── photoRowLinks.ts         # Ссылки на фото и подсказки стикеров
│   ├── pvAddons.ts              # Дополнения к просмотрщику фото
│   ├── styles.ts                # Инъекция CSS-стилей
│   └── switchTextLayout.ts      # Переключение раскладки по Ctrl+Q
│
├── GlobalConfig.ts              # Глобальная конфигурация (хранение в GM)
├── global.d.ts
├── index.ts                     # Точка входа userscript
└── vk.global.d.ts               # Типы глобалов VK
```

### Ключевые архитектурные решения

- **Userscript-подход** - скрипт работает через Tampermonkey/Violentmonkey, не требует установки отдельных
  приложений
- **Vue 3 Composition API** - для построения интерактивных UI-компонентов (настройки, стикеры)
- **Глобальная конфигурация** - все настройки хранятся через `GM_getValue`/`GM_setValue`, каждый модуль можно
  включить/выключить индивидуально; `getDefaultValue` - единый источник значений по умолчанию
- **Асинхронная инициализация** - модули запускаются после загрузки страницы, повторная инициализация в SPA
  отслеживается через `LocationState` и `MutationObserver`
- **VK API** - через встроенный `MECommonContext` (если доступен) или напрямую с токеном веб-сессии из
  `localStorage`
- **IndexedDB кэширование** - фотографии для стикеров кэшируются локально, ускоряя последующие загрузки
- **Модульный поисковый движок** - валидация запроса, нормализация, индексы, стратегии совпадений
  (точные, префиксные, по основе, семантические, fuzzy) и ранжирование разделены по файлам
  `src/classes/sticker-search/`

---

## Документация

- [docs/VK_PHOTO_STICKER_MODULE.md](docs/VK_PHOTO_STICKER_MODULE.md) - устройство модуля фото-стикеров и
  поискового движка
- [docs/TAB_AUTOCOMPLETE.md](docs/TAB_AUTOCOMPLETE.md) - автодополнение сообщений по Tab: настройки,
  горячие клавиши, подключение модели, приватность
- [docs/archive](docs/archive/README.md) - исторические отчёты рефакторинга (январь 2026); часть описанных
  там компонентов с тех пор удалена или переименована

---

## Вклад в проект

Мы приветствуем любой вклад! Перед началом работы ознакомьтесь
с [инструкциями](https://github.com/akayumeru/vkfix/wiki/%D0%98%D0%BD%D1%81%D1%82%D1%80%D1%83%D0%BA%D1%86%D0%B8%D0%B8)
на Wiki.

### Как внести вклад

1. Форкните репозиторий
2. Создайте ветку для новой функциональности (`git checkout -b feature/amazing-feature`)
3. Внесите изменения и убедитесь, что тесты проходят (`npm test`)
4. Закоммитьте изменения (`git commit -m 'Добавлена потрясающая функциональность'`)
5. Отправьте в ветку (`git push origin feature/amazing-feature`)
6. Создайте Pull Request

### Рекомендации

- Используйте `npm run type-check` перед коммитом
- Добавляйте тесты для новой функциональности
- Следуйте стилю кода проекта

---

## Лицензия

Этот проект распространяется под лицензией **MIT**. Подробности - в файле [LICENSE.md](LICENSE.md).

---

## Авторы и контрибьюторы

- **Ivan Petrov** ([LazyTechwork](https://github.com/lazytechwork)) - автор проекта
- **Ivan Mel** ([ivanmem](https://github.com/ivanmem)) - контрибьютор
- **VK Fix Team** - команда разработки

---

## Благодарности

- Проект пришёл на замену **VK Opt**
- Использует [Vue.js](https://vuejs.org/), [Naive UI](https://www.naiveui.com/), [VueUse](https://vueuse.org/)
- Тестирование через [Vitest](https://vitest.dev/)
- Иконки от [vue-vkontakte-icons](https://www.npmjs.com/package/vue-vkontakte-icons)
