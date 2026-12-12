import {useEventListener} from '@vueuse/core';
import {Logger} from '../../../classes/Logger';
import {VKLocation} from '../../../classes/VKLocation';
import {getComposerReplyText, getComposerTextAfterCaret, getComposerTextBeforeCaret} from '../composerText';
import {prefetchHistory, readHistory, watchHistory} from './chatHistory';
import {buildPrompt, buildResponseFormat, BuiltPrompt, estimatePromptTokens} from './prompt';
import {AutocompleteSettings, CHARS_PER_TOKEN, computeCharBudget, readAutocompleteSettings} from './settings';
import {
    answerTokenBudget,
    ApiError,
    getContextLength,
    OpenAiMessage,
    requestVariants,
    shouldRetryWithSmallerContext,
} from './openaiClient';
import {loadImageDataUrl, selectRecentImageUrls} from './chatImages';
import {SuggestionVariant, toSuggestionVariants} from './variants';
import {IMAGE_SUGGESTION_TIMEOUT, suggestImages} from './imageSuggestions';
import {createHistoryStickerService, HISTORY_PROMPT_CHARS, HistoryStickerService} from './historyStickers';
import type {GalleryHistoryEvent} from './gallerySuggestions';
import {PhotoSticker} from '../types';
import {createSuggestionUi, PanelItem, RectLike, SuggestionUi, toRect} from './suggestionUi';
import {isAbortError, withTimeout} from './errors';
import {
    timeoutMessage,
    nextSelection,
    emptyRequestDelay,
    resolveCtrlSpaceAction,
    freshHiddenVariants,
    resolveSuggestionToggle,
    PanelChoice,
    resolvePanelMode,
    nextPanelChoice,
    resolveKeyAction,
    resolveDigitSelect,
    LoadingPhase,
    tickLoading,
    canAdoptComposer,
    shouldRequest,
    resolveFocusOut,
    resolveFocusRestore,
    variantView,
    SuggestionState,
    IDLE_STATE,
    HiddenVariants,
    reduceSuggestion,
    isDraftStillValid,
    shouldAcceptSuggestion,
    isPickerOpenIn,
} from './suggestionState';

let settings: AutocompleteSettings | null = null;
let ui: SuggestionUi | null = null;
let state: SuggestionState = IDLE_STATE;
/** Панель вариантов открыта явно (Ctrl+Space) или закрыта Esc - в отличие от просто готовых вариантов */
let panelChoice: PanelChoice = 'auto';
/** Фаза текущего запроса для индикатора хода */
let loadingPhase: LoadingPhase = 'request';
let loadingTimer: ReturnType<typeof setInterval> | undefined;
let initialized = false;
let currentEditor: HTMLElement | null = null;
let requestController: AbortController | null = null;
let prefetchController: AbortController | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let requestSeq = 0;
let hiddenVariants: HiddenVariants | null = null;
let stickerCatalog: AutocompleteCatalog | undefined;
/** Картинки, выбранные моделью: variantKey → стикер */
let suggestedImages = new Map<string, PhotoSticker>();
/** Время последнего пустого запроса по peer'ам (ограниченная Map) */
const emptyRequestAt = new Map<number, number>();
const EMPTY_REQUEST_PEERS_LIMIT = 20;
let composing = false;
let suppressNextInput = false;
/** Текст до каретки на момент запроса: принятие сверяется с ним */
let requestDraft: string | null = null;
/** Полный ключ черновика на момент запроса: возврат фокуса сверяется с ним */
let requestKey: string | null = null;

let historyService: HistoryStickerService | null = null;

/** Сервис подбора по истории: создаётся при первом обращении, живёт вне черновика */
function ensureHistoryService(): HistoryStickerService {
    if (historyService) {
        return historyService;
    }

    historyService = createHistoryStickerService({
        getPeerId: () => VKLocation.getPeerId(),
        getCatalogVersion: () => stickerCatalog?.getCatalogVersion?.() ?? 0,
        canRequest: () => {
            const settingsNow = readAutocompleteSettings();
            return settingsNow.enabled && settingsNow.imageSuggestions && settingsNow.maxImageSuggestions > 0
                && Boolean(settingsNow.apiKey) && Boolean(settingsNow.apiUrl);
        },
        readHistory: async (peerId, signal) => {
            const context = await readHistory(peerId, {signal, budgetChars: HISTORY_PROMPT_CHARS});
            return context.messages;
        },
        requestBatch: (messages, maxTokens, signal, responseFormat) => requestVariants({
            settings: {...readAutocompleteSettings(), maxSuggestionTokens: maxTokens},
            messages,
            signal,
            responseFormat,
        }),
        searchStickers: (query, limit) => stickerCatalog?.searchStickers(query, limit) ?? [],
        getCatalogWords: () => stickerCatalog?.getCatalogWords?.() ?? [],
        loadImage: (url, signal) => readAutocompleteSettings().sendImages
            ? loadImageDataUrl(url, signal)
            : Promise.resolve(null),
        emit: event => stickerCatalog?.onHistorySuggested?.(event),
        now: () => Date.now(),
    });

    return historyService;
}

