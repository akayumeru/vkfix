import {throttle} from "es-toolkit";
import {useMutationObserver} from "@vueuse/core";
import {Logger} from "../classes/Logger";
import {GlobalConfig} from "../GlobalConfig";
import {querySelectorWithTimeout} from "../common/helpers/querySelectorWithTimeout";
import {sleep} from "../common/helpers/sleep";
import {blobToDataUrl, computeContentNeed, computeEffectiveNeed, isLargeEnoughForSize, normalizeUpscaleAddress, requestUpscale, UPSCALE_TIMEOUT_MS} from "./upscaleApi";

/**
 * VK переписал фотопросмотрщик на vkit - старого `#pv_box` и глобального
 * `window.Photoview` больше нет, а навигацией по фото управляю сервисы
 * модалки, которые мы достаём из React-файбера подложки вьюера.
 */
interface PhotoViewerServices {
    photoService: {
        photo?: {
            id: number;
            owner_id: number;
            album_id: number;
            orig_photo?: { url?: string; width?: number; height?: number } | null;
            sizes?: unknown;
        };
    };
    listService: {
        context: { type: string; params: string[] };
        /** Позиция текущего фото в списке, 0-based. */
        index: number;
        total: number;
        isLoading: boolean;
        /** Загруженная часть списка фото. */
        photos?: Array<{ id: number }>;
        switchToPhotoAlbum: () => Promise<boolean>;
        load: () => Promise<void>;
    };
    /** Разделяемый сервис навигации вьюера: next/previous читают у него при каждом листании. */
    navigationService: {
        next: (...args: unknown[]) => unknown;
        /** Переход к фото с индексом index в списке; за краем загруженной части подгружает список. */
        goTo: (index: number) => Promise<void> | void;
    };
    showNext: () => void;
    showPrevious: () => void;
}

interface ReactHook {
    memoizedState: any;
    next: ReactHook | null;
}

interface ReactFiber {
    memoizedState: ReactHook | null;
    return: ReactFiber | null;
}

/**
 * Подложка вьюера - стабильный якорь: у неё есть data-атрибут, в отличие от
 * хешей классов. Сама подложка (`pointer-events: none`) событий колеса не
 * видит, но её родитель - корень модалки, который их видит.
 */
const BACKDROP_SELECTOR = '[data-photo-viewer-backdrop]';

/** Помечаем подложку, чтобы не вешать обработчики повторно при смене фото. */
const PROCESSED_ATTR = 'data-vkfix-viewer';

/** Пункт меню «Ещё» в старом просмотрщике добавлял pvAddons, теперь добавляем мы. */
const COMMUNITY_KEEPER_LABEL = 'Открыть в Хранителе Групп';
const COMMUNITY_KEEPER_ATTR = 'data-vkfix-keeper';
/** Маркер открытого меню «Ещё» и доноры структуры для клона. */
const MENU_MARKER_LABEL = 'Пожаловаться';
const ORIGINAL_ACT_LABEL = 'Открыть оригинал';
const ALBUM_ACT_LABEL = 'Перейти к альбому';

const WHEEL_MIN_DELTA = 20;
/** Для deltaMode в строках/страницах (Firefox) порог - единицы. */
const WHEEL_MIN_DELTA_LINES = 1;
/** Ограничение частоты: guarded только от событий-дублей тачпада, мышке листаем на каждом щелчке. */
const WHEEL_THROTTLE_MS = 60;

/**
 * Ищем сервисы вьюера, поднимаясь по React-файберам от подложки.
 * Компоненты заминимизированы, поэтому ориентируемся на форму объекта
 * сервисов (showNext + listService + photoService), а не на имена.
 */
function findServices(backdrop: HTMLElement): PhotoViewerServices | undefined {
    const fiberKey = Object.keys(backdrop).find((key) => key.startsWith('__reactFiber$'));
    if (!fiberKey) {
        return undefined;
    }

    let fiber: ReactFiber | null = (backdrop as unknown as Record<string, ReactFiber>)[fiberKey];
    for (let depth = 0; fiber && depth < 60; depth++) {
        let hook: ReactHook | null = fiber.memoizedState;
        for (let index = 0; hook && index < 30; index++) {
            const state = hook.memoizedState;
            if (
                state && typeof state === 'object' &&
                typeof state.showNext === 'function' &&
                state.listService && state.photoService
            ) {
                return state as PhotoViewerServices;
            }
            hook = hook.next;
        }
        fiber = fiber.return;
    }

    return undefined;
}

export interface WheelScrollablePanelGeometry {
    overflowY: string;
    width: number;
    height: number;
    boundaryWidth: number;
    boundaryHeight: number;
}

/**
 * Панель для колеса - прокручиваемый предок, который уже модалки хотя бы по
 * одной стороне (колонка комментариев). Полноразмерный скроллер модалки/
 * стейджа (обе стороны >= 90% границы) панелью не считаем: у вьюера он всегда
 * чуть переполнен и крутится сам VK вместо нас. Текущее переполнение не
 * требуем: иначе колонка без переполнения переставала считаться панелью,
 * и колесо над комментариями переключало фото вместо прокрутки. Чистая функция.
 */
export function isWheelScrollablePanel(geometry: WheelScrollablePanelGeometry): boolean {
    if (!/auto|scroll/.test(geometry.overflowY)) {
        return false;
    }
    if (geometry.width <= 0 || geometry.height <= 0) {
        return false;
    }
    return geometry.width < geometry.boundaryWidth * 0.9
        || geometry.height < geometry.boundaryHeight * 0.9;
}

/**
 * Не листаем фото, если пользователь крутит прокручиваемую панель
 * (комментарии, описание, меню) - там работает нативная прокрутка VK.
 */
function isInsideScrollableArea(target: EventTarget | null, boundary: Element): boolean {
    let element = target instanceof Element ? target : null;
    const boundaryRect = boundary.getBoundingClientRect();
    while (element && element !== boundary) {
        const { overflowY } = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (isWheelScrollablePanel({
            overflowY,
            width: rect.width,
            height: rect.height,
            boundaryWidth: boundaryRect.width,
            boundaryHeight: boundaryRect.height,
        })) {
            return true;
        }
        element = element.parentElement;
    }
    return false;
}

function attachPhotoSwitchWheel(listenerTarget: Element, backdrop: Element, services: PhotoViewerServices) {
    let lastSwitchTime = 0;

    // capture - на случай обработчиков VK внутри модалки, чтобы не зависеть от stopPropagation.
    // passive: false обязателен: у body и document колесо по умолчанию пассивное, и preventDefault там игнорируется
    listenerTarget.addEventListener('wheel', (event: WheelEvent) => {
        // вьюер закрыли: обработчик снять не с чего (модалка могла висеть прямо на body),
        // поэтому молча пропускаем событие - иначе гасили бы прокрутку всей страницы
        if (!backdrop.isConnected) {
            return;
        }

        // ctrl/cmd/alt + колесо - браузерное увеличение, shift + колесо - горизонтальная прокрутка
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
            return;
        }

        const minDelta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? WHEEL_MIN_DELTA : WHEEL_MIN_DELTA_LINES;
        if (Math.abs(event.deltaY) < minDelta) {
            return;
        }

        if (isInsideScrollableArea(event.target, listenerTarget)) {
            return;
        }

        // гасим прокрутку страницы под открытым вьюером
        event.preventDefault();

        const now = Date.now();
        if (now - lastSwitchTime < WHEEL_THROTTLE_MS) {
            return;
        }
        lastSwitchTime = now;

        try {
            // сервисы берём свежие: состояние своей подложки обновляет ensure,
            // иначе достаём из фибера этой же подложки; захваченные - последний откат
            const currentServices = viewerAlbumStates.get(backdrop)?.services
                ?? findServices(backdrop as HTMLElement)
                ?? services;
            if (event.deltaY > 0) {
                currentServices.showNext();
            } else {
                currentServices.showPrevious();
            }
        } catch (e) {
            Logger.warn('newPhotoViewer: сервисы вьюера отказались переключать фото', { e });
        }
    }, { capture: true, passive: false });
}

/**
 * Единственная точка навешивания колеса на вьюер: init и догрузка в ensure
 * идут через неё, флаг в состоянии не даёт повесить обработчик дважды.
 */
function ensureWheelAttached(backdrop: Element, services: PhotoViewerServices, state?: ViewerAlbumState): void {
    // без состояния (мессенджер, альбомная функция выключена) запись в Map не создаём -
    // иначе она утечёт до перезагрузки: дубли держит маркер обработанности в init
    if (state) {
        if (state.wheelAttached) {
            return;
        }
        state.wheelAttached = true;
    }
    // сама подложка - фон с pointer-events: none, колесо ловим на корне модалки (её родителе)
    const modalRoot = backdrop.parentElement ?? backdrop;
    attachPhotoSwitchWheel(modalRoot, backdrop, services);
}

/**
 * Ждёт, пока условие перестанет выполняться, но не дольше `attempts` * 100 мс.
 * Возвращает false, когда вьюер закрыли и ждать больше нечего.
 */
async function waitWhile(condition: () => boolean, isViewerAlive: () => boolean, attempts = 50): Promise<boolean> {
    for (let attempt = 0; condition() && attempt < attempts; attempt++) {
        await sleep(100);
        if (!isViewerAlive()) {
            return false;
        }
    }

    return true;
}

function isSinglePhotoPost(listService: PhotoViewerServices['listService']): boolean {
    try {
        const { type } = listService.context;
        if (type === 'single') {
            return true;
        }

        return type === 'wall' && listService.total <= 1;
    } catch {
        return false;
    }
}

export type ViewerPhotoRef = { id: number; owner_id: number; album_id: number };

/** Ключ фото в формате VK: `owner_id_id`. */
export function photoKey(photo: ViewerPhotoRef): string {
    return `${photo.owner_id}_${photo.id}`;
}

