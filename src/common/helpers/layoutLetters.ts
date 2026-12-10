/**
 * Общая основа переключения раскладки: строчные буквы русской клавиатуры → латинские.
 * Функции поверх неё добавляют своё: switchKeyboardLayout - заглавные буквы,
 * switchLayout (Ctrl+Q) - пунктуацию.
 */
export const RU_LETTERS_TO_EN: Record<string, string> = {
  'й': 'q', 'ц': 'w', 'у': 'e', 'к': 'r', 'е': 't', 'н': 'y', 'г': 'u', 'ш': 'i', 'щ': 'o', 'з': 'p',
  'х': '[', 'ъ': ']', 'ф': 'a', 'ы': 's', 'в': 'd', 'а': 'f', 'п': 'g', 'р': 'h', 'о': 'j', 'л': 'k',
  'д': 'l', 'ж': ';', 'э': "'", 'я': 'z', 'ч': 'x', 'с': 'c', 'м': 'v', 'и': 'b', 'т': 'n', 'ь': 'm',
  'б': ',', 'ю': '.'
};

/**
 * Обратная карта: латинский символ → русский
 */
export function invertMapping(map: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(map).map(([from, to]) => [to, from]));
}
