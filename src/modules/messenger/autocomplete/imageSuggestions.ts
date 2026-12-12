import {stringListFormat, type OpenAiMessage, type RequestBatch} from './openaiClient';
import type {PhotoSticker} from '../types';
import {getPhotoStickerUrl} from '../photoStickerUtils';
import {Logger} from '../../../classes/Logger';

/** Минимум, который нужен от варианта: текст без тега и стабильный ключ */
export interface SuggestableVariant {
    variantKey: string;
    text: string;
}

export interface StickerCandidate {
    variantIndex: number;
    sticker: PhotoSticker;
}

export interface ImageSuggestionDeps {
    requestBatch: RequestBatch;
    searchStickers(query: string, limit: number): PhotoSticker[];
    /** Частые слова подписей каталога: модель берёт запросы из них, а не придумывает темы */
    catalogWords?: string[];
    /** Загрузить уменьшенную картинку (только при send-images) */
    loadImage?(url: string, signal: AbortSignal): Promise<string | null>;
}

export interface ImageSuggestionOptions {
    maxImages: number;
    perVariant?: number;
    maxCandidates?: number;
}

/** Кандидатов на весь ответ и на один вариант */
export const MAX_CANDIDATES = 8;
export const CANDIDATES_PER_VARIANT = 2;

/** Промпт выбора ограничен, чтобы не раздувать контекст */
export const SELECTION_PROMPT_CHARS = 8000;

/** Токены батчей: запрос ключевых слов и выбор кандидата */
export const QUERY_MAX_TOKENS = 120;
export const SELECTION_MAX_TOKENS = 60;

/** Бюджет времени на всю фазу картинок */
export const IMAGE_SUGGESTION_TIMEOUT = 30000;

/**
 * Разбор батча ключевых слов: по строке на вариант, `"-"`/пусто/мусор - картинка не нужна.
 * Модель иногда отвечает отдельным массивом на каждый вариант - тогда строк больше, чем
 * вариантов, и группы разбираются как «первая строка группы» (см. тест).
 */
