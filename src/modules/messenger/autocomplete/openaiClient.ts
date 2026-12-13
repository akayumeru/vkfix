import {Logger} from '../../../classes/Logger';
import {AutocompleteSettings} from './settings';

export type OpenAiContentPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } };

export interface OpenAiMessage {
    role: 'system' | 'user' | 'assistant';
    content: string | OpenAiContentPart[];
}

/** Один батч-запрос к модели: разобранный JSON-массив строк */
export type RequestBatch = (
    messages: OpenAiMessage[],
    maxTokens: number,
    signal: AbortSignal,
    responseFormat?: object,
) => Promise<string[]>;

/**
 * response_format с JSON Schema ответа-объекта с одним полем-массивом: сервер с грамматикой
 * не даст модели сломать формат. Потоковый парсер берёт элементы из первого массива,
 * так что обёртка-объект ему не мешает.
 */
export function arrayFieldFormat(field: string, array: object): object {
    return {
        type: 'json_schema',
        json_schema: {
            name: field,
            strict: true,
            schema: {
                type: 'object',
                additionalProperties: false,
                required: [field],
                properties: {[field]: {type: 'array', ...array}},
            },
        },
    };
}

/** response_format для `{"items": [...]}`: от min до max строк, при values - только из списка */
export function stringListFormat(count: {min?: number; max: number}, values?: string[]): object {
    return arrayFieldFormat('items', {
        minItems: count.min ?? 0,
        maxItems: count.max,
        items: values ? {type: 'string', enum: values} : {type: 'string'},
    });
}

export type ChatRequestSettings = Pick<
    AutocompleteSettings,
    'apiUrl' | 'apiKey' | 'model' | 'maxSuggestionTokens' | 'requestExtra'
>;

export class ApiError extends Error {
    constructor(public readonly status: number, public readonly body: string) {
        super(`API ${status}`);
        this.name = 'ApiError';
    }
}

/** Стоит ли повторить запрос с меньшим контекстом */
export function shouldRetryWithSmallerContext(status: number, body: string): boolean {
    if (status !== 400 && status !== 413) {
        return false;
    }

    return /context|too long|length|token/i.test(body);
}

/**
 * Разделяет SSE-буфер на готовые payload'ы и хвост.
 * События разделяются пустой строкой, payload - строки `data:`.
 */
export function splitSseBuffer(buffer: string): { payloads: string[]; rest: string } {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const blocks = normalized.split('\n\n');
    const rest = blocks.pop() ?? '';

    const payloads: string[] = [];
    for (const block of blocks) {
        for (const line of block.split('\n')) {
            if (line.startsWith('data:')) {
                payloads.push(line.slice(5).trim());
            }
        }
    }

    return {payloads, rest};
}

/**
 * Инкрементальный разбор JSON-массива строк: возвращает уже закрытые
 * строковые литералы, не дожидаясь конца ответа. Ключи объектов
 * (строка перед двоеточием) вариантами не считаются.
 */