/** Ключ альбома фото: `owner_id:album_id`. */
export function photoAlbumKey(photo: ViewerPhotoRef): string {
    return `${photo.owner_id}:${photo.album_id}`;
}

/**
 * Строгий вариант одиночности для restore и повторной первичной попытки:
 * `wall` с `total === 0` (список ещё не загрузился или пуст) одиночным не считаем -
 * иначе многофото-запись до загрузки выглядела бы одиночной.
 */
function isStrictSingleLike(contextType: string, total: number): boolean {
    return contextType === 'single' || (contextType === 'wall' && total === 1);
}

export interface AlbumObservationState {
    attachedAlbumKey?: string;
    lastAlbumPhotoKey?: string;
    foreignPhotoKey?: string;
    foreignAlbumKey?: string;
}

export interface AlbumObservationSnapshot {
    contextType: string;
    photo?: ViewerPhotoRef | null;
}

/**
 * Обновление наблюдения за вьюером по одному снимку. Чистая функция.
 * Фото в альбомном контексте двигает `lastAlbumPhotoKey` только если оно из
 * подключённого альбома (переходное чужое фото при ещё альбомном контексте
 * уходит в foreign, а не отравляет last). Вызывающий код не зовёт обновление
 * при найденной нужде в restore и во время активного переключения.
 */
export function updateAlbumObservation(obs: AlbumObservationState, snapshot: AlbumObservationSnapshot): AlbumObservationState {
    const photo = snapshot.photo;
    if (!photo) {
        return obs;
    }

    const currentPhotoKey = photoKey(photo);
    const currentAlbumKey = photoAlbumKey(photo);

    if (snapshot.contextType === 'album' && (!obs.attachedAlbumKey || currentAlbumKey === obs.attachedAlbumKey)) {
        return {
            attachedAlbumKey: obs.attachedAlbumKey ?? currentAlbumKey,
            lastAlbumPhotoKey: currentPhotoKey,
            foreignPhotoKey: undefined,
            foreignAlbumKey: undefined,
        };
    }

    if (currentPhotoKey !== obs.lastAlbumPhotoKey) {
        return {
            ...obs,
            foreignPhotoKey: currentPhotoKey,
            foreignAlbumKey: currentAlbumKey,
        };
    }

    return obs;
}

export interface AlbumRestoreInput {
    featureEnabled: boolean;
    isMessenger: boolean;
    contextType: string;
    total: number;
    isLoading: boolean;
    photo?: ViewerPhotoRef | null;
    attachedAlbumKey?: string;
    lastAlbumPhotoKey?: string;
    foreignPhotoKey?: string;
    foreignAlbumKey?: string;
}

/**
 * Нужно ли заново подключать альбом: контекст снова одиночный, текущее фото
 * из ранее подключённого альбома, и возврат подтверждён наблюдением (фото
 * равно последнему виденному в альбоме, либо наблюдавшееся чужое фото уже
 * сменилось законным, а чужое было не из этого альбома). Чистая функция.
 */
export function shouldRestorePhotoAlbum(input: AlbumRestoreInput): boolean {
    if (!input.featureEnabled || input.isMessenger || !input.attachedAlbumKey || !input.photo || input.isLoading) {
        return false;
    }
    if (!isStrictSingleLike(input.contextType, input.total)) {
        return false;
    }
    if (photoAlbumKey(input.photo) !== input.attachedAlbumKey) {
        return false;
    }

    const currentPhotoKey = photoKey(input.photo);
    if (currentPhotoKey === input.lastAlbumPhotoKey) {
        return true;
    }

    return !!input.foreignPhotoKey
        && currentPhotoKey !== input.foreignPhotoKey
        && input.foreignAlbumKey !== input.attachedAlbumKey;
}

export interface PhotoSizeEntry {
    url: string;
    width: number;
    height: number;
}

interface PhotoLikeForUpscale {
    orig_photo?: { url?: unknown; width?: unknown; height?: unknown } | null;
    sizes?: unknown;
}

function toPhotoSizeEntry(value: unknown): PhotoSizeEntry | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    const url = typeof record.url === 'string' && record.url ? record.url : undefined;
    if (!url) {
        return undefined;
    }
    return {
        url,
        width: Number(record.width ?? 0) || 0,
        height: Number(record.height ?? 0) || 0,
    };
}

/** Нормализует sizes любой формы (массив, Map, record) к списку записей с URL. */
export function normalizePhotoSizes(sizes: unknown): PhotoSizeEntry[] {
    const values: unknown[] = Array.isArray(sizes)
        ? sizes
        : sizes instanceof Map
            ? [...sizes.values()]
            : (sizes && typeof sizes === 'object' ? Object.values(sizes as Record<string, unknown>) : []);
    return values.flatMap((value) => {
        const entry = toPhotoSizeEntry(value);
        return entry ? [entry] : [];
    });
}

/** Оригинал для апскейла: приоритет orig_photo, иначе крупнейший по ширине размер. */
export function selectOriginalPhoto(photo: PhotoLikeForUpscale | null | undefined): PhotoSizeEntry | undefined {
    if (!photo) {
        return undefined;
    }

    const orig = toPhotoSizeEntry(photo.orig_photo);
    if (orig) {
        return orig;
    }

    const sizes = normalizePhotoSizes(photo.sizes);
    if (!sizes.length) {
        return undefined;
    }

    return sizes.reduce((best, candidate) =>
        (candidate.width > best.width || (candidate.width === best.width && candidate.height > best.height) ? candidate : best));
}

/** Все URL, которыми VK мог показать это фото (для поиска главной картинки стейджа). */
export function getPhotoImageUrls(photo: PhotoLikeForUpscale | null | undefined): string[] {
    if (!photo) {
        return [];
    }

    const urls = new Set<string>();
    const orig = toPhotoSizeEntry(photo.orig_photo);
    if (orig) {
        urls.add(orig.url);
    }
    for (const entry of normalizePhotoSizes(photo.sizes)) {
        urls.add(entry.url);
    }
    return [...urls];
}

