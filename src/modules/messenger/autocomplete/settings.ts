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
    /** Показывать текстовые варианты (карточки и ghost); без них лента - только фото-стикеры */
    textVariants: boolean;
    apiUrl: string;
    apiKey: string;
    model: string;
    variants: number;
    historyMessages: number;
    maxContextChars: number;
    maxSuggestionTokens: number;
    sendImages: boolean;
    maxImages: number;
    imageSuggestions: boolean;
    maxImageSuggestions: number;
    /** Открывать панель вариантов автоматически, без Ctrl+Shift+Space */
    autoPanel: boolean;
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

/** Текстовая настройка: boolean из старого хранилища не превращаем в "true" */
function textSetting(key: string, allowEmpty = false): string {
    const value = GlobalConfig.Config.get(key);
    const text = typeof value === 'string' ? value : String(getDefaultValue(key, 'text') ?? '');

    // Пустая строка для обязательной настройки - это то же, что её отсутствие
    if (!allowEmpty && !text.trim()) {
        return String(getDefaultValue(key, 'text') ?? '');
    }

    return text;
}

/** Checkbox-настройка: true или строка "true" из старого хранилища */
function boolSetting(key: string): boolean {
    const value = GlobalConfig.Config.get(key);
    return value === true || value === 'true';
}

export function readAutocompleteSettings(): AutocompleteSettings {
    return {
        // Главная галочка «Подсказки нейросети»; что показывать - опции текста и фото-стикеров
        enabled: boolSetting('messenger.tab-autocomplete'),
        textVariants: boolSetting('messenger.tab-autocomplete.text-variants'),
        apiUrl: textSetting('messenger.tab-autocomplete.api-url').trim().replace(/\/+$/, ''),
        apiKey: textSetting('messenger.tab-autocomplete.api-key', true).trim(),
        model: textSetting('messenger.tab-autocomplete.model', true).trim(),
        variants: intSetting('messenger.tab-autocomplete.variants', 1, 5),
        historyMessages: intSetting('messenger.tab-autocomplete.history-messages', 20, 1000),
        maxContextChars: intSetting('messenger.tab-autocomplete.max-context-chars', 1000, 500000),
        maxSuggestionTokens: intSetting('messenger.tab-autocomplete.max-suggestion-tokens', 16, 1024),
        sendImages: boolSetting('messenger.tab-autocomplete.send-images'),
        maxImages: intSetting('messenger.tab-autocomplete.max-images', 0, 5),
        imageSuggestions: boolSetting('messenger.tab-autocomplete.image-suggestions'),
        maxImageSuggestions: intSetting('messenger.tab-autocomplete.max-image-suggestions', 0, 5),
        autoPanel: boolSetting('messenger.tab-autocomplete.auto-panel'),
        requestExtra: parseRequestExtra(
            textSetting('messenger.tab-autocomplete.request-extra'),
            message => Logger.warn(message),
        ),
    };
}
