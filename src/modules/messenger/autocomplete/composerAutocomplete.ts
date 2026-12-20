import {useEventListener} from '@vueuse/core';
import {Logger} from '../../../classes/Logger';
import {VKLocation} from '../../../classes/VKLocation';
import {getComposerReplyText, getComposerTextAfterCaret, getComposerTextBeforeCaret} from '../composerText';
import {ChatMessage, prefetchHistory, readHistory, watchHistory} from './chatHistory';
import {buildPrompt, buildResponseFormat, BuiltPrompt, estimatePromptTokens, stickerListBudget, truncateStickerCaptions} from './prompt';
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
import {isLiteralEcho, SuggestionVariant, toSuggestionVariants} from './variants';
import {PhotoSticker} from '../types';
import {getPhotoStickerUrl} from '../photoStickerUtils';
import {STOP_WORDS} from '../../../classes/sticker-search/config';
import {createSuggestionUi, PanelItem, RectLike, SuggestionUi, toRect} from './suggestionUi';
import {isAbortError, withTimeout} from './errors';
import {
    timeoutMessage,
    nextSelection,
    emptyRequestDelay,
    PanelChoice,
    resolvePanelMode,
    nextPanelChoice,
    isRequestHotkey,
    resolveKeyAction,
    LoadingPhase,
    tickLoading,
    canAdoptComposer,
    shouldRequest,
    resolveFocusOut,
    resolveFocusRestore,
    variantView,
    SuggestionState,
    IDLE_STATE,
    reduceSuggestion,
    isDraftStillValid,
    shouldAcceptSuggestion,
    isPickerOpenIn,
    emptySuggestionMessage,
    isSearchPhrase,
} from './suggestionState';

let settings: AutocompleteSettings | null = null;
let ui: SuggestionUi | null = null;
let state: SuggestionState = IDLE_STATE;
/** Панель вариантов открыта явно (Ctrl+Shift+Space) или закрыта Esc - в отличие от просто готовых вариантов */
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
let stickerCatalog: AutocompleteCatalog | undefined;
/** Картинки, выбранные моделью: variantKey → стикер */
let suggestedImages = new Map<string, PhotoSticker>();
/** Полоса фото-стикеров в панели: выбранные моделью, затем найденные по тексту черновика */
let panelStickers: PhotoSticker[] = [];
/** Выбранный стикер панели (индекс среди стикеров); null - выбран текстовый вариант */
let stickerIndex: number | null = null;
/** Кандидаты последнего запроса: номер из ответа модели указывает сюда */
let stickerCandidates: PhotoSticker[] = [];
/** Запас токенов ответа на поле sticker одного варианта */
const STICKER_FIELD_TOKENS = 16;
/** Время последнего пустого запроса по peer'ам (ограниченная Map) */
const emptyRequestAt = new Map<number, number>();
const EMPTY_REQUEST_PEERS_LIMIT = 20;
let composing = false;
let suppressNextInput = false;
/** Текст до каретки на момент запроса: принятие сверяется с ним */
let requestDraft: string | null = null;
/** Полный ключ черновика на момент запроса: возврат фокуса сверяется с ним */
let requestKey: string | null = null;

/** Каталог фото-стикеров и приёмник предложенных картинок - передаёт messenger() */
export interface AutocompleteCatalog {
    searchStickers(query: string, limit: number): PhotoSticker[];
    /** Весь каталог в стабильном порядке: модель выбирает стикер среди всех */
    allStickers(): PhotoSticker[];
    /** Версия каталога: меняется после перезагрузки альбомов */
    getCatalogVersion?(): number;
    onSuggestedImages?(stickers: PhotoSticker[]): void;
    /** Видимость панели текстовых подсказок: пока она на экране, попап фото-стикеров скрыт */
    onSuggestionPanelVisibility?(visible: boolean): void;
    /** Отправить фото-стикер, выбранный в панели */
    sendSticker?(sticker: PhotoSticker): void;
    /** Скрыть попап и предложенные картинки */
    hideStickers?(): void;
}

/**
 * Инициализация на странице диалога. Первая строка - мастер-настройка:
 * при выключенной ничего не создаётся и не подписывается.
 */