/** URL без query/hash: один и тот же файл VK отдаёт с разными параметрами. */
export function stripUrlQuery(url: string): string {
    try {
        const parsed = new URL(url);
        return parsed.origin + parsed.pathname;
    } catch {
        return url.split(/[?#]/)[0] ?? url;
    }
}

export function imageUrlMatchesAny(src: string, urls: string[]): boolean {
    if (!src || src.startsWith('data:')) {
        return false;
    }
    const normalizedSrc = stripUrlQuery(src);
    return urls.some((url) => stripUrlQuery(url) === normalizedSrc);
}

export interface ViewerUpscaleGateInput {
    enabled: boolean;
    needValid: boolean;
    sufficient: boolean;
    cached: boolean;
    inflightSameKey: boolean;
    failedAgeMs?: number;
    globalCooldownLeftMs: number;
}

const VIEWER_UPSCALE_FAILURE_COOLDOWN_MS = 30000;

/**
 * Можно ли стартовать запрос апскейла для текущего фото. Отмену сменой фото
 * сюда не подают: она не неудача и failed/кулдаун не ставит (вызывающий различает сам).
 */
export function shouldStartViewerUpscale(input: ViewerUpscaleGateInput): boolean {
    if (!input.enabled || !input.needValid || input.sufficient || input.cached || input.inflightSameKey) {
        return false;
    }
    if (input.failedAgeMs !== undefined && input.failedAgeMs < VIEWER_UPSCALE_FAILURE_COOLDOWN_MS) {
        return false;
    }
    return input.globalCooldownLeftMs <= 0;
}

/** Кэшируем только результат, прошедший предзагрузку в память: битый ответ кэш не отравляет. */
export function shouldCacheViewerUpscale(preloadOk: boolean): boolean {
    return preloadOk === true;
}

/**
 * ВК открывает пост с одной фотографией в контексте `single` - пролистывать нечего.
 * Встроенный откат на альбом (switchToPhotoAlbum внутри load) срабатывает только
 * когда фото не нашлось в списке, поэтому включаем его сами сразу при открытии.
 * Возвращает true, только когда альбом действительно подключился.
 */
async function switchSinglePostToAlbum(services: PhotoViewerServices, viewerElement: Element, targetPhotoKey?: string): Promise<boolean> {
    const listService = services.listService;

    const isViewerAlive = () => viewerElement.isConnected;

    // ждём, пока вьюер загрузит открываемое фото - switchToPhotoAlbum опирается на его данные
    if (!await waitWhile(() => !services.photoService.photo, isViewerAlive)) {
        return false;
    }
    if (!services.photoService.photo) {
        Logger.info('newPhotoViewer: фото не загрузилось, альбом не подключаем');
        return false;
    }

    // у недогруженного списка total равен нулю, и пост с несколькими фотографиями
    // выглядел бы одиночным - дожидаемся загрузки и только потом решаем
    if (!await waitWhile(() => listService.isLoading, isViewerAlive)) {
        return false;
    }
    // waitWhile возвращает true и по истечении 5 с: если список так и не загрузился,
    // total ещё нулевой и пост с несколькими фото посчитался бы одиночным
    if (listService.isLoading) {
        Logger.info('newPhotoViewer: список фото так и не загрузился, альбом не подключаем');
        return false;
    }

    if (!isSinglePhotoPost(listService)) {
        return false;
    }

    // цель могла смениться за время ожиданий (повторная попытка из ensure) -
    // альбом подключаем только тому фото, чей ключ зафиксировал вызывающий;
    // ключ строкой, а не объектом: мутацию фото на месте она не пропустит
    const currentPhoto = services.photoService.photo;
    if (!currentPhoto) {
        return false;
    }
    if (targetPhotoKey && photoKey(currentPhoto) !== targetPhotoKey) {
        Logger.info('newPhotoViewer: фото сменилось за время ожидания, альбом не подключаем', {
            targetPhotoKey,
            currentPhotoKey: photoKey(currentPhoto),
        });
        return false;
    }

    return switchToPhotoAlbumAndLoad(services, viewerElement, {
        photoKey: photoKey(currentPhoto),
        albumKey: photoAlbumKey(currentPhoto),
    });
}

/**
 * Подменяет navigationService.next - источник следующего фото для всех органов
 * управления вьюера (колесо, стрелки, клики по краям, наш обработчик). Когда пользователь
 * уже смотрит последнее фото записи (одиночная запись - с любого её фото), первая же попытка
 * листнуть вперёд подключает альбом и сразу переключает на первое не просмотренное фото.
 * Назад при этом остаётся листание фотографий записи.
 * Возвращает expectAlbumAttachedOnOpen/cancelAlbumAttachedOnOpen - ими помечаем случай,
 * когда альбом подключается сразу при открытии одиночной записи: тогда первый же лист должен
 * пропустить её просмотренное фото; если подключение не состоялось - пометки снимаются.
 */
function enableAlbumAtPostEnd(services: PhotoViewerServices, viewerElement: Element) {
    const {listService, navigationService} = services;

    /** Попытка за конец записи уже была - альбом подключаем один раз за открытие вьюера. */
    let postEndHandled = false;
    /** Альбом подключили при открытии, но первый лист ещё должен пропустить фото записи. */
    let skipPending = false;

    const isAtPostEnd = (): boolean => {
        try {
            const {type} = listService.context;
            if (type === 'single') {
                // в записи одно фото - вперёд листать нечего, первая попытка уже за конец
                return true;
            }
            return type === 'wall' && listService.total >= 1 && listService.index === listService.total - 1;
        } catch {
            return false;
        }
    };

    /** Фотографии записи, которые пользователь пролистал; если списка нет (контекст single) - открытое фото. */
    const collectSeenPhotoIds = (): Set<number> => {
        const seenPhotoIds = new Set((listService.photos || []).map((photo) => photo.id));
        if (!seenPhotoIds.size && services.photoService.photo) {
            seenPhotoIds.add(services.photoService.photo.id);
        }
        return seenPhotoIds;
    };

    const logSwitchError = (e: unknown) => {
        Logger.warn('newPhotoViewer: не удалось переключиться на альбом после конца записи', {e});
    };

    const originalNext = navigationService.next;

    navigationService.next = (...args: unknown[]) => {
        // альбом подключили заранее при открытии одиночной записи - первый лист по альбому
        // пропускает его фото; пока список не готов, пропускаем обычное переключение
        if (skipPending && listService.context.type === 'album' && !listService.isLoading) {
            skipPending = false;
            // списока записи уже нет - просмотренным считаем открытое фото
            const seenPhotoIds = new Set(services.photoService.photo ? [services.photoService.photo.id] : []);
            void skipSeenPostPhotos(services, seenPhotoIds).catch(logSwitchError);
            return undefined;
        }

        const passedPostEnd = !postEndHandled && isAtPostEnd();
        const result = originalNext.apply(navigationService, args);

        if (passedPostEnd) {
            postEndHandled = true;
            // запоминаем фотографии записи - их пользователь уже видел, в альбоме пропускаем
            const seenPhotoIds = collectSeenPhotoIds();
            Logger.info('newPhotoViewer: попытка пролистать последнее фото записи, подключаем альбом', listService.context);
            switchToPhotoAlbumAndLoad(services, viewerElement)
                // та же попытка должна и переключить фото: как только альбом готов, уходим на первое
                // не просмотренное фото, а не на соседние снимки этой же записи
                .then((switched) => {
                    if (!switched) {
                        // VK может отказать, пока данные фото не закешированы, - снимаем пометку,
                        // чтобы следующая попытка листнуть попробовала подключить альбом снова
                        postEndHandled = false;
                        return;
                    }
                    if (viewerElement.isConnected) {
                        return skipSeenPostPhotos(services, seenPhotoIds);
                    }
                })
                .catch(logSwitchError);
        }

        return result;
    };

    /** Альбом подключается сразу при открытии записи - первый лист пропустит её фото. */
    function expectAlbumAttachedOnOpen() {
        postEndHandled = true;
        skipPending = true;
    }

    /** Подключение альбома при открытии не состоялось - снимаем пометки, листание работает как обычно. */
    function cancelAlbumAttachedOnOpen() {
        postEndHandled = false;
        skipPending = false;
    }

    return {expectAlbumAttachedOnOpen, cancelAlbumAttachedOnOpen};
}

/**
 * После подключения альбома текущее фото стоит внутри блока тех же фото записи: листание
 * «вперёд» упёрлось бы в уже просмотренные. Продолжаем с конца блока - сразу за последним
 * фото записи в списке альбома. У записи на первом месте это «фото 7», у записи не первой -
 * фото следующей (более старой) записи после её блока. Фото более свежих записей над блоком
 * остаются доступны возвратом назад.
 */
async function skipSeenPostPhotos(services: PhotoViewerServices, seenPhotoIds: Set<number>) {
    const {listService, navigationService} = services;
    const photos = listService.photos || [];

    let blockEnd = -1;
    for (let i = 0; i < photos.length; i++) {
        if (seenPhotoIds.has(photos[i].id)) {
            blockEnd = i;
        }
    }

    if (blockEnd < 0) {
        // фото записи не попали в загруженную часть альбома (очень старая запись) - продолжаем от текущего
        await navigationService.goTo(listService.index + 1);
        Logger.info('newPhotoViewer: фото записи вне загруженной части, продолжаем от текущего фото', {index: listService.index});
        return;
    }

    await navigationService.goTo(blockEnd + 1);
    Logger.info('newPhotoViewer: перескочили блок просмотренной записи', {blockEnd, total: listService.total});
}

/**
 * Переключаем контекст списка на альбом фотографии и перечитываем список как альбом.
 * На свежем открытии switchToPhotoAlbum может вернуть false, пока данные фото
 * не закешированы - повторяем попытки.
 */
async function switchToPhotoAlbumAndLoadOnce(services: PhotoViewerServices, viewerElement: Element): Promise<boolean> {
    const listService = services.listService;
    const isViewerAlive = () => viewerElement.isConnected;

    let switched = false;
    for (let attempt = 0; !switched && attempt < 3; attempt++) {
        if (attempt > 0) {
            await sleep(200);
            if (!isViewerAlive()) {
                return false;
            }
        }
        switched = await listService.switchToPhotoAlbum();
    }
    if (!switched) {
        Logger.info('newPhotoViewer: switchToPhotoAlbum отказал (альбома нет или контекст сменился)');
        return false;
    }

    // дожидаемся завершения текущей загрузки списка и перечитываем его уже как альбом
    if (!await waitWhile(() => listService.isLoading, isViewerAlive)) {
        return false;
    }
    await listService.load();

    Logger.info('newPhotoViewer: переключились на альбом фотографии', listService.context);
    return true;
}

/**
 * Состояние одного вьюера для восстановления альбома одиночного фото:
 * ключи наблюдения (наследуются из AlbumObservationState), синхронизация
 * переключений и служебные поля проходов ensure.
 * `firstPhotoKey` фиксируется только по синхронному снимку до ожиданий.
 */
interface ViewerAlbumState extends AlbumObservationState {
    services?: PhotoViewerServices;
    firstPhotoKey?: string;
    disconnectedSince?: number;
    switchPromise?: Promise<boolean>;
    attachPromise?: Promise<boolean>;
    restoring?: boolean;
    wheelAttached?: boolean;
    lastInitialAttachAt?: number;
    lastRestoreAt?: number;
    retryTimer?: ReturnType<typeof setTimeout>;
    lastLogSignature?: string;
}

const viewerAlbumStates = new Map<Element, ViewerAlbumState>();

/** Сколько времени отключённая подложка ещё считается живой (переход под вложенной модалкой). */
const DISCONNECTED_GRACE_MS = 3000;
/** Кулдаун повторной первичной попытки, отсчитывается от её завершения. */
const INITIAL_ATTACH_COOLDOWN_MS = 3000;
/** Кулдаун restore-попытки, отсчитывается от её завершения. */
const RESTORE_COOLDOWN_MS = 1000;
const RESTORE_WATCHER_THROTTLE_MS = 150;

function getViewerAlbumState(backdrop: Element): ViewerAlbumState {
    let state = viewerAlbumStates.get(backdrop);
    if (!state) {
        state = {};
        viewerAlbumStates.set(backdrop, state);
    }
    return state;
}

/**
 * Общий враппер переключения на альбом: один single-flight на вьюер для
 * первичного, postEnd и restore путей. Идущее переключение присоединяется
 * (цель у присоединения одна - альбом фото на старте originator'а; postEnd
 * после присоединения продолжает skipSeenPostPhotos по своим снимкам, что
 * для того же альбома сохраняет его замысел). Ключи альбома записываем от
 * явной цели, а не от фото в момент успеха.
 */
/** Зафиксированные строки ключей цели переключения: запись не зависит от живой ссылки на фото. */
interface AlbumTargetKeys {
    photoKey: string;
    albumKey: string;
}

async function switchToPhotoAlbumAndLoad(
    services: PhotoViewerServices,
    viewerElement: Element,
    targetKeys?: AlbumTargetKeys,
): Promise<boolean> {
    const state = getViewerAlbumState(viewerElement);
    // наблюдатель стартует сразу с созданием состояния: без него запись в Map некому убрать
    watchAlbumRestore();
    if (state.switchPromise) {
        return state.switchPromise;
    }

    const currentPhoto = services.photoService.photo;
    const target: AlbumTargetKeys | undefined = targetKeys
        ?? (currentPhoto ? {photoKey: photoKey(currentPhoto), albumKey: photoAlbumKey(currentPhoto)} : undefined);
    const promise = switchToPhotoAlbumAndLoadOnce(services, viewerElement).then((switched) => {
        if (switched) {
            const recordPhoto = services.photoService.photo;
            const keysForRecord = target
                ?? (recordPhoto ? {photoKey: photoKey(recordPhoto), albumKey: photoAlbumKey(recordPhoto)} : undefined);
            if (keysForRecord) {
                state.attachedAlbumKey = keysForRecord.albumKey;
                state.lastAlbumPhotoKey = keysForRecord.photoKey;
                state.foreignPhotoKey = undefined;
                state.foreignAlbumKey = undefined;
            }
            state.services = services;
        }
        return switched;
    });
    state.switchPromise = promise;
    try {
        return await promise;
    } finally {
        if (state.switchPromise === promise) {
            state.switchPromise = undefined;
        }
    }
}

/**
 * Single-flight вокруг всей цепочки первичного подключения одиночного фото:
 * init и повторная попытка в ensure не ведут две параллельные цепочки.
 * Момент завершения пишется в `finally` цепочки - от него кулдаун.
 */
function attachAlbumOnOpenOnce(
    services: PhotoViewerServices,
    backdrop: Element,
    targetPhotoKey?: string,
): Promise<boolean> {
    const state = getViewerAlbumState(backdrop);
    if (state.attachPromise) {
        return state.attachPromise;
    }

    let promise: Promise<boolean>;
    promise = switchSinglePostToAlbum(services, backdrop, targetPhotoKey)
        .finally(() => {
            state.lastInitialAttachAt = Date.now();
        })
        .finally(() => {
            if (state.attachPromise === promise) {
                state.attachPromise = undefined;
            }
        });
    state.attachPromise = promise;
    return promise;
}

/** `applyObservation` применяет чистую функцию наблюдения к полям состояния. */
function applyObservation(state: ViewerAlbumState, snapshot: AlbumObservationSnapshot): void {
    const next = updateAlbumObservation(state, snapshot);
    state.attachedAlbumKey = next.attachedAlbumKey;
    state.lastAlbumPhotoKey = next.lastAlbumPhotoKey;
    state.foreignPhotoKey = next.foreignPhotoKey;
    state.foreignAlbumKey = next.foreignAlbumKey;
}

/** Trailing-повтор ensure после кулдауна: один таймер на состояние, без надежды на будущую мутацию. */
function scheduleAlbumRetry(backdrop: Element, state: ViewerAlbumState, delayMs: number): void {
    if (state.retryTimer !== undefined) {
        return;
    }
    state.retryTimer = setTimeout(() => {
        state.retryTimer = undefined;
        if (backdrop.isConnected) {
            void ensureAlbumRestored(backdrop, state);
        }
    }, delayMs);
}

/** Диагностический лог решения с дедупом по снимку состояния: поток на каждый проход не нужен. */
function logAlbumRestoreDecision(state: ViewerAlbumState, services: PhotoViewerServices, photo: ViewerPhotoRef): void {
    const {listService} = services;
    const signature = [
        listService.context.type,
        listService.total,
        listService.index,
        photoKey(photo),
        state.attachedAlbumKey ?? '',
        state.lastAlbumPhotoKey ?? '',
        state.foreignPhotoKey ?? '',
    ].join('|');
    if (state.lastLogSignature === signature) {
        return;
    }
    state.lastLogSignature = signature;
    Logger.info('newPhotoViewer: контекст снова одиночный, восстанавливаем альбом', {
        contextType: listService.context.type,
        params: listService.context.params?.join(','),
        total: listService.total,
        index: listService.index,
        photoKey: photoKey(photo),
        albumKey: photoAlbumKey(photo),
        attachedAlbumKey: state.attachedAlbumKey,
        lastAlbumPhotoKey: state.lastAlbumPhotoKey,
        foreignPhotoKey: state.foreignPhotoKey,
    });
}

/** После restore индекс обязан указывать на то же фото - если оно в загруженной части, поправляем через goTo. */
async function correctAlbumIndex(services: PhotoViewerServices, photo: ViewerPhotoRef): Promise<void> {
    const {listService, navigationService} = services;
    const photos = listService.photos;
    if (!photos?.length) {
        return;
    }

    const position = photos.findIndex((candidate) => candidate.id === photo.id);
    if (position < 0) {
        Logger.info('newPhotoViewer: восстановленное фото вне загруженной части списка, индекс не трогаем', {
            photoKey: photoKey(photo),
            index: listService.index,
        });
        return;
    }
    if (position === listService.index) {
        return;
    }

    try {
        await navigationService.goTo(position);
        Logger.info('newPhotoViewer: вернули индекс на восстановленное фото', {
            photoKey: photoKey(photo),
            index: position,
        });
    } catch (e) {
        Logger.warn('newPhotoViewer: не удалось вернуть индекс на восстановленное фото', {e});
    }
}

/**
 * Проход восстановления альбома для одного вьюера. Цикл перевалидации:
 * итерации повторяются только когда фото сменилось за время переключения.
 */
async function ensureAlbumRestored(backdrop: Element, state: ViewerAlbumState): Promise<void> {
    if (state.restoring) {
        return;
    }
    state.restoring = true;
    try {
        for (let iteration = 0; iteration < 3; iteration++) {
            const isAlive = () => backdrop.isConnected;

            // синхронный снимок до любого await: первое фото подложки фиксируем только по нему
            const services = findServices(backdrop as HTMLElement);
            if (!services) {
                break;
            }
            const syncPhoto = services.photoService.photo;
            if (syncPhoto && !state.firstPhotoKey) {
                state.firstPhotoKey = photoKey(syncPhoto);
            }
            const previousServices = state.services;
            state.services = services;
            if (backdrop === lastViewerBackdrop || !lastViewerBackdrop?.isConnected) {
                lastViewerBackdrop = backdrop;
                lastViewerServices = services;
            }
            if (previousServices && previousServices !== services) {
                Logger.info('newPhotoViewer: объект сервисов вьюера заменился', {
                    photoKey: syncPhoto ? photoKey(syncPhoto) : undefined,
                });
            }

            // идёт переключение - наблюдение и решения не ведём, иначе отравим ключи;
            // следующий проход после завершения перепроверит состояние
            if (state.switchPromise || state.attachPromise) {
                break;
            }

            if (GlobalConfig.Config.get('pvPhotoSwitchWheel') as boolean) {
                ensureWheelAttached(backdrop, services, state);
            }

            if (!await waitWhile(() => !services.photoService.photo || services.listService.isLoading, isAlive)) {
                break;
            }
            if (!isAlive()) {
                break;
            }
            // объект сервисов мог замениться во время ожидания - снимок решения по старому не принимаем
            const freshServices = findServices(backdrop as HTMLElement);
            if (freshServices && freshServices !== services) {
                continue;
            }
            const photo = services.photoService.photo;
            const {listService} = services;
            if (!photo || listService.isLoading) {
                break;
            }

            const featureEnabled = GlobalConfig.Config.get('pvPhotoAlbumForSinglePost') as boolean;
            const isMessenger = window.location.pathname.startsWith('/im');
            const snapshot: AlbumObservationSnapshot = {contextType: listService.context.type, photo};

            if (!state.attachedAlbumKey) {
                // альбом так и не подключился (разовый сбой init): повторяем первичную
                // попытку только для первого наблюдавшегося фото этой подложки
                const isFirstPhoto = state.firstPhotoKey !== undefined && photoKey(photo) === state.firstPhotoKey;
                if (featureEnabled && !isMessenger && isFirstPhoto
                    && isStrictSingleLike(listService.context.type, listService.total)) {
                    const cooldownLeft = state.lastInitialAttachAt
                        ? INITIAL_ATTACH_COOLDOWN_MS - (Date.now() - state.lastInitialAttachAt)
                        : 0;
                    if (cooldownLeft > 0) {
                        scheduleAlbumRetry(backdrop, state, cooldownLeft);
                    } else {
                        const attached = await attachAlbumOnOpenOnce(services, backdrop, photoKey(photo))
                            .catch((e) => {
                                Logger.warn('newPhotoViewer: повторное подключение альбома не удалось', {e});
                                return false;
                            });
                        if (!attached) {
                            scheduleAlbumRetry(backdrop, state, INITIAL_ATTACH_COOLDOWN_MS);
                        }
                    }
                }
                applyObservation(state, snapshot);
                break;
            }

            const needed = shouldRestorePhotoAlbum({
                featureEnabled,
                isMessenger,
                contextType: listService.context.type,
                total: listService.total,
                isLoading: listService.isLoading,
                photo,
                attachedAlbumKey: state.attachedAlbumKey,
                lastAlbumPhotoKey: state.lastAlbumPhotoKey,
                foreignPhotoKey: state.foreignPhotoKey,
                foreignAlbumKey: state.foreignAlbumKey,
            });
            if (!needed) {
                applyObservation(state, snapshot);
                break;
            }

            const cooldownLeft = state.lastRestoreAt
                ? RESTORE_COOLDOWN_MS - (Date.now() - state.lastRestoreAt)
                : 0;
            if (cooldownLeft > 0) {
                scheduleAlbumRetry(backdrop, state, cooldownLeft);
                break;
            }

            logAlbumRestoreDecision(state, services, photo);
            let switched = false;
            let switchRejected = false;
            try {
                switched = await switchToPhotoAlbumAndLoad(services, backdrop, {
                    photoKey: photoKey(photo),
                    albumKey: photoAlbumKey(photo),
                });
            } catch (e) {
                switchRejected = true;
                Logger.warn('newPhotoViewer: восстановление альбома упало', {e});
            } finally {
                state.lastRestoreAt = Date.now();
            }
            if (!switched) {
                if (!switchRejected) {
                    Logger.warn('newPhotoViewer: не удалось восстановить альбом после вложенного фото', {
                        photoKey: photoKey(photo),
                    });
                }
                scheduleAlbumRetry(backdrop, state, RESTORE_COOLDOWN_MS);
                break;
            }
            if (!isAlive()) {
                break;
            }

            const nowPhoto = services.photoService.photo;
            if (!nowPhoto || photoKey(nowPhoto) !== photoKey(photo)) {
                Logger.warn('newPhotoViewer: фото сменилось за время переключения, перевалидируем', {
                    targetPhotoKey: photoKey(photo),
                    currentPhotoKey: nowPhoto ? photoKey(nowPhoto) : undefined,
                });
                continue;
            }

            await correctAlbumIndex(services, nowPhoto);
            break;
        }
    } catch (e) {
        Logger.warn('newPhotoViewer: проверка восстановления альбома упала', {e});
    } finally {
        state.restoring = false;
    }
}

/**
 * Обнаруживает пересозданную подложку внешнего вьюера: состоянием обзаводится
 * только первая подключённая в DOM (как querySelectorWithTimeout во всём
 * файле), и только когда нет другого живого или недавно отключённого
 * состояния - переходное замещение не должно создать состояние вложенной.
 */
function discoverAlbumViewer(): void {
    if (!GlobalConfig.Config.get('pvPhotoAlbumForSinglePost')) {
        return;
    }
    if (window.location.pathname.startsWith('/im')) {
        return;
    }

    // живое состояние уже есть - сканировать документ некого: новая подложка будет вложенной
    for (const backdrop of viewerAlbumStates.keys()) {
        if (backdrop.isConnected) {
            return;
        }
    }

    const firstBackdrop = document.querySelector<HTMLElement>(BACKDROP_SELECTOR);
    if (!firstBackdrop || viewerAlbumStates.has(firstBackdrop)) {
        return;
    }

    const now = Date.now();
    for (const [backdrop, state] of viewerAlbumStates) {
        if (backdrop.isConnected || state.disconnectedSince === undefined) {
            return;
        }
        if (now - state.disconnectedSince < DISCONNECTED_GRACE_MS) {
            return;
        }
    }

    const state = getViewerAlbumState(firstBackdrop);
    if (!lastViewerBackdrop || !lastViewerBackdrop.isConnected) {
        lastViewerBackdrop = firstBackdrop;
        const services = findServices(firstBackdrop);
        if (services) {
            state.services = services;
            lastViewerServices = services;
        }
    }
}

let albumRestoreWatcherStarted = false;

/** Проходы восстановления по DOM-мутациям: листание/возврат могут не менять `z`. */
function watchAlbumRestore(): void {
    if (albumRestoreWatcherStarted) {
        return;
    }
    albumRestoreWatcherStarted = true;

    const runPass = throttle(() => {
        discoverAlbumViewer();

        const now = Date.now();
        for (const [backdrop, state] of [...viewerAlbumStates]) {
            if (!backdrop.isConnected) {
                state.disconnectedSince ??= now;
                if (now - state.disconnectedSince >= DISCONNECTED_GRACE_MS) {
                    if (state.retryTimer !== undefined) {
                        clearTimeout(state.retryTimer);
                    }
                    viewerAlbumStates.delete(backdrop);
                }
                continue;
            }
            state.disconnectedSince = undefined;
            void ensureAlbumRestored(backdrop, state);
        }
    }, RESTORE_WATCHER_THROTTLE_MS);

    useMutationObserver(document.body, runPass, {childList: true, subtree: true, attributes: true, characterData: true});
    runPass();
}

// ==================== локальный апскейл фото во вьюере (GMagpie) ====================

/** Запись кэша апскейла: картинка и need, под который она запрашивалась. */
export interface ViewerUpscaleCacheEntry {
    image: string;
    needW: number;
    needH: number;
}

/**
 * Достаточен ли кэшированный результат для текущего need. Стадия может вырасти после
 * запроса (расширение вьюера, ресайз окна, открытие DevTools): тогда кэш отдавать нельзя -
 * нужен повторный запрос под выросший need. Допуск 2px - на округление бэкенда.
 */
export function cachedUpscaleSufficient(entry: ViewerUpscaleCacheEntry | undefined, needW: number, needH: number): boolean {
    return !!entry && entry.needW >= needW - 2 && entry.needH >= needH - 2;
}

/** Кэш апскейленных фото на сессию (ключи - фото, не URL чата): лимит штук, вытеснение самого старого. */
const viewerUpscaleCache = new Map<string, ViewerUpscaleCacheEntry>();
const VIEWER_UPSCALE_CACHE_LIMIT = 20;
const viewerUpscaleFailedAt = new Map<string, number>();
const VIEWER_UPSCALE_FAILED_LIMIT = 200;
let viewerUpscaleInflight: {key: string; controller: AbortController; needW: number; needH: number} | undefined;
let lastViewerUpscaleFailureAt = 0;

function cacheViewerUpscale(key: string, entry: ViewerUpscaleCacheEntry): void {
    viewerUpscaleCache.delete(key);
    viewerUpscaleCache.set(key, entry);
    while (viewerUpscaleCache.size > VIEWER_UPSCALE_CACHE_LIMIT) {
        const oldest = viewerUpscaleCache.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        viewerUpscaleCache.delete(oldest);
    }
}

function markViewerUpscaleFailure(key: string): void {
    const now = Date.now();
    viewerUpscaleFailedAt.delete(key);
    viewerUpscaleFailedAt.set(key, now);
    while (viewerUpscaleFailedAt.size > VIEWER_UPSCALE_FAILED_LIMIT) {
        const oldest = viewerUpscaleFailedAt.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        viewerUpscaleFailedAt.delete(oldest);
    }
    lastViewerUpscaleFailureAt = now;
}

/**
 * Главная картинка стейджа именно этой подложки: уже подменённая (маркер по
 * ключу фото) или совпавшая по URL с фото. Неуверенности нет - подмены нет:
 * никаких largest-fallback посреди комментариев и аватаров.
 */
function findMainStageImage(backdrop: HTMLElement, photo: PhotoViewerServices['photoService']['photo'], key: string): HTMLImageElement | undefined {
    const modalRoot = backdrop.parentElement ?? backdrop;
    const images = [...modalRoot.querySelectorAll('img')];

    const marked = images.find((img) => img.dataset.vkfixUpscaledFor === key);
    if (marked) {
        return marked;
    }
    if (!photo) {
        return undefined;
    }

    const urls = getPhotoImageUrls(photo);
    let best: HTMLImageElement | undefined;
    let bestArea = 0;
    for (const img of images) {
        const src = img.currentSrc || img.src;
        if (!src || !imageUrlMatchesAny(src, urls)) {
            continue;
        }
        const rect = img.getBoundingClientRect();
        const area = rect.width * rect.height;
        if (area > bestArea) {
            bestArea = area;
            best = img;
        }
    }
    return best;
}

/** Подмена src на том же элементе; повторный проход видит маркер и data URL и пропускает. */
function applyUpscaledImage(img: HTMLImageElement, dataUrl: string, key: string): void {
    if (img.dataset.vkfixUpscaledFor === key && img.src.startsWith('data:image/')) {
        return;
    }
    img.dataset.vkfixUpscaledFor = key;
    img.removeAttribute('srcset');
    img.src = dataUrl;
}

/** Предзагрузка результата в память: подмена после неё мгновенна и без промежуточных кадров. */
function preloadImage(dataUrl: string): Promise<boolean> {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = dataUrl;
    });
}

