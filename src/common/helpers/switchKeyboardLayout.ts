import { RU_LETTERS_TO_EN, invertMapping } from "./layoutLetters";

const UPPERCASE_RU_TO_EN: Record<string, string> = {
    'Й': 'Q', 'Ц': 'W', 'У': 'E', 'К': 'R', 'Е': 'T', 'Н': 'Y', 'Г': 'U', 'Ш': 'I', 'Щ': 'O', 'З': 'P',
    'Х': '{', 'Ъ': '}', 'Ф': 'A', 'Ы': 'S', 'В': 'D', 'А': 'F', 'П': 'G', 'Р': 'H', 'О': 'J', 'Л': 'K',
    'Д': 'L', 'Ж': ':', 'Э': '"', 'Я': 'Z', 'Ч': 'X', 'С': 'C', 'М': 'V', 'И': 'B', 'Т': 'N', 'Ь': 'M',
    'Б': '<', 'Ю': '>'
};

const RU_TO_EN: Record<string, string> = {
    ...RU_LETTERS_TO_EN,
    ...UPPERCASE_RU_TO_EN,
};

const EN_TO_RU: Record<string, string> = {
    ...invertMapping(RU_LETTERS_TO_EN),
    ...invertMapping(UPPERCASE_RU_TO_EN),
};

/**
 * Переключает раскладку текста между русской и английской
 * @param text - исходный текст
 * @returns текст с переключенной раскладкой
 */
export function switchKeyboardLayout(text: string): string {
    return text
        .split('')
        .map(char => {
            // Если есть соответствие в русско-английской карте
            if (RU_TO_EN[char]) {
                return RU_TO_EN[char];
            }
            // Если есть соответствие в англо-русской карте
            if (EN_TO_RU[char]) {
                return EN_TO_RU[char];
            }
            // Если символ не найден в картах, возвращаем как есть
            return char;
        })
        .join('');
}

