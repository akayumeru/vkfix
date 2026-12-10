import {ChatAttachment, ChatMessage, attachmentLabel} from './chatHistory';
import {buildImagePart} from './chatImages';
import {CHARS_PER_TOKEN} from './settings';
import {OpenAiContentPart, OpenAiMessage} from './openaiClient';

export interface BuildPromptInput {
    /** Текст черновика до каретки - именно его продолжает модель */
    draftBefore: string;
    /** Текст после каретки - только как контекст */
    draftAfter?: string;
    messages: ChatMessage[];
    title?: string;
    maxChars: number;
    variants: number;
    imageDataUrls?: string[];
}

export interface BuiltPrompt {
    messages: OpenAiMessage[];
    usedMessages: number;
    droppedMessages: number;
    truncated: boolean;
}

/** Маркер одного вложения: [фото: подпись], [стикер], [видео: …] */
export function attachmentMarker(attachment: ChatAttachment): string {
    const label = attachmentLabel(attachment.type);
    return `[${label}${attachment.caption ? `: ${attachment.caption}` : ''}]`;
}

/**
 * Одна строка транскрипта: имя, текст, вложения, ответ.
 */
export function formatChatMessage(message: ChatMessage): string {
    const parts: string[] = [];

    const text = message.text.trim();
    if (text) {
        parts.push(`${message.authorName}: ${text}`);
    } else {
        parts.push(message.authorName);
    }

    for (const attachment of message.attachments) {
        parts.push(attachmentMarker(attachment));
    }

    if (message.reply) {
        parts.push(`(ответ на: ${message.reply})`);
    }

    return parts.join(' ');
}

export function buildSystemPrompt(variants: number): string {
    return `Ты - автодополнение поля ввода в мессенджере ВКонтакте.
Тебе дают историю переписки и черновик пользователя. Верни JSON-массив из 1-${variants} вариантов продолжения.
- Если черновик не пуст: каждый вариант - ТОЛЬКО недостающий текст, который продолжает черновик; не повторяй уже написанное.
- Если черновик пуст и после каретки ничего нет: каждый вариант - короткий готовый ответ в чат, уместный по контексту. Предложи хотя бы один вариант, если в истории есть сообщения.
- Если черновик пуст, но после каретки есть текст: предложи начало, с которым текст после каретки образует связное сообщение.
- Учитывай имена, стиль общения, факты и договорённости из истории.
- Пиши кратко, как живой человек. Без markdown и пояснений. Экранируй кавычки внутри строк как в JSON.
- Если подходящих вариантов нет - верни [].`;
}

export interface TrimmedHistory {
    messages: ChatMessage[];
    dropped: number;
    truncated: boolean;
}

/**
 * Оставляет самые новые сообщения, которые влезают в бюджет.
 * Слишком длинное последнее сообщение режется по бюджету.
 */
export function trimHistory(messages: ChatMessage[], budgetChars: number): TrimmedHistory {
    if (budgetChars <= 0) {
        return {messages: [], dropped: messages.length, truncated: false};
    }

    const kept: ChatMessage[] = [];
    let used = 0;
    let truncated = false;

    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        const line = formatChatMessage(message) + '\n';

        if (used + line.length <= budgetChars) {
            kept.unshift(message);
            used += line.length;
            continue;
        }

        if (kept.length === 0) {
            // Бюджет считается по итоговой строке: имя, маркеры, ответ и перевод строки тоже занимают место
            const oneCharLength = formatChatMessage({...message, text: 'x'}).length;
            const available = budgetChars - used - oneCharLength - 1;
            if (available > 40) {
                const candidate = {...message, text: message.text.slice(0, available) + '…'};
                if (formatChatMessage(candidate).length + 1 <= budgetChars) {
                    kept.unshift(candidate);
                    truncated = true;
                }
            }
        }

        break;
    }

    return {messages: kept, dropped: messages.length - kept.length, truncated};
}

/**
 * Собирает сообщения для модели: system + транскрипт истории + черновик в конце.
 * Стабильный длинный префикс и меняющийся хвост дают попадания в prompt-cache.
 */
export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
    const system = buildSystemPrompt(input.variants);
    const title = input.title?.trim();
    const header = `${title ? `Чат: ${title}\n` : ''}История (старые → новые):\n`;
    const after = input.draftAfter?.trim();
    const wholeEmpty = !input.draftBefore.trim() && !after;
    const emptyNudge = wholeEmpty ? '\nПоле пустое: предложи, что ответить следующим сообщением.' : '';
    const footer = `${after ? `\nПосле каретки: ${after}` : ''}${emptyNudge}\n\nЧерновик: ${input.draftBefore}`;

    const reserved = system.length + header.length + footer.length + 16;
    const historyBudget = Math.max(0, input.maxChars - reserved);
    const trimmed = trimHistory(input.messages, historyBudget);

    const historyText = trimmed.messages.map(message => formatChatMessage(message) + '\n').join('');
    const userText = `${header}${historyText}${footer}`;

    const imageParts: OpenAiContentPart[] = [];
    if (input.imageDataUrls?.length) {
        imageParts.push({type: 'text', text: 'Фото из чата:'});
        for (const url of input.imageDataUrls) {
            imageParts.push(buildImagePart(url));
        }
    }

    const content: string | OpenAiContentPart[] = imageParts.length
        ? [{type: 'text', text: userText}, ...imageParts]
        : userText;

    return {
        messages: [
            {role: 'system', content: system},
            {role: 'user', content},
        ],
        usedMessages: trimmed.messages.length,
        droppedMessages: trimmed.dropped,
        truncated: trimmed.truncated,
    };
}

/** Сколько примерно токенов займёт промпт - для логов и решения о ретрае */
export function estimatePromptTokens(prompt: BuiltPrompt): number {
    const chars = prompt.messages.reduce((sum, message) => {
        if (typeof message.content === 'string') {
            return sum + message.content.length;
        }

        return sum + message.content.reduce((inner, part) => (
            inner + (part.type === 'text' ? part.text.length : 1000)
        ), 0);
    }, 0);

    return Math.ceil(chars / CHARS_PER_TOKEN);
}