/** Подбор стикеров по истории для галереи (вызывается при её открытии) */
export function requestHistoryStickers(): Promise<void> {
    return ensureHistoryService().request();
}

/** Сброс подбора: без аргумента - безусловно, с peerId - только при смене чата */
export function resetHistoryStickers(peerId?: number): void {
    historyService?.reset(peerId);
}

/** После отправки стикера кэш и in-flight этого чата устаревают */
export function clearHistoryStickersForPeer(peerId: number): void {
    historyService?.clearPeer(peerId);
}

/** Каталог фото-стикеров и приёмник предложенных картинок - передаёт messenger() */
export interface AutocompleteCatalog {
    searchStickers(query: string, limit: number): PhotoSticker[];
    /** Версия каталога: меняется после перезагрузки альбомов */
    getCatalogVersion?(): number;
    /** Частые слова подписей каталога: словарь для поисковых запросов модели */
    getCatalogWords?(): string[];
    onSuggestedImages?(stickers: PhotoSticker[]): void;
    /** Видимость панели текстовых подсказок: пока она на экране, попап фото-стикеров скрыт */
    onSuggestionPanelVisibility?(visible: boolean): void;
    /** Подбор стикеров по истории чата для галереи */
    onHistorySuggested?(event: GalleryHistoryEvent): void;
    /** Показать попап фото-стикеров по текущему черновику; false - показывать нечего */
    showStickers?(): boolean;
    /** Скрыть попап и предложенные картинки */
    hideStickers?(): void;
}

/**
 * Инициализация на странице диалога. Первая строка - мастер-настройка:
 * при выключенной ничего не создаётся и не подписывается.
 */
export function initComposerAutocomplete(catalog?: AutocompleteCatalog): void {
    const current = readAutocompleteSettings();
    if (!current.enabled) {
        return;
    }

    stickerCatalog = catalog;
    settings = current;
    ui = ui ?? createSuggestionUi();
    resetComposerAutocomplete();
    startPrefetch();

    // Вход в чат: если composer уже в фокусе, пустая подсказка должна появиться сама
    for (const editor of document.querySelectorAll('.ConvoMain .ComposerInput__input')) {
        if (editor instanceof HTMLElement && isFocused(editor)) {
            currentEditor = editor;
            schedule(editor, 900);
            break;
        }
    }

    if (initialized) {
        return;
    }

    initialized = true;
    // window capture раньше document capture, где сидят обработчики VK
    useEventListener(window, 'keydown', onKeyDown, {capture: true});
    useEventListener(document, 'input', onInput, {capture: true});
    useEventListener(document, 'beforeinput', onBeforeInput, {capture: true});
    useEventListener(document, 'compositionstart', onCompositionStart, {capture: true});
    useEventListener(document, 'compositionend', onCompositionEnd, {capture: true});
    useEventListener(document, 'focusin', onFocusIn, {capture: true});
    useEventListener(document, 'focusout', onFocusOut, {capture: true});
    useEventListener(document, 'selectionchange', onSelectionChange);
    useEventListener(window, 'pagehide', onPageHide);
    void watchHistory(() => VKLocation.getPeerId(), onHistoryChange);
}

/** Сброс при навигации/смене чата/уходе из мессенджера */
export function resetComposerAutocomplete(): void {
    invalidate();
    prefetchController?.abort();
    prefetchController = null;
    composing = false;
    suppressNextInput = false;
    currentEditor = null;
}

function isAutocompletePanelVisible(): boolean {
    return state.variants.length > 0 || state.status === 'info' || Boolean(state.info);
}

/** Открыта ли панель вариантов (с учётом настройки auto-panel) */
export function isPanelOpen(): boolean {
    return resolvePanelMode(panelModeInput()) === 'panel';
}

function panelModeInput(): Parameters<typeof resolvePanelMode>[0] {
    return {
        autoPanel: settings?.autoPanel ?? false,
        panelChoice,
        hasContent: state.variants.length > 0 || Boolean(state.info)
            || state.status === 'loading' || state.status === 'streaming',
        hasVariants: state.variants.length > 0,
    };
}

function startPrefetch(): void {
    prefetchController?.abort();
    prefetchController = new AbortController();

    const peerId = VKLocation.getPeerId();
    if (peerId === undefined || !settings) {
        return;
    }

    prefetchHistory(peerId, {
        signal: prefetchController.signal,
        historyMessages: settings.historyMessages,
    }).catch(() => {
        // отмена/ошибка сети не должны всплывать наружу
    });
}

