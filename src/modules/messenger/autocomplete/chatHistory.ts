import {APIInteractor} from '../../../classes/ApiInteractor';
import {Logger} from '../../../classes/Logger';
import {getComposerText} from '../composerText';
import {abortError, isAbortError} from './errors';

/**
 * Единое представление сообщения из любого источника (Redux-стор VK,
 * messages.getHistory, DOM). Поля нормализованы, чтобы адаптеры и
 * потребители не знали о различиях форматов.
 */
export interface ChatAttachment {
    type: string;
    url?: string;
    caption?: string;
}

export interface ChatMessage {
    /** Стабильный ключ дедупликации: cmid / conversation_message_id / dom-index */
    id: string;
    /** Сырой id сообщения VK API - только для курсора пагинации */
    apiId?: number;
    authorId?: number;
    authorName: string;
    sentAtMs: number;
    isOut: boolean;
    text: string;
    attachments: ChatAttachment[];
    reply?: string;
}

export interface ChatContext {
    messages: ChatMessage[];
    title?: string;
    /** Имя владельца аккаунта и его id: модель отличает пользователя от собеседников */
    ownerName?: string;
    ownerId?: number;
}

const ATTACHMENT_LABELS: Record<string, string> = {
    photo: 'фото',
    sticker: 'стикер',
    video: 'видео',
    audio: 'аудио',
    audio_message: 'голосовое',
    audioPlaylists: 'аудио',
    doc: 'файл',
    wall: 'запись',
    link: 'ссылка',
    gift: 'подарок',
};

/** Единая таблица типов вложений для адаптеров и форматтера промпта */
export function attachmentLabel(type: string): string {
    return ATTACHMENT_LABELS[type] ?? type;
}

function toMillis(value: unknown): number | undefined {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) {
        return undefined;
    }

    // VK API отдаёт секунды, стор - миллисекунды
    return numeric < 1e12 ? numeric * 1000 : numeric;
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function textFromChunks(chunks: unknown): string {
    if (!Array.isArray(chunks)) {
        return '';
    }

    return chunks
        .map(chunk => {
            const record = toRecord(chunk);
            return typeof record?.text === 'string' ? record.text : '';
        })
        .join('');
}

function peerName(peer: unknown): string | undefined {
    const record = toRecord(peer);
    if (!record) {
        return undefined;
    }

    switch (record.kind) {
        case 'User': {
            const name = [record.firstName, record.lastName].filter(part => typeof part === 'string' && part).join(' ');
            return name || undefined;
        }
        case 'Group':
            return typeof record.name === 'string' ? record.name : undefined;
        case 'Chat':
            return typeof record.title === 'string' ? record.title : undefined;
        default:
            return undefined;
    }
}

function lookupPeer(peers: unknown, id: unknown): unknown {
    if (typeof id !== 'number') {
        return undefined;
    }

    if (peers instanceof Map) {
        return peers.get(id);
    }

    const record = toRecord(peers);
    return record ? record[id] : undefined;
}

function pickSizeUrl(sizes: unknown): string | undefined {
    if (sizes instanceof Map) {
        for (const key of ['o', 'm', 's']) {
            const size = sizes.get(key);
            const url = toRecord(size)?.url;
            if (typeof url === 'string') {
                return url;
            }
        }

        for (const size of sizes.values()) {
            const url = toRecord(size)?.url;
            if (typeof url === 'string') {
                return url;
            }
        }

        return undefined;
    }

    if (Array.isArray(sizes)) {
        const sorted = [...sizes].sort((a, b) => {
            const widthA = Number(toRecord(a)?.width ?? 0);
            const widthB = Number(toRecord(b)?.width ?? 0);
            return widthB - widthA;
        });
        const url = toRecord(sorted[0])?.url;
        return typeof url === 'string' ? url : undefined;
    }

    return undefined;
}

function storeAttachments(attaches: unknown): ChatAttachment[] {
    const record = toRecord(attaches);
    if (!record) {
        return [];
    }

    const result: ChatAttachment[] = [];

    for (const [key, value] of Object.entries(record)) {
        if (key === 'photos' && value && typeof value === 'object') {
            for (const photo of Object.values(value as Record<string, unknown>)) {
                const photoRecord = toRecord(photo);
                const url = pickSizeUrl(photoRecord?.sizes)
                    ?? (typeof photoRecord?.originalImage === 'string' ? photoRecord.originalImage : undefined);
                result.push({
                    type: 'photo',
                    url,
                    caption: typeof photoRecord?.caption === 'string' ? photoRecord.caption : undefined,
                });
            }
            continue;
        }

        result.push(storeAttachment(key, toRecord(value)));
    }

    return result;
}