async function fetchOriginalBlob(url: string, signal: AbortSignal): Promise<Blob> {
    const response = await fetch(url, {mode: 'cors', signal});
    if (!response.ok) {
        throw new Error(`original fetch HTTP ${response.status}`);
    }
    return response.blob();
}

/**
 * Один проход апскейла: текущее фото первой подложки -> фоновая загрузка ->
 * предзагрузка -> кэш -> подмена, если фото за время запроса не сменилось.
 * Смена фото отменяет предыдущий запрос и неудачей не считается.
 */
/** Единый тумблер локального апскейла: boolean или строка "true" из старого хранилища. */
function isLocalUpscaleEnabled(): boolean {
    const value = GlobalConfig.Config.get('localUpscaleEnabled');
    return value === true || value === 'true';
}

const STAGE_INLINE_VAR = '--vkui_internal--inline-size';
const STAGE_BLOCK_VAR = '--vkui_internal--block-size';
const STAGE_MARGIN_INLINE_END_VAR = '--vkui_internal--margin-inline-end';
const STAGE_MARGIN_BLOCK_END_VAR = '--vkui_internal--margin-block-end';

/**
 * Margin из инлайн-переменной VK: px-значение как есть, auto - 0 (auto поглощает
 * свободное место и не является отступом, который надо вычитать из доступной области),
 * переменной нет - null (вызывающий берёт computed style).
 */