export function createVariantParser(): { push(chunk: string): string[]; finish(): string[] } {
    const variants: string[] = [];
    let whole = '';
    let started = false;
    let closed = false;
    let inString = false;
    let escaped = false;
    let rawString = '';
    /** Закрытая строка, про которую ещё неясно: ключ это или значение */
    let pending: string | null = null;
    /** Сырой текст объекта внутри верхнего массива, пока он не закрыт */
    let objectRaw = '';
    let objectDepth = 0;

    const flushPending = (): void => {
        if (pending !== null) {
            variants.push(pending);
            pending = null;
        }
    };

    /** Объект разбираем целиком: служебные поля не должны стать вариантами */
    const flushObject = (): void => {
        try {
            const parsed = JSON.parse(objectRaw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                variants.push(...variantTextsFromObject(parsed));
            }
        } catch {
            // оборванный или кривой объект - пропускаем
        }
        objectRaw = '';
    };

    return {
        push(chunk: string): string[] {
            whole += chunk;

            for (const char of chunk) {
                if (!started) {
                    if (char === '[') {
                        started = true;
                        closed = false;
                    }
                    continue;
                }

                if (objectDepth > 0) {
                    // Внутри объекта: копим как есть, следя за строками и вложенностью
                    objectRaw += char;
                    if (inString) {
                        if (escaped) {
                            escaped = false;
                        } else if (char === '\\') {
                            escaped = true;
                        } else if (char === '"') {
                            inString = false;
                        }
                    } else if (char === '"') {
                        inString = true;
                    } else if (char === '{') {
                        objectDepth++;
                    } else if (char === '}') {
                        objectDepth--;
                        if (objectDepth === 0) {
                            flushObject();
                        }
                    }
                    continue;
                }

                if (inString) {
                    if (escaped) {
                        rawString += char;
                        escaped = false;
                    } else if (char === '\\') {
                        rawString += char;
                        escaped = true;
                    } else if (char === '"') {
                        inString = false;
                        try {
                            const value = JSON.parse(`"${rawString}"`);
                            if (typeof value === 'string' && value.trim()) {
                                // Предыдущая строка оказалась значением - отдаём её
                                flushPending();
                                pending = value;
                            }
                        } catch {
                            // невалидная строка - пропускаем вариант
                        }
                        rawString = '';
                    } else {
                        rawString += char;
                    }
                } else if (char === '"') {
                    inString = true;
                } else if (char === '{') {
                    objectDepth = 1;
                    objectRaw = '{';
                    pending = null;
                } else if (char === ':') {
                    // Строка перед двоеточием - ключ объекта, не вариант
                    pending = null;
                } else if (char === ']') {
                    flushPending();
                    started = false;
                    closed = true;
                } else if (!/\s/.test(char)) {
                    // Значение закончилось: запятая, закрывающая скобка объекта и т.п.
                    flushPending();
                }
            }

            return [...variants];
        },

        finish(): string[] {
            if (closed) {
                flushPending();
            }

            if (variants.length) {
                return [...variants];
            }

            // Начатый, но не закрытый JSON-массив - это оборванный стрим,
            // а не свободный текст: недописанный вариант показывать нельзя
            if (whole.includes('[') && !closed) {
                return [];
            }

            return parseFallbackVariants(whole);
        },
    };
}

/**
 * Разделитель запроса фото-стикера в строке варианта: `[mood] текст\u0000запрос`.
 * Модель такого символа не пишет, а конвейер вариантов отрезает его до разбора текста.
 */
export const STICKER_MARK = '\u0000';

/** Известные поля, в которых модель держит сам текст варианта */
const VARIANT_TEXT_KEYS = ['text', 'variant', 'content', 'message', 'response'] as const;

/**
 * Текст варианта из объекта: известное поле, иначе единственное строковое значение.
 * Настроение из поля mood превращается в тег `[mood] текст`, запрос стикера - в хвост после STICKER_MARK;
 * дальше их снимает общий конвейер.
 */
export function variantTextFromObject(item: object): string | undefined {
    const record = item as Record<string, unknown>;

    for (const key of VARIANT_TEXT_KEYS) {
        const value = record[key];
        if (typeof value === 'string' && value.trim()) {
            const mood = typeof record.mood === 'string' ? record.mood.trim() : '';
            const sticker = typeof record.sticker === 'string' ? record.sticker.trim() : '';
            return `${mood ? `[${mood}] ` : ''}${value.trim()}${sticker ? `${STICKER_MARK}${sticker}` : ''}`;
        }
    }

    const strings = Object.values(record)
        .filter((value): value is string => typeof value === 'string' && value.trim() !== '');

    return strings.length === 1 ? strings[0].trim() : undefined;
}

/**
 * Все тексты варианта из объекта: известное поле, иначе строки вложенных массивов
 * (обёртка `{"variants": ["а", "б"]}`), иначе единственное строковое значение.
 */
export function variantTextsFromObject(item: object): string[] {
    const text = variantTextFromObject(item);
    if (text) {
        return [text];
    }

    const record = item as Record<string, unknown>;
    return Object.values(record)
        .filter((value): value is unknown[] => Array.isArray(value))
        .flatMap(value => value
            .filter((nested): nested is string => typeof nested === 'string' && nested.trim() !== '')
            .map(nested => nested.trim()));
}

