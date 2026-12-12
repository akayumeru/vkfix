import {Logger} from '../../../classes/Logger';
import type {PhotoSticker} from '../types';
import {getPhotoStickerUrl} from '../photoStickerUtils';
import {BoundedCache} from './chatImages';
import type {ChatMessage} from './chatHistory';
import {isAbortError, withTimeout} from './errors';
import type {GalleryHistoryEvent} from './gallerySuggestions';
import {catalogWordsHint, collectCandidates, parseQueryBatch, SELECTION_PROMPT_CHARS, stickerCaption} from './imageSuggestions';
import {stringListFormat, type OpenAiMessage, type RequestBatch} from './openaiClient';
import {formatChatMessage, trimHistory} from './prompt';

/** Сколько стикеров по истории показываем в галерее */
export const HISTORY_STICKER_LIMIT = 5;
/** Сколько поисковых запросов просим у модели */
export const HISTORY_QUERY_COUNT = 5;
/** Бюджет истории для промпта подбора */
export const HISTORY_PROMPT_CHARS = 6000;
export const HISTORY_QUERY_MAX_TOKENS = 160;
export const HISTORY_SELECTION_MAX_TOKENS = 80;
/** Весь подбор (история + оба батча модели) ограничен по времени */
export const HISTORY_SUGGESTION_TIMEOUT = 30000;
export const CANDIDATES_PER_QUERY = 2;
export const MAX_HISTORY_CANDIDATES = 10;
/** TTL кэша подборов: непустой живёт дольше пустого */
export const HISTORY_CACHE_TTL = 10 * 60 * 1000;
export const HISTORY_EMPTY_CACHE_TTL = 60 * 1000;

/** История чата в стабильном формате промпта, обрезанная по бюджету */
export function formatHistoryForPrompt(messages: ChatMessage[], budgetChars = HISTORY_PROMPT_CHARS): string {
    return trimHistory(messages, budgetChars).messages.map(formatChatMessage).join('\n');
}

/** Первый батч: по истории получить короткие поисковые запросы по каталогу */
export function buildHistoryQueryMessages(
    messages: ChatMessage[],
    queryCount = HISTORY_QUERY_COUNT,
    catalogWords?: string[],
): OpenAiMessage[] {
    return [
        {
            role: 'system',
            content: 'Ты подбираешь фото-стикеры, которыми можно ответить в этом чате. По истории верни до '
                + `${queryCount} коротких поисковых запросов (1-3 слова на русском), `
                + 'по одному на строку JSON-массива строк, без пояснений. '
                + 'Стикер - реакция, поэтому запрос описывает реакцию или эмоцию на последние сообщения '
                + '(смех, удивление, согласие, усталость) или простой предмет из них, '
                + 'а не тему разговора: без брендов, названий и английских слов.'
                + catalogWordsHint(catalogWords),
        },
        {
            role: 'user',
            content: `История чата:\n${formatHistoryForPrompt(messages)}`,
        },
    ];
}

/** Кандидаты по кругу с дедупом по id фото */
export function collectHistoryCandidates(
    queries: Array<string | undefined>,
    search: (query: string, limit: number) => PhotoSticker[],
): PhotoSticker[] {
    return collectCandidates(queries, search, {
        perVariant: CANDIDATES_PER_QUERY,
        maxCandidates: MAX_HISTORY_CANDIDATES,
    }).map(candidate => candidate.sticker);
}

/**
 * Второй батч: ранжированный выбор среди кандидатов. Нумерация с 1,
 * инструкция стоит до длинного списка - обрезка по бюджету режет подписи, а не задание.
 */
export function buildHistorySelectionMessages(
    candidates: PhotoSticker[],
    imageDataUrls: Array<string | undefined> = [],
): OpenAiMessage[] {
    const lines = candidates.map((sticker, index) => `${index + 1}. ${stickerCaption(sticker)}`);
    let text = `Выбери до ${HISTORY_STICKER_LIMIT} подходящих номеров в порядке убывания уместности `
        + 'и верни строго JSON-массив строк с номерами (например, ["3","1"]), без пояснений.\n\n'
        + `Кандидаты:\n${lines.join('\n')}`;

    if (text.length > SELECTION_PROMPT_CHARS) {
        text = `${text.slice(0, SELECTION_PROMPT_CHARS - 1)}…`;
    }

    const withImages = imageDataUrls
        .map((url, index) => ({index, url}))
        .filter((item): item is {index: number; url: string} => Boolean(item.url));

    if (!withImages.length) {
        return [{role: 'user', content: text}];
    }

    const content: Array<{type: 'text'; text: string} | {type: 'image_url'; image_url: {url: string}}> = [
        {type: 'text', text},
    ];
    for (const item of withImages) {
        content.push({type: 'text', text: `Кандидат ${item.index + 1}:`});
        content.push({type: 'image_url', image_url: {url: item.url}});
    }

    return [{role: 'user', content}];
}

