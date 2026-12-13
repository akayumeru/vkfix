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
    /** Строка фото-стикера: подпись в text, картинка раскрывается у выбранной строки */
    imageUrl?: string;
}

export interface SuggestionUi {
    showGhost(text: string, caret: RectLike, editorRect: RectLike, editor: HTMLElement): void;
    /** Лента управляется мышью: клик выбирает карточку, наведение меняет ghost */
    showPanel(
        items: PanelItem[],
        caret: RectLike,
        onPick: (index: number) => void,
        onHover: (index: number) => void,
        editor: HTMLElement,
    ): void;
    showInfo(text: string, caret: RectLike, editor: HTMLElement): void;
    /** Скрыть панель (варианты или info), не трогая ghost */
    hidePanel(): void;
    /** Обновить ghost без перестроения панели (hover) */
    setGhostText(ghostText: string): void;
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
/* Лента карточек над полем ввода - в том же виде, что фото-стикеры */
.vkfix-autocomplete-panel {
    position: fixed;
    z-index: 100001;
    box-sizing: border-box;
    display: flex;
    align-items: flex-end;
    gap: 8px;
    padding: 1px;
    overflow-x: auto;
    overflow-y: hidden;
    /* скроллбар не показываем: лента листается колесом и сама докручивается к выбранной */
    scrollbar-width: none;
    /* пустое место ленты не перекрывает переписку */
    pointer-events: none;
}
.vkfix-autocomplete-panel > * {
    pointer-events: auto;
}
/* пока видна лента, родные подсказки стикеров VK не нужны - как у фото-стикеров */
body:has(.vkfix-autocomplete-panel--shown) .ConvoComposer__stickersPanel {
    display: none !important;
}
.vkfix-autocomplete-item {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    width: 200px;
    cursor: pointer;
}
.vkfix-autocomplete-item__body,
.vkfix-autocomplete-info {
    box-sizing: border-box;
    padding: 4px;
    color: #fff;
    /* непрозрачный фон: сквозь полупрозрачный просвечивала переписка */
    background-color: #000;
    outline: 1px solid rgba(255, 255, 255, .67);
    outline-offset: -1px;
    border-radius: 8px;
    font-size: 14px;
    line-height: 1.3;
}
/* номер или Tab в углу: текст обтекает его, отдельная строка под подпись не нужна */
.vkfix-autocomplete-item__text {
    display: block;
    white-space: normal;
    overflow-wrap: anywhere;
    /* ровно 4 строки, у выбранной карточки - больше с прокруткой */
    max-height: calc(4 * 1.3em);
    overflow: hidden;
}
/* под курсором текст раскрывается; подсветки нет - с клавиатуры лентой не управляют */
.vkfix-autocomplete-item:hover .vkfix-autocomplete-item__text {
    max-height: calc(10 * 1.3em);
    overflow-y: auto;
}
/* у стикера подпись сверху, картинка снизу - как в попапе фото-стикеров */
.vkfix-autocomplete-item--sticker .vkfix-autocomplete-item__body {
    border-radius: 8px 8px 0 0;
    margin-bottom: -1px;
}
.vkfix-autocomplete-item__preview {
    display: block;
    height: 99px;
    width: 100%;
    object-fit: cover;
    background-color: #000;
    outline: 1px solid rgba(255, 255, 255, .67);
    outline-offset: -1px;
    border-radius: 0 0 8px 8px;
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

    /** Ставит класс на текущий composer и запоминает его */
    function activatePlaceholder(editor: HTMLElement, kind: 'ghost' | 'panel' | 'info'): void {
        if (!hidesComposerPlaceholder(kind)) {
            return;
        }

        const container = editor.closest('.ConvoComposer') as PlaceholderContainerLike | null;
        placeholderState = syncPlaceholderVisibility(placeholderState, container, true);
    }

    /** Показ/скрытие ленты; класс прячет родные подсказки стикеров VK */
    function setPanelShown(panel: HTMLDivElement, shown: boolean): void {
        panel.style.display = shown ? 'flex' : 'none';
        panel.classList.toggle('vkfix-autocomplete-panel--shown', shown);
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
            const panel = document.createElement('div');
            panel.className = 'vkfix-autocomplete-panel';
            panel.style.display = 'none';
            // клик по панели не должен уводить фокус из composer'а
            panel.addEventListener('mousedown', event => event.preventDefault());
            // Без видимого скроллбара обычное колесо листает ленту вбок
            panel.addEventListener('wheel', event => {
                if (event.deltaY && !event.deltaX) {
                    event.preventDefault();
                    panel.scrollLeft += event.deltaY;
                }
            }, {passive: false});
            document.body.appendChild(panel);
            panelEl = panel;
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
            // Привязка нижним краем: раскрытая под курсором карточка растит ленту вверх, не на поле ввода
            element.style.bottom = `${window.innerHeight - layout.panelTop - element.offsetHeight}px`;
            element.style.width = `${layout.panelWidth}px`;
        }
    }