/** Потолок ответа: даже пять вариантов по максимуму настройки не должны улетать в модель */
const MAX_ANSWER_TOKENS = 4096;
/** Минимум, ниже которого ответ обрежется даже на длинном промпте */
const MIN_ANSWER_TOKENS = 64;
/** Запас на служебные токены чата */
const ANSWER_TOKENS_SAFETY = 128;

/**
 * Бюджет ответа: на каждый вариант свой лимит, но не больше потолка
 * и не больше свободного места в окне модели.
 */
export function answerTokenBudget(input: {
    maxPerVariant: number;
    variants: number;
    promptTokens: number;
    contextLength?: number;
}): number {
    const wanted = Math.min(MAX_ANSWER_TOKENS, input.maxPerVariant * Math.min(5, Math.max(1, input.variants)));
    const room = input.contextLength
        ? Math.max(MIN_ANSWER_TOKENS, input.contextLength - input.promptTokens - ANSWER_TOKENS_SAFETY)
        : wanted;

    return Math.max(MIN_ANSWER_TOKENS, Math.min(wanted, room));
}

/** Разбор готового текста без стрима: JSON-массив, иначе весь текст как один вариант */
export function parseFallbackVariants(text: string): string[] {
    const original = text.trim()
        .replace(/^```(?:json)?/i, '')
        .replace(/```$/, '')
        .trim();

    if (!original) {
        return [];
    }

    const stringsFromArray = (value: unknown): string[] | undefined => {
        if (!Array.isArray(value)) {
            return undefined;
        }

        const result: string[] = [];
        for (const item of value) {
            if (typeof item === 'string' && item.trim() !== '') {
                result.push(item.trim());
                continue;
            }

            // Массив объектов вида {"[полезное]": "текст"} или {"mood": "…", "text": "…"}
            if (item && typeof item === 'object' && !Array.isArray(item)) {
                result.push(...variantTextsFromObject(item));
            }
        }

        return result;
    };

    // 1. Сначала пробуем весь текст как JSON: массив строк или объект-обёртка с ним.
    // Это надёжнее среза по скобкам, если в хвосте объекта есть свои [ ].
    try {
        const parsed = JSON.parse(original);
        const direct = stringsFromArray(parsed);
        if (direct) {
            // [] - тоже валидный ответ (модель явно отказалась от вариантов)
            return direct;
        }

        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            let sawArray = false;

            for (const value of Object.values(parsed)) {
                const nested = stringsFromArray(value);
                if (nested === undefined) {
                    continue;
                }

                sawArray = true;
                if (nested.length) {
                    return nested;
                }
            }

            if (sawArray) {
                return [];
            }
        }
    } catch {
        // не JSON - ниже запасной путь
    }

    // 2. Запасной путь: фрагмент от первой [ до последней ]
    let candidate = original;
    const start = candidate.indexOf('[');
    const end = candidate.lastIndexOf(']');
    if (start !== -1 && end > start) {
        candidate = candidate.slice(start, end + 1);
    }

    try {
        const parsed = JSON.parse(candidate);
        const strings = stringsFromArray(parsed);
        if (strings) {
            return strings;
        }
    } catch {
        // не JSON - отдадим исходным текстом
    }
    return [original];
}

/** Ошибка/таймаут не должны ломать ввод - логируем и молчим */
function logRequestError(error: unknown): void {
    if ((error as {name?: string} | undefined)?.name === 'AbortError') {
        return;
    }

    Logger.error('openaiClient: ошибка запроса подсказки', error);
}

export interface RequestVariantsOptions {
    settings: ChatRequestSettings;
    messages: OpenAiMessage[];
    signal: AbortSignal;
    onVariants?: (variants: string[]) => void;
    /** JSON Schema ответа; сервер, который её не понимает, получит запрос без неё */
    responseFormat?: object;
}

