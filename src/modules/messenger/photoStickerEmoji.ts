import { PhotoSticker } from "./types";
import { extractEmojiChars } from "../../classes/sticker-search/EmojiChars";

/**
 * Топ эмодзи по количеству уникальных стикеров, в подсказках которых они встречаются.
 * Эмодзи, задубленный в подсказках одного стикера, считается один раз -
 * спамить частотой один стикер не может.
 */
export function getTopStickerEmoji(stickers: PhotoSticker[], limit: number): string[] {
  const stickerCount = new Map<string, number>();

  for (const sticker of stickers) {
    const emojiInSticker = new Set(extractEmojiChars(sticker.lowerSuggestions.join(' ')));

    for (const emoji of emojiInSticker) {
      stickerCount.set(emoji, (stickerCount.get(emoji) ?? 0) + 1);
    }
  }

  return [...stickerCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([emoji]) => emoji);
}
