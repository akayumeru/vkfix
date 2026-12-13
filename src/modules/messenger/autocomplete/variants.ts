import {splitMoodLines, splitMoodTag} from './prompt';
import {STICKER_MARK} from './openaiClient';

/** Канонический вариант: текст без тега, подпись настроения и стабильный ключ для картинок */
export interface SuggestionVariant {
    text: string;
    moodLabel?: string;
    moodEmoji?: string;
    variantKey: string;
    /** Номер фото-стикера из кандидатов промпта (с 1) - из того же ответа модели */
    stickerChoice?: string;
}

/** Снимает обрамляющие кавычки, в которые модель иногда заворачивает вариант */
export function unquote(variant: string): string {
    const value = variant.replace(/\r\n/g, '\n').trim();
    const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith('«') && value.endsWith('»'));
    return quoted && value.length > 1 ? value.slice(1, -1).trim() : value;
}

/** Самый короткий и самый длинный хвост черновика, по которому ищем искажённый повтор */
const MIN_ECHO_ANCHOR = 8;
/** Потолок нужен, потому что разбор идёт на каждом куске потока: перебор по всему длинному черновику дорог */
const MAX_ECHO_ANCHOR = 64;

/**
 * Где в варианте кончается повтор черновика. Дословный повтор - самый частый случай;
 * иначе модель исказила начало («Хоро, сравнение с октябрём» вместо «Хорошо, …») -
 * тогда якорем служит длинный хвост черновика недалеко от начала варианта.
 * -1 - повтора нет, вариант - голое продолжение.
 */
export function echoEnd(variant: string, before: string): number {
    const value = variant.toLocaleLowerCase();
    const draft = before.toLocaleLowerCase();
    if (!draft) {
        return -1;
    }

    if (value.startsWith(draft)) {
        return draft.length;
    }

    for (let length = Math.min(draft.length - 1, MAX_ECHO_ANCHOR); length >= MIN_ECHO_ANCHOR; length--) {
        const index = value.indexOf(draft.slice(-length));
        if (index !== -1 && index <= draft.length) {
            return index + length;
        }
    }

    return -1;
}

/**
 * Что вставить в каретку. Модель возвращает сообщение целиком: повтор черновика в начале
 * срезается, и стык уже правильный даже посреди слова: «у метр» + «о». Текст после каретки,
 * которым модель закончила вариант, тоже срезается; если же он стоит не в конце - модель
 * перепутала порядок, и вариант отбрасывается. Голое продолжение стыкует joinSuggestion.
 */
export function insertionText(variant: string, before: string, after: string): string {
    const echo = echoEnd(variant, before);
    // Текст после каретки ищем только в дописанной части: в самом черновике он может встречаться законно
    let rest = echo === -1 ? variant : variant.slice(echo);
    const tail = after.trim();
    if (tail && rest.endsWith(tail)) {
        rest = rest.slice(0, -tail.length);
    } else if (tail && rest.includes(tail)) {
        return '';
    }

    if (echo === -1) {
        return joinSuggestion(before, rest, after);
    }

    rest = rest.trimEnd();
    if (!rest.trim()) {
        return '';
    }

    const trailing = needsSpaceBetween(lastCodePoint(rest), firstCodePoint(after)) ? ' ' : '';
    return `${rest}${trailing}`;
}

/** Длина начала отправленного сообщения, по которой вариант считается его повтором */
const REPEAT_PREFIX = 24;
/** Короче этого - сверяем только целиком: «ок» не должно отсекать «ок, возьму угли» */
const MIN_REPEAT_PREFIX = 12;

/** Текст без регистра, пунктуации и эмодзи: повтор с другой запятой - тоже повтор */
function repeatKey(text: string): string {
    return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Повторяет ли сообщение одно из уже отправленных (целиком или длинным началом) */
export function repeatsSent(message: string, sent: string[]): boolean {
    const value = repeatKey(message);

    return sent.some(item => {
        const key = repeatKey(item);
        return key !== '' && (value === key || (key.length >= MIN_REPEAT_PREFIX && value.startsWith(key.slice(0, REPEAT_PREFIX))));
    });
}

/** Слово, склеенное из кириллицы и латиницы («вSaturday», «forgetьте») - сбой квантованной модели */
const MIXED_SCRIPT_WORD = /[а-яё][a-z]|[a-z][а-яё]/i;
/** Иероглифы и каны: в русском тексте это тот же сбой («если是水знак») */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Вариант с явным сбоем модели: смесь алфавитов в слове или иероглифы в русском тексте */
function isGarbled(text: string): boolean {
    return MIXED_SCRIPT_WORD.test(text) || (/[а-яё]/i.test(text) && CJK.test(text));
}

function firstCodePoint(text: string): string | undefined {
    return [...text][0];
}

function lastCodePoint(text: string): string | undefined {
    return [...text].at(-1);
}

function isWordChar(char: string | undefined): boolean {
    return char !== undefined && /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(char);
}

function isClosingPunctuation(char: string | undefined): boolean {
    // Запятая/точка с запятой/двоеточие - самый частый стык в переписке.
    // Дефис здесь намеренно не закрывающий: «какой-» + «то» не должно давать пробел
    return char !== undefined && /[)\]}>»"'.!?…,;:—]/.test(char);
}