export function initComposerAutocomplete(catalog?: AutocompleteCatalog): void {
    const current = readAutocompleteSettings();
    // Обе опции сняты - показывать нечего, как при выключенной главной галочке
    if (!current.enabled || (!current.textVariants && !(catalog && current.imageSuggestions && current.maxImageSuggestions > 0))) {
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
    if (!settings?.textVariants) {
        // Только фото-стикеры: ghost нет, лента показывается сама, когда модель выбрала стикеры
        return {autoPanel: true, panelChoice, hasContent: panelStickers.length > 0 || Boolean(state.info), hasVariants: false};
    }

    return {
        autoPanel: settings.autoPanel,
        panelChoice,
        hasContent: state.variants.length > 0 || Boolean(state.info)
            || state.status === 'loading' || state.status === 'streaming',
        hasVariants: state.variants.length > 0,
    };
}

/** Текстовые варианты в ленте: при выключенной опции их нет, хотя модель их пишет (по ним выбирает стикер) */
function shownVariants(): SuggestionVariant[] {
    return settings?.textVariants ? state.variants : [];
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

/** Поле ввода мессенджера, которое можно сфокусировать под Ctrl+Shift+Space */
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
    panelStickers = [];
    stickerIndex = null;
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
        // Ctrl+Shift+Space в открытом чате не должен пропадать молча: фокусируем поле и продолжаем
        if (isRequestHotkey(event)) {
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
        variantsCount: shownVariants().length,
    });

    switch (action) {
        case 'accept':
            // Tab - только текст из ghost: карточку ленты (и стикер) выбирают кликом
            event.preventDefault();
            event.stopImmediatePropagation();
            accept();
            return;
        case 'dismiss':
            // Esc закрывает только панель: ghost и идущий запрос остаются, Tab по-прежнему принимает.
            // Следующий Esc панели уже не видит и уходит VK
            event.preventDefault();
            event.stopImmediatePropagation();
            panelChoice = 'closed';
            // Без панели Tab принимает ghost-текст, а не стикер из скрытой панели
            stickerIndex = null;
            // Esc при видимой панели должен скрыть и попап фото-стикеров
            stickerCatalog?.hideStickers?.();
            render();
            return;
        case 'request': {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!isPanelOpen() && state.variants.length) {
                // Ctrl+Shift+Space при ghost-вариантах раскрывает панель, а не запрашивает заново
                panelChoice = 'open';
                render();
                return;
            }

            // Открытая панель - перезапрос, без вариантов - новый запрос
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
    resetComposerAutocomplete();
}

async function runRequest(editor: HTMLElement, manual: boolean): Promise<void> {
    if (!settings) {
        return;
    }

    // Только фото-стикеры: авто-запрос показать нечего (pickStickers отбрасывает его стикеры),
    // а каждый такой запрос гонял бы модель с каталогом в промпте впустую
    if (!manual && !settings.textVariants) {
        Logger.info('composerAutocomplete: авто-запрос пропущен - текстовые варианты выключены');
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
        // Последнее входящее с текстом: на него отвечает стикер, его слова не должны эхом
        // повторяться в подписи стикера
        const lastIncoming = [...context.messages].reverse()
            .find(message => !message.isOut && message.text.trim())?.text ?? '';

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

        // Стикеры к вариантам - в том же ответе модели: весь каталог подписями в промпте
        const stickerSuggestions = Boolean(stickerCatalog)
            && activeSettings.imageSuggestions && activeSettings.maxImageSuggestions > 0;
        if (stickerSuggestions && stickerCatalog) {
            const all = stickerCatalog.allStickers()
            const listBudget = stickerListBudget({
                maxChars: budget,
                variants: activeSettings.variants,
                title: context.title,
                ownerName: context.ownerName,
                ownerId: context.ownerId,
                sticker: true,
            })
            stickerCandidates = all.slice(0, truncateStickerCaptions(all.map(stickerCaption), listBudget).length)
        } else {
            stickerCandidates = []
        }
        const stickerCaptions = stickerCandidates.map(stickerCaption);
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
            stickerCaptions,
            stickerSuggestions,
        });

        contextScope.clear();
        loadingPhase = 'model';
        modelScope = withTimeout(controller.signal, 60000, () => {
            timeoutPhase = 'model';
        });
        await requestWithRetry(activeSettings, makePrompt, budget, contextLength, modelScope.signal, requestId, draft.before, draft.after, manual, stickerSuggestions, lastIncoming);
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
    withSticker: boolean,
    lastIncoming: string,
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
                    maxPerVariant: activeSettings.maxSuggestionTokens + Math.ceil((draft.length + draftAfter.length) / CHARS_PER_TOKEN)
                        + (withSticker ? STICKER_FIELD_TOKENS : 0),
                    variants: activeSettings.variants,
                    promptTokens,
                    contextLength,
                }),
            },
            messages: prompt.messages as OpenAiMessage[],
            responseFormat: buildResponseFormat(activeSettings.variants, withSticker),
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
        pickStickers(activeSettings, state.variants, manual, lastIncoming);
        const message = emptySuggestionMessage({
            manual,
            textVariants: activeSettings.textVariants,
            variantsCount: state.variants.length,
            stickersCount: panelStickers.length,
        });
        if (message) {
            state = reduceSuggestion(state, {type: 'info', text: message});
        }
        render();
    }
}

/**
 * Стикеры из того же ответа модели, без новых запросов: модель называет номер кандидата
 * или ключевые слова. Предсказания показываем только после явного Ctrl+Shift+Space.
 */
