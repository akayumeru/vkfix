import {Logger} from '../../../classes/Logger';
import {VKLocation} from '../../../classes/VKLocation';
import {getComposerTextAfterCaret, getComposerTextBeforeCaret} from '../composerText';
import {prefetchHistory, readHistory} from './chatHistory';
import {buildPrompt, BuiltPrompt, estimatePromptTokens} from './prompt';
import {AutocompleteSettings, computeCharBudget, readAutocompleteSettings} from './settings';
import {
    ApiError,
    cleanVariant,
    getContextLength,
    OpenAiMessage,
    requestVariants,
    shouldRetryWithSmallerContext,
} from './openaiClient';
import {loadImageDataUrl, selectRecentImageUrls} from './chatImages';
import {createSuggestionUi, RectLike, SuggestionUi, toRect} from './suggestionUi';
import {isAbortError, withTimeout} from './errors';

/** Человеческая причина таймаута: какая фаза не успела */
export function timeoutMessage(phase: 'context' | 'model' | undefined): string {
    return phase === 'context' ? 'Таймаут сбора контекста' : 'Таймаут ответа модели';
}

export type KeyAction = 'accept' | 'next' | 'prev' | 'dismiss' | 'request' | 'none';

export interface KeyLike {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
}

/**
 * Что делать с нажатием. Tab/стрелки - только при видимой панели,
 * Ctrl+Space - ручной запрос, Esc - отмена/закрытие.
 */
export function resolveKeyAction(
    event: KeyLike,
    context: {panelVisible: boolean; variantsCount: number; requestInFlight: boolean},
): KeyAction {
    if (event.key === 'Tab' && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
        && context.panelVisible && context.variantsCount > 0) {
        return 'accept';
    }

    if (event.key === 'ArrowDown' && !event.ctrlKey && !event.altKey && !event.metaKey
        && context.panelVisible && context.variantsCount > 0) {
        return 'next';
    }

    if (event.key === 'ArrowUp' && !event.ctrlKey && !event.altKey && !event.metaKey
        && context.panelVisible && context.variantsCount > 0) {
        return 'prev';
    }

    if (event.key === 'Escape' && (context.panelVisible || context.requestInFlight)) {
        return 'dismiss';
    }

    if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
        && (event.code === 'Space' || event.key === ' ')) {
        return 'request';
    }

    return 'none';
}

/** Верхний слой для Esc: подсказка → галерея → VK */
export function chooseEscapeLayer(context: {
    panelVisible: boolean;
    requestInFlight: boolean;
    galleryVisible: boolean;
}): 'autocomplete' | 'gallery' | 'pass' {
    if (context.panelVisible || context.requestInFlight) {
        return 'autocomplete';
    }

    return context.galleryVisible ? 'gallery' : 'pass';
}

export interface RequestPredicateInput {
    manual: boolean;
    enabled: boolean;
    focused: boolean;
    selectionCollapsed: boolean;
    composing: boolean;
    editing: boolean;
    pickerOpen: boolean;
    /** Длина текста до каретки - минимум для продолжения */
    draftLength: number;
    /** Поле пусто целиком (до и после каретки) - режим готовых ответов */
    wholeEmpty: boolean;
    focusTrigger: boolean;
    dismissedForDraft: boolean;
}

/**
 * Можно ли запускать запрос. Ручной Ctrl+Space обходит автоматические
 * ограничения (длину, «раз на фокус», dismissed), но не базовые guard'ы.
 */
export function shouldRequest(input: RequestPredicateInput): boolean {
    if (!input.enabled || !input.focused || !input.selectionCollapsed
        || input.composing || input.editing || input.pickerOpen) {
        return false;
    }

    if (input.manual) {
        return true;
    }

    if (input.dismissedForDraft) {
        return false;
    }

    if (input.wholeEmpty) {
        return input.focusTrigger;
    }

    return input.draftLength >= 2;
}

export interface SuggestionState {
    status: 'idle' | 'loading' | 'streaming' | 'ready' | 'info';
    requestId?: number;
    variants: string[];
    selected: number;
    info?: string;
}

export const IDLE_STATE: SuggestionState = {status: 'idle', variants: [], selected: 0};

