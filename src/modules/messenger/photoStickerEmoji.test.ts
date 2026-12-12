import { describe, it, expect } from 'vitest';
import { getTopStickerEmoji, getTopStickerWords } from './photoStickerEmoji';
import { extractEmojiChars } from '../../classes/sticker-search/EmojiChars';
import { IndexBuilder } from '../../classes/sticker-search/IndexBuilder';
import { PhotoSticker } from './types';
import { SearchEngine } from '../../classes/sticker-search/SearchEngine';

function createSticker(id: number, suggestions: string[]): PhotoSticker {
  const lowerSuggestions = suggestions.map(s => s.toLowerCase());

  return {
    photo: {
      id,
      owner_id: 1,
      album_id: -15,
      date: 0,
      orig_photo: { height: 100, width: 100, type: 'base', url: 'test.png' },
      sizes: [],
      text: suggestions.join(' / ')
    },
    suggestions,
    lowerSuggestions,
    // эмодзи и слова отдельными токенами: getWords в messenger.ts раскладывает
    // так же чистые токены; пунктуация и ZWJ на ассерты этих фикстур не влияют
    lowerWords: [...new Set(lowerSuggestions.flatMap(s => s.split(/\s+/)))]
  };
}

describe('extractEmojiChars', () => {
  it('достает эмодзи из текста', () => {
    expect(extractEmojiChars('Привет 👋 как дела 😂')).toEqual(['👋', '😂']);
  });

  it('разбивает слитную последовательность эмодзи на символы', () => {
    expect(extractEmojiChars('🔥🔥🔥')).toEqual(['🔥', '🔥', '🔥']);
  });

  it('оставляет по одному символу из ZWJ-последовательностей', () => {
    // индекс разбивает семьи так же, а поиск находит их по отдельным символам
    expect(extractEmojiChars('👨‍👩‍👧')).toEqual(['👨', '👩', '👧']);
  });

  it('отбрасывает вариационный селектор', () => {
    expect(extractEmojiChars('❤️')).toEqual(['❤']);
  });

  it('возвращает пустой массив, если эмодзи нет', () => {
    expect(extractEmojiChars('просто текст')).toEqual([]);
  });
});

describe('getTopStickerEmoji', () => {
  it('ранжирует по числу уникальных стикеров со смайлом', () => {
    const stickers = [
      createSticker(1, ['Смех 😂😂', 'Смех 😂']),
      createSticker(2, ['Смех 😂']),
      createSticker(3, ['Грусть 😢']),
    ];

    expect(getTopStickerEmoji(stickers, 10)).toEqual(['😂', '😢']);
  });

  it('считает эмодзи внутри одного стикера один раз', () => {
    const stickers = [
      createSticker(1, ['😂 😂😂 😂']), // пять эмодзи, но один стикер
      createSticker(2, ['Класс 👍']),
      createSticker(3, ['Огонь 👍']),
    ];

    // 👍 в двух стикерах обгоняет пять 😂 в одном
    expect(getTopStickerEmoji(stickers, 10)).toEqual(['👍', '😂']);
  });

  it('находит эмодзи, даже если он только во второй подсказке', () => {
    const stickers = [
      createSticker(1, ['Смех', 'Ржун 😂']),
      createSticker(2, ['Смей 😂']),
      createSticker(3, ['Грусть 😢']),
    ];

    expect(getTopStickerEmoji(stickers, 10)).toEqual(['😂', '😢']);
  });

  it('ограничивает количество смайлов лимитом', () => {
    const stickers = [
      createSticker(1, ['😂']),
      createSticker(2, ['😢']),
      createSticker(3, ['👍']),
    ];

    expect(getTopStickerEmoji(stickers, 2)).toHaveLength(2);
  });

  it('не ломается на стикерах без эмодзи', () => {
    const stickers = [
      createSticker(1, ['Привет']),
      createSticker(2, ['Как дела']),
    ];

    expect(getTopStickerEmoji(stickers, 10)).toEqual([]);
  });
});

describe('Смайл из панели находится поиском', () => {
  it('поиск по смайлу выдаёт все фото со смайлом в подсказках', () => {
    const stickers = [
      createSticker(1, ['Удар 👊', 'Кулак']),
      createSticker(2, ['Удар 👊', 'Дай пять']),
      createSticker(3, ['Привет 👋']),
    ];

    const [emoji] = getTopStickerEmoji(stickers, 5);
    expect(emoji).toBe('👊');

    const engine = new SearchEngine();
    const results = engine.search(stickers, emoji);

    expect(results.map(s => s.photo.id).sort()).toEqual([1, 2]);
  });

  it('находит фото со смайлом ❤️ по чипу панели без вариационного селектора', () => {
    const stickers = [
      createSticker(1, ['Любовь ❤️']),
      createSticker(2, ['Привет']),
    ];

    const [emoji] = getTopStickerEmoji(stickers, 5);
    expect(emoji).toBe('❤');

    const engine = new SearchEngine();
    expect(engine.search(stickers, emoji).map(s => s.photo.id)).toEqual([1]);
  });

  it('находит фото по смайлу из ZWJ-последовательности', () => {
    const stickers = [
      createSticker(1, ['Семья 👨‍👩‍👧']),
      createSticker(2, ['Один 👨']),
    ];

    const engine = new SearchEngine();
    const results = engine.search(stickers, '👨');

    expect(results.map(s => s.photo.id).sort()).toEqual([1, 2]);
  });
});

describe('Контракт панели и поискового индекса', () => {
  // корпус покрывает классы символов, которые могут разъехаться между панелью
  // и индексом: флаги из regional indicators, скинтоны, ZWJ-семьи, вариационные
  // селекторы, кейкапы и обычный текст без эмодзи
  const corpus = [
    'Удар 👊',
    'Огонь 🔥🔥',
    'Семья 👨‍👩‍',
    'Любовь ❤️',
    'Флаг 🇷🇺',
    'Привет 👋🏽',
    'Кейкап 1️⃣',
    'текст без эмодзи',
  ];

  it('каждый символ эмодзи из текста попадает в ключи индекса', () => {
    const stickers = corpus.map((line, id) => createSticker(id, [line]));
    const index = new IndexBuilder().buildIndex(stickers);

    for (const line of corpus) {
      for (const chip of extractEmojiChars(line)) {
        expect(index.exactWords.has(chip) || index.exactSuggestions.has(chip)).toBe(true);
      }
    }
  });
});

describe('getTopStickerWords', () => {
  it('считает слова по уникальным стикерам и отбрасывает короткие', () => {
    const stickers = [
      { lowerSuggestions: ['ору ору', 'кот'] },
      { lowerSuggestions: ['ору с кота'] },
      { lowerSuggestions: ['пёс 😂'] },
    ] as unknown as PhotoSticker[];

    expect(getTopStickerWords(stickers, 3)).toEqual(['ору', 'кот', 'кота']);
  });
});