export function marginVarPx(inlineStyle: string, varName: string): number | null {
    const pxMatch = inlineStyle.match(new RegExp(`${varName}:\\s*([\\d.]+)px`));
    if (pxMatch) {
        return Number(pxMatch[1]);
    }
    return inlineStyle.includes(`${varName}:`) ? 0 : null;
}
const MIN_STAGE_SIZE = 160;

/** Минимальная поверхность DOM-элемента стадии: настоящие элементы и фейки в тестах. */
export interface StageElementLike {
    parentElement: StageElementLike | null;
    className?: unknown;
    isConnected?: boolean;
    getAttribute(name: string): string | null;
    style: { setProperty(name: string, value: string): void };
    getBoundingClientRect(): { x: number; y: number; width: number; height: number };
}

export interface StageTargetSize {
    w: number;
    h: number;
}

/** Читает px-значения переменных размера стадии из инлайн-стиля; %-значения и отсутствие - null. */
export function readStageVarsPx(el: StageElementLike): { inline: number; block: number } | null {
    const style = el.getAttribute('style') || '';
    const inlineMatch = style.match(/--vkui_internal--inline-size:\s*(\d+)px/);
    const blockMatch = style.match(/--vkui_internal--block-size:\s*(\d+)px/);
    if (!inlineMatch || !blockMatch) {
        return null;
    }
    return {inline: Number(inlineMatch[1]), block: Number(blockMatch[1])};
}

/**
 * Цель для стадии: попаут минус колонка комментариев (по ширине) и весь попаут
 * по высоте; модалка VK при этом следует за стадией через fit-content.
 * Целые px, минимум MIN_STAGE_SIZE по каждой стороне, иначе null (откат без расширения).
 */