function editorFromEvent(event: Event): HTMLElement | null {
    const target = event.target;
    if (!(target instanceof Element)) {
        return null;
    }

    const editor = target.closest('.ComposerInput__input');
    if (!(editor instanceof HTMLElement) || !editor.closest('.ConvoMain')) {
        return null;
    }

    return editor;
}

function isPlainCtrlSpace(event: KeyboardEvent): boolean {
    return event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
        && (event.code === 'Space' || event.key === ' ');
}

/** Поле ввода мессенджера, которое можно сфокусировать под Ctrl+Space */
function adoptComposerTarget(): HTMLElement | null {
    const active = document.activeElement;
    const activeEditable = active instanceof HTMLElement
        && (active.matches('input, textarea') || active.isContentEditable);
    // Открытые оверлеи VK и наши окна: фокус за ними не перехватываем
    const overlayOpen = isPickerOpenIn(document)
        || [...document.querySelectorAll('.v-config-popup')].some(element => element.getClientRects().length > 0);
    const galleryOpen = document.querySelector('.v-photo-stickers-gallery') !== null;

    if (!canAdoptComposer({activeEditable, overlayOpen, galleryOpen})) {
        return null;
    }

    return document.querySelector<HTMLElement>('.ConvoMain .ComposerInput__input');
}

/** Каретка в конец текста: иначе accept вставит вариант в начало */
function placeCaretAtEnd(editor: HTMLElement): void {
    const selection = window.getSelection();
    if (!selection) {
        return;
    }

    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
}

function isFocused(editor: HTMLElement): boolean {
    const active = document.activeElement;
    return active === editor || (active !== null && editor.contains(active));
}

function isEditing(editor: HTMLElement): boolean {
    return Boolean(editor.closest('.ConvoMain')?.querySelector('.ConvoComposer__editing'));
}

function selectionCollapsed(): boolean {
    const selection = window.getSelection();
    return Boolean(selection && selection.rangeCount > 0 && selection.isCollapsed);
}

function draftKey(peerId: number, before: string, after: string): string {
    return `${peerId}|${before}\u0000${after}`;
}

function currentDraft(editor: HTMLElement): { before: string; after: string } {
    return {
        before: getComposerTextBeforeCaret(editor),
        after: getComposerTextAfterCaret(editor),
    };
}

function hasDraftModifyingKey(event: KeyboardEvent): boolean {
    if (event.key.length === 1) {
        return true;
    }

    return [
        'Backspace', 'Delete', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End',
    ].includes(event.key);
}

/** Забыть текущую подсказку: отменить запрос и таймеры, сбросить состояние и спрятать UI */
function invalidate(options: {keepSuggestedImages?: boolean} = {}): void {
    stopLoadingTicker();
    requestController?.abort();
    requestController = null;

    if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
    }

    requestDraft = null;
    requestKey = null;
    panelChoice = 'auto';
    hiddenVariants = null;
    if (!options.keepSuggestedImages) {
        clearSuggestedImages();
    }
    state = IDLE_STATE;
    hideUi();
}

/** Скрыть UI и сообщить каталогу, что текстовая панель больше не видна */
function hideUi(): void {
    ui?.hide();
    stickerCatalog?.onSuggestionPanelVisibility?.(false);
}

/** Панель/инфо показаны: попап фото-стикеров должен уйти с экрана */
function markUiVisible(): void {
    stickerCatalog?.onSuggestionPanelVisibility?.(true);
}

/** Очистка карты предложенных картинок с уведомлением каталога (вход не мутируется) */
export function clearSuggestedImagesFor(
    catalog: AutocompleteCatalog | undefined,
    images: Map<string, PhotoSticker>,
): Map<string, PhotoSticker> {
    if (!images.size) {
        return images;
    }

    catalog?.onSuggestedImages?.([]);
    return new Map();
}

/** Предложенные картинки живут до изменения черновика/принятия/сброса */
export function clearSuggestedImages(): void {
    suggestedImages = clearSuggestedImagesFor(stickerCatalog, suggestedImages);
}

function schedule(editor: HTMLElement, delay = 350): void {
    if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
    }

    debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        void runRequest(editor, false);
    }, delay);
}

/** Остановить индикатор хода: варианты, ошибка, отмена или сброс */
function stopLoadingTicker(): void {
    if (loadingTimer !== undefined) {
        clearInterval(loadingTimer);
        loadingTimer = undefined;
    }
}

/** Секундный индикатор ручного запроса: «Жду модель… N с» вместо зависшей строки */
function startLoadingTicker(requestId: number): void {
    stopLoadingTicker();
    const startedAt = Date.now();
    loadingTimer = setInterval(() => {
        const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
        const next = tickLoading(state, requestId, loadingPhase, seconds);
        if (!next) {
            stopLoadingTicker();
            return;
        }

        state = next;
        render();
    }, 1000);
}

