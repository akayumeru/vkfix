import {GlobalConfig, getDefaultValue} from '../../../GlobalConfig';
import {Logger} from '../../../classes/Logger';

/**
 * Консервативная оценка для русского текста: символов на токен.
 * Одна и та же константа используется при обрезке промпта и при клампе
 * бюджета по context_length, чтобы оценки не расходились.
 */
export const CHARS_PER_TOKEN = 2.5;

export interface AutocompleteSettings {
    enabled: boolean;
    apiUrl: string;
    apiKey: string;
    model: string;
    variants: number;
    historyMessages: number;
    maxContextChars: number;
    maxSuggestionTokens: number;
    sendImages: boolean;
    maxImages: number;
    requestExtra: Record<string, unknown>;
}

/**
 * Парсит целое из настройки с зажимом в диапазон.
 * NaN/мусор - fallback.
 */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
    const raw = typeof value === 'number' ? value : parseInt(String(value ?? '').trim(), 10);
    if (!Number.isFinite(raw)) {
        return fallback;
    }

    return Math.min(max, Math.max(min, Math.trunc(raw)));
}

/**
 * Дополнительные поля тела запроса. Невалидный JSON - пустой объект
 * (ошибку логирует вызывающий).
 */
export function parseRequestExtra(raw: unknown, onError?: (message: string) => void): Record<string, unknown> {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return {};
    }

    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }

        onError?.('settings: request-extra должен быть JSON-объектом, поле проигнорировано');
        return {};
    } catch {
        onError?.('settings: невалидный JSON в request-extra, поле проигнорировано');
        return {};
    }
}

/**
 * Бюджет контекста в символах с учётом окна модели.
 * 80% окна - резерв под system/черновик/ответ и токены изображений.
 */
export function computeCharBudget(maxChars: number, contextLength?: number): number {
    if (!contextLength || contextLength <= 0) {
        return Math.min(maxChars, 200000);
    }

    return Math.min(maxChars, Math.floor(contextLength * 0.8 * CHARS_PER_TOKEN));
}

function intSetting(key: string, min: number, max: number): number {
    const fallback = clampInt(getDefaultValue(key, 'text'), min, min, max);
    return clampInt(GlobalConfig.Config.get(key), fallback, min, max);
}

export function readAutocompleteSettings(): AutocompleteSettings {
    const text = (key: string): string => String(GlobalConfig.Config.get(key) ?? '');

    return {
        enabled: GlobalConfig.Config.get('messenger.tab-autocomplete') === true,
        apiUrl: text('messenger.tab-autocomplete.api-url').trim().replace(/\/+$/, ''),
        apiKey: text('messenger.tab-autocomplete.api-key').trim(),
        model: text('messenger.tab-autocomplete.model').trim(),
        variants: intSetting('messenger.tab-autocomplete.variants', 1, 5),
        historyMessages: intSetting('messenger.tab-autocomplete.history-messages', 20, 1000),
        maxContextChars: intSetting('messenger.tab-autocomplete.max-context-chars', 1000, 500000),
        maxSuggestionTokens: intSetting('messenger.tab-autocomplete.max-suggestion-tokens', 16, 1024),
        sendImages: GlobalConfig.Config.get('messenger.tab-autocomplete.send-images') === true,
        maxImages: intSetting('messenger.tab-autocomplete.max-images', 0, 5),
        requestExtra: parseRequestExtra(
            text('messenger.tab-autocomplete.request-extra'),
            message => Logger.warn(message),
        ),
    };
}