export function computeStageTarget(popoutW: number, popoutH: number, commentsW: number): StageTargetSize | null {
    if (!Number.isFinite(popoutW) || !Number.isFinite(popoutH) || !Number.isFinite(commentsW) || commentsW <= 0) {
        return null;
    }
    const w = Math.round(popoutW - commentsW);
    const h = Math.round(popoutH);
    if (w < MIN_STAGE_SIZE || h < MIN_STAGE_SIZE) {
        return null;
    }
    return {w, h};
}

/** Стоят ли на элементе уже целевые px-переменные (сравнение строк, как их пишет setProperty). */
export function stageVarsEqual(inline: unknown, block: unknown, target: StageTargetSize): boolean {
    return inline === `${target.w}px` && block === `${target.h}px`;
}

function classNameIncludes(el: StageElementLike, needle: string): boolean {
    return typeof el.className === 'string' && el.className.includes(needle);
}

/** Ближайший предок картинки с обеими px-переменными, rect которого совпадает с ними (±1px). Граница - модалка, не включая её. */
export function findStageElement(mainImg: StageElementLike, boundary: StageElementLike | null): StageElementLike | null {
    let el = mainImg.parentElement;
    while (el && el !== boundary) {
        const vars = readStageVarsPx(el);
        if (vars) {
            const rect = el.getBoundingClientRect();
            if (Math.abs(rect.width - vars.inline) <= 1 && Math.abs(rect.height - vars.block) <= 1) {
                return el;
            }
        }
        el = el.parentElement;
    }
    return null;
}

/** Предок с заданным подклассом класса (модалка/фрейм VK), подъём не выше fallback. */
function findAncestorByClass(el: StageElementLike, needle: string, fallback: StageElementLike | null): StageElementLike | null {
    let current: StageElementLike | null = el;
    while (current && current !== fallback) {
        if (classNameIncludes(current, needle)) {
            return current;
        }
        current = current.parentElement;
    }
    return current && classNameIncludes(current, needle) ? current : null;
}

/** px-переменные с дробной частью (так VK пишет внутренний блок фото) - для поиска, не для сравнения с целью. */
function readStageVarsPxLoose(el: StageElementLike): { inline: number; block: number } | null {
    const style = el.getAttribute('style') || '';
    const inlineMatch = style.match(/--vkui_internal--inline-size:\s*(\d+(?:\.\d+)?)px/);
    const blockMatch = style.match(/--vkui_internal--block-size:\s*(\d+(?:\.\d+)?)px/);
    if (!inlineMatch || !blockMatch) {
        return null;
    }
    return {inline: Number(inlineMatch[1]), block: Number(blockMatch[1])};
}

/**
 * Внутренний блок фото: ближайший предок картинки (ниже стадии) с px-переменными,
 * rect которых совпадает с ними. VK задаёт его по пропорциям фото в доступной области.
 */
export function findInnerPhotoBox(mainImg: StageElementLike, stageEl: StageElementLike): StageElementLike | null {
    let el = mainImg.parentElement;
    while (el && el !== stageEl) {
        const vars = readStageVarsPxLoose(el);
        if (vars) {
            const rect = el.getBoundingClientRect();
            if (Math.abs(rect.width - vars.inline) <= 1.5 && Math.abs(rect.height - vars.block) <= 1.5) {
                return el;
            }
        }
        el = el.parentElement;
    }
    return null;
}

/** Цель внутреннего блока: вписать пропорции фото в доступную область стадии (целые px). */
export function computeInnerTarget(availW: number, availH: number, naturalW: number, naturalH: number): StageTargetSize | null {
    if (!Number.isFinite(availW) || !Number.isFinite(availH) || !Number.isFinite(naturalW) || !Number.isFinite(naturalH)
        || availW <= 0 || availH <= 0 || naturalW <= 0 || naturalH <= 0) {
        return null;
    }
    const scale = Math.min(availW / naturalW, availH / naturalH);
    return {w: Math.max(1, Math.round(naturalW * scale)), h: Math.max(1, Math.round(naturalH * scale))};
}

/** Ставит целевые px-переменные, только если они ещё не стоят. Возвращает, изменилось ли. */
export function applyStageTarget(el: StageElementLike, target: StageTargetSize): boolean {
    const vars = readStageVarsPx(el);
    if (vars && vars.inline === target.w && vars.block === target.h) {
        return false;
    }
    el.style.setProperty(STAGE_INLINE_VAR, `${target.w}px`);
    el.style.setProperty(STAGE_BLOCK_VAR, `${target.h}px`);
    return true;
}