function onInput(event: Event): void {
    const editor = editorFromEvent(event);
    if (!editor) {
        return;
    }

    if (suppressNextInput) {
        suppressNextInput = false;
        return;
    }

    invalidate();
    currentEditor = editor;

    const draft = currentDraft(editor);
    schedule(editor, (draft.before + draft.after).trim() ? 350 : 900);
}

function onBeforeInput(event: Event): void {
    const editor = editorFromEvent(event);
    if (!editor || suppressNextInput) {
        return;
    }

    invalidate();
}

function onCompositionStart(event: Event): void {
    if (!editorFromEvent(event)) {
        return;
    }

    composing = true;
    invalidate();
}

function onCompositionEnd(event: Event): void {
    const editor = editorFromEvent(event);
    if (!editor) {
        return;
    }

    composing = false;
    schedule(editor);
}

function onFocusIn(event: Event): void {
    const editor = editorFromEvent(event);
    if (!editor) {
        return;
    }

    currentEditor = editor;

    const draft = currentDraft(editor);
    const peerId = VKLocation.getPeerId();
    const key = peerId !== undefined ? draftKey(peerId, draft.before, draft.after) : null;
    const decision = resolveFocusRestore({
        status: state.status,
        variantsCount: state.variants.length,
        hasRequestKey: requestKey !== null,
        sameDraft: requestKey !== null && requestKey === key,
        editing: isEditing(editor),
    });

    if (decision === 'invalidate') {
        invalidate();
    } else if (decision === 'restore') {
        // Готовые варианты того же черновика возвращаем без запроса
        render();
        return;
    }

    if (!(draft.before + draft.after).trim()) {
        schedule(editor, 600);
    }
}

function onFocusOut(event: Event): void {
    const editor = editorFromEvent(event);
    if (!editor) {
        return;
    }

    setTimeout(() => {
        if (isFocused(editor)) {
            return;
        }

        // Готовые подсказки не выбрасываем: при возврате фокуса они вернутся без запроса.
        // Свёрнутое окно не считается уходом - запрос и подсказки переживают скрытие.
        const decision = resolveFocusOut(state.status, state.variants.length, document.hidden);
        if (decision === 'keep') {
            return;
        }

        if (decision === 'hide-only') {
            hideUi();
            return;
        }

        invalidate();
    }, 0);
}

/** Каретку могли переставить мышью или стрелками без input - тогда подсказка устарела */
function onSelectionChange(): void {
    if (!currentEditor || !isFocused(currentEditor)) {
        return;
    }

    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) {
        invalidate();
        return;
    }

    if (requestDraft !== null && !isDraftStillValid(requestDraft, getComposerTextBeforeCaret(currentEditor))) {
        invalidate();
    }
}