function isOpeningPunctuation(char: string | undefined): boolean {
    return char !== undefined && /[(\[{<«"']/.test(char);
}

/** Нужен ли пробел на стыке: слово-слово, «)»-слово, слово-«(» */
function needsSpaceBetween(left: string | undefined, right: string | undefined): boolean {
    if (left === undefined || right === undefined) {
        return false;
    }

    if (isWordChar(left) && isWordChar(right)) {
        return true;
    }

    if (isClosingPunctuation(left) && isWordChar(right)) {
        return true;
    }

    return isWordChar(left) && isOpeningPunctuation(right);
}

/**
 * Склеивает вариант с соседним текстом, не теряя разделяющий пробел:
 * «Привет, как» + «дела» → « дела», а «Привет» + «!» → «!».
 * Если вариант продолжает уже написанное слово («прив» + «привет»), общее
 * перекрытие срезается и пробел не ставится: вставка «ет» даёт «привет».
 */
export function joinSuggestion(before: string, variant: string, after: string): string {
    const core = variant.trim();
    if (!core) {
        return '';
    }

    const overlap = overlapLength(before, core);
    const rest = overlap ? core.slice(overlap) : core;
    if (!rest) {
        return '';
    }

    const leading = overlap
        ? ''
        : (needsSpaceBetween(lastCodePoint(before), firstCodePoint(rest)) ? ' ' : '');
    const trailing = needsSpaceBetween(lastCodePoint(rest), firstCodePoint(after)) ? ' ' : '';

    return `${leading}${rest}${trailing}`;
}

/**
 * Длина самого длинного общего конца `left` и начала `right` без учёта регистра.
 * Короче двух символов не считаем перекрытием: «я» + «яблоко» - это два слова.
 */
export function overlapLength(left: string, right: string): number {
    const max = Math.min(left.length, right.length);
    const leftLower = left.toLocaleLowerCase();
    const rightLower = right.toLocaleLowerCase();

    for (let length = max; length >= 2; length--) {
        if (leftLower.slice(-length) === rightLower.slice(0, length)) {
            return length;
        }
    }

    return 0;
}

/** Ключ сравнения: регистр, ё→е, только буквы, цифры и пробелы */
function echoKey(text: string): string {
    return text.toLocaleLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Подпись стикера - буквальный повтор сообщения собеседника: подпись из одного слова,
 * которое есть в сообщении, или подпись целиком равна сообщению. Многословные пересечения
 * не считаем: «не смешно» - ещё реакция, а не эхо.
 */
export function isLiteralEcho(captions: string[], lastMessage: string): boolean {
    const message = echoKey(lastMessage);
    if (!message) {
        return false;
    }

    const messageWords = new Set(message.split(' '));

    return captions.some(caption => {
        const key = echoKey(caption);
        if (!key) {
            return false;
        }

        if (key === message) {
            return true;
        }

        const words = key.split(' ');
        return words.length === 1 && messageWords.has(words[0]);
    });
}

/**
 * Сырые строки модели → варианты для показа: разрезать склеенные настроения → снять кавычки
 * и тег → снять кавычки под тегом → вырезать вставку для каретки.
 */
export function toSuggestionVariants(
    raw: string[],
    context: {draft: string; draftAfter: string; limit: number; keyPrefix: number; sent?: string[]},
): SuggestionVariant[] {
    const {draft, draftAfter, limit, keyPrefix, sent = []} = context;
    // Повтор отправленного ловим только при пустом черновике: начатый текст пользователь выбрал сам
    const checkRepeat = !draft.trim();

    return raw
        .flatMap(splitMoodLines)
        .slice(0, limit)
        .map((line, index): SuggestionVariant => {
            const [body, sticker = ''] = line.split(STICKER_MARK);
            const mood = splitMoodTag(unquote(body));
            const stickerChoice = sticker.trim();

            return {
                text: insertionText(unquote(mood.text), draft, draftAfter),
                moodLabel: mood.moodLabel,
                moodEmoji: mood.moodEmoji,
                variantKey: `${keyPrefix}:${index}:${mood.text}`,
                // "-" - модель решила, что стикер к варианту неуместен
                ...(stickerChoice && stickerChoice !== '-' && {stickerChoice}),
            };
        })
        .filter(variant => variant.text
            && !isGarbled(variant.text)
            && !(checkRepeat && repeatsSent(`${variant.text}${draftAfter}`, sent)));
}
