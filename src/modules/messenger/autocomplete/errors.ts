/** Отмена запроса в едином виде для fetch/AbortController и VK API */
export function isAbortError(error: unknown): boolean {
    return error instanceof DOMException
        ? error.name === 'AbortError'
        : (error as {name?: string} | undefined)?.name === 'AbortError';
}

export function abortError(): DOMException {
    return new DOMException('Aborted', 'AbortError');
}

export interface ScopedSignal {
    signal: AbortSignal;
    /** Снять таймер и подписку на исходный сигнал */
    clear(): void;
}

/**
 * Сигнал, который отменяется по исходному сигналу или по таймауту.
 * Таймаут страхует зависший fetch/CDN, когда пользователь ничего не нажимает.
 */
export function withTimeout(signal: AbortSignal, ms: number, onTimeout?: () => void): ScopedSignal {
    const controller = new AbortController();
    const onAbort = () => controller.abort();

    if (signal.aborted) {
        controller.abort();
    } else {
        signal.addEventListener('abort', onAbort, {once: true});
    }

    const timer = setTimeout(() => {
        onTimeout?.();
        // Без reason: fetch отклонится обычным AbortError, который узнаёт isAbortError
        controller.abort();
    }, ms);

    return {
        signal: controller.signal,
        clear() {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
        },
    };
}