function onKeyDown(event: KeyboardEvent): void {
    let editor = editorFromEvent(event);
    if (!editor) {
        // Ctrl+Space в открытом чате не должен пропадать молча: фокусируем поле и продолжаем
        if (isPlainCtrlSpace(event)) {
            const target = adoptComposerTarget();
            if (target) {
                target.focus();
                placeCaretAtEnd(target);
                editor = target;
            }
        }

        if (!editor) {
            return;
        }
    }

    currentEditor = editor;

    const action = resolveKeyAction(event, {
        panelOpen: isPanelOpen(),
        variantsCount: state.variants.length,
    });

    // Цифры-хинты работают только при открытой панели, иначе это обычный текст
    const digit = resolveDigitSelect(event, state.variants.length);
    if (digit !== null && isPanelOpen()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        state = reduceSuggestion(state, {type: 'select', index: digit});
        render();
        return;
    }

    switch (action) {
        case 'accept':
            event.preventDefault();
            event.stopImmediatePropagation();
            accept();
            return;
        case 'next':
            event.preventDefault();
            event.stopImmediatePropagation();
            state = reduceSuggestion(state, {type: 'next'});
            render();
            return;
        case 'prev':
            event.preventDefault();
            event.stopImmediatePropagation();
            state = reduceSuggestion(state, {type: 'prev'});
            render();
            return;
        case 'dismiss':
            // Esc закрывает только панель: ghost и идущий запрос остаются, Tab по-прежнему принимает.
            // Следующий Esc панели уже не видит и уходит VK
            event.preventDefault();
            event.stopImmediatePropagation();
            panelChoice = 'closed';
            // Esc при видимой панели должен скрыть и попап фото-стикеров
            stickerCatalog?.hideStickers?.();
            render();
            return;
        case 'request': {
            event.preventDefault();
            event.stopImmediatePropagation();
            const draft = currentDraft(editor);
            const key = draftKey(VKLocation.getPeerId() ?? 0, draft.before, draft.after);

            if (stickerCatalog?.showStickers) {
                const fresh = freshHiddenVariants(hiddenVariants, key);
                const toggle = resolveSuggestionToggle({
                    textVisible: isPanelOpen(),
                    textBusy: state.status === 'loading',
                    hasFreshHiddenVariants: fresh !== null,
                    hasVariants: state.variants.length > 0,
                });

                if (toggle === 'show-stickers') {
                    // Нечего показать - текст остаётся как есть
                    if (!stickerCatalog.showStickers()) {
                        return;
                    }

                    // Порядок важен: invalidate обнуляет hiddenVariants
                    const ready = state.status === 'ready' && state.variants.length
                        ? {draftKey: key, variants: state.variants, selected: state.selected}
                        : null;
                    invalidate({keepSuggestedImages: true});
                    hiddenVariants = ready;
                    hideUi();
                    return;
                }

                stickerCatalog.hideStickers?.();
                if (toggle === 'show-text-panel') {
                    // Готовые варианты уже есть - раскрываем панель без нового запроса
                    panelChoice = 'open';
                    render();
                    return;
                }

                if (toggle === 'show-text-restored' && fresh) {
                    requestDraft = draft.before;
                    requestKey = key;
                    panelChoice = 'open';
                    state = {status: 'ready', variants: fresh.variants, selected: fresh.selected};
                    render();
                    return;
                }

                invalidate();
                void runRequest(editor, true);
                return;
            }

            if (!isPanelOpen() && state.variants.length) {
                // Ctrl+Space при ghost-вариантах раскрывает панель, а не запрашивает заново
                panelChoice = 'open';
                render();
                return;
            }

            const fresh = hiddenVariants && hiddenVariants.draftKey === key ? hiddenVariants : null;
            const decision = resolveCtrlSpaceAction({
                panelVisible: isPanelOpen(),
                hasFreshVariants: fresh !== null,
            });

            if (decision === 'show' && fresh) {
                // Показываем уже сгенерированное: сетевого запроса нет
                requestDraft = draft.before;
                requestKey = key;
                state = {status: 'ready', variants: fresh.variants, selected: fresh.selected};
                render();
                return;
            }

            // 'refresh' при открытой панели или 'request' без готовых вариантов
            hiddenVariants = null;
            invalidate();
            void runRequest(editor, true);
            return;
        }
        default:
            if (hasDraftModifyingKey(event)) {
                invalidate();
            }
    }
}

/** В чате появилось сообщение: подсказки к пустому полю построены по старой истории */
function onHistoryChange(): void {
    if (!currentEditor || !isFocused(currentEditor) || composing) {
        return;
    }

    const draft = currentDraft(currentEditor);
    if ((draft.before + draft.after).trim()) {
        return;
    }

    invalidate();
    schedule(currentEditor, 600);
}

function onPageHide(): void {
    resetHistoryStickers();
    resetComposerAutocomplete();
}