export type SuggestionEvent =
    | { type: 'request'; requestId: number; info?: string }
    | { type: 'variants'; requestId: number; variants: string[] }
    | { type: 'done'; requestId: number }
    | { type: 'fail'; requestId: number; message?: string }
    | { type: 'info'; text: string }
    | { type: 'reset' }
    | { type: 'next' }
    | { type: 'prev' }
    | { type: 'select'; index: number };

/** Чистый редьюсер состояний подсказки */
export function reduceSuggestion(state: SuggestionState, event: SuggestionEvent): SuggestionState {
    switch (event.type) {
        case 'request':
            return {status: 'loading', requestId: event.requestId, variants: [], selected: 0, info: event.info};
        case 'variants':
            if (state.requestId !== event.requestId || state.status === 'idle' || state.status === 'info') {
                return state;
            }
            return {
                ...state,
                status: 'streaming',
                variants: event.variants,
                selected: Math.min(state.selected, Math.max(0, event.variants.length - 1)),
            };
        case 'done':
            if (state.requestId !== event.requestId) {
                return state;
            }
            return state.variants.length ? {...state, status: 'ready'} : IDLE_STATE;
        case 'fail':
            if (state.requestId !== event.requestId) {
                return state;
            }
            return event.message ? {status: 'info', variants: [], selected: 0, info: event.message} : IDLE_STATE;
        case 'info':
            return {status: 'info', variants: [], selected: 0, info: event.text};
        case 'reset':
            return IDLE_STATE;
        case 'next':
            return state.variants.length
                ? {...state, selected: (state.selected + 1) % state.variants.length}
                : state;
        case 'prev':
            return state.variants.length
                ? {...state, selected: (state.selected - 1 + state.variants.length) % state.variants.length}
                : state;
        case 'select':
            return event.index >= 0 && event.index < state.variants.length
                ? {...state, selected: event.index}
                : state;
        default:
            return state;
    }
}

let settings: AutocompleteSettings | null = null;
let ui: SuggestionUi | null = null;
let state: SuggestionState = IDLE_STATE;
let initialized = false;
let currentEditor: HTMLElement | null = null;
let requestController: AbortController | null = null;
let prefetchController: AbortController | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let requestSeq = 0;
let dismissedKey: string | null = null;
let emptyRequestedForFocus = false;
let composing = false;
let suppressNextInput = false;
/** Текст до каретки на момент запроса: принятие сверяется с ним */
let requestDraft: string | null = null;

/** Не пора ли сбросить подсказку: черновик под кареткой изменился с момента запроса */
export function isDraftStillValid(requestDraftValue: string | null, currentDraft: string): boolean {
    return requestDraftValue === null || requestDraftValue === currentDraft;
}

/** Можно ли принять вариант: каретка на месте и ничего не выделено */
export function shouldAcceptSuggestion(
    requestDraftValue: string | null,
    currentDraft: string,
    selectionCollapsed: boolean,
): boolean {
    return selectionCollapsed && isDraftStillValid(requestDraftValue, currentDraft);
}

function firstCodePoint(text: string): string | undefined {
    return [...text][0];
}

function lastCodePoint(text: string): string | undefined {
    return [...text].at(-1);
}

function isWordChar(char: string | undefined): boolean {
    return char !== undefined && /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(char);
}

function isClosingPunctuation(char: string | undefined): boolean {
    // Запятая/точка с запятой/двоеточие - самый частый стык в переписке.
    // Дефис здесь намеренно не закрывающий: «какой-» + «то» не должно давать пробел
    return char !== undefined && /[)\]}>»"'.!?…,;:—]/.test(char);
}