/**
 * Все целые из ответа по порядку: валидны только 1..candidateCount, дедуп,
 * обрезка limit. Возвращает 0-based индексы кандидатов.
 */
export function parseRankedSelection(
    raw: string[],
    candidateCount: number,
    limit = HISTORY_STICKER_LIMIT,
): number[] {
    const result: number[] = [];
    const seen = new Set<number>();

    for (const line of raw) {
        for (const match of line.matchAll(/\d+/g)) {
            const value = Number(match[0]);
            if (value < 1 || value > candidateCount || seen.has(value)) {
                continue;
            }

            seen.add(value);
            result.push(value - 1);
            if (result.length >= limit) {
                return result;
            }
        }
    }

    return result;
}

export interface HistorySuggestionDeps {
    requestBatch: RequestBatch;
    searchStickers(query: string, limit: number): PhotoSticker[];
    /** Частые слова подписей каталога (см. catalogWordsHint) */
    catalogWords?: string[];
    loadImage?(url: string, signal: AbortSignal): Promise<string | null>;
}

export interface HistorySuggestionOptions {
    limit?: number;
    queryCount?: number;
}

/**
 * Подбор стикеров по истории: запросы → кандидаты → ранжирование.
 * Ошибки не глотает: оркестратор решает, что кэшировать, а что показать.
 */
export async function suggestHistoryStickers(
    messages: ChatMessage[],
    deps: HistorySuggestionDeps,
    options: HistorySuggestionOptions,
    signal: AbortSignal,
): Promise<PhotoSticker[]> {
    if (!messages.length || signal.aborted) {
        return [];
    }

    const queryCount = options.queryCount ?? HISTORY_QUERY_COUNT;
    const queryRaw = await deps.requestBatch(
        buildHistoryQueryMessages(messages, queryCount, deps.catalogWords),
        HISTORY_QUERY_MAX_TOKENS,
        signal,
        stringListFormat({min: 1, max: queryCount}),
    );
    if (signal.aborted) {
        return [];
    }

    const queries = parseQueryBatch(queryRaw.slice(0, queryCount), queryCount);
    const candidates = collectHistoryCandidates(queries, deps.searchStickers);
    if (!candidates.length) {
        return [];
    }

    let imageDataUrls: Array<string | undefined> = [];
    if (deps.loadImage) {
        const loaded = await Promise.allSettled(candidates.map(candidate =>
            deps.loadImage!(getPhotoStickerUrl(candidate), signal)));
        imageDataUrls = loaded.map(item => item.status === 'fulfilled' ? item.value ?? undefined : undefined);
    }

    if (signal.aborted) {
        return [];
    }

    const limit = options.limit ?? HISTORY_STICKER_LIMIT;
    const selectionRaw = await deps.requestBatch(
        buildHistorySelectionMessages(candidates, imageDataUrls),
        HISTORY_SELECTION_MAX_TOKENS,
        signal,
        stringListFormat({max: limit}, candidates.map((_, index) => String(index + 1))),
    );
    const selected = parseRankedSelection(selectionRaw, candidates.length, limit);

    return selected.map(index => candidates[index]).filter((sticker): sticker is PhotoSticker => sticker !== undefined);
}

export interface HistoryStickerDeps {
    getPeerId(): number | undefined;
    getCatalogVersion(): number;
    canRequest(): boolean;
    readHistory(peerId: number, signal: AbortSignal): Promise<ChatMessage[]>;
    requestBatch: RequestBatch;
    searchStickers(query: string, limit: number): PhotoSticker[];
    getCatalogWords?(): string[];
    loadImage?(url: string, signal: AbortSignal): Promise<string | null>;
    emit(event: GalleryHistoryEvent): void;
    now(): number;
}

export interface HistoryStickerService {
    /** Запуск подбора для текущего peer'а (in-flight для того же peer'а переиспользуется) */
    request(): Promise<void>;
    /** Контракт: ввод/фокус не отменяют подбор по истории */
    invalidate(): void;
    /** Смена peer'а (no-op для того же) или безусловный сброс без аргумента */
    reset(peerId?: number): void;
    /** Удаление кэша и in-flight конкретного peer'а (после отправки стикера) */
    clearPeer(peerId: number): void;
}

