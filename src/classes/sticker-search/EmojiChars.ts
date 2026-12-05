/**
 * Один символ эмодзи. Класс используется и при индексировании подсказок
 * (IndexBuilder), и при разборе запроса (SearchEngine), и панелью смайлов
 * в галерее: чип, взятый из панели, гарантированно находится эмодзи-поиском.
 */
const SINGLE_EMOJI_REGEX = /[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu;

/**
 * Извлекает отдельные символы эмодзи из текста
 */
export function extractEmojiChars(text: string): string[] {
  return text.match(SINGLE_EMOJI_REGEX) ?? [];
}