function isOpeningPunctuation(char: string | undefined): boolean {
    return char !== undefined && /[(\[{<«"']/.test(char);
}

/** Нужен ли пробел на стыке: слово-слово, «)»-слово, слово-«(» */
function needsSpaceBetween(left: string | undefined, right: string | undefined): boolean {
    if (left === undefined || right === undefined) {
        return false;
    }

    if (isWordChar(left) && isWordChar(right)) {
        return true;
    }

    if (isClosingPunctuation(left) && isWordChar(right)) {
        return true;
    }

    return isWordChar(left) && isOpeningPunctuation(right);
}

/**
 * Склеивает вариант с соседним текстом, не теряя разделяющий пробел:
 * «Привет, как» + «дела» → « дела», а «Привет» + «!» → «!».
 */
export function joinSuggestion(before: string, variant: string, after: string): string {
    const core = variant.trim();
    if (!core) {
        return '';
    }

    const leading = needsSpaceBetween(lastCodePoint(before), firstCodePoint(core)) ? ' ' : '';
    const trailing = needsSpaceBetween(lastCodePoint(core), firstCodePoint(after)) ? ' ' : '';

    return `${leading}${core}${trailing}`;
}

/**
 * Инициализация на странице диалога. Первая строка - мастер-настройка:
 * при выключенной ничего не создаётся и не подписывается.
 */
export function initComposerAutocomplete(): void {
    const current = readAutocompleteSettings();
    if (!current.enabled) {
        return;
    }

    settings = current;
    ui = ui ?? createSuggestionUi();
    resetComposerAutocomplete();
    startPrefetch();

    if (initialized) {
        return;
    }

    initialized = true;
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('input', onInput, true);
    document.addEventListener('beforeinput', onBeforeInput, true);
    document.addEventListener('compositionstart', onCompositionStart, true);
    document.addEventListener('compositionend', onCompositionEnd, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
}

/** Сброс при навигации/смене чата/уходе из мессенджера */
export function resetComposerAutocomplete(): void {
    requestController?.abort();
    requestController = null;
    prefetchController?.abort();
    prefetchController = null;

    if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
    }

    state = IDLE_STATE;
    dismissedKey = null;
    emptyRequestedForFocus = false;
    composing = false;
    suppressNextInput = false;
    requestDraft = null;
    currentEditor = null;
    ui?.hide();
}

export function isAutocompletePanelVisible(): boolean {
    return state.variants.length > 0 || state.status === 'info';
}

export function isAutocompleteBusy(): boolean {
    return state.status === 'loading';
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

function isFocused(editor: HTMLElement): boolean {
    const active = document.activeElement;
    return active === editor || (active !== null && editor.contains(active));
}

function isEditing(editor: HTMLElement): boolean {
    return Boolean(editor.closest('.ConvoMain')?.querySelector('.ConvoComposer__editing'));
}

/** Селекторы реально открытых поповеров; постоянный триггер стикеров сюда не входит */
export const PICKER_SELECTORS = [
    '.StickerEmojiMenuPopper__content',
    '.StickerEmojiMenu',
    '.ConvoComposer__stickersPanel',
    '.ConvoComposer__mentionAutocomplete',
    '[role="listbox"]',
];

export interface PickerElementLike {
    getClientRects(): ArrayLike<unknown>;
}

export interface PickerRootLike {
    querySelectorAll(selector: string): ArrayLike<PickerElementLike>;
}

/**
 * Открыт ли пикер. Закрытые поповеры VK часто остаются в DOM, поэтому одного
 * совпадения по селектору мало - элемент должен быть видим.
 */
export function isPickerOpenIn(root: PickerRootLike): boolean {
    return PICKER_SELECTORS.some(selector =>
        Array.from(root.querySelectorAll(selector)).some(element => element.getClientRects().length > 0),
    );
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

function invalidate(): void {
    requestController?.abort();
    requestController = null;

    if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
    }

    requestDraft = null;
    state = IDLE_STATE;
    ui?.hide();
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
    schedule(editor);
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
    emptyRequestedForFocus = false;

    const draft = currentDraft(editor);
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
        if (!isFocused(editor)) {
            invalidate();
        }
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
    const editor = editorFromEvent(event);
    if (!editor) {
        return;
    }

    currentEditor = editor;

    const action = resolveKeyAction(event, {
        panelVisible: state.variants.length > 0 || state.status === 'info',
        variantsCount: state.variants.length,
        requestInFlight: state.status === 'loading',
    });

    switch (action) {
        case 'accept':
            event.preventDefault();
            event.stopImmediatePropagation();
            accept();
            return;
        case 'next':
            event.preventDefault();
            state = reduceSuggestion(state, {type: 'next'});
            render();
            return;
        case 'prev':
            event.preventDefault();
            state = reduceSuggestion(state, {type: 'prev'});
            render();
            return;
        case 'dismiss':
            event.preventDefault();
            event.stopImmediatePropagation();
            dismissedKey = draftKey(
                VKLocation.getPeerId() ?? 0,
                currentDraft(editor).before,
                currentDraft(editor).after,
            );
            invalidate();
            return;
        case 'request':
            event.preventDefault();
            event.stopImmediatePropagation();
            // Отменяем текущий запрос даже если новый не пройдёт guard'ы
            invalidate();
            void runRequest(editor, true);
            return;
        default:
            if (hasDraftModifyingKey(event)) {
                invalidate();
            }
    }
}

function onPageHide(): void {
    resetComposerAutocomplete();
}

function onVisibilityChange(): void {
    if (document.hidden) {
        resetComposerAutocomplete();
    }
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
    const key = draftKey(peerId, draft.before, draft.after);

    const allowed = shouldRequest({
        manual,
        enabled: settings.enabled,
        focused: isFocused(editor),
        selectionCollapsed: selectionCollapsed(),
        composing,
        editing: isEditing(editor),
        // Корень - документ: поповеры VK могут рендериться порталом вне .ConvoMain
        pickerOpen: isPickerOpenIn(document),
        draftLength: draft.before.trim().length,
        wholeEmpty: !(draft.before + draft.after).trim(),
        focusTrigger: !emptyRequestedForFocus,
        dismissedForDraft: dismissedKey === key,
    });

    if (!allowed) {
        return;
    }

    if (manual) {
        dismissedKey = null;
    } else if (!(draft.before + draft.after).trim()) {
        emptyRequestedForFocus = true;
    }

    requestController?.abort();
    const controller = new AbortController();
    requestController = controller;
    const requestId = ++requestSeq;
    requestDraft = draft.before;

    state = reduceSuggestion(state, {type: 'request', requestId, info: manual ? 'Загрузка…' : undefined});
    render();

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
            messages: context.messages,
            title: context.title,
            maxChars,
            variants: activeSettings.variants,
            imageDataUrls,
        });

        contextScope.clear();
        modelScope = withTimeout(controller.signal, 60000, () => {
            timeoutPhase = 'model';
        });
        await requestWithRetry(activeSettings, makePrompt, budget, modelScope.signal, requestId, draft.before, draft.after, manual);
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
    signal: AbortSignal,
    requestId: number,
    draft: string,
    draftAfter: string,
    manual: boolean,
): Promise<void> {
    const run = async (maxChars: number): Promise<string[]> => {
        const prompt = makePrompt(maxChars);
        Logger.info('composerAutocomplete: промпт', {
            messages: prompt.usedMessages,
            dropped: prompt.droppedMessages,
            tokens: estimatePromptTokens(prompt),
        });
        return requestVariants({
            settings: activeSettings,
            messages: prompt.messages as OpenAiMessage[],
            signal,
            onVariants: variants => {
                if (requestId !== requestSeq || signal.aborted) {
                    return;
                }

                const cleaned = variants
                    .map(variant => joinSuggestion(draft, cleanVariant(variant, draft), draftAfter))
                    .filter(Boolean);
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
    }
}

function render(): void {
    if (!ui || !currentEditor) {
        return;
    }

    const editor = currentEditor;
    const caret = caretRect();
    if (!caret) {
        ui.hide();
        return;
    }

    const caretLike = toRect(caret);
    const editorLike = toRect(editor.getBoundingClientRect());

    if (state.status === 'loading' && state.info) {
        ui.hide();
        ui.showInfo(state.info, caretLike, editorLike, editor);
        return;
    }

    if (state.status === 'info' && state.info) {
        ui.hide();
        ui.showInfo(state.info, caretLike, editorLike, editor);
        return;
    }

    if (!state.variants.length) {
        ui.hide();
        return;
    }

    ui.showGhost(state.variants[state.selected] ?? '', caretLike, editorLike, editor);
    ui.showPanel(state.variants, state.selected, caretLike, editorLike, index => {
        state = reduceSuggestion(state, {type: 'select', index});
        accept();
    }, editor);
}

function caretRect(): DOMRect | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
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
    const variant = state.variants[state.selected];
    if (!variant || !currentEditor) {
        return;
    }

    // Каретку могли сдвинуть после запроса - вставлять чужой вариант нельзя
    if (!shouldAcceptSuggestion(requestDraft, getComposerTextBeforeCaret(currentEditor), selectionCollapsed())) {
        state = IDLE_STATE;
        requestDraft = null;
        ui?.hide();
        return;
    }

    const editor = currentEditor;
    state = IDLE_STATE;
    requestDraft = null;
    ui?.hide();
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
export function insertText(editor: HTMLElement, text: string): boolean {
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
