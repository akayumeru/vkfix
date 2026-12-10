import {throttle} from "es-toolkit";
import {useMutationObserver} from "@vueuse/core";
import {Logger} from "../classes/Logger";
import {GlobalConfig} from "../GlobalConfig";
import {querySelectorWithTimeout} from "../common/helpers/querySelectorWithTimeout";
import {sleep} from "../common/helpers/sleep";

/**
 * VK переписал фотопросмотрщик на vkit - старого `#pv_box` и глобального
 * `window.Photoview` больше нет, а навигацией по фото управляю сервисы
 * модалки, которые мы достаём из React-файбера подложки вьюера.
 */
interface PhotoViewerServices {
    photoService: {
        photo?: { id: number; owner_id: number; album_id: number };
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

/**
 * Не листаем фото, если пользователь крутит небольшую прокручиваемую панель
 * (комментарии, описание, меню). Контейнер на всю высоту модалки не считаем
 * панелью: у вьюера он всегда чуть переполнен и крутится сам VK вместо нас.
 */
function isInsideScrollableArea(target: EventTarget | null, boundary: Element): boolean {
    let element = target instanceof Element ? target : null;
    const boundaryHeight = boundary.getBoundingClientRect().height;
    while (element && element !== boundary) {
        const { overflowY } = getComputedStyle(element);
        const isPanel = element.getBoundingClientRect().height < boundaryHeight * 0.9;
        if (isPanel && /auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight + 4) {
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
            if (event.deltaY > 0) {
                services.showNext();
            } else {
                services.showPrevious();
            }
        } catch (e) {
            Logger.warn('newPhotoViewer: сервисы вьюера отказались переключать фото', { e });
        }
    }, { capture: true, passive: false });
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

/**
 * ВК открывает пост с одной фотографией в контексте `single` - пролистывать нечего.
 * Встроенный откат на альбом (switchToPhotoAlbum внутри load) срабатывает только
 * когда фото не нашлось в списке, поэтому включаем его сами сразу при открытии.
 * Возвращает true, только когда альбом действительно подключился.
 */
async function switchSinglePostToAlbum(services: PhotoViewerServices, viewerElement: Element): Promise<boolean> {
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

    return switchToPhotoAlbumAndLoad(services, viewerElement);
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
async function switchToPhotoAlbumAndLoad(services: PhotoViewerServices, viewerElement: Element): Promise<boolean> {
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
    if (!wheelEnabled && !albumForSinglePost && !keeperActEnabled && !albumAtPostEnd) {
        return;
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

    if (backdrop.hasAttribute(PROCESSED_ATTR)) {
        // обработчики уже зарегистрированы на этот экземпляр вьюера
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

    if (keeperActEnabled) {
        watchCommunityKeeperMenu();
    }

    // сама подложка - фон с pointer-events: none, колесо ловим на корне модалки (её родителе)
    const modalRoot = backdrop.parentElement ?? backdrop;

    // В мессенджере список фото - история переписки, альбом там не нужен
    const isMessenger = window.location.pathname.startsWith('/im');

    if (wheelEnabled) {
        attachPhotoSwitchWheel(modalRoot, backdrop, services);
    }

    // Перехват попытки листнуть за последнее фото - общий для колеса, стрелок и кликов
    const postEndHook = (albumAtPostEnd && !isMessenger)
        ? enableAlbumAtPostEnd(services, backdrop)
        : undefined;

    if (albumForSinglePost && !isMessenger) {
        if (isSinglePhotoPost(services.listService)) {
            // альбом подключится сразу при открытии - первый лист должен пропустить фото записи
            postEndHook?.expectAlbumAttachedOnOpen();
            switchSinglePostToAlbum(services, backdrop)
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