/**
 * Вложение стора, кроме фото. Новые вложения лежат под числовыми ключами с полем kind;
 * у голосового в transcription.text - расшифровка VK, она и есть его смысл для модели.
 */
function storeAttachment(key: string, value: Record<string, unknown> | undefined): ChatAttachment {
    if (value?.kind === 'Voice') {
        const text = toRecord(value.transcription)?.text;
        return {type: 'audio_message', caption: typeof text === 'string' && text.trim() ? text.trim() : undefined};
    }

    return {type: typeof value?.kind === 'string' ? value.kind.toLowerCase() : key};
}

function apiAttachment(raw: unknown): ChatAttachment | undefined {
    const record = toRecord(raw);
    const type = typeof record?.type === 'string' ? record.type : undefined;
    if (!record || !type) {
        return undefined;
    }

    switch (type) {
        case 'photo': {
            const photo = toRecord(record.photo);
            return {
                type,
                url: pickSizeUrl(photo?.sizes),
                caption: typeof photo?.text === 'string' && photo.text ? photo.text : undefined,
            };
        }
        case 'video': {
            const video = toRecord(record.video);
            return {type, caption: typeof video?.title === 'string' ? video.title : undefined};
        }
        case 'audio': {
            const audio = toRecord(record.audio);
            const title = [audio?.artist, audio?.title].filter(part => typeof part === 'string' && part).join(' - ');
            return {type, caption: title || undefined};
        }
        case 'doc': {
            const doc = toRecord(record.doc);
            return {type, caption: typeof doc?.title === 'string' ? doc.title : undefined};
        }
        case 'audio_message': {
            const transcript = toRecord(record.audio_message)?.transcript;
            return {type, caption: typeof transcript === 'string' && transcript.trim() ? transcript.trim() : undefined};
        }
        case 'link': {
            const link = toRecord(record.link);
            return {type, caption: typeof link?.title === 'string' ? link.title : undefined};
        }
        default:
            return {type};
    }
}

function storeReply(raw: unknown, peers: unknown): string | undefined {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }

    const text = textFromChunks(record.chunks);
    const author = record.isOut ? 'Я' : peerName(lookupPeer(peers, record.authorId));
    const joined = [author, text].filter(Boolean).join(': ');

    return joined || undefined;
}

function apiReply(raw: unknown, profiles: unknown, groups: unknown): string | undefined {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }

    const text = typeof record.text === 'string' ? record.text : '';
    const author = entityName(record.from_id, profiles, groups);
    const joined = [author, text].filter(Boolean).join(': ');

    return joined || undefined;
}

function entityName(id: unknown, profiles: unknown, groups: unknown): string | undefined {
    const list = Array.isArray(profiles) ? profiles : [];
    const groupsList = Array.isArray(groups) ? groups : [];
    const numeric = Number(id);

    if (numeric < 0) {
        const group = groupsList.map(toRecord).find(record => Number(record?.id) === Math.abs(numeric));
        return typeof group?.name === 'string' ? group.name : undefined;
    }

    const profile = list.map(toRecord).find(record => Number(record?.id) === numeric);
    if (!profile) {
        return undefined;
    }

    const name = [profile.first_name, profile.last_name].filter(part => typeof part === 'string' && part).join(' ');
    return name || undefined;
}

/**
 * Адаптер сообщения из Redux-стора VK.
 */
export function fromStoreItem(raw: unknown, peers?: unknown): ChatMessage | undefined {
    const item = toRecord(raw);
    const cmid = item?.cmid;
    if (!item || typeof cmid !== 'number') {
        return undefined;
    }

    const text = textFromChunks(item.chunks);
    const attachments = storeAttachments(item.attaches);
    const reply = storeReply(item.replyMessage, peers);
    if (!text && attachments.length === 0 && !reply) {
        return undefined;
    }

    const isOut = Boolean(item.isOut);
    const authorName = isOut ? 'Я' : peerName(lookupPeer(peers, item.authorId)) ?? 'Собеседник';

    return {
        id: `vk:${item.peerId ?? 0}:${cmid}`,
        authorId: typeof item.authorId === 'number' ? item.authorId : undefined,
        authorName,
        sentAtMs: toMillis(item.sentAt) ?? 0,
        isOut,
        text,
        attachments,
        reply,
    };
}

