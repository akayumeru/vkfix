import {ChatAttachment, ChatMessage, attachmentLabel} from './chatHistory';
import {buildImagePart} from './chatImages';
import {CHARS_PER_TOKEN} from './settings';
import {arrayFieldFormat, OpenAiContentPart, OpenAiMessage} from './openaiClient';

export interface BuildPromptInput {
    /** Текст черновика до каретки - именно его продолжает модель */
    draftBefore: string;
    /** Текст после каретки - только как контекст */
    draftAfter?: string;
    /** Сообщение, на которое отвечает пользователь (если composer в режиме ответа) */
    replyTo?: string;
    messages: ChatMessage[];
    title?: string;
    /** Имя владельца аккаунта и его id: модель отличает пользователя от собеседников */
    ownerName?: string;
    ownerId?: number;
    maxChars: number;
    variants: number;
    imageDataUrls?: string[];
    /** Словарь подписей фото-стикеров: с ним модель в том же ответе подбирает стикер к варианту */
    /** Подписи фото-стикеров-кандидатов: модель выбирает номер к варианту */
    stickerCaptions?: string[];
    /** Подбор стикеров включён: поле sticker просим даже без кандидатов (тогда ключевые слова) */
    stickerSuggestions?: boolean;
}

export interface BuiltPrompt {
    messages: OpenAiMessage[];
    usedMessages: number;
    droppedMessages: number;
    truncated: boolean;
    replyChars: number;
    /** Последние отправленные пользователем тексты: вариант-повтор одного из них бесполезен */
    sentTexts: string[];
}

export interface Mood {
    id: string;
    tag: string;
    label: string;
    emoji: string;
}

/**
 * Настроения вариантов: N вариантов = первые N настроений. Порядок - по полезности:
 * придирчивое реже всего годится в продолжение, поэтому последнее.
 */
export const MOODS: Mood[] = [
    {id: 'useful', tag: 'полезное', label: 'Полезное', emoji: '💡'},
    {id: 'funny', tag: 'смешное', label: 'Смешное', emoji: '😄'},
    {id: 'warm', tag: 'тёплое', label: 'Тёплое', emoji: '🤗'},
    {id: 'short', tag: 'короткое', label: 'Короткое', emoji: '✂️'},
    {id: 'critical', tag: 'придирчивое', label: 'Придирчивое', emoji: '🧐'},
];

/** Первые N настроений: столько, сколько просим вариантов */
function moodsFor(variants: number): Mood[] {
    return MOODS.slice(0, Math.max(0, variants));
}

/** Инструкция с ровно N настроениями в фиксированном порядке */
export function buildMoodInstruction(variants: number): string {
    const moods = moodsFor(variants);
    if (!moods.length) {
        return '';
    }

    return `- mood - настроение варианта, все разные: ${moods.map(mood => mood.tag).join(', ')}. `
        + 'Настроение меняет только тон: вариант всё равно продолжает черновик.';
}

/** response_format вариантов: модель не сломает формат и не выдумает настроение */
export function buildResponseFormat(variants: number, withSticker = false): object {
    const moods = moodsFor(variants);
    const fields = withSticker ? ['mood', 'text', 'sticker'] : ['mood', 'text'];

    // Пустой ответ при живом контексте - бесполезный запрос: хоть один вариант обязателен
    return arrayFieldFormat('variants', {
        minItems: Math.min(1, moods.length),
        maxItems: moods.length,
        items: {
            type: 'object',
            additionalProperties: false,
            required: fields,
            properties: {
                mood: {type: 'string', enum: moods.map(mood => mood.tag)},
                text: {type: 'string'},
                ...(withSticker && {sticker: {type: 'string'}}),
            },
        },
    });
}

/** Совпадение тега настроения в начале строки: форма написания и настроение */
function moodPrefix(value: string): {form: string; mood: Mood} | undefined {
    const lower = value.toLowerCase();

    for (const mood of MOODS) {
        const forms = [`[${mood.tag}]`, `[${mood.tag}:`, `${mood.tag}:`, `${mood.tag}.`, `.${mood.tag} `];
        const form = forms.find(item => lower.startsWith(item));
        if (form) {
            return {form, mood};
        }
    }

    return undefined;
}

/**
 * Модель иногда возвращает один элемент массива с несколькими строками-настроениями.
 * Режем такой вариант на отдельные: новая строка с тегом начинает новый вариант.
 */
