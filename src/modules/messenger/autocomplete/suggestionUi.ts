/** Прямоугольник элемента/каретки в координатах viewport */
export interface RectLike {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

export interface ViewportSize {
    width: number;
    height: number;
}

export interface PanelSize {
    width: number;
    height: number;
}

export interface UiLayout {
    ghostLeft: number;
    ghostTop: number;
    ghostMaxWidth: number;
    panelLeft: number;
    panelTop: number;
    panelWidth: number;
    placement: 'below' | 'above';
}

const MARGIN = 8;
const MIN_PANEL_WIDTH = 220;

/**
 * Раскладка ghost-текста и панели вариантов относительно каретки.
 * Панель уходит над кареткой, если снизу не помещается, и прижимается к краям.
 */
export function computeUiLayout(
    caret: RectLike,
    editor: RectLike,
    viewport: ViewportSize,
    panel: PanelSize,
): UiLayout {
    const availableWidth = Math.max(MIN_PANEL_WIDTH, viewport.width - MARGIN * 2);
    const panelWidth = Math.min(Math.max(MIN_PANEL_WIDTH, panel.width), Math.max(MIN_PANEL_WIDTH, editor.width), availableWidth);
    // Якорь панели - само поле ввода, а не каретка: при длинном черновике каретка справа,
    // и панель уезжала за пределы поля
    const panelLeft = Math.min(
        Math.max(MARGIN, editor.left),
        Math.max(MARGIN, viewport.width - panelWidth - MARGIN),
    );
    const aboveTop = editor.top - panel.height - 4;
    const belowTop = editor.bottom + 4;
    const placement: 'below' | 'above' = aboveTop >= MARGIN ? 'above' : 'below';
    const panelTop = placement === 'above'
        ? aboveTop
        : Math.min(Math.max(MARGIN, belowTop), Math.max(MARGIN, viewport.height - panel.height - MARGIN));
    const ghostLeft = Math.min(Math.max(MARGIN, caret.left), Math.max(MARGIN, viewport.width - MARGIN));
    const ghostMaxWidth = Math.max(120, Math.min(editor.right, viewport.width - MARGIN) - ghostLeft);
    // ghost не должен вылезать за нижнюю границу поля даже у последней строки
    const ghostTop = caret.top <= editor.bottom
        ? Math.min(caret.top, Math.max(editor.top, editor.bottom - Math.max(caret.height, 1)))
        : caret.top;

    return {
        ghostLeft,
        ghostTop,
        ghostMaxWidth,
        panelLeft,
        panelTop,
        panelWidth,
        placement,
    };
}

export interface PanelItem {
    text: string;
    moodLabel?: string;
    moodEmoji?: string;
}

/** Подписи строк: у выбранной - Tab, у остальных - номер */
export function panelHints(count: number, selected: number): string[] {
    return Array.from({length: count}, (_, index) => index === selected ? 'Tab' : String(index + 1));
}

export interface SuggestionUi {
    showGhost(text: string, caret: RectLike, editorRect: RectLike, editor: HTMLElement): void;
    showPanel(
        items: PanelItem[],
        selected: number,
        caret: RectLike,
        editorRect: RectLike,
        onPick: (index: number) => void,
        onHover: (index: number) => void,
        editor: HTMLElement,
    ): void;
    showInfo(text: string, caret: RectLike, editorRect: RectLike, editor: HTMLElement): void;
    /** Скрыть панель (варианты или info), не трогая ghost */
    hidePanel(): void;
    /** Обновить выбор без перестроения панели (hover) */
    setSelected(index: number, ghostText: string): void;
    hide(): void;
    isVisible(): boolean;
}

/** Класс на контейнере composer'а, пока виден ghost/панель */
export const PLACEHOLDER_CLASS = 'vkfix-autocomplete-active';

export interface ClassListLike {
    add(className: string): void;
    remove(className: string): void;
}

export interface PlaceholderContainerLike {
    classList: ClassListLike;
}

export interface PlaceholderState {
    active: PlaceholderContainerLike | null;
}

/**
 * Владеет контейнером, на котором стоит класс: show в другом контейнере
 * снимает класс со старого, hide - с активного. Идемпотентно.
 */
export function syncPlaceholderVisibility(
    state: PlaceholderState,
    container: PlaceholderContainerLike | null,
    visible: boolean,
): PlaceholderState {
    if (!visible) {
        state.active?.classList.remove(PLACEHOLDER_CLASS);
        return {active: null};
    }

    if (container && container !== state.active) {
        state.active?.classList.remove(PLACEHOLDER_CLASS);
    }

    if (container) {
        container.classList.add(PLACEHOLDER_CLASS);
        return {active: container};
    }

    return state;
}

/** Скрывать плейсхолдер нужно под ghost/панелью, но не под info-строкой */
export function hidesComposerPlaceholder(kind: 'ghost' | 'panel' | 'info'): boolean {
    return kind !== 'info';
}

let stylesInjected = false;

function injectStyles(): void {
    if (stylesInjected) {
        return;
    }

    stylesInjected = true;
    GM_addStyle(`
.vkfix-autocomplete-active .ComposerInput__placeholder,
.vkfix-autocomplete-active [data-placeholder]:not([contenteditable]):not(input):not(textarea) {
    visibility: hidden !important;
}
.vkfix-autocomplete-ghost {
    position: fixed;
    z-index: 100000;
    pointer-events: none;
    /* одна строка в пределах поля: длинная подсказка обрезается, а не вылезает вниз */
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--vkui--color_text_secondary, #9a9a9a);
    opacity: .85;
}
.vkfix-autocomplete-panel {
    position: fixed;
    z-index: 100001;
    box-sizing: border-box;
    padding: 4px;
    border-radius: 8px;
    background: var(--vkui--color_background_content, #19191a);
    border: 1px solid var(--vkui--color_separator_primary, rgba(255, 255, 255, .12));
    box-shadow: 0 8px 24px rgba(0, 0, 0, .35);
    font-size: 13px;
    line-height: 1.4;
    color: var(--vkui--color_text_primary, #e1e3e6);
    overflow-y: auto;
    max-height: 240px;
}
.vkfix-autocomplete-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 6px;
    cursor: pointer;
    white-space: nowrap;
}
.vkfix-autocomplete-item--active {
    background: var(--vkui--color_background_secondary, rgba(255, 255, 255, .08));
    /* выбранный вариант (наведение, стрелки) - целиком, остальные в одну строку */
    align-items: flex-start;
    white-space: normal;
    overflow-wrap: anywhere;
}
.vkfix-autocomplete-item__text {
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
}
.vkfix-autocomplete-item__mood {
    flex-shrink: 0;
    font-size: 13px;
    line-height: 1;
    opacity: .8;
}
.vkfix-autocomplete-item__hint {
    opacity: .5;
    font-size: 11px;
    flex-shrink: 0;
}
.vkfix-autocomplete-info {
    padding: 8px;
    opacity: .8;
}
`);
}

function toRect(rect: DOMRect | ClientRect): RectLike {
    return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
    };
}