/**
 * Адаптер сообщения из messages.getHistory.
 */
export function fromApiItem(raw: unknown, profiles?: unknown, groups?: unknown): ChatMessage | undefined {
    const item = toRecord(raw);
    const cmid = item?.conversation_message_id ?? item?.cmid;
    if (!item || typeof cmid !== 'number') {
        return undefined;
    }

    const text = typeof item.text === 'string' ? item.text : '';
    const attachments = Array.isArray(item.attachments)
        ? item.attachments.map(apiAttachment).filter((attachment): attachment is ChatAttachment => attachment !== undefined)
        : [];
    const reply = apiReply(item.reply_message, profiles, groups);
    if (!text && attachments.length === 0 && !reply) {
        return undefined;
    }

    const isOut = Boolean(item.out);

    return {
        id: `vk:${item.peer_id ?? 0}:${cmid}`,
        apiId: typeof item.id === 'number' ? item.id : undefined,
        authorId: typeof item.from_id === 'number' ? item.from_id : undefined,
        authorName: isOut ? 'Я' : entityName(item.from_id, profiles, groups) ?? 'Собеседник',
        sentAtMs: toMillis(item.date) ?? 0,
        isOut,
        text,
        attachments,
        reply,
    };
}

/**
 * Адаптер отрисованного сообщения из DOM (запасной источник).
 */
export function fromDom(block: Element, index: number): ChatMessage | undefined {
    const message = block.querySelector('.ConvoMessage') ?? block;
    const isOut = message.classList.contains('ConvoMessage--out');
    const author = message.querySelector('.ConvoMessage__authorName')?.textContent?.trim();
    const textEl = message.querySelector('.ConvoMessage__text') as HTMLElement | null;
    const text = getComposerText(textEl);
    const reply = message.querySelector('.ConvoMessage__reply')?.textContent?.trim() || undefined;

    const attachments: ChatAttachment[] = [];
    const roots = message.querySelectorAll('.ConvoMessage__attachments, .ConvoMessage__mediaAttachments');
    const seen = new Set<string>();
    roots.forEach(root => {
        root.querySelectorAll('img').forEach(img => {
            if (img.closest('.Emoji')) {
                return;
            }

            const url = (img as HTMLImageElement).currentSrc || (img as HTMLImageElement).src;
            if (!url || seen.has(url)) {
                return;
            }

            seen.add(url);
            attachments.push({type: 'photo', url, caption: (img as HTMLImageElement).alt || undefined});
        });

        root.querySelectorAll('.AttachmentCell__headline').forEach(headline => {
            const caption = headline.textContent?.trim();
            if (caption) {
                attachments.push({type: 'attach', caption});
            }
        });
    });

    if (!text && attachments.length === 0 && !reply) {
        return undefined;
    }

    return {
        id: `dom:${index}`,
        authorName: isOut ? 'Я' : author || 'Собеседник',
        sentAtMs: index,
        isOut,
        text,
        attachments,
        reply,
    };
}

/**
 * Слияние источников: более поздний список приоритетнее при равном id/времени.
 * Сортировка по времени, чтобы порядок не зависел от порядка страниц API.
 */
export function mergeMessages(...lists: ChatMessage[][]): ChatMessage[] {
    const byId = new Map<string, ChatMessage>();

    for (const list of lists) {
        for (const message of list) {
            const previous = byId.get(message.id);
            if (!previous || message.sentAtMs >= previous.sentAtMs) {
                byId.set(message.id, message);
            }
        }
    }

    return [...byId.values()].sort(compareMessages);
}

/** Числовые части id: «vk:5:10» → [5, 10] */
function idParts(id: string): number[] {
    return id.split(/\D+/).filter(Boolean).map(Number).filter(Number.isFinite);
}

/** Порядок сообщений: по времени, при равенстве - численно по id (10 после 9) */
export function compareMessages(a: ChatMessage, b: ChatMessage): number {
    if (a.sentAtMs !== b.sentAtMs) {
        return a.sentAtMs - b.sentAtMs;
    }

    const left = idParts(a.id);
    const right = idParts(b.id);
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
        const diff = (left[index] ?? 0) - (right[index] ?? 0);
        if (diff) {
            return diff;
        }
    }

    return a.id.localeCompare(b.id);
}

interface VkStoreState {
    convos?: unknown;
    peers?: unknown;
    ownerId?: unknown;
}