export function splitMoodLines(variant: string): string[] {
    const groups: string[] = [];
    let current: string[] = [];

    for (const line of variant.split(/\r?\n/)) {
        if (moodPrefix(line.trim())) {
            if (current.length) {
                groups.push(current.join('\n').trim());
            }
            current = [line];
        } else {
            current.push(line);
        }
    }

    if (current.length) {
        groups.push(current.join('\n').trim());
    }

    return groups.filter(Boolean);
}

/**
 * Отделяет тег настроения от текста варианта. Понимает `[тег]`, `тег:`, `тег.`
 * и `.тег` - модель иногда выбирает форму сама.
 * Неизвестный тег не трогаем - вариант останется с ним как с обычным текстом.
 */
export function splitMoodTag(variant: string): {text: string; moodId?: string; moodLabel?: string; moodEmoji?: string} {
    const value = variant.trim();
    const prefix = moodPrefix(value);
    if (!prefix) {
        return {text: value};
    }

    return {
        text: value.slice(prefix.form.length).trim(),
        moodId: prefix.mood.id,
        moodLabel: prefix.mood.label,
        moodEmoji: prefix.mood.emoji,
    };
}

/** Маркер одного вложения: [фото: подпись], [стикер], [видео: …] */
export function attachmentMarker(attachment: ChatAttachment): string {
    const label = attachmentLabel(attachment.type);
    return `[${label}${attachment.caption ? `: ${attachment.caption}` : ''}]`;
}

/**
 * Одна строка транскрипта: имя, текст, вложения, ответ.
 */
export function formatChatMessage(message: ChatMessage): string {
    const parts: string[] = [];

    const text = message.text.trim();
    if (text) {
        parts.push(`${message.authorName}: ${text}`);
    } else {
        parts.push(message.authorName);
    }

    for (const attachment of message.attachments) {
        parts.push(attachmentMarker(attachment));
    }

    if (message.reply) {
        parts.push(`(ответ на: ${message.reply})`);
    }

    return parts.join(' ');
}

/**
 * Инструкция поля sticker: фото-стикер к варианту в том же запросе.
 * Текст один на оба случая - со списком кандидатов и без, - чтобы system-промпт
 * не менялся от черновика и не сбивал prompt-cache.
 */
export function buildStickerInstruction(): string {
    return `\n- sticker - фото-стикер к варианту: картинка с подписью-цитатой, которую отправят вместе с вариантом. `
        + `Если в конце сообщения есть список фото-стикеров - верни номер подходящего из списка. `
        + `Если списка нет - верни 2-4 ключевых слова для поиска стикера по каталогу. `
        + `Выбирай, что само по себе смешно или по делу отвечает на последнее сообщение собеседника - как мем-реакция; совпадения слов мало, нужен смысл. `
        + `Не выбирай стикер, чья подпись просто повторяет слово из последнего сообщения собеседника - это не реакция. `
        + `"-" - если ничего не подходит, это лучше случайного стикера.`;
}

export function buildSystemPrompt(variants: number, sticker = false): string {
    return `Ты - автодополнение поля ввода в мессенджере ВКонтакте: дописываешь сообщение пользователя («Я») по истории переписки.
Верни JSON {"variants": [{"mood": "...", "text": "..."${sticker ? ', "sticker": "..."' : ''}}]} из 1-${variants} вариантов.
- text - всё сообщение целиком, каким его отправят: дословно начни с черновика, допиши его. Если в черновике есть каретка ▌, допиши текст на её месте, а текст после неё дословно оставь в конце; сам знак ▌ не пиши.
- Продолжай черновик с того места, где он оборвался, даже посреди слова. Не меняй уже написанное и не начинай новую реплику.
- Если черновик и текст после каретки пусты: короткое следующее сообщение - ответ собеседникам, а если последнее сообщение твоё, то продолжение мысли. Предложи хотя бы один вариант, если в истории есть сообщения.
- Пиши от лица пользователя и его стилем: длина, регистр, пунктуация и эмодзи - как в его сообщениях «Я».
- Опирайся на имена, факты и договорённости из истории; не выдумывай новых.
- Не повторяй уже отправленные сообщения - ни свои, ни чужие.
- Без markdown, пояснений и мета-комментариев - только текст, который человек отправит в чат.
${buildMoodInstruction(variants)}${sticker ? buildStickerInstruction() : ''}`;
}