/** apiUrl серверов, отвергших response_format: дальше шлём им запросы без схемы */
const unsupportedResponseFormat = new Set<string>();

/** Только для тестов: забыть, какие серверы отвергли response_format */
export function resetResponseFormatSupport(): void {
    unsupportedResponseFormat.clear();
}

/** Ошибка именно про response_format, а не про переполнение контекста и прочее */
export function rejectsResponseFormat(status: number, body: string): boolean {
    return (status === 400 || status === 422) && /response_format|json_schema|schema|grammar/i.test(body);
}

/**
 * Запрос вариантов через OpenAI-совместимый /chat/completions (streaming).
 * Возвращает накопленные варианты; отмена - AbortError.
 */
export async function requestVariants(options: RequestVariantsOptions): Promise<string[]> {
    const {apiUrl} = options.settings;
    if (!options.responseFormat || unsupportedResponseFormat.has(apiUrl)) {
        return streamVariants({...options, responseFormat: undefined});
    }

    try {
        return await streamVariants(options);
    } catch (error) {
        if (!(error instanceof ApiError && rejectsResponseFormat(error.status, error.body))) {
            throw error;
        }

        unsupportedResponseFormat.add(apiUrl);
        Logger.info('openaiClient: сервер не принимает response_format, повторяю без схемы', apiUrl);
        return streamVariants({...options, responseFormat: undefined});
    }
}

async function streamVariants(options: RequestVariantsOptions): Promise<string[]> {
    const {settings, messages, signal, onVariants, responseFormat} = options;
    const url = `${settings.apiUrl}/chat/completions`;
    const model = await resolveAvailableModel(settings, signal);

    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (settings.apiKey) {
        headers.Authorization = `Bearer ${settings.apiKey}`;
    }

    const body = {
        model,
        messages,
        max_tokens: settings.maxSuggestionTokens,
        temperature: 0.7,
        top_p: 0.9,
        stream: true,
        ...(responseFormat && {response_format: responseFormat}),
        ...settings.requestExtra,
    };

    const response = await fetch(url, {
        method: 'POST',
        headers,
        // Обрезка текста посреди эмодзи оставляет одиночную половину суррогатной пары - Python-сервер
        // отвечает 400 «surrogates not allowed». Чиним на границе: здесь проходит любой текст промпта
        body: JSON.stringify(body, (_key, value: unknown) => typeof value === 'string' ? value.toWellFormed() : value),
        signal,
    });

    if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new ApiError(response.status, text);
    }

    const parser = createVariantParser();
    let variants: string[] = [];
    let sawData = false;
    let raw = '';

    if (!response.body) {
        const json = await response.json().catch(() => undefined);
        const content = json?.choices?.[0]?.message?.content;
        variants = typeof content === 'string' ? parser.push(content) : [];
        const final = parser.finish();
        onVariants?.(final);
        return final;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const handlePayload = (payload: string): void => {
        if (payload === '[DONE]') {
            return;
        }

        sawData = true;
        try {
            const json = JSON.parse(payload);
            const delta = json?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta) {
                variants = parser.push(delta);
                onVariants?.([...variants]);
            }
        } catch {
            // неполный/битый кусок - пропускаем
        }
    };

    try {
        while (true) {
            const {done, value} = await reader.read();
            if (done) {
                break;
            }

            const chunk = decoder.decode(value, {stream: true});
            raw += chunk;
            buffer += chunk;
            const {payloads, rest} = splitSseBuffer(buffer);
            buffer = rest;

            for (const payload of payloads) {
                handlePayload(payload);
            }
        }
    } finally {
        reader.releaseLock();
    }

    // Хвост без завершающей пустой строки и недодекодированные байты
    buffer += decoder.decode();
    if (buffer.trim()) {
        for (const payload of splitSseBuffer(buffer + '\n\n').payloads) {
            handlePayload(payload);
        }
    }

    // Сервер проигнорировал stream и вернул обычный JSON
    if (!sawData) {
        try {
            const json = JSON.parse(raw);
            const content = json?.choices?.[0]?.message?.content;
            if (typeof content === 'string') {
                variants = parser.push(content);
            }
        } catch {
            // не JSON - ниже сработает fallback парсера
        }
    }

    const final = parser.finish();
    onVariants?.(final);
    return final;
}