function pickStickers(activeSettings: AutocompleteSettings, variants: SuggestionVariant[], manual: boolean, lastIncoming: string): void {
    if (!stickerCatalog) {
        return;
    }

    const catalog = stickerCatalog;
    if (!manual) {
        // Авто-запрос стикеры не открывает: и ленту, и попап очищаем
        panelStickers = [];
        clearSuggestedImages();
        return;
    }

    const images = new Map<string, PhotoSticker>();
    if (activeSettings.imageSuggestions) {
        for (const variant of variants) {
            if (images.size >= activeSettings.maxImageSuggestions) {
                break;
            }

            const choice = variant.stickerChoice?.trim() ?? '';
            const numeric = /^\d+$/.test(choice);
            // Со списком кандидатов - номер; без списка - ключевые слова для поиска по каталогу
            const sticker = numeric
                ? stickerCandidates[Number(choice) - 1]
                : !stickerCandidates.length && isSearchPhrase(choice)
                    ? searchStickerByPhrase(catalog.searchStickers, choice)
                    : undefined;
            if (sticker && !isLiteralEcho(sticker.suggestions, lastIncoming) && ![...images.values()].includes(sticker)) {
                images.set(variant.variantKey, sticker);
            }
        }
    }

    Logger.info('composerAutocomplete: стикеры из ответа модели', {
        queries: variants.map(variant => variant.stickerChoice),
        found: images.size,
    });

    if (images.size) {
        suggestedImages = images;
        // Попап показывает их, пока панель закрыта
        catalog.onSuggestedImages?.([...images.values()]);
    }

    // Только выбранные моделью: добивка поиском по черновику давала случайные стикеры
    panelStickers = [...images.values()];
}

function stickerCaption(sticker: PhotoSticker): string {
    return sticker.suggestions.join(' / ').replace(/\s+/g, ' ').slice(0, 120);
}

/**
 * Слова словесного фолбэка: от 3 букв и не стоп-слова - общее слово («это»)
 * не должно вытягивать пороговое нерелевантное совпадение.
 */
export function fallbackWords(choice: string): string[] {
    const seen = new Set<string>();

    return choice.trim().split(/\s+/)
        .map(word => word.toLocaleLowerCase())
        .filter(word => /^[\p{L}]+$/u.test(word) && [...word].length >= 3 && !STOP_WORDS.has(word))
        .filter(word => !seen.has(word) && Boolean(seen.add(word)));
}

/**
 * Стикер по словесному выбору модели: сначала вся фраза, затем отдельные значимые слова.
 * Если ничего не нашлось - undefined: лучше ничего, чем случайный стикер.
 */
export function searchStickerByPhrase(
    search: (query: string, limit: number) => PhotoSticker[],
    choice: string,
): PhotoSticker | undefined {
    const queries = [...new Set([choice.trim(), ...fallbackWords(choice)])].filter(Boolean);

    for (const query of queries) {
        const found = search(query, 1)[0];
        if (found) {
            return found;
        }
    }

    return undefined;
}

/** Строк в панели: текстовые варианты, затем стикеры */
function panelRowsCount(): number {
    return shownVariants().length + panelStickers.length;
}

function selectedRow(): number {
    return stickerIndex === null ? state.selected : shownVariants().length + stickerIndex;
}

function selectRow(row: number): void {
    const textCount = shownVariants().length;
    if (row < textCount) {
        state = reduceSuggestion(state, {type: 'select', index: row});
        stickerIndex = null;
    } else {
        stickerIndex = row - textCount;
    }
}

/** Выбор карточки (клик, Enter): текст предзаполняет поле, стикер отправляется */
function pickSelected(): void {
    if (stickerIndex !== null) {
        sendPanelSticker(stickerIndex);
    } else {
        accept();
    }
}

/** Отправка стикера из панели: подсказка больше не нужна */
function sendPanelSticker(index: number): void {
    const sticker = panelStickers[index];
    Logger.info('composerAutocomplete: отправка стикера из панели', {index, sticker, hasSender: Boolean(stickerCatalog?.sendSticker)});
    if (!sticker || !stickerCatalog?.sendSticker) {
        return;
    }

    invalidate();
    stickerCatalog.sendSticker(sticker);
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
        ui.showInfo(state.info, caretLike, editor);
        markUiVisible();
        return;
    }

    const texts = shownVariants();
    if (!texts.length && !panelStickers.length) {
        hideUi();
        // Пока вариантов нет, честнее показать загрузку, чем пустоту или недописанные строки
        if (state.status === 'loading' || state.status === 'streaming') {
            ui.showInfo('Загрузка…', caretLike, editor);
            markUiVisible();
        }
        return;
    }

    // ghost - всегда текстовый вариант: его принимает Tab, даже пока в ленте выбран стикер
    ui.showGhost(texts.length ? variantView(texts, state.selected).ghostText : '', caretLike, editorLike, editor);
    ui.showPanel(
        [
            ...texts.map((_, index) => variantView(texts, index).panelItem),
            // Стикер - карточка с подписью и картинкой, как в попапе фото-стикеров
            ...panelStickers.map(sticker => ({
                text: sticker.suggestions[0] ?? '',
                imageUrl: getPhotoStickerUrl(sticker),
            })),
        ],
        caretLike,
        row => {
            selectRow(row);
            pickSelected();
        },
        hovered => {
            const target = nextSelection(selectedRow(), hovered, panelRowsCount());
            if (target === selectedRow()) {
                return;
            }

            selectRow(target);
            // Без перестроения панели: наведённый текст становится ghost (его примет Tab)
            if (texts.length) {
                ui?.setGhostText(variantView(texts, state.selected).ghostText);
            }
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