type VkStore = NonNullable<Awaited<typeof MECommonContext>>['store'];

/**
 * Redux-стор VK или undefined. MECommonContext - Promise|undefined,
 * поэтому доступ асинхронный, с таймаутом и защитой от исключений.
 */
async function getVkStore(): Promise<VkStore | undefined> {
    if (typeof MECommonContext === 'undefined') {
        return undefined;
    }

    try {
        const store = (await withTimeout(MECommonContext, 1500))?.store;
        return typeof store?.getState === 'function' ? store : undefined;
    } catch (error) {
        Logger.info('chatHistory: стор VK недоступен', error);
        return undefined;
    }
}

async function getVkState(): Promise<VkStoreState | undefined> {
    return (await getVkStore())?.getState() as VkStoreState | undefined;
}

/** Последний подтверждённый cmid диалога: меняется, когда сообщение отправлено или пришло */
export function lastConfirmedCmid(convos: unknown, peerId: number): number | undefined {
    const convo = convos instanceof Map ? convos.get(peerId) : undefined;
    const confirmed = toRecord(toRecord(convo)?.history)?.confirmed;
    if (!Array.isArray(confirmed)) {
        return undefined;
    }

    const cmid = toRecord(toRecord(confirmed.findLast(patch => toRecord(patch)?.kind === 'Node'))?.item)?.cmid;
    return typeof cmid === 'number' ? cmid : undefined;
}

/**
 * Следит за новыми сообщениями открытого диалога. Стор VK уведомляет на каждый dispatch
 * (набор текста, онлайн, реакции), поэтому сравнивается только последний cmid.
 * Смена диалога сама по себе не считается новым сообщением.
 */