const contextLengthCache = new Map<string, number | undefined>();

/** Список моделей сервера: один запрос /models на apiUrl в течение TTL */
interface ModelListEntry {
    ids: string[];
    contextLengths: Map<string, number>;
    at: number;
}

const MODEL_LIST_TTL = 60_000;
const modelListCache = new Map<string, ModelListEntry>();
/** Чтобы подмена модели не спамила лог на каждый батч */
const loggedModelFallbacks = new Set<string>();

/** Только для тестов: сбросить кэш списка моделей */
export function resetModelListCache(): void {
    modelListCache.clear();
    loggedModelFallbacks.clear();
}

async function fetchModelList(settings: ChatRequestSettings, signal?: AbortSignal): Promise<ModelListEntry | undefined> {
    const cached = modelListCache.get(settings.apiUrl);
    if (cached && Date.now() - cached.at < MODEL_LIST_TTL) {
        return cached;
    }

    try {
        const headers: Record<string, string> = {};
        if (settings.apiKey) {
            headers.Authorization = `Bearer ${settings.apiKey}`;
        }

        const response = await fetch(`${settings.apiUrl}/models`, {headers, signal});
        if (!response.ok) {
            // Ошибку не кэшируем: временная 500/401 не должна фиксировать fallback на всю сессию
            return undefined;
        }

        const json = await response.json();
        const list = Array.isArray(json?.data) ? json.data : [];
        const entry: ModelListEntry = {ids: [], contextLengths: new Map(), at: Date.now()};
        for (const model of list) {
            const id = typeof model?.id === 'string' ? model.id : undefined;
            if (!id) {
                continue;
            }
            entry.ids.push(id);
            if (typeof model?.context_length === 'number') {
                entry.contextLengths.set(id, model.context_length);
            }
        }
        modelListCache.set(settings.apiUrl, entry);
        return entry;
    } catch (error) {
        if ((error as {name?: string} | undefined)?.name === 'AbortError') {
            throw error;
        }
        logRequestError(error);
        return undefined;
    }
}

/**
 * Модель для запроса: пустое поле модели заменяется на первую доступную из /v1/models.
 * Непустое значение не подменяется - даже если такой модели нет на сервере.
 */
export async function resolveAvailableModel(settings: ChatRequestSettings, signal?: AbortSignal): Promise<string> {
    if (settings.model) {
        return settings.model;
    }

    const list = await fetchModelList(settings, signal);
    const first = list?.ids[0];
    if (first) {
        const logKey = `${settings.apiUrl}|`;
        if (!loggedModelFallbacks.has(logKey)) {
            loggedModelFallbacks.add(logKey);
            Logger.info('openaiClient: модель не задана, использую первую доступную', first);
        }
        return first;
    }

    return settings.model;
}

/**
 * context_length модели из /v1/models (если сервер его отдаёт). Кэш на сессию.
 * Ошибки не кэшируются, чтобы отмена не «залипла» навсегда.
 */
export async function getContextLength(settings: ChatRequestSettings, signal?: AbortSignal): Promise<number | undefined> {
    try {
        const model = await resolveAvailableModel(settings, signal);
        const cacheKey = `${settings.apiUrl}|${model}`;
        if (contextLengthCache.has(cacheKey)) {
            return contextLengthCache.get(cacheKey);
        }

        const list = await fetchModelList(settings, signal);
        const length = list?.contextLengths.get(model);
        if (length !== undefined) {
            contextLengthCache.set(cacheKey, length);
        }
        return length;
    } catch (error) {
        if ((error as {name?: string} | undefined)?.name !== 'AbortError') {
            logRequestError(error);
        }
        return undefined;
    }
}

/** Только для тестов: сбросить кэш лимита контекста */
export function resetContextLengthCache(): void {
    contextLengthCache.clear();
}
