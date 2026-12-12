/**
 * Извлекает текст из composer input, включая эмодзи.
 * VK заменяет эмодзи на <img> элементы, поэтому textContent не работает.
 */
export function getComposerText(element: HTMLElement | null): string {
    if (!element) {
        return '';
    }

    // Получаем innerHTML и извлекаем эмодзи из alt атрибутов
    const innerHTML = element.innerHTML;

    // Заменяем <img class="Emoji ..."> на их alt значения (эмодзи)
    const withEmoji = innerHTML.replace(/<img[^>]*class="Emoji[^>]*alt="([^"]*)"[^>]*>/g, '$1');

    // Создаём временный элемент для извлечения текста
    const temp = document.createElement('div');
    temp.innerHTML = withEmoji;

    return temp.textContent || '';
}

/**
 * Текст composer'а до каретки. Выделение должно быть схлопнуто - за это
 * отвечает предикат автодополнения; здесь оба конца диапазона берутся как есть.
 */
export function getComposerTextBeforeCaret(editor: HTMLElement): string {
    const range = getCaretRange(editor);
    if (!range) {
        return getComposerText(editor);
    }

    const before = document.createRange();
    before.selectNodeContents(editor);
    before.setEnd(range.startContainer, range.startOffset);

    return getComposerText(fragmentToElement(before.cloneContents()));
}

/**
 * Текст composer'а после каретки.
 */
export function getComposerTextAfterCaret(editor: HTMLElement): string {
    const range = getCaretRange(editor);
    if (!range) {
        return '';
    }

    const after = document.createRange();
    after.setStart(range.endContainer, range.endOffset);
    after.setEnd(editor, editor.childNodes.length);

    return getComposerText(fragmentToElement(after.cloneContents()));
}

/** Листовой range каретки, если она внутри editor'а */
function getCaretRange(editor: HTMLElement): Range | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return null;
    }

    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) {
        return null;
    }

    return range;
}

function fragmentToElement(fragment: DocumentFragment): HTMLElement {
    const element = document.createElement('div');
    element.appendChild(fragment);
    return element;
}

/**
 * Текст сообщения, на которое отвечают (reply-бар composer'а), одной строкой.
 * Ищем от composer'а, а не от contenteditable: reply-бар лежит рядом с полем ввода.
 */
export function getComposerReplyText(editor: HTMLElement, limit = 300): string {
    const root = editor.closest('.ConvoComposer') ?? editor.closest('.ConvoMain__composer');
    const element = root?.querySelector('.ComposerOverMessage__content')
        ?? root?.querySelector('.ComposerOverMessage__title')
        ?? root?.querySelector('.ConvoComposer__reply');
    const text = (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

    return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