export async function watchHistory(getPeerId: () => number | undefined, onChange: () => void): Promise<void> {
    if (typeof MECommonContext === 'undefined') {
        return;
    }

    // Фоновая подписка ждёт стор без таймаута: на медленной загрузке VK он появляется позже 1,5 с
    const store = await MECommonContext.then(context => context?.store, () => undefined);
    if (typeof store?.subscribe !== 'function') {
        Logger.info('chatHistory: стор VK без subscribe - новые сообщения не отслеживаются');
        return;
    }

    let peerId = getPeerId();
    let cmid = peerId === undefined ? undefined : lastConfirmedCmid(store.getState().convos, peerId);
    store.subscribe(() => {
        const nextPeerId = getPeerId();
        const nextCmid = nextPeerId === undefined ? undefined : lastConfirmedCmid(store.getState().convos, nextPeerId);
        const changed = nextPeerId === peerId && nextCmid !== cmid;
        peerId = nextPeerId;
        cmid = nextCmid;
        if (changed) {
            Logger.info('chatHistory: новое сообщение в диалоге', {peerId, cmid});
            onChange();
        }
    });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

/**
 * Сообщения из уже загруженного Redux-стора VK (последние отрисованные/загруженные).
 */
export async function readFromStore(peerId: number): Promise<ChatContext | undefined> {
    const state = await getVkState();
    if (!state) {
        return undefined;
    }

    const peers = state.peers;
    const title = peerName(peers instanceof Map ? peers.get(peerId) : undefined);
    const rawOwnerId = Number(state.ownerId);
    const ownerId = Number.isFinite(rawOwnerId) ? rawOwnerId : undefined;
    // Имя владельца из peers; без имени - id строкой (пользователь: «ну или по ID можно ещё»)
    const ownerName = peerName(lookupPeer(peers, ownerId))
        ?? (ownerId !== undefined ? String(ownerId) : undefined);

    const convos = state.convos;
    const convo = convos instanceof Map ? convos.get(peerId) : undefined;
    const history = toRecord(toRecord(convo)?.history);
    const confirmed = history?.confirmed;
    if (!Array.isArray(confirmed)) {
        // Сообщений ещё нет, но владельца уже знаем: легенда в промпте не потеряет имя
        return {messages: [], title, ownerName, ownerId};
    }

    const messages: ChatMessage[] = [];
    for (const patch of confirmed) {
        const record = toRecord(patch);
        if (record?.kind !== 'Node') {
            continue;
        }

        const message = fromStoreItem(record.item, state.peers);
        if (message) {
            messages.push(message);
        }
    }

    return {messages, title, ownerName, ownerId};
}

/**
 * Запасной сбор из DOM: только отрисованные сообщения.
 */
export function readFromDom(root?: ParentNode): ChatContext | undefined {
    if (typeof document === 'undefined') {
        return undefined;
    }

    const scope = root ?? document;
    const blocks = [...scope.querySelectorAll('.ConvoHistory__messageBlock')];
    if (!blocks.length) {
        return undefined;
    }

    const messages = blocks
        .map((block, index) => fromDom(block, index))
        .filter((message): message is ChatMessage => message !== undefined);
    const title = scope.querySelector('.ConvoTitle__title')?.textContent?.trim();

    return {messages, title};
}

export interface HistoryApiPage {
    items?: unknown[];
    profiles?: unknown[];
    groups?: unknown[];
    count?: number;
}

export interface HistoryApi {
    getHistory(params: {
        peerId: number;
        count: number;
        startMessageId?: number;
        signal?: AbortSignal;
    }): Promise<HistoryApiPage>;
}

export const vkHistoryApi: HistoryApi = {
    async getHistory({peerId, count, startMessageId, signal}) {
        const data: Record<string, string | number> = {peer_id: peerId, count};
        if (startMessageId !== undefined) {
            data.start_message_id = startMessageId;
        }

        const result = await APIInteractor.callApi({method: 'messages.getHistory', data, signal});
        if (result?.error) {
            Logger.error('chatHistory: VK API вернул ошибку истории', result.error);
            throw new Error(`VK API error: ${result.error.error_msg ?? result.error.error_code ?? 'unknown'}`);
        }

        return (result?.response ?? {}) as HistoryApiPage;
    },
};

interface HistoryCacheEntry {
    messages: ChatMessage[];
    nextCursor?: number;
    fetchedAt: number;
    title?: string;
}

const HISTORY_CACHE_TTL = 10 * 60 * 1000;
const HISTORY_CACHE_LIMIT = 5;
const HISTORY_PAGE_SIZE = 200;

const historyCache = new Map<number, HistoryCacheEntry>();
/** Одна загрузка на peer: фоновый prefetch и запрос подсказки не дублируют страницы */
const inFlightPrefetch = new Map<number, {promise: Promise<HistoryCacheEntry>; signal?: AbortSignal}>();

/** Сброс кэша (тесты, смена аккаунта) */
export function resetHistoryCache(): void {
    historyCache.clear();
    inFlightPrefetch.clear();
}

function getCached(peerId: number): HistoryCacheEntry | undefined {
    const entry = historyCache.get(peerId);
    if (!entry) {
        return undefined;
    }

    // LRU: свежеиспользованный - в конец
    historyCache.delete(peerId);
    historyCache.set(peerId, entry);
    return entry;
}

function saveCached(peerId: number, entry: HistoryCacheEntry): void {
    historyCache.delete(peerId);
    historyCache.set(peerId, entry);

    while (historyCache.size > HISTORY_CACHE_LIMIT) {
        const oldest = historyCache.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        historyCache.delete(oldest);
    }
}

export interface PrefetchOptions {
    signal?: AbortSignal;
    historyMessages?: number;
    api?: HistoryApi;
    now?: () => number;
}

/**
 * Добор истории через messages.getHistory с ограниченным LRU-кэшем и TTL.
 * Одновременные вызовы для одного peer'а переиспользуют одну загрузку.
 */
export async function prefetchHistory(peerId: number, options: PrefetchOptions = {}): Promise<HistoryCacheEntry> {
    const pending = inFlightPrefetch.get(peerId);
    if (pending) {
        // Отменённую загрузку не переиспользуем: новый вызов должен стартовать заново
        if (!pending.signal?.aborted) {
            return pending.promise;
        }
        inFlightPrefetch.delete(peerId);
    }

    const promise = runPrefetch(peerId, options).finally(() => {
        if (inFlightPrefetch.get(peerId)?.promise === promise) {
            inFlightPrefetch.delete(peerId);
        }
    });

    inFlightPrefetch.set(peerId, {promise, signal: options.signal});
    return promise;
}

async function runPrefetch(peerId: number, options: PrefetchOptions): Promise<HistoryCacheEntry> {
    const api = options.api ?? vkHistoryApi;
    const now = options.now ?? Date.now;
    const signal = options.signal;
    const limit = options.historyMessages ?? 200;

    let entry = getCached(peerId);
    /** Просроченная запись: нужно перечитать хотя бы одну страницу с конца */
    let needPage = false;
    if (entry && now() - entry.fetchedAt >= HISTORY_CACHE_TTL) {
        // Устарело: сообщения оставляем, но перечитываем самые новые страницы
        entry = {messages: entry.messages, nextCursor: undefined, fetchedAt: Number.NEGATIVE_INFINITY};
        needPage = true;
    }

    // История уже выгружена целиком и кэш свежий - сеть не нужна
    if (entry && entry.fetchedAt !== Number.NEGATIVE_INFINITY && entry.nextCursor === undefined) {
        return entry;
    }

    if (!entry) {
        entry = {messages: [], fetchedAt: now()};
    }

    let failed = false;
    /** Была ли хоть одна сетевая страница: без неё TTL не продлеваем */
    let fetchedPage = false;

    while (needPage || entry.messages.length < limit) {
        if (signal?.aborted) {
            throw abortError();
        }

        const requested = needPage
            ? Math.min(HISTORY_PAGE_SIZE, Math.max(1, limit))
            : Math.min(HISTORY_PAGE_SIZE, limit - entry.messages.length);
        needPage = false;
        let page: HistoryApiPage;
        try {
            page = await api.getHistory({
                peerId,
                count: requested,
                startMessageId: entry.nextCursor,
                signal,
            });
        } catch (error) {
            if (isAbortError(error)) {
                throw error;
            }

            Logger.error('chatHistory: не удалось загрузить историю', error);
            failed = true;
            break;
        }

        fetchedPage = true;

        const items = Array.isArray(page.items) ? page.items : [];
        if (!items.length) {
            entry.nextCursor = undefined;
            break;
        }

        const mapped = items
            .map(item => fromApiItem(item, page.profiles, page.groups))
            .filter((message): message is ChatMessage => message !== undefined);
        entry.messages = mergeMessages(entry.messages, mapped);

        const last = toRecord(items[items.length - 1]);
        const cursor = typeof last?.id === 'number' ? last.id : undefined;
        if (cursor === undefined || cursor === entry.nextCursor) {
            entry.nextCursor = undefined;
            break;
        }

        entry.nextCursor = cursor;
    }

    // После TTL-обновления могла добавиться страница сверх лимита - держим последние limit
    if (entry.messages.length > limit) {
        entry.messages = entry.messages.slice(entry.messages.length - limit);
    }

    // TTL продлеваем только реальным сетевым чтением: частые чтения не должны
    // замораживать устаревшую историю. При ошибке - не считаем историю выгруженной.
    if (fetchedPage || failed) {
        entry.fetchedAt = failed ? Number.NEGATIVE_INFINITY : now();
    }
    saveCached(peerId, entry);
    return entry;
}

/**
 * Ждёт промис не дольше ms; по таймауту возвращает undefined,
 * не отменяя саму работу.
 */
export async function waitAtMost<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
        return await Promise.race([
            promise,
            new Promise<undefined>(resolve => {
                timer = setTimeout(() => resolve(undefined), ms);
            }),
        ]);
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

export interface ReadHistoryOptions {
    signal?: AbortSignal;
    historyMessages?: number;
    api?: HistoryApi;
    now?: () => number;
    /** Если уже загруженная store-история длиннее, API не ждём */
    budgetChars?: number;
}

/**
 * Полный контекст: Redux-стор, затем (если мало) API, затем DOM.
 */
export async function readHistory(peerId: number, options: ReadHistoryOptions = {}): Promise<ChatContext> {
    const store = await readFromStore(peerId);
    const storeChars = (store?.messages ?? []).reduce((sum, message) => sum + message.text.length, 0);

    let api: HistoryCacheEntry | undefined;
    if (storeChars < (options.budgetChars ?? 4000)) {
        try {
            api = await waitAtMost(prefetchHistory(peerId, {
                signal: options.signal,
                historyMessages: options.historyMessages,
                api: options.api,
                now: options.now,
            }), 3000);
        } catch (error) {
            if (isAbortError(error)) {
                throw error;
            }
        }
    }

    const messages = mergeMessages(api?.messages ?? [], store?.messages ?? []);
    // Владелец аккаунта известен только из стора; передаём его и в DOM-фолбэк
    const owner = {ownerName: store?.ownerName, ownerId: store?.ownerId};
    if (messages.length) {
        return {messages, title: store?.title ?? api?.title, ...owner};
    }

    const fromDom = readFromDom();
    return {...(fromDom ?? {messages: []}), title: fromDom?.title ?? store?.title, ...owner};
}