export interface TrimmedHistory {
    messages: ChatMessage[];
    dropped: number;
    truncated: boolean;
}

/**
 * Оставляет самые новые сообщения, которые влезают в бюджет.
 * Слишком длинное последнее сообщение режется по бюджету.
 */
export function trimHistory(messages: ChatMessage[], budgetChars: number): TrimmedHistory {
    if (budgetChars <= 0) {
        return {messages: [], dropped: messages.length, truncated: false};
    }

    const kept: ChatMessage[] = [];
    let used = 0;
    let truncated = false;

    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        const line = formatChatMessage(message) + '\n';

        if (used + line.length <= budgetChars) {
            kept.unshift(message);
            used += line.length;
            continue;
        }

        if (kept.length === 0) {
            // Бюджет считается по итоговой строке: имя, маркеры, ответ и перевод строки тоже занимают место
            const oneCharLength = formatChatMessage({...message, text: 'x'}).length;
            const available = budgetChars - used - oneCharLength - 1;
            if (available > 40) {
                const candidate = {...message, text: message.text.slice(0, available) + '…'};
                if (formatChatMessage(candidate).length + 1 <= budgetChars) {
                    kept.unshift(candidate);
                    truncated = true;
                }
            }
        }

        break;
    }

    return {messages: kept, dropped: messages.length - kept.length, truncated};
}

/** Сколько последних своих сообщений сверяем с вариантами */
const SENT_CHECK_COUNT = 3;

const FOOTER_RESERVE_MIN = 400;
const FOOTER_RESERVE_MAX = 2000;

/**
 * Запас под меняющийся хвост промпта (черновик, ответ, «после каретки»). Фиксирован,
 * чтобы бюджет истории не зависел от того, что печатают прямо сейчас: иначе каждый символ
 * сдвигает границу обрезки и промахивается мимо prompt-cache. Не забирает больше половины
 * свободного места - история должна остаться.
 */
export function footerReserve(maxChars: number, fixedChars = 0): number {
    const free = Math.max(0, maxChars - fixedChars);
    const wanted = Math.min(FOOTER_RESERVE_MAX, Math.max(FOOTER_RESERVE_MIN, Math.floor(maxChars / 10)));
    return Math.min(wanted, Math.floor(free / 2));
}

/** Сколько минимум оставляем истории, когда список стикеров претендует на бюджет */
const HISTORY_MIN_RESERVE = 8000;
/** Потолок списка подписей стикеров */
const MAX_STICKER_LIST_CHARS = 80000;
/** Заголовок секции списка: тоже занимает место в промпте */
const STICKER_LIST_PREFIX = '\n\nФото-стикеры (номер: подпись):\n';

/** Шапка промпта: заголовок чата и легенда о ролях. Стабильна - стоит в префиксе. */
function buildHeader(title: string | undefined, ownerName?: string, ownerId?: number): string {
    const owner = `${ownerName ? ` ${ownerName}` : ''}${ownerId !== undefined ? ` (id ${ownerId})` : ''}`;
    return `${title ? `Чат: ${title}\n` : ''}История (старые → новые):\n`
        + `«Я» - сообщения пользователя${owner}; остальные авторы - собеседники, даже если имя совпадает.\n`;
}

export interface StickerListBudgetInput {
    maxChars: number;
    variants: number;
    title?: string;
    ownerName?: string;
    ownerId?: number;
    sticker: boolean;
}

/**
 * Сколько символов можно отдать под список подписей стикеров: весь бюджет минус
 * фиксированная часть промпта и минимальный резерв истории.
 */
export function stickerListBudget(input: StickerListBudgetInput): number {
    const system = buildSystemPrompt(input.variants, input.sticker);
    const header = buildHeader(input.title?.trim(), input.ownerName, input.ownerId);
    const fixed = system.length + header.length + 16;
    // Хвост с черновиком резервируется отдельно - иначе история недополучит минимум
    const reserve = footerReserve(input.maxChars, fixed + 16);
    return Math.min(
        MAX_STICKER_LIST_CHARS,
        Math.max(0, input.maxChars - HISTORY_MIN_RESERVE - fixed - reserve - STICKER_LIST_PREFIX.length),
    );
}