export function parseQueryBatch(raw: string[], variantsCount: number): Array<string | undefined> {
    const perVariant = variantsCount > 0 && raw.length > variantsCount && raw.length % variantsCount === 0
        ? raw.length / variantsCount
        : 1;

    return Array.from({length: variantsCount}, (_, index) => {
        const line = (raw[index * perVariant] ?? '')
            .replace(/^[\s"'«]+|[\s"'»]+$/g, '')
            .trim();

        if (!line || line === '-' || line === '—' || line === '–') {
            return undefined;
        }

        return line.slice(0, 200);
    });
}

/**
 * Разбор выбора картинок: по строке на вариант, в строке - глобальный номер кандидата
 * или `"-"`. Кандидаты идут по кругу (см. collectCandidates), поэтому номер проверяется
 * по варианту самого кандидата, а не по диапазону: чужой номер отбрасывается.
 */
export function parseSelectionBatch(
    raw: string[],
    candidates: StickerCandidate[],
    variantsCount: number,
): Array<number | undefined> {
    return Array.from({length: variantsCount}, (_, variantIndex) => {
        const match = /^\s*(\d+)\s*[.)]?\s*$/.exec(raw[variantIndex] ?? '');
        const index = match ? Number(match[1]) : undefined;
        return index !== undefined && candidates[index]?.variantIndex === variantIndex ? index : undefined;
    });
}

/**
 * Кандидаты по кругу: сначала по одному на вариант, потом вторые, пока не наберётся лимит.
 * Дубли по id фотографии отбрасываются.
 */
export function collectCandidates(
    queries: Array<string | undefined>,
    search: (query: string, limit: number) => PhotoSticker[],
    options: {perVariant?: number; maxCandidates?: number} = {},
): StickerCandidate[] {
    const perVariant = options.perVariant ?? CANDIDATES_PER_VARIANT;
    const maxCandidates = options.maxCandidates ?? MAX_CANDIDATES;
    const found = queries.map(query => query ? search(query, perVariant) : []);
    const seen = new Set<number>();
    const result: StickerCandidate[] = [];

    for (let round = 0; round < perVariant && result.length < maxCandidates; round++) {
        for (let variantIndex = 0; variantIndex < found.length && result.length < maxCandidates; variantIndex++) {
            const sticker = found[variantIndex][round];
            if (!sticker || seen.has(sticker.photo.id)) {
                continue;
            }

            seen.add(sticker.photo.id);
            result.push({variantIndex, sticker});
        }
    }

    return result;
}

function normalizeVariantText(text: string): string {
    return text.trim().replace(/\s+/g, ' ').slice(0, 300);
}

export function stickerCaption(sticker: PhotoSticker): string {
    return sticker.suggestions.join(', ').slice(0, 200);
}

/** Словарь каталога в промпте запросов: поиск находит только слова из подписей стикеров */
export function catalogWordsHint(words: string[] = []): string {
    return words.length
        ? ` Подписи стикеров в каталоге чаще всего содержат слова: ${words.join(', ')}. Бери слова отсюда.`
        : '';
}

/** Запрос ключевых слов: строго массив строк по числу вариантов */
export function buildQueryMessages(variants: SuggestableVariant[], catalogWords?: string[]): OpenAiMessage[] {
    const lines = variants.map((variant, index) => `${index + 1}. ${normalizeVariantText(variant.text)}`);

    return [
        {
            role: 'system',
            content: 'Ты подбираешь картинку-стикер к вариантам ответа в чате. '
                + 'Стикер - реакция на сообщение, поэтому подходит почти к любому живому ответу. '
                + 'Для каждого варианта верни 2-4 ключевых слова для поиска по каталогу стикеров: '
                + 'эмоцию или реакцию (смех, удивление, согласие, грусть) и главный предмет. '
                + '"-" - только для сухих деловых фраз, где стикер неуместен. '
                + `Строго JSON-массив строк, по одной на вариант (${variants.length}), без пояснений.`
                + catalogWordsHint(catalogWords),
        },
        {
            role: 'user',
            content: `Варианты:\n${lines.join('\n')}`,
        },
    ];
}

/**
 * Запрос выбора: нумерованные кандидаты с подписями, при send-images - с картинками.
 * Длинный список подписей обрезается по бюджету.
 */
export function buildSelectionMessages(
    candidates: StickerCandidate[],
    variants: SuggestableVariant[],
    imageDataUrls: Array<string | undefined> = [],
): OpenAiMessage[] {
    const variantLines = variants.map((variant, index) => `${index + 1}. ${normalizeVariantText(variant.text)}`);
    const candidateLines = candidates.map((candidate, index) =>
        `${index}. вариант ${candidate.variantIndex + 1}: ${stickerCaption(candidate.sticker)}`);

    let text = `Варианты ответа:\n${variantLines.join('\n')}\n\n`
        + `Кандидаты:\n${candidateLines.join('\n')}\n\n`
        + `Для каждого варианта (1..${variants.length}) выбери номер кандидата этого варианта, `
        + 'который подходит по смыслу или настроению; "-" - только если ни один не подходит. '
        + 'Строго JSON-массив строк, по одной на вариант, без пояснений.';

    if (text.length > SELECTION_PROMPT_CHARS) {
        text = `${text.slice(0, SELECTION_PROMPT_CHARS - 1)}…`;
    }

    const withImages = candidates
        .map((candidate, index) => ({index, url: imageDataUrls[index]}))
        .filter((item): item is {index: number; url: string} => Boolean(item.url));

    if (!withImages.length) {
        return [{role: 'user', content: text}];
    }

    const content: Array<{type: 'text'; text: string} | {type: 'image_url'; image_url: {url: string}}> = [
        {type: 'text', text},
    ];
    for (const item of withImages) {
        content.push({type: 'text', text: `Кандидат ${item.index}:`});
        content.push({type: 'image_url', image_url: {url: item.url}});
    }

    return [{role: 'user', content}];
}

/**
 * Картинки к вариантам: ключевые слова → поиск по каталогу → выбор модели.
 * Ошибки и отмена наружу не пробрасываются: текстовые варианты важнее.
 */
export async function suggestImages(
    variants: SuggestableVariant[],
    deps: ImageSuggestionDeps,
    options: ImageSuggestionOptions,
    signal: AbortSignal,
): Promise<Map<string, PhotoSticker>> {
    const result = new Map<string, PhotoSticker>();
    if (!variants.length || options.maxImages <= 0) {
        return result;
    }

    const queryRaw = await deps.requestBatch(
        buildQueryMessages(variants, deps.catalogWords),
        QUERY_MAX_TOKENS,
        signal,
        stringListFormat({min: variants.length, max: variants.length}),
    );
    const queries = parseQueryBatch(queryRaw, variants.length);
    const candidates = collectCandidates(queries, deps.searchStickers, {
        perVariant: options.perVariant,
        maxCandidates: options.maxCandidates,
    });
    Logger.info('imageSuggestions: ключевые слова и кандидаты', {
        queryRaw,
        queries,
        candidates: candidates.map(candidate => [candidate.variantIndex, stickerCaption(candidate.sticker)]),
    });
    if (!candidates.length) {
        return result;
    }

    let imageDataUrls: Array<string | undefined> = [];
    if (deps.loadImage) {
        const loaded = await Promise.allSettled(candidates.map(candidate =>
            deps.loadImage!(getPhotoStickerUrl(candidate.sticker), signal)));
        imageDataUrls = loaded.map(item => item.status === 'fulfilled' ? item.value ?? undefined : undefined);
    }

    if (signal.aborted) {
        return result;
    }

    const selectionRaw = await deps.requestBatch(
        buildSelectionMessages(candidates, variants, imageDataUrls),
        SELECTION_MAX_TOKENS,
        signal,
        stringListFormat(
            {min: variants.length, max: variants.length},
            ['-', ...candidates.map((_, index) => String(index))],
        ),
    );
    const selected = parseSelectionBatch(selectionRaw, candidates, variants.length);

    selected.forEach((candidateIndex, variantIndex) => {
        if (candidateIndex !== undefined && result.size < options.maxImages) {
            result.set(variants[variantIndex].variantKey, candidates[candidateIndex].sticker);
        }
    });

    Logger.info('imageSuggestions: выбор модели', {selectionRaw, selected, found: result.size});
    return result;
}
