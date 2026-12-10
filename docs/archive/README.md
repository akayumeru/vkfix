# Архив документации

Исторические отчёты о рефакторинге системы поиска фото-стикеров (январь 2026). Они сохранены как
запись о ходе работ, а не как описание текущего кода: с тех пор часть компонентов удалена,
переименована или заменена.

| Документ | О чём |
| --- | --- |
| [BASELINE_TEST_RESULTS.md](BASELINE_TEST_RESULTS.md) | Исходный срез тестов до рефакторинга |
| [REFACTORING_SUMMARY.md](REFACTORING_SUMMARY.md) | Итоговый отчёт по фазам 1-5 |
| [REFACTORING_PHASE1_RESULTS.md](REFACTORING_PHASE1_RESULTS.md) | Модульная архитектура и вынос конфигурации |
| [REFACTORING_PHASE2_RESULTS.md](REFACTORING_PHASE2_RESULTS.md) | Fuzzy matching |
| [REFACTORING_PHASE3_RESULTS.md](REFACTORING_PHASE3_RESULTS.md) | Внешняя семантическая карта, переключение раскладки |
| [REFACTORING_PHASE4_RESULTS.md](REFACTORING_PHASE4_RESULTS.md) | Улучшение fuzzy matching |
| [REFACTORING_PHASE5_RESULTS.md](REFACTORING_PHASE5_RESULTS.md) | Дедупликация данных в индексах |
| [SEMANTIC_SEARCH_FIX.md](SEMANTIC_SEARCH_FIX.md) | Правка учёта семантических связей в `calculateMatchRatio` |

## Что изменилось после этих отчётов

- Внешний `src/data/semantic-map.json` и цепочка его загрузки удалены; семантическая карта строится в
  `src/classes/sticker-search/SemanticMap.ts`.
- `OptimizedIndexBuilder` и связанные с ним типы и тесты удалены как неиспользуемые: индекс строит
  `IndexBuilder`, префиксы - `PrefixIndex`.
- Добавлены `Stemmer.ts`, `PrefixIndex.ts`, общий `EmojiChars.ts`; удалены `SearchOptions` и часть
  мёртвых методов.
- Числа тестов и метрики в отчётах относятся к моменту их написания; актуальный набор проверяется
  командой `npm test`.

## Актуальная документация

- [README проекта](../../README.md)
- [Модуль фото-стикеров](../VK_PHOTO_STICKER_MODULE.md)
