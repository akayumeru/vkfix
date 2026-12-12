import { PhotoSticker } from "./types";
import { extractEmojiChars } from "../../classes/sticker-search/EmojiChars";

/**
 * Топ значений по количеству уникальных стикеров, в подсказках которых они встречаются.
 * Значение, задубленное в подсказках одного стикера, считается один раз -
 * спамить частотой один стикер не может.
 */
function topByStickerCount(
  stickers: PhotoSticker[],
  extract: (text: string) => Iterable<string>,
  limit: number,
): string[] {
  const stickerCount = new Map<string, number>();

  for (const sticker of stickers) {
    for (const value of new Set(extract(sticker.lowerSuggestions.join(' ')))) {
      stickerCount.set(value, (stickerCount.get(value) ?? 0) + 1);
    }
  }

  return [...stickerCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value]) => value);
}

/** Топ эмодзи из подсказок стикеров */
export function getTopStickerEmoji(stickers: PhotoSticker[], limit: number): string[] {
  return topByStickerCount(stickers, extractEmojiChars, limit);
}

/** Топ слов из подписей стикеров: словарь каталога для поисковых запросов модели */
export function getTopStickerWords(stickers: PhotoSticker[], limit: number): string[] {
  return topByStickerCount(stickers, text => text.match(/[\p{L}\d]{3,}/gu) ?? [], limit);
}