/**
 * Создаёт UI подсказки. DOM и стили появляются только при вызове
 * show*-методов - при выключенной настройке ничего не создаётся.
 */
export function createSuggestionUi(): SuggestionUi {
    let ghostEl: HTMLDivElement | null = null;
    let panelEl: HTMLDivElement | null = null;
    let placeholderState: PlaceholderState = {active: null};
    let panelItems: HTMLElement[] = [];
    let panelHintEls: HTMLElement[] = [];
    /** Якорь последнего показа панели: выбранная строка раскрывается, и высоту надо пересчитать */
    let panelAnchor: {caret: RectLike; editorRect: RectLike} | null = null;

    /** Ставит класс на текущий composer и запоминает его */
    function activatePlaceholder(editor: HTMLElement, kind: 'ghost' | 'panel' | 'info'): void {
        if (!hidesComposerPlaceholder(kind)) {
            return;
        }

        const container = editor.closest('.ConvoComposer') as PlaceholderContainerLike | null;
        placeholderState = syncPlaceholderVisibility(placeholderState, container, true);
    }

    function ensureGhost(): HTMLDivElement {
        if (!ghostEl) {
            ghostEl = document.createElement('div');
            ghostEl.className = 'vkfix-autocomplete-ghost';
            ghostEl.style.display = 'none';
            document.body.appendChild(ghostEl);
        }

        return ghostEl;
    }

    function ensurePanel(): HTMLDivElement {
        if (!panelEl) {
            panelEl = document.createElement('div');
            panelEl.className = 'vkfix-autocomplete-panel';
            panelEl.style.display = 'none';
            // клик по панели не должен уводить фокус из composer'а
            panelEl.addEventListener('mousedown', event => event.preventDefault());
            document.body.appendChild(panelEl);
        }

        return panelEl;
    }

    function applyFont(element: HTMLElement, editor?: HTMLElement): void {
        if (!editor) {
            return;
        }

        const style = getComputedStyle(editor);
        element.style.fontFamily = style.fontFamily;
        element.style.fontSize = style.fontSize;
        element.style.lineHeight = style.lineHeight;
        element.style.fontWeight = style.fontWeight;
        element.style.letterSpacing = style.letterSpacing;
    }

    function place(element: HTMLElement, layout: UiLayout, kind: 'ghost' | 'panel'): void {
        if (kind === 'ghost') {
            element.style.left = `${layout.ghostLeft}px`;
            element.style.top = `${layout.ghostTop}px`;
            element.style.maxWidth = `${layout.ghostMaxWidth}px`;
        } else {
            element.style.left = `${layout.panelLeft}px`;
            element.style.top = `${layout.panelTop}px`;
            element.style.width = `${layout.panelWidth}px`;
        }
    }

    function viewport(): ViewportSize {
        return {width: window.innerWidth, height: window.innerHeight};
    }

    function layoutFor(panel: HTMLDivElement, caret: RectLike, editorRect: RectLike): UiLayout {
        return computeUiLayout(caret, editorRect, viewport(), {
            width: panel.offsetWidth || MIN_PANEL_WIDTH,
            height: panel.offsetHeight || 0,
        });
    }

    return {
        showGhost(text: string, caret: RectLike, editorRect: RectLike, editor: HTMLElement): void {
            const trimmed = text.trimEnd();
            if (!trimmed) {
                this.hide();
                return;
            }

            injectStyles();
            const ghost = ensureGhost();
            applyFont(ghost, editor);
            activatePlaceholder(editor, 'ghost');
            ghost.textContent = trimmed;
            ghost.style.display = 'block';
            place(ghost, computeUiLayout(caret, editorRect, viewport(), {width: 0, height: 0}), 'ghost');
        },

        showPanel(
            items: PanelItem[],
            selected: number,
            caret: RectLike,
            editorRect: RectLike,
            onPick: (index: number) => void,
            onHover: (index: number) => void,
            editor: HTMLElement,
        ): void {
            if (!items.length) {
                return;
            }

            injectStyles();
            const panel = ensurePanel();
            applyFont(panel, editor);
            activatePlaceholder(editor, 'panel');
            panel.replaceChildren();

            panelItems = [];
            panelHintEls = [];
            const hints = panelHints(items.length, selected);

            items.forEach((itemData, index) => {
                const item = document.createElement('div');
                item.className = `vkfix-autocomplete-item${index === selected ? ' vkfix-autocomplete-item--active' : ''}`;

                if (itemData.moodLabel || itemData.moodEmoji) {
                    const mood = document.createElement('span');
                    mood.className = 'vkfix-autocomplete-item__mood';
                    // Эмодзи вместо слова: короче и не съедает ширину строки
                    mood.textContent = itemData.moodEmoji ?? itemData.moodLabel ?? '';
                    mood.title = itemData.moodLabel ?? '';
                    item.appendChild(mood);
                }

                const text = document.createElement('span');
                text.className = 'vkfix-autocomplete-item__text';
                text.textContent = itemData.text;
                item.appendChild(text);

                const hint = document.createElement('span');
                hint.className = 'vkfix-autocomplete-item__hint';
                hint.textContent = hints[index];
                item.appendChild(hint);

                item.addEventListener('click', () => onPick(index));
                // mousemove, а не mouseenter: срабатывает только при реальном движении
                // и не перебивает клавиатурный выбор под неподвижным курсором
                item.addEventListener('mousemove', () => onHover(index));

                panel.appendChild(item);
                panelItems.push(item);
                panelHintEls.push(hint);
            });

            panel.style.display = 'block';
            panelAnchor = {caret, editorRect};
            place(panel, layoutFor(panel, caret, editorRect), 'panel');
        },

        setSelected(index: number, ghostText: string): void {
            panelItems.forEach((item, itemIndex) => {
                item.classList.toggle('vkfix-autocomplete-item--active', itemIndex === index);
            });

            const hints = panelHints(panelHintEls.length, index);
            panelHintEls.forEach((hint, hintIndex) => {
                hint.textContent = hints[hintIndex];
            });

            if (ghostEl) {
                ghostEl.textContent = ghostText.trimEnd();
            }

            if (panelEl?.style.display === 'block' && panelAnchor) {
                place(panelEl, layoutFor(panelEl, panelAnchor.caret, panelAnchor.editorRect), 'panel');
            }
        },

        showInfo(text: string, caret: RectLike, editorRect: RectLike, editor: HTMLElement): void {
            injectStyles();
            const panel = ensurePanel();
            applyFont(panel, editor);
            activatePlaceholder(editor, 'info');
            panel.replaceChildren();

            const info = document.createElement('div');
            info.className = 'vkfix-autocomplete-info';
            info.textContent = text;
            panel.appendChild(info);

            panel.style.display = 'block';
            place(panel, layoutFor(panel, caret, editorRect), 'panel');
        },

        hide(): void {
            placeholderState = syncPlaceholderVisibility(placeholderState, null, false);
            if (ghostEl) {
                ghostEl.style.display = 'none';
            }
            if (panelEl) {
                panelEl.style.display = 'none';
            }
        },

        hidePanel(): void {
            if (panelEl) {
                panelEl.style.display = 'none';
            }
        },

        isVisible(): boolean {
            return ghostEl?.style.display === 'block' || panelEl?.style.display === 'block';
        },
    };
}

export {toRect};