/** Префикс списка подписей, который помещается в бюджет (нумерация сохраняется) */
export function truncateStickerCaptions(captions: string[], maxChars: number): string[] {
    const result: string[] = [];
    let used = 0;

    for (const caption of captions) {
        // номер, двоеточие, пробел и перевод строки
        const length = caption.length + String(result.length + 1).length + 3;
        if (used + length > maxChars) {
            break;
        }

        used += length;
        result.push(caption);
    }

    return result;
}

/**
 * Собирает сообщения для модели: system + транскрипт истории + черновик в конце.
 * Стабильный длинный префикс и меняющийся хвост дают попадания в prompt-cache.
 */
export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
    const system = buildSystemPrompt(input.variants, Boolean(input.stickerSuggestions));
    const title = input.title?.trim();
    const header = buildHeader(title, input.ownerName, input.ownerId);
    const after = input.draftAfter?.trim();
    const lastIsOwn = input.messages.at(-1)?.isOut ?? false;
    const emptyNudge = input.draftBefore.trim()
        ? ''
        : lastIsOwn
            // Иначе модель «отвечает» самому пользователю, повторяя его же сообщение
            ? '\nПоле пустое, последнее сообщение - твоё и уже отправлено: предложи, чем его дополнить следующим сообщением, не повторяя его.'
            : '\nПоле пустое: предложи, что ответить следующим сообщением.';
    const reply = input.replyTo?.trim();
    const replyLine = reply ? `\nОтвет на: ${reply}` : '';
    // Список стикеров - стабильная часть хвоста: обрезается один раз по бюджету,
    // который не зависит от черновика, иначе каждый символ сдвигал бы нумерацию
    const captions = truncateStickerCaptions(input.stickerCaptions ?? [], stickerListBudget({
        maxChars: input.maxChars,
        variants: input.variants,
        title,
        ownerName: input.ownerName,
        ownerId: input.ownerId,
        sticker: Boolean(input.stickerSuggestions),
    }));
    const stickers = captions.length
        ? `${STICKER_LIST_PREFIX}${captions.map((caption, index) => `${index + 1}: ${caption}`).join('\n')}`
        : '';
    // Каретка - маркером внутри черновика: так модель не путает, что идёт до неё, а что после
    const footer = after
        ? `${replyLine}\n\nЧерновик (▌ - каретка): ${input.draftBefore}▌${input.draftAfter}`
        : `${emptyNudge}${replyLine}\n\nЧерновик: ${input.draftBefore}`;

    const fixed = system.length + header.length;
    const reserved = fixed + stickers.length
        + Math.max(footer.length, footerReserve(input.maxChars, fixed + 16)) + 16;
    const historyBudget = Math.max(0, input.maxChars - reserved);
    const trimmed = trimHistory(input.messages, historyBudget);

    const historyText = trimmed.messages.map(message => formatChatMessage(message) + '\n').join('');
    const images = input.imageDataUrls ?? [];

    // Картинки - до черновика: меняющийся хвост не должен выбивать их из prompt-cache
    const content: string | OpenAiContentPart[] = images.length
        ? [
            {type: 'text', text: `${header}${historyText}${stickers}\nФото из чата:`},
            ...images.map(buildImagePart),
            {type: 'text', text: footer},
        ]
        : `${header}${historyText}${stickers}${footer}`;

    return {
        messages: [
            {role: 'system', content: system},
            {role: 'user', content},
        ],
        usedMessages: trimmed.messages.length,
        droppedMessages: trimmed.dropped,
        truncated: trimmed.truncated,
        replyChars: reply?.length ?? 0,
        sentTexts: input.messages
            .filter(message => message.isOut && message.text.trim())
            .slice(-SENT_CHECK_COUNT)
            .map(message => message.text),
    };
}

/** Сколько примерно токенов займёт промпт - для логов и решения о ретрае */
export function estimatePromptTokens(prompt: BuiltPrompt): number {
    const chars = prompt.messages.reduce((sum, message) => {
        if (typeof message.content === 'string') {
            return sum + message.content.length;
        }

        return sum + message.content.reduce((inner, part) => (
            inner + (part.type === 'text' ? part.text.length : 1000)
        ), 0);
    }, 0);

    return Math.ceil(chars / CHARS_PER_TOKEN);
}