async function runRequest(editor: HTMLElement, manual: boolean): Promise<void> {
    if (!settings) {
        return;
    }

    const peerId = VKLocation.getPeerId();
    if (peerId === undefined) {
        return;
    }

    const draft = currentDraft(editor);
    const replyTo = getComposerReplyText(editor);
    const key = draftKey(peerId, draft.before, draft.after);
    const wholeEmpty = !(draft.before + draft.after).trim();
    const cooldownLeft = wholeEmpty ? emptyRequestDelay(emptyRequestAt.get(peerId), Date.now()) : 0;

    const predicate = {
        manual,
        enabled: settings.enabled,
        focused: isFocused(editor),
        selectionCollapsed: selectionCollapsed(),
        composing,
        editing: isEditing(editor),
        // Корень - документ: поповеры VK могут рендериться порталом вне .ConvoMain
        pickerOpen: isPickerOpenIn(document),
        draftLength: draft.before.trim().length,
        wholeEmpty,
        focusTrigger: cooldownLeft === 0,
        alreadyShown: isAutocompletePanelVisible() || state.status === 'loading' || state.status === 'streaming',
    };
    const allowed = shouldRequest(predicate);

    if (!allowed) {
        // Cooldown - единственная причина отказа: перепланируем на остаток, чтобы уложиться в 5 с
        if (!manual && wholeEmpty && cooldownLeft > 0 && shouldRequest({...predicate, focusTrigger: true})) {
            schedule(editor, cooldownLeft);
        }
        return;
    }

    if (wholeEmpty) {
        // LRU по peer'ам: старые записи вытесняются
        emptyRequestAt.delete(peerId);
        emptyRequestAt.set(peerId, Date.now());
        if (emptyRequestAt.size > EMPTY_REQUEST_PEERS_LIMIT) {
            const oldest = emptyRequestAt.keys().next().value;
            if (oldest !== undefined) {
                emptyRequestAt.delete(oldest);
            }
        }
    }

    requestController?.abort();
    const controller = new AbortController();
    requestController = controller;
    const requestId = ++requestSeq;
    requestDraft = draft.before;
    requestKey = key;
    if (manual) {
        // Ручной запрос - явное намерение видеть панель
        panelChoice = 'open';
    }

    loadingPhase = 'request';
    state = reduceSuggestion(state, {type: 'request', requestId, info: manual ? 'Загрузка…' : undefined});
    render();
    if (manual) {
        startLoadingTicker(requestId);
    }

    if (!settings.apiKey) {
        if (manual) {
            state = reduceSuggestion(state, {type: 'info', text: 'API-ключ не задан - откройте настройки VK Fix'});
            render();
        } else {
            state = IDLE_STATE;
        }
        return;
    }

    if (!settings.apiUrl) {
        if (manual) {
            state = reduceSuggestion(state, {type: 'info', text: 'API URL не задан - откройте настройки VK Fix'});
            render();
        } else {
            state = IDLE_STATE;
        }
        return;
    }

    const activeSettings = settings;
    // Два разных бюджета: сбор контекста (история, /v1/models, картинки) и сам ответ модели.
    // Холодный prefill большой модели может занимать десятки секунд, поэтому у ответа таймаут больше.
    let timeoutPhase: 'context' | 'model' | undefined;
    const contextScope = withTimeout(controller.signal, 15000, () => {
        timeoutPhase = 'context';
    });
    let modelScope: ReturnType<typeof withTimeout> | undefined;

    try {
        loadingPhase = 'context';
        const contextLength = await getContextLength(activeSettings, contextScope.signal);
        const budget = computeCharBudget(activeSettings.maxContextChars, contextLength);
        const context = await readHistory(peerId, {
            signal: contextScope.signal,
            historyMessages: activeSettings.historyMessages,
            budgetChars: budget,
        });

        if (requestId !== requestSeq) {
            return;
        }

        if (contextScope.signal.aborted) {
            if (!controller.signal.aborted) {
                state = reduceSuggestion(state, {type: 'fail', requestId});
                render();
            }
            return;
        }

        const imageDataUrls: string[] = [];
        if (activeSettings.sendImages && activeSettings.maxImages > 0) {
            const urls = selectRecentImageUrls(context.messages, activeSettings.maxImages);
            const loaded = await Promise.allSettled(urls.map(url => loadImageDataUrl(url, contextScope.signal)));
            for (const result of loaded) {
                if (result.status === 'fulfilled' && result.value) {
                    imageDataUrls.push(result.value);
                }
            }
        }

        // allSettled глотает отмену, поэтому таймаут фазы контекста проверяем отдельно
        if (contextScope.signal.aborted) {
            if (!controller.signal.aborted) {
                state = reduceSuggestion(state, {type: 'fail', requestId});
                render();
            }
            return;
        }

        const makePrompt = (maxChars: number): BuiltPrompt => buildPrompt({
            draftBefore: draft.before,
            draftAfter: draft.after,
            replyTo,
            messages: context.messages,
            title: context.title,
            ownerName: context.ownerName,
            ownerId: context.ownerId,
            maxChars,
            variants: activeSettings.variants,
            imageDataUrls,
        });

        contextScope.clear();
        loadingPhase = 'model';
        modelScope = withTimeout(controller.signal, 60000, () => {
            timeoutPhase = 'model';
        });
        await requestWithRetry(activeSettings, makePrompt, budget, contextLength, modelScope.signal, requestId, draft.before, draft.after, manual);
    } catch (error) {
        if (isAbortError(error)) {
            if (!controller.signal.aborted) {
                state = reduceSuggestion(state, manual
                    ? {type: 'fail', requestId, message: timeoutMessage(timeoutPhase)}
                    : {type: 'fail', requestId});
                render();
            }
            return;
        }

        if (error instanceof ApiError) {
            // Диагностика нужна в обоих режимах: автоматический молчит только в UI
            Logger.error('composerAutocomplete: ошибка API', error.status, error.body);
            state = reduceSuggestion(state, manual
                ? {type: 'fail', requestId, message: `Ошибка API: ${error.status}`}
                : {type: 'fail', requestId});
            render();
            return;
        }

        Logger.error('composerAutocomplete: ошибка запроса', error);
        state = reduceSuggestion(state, manual
            ? {type: 'fail', requestId, message: 'Ошибка запроса - проверьте API URL, ключ и модель'}
            : {type: 'fail', requestId});
        render();
    } finally {
        stopLoadingTicker();
        contextScope.clear();
        modelScope?.clear();
        if (requestController === controller) {
            requestController = null;
        }
    }
}

