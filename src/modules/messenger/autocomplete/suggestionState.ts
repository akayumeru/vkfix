import type {SuggestionVariant} from './variants';
import type {PanelItem} from './suggestionUi';

/*
 * Чистые решения автодополнения: состояние подсказки, клавиши, режим панели, фокус.
 * Без DOM и сети - всё здесь проверяется юнит-тестами, а composerAutocomplete только применяет.
 */

/** Человеческая причина таймаута: какая фаза не успела */
export function timeoutMessage(phase: 'context' | 'model' | undefined): string {
    return phase === 'context' ? 'Таймаут сбора контекста' : 'Таймаут ответа модели';
}

/** Индекс выбора после hover: невалидный индекс оставляет текущий */
export function nextSelection(current: number, hovered: number, count: number): number {
    return Number.isInteger(hovered) && hovered >= 0 && hovered < count ? hovered : current;
}

/** Пауза между автоматическими запросами для пустого поля (на чат) */
export const EMPTY_REQUEST_COOLDOWN = 5000;

/** Сколько ещё ждать до следующего пустого запроса: 0 - можно запускать */
export function emptyRequestDelay(
    lastAt: number | undefined,
    now: number,
    cooldown = EMPTY_REQUEST_COOLDOWN,
): number {
    if (lastAt === undefined) {
        return 0;
    }

    return Math.max(0, cooldown - (now - lastAt));
}

export type PanelMode = 'panel' | 'ghost-only' | 'hidden';

/** Выбор пользователя о панели: по настройке, открыта Ctrl+Shift+Space или закрыта Esc */
export type PanelChoice = 'auto' | 'open' | 'closed';

/**
 * Что показывать: полную панель, только ghost или ничего.
 * Панель открыта явно (Ctrl+Shift+Space) или включена настройкой, если Esc её не закрыл;
 * иначе при вариантах - только ghost, а без содержимого - ничего.
 */
export function resolvePanelMode(input: {
    autoPanel: boolean;
    panelChoice: PanelChoice;
    hasContent: boolean;
    hasVariants: boolean;
}): PanelMode {
    if (!input.hasContent) {
        return 'hidden';
    }

    if (input.panelChoice === 'open' || (input.panelChoice === 'auto' && input.autoPanel)) {
        return 'panel';
    }

    return input.hasVariants ? 'ghost-only' : 'hidden';
}

/** Выбор живёт только пока что-то показано: пустой ответ возвращает панель к настройке */
export function nextPanelChoice(choice: PanelChoice, mode: PanelMode): PanelChoice {
    return mode === 'hidden' ? 'auto' : choice;
}

export type KeyAction = 'accept' | 'dismiss' | 'request' | 'none';

export interface KeyLike {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
}

/**
 * Что делать с нажатием. Tab принимает текстовый вариант из ghost (только текст, не стикер);
 * лентой управляют мышью - стрелки, Enter и цифры остаются полю ввода. Ctrl+Shift+Space - ручной запрос,
 * Esc - закрытие открытой панели; без неё Esc уходит VK (выход из чата).
 */
export function resolveKeyAction(
    event: KeyLike,
    context: {panelOpen: boolean; variantsCount: number},
): KeyAction {
    if (event.key === 'Tab' && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
        && context.variantsCount > 0) {
        return 'accept';
    }

    if (event.key === 'Escape' && context.panelOpen) {
        return 'dismiss';
    }

    if (isRequestHotkey(event)) {
        return 'request';
    }

    return 'none';
}

/** Ручной запрос вариантов - Ctrl+Shift+Space; Ctrl+Shift+Space отдан галерее фото-стикеров */
export function isRequestHotkey(event: KeyLike): boolean {
    return Boolean(event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey)
        && (event.code === 'Space' || event.key === ' ');
}

export type LoadingPhase = 'request' | 'context' | 'model';

/** Строка индикатора: фаза и сколько уже ждём */
export function loadingMessage(phase: LoadingPhase, seconds: number): string {
    const label = phase === 'context' ? 'Собираю контекст' : phase === 'model' ? 'Жду модель' : 'Запрашиваю';
    return `${label}… ${seconds} с`;
}

/**
 * Тик индикатора: обновляет только info идущего запроса, а при завершении/чужом ответе
 * возвращает null - сигнал остановить таймер.
 */
export function tickLoading(
    state: SuggestionState,
    requestId: number,
    phase: LoadingPhase,
    seconds: number,
): SuggestionState | null {
    if (state.status !== 'loading' || state.requestId !== requestId) {
        return null;
    }

    return {...state, info: loadingMessage(phase, seconds)};
}

/** Можно ли перехватить Ctrl+Shift+Space, когда фокус не в composer'е */
export function canAdoptComposer(input: {
    activeEditable: boolean;
    overlayOpen: boolean;
    galleryOpen: boolean;
}): boolean {
    return !input.activeEditable && !input.overlayOpen && !input.galleryOpen;
}