    function viewport(): ViewportSize {
        return {width: window.innerWidth, height: window.innerHeight};
    }

    /** Лента во всю ширину composer'а, прямо над ним - на месте подсказок стикеров VK */
    function layoutFor(panel: HTMLDivElement, caret: RectLike, editor: HTMLElement): UiLayout {
        const anchor = toRect((editor.closest('.ConvoComposer') ?? editor).getBoundingClientRect());
        return computeUiLayout(caret, anchor, viewport(), {
            width: anchor.width,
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
            caret: RectLike,
            onPick: (index: number) => void,
            onHover: (index: number) => void,
            editor: HTMLElement,
        ): void {
            if (!items.length) {
                return;
            }

            injectStyles();
            const panel = ensurePanel();
            activatePlaceholder(editor, 'panel');
            panel.replaceChildren();

            items.forEach((itemData, index) => {
                const item = document.createElement('div');
                item.className = `vkfix-autocomplete-item${itemData.imageUrl ? ' vkfix-autocomplete-item--sticker' : ''}`;


                const text = document.createElement('span');
                text.className = 'vkfix-autocomplete-item__text';
                text.textContent = itemData.text;

                const body = document.createElement('div');
                body.className = 'vkfix-autocomplete-item__body';
                // Настроение - только подсказкой при наведении: эмодзи на карточке мешали читать
                body.title = itemData.moodLabel ?? '';
                body.append(text);
                item.appendChild(body);

                if (itemData.imageUrl) {
                    const preview = document.createElement('img');
                    preview.className = 'vkfix-autocomplete-item__preview';
                    preview.src = itemData.imageUrl;
                    preview.alt = '';
                    preview.addEventListener('dragstart', event => event.preventDefault());
                    item.appendChild(preview);
                }

                item.addEventListener('click', () => onPick(index));
                // mousemove, а не mouseenter: срабатывает только при реальном движении
                // и не перебивает клавиатурный выбор под неподвижным курсором
                item.addEventListener('mousemove', () => onHover(index));

                panel.appendChild(item);
            });

            setPanelShown(panel, true);
            place(panel, layoutFor(panel, caret, editor), 'panel');
        },

        setGhostText(ghostText: string): void {
            if (ghostEl) {
                ghostEl.textContent = ghostText.trimEnd();
            }
        },

        showInfo(text: string, caret: RectLike, editor: HTMLElement): void {
            injectStyles();
            const panel = ensurePanel();
            activatePlaceholder(editor, 'info');
            panel.replaceChildren();

            const info = document.createElement('div');
            info.className = 'vkfix-autocomplete-info';
            info.textContent = text;
            panel.appendChild(info);

            setPanelShown(panel, true);
            place(panel, layoutFor(panel, caret, editor), 'panel');
        },

        hide(): void {
            placeholderState = syncPlaceholderVisibility(placeholderState, null, false);
            if (ghostEl) {
                ghostEl.style.display = 'none';
            }
            if (panelEl) {
                setPanelShown(panelEl, false);
            }
        },

        hidePanel(): void {
            if (panelEl) {
                setPanelShown(panelEl, false);
            }
        },

        isVisible(): boolean {
            return ghostEl?.style.display === 'block' || panelEl?.style.display === 'flex';
        },
    };
}

export {toRect};