async function requestWithRetry(
    activeSettings: AutocompleteSettings,
    makePrompt: (maxChars: number) => BuiltPrompt,
    budget: number,
    contextLength: number | undefined,
    signal: AbortSignal,
    requestId: number,
    draft: string,
    draftAfter: string,
    manual: boolean,
): Promise<void> {
    const run = async (maxChars: number): Promise<string[]> => {
        const prompt = makePrompt(maxChars);
        const promptTokens = estimatePromptTokens(prompt);
        Logger.info('composerAutocomplete: промпт', {
            messages: prompt.usedMessages,
            dropped: prompt.droppedMessages,
            tokens: promptTokens,
            replyChars: prompt.replyChars,
        });
        return requestVariants({
            // Лимит ответа - на каждый вариант, а не общий на всех. Вариант - сообщение целиком,
            // поэтому сверх настройки - место под повтор черновика и текста после каретки
            settings: {
                ...activeSettings,
                maxSuggestionTokens: answerTokenBudget({
                    maxPerVariant: activeSettings.maxSuggestionTokens + Math.ceil((draft.length + draftAfter.length) / CHARS_PER_TOKEN),
                    variants: activeSettings.variants,
                    promptTokens,
                    contextLength,
                }),
            },
            messages: prompt.messages as OpenAiMessage[],
            responseFormat: buildResponseFormat(activeSettings.variants),
            signal,
            onVariants: variants => {
                if (requestId !== requestSeq || signal.aborted) {
                    return;
                }

                // Первые варианты пришли - тикающий индикатор больше не нужен
                stopLoadingTicker();

                const cleaned = toSuggestionVariants(variants, {
                    draft,
                    draftAfter,
                    limit: activeSettings.variants,
                    keyPrefix: requestId,
                    sent: prompt.sentTexts,
                });
                state = reduceSuggestion(state, {type: 'variants', requestId, variants: cleaned});
                render();
            },
        });
    };

    try {
        await run(budget);
    } catch (error) {
        if (error instanceof ApiError && shouldRetryWithSmallerContext(error.status, error.body) && !signal.aborted) {
            await run(Math.max(1000, Math.floor(budget / 2)));
        } else {
            throw error;
        }
    }

    if (requestId === requestSeq && !signal.aborted) {
        state = reduceSuggestion(state, {type: 'done', requestId});
        if (state.status === 'idle' && manual) {
            state = reduceSuggestion(state, {type: 'info', text: 'Модель не предложила вариантов'});
        }
        render();
        // Пустое поле - готовые ответы: фото-стикеры к ним не подбираем, без ввода попап пуст
        if ((draft + draftAfter).trim()) {
            void runImageSuggestions(activeSettings, requestId, signal, draft, draftAfter);
        }
    }
}

/**
 * Фаза картинок: не блокирует текстовый ответ и не переживает отмену.
 * Каталог, настройки и таймаут проверяются до первого запроса.
 */
async function runImageSuggestions(
    activeSettings: AutocompleteSettings,
    requestId: number,
    parentSignal: AbortSignal,
    draft: string,
    draftAfter: string,
): Promise<void> {
    if (!activeSettings.imageSuggestions || activeSettings.maxImageSuggestions <= 0 || !stickerCatalog) {
        // Настройка выключена - убираем и остатки прошлого подбора из попапа/галереи
        clearSuggestedImages();
        return;
    }

    const variants = state.variants;
    if (!variants.length || requestId !== requestSeq || parentSignal.aborted) {
        return;
    }

    const scope = withTimeout(parentSignal, IMAGE_SUGGESTION_TIMEOUT, () => {
        Logger.warn('composerAutocomplete: картинки к вариантам не успели за 30 с');
    });

    try {
        const images = await suggestImages(
            // Ключевые слова ищем по сообщению целиком: сама вставка бывает обрывком слова
            variants.map(variant => ({variantKey: variant.variantKey, text: `${draft}${variant.text}${draftAfter}`})),
            {
                requestBatch: (messages, maxTokens, signal, responseFormat) => requestVariants({
                    settings: {...activeSettings, maxSuggestionTokens: maxTokens},
                    messages,
                    signal,
                    responseFormat,
                }),
                searchStickers: (query, limit) => stickerCatalog?.searchStickers(query, limit) ?? [],
                catalogWords: stickerCatalog.getCatalogWords?.(),
                loadImage: activeSettings.sendImages
                    ? (url, signal) => loadImageDataUrl(url, signal)
                    : undefined,
            },
            {maxImages: activeSettings.maxImageSuggestions},
            scope.signal,
        );

        if (!images.size || requestId !== requestSeq || scope.signal.aborted) {
            return;
        }

        suggestedImages = images;
        // Картинки больше не прикрепляем к вариантам: они показываются только в попапе/галерее
        stickerCatalog?.onSuggestedImages?.([...images.values()]);
    } catch (error) {
        if (!isAbortError(error)) {
            Logger.error('composerAutocomplete: ошибка подбора картинок', error);
        }
    } finally {
        scope.clear();
    }
}