interface CacheEntry {
    signature: string;
    catalogVersion: number;
    stickers: PhotoSticker[];
    at: number;
    ttl: number;
}

/** Сервис подбора по истории: кэш, поколения запросов и отмена - вне DOM */
export function createHistoryStickerService(deps: HistoryStickerDeps): HistoryStickerService {
    const cache = new BoundedCache<CacheEntry>(5);
    let requestSeq = 0;
    let currentPeerId: number | undefined;
    let inFlight: {peerId: number; controller: AbortController; promise: Promise<void>} | null = null;

    async function run(peerId: number, requestId: number, signal: AbortSignal): Promise<void> {
        let stickers: PhotoSticker[] = [];
        /** Есть ли окончательный результат: при ошибке/отмене список не трогаем */
        let completed = false;
        const scope = withTimeout(signal, HISTORY_SUGGESTION_TIMEOUT, () => {
            Logger.warn('historyStickers: подбор по истории не успел за 30 с');
        });

        try {
            const history = await deps.readHistory(peerId, scope.signal);
            if (scope.signal.aborted) {
                return;
            }

            if (!history.length) {
                completed = true;
                return;
            }

            // История по возрастанию времени: подпись - последнее сообщение и длина
            const signature = `${history[history.length - 1].id}:${history.length}`;
            const catalogVersion = deps.getCatalogVersion();
            const cached = cache.get(String(peerId));

            if (cached
                && cached.signature === signature
                && cached.catalogVersion === catalogVersion
                && deps.now() - cached.at < cached.ttl) {
                stickers = cached.stickers;
                completed = true;
                return;
            }

            stickers = await suggestHistoryStickers(history, {
                requestBatch: deps.requestBatch,
                searchStickers: deps.searchStickers,
                catalogWords: deps.getCatalogWords?.(),
                loadImage: deps.loadImage,
            }, {}, scope.signal);

            if (scope.signal.aborted) {
                return;
            }

            completed = true;
            cache.set(String(peerId), {
                signature,
                catalogVersion,
                stickers,
                at: deps.now(),
                ttl: stickers.length ? HISTORY_CACHE_TTL : HISTORY_EMPTY_CACHE_TTL,
            });
        } catch (error) {
            if (!isAbortError(error)) {
                Logger.warn('historyStickers: не удалось подобрать стикеры по истории', error);
            }
            return;
        } finally {
            scope.clear();
            // Отменённый или устаревший запрос не трогает индикатор нового
            if (requestId === requestSeq) {
                deps.emit({peerId, requestId, loading: false, ...(completed ? {stickers} : {})});
            }
        }
    }

    function request(): Promise<void> {
        const peerId = deps.getPeerId();
        if (peerId === undefined) {
            return Promise.resolve();
        }

        if (!deps.canRequest()) {
            // Тихо выходим, но не оставляем индикатор висеть
            deps.emit({peerId, requestId: requestSeq, loading: false});
            return Promise.resolve();
        }

        if (inFlight && inFlight.peerId === peerId && !inFlight.controller.signal.aborted) {
            return inFlight.promise;
        }

        if (inFlight) {
            inFlight.controller.abort();
        }

        currentPeerId = peerId;
        const requestId = ++requestSeq;
        const controller = new AbortController();
        deps.emit({peerId, requestId, loading: true});

        const promise = run(peerId, requestId, controller.signal);
        inFlight = {peerId, controller, promise};
        void promise.finally(() => {
            // Удаляем только свою запись: новый запрос мог уже заменить её
            if (inFlight?.promise === promise) {
                inFlight = null;
            }
        });

        return promise;
    }

    function invalidate(): void {
        // Подбор по истории не привязан к черновику - ввод и focusout его не отменяют
    }

    function reset(peerId?: number): void {
        if (peerId !== undefined && peerId === currentPeerId) {
            return;
        }

        if (inFlight) {
            inFlight.controller.abort();
            inFlight = null;
        }

        currentPeerId = peerId;
        requestSeq++;
        deps.emit({reset: true, requestId: requestSeq, loading: false, stickers: []});
    }

    function clearPeer(peerId: number): void {
        cache.delete(String(peerId));
        if (inFlight?.peerId === peerId) {
            inFlight.controller.abort();
            inFlight = null;
            requestSeq++;
            // Завершаем индикатор: отменённый запрос сам loading уже не снимет
            deps.emit({peerId, requestId: requestSeq, loading: false});
        }
    }

    return {request, invalidate, reset, clearPeer};
}