/**
 * Что сказать, когда ручной запрос завершился, а показать нечего.
 * Порядок важен: уже найденные стикеры не прячем, «нет вариантов» важнее «нет стикеров»,
 * а при включённом тексте варианты сами будут на экране.
 */
export function emptySuggestionMessage(input: {
    manual: boolean;
    textVariants: boolean;
    variantsCount: number;
    stickersCount: number;
}): string | null {
    if (!input.manual || input.stickersCount > 0) {
        return null;
    }

    if (input.variantsCount === 0) {
        return 'Модель не предложила вариантов';
    }

    return input.textVariants ? null : 'Стикеры не подобрались';
}

/** Годится ли словесный выбор стикера: 1-4 слова только из букв, хотя бы одно от 2 букв */
export function isSearchPhrase(query: string): boolean {
    const words = query.trim().split(/\s+/).filter(Boolean);
    return words.length >= 1 && words.length <= 4
        && words.every(word => /^[\p{L}]+$/u.test(word))
        && words.some(word => [...word].length >= 2);
}

/** Верхний слой для Esc: подсказка → галерея → стикеры → VK */
export function chooseEscapeLayer(context: {
    panelVisible: boolean;
    galleryVisible: boolean;
    stickersVisible: boolean;
    /** Цель Esc в мессенджере (или ничего не сфокусировано): чужие оверлеи VK не трогаем */
    stickersInContext: boolean;
}): 'autocomplete' | 'gallery' | 'stickers' | 'pass' {
    if (context.panelVisible) {
        return 'autocomplete';
    }

    if (context.galleryVisible) {
        return 'gallery';
    }

    return context.stickersVisible && context.stickersInContext ? 'stickers' : 'pass';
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
    /** Подсказки уже на экране или запрос идёт: авто-запрос не повторяем */
    alreadyShown: boolean;
}

/**
 * Можно ли запускать запрос. Ручной Ctrl+Shift+Space обходит автоматические
 * ограничения (длину, «раз на фокус», уже показанное), но не базовые guard'ы.
 */
export function shouldRequest(input: RequestPredicateInput): boolean {
    if (!input.enabled || !input.focused || !input.selectionCollapsed
        || input.composing || input.editing || input.pickerOpen) {
        return false;
    }

    if (input.manual) {
        return true;
    }

    if (input.alreadyShown) {
        return false;
    }

    if (input.wholeEmpty) {
        return input.focusTrigger;
    }

    return input.draftLength >= 2;
}

/** Что делать с UI при потере фокуса: в свёрнутом окне ничего не трогаем, готовые подсказки
 *  сохраняем, лишь пряча панель, остальное инвалидируем */
export function resolveFocusOut(
    status: SuggestionState['status'],
    variantsCount: number,
    hidden: boolean,
): 'keep' | 'hide-only' | 'invalidate' {
    if (hidden) {
        return 'keep';
    }

    return status === 'ready' && variantsCount > 0 ? 'hide-only' : 'invalidate';
}

export interface FocusRestoreInput {
    status: SuggestionState['status'];
    variantsCount: number;
    /** Сохранён ключ черновика последнего запроса */
    hasRequestKey: boolean;
    sameDraft: boolean;
    editing: boolean;
}

/**
 * Что делать при возврате фокуса: вернуть готовые варианты без запроса ('restore'),
 * сбросить устаревшее состояние ('invalidate') или идти обычным путём ('default').
 */
export function resolveFocusRestore(input: FocusRestoreInput): 'restore' | 'invalidate' | 'default' {
    if (input.status !== 'ready' || input.variantsCount === 0) {
        return 'default';
    }

    if (!input.sameDraft) {
        return input.hasRequestKey ? 'invalidate' : 'default';
    }

    return input.editing ? 'default' : 'restore';
}

/** Что показывать для варианта: ghost-текст и элемент панели из одного источника */
export function variantView(
    variants: SuggestionVariant[],
    index: number,
): { ghostText: string; panelItem: PanelItem } {
    const variant = variants[index];

    return {
        ghostText: variant?.text ?? '',
        panelItem: {
            text: variant?.text ?? '',
            moodLabel: variant?.moodLabel,
        },
    };
}

export interface SuggestionState {
    status: 'idle' | 'loading' | 'streaming' | 'ready' | 'info';
    requestId?: number;
    variants: SuggestionVariant[];
    selected: number;
    info?: string;
}

export const IDLE_STATE: SuggestionState = {status: 'idle', variants: [], selected: 0};

export type SuggestionEvent =
    | { type: 'request'; requestId: number; info?: string }
    | { type: 'variants'; requestId: number; variants: SuggestionVariant[] }
    | { type: 'done'; requestId: number }
    | { type: 'fail'; requestId: number; message?: string }
    | { type: 'info'; text: string }
    | { type: 'reset' }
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
        case 'select':
            return event.index >= 0 && event.index < state.variants.length
                ? {...state, selected: event.index}
                : state;
        default:
            return state;
    }
}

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
