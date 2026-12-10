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
    const below = caret.bottom + panel.height + MARGIN <= viewport.height;
    const placement: 'below' | 'above' = below ? 'below' : 'above';
    const panelTop = below
        ? caret.bottom + 4
        : Math.max(MARGIN, caret.top - panel.height - 4);
    const panelLeft = Math.min(
        Math.max(MARGIN, caret.left),
        Math.max(MARGIN, viewport.width - panelWidth - MARGIN),
    );
    const ghostLeft = Math.min(Math.max(MARGIN, caret.left), Math.max(MARGIN, viewport.width - MARGIN));
    const ghostMaxWidth = Math.max(120, Math.min(editor.right, viewport.width - MARGIN) - ghostLeft);

    return {
        ghostLeft,
        ghostTop: caret.top,
        ghostMaxWidth,
        panelLeft,
        panelTop,
        panelWidth,
        placement,
    };
}

export interface SuggestionUi {
    showGhost(text: string, caret: RectLike, editorRect: RectLike): void;
    showPanel(
        variants: string[],
        selected: number,
        caret: RectLike,
        editorRect: RectLike,
        onPick: (index: number) => void,
    ): void;
    showInfo(text: string, caret: RectLike, editorRect: RectLike): void;
    hide(): void;
    isVisible(): boolean;
}

let stylesInjected = false;

function injectStyles(): void {
    if (stylesInjected) {
        return;
    }

    stylesInjected = true;
    GM_addStyle(`
.vkfix-autocomplete-ghost {
    position: fixed;
    z-index: 100000;
    pointer-events: none;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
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
}
.vkfix-autocomplete-item__text {
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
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
        showGhost(text: string, caret: RectLike, editorRect: RectLike): void {
            const trimmed = text.trimEnd();
            if (!trimmed) {
                this.hide();
                return;
            }

            injectStyles();
            const ghost = ensureGhost();
            const editor = document.querySelector<HTMLElement>('.ComposerInput__input') ?? undefined;
            applyFont(ghost, editor);
            ghost.textContent = trimmed;
            ghost.style.display = 'block';
            place(ghost, computeUiLayout(caret, editorRect, viewport(), {width: 0, height: 0}), 'ghost');
        },

        showPanel(
            variants: string[],
            selected: number,
            caret: RectLike,
            editorRect: RectLike,
            onPick: (index: number) => void,
        ): void {
            if (!variants.length) {
                return;
            }

            injectStyles();
            const panel = ensurePanel();
            const editor = document.querySelector<HTMLElement>('.ComposerInput__input') ?? undefined;
            applyFont(panel, editor);
            panel.replaceChildren();

            variants.forEach((variant, index) => {
                const item = document.createElement('div');
                item.className = `vkfix-autocomplete-item${index === selected ? ' vkfix-autocomplete-item--active' : ''}`;

                const text = document.createElement('span');
                text.className = 'vkfix-autocomplete-item__text';
                text.textContent = variant;
                item.appendChild(text);

                const hint = document.createElement('span');
                hint.className = 'vkfix-autocomplete-item__hint';
                hint.textContent = index === selected ? 'Tab' : String(index + 1);
                item.appendChild(hint);

                item.addEventListener('click', () => onPick(index));
                panel.appendChild(item);
            });

            panel.style.display = 'block';
            place(panel, layoutFor(panel, caret, editorRect), 'panel');
        },

        showInfo(text: string, caret: RectLike, editorRect: RectLike): void {
            injectStyles();
            const panel = ensurePanel();
            const editor = document.querySelector<HTMLElement>('.ComposerInput__input') ?? undefined;
            applyFont(panel, editor);
            panel.replaceChildren();

            const info = document.createElement('div');
            info.className = 'vkfix-autocomplete-info';
            info.textContent = text;
            panel.appendChild(info);

            panel.style.display = 'block';
            place(panel, layoutFor(panel, caret, editorRect), 'panel');
        },

        hide(): void {
            if (ghostEl) {
                ghostEl.style.display = 'none';
            }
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