/** Инлайн translate(px, px) элемента - VK так центрирует модалку в попауте. */
export function readTranslatePx(el: StageElementLike): { x: number; y: number } | null {
    const style = el.getAttribute('style') || '';
    const match = style.match(/transform:\s*translate\((-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px\)/);
    if (!match) {
        return null;
    }
    return {x: Number(match[1]), y: Number(match[2])};
}

/** Новый translate для центрирования rect по попауту: текущий сдвиг плюс дельта к центру. */
export function computeCenteredTranslate(
    current: { x: number; y: number },
    rectOrigin: { x: number; y: number },
    rectSize: { w: number; h: number },
    popoutRect: { x: number; y: number; w: number; h: number },
): { x: number; y: number } {
    const desiredX = popoutRect.x + (popoutRect.w - rectSize.w) / 2;
    const desiredY = popoutRect.y + (popoutRect.h - rectSize.h) / 2;
    return {
        x: Math.round(current.x + (desiredX - rectOrigin.x)),
        y: Math.round(current.y + (desiredY - rectOrigin.y)),
    };
}

/** Обёртка центрирования VK: предок модалки до попаута с инлайн translate. */
function findCenteringWrapper(modalBox: StageElementLike, popout: StageElementLike): StageElementLike | null {
    let el = modalBox.parentElement;
    while (el && el !== popout) {
        if (readTranslatePx(el)) {
            return el;
        }
        el = el.parentElement;
    }
    return null;
}

interface FullscreenStageState {
    stageEl: StageElementLike;
    ctxType: string;
    commentsW: number;
    targetW: number;
    targetH: number;
    wrapperEl: StageElementLike | null;
    wrapperTransform: string | null;
    innerEl: StageElementLike | null;
    innerW: number;
    innerH: number;
    mainImgEl: StageElementLike | null;
}

/**
 * Дешёвая проверка без layout: переменные стадии/внутреннего блока и центрирующий transform ещё наши.
 * Внутренний блок: VK на повторном визите к фото восстанавливает его px-переменные из своего
 * состояния, даже если на предыдущем фото блок был %-цепочкой (innerEl === null в кэше) -
 * поэтому проверяем предков текущей картинки, а не только кэшированный элемент.
 */
function fullscreenStateStillValid(cached: FullscreenStageState, mainImg?: StageElementLike): boolean {
    if (!cached.stageEl.isConnected) {
        return false;
    }
    const vars = readStageVarsPx(cached.stageEl);
    if (!vars || vars.inline !== cached.targetW || vars.block !== cached.targetH) {
        return false;
    }
    if (cached.innerEl && !cached.innerEl.isConnected) {
        return false;
    }
    if (mainImg) {
        let el: StageElementLike | null = mainImg.parentElement;
        while (el && el !== cached.stageEl) {
            const loose = readStageVarsPxLoose(el);
            if (loose) {
                if (el !== cached.innerEl || loose.inline !== cached.innerW || loose.block !== cached.innerH) {
                    return false;
                }
                break;
            }
            el = el.parentElement;
        }
    } else if (cached.innerEl) {
        const innerVars = readStageVarsPx(cached.innerEl);
        if (!innerVars || innerVars.inline !== cached.innerW || innerVars.block !== cached.innerH) {
            return false;
        }
    }
    if (cached.wrapperEl && cached.wrapperTransform) {
        if (!(cached.wrapperEl.getAttribute('style') || '').includes(`transform: ${cached.wrapperTransform}`)) {
            return false;
        }
    }
    return true;
}

const fullscreenStageCache = new WeakMap<object, FullscreenStageState>();
let fullscreenResizeDirty = false;

function isAncestorOf(maybeAncestor: StageElementLike, el: StageElementLike): boolean {
    let current: StageElementLike | null = el.parentElement;
    while (current) {
        if (current === maybeAncestor) {
            return true;
        }
        current = current.parentElement;
    }
    return false;
}

/**
 * Раскрывает стадию вьюера на весь попаут (модалка следует через fit-content).
 * Дешёвый выход: кэшированный элемент с уже стоящими переменными не требует замеров.
 * Любая невалидность - тихий пропуск расширения.
 */
function applyFullscreenStage(backdrop: HTMLElement, mainImg: HTMLImageElement, ctxType: string): void {
    if (window.location.pathname.startsWith('/im')) {
        return;
    }
    const popout = backdrop.parentElement;
    if (!popout) {
        return;
    }

    const cached = fullscreenStageCache.get(backdrop);
    if (cached && cached.ctxType === ctxType && !fullscreenResizeDirty && isAncestorOf(cached.stageEl, mainImg)
        && fullscreenStateStillValid(cached, mainImg)) {
        return;
    }

    let stageEl: StageElementLike | null = null;
    let commentsW: number | undefined;
    let modalBox: StageElementLike | null = null;
    if (cached && cached.ctxType === ctxType && cached.stageEl.isConnected && isAncestorOf(cached.stageEl, mainImg)) {
        const vars = readStageVarsPx(cached.stageEl);
        if (vars && vars.inline === cached.targetW && vars.block === cached.targetH) {
            stageEl = cached.stageEl;
            commentsW = cached.commentsW;
        }
    }
    if (!stageEl) {
        modalBox = findAncestorByClass(mainImg, 'vkitInternalModalBox', popout);
        const boundary = modalBox ?? popout;
        stageEl = findStageElement(mainImg, boundary);
        if (!stageEl) {
            return;
        }
        const vars = readStageVarsPx(stageEl);
        const ours = cached && cached.ctxType === ctxType && cached.stageEl === stageEl && vars
            && vars.inline === cached.targetW && vars.block === cached.targetH;
        if (ours) {
            commentsW = cached.commentsW;
        } else {
            const frame = findAncestorByClass(stageEl, 'PhotoViewerModal__frame', boundary);
            if (!frame) {
                return;
            }
            commentsW = frame.getBoundingClientRect().width - stageEl.getBoundingClientRect().width;
        }
    }

    if (!modalBox) {
        modalBox = findAncestorByClass(mainImg, 'vkitInternalModalBox', popout);
    }
    const popoutRect = popout.getBoundingClientRect();
    // Доступная область уже попаута на служебные отступы VK: margin обёртки центрирования
    // и паддинги скролл-контейнера. Без этого контент шире контейнера - появляются скроллбары
    // попаута, а правый край модалки (кнопки) перекрывается/обрезается.
    const centeringWrapper = modalBox ? findCenteringWrapper(modalBox, popout) : null;
    const scrollEl = (centeringWrapper?.parentElement ?? popout) as unknown as HTMLElement;
    const scrollStyle = getComputedStyle(scrollEl);
    const insets = {
        padL: parseFloat(scrollStyle.paddingLeft) || 0,
        padR: parseFloat(scrollStyle.paddingRight) || 0,
        padT: parseFloat(scrollStyle.paddingTop) || 0,
        padB: parseFloat(scrollStyle.paddingBottom) || 0,
        marginEnd: 0,
        marginBlockEnd: 0,
    };
    if (centeringWrapper) {
        // Margin берём из инлайн-переменных VK, а не из computed style: auto-margin computed
        // отдаёт уже поглощённое свободное место, и вычет его из доступной области ловит
        // высоту на текущем размере VK (модалка «плавно» остаётся маленькой).
        const wrapperInlineStyle = centeringWrapper.getAttribute('style') || '';
        const wrapperStyle = getComputedStyle(centeringWrapper as unknown as HTMLElement);
        insets.marginEnd = marginVarPx(wrapperInlineStyle, STAGE_MARGIN_INLINE_END_VAR)
            ?? (parseFloat(wrapperStyle.marginInlineEnd || wrapperStyle.marginRight) || 0);
        insets.marginBlockEnd = marginVarPx(wrapperInlineStyle, STAGE_MARGIN_BLOCK_END_VAR)
            ?? (parseFloat(wrapperStyle.marginBlockEnd || wrapperStyle.marginBottom) || 0);
    }
    const availW = popoutRect.width - insets.padL - insets.padR - insets.marginEnd;
    const availH = popoutRect.height - insets.padT - insets.padB - insets.marginBlockEnd;
    const target = computeStageTarget(availW, availH, commentsW);
    if (!target || commentsW === undefined) {
        return;
    }
    fullscreenResizeDirty = false;
    applyStageTarget(stageEl, target);

    // Внутренний блок фото VK задаёт по пропорциям в доступной области стадии, но по своим
    // замерам (часто до нашего расширения): расширяем его в ту же доступную область следом.
    let innerEl: StageElementLike | null = null;
    let innerW = 0;
    let innerH = 0;
    const foundInner = findInnerPhotoBox(mainImg, stageEl)
        ?? (cached?.stageEl === stageEl && cached.innerEl && isAncestorOf(cached.innerEl, mainImg) ? cached.innerEl : null);
    if (foundInner && foundInner.parentElement) {
        const availRect = foundInner.parentElement.getBoundingClientRect();
        const innerTarget = computeInnerTarget(availRect.width, availRect.height, mainImg.naturalWidth, mainImg.naturalHeight);
        if (!innerTarget) {
            return;
        }
        applyStageTarget(foundInner, innerTarget);
        innerEl = foundInner;
        innerW = innerTarget.w;
        innerH = innerTarget.h;
    }

    // VK центрирует модалку инлайн translate обёртки, посчитанным под старый размер:
    // после расширения модалку надо перецентрировать, иначе она уезжает вправо/вниз за экран.
    // Центрируем не rect модалки, а обёртку целиком (с её margin) в контентной области
    // скролл-контейнера - иначе margin справа снова вытолкнет контент за попаут (скроллбар).
    let wrapperEl: StageElementLike | null = null;
    let wrapperTransform: string | null = null;
    if (modalBox) {
        wrapperEl = findCenteringWrapper(modalBox, popout);
        const currentTranslate = wrapperEl ? readTranslatePx(wrapperEl) : null;
        if (wrapperEl && currentTranslate) {
            const modalRect = modalBox.getBoundingClientRect();
            const next = computeCenteredTranslate(
                currentTranslate,
                {x: modalRect.x, y: modalRect.y},
                {w: modalRect.width + insets.marginEnd, h: modalRect.height + insets.marginBlockEnd},
                {
                    x: popoutRect.x + insets.padL,
                    y: popoutRect.y + insets.padT,
                    w: popoutRect.width - insets.padL - insets.padR,
                    h: popoutRect.height - insets.padT - insets.padB,
                },
            );
            wrapperTransform = `translate(${next.x}px, ${next.y}px)`;
            wrapperEl.style.setProperty('transform', wrapperTransform);
        }
    }

    fullscreenStageCache.set(backdrop, {stageEl, ctxType, commentsW, targetW: target.w, targetH: target.h, wrapperEl, wrapperTransform, innerEl, innerW, innerH, mainImgEl: mainImg});
}

/** Быстрое переприменение расширения после VK-пересчёта: при попадании в кэш - без layout-замеров. */
function runFastFullscreenExpansion(): void {
    if (!isLocalUpscaleEnabled()) {
        return;
    }
    const backdrop = document.querySelector<HTMLElement>(BACKDROP_SELECTOR);
    if (!backdrop) {
        return;
    }
    if (!fullscreenResizeDirty) {
        const cached = fullscreenStageCache.get(backdrop);
        if (cached && cached.mainImgEl?.isConnected && fullscreenStateStillValid(cached, cached.mainImgEl)) {
            return;
        }
    }
    void runPhotoUpscalePass().catch((e) => {
        Logger.warn('newPhotoViewer: проход апскейла упал', {e});
    });
}

async function runPhotoUpscalePass(): Promise<void> {
    const backdrop = document.querySelector<HTMLElement>(BACKDROP_SELECTOR);
    if (!backdrop || !isLocalUpscaleEnabled()) {
        return;
    }

    const services = findServices(backdrop);
    const photo = services?.photoService.photo;
    if (!services || !photo) {
        return;
    }

    const key = photoKey(photo);
    const mainImg = findMainStageImage(backdrop, photo, key);
    if (!mainImg) {
        return;
    }

    // Расширение - до ветки кэша и расчёта need: кэшированное фото тоже показывается крупным,
    // а запрос уходит под уже расширенную геометрию.
    applyFullscreenStage(backdrop, mainImg, services.listService.context.type);

    const rect = mainImg.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const contentNeed = computeContentNeed(rect.width, rect.height, mainImg.naturalWidth, mainImg.naturalHeight, getComputedStyle(mainImg).objectFit, dpr);
    // Пресет разрешения (2K/4K) заменяет display-need целевым боксом; дальше по effective работают кэш, гейт и лимиты.
    const effectiveNeed = computeEffectiveNeed(contentNeed.needW, contentNeed.needH, GlobalConfig.Config.get('localUpscaleResolution'));
    const needWidth = effectiveNeed.w;
    const needHeight = effectiveNeed.h;
    const needValid = contentNeed.valid && mainImg.complete;

    const cached = viewerUpscaleCache.get(key);
    if (cached && (!needValid || cachedUpscaleSufficient(cached, needWidth, needHeight))) {
        applyUpscaledImage(mainImg, cached.image, key);
        return;
    }
    const original = selectOriginalPhoto(photo);
    if (!original?.url) {
        return;
    }

    const now = Date.now();
    const failedAt = viewerUpscaleFailedAt.get(key);
    // Запрос в полёте под меньший need не покрывает выросшую стадию: абортим и стартуем заново.
    const needGrewDuringFlight = viewerUpscaleInflight?.key === key
        && (needWidth > viewerUpscaleInflight.needW || needHeight > viewerUpscaleInflight.needH);
    const shouldStart = shouldStartViewerUpscale({
        enabled: true,
        needValid,
        sufficient: isLargeEnoughForSize(original.width, original.height, needWidth, needHeight),
        cached: false,
        inflightSameKey: viewerUpscaleInflight?.key === key && !needGrewDuringFlight,
        failedAgeMs: failedAt !== undefined ? now - failedAt : undefined,
        globalCooldownLeftMs: Math.max(0, lastViewerUpscaleFailureAt + VIEWER_UPSCALE_FAILURE_COOLDOWN_MS - now),
    });
    if (!shouldStart) {
        return;
    }

    if (viewerUpscaleInflight && (viewerUpscaleInflight.key !== key || needGrewDuringFlight)) {
        viewerUpscaleInflight.controller.abort();
    }
    const controller = new AbortController();
    viewerUpscaleInflight = {key, controller, needW: needWidth, needH: needHeight};

    try {
        const blob = await fetchOriginalBlob(original.url, controller.signal);
        const dataUrl = await blobToDataUrl(blob, controller.signal);
        const result = await requestUpscale(dataUrl, {
            signal: controller.signal,
            timeoutMs: UPSCALE_TIMEOUT_MS,
            maxWidth: needWidth,
            maxHeight: needHeight,
            upscaler: GlobalConfig.Config.get('localUpscaleMode'),
            url: normalizeUpscaleAddress(GlobalConfig.Config.get('localUpscaleAddress')),
        });
        const preloadOk = await preloadImage(result.image);
        if (!shouldCacheViewerUpscale(preloadOk)) {
            throw new Error('upscaled image failed to preload');
        }

        cacheViewerUpscale(key, {image: result.image, needW: needWidth, needH: needHeight});
        viewerUpscaleFailedAt.delete(key);

        if (controller.signal.aborted || !backdrop.isConnected) {
            return;
        }
        const freshServices = findServices(backdrop);
        const freshPhoto = freshServices?.photoService.photo;
        if (!freshPhoto || photoKey(freshPhoto) !== key) {
            return;
        }
        const freshImg = findMainStageImage(backdrop, freshPhoto, key);
        if (freshImg) {
            applyUpscaledImage(freshImg, result.image, key);
        }
    } catch (e) {
        if (!controller.signal.aborted) {
            markViewerUpscaleFailure(key);
            Logger.warn('newPhotoViewer: апскейл фото не удался, остаёмся с оригиналом', {e, photoKey: key});
        }
    } finally {
        if (viewerUpscaleInflight?.controller === controller) {
            viewerUpscaleInflight = undefined;
        }
    }
}

let photoUpscaleWatcherStarted = false;

/** Наблюдатель апскейла: синглтон, стартует при включённой настройке независимо от гейтов init ниже. */
function watchPhotoUpscale(): void {
    if (photoUpscaleWatcherStarted) {
        return;
    }
    photoUpscaleWatcherStarted = true;

    const runPass = throttle(() => {
        void runPhotoUpscalePass().catch((e) => {
            Logger.warn('newPhotoViewer: проход апскейла упал', {e});
        });
    }, 200);

    useMutationObserver(document.body, runPass, {childList: true, subtree: true, attributes: true, characterData: true});

    // Быстрый путь только для расширения: VK при листании пересчитывает px-переменные стадии,
    // и без этого стадия откатывалась бы к размеру VK до троттленого прохода (мигание).
    // Колбэк коалесцируется в rAF; при попадании в кэш - без layout-замеров.
    let fastScheduled = false;
    const scheduleFast = () => {
        if (fastScheduled) {
            return;
        }
        fastScheduled = true;
        requestAnimationFrame(() => {
            fastScheduled = false;
            runFastFullscreenExpansion();
        });
    };
    useMutationObserver(document.body, scheduleFast, {childList: true, subtree: true, attributes: true, attributeFilter: ['style']});
    window.addEventListener('resize', () => {
        fullscreenResizeDirty = true;
        scheduleFast();
    });

    runPass();
}

/** Сервисы последнего открытого вьюера - нужны инжектору меню, который живёт отдельно. */
let lastViewerServices: PhotoViewerServices | undefined;
/** Подложка того же вьюера: по ней видно, что он ещё открыт, а меню на странице - его. */
let lastViewerBackdrop: Element | undefined;
let keeperMenuWatcherStarted = false;

const normalizeText = (text: string | null): string => (text || '').replace(/\u00a0/g, ' ').trim();

/**
 * Открытое меню - диалог, внутри которого есть листовой элемент с такой подписью
 * (VK рендерит подписи вложенными span). Ищем только внутри диалогов: наблюдатель
 * висит на всей странице, и перебирать все span и div документа на каждую мутацию ленты дорого.
 */
function findMenuByLabel(label: string): Element | undefined {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    return dialogs.findLast((dialog) =>
        [...dialog.querySelectorAll<HTMLElement>('span, div')].some(
            (el) => !el.children.length && normalizeText(el.textContent) === label,
        ),
    );
}

/**
 * Добавляет пункт «Открыть в Хранителе Групп» в меню «Ещё» нового вьюера.
 * Пункт дублирует строку «Открыть оригинал» (она ссылка <a>) и берёт иконку
 * у «Перейти к альбому», если она есть. Пункт меню - не React-узел, поэтому
 * при перерисовке меню наблюдатель добавит его заново.
 */
function injectCommunityKeeperAct() {
    const photo = lastViewerServices?.photoService.photo;
    // как и старая версия: только для фото сообществ
    if (!photo || photo.owner_id >= 0 || !lastViewerBackdrop?.isConnected) {
        return;
    }

    const menu = findMenuByLabel(MENU_MARKER_LABEL);
    if (!menu || menu.querySelector(`[${COMMUNITY_KEEPER_ATTR}]`)) {
        return;
    }

    const rows = [...menu.querySelectorAll<HTMLElement>('a, [role="button"]')];
    const originalRow = rows.find(
        (row) => row instanceof HTMLAnchorElement && normalizeText(row.textContent) === ORIGINAL_ACT_LABEL,
    ) as HTMLAnchorElement | undefined;
    if (!originalRow) {
        return;
    }

    const act = originalRow.cloneNode(true) as HTMLAnchorElement;
    act.setAttribute(COMMUNITY_KEEPER_ATTR, 'true');
    act.href = `https://${window.location.host}/app51658481#/photo${photo.owner_id}_${photo.id}`;
    act.target = '_blank';
    act.rel = 'noopener noreferrer';

    for (const labelEl of act.querySelectorAll<HTMLElement>('span')) {
        if (!labelEl.children.length && normalizeText(labelEl.textContent) === ORIGINAL_ACT_LABEL) {
            labelEl.textContent = COMMUNITY_KEEPER_LABEL;
        }
    }

    const albumIcon = rows
        .find((row) => normalizeText(row.textContent) === ALBUM_ACT_LABEL)
        ?.querySelector('svg');
    const actIcon = act.querySelector('svg');
    if (albumIcon && actIcon) {
        actIcon.replaceWith(albumIcon.cloneNode(true));
    }

    originalRow.parentElement?.append(act);
    Logger.info(`newPhotoViewer: добавили пункт «${COMMUNITY_KEEPER_LABEL}» в меню «Ещё»`);
}

/** Меню «Ещё» открывается по клику, поэтому следим за DOM и подставляем пункт при появлении меню. */
function watchCommunityKeeperMenu() {
    if (keeperMenuWatcherStarted) {
        return;
    }
    keeperMenuWatcherStarted = true;

    const tryInject = throttle(injectCommunityKeeperAct, 100);
    useMutationObserver(document.body, tryInject, {childList: true, subtree: true});
    tryInject();
}

/** Дополнения к новому (vkit) фотопросмотрщику: листание колесом, альбом для одиночных фото и после конца записи. */
export async function initNewPhotoViewer() {
    const wheelEnabled = GlobalConfig.Config.get('pvPhotoSwitchWheel') as boolean;
    const albumForSinglePost = GlobalConfig.Config.get('pvPhotoAlbumForSinglePost') as boolean;
    const keeperActEnabled = GlobalConfig.Config.get('pvPhotoMoreActCommunityKeeper') as boolean;
    const albumAtPostEnd = GlobalConfig.Config.get('pvPhotoAlbumAtPostEnd') as boolean;
    const upscaleEnabled = isLocalUpscaleEnabled();
    if (!wheelEnabled && !albumForSinglePost && !keeperActEnabled && !albumAtPostEnd && !upscaleEnabled) {
        return;
    }

    // наблюдатель апскейла не зависит от поиска подложки и маркера обработанности ниже
    if (upscaleEnabled) {
        watchPhotoUpscale();
    }

    // На прямой ссылке /photo-... вьюер может открываться дольше
    const isDirectPhotoPage = window.location.pathname.startsWith('/photo');
    const backdrop = await querySelectorWithTimeout<HTMLElement>({
        selectors: BACKDROP_SELECTOR,
        timeout: isDirectPhotoPage ? 5000 : 2000,
    });
    if (!backdrop) {
        Logger.info('newPhotoViewer: вьюер не найден');
        return;
    }

    // В мессенджере список фото - история переписки, альбом там не нужен;
    // гейт нужен уже здесь: состояние создаём до маркера и до findServices,
    // чтобы повторные попытки не зависели от одного удачного входа
    const isMessenger = window.location.pathname.startsWith('/im');
    const albumState = (albumForSinglePost && !isMessenger) ? getViewerAlbumState(backdrop) : undefined;
    if (albumState) {
        watchAlbumRestore();
    }

    if (backdrop.hasAttribute(PROCESSED_ATTR)) {
        // обработчики уже зарегистрированы на этот экземпляр вьюера;
        // но контекст списка мог сброситься после вложенного фото - перепроверяем
        if (albumState) {
            void ensureAlbumRestored(backdrop, albumState);
        }
        return;
    }

    const services = findServices(backdrop);
    if (!services) {
        // сервисов ещё нет - не помечаем подложку, попробуем при следующем изменении z
        Logger.info('newPhotoViewer: не нашли сервисы вьюера в файбере');
        return;
    }

    backdrop.setAttribute(PROCESSED_ATTR, 'true');
    lastViewerServices = services;
    lastViewerBackdrop = backdrop;
    if (albumState) {
        albumState.services = services;
    }

    if (keeperActEnabled) {
        watchCommunityKeeperMenu();
    }

    if (wheelEnabled) {
        ensureWheelAttached(backdrop, services, albumState);
    }

    // Перехват попытки листнуть за последнее фото - общий для колеса, стрелок и кликов
    const postEndHook = (albumAtPostEnd && !isMessenger)
        ? enableAlbumAtPostEnd(services, backdrop)
        : undefined;

    if (albumForSinglePost && !isMessenger) {
        if (isSinglePhotoPost(services.listService)) {
            // альбом подключится сразу при открытии - первый лист должен пропустить фото записи
            postEndHook?.expectAlbumAttachedOnOpen();
            const initTargetPhoto = services.photoService.photo;
            attachAlbumOnOpenOnce(services, backdrop, initTargetPhoto ? photoKey(initTargetPhoto) : undefined)
                // если альбом так и не подключился - снимаем пометки, дальше листаем как обычно
                .then((switched) => {
                    if (!switched) {
                        postEndHook?.cancelAlbumAttachedOnOpen();
                    }
                })
                .catch((e) => {
                    postEndHook?.cancelAlbumAttachedOnOpen();
                    Logger.warn('newPhotoViewer: не удалось переключиться на альбом', { e });
                });
        }
    }
}