function render(): void {
    if (!ui || !currentEditor) {
        return;
    }

    const editor = currentEditor;
    // Запрос переживает уход фокуса, но рисовать можно только у своей каретки:
    // иначе ghost встанет туда, где сейчас выделение на странице. Вернёт onFocusIn
    const caret = isFocused(editor) ? caretRect(editor) : null;
    if (!caret) {
        hideUi();
        return;
    }

    const caretLike = toRect(caret);
    const editorLike = toRect(editor.getBoundingClientRect());

    const mode = resolvePanelMode(panelModeInput());
    panelChoice = nextPanelChoice(panelChoice, mode);

    if (mode === 'hidden') {
        hideUi();
        return;
    }

    if (mode === 'ghost-only') {
        // Панель не запрошена: только ghost в поле, меню не перекрывает чат
        ui.showGhost(variantView(state.variants, state.selected).ghostText, caretLike, editorLike, editor);
        ui.hidePanel();
        stickerCatalog?.onSuggestionPanelVisibility?.(false);
        return;
    }

    if ((state.status === 'loading' || state.status === 'info') && state.info) {
        hideUi();
        ui.showInfo(state.info, caretLike, editorLike, editor);
        markUiVisible();
        return;
    }

    if (!state.variants.length) {
        hideUi();
        // Пока вариантов нет, честнее показать загрузку, чем пустоту или недописанные строки
        if (state.status === 'loading' || state.status === 'streaming') {
            ui.showInfo('Загрузка…', caretLike, editorLike, editor);
            markUiVisible();
        }
        return;
    }

    const selected = variantView(state.variants, state.selected);
    ui.showGhost(selected.ghostText, caretLike, editorLike, editor);
    ui.showPanel(
        state.variants.map((_, index) => variantView(state.variants, index).panelItem),
        state.selected,
        caretLike,
        editorLike,
        index => {
            state = reduceSuggestion(state, {type: 'select', index});
            accept();
        },
        hovered => {
            const target = nextSelection(state.selected, hovered, state.variants.length);
            if (target === state.selected) {
                return;
            }

            state = reduceSuggestion(state, {type: 'select', index: target});
            // Без перестроения панели: обновляем только подсветку, хинты и ghost
            ui?.setSelected(state.selected, variantView(state.variants, state.selected).ghostText);
        },
        editor,
    );
    markUiVisible();
}

/** Прямоугольник каретки, только если она внутри editor */
function caretRect(editor: HTMLElement): DOMRect | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !editor.contains(selection.getRangeAt(0).startContainer)) {
        return null;
    }

    const range = selection.getRangeAt(0).cloneRange();
    let rect: DOMRect | null = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
        const node = range.startContainer;
        const element = node.nodeType === Node.ELEMENT_NODE
            ? node as Element
            : node.parentElement;
        rect = element?.getBoundingClientRect() ?? null;
    }

    return rect;
}

function accept(): void {
    const variant = state.variants[state.selected]?.text;
    if (!variant || !currentEditor) {
        return;
    }

    // Каретку могли сдвинуть после запроса - вставлять чужой вариант нельзя
    if (!shouldAcceptSuggestion(requestDraft, getComposerTextBeforeCaret(currentEditor), selectionCollapsed())) {
        invalidate({keepSuggestedImages: true});
        return;
    }

    const editor = currentEditor;
    invalidate();
    suppressNextInput = true;
    insertText(editor, variant);
    setTimeout(() => {
        suppressNextInput = false;
    }, 0);
}

/**
 * Вставка текста в contenteditable. execCommand - основной путь: он генерирует
 * нативные beforeinput/input, которые VK обрабатывает как обычный ввод.
 */
function insertText(editor: HTMLElement, text: string): boolean {
    editor.focus();

    try {
        if (document.execCommand('insertText', false, text)) {
            return true;
        }
    } catch {
        // падаем в Range-fallback
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return false;
    }

    const range = selection.getRangeAt(0);
    range.deleteContents();

    const fragment = document.createDocumentFragment();
    text.split('\n').forEach((line, index) => {
        if (index > 0) {
            fragment.appendChild(document.createElement('br'));
        }
        fragment.appendChild(document.createTextNode(line));
    });

    const lastNode = fragment.lastChild;
    range.insertNode(fragment);

    // Каретку - за вставленный текст, иначе следующий ввод уйдёт перед ним
    if (lastNode) {
        const after = document.createRange();
        after.setStartAfter(lastNode);
        after.collapse(true);
        selection.removeAllRanges();
        selection.addRange(after);
    }

    editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}));
    return true;
}
