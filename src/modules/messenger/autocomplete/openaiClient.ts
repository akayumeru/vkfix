import {Logger} from '../../../classes/Logger';
import {AutocompleteSettings} from './settings';

export type OpenAiContentPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } };

export interface OpenAiMessage {
    role: 'system' | 'user' | 'assistant';
    content: string | OpenAiContentPart[];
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
 * строковые литералы, не дожидаясь конца ответа.
 */
export function createVariantParser(): { push(chunk: string): string[]; finish(): string[] } {
    const variants: string[] = [];
    let whole = '';
    let started = false;
    let closed = false;
    let inString = false;
    let escaped = false;
    let rawString = '';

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
                                variants.push(value);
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
                } else if (char === ']') {
                    started = false;
                    closed = true;
                }
            }

            return [...variants];
        },

        finish(): string[] {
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

        return value
            .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
            .map(item => item.trim());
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

/**
 * Чистит один вариант: кавычки, повтор черновика в начале.
 */
export function cleanVariant(variant: string, draft: string): string {
    let value = variant.replace(/\r\n/g, '\n').trim();
    if (!value) {
        return '';
    }

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('«') && value.endsWith('»'))) {
        value = value.slice(1, -1).trim();
    }

    if (draft && value.startsWith(draft)) {
        value = value.slice(draft.length).trimStart();
    }

    return value;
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
}

/**
 * Запрос вариантов через OpenAI-совместимый /chat/completions (streaming).
 * Возвращает накопленные варианты; отмена - AbortError.
 */
export async function requestVariants(options: RequestVariantsOptions): Promise<string[]> {
    const {settings, messages, signal, onVariants} = options;
    const url = `${settings.apiUrl}/chat/completions`;

    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (settings.apiKey) {
        headers.Authorization = `Bearer ${settings.apiKey}`;
    }

    const body = {
        model: settings.model,
        messages,
        max_tokens: settings.maxSuggestionTokens,
        temperature: 0.7,
        top_p: 0.9,
        stream: true,
        ...settings.requestExtra,
    };

    const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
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

/**
 * context_length модели из /v1/models (если сервер его отдаёт). Кэш на сессию.
 * Ошибки не кэшируются, чтобы отмена не «залипла» навсегда.
 */
export async function getContextLength(settings: ChatRequestSettings, signal?: AbortSignal): Promise<number | undefined> {
    const cacheKey = `${settings.apiUrl}|${settings.model}`;
    if (contextLengthCache.has(cacheKey)) {
        return contextLengthCache.get(cacheKey);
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
        const entry = list.find((model: {id?: string}) => model?.id === settings.model) ?? list[0];
        const length = typeof entry?.context_length === 'number' ? entry.context_length : undefined;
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
