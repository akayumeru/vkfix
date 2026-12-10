import { RU_LETTERS_TO_EN, invertMapping } from "./layoutLetters";

/**
 * Пунктуация и заглавные, которых нет в общей основе: Ctrl+Q меняет и их,
 * чтобы текст можно было набрать в чужой раскладке целиком.
 */
const PUNCTUATION_RU_TO_EN: { [key: string]: string } = {
    "{": "Х",
    "}": "Ъ",
    "|": "/",
    "`": "ё",
    "~": "Ё",
    ":": "Ж",
    '"': "Э",
    "<": "Б",
    ">": "Ю",
    "/": ".",
    "?": ",",
    "@": '"',
    "#": "№",
    $: ";",
    "^": ":",
    "&": "?",
};

const ruMapping: { [key: string]: string } = {
    ...invertMapping(RU_LETTERS_TO_EN),
    ...PUNCTUATION_RU_TO_EN,
};

const enMapping: { [key: string]: string } = invertMapping(ruMapping);

export const switchLayout = (text: string) => {
    return text.replace(/./g, (ch) => {
        return ruMapping[ch] || enMapping[ch] || ch;
    });
}
