import {abortError} from './messenger/autocomplete/errors';
import {GlobalConfig} from '../GlobalConfig';

/** Локальный API апскейла GMagpie: слушает только loopback при включённой галочке в его настройках. */
export const DEFAULT_UPSCALE_BASE_URL = 'http://127.0.0.1:48123';
export const UPSCALE_URL = `${DEFAULT_UPSCALE_BASE_URL}/upscale`;

/**
 * Нормализует адрес из настройки в готовый endpoint. Принимается только
 * IP-литерал 127.0.0.1 (совпадает с @connect в манифесте скрипта): схема
 * форсится в http, путь игнорируется, порт сохраняется или 48123.
 * Пусто/не-строка/ошибка парсинга/чужой хост - дефолтный endpoint.
 */
export function normalizeUpscaleAddress(raw: unknown): string {
    if (typeof raw !== 'string') {
        return UPSCALE_URL;
    }

    let value = raw.trim().replace(/\/+$/, '');
    if (!value) {
        return UPSCALE_URL;
    }
    if (value.startsWith('//')) {
        value = `http:${value}`;
    }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        value = `http://${value}`;
    }

    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return UPSCALE_URL;
    }
    if (url.hostname !== '127.0.0.1') {
        return UPSCALE_URL;
    }

    return `http://127.0.0.1:${url.port || '48123'}/upscale`;
}
/** Единый тумблер локального апскейла (вьюер и чат): boolean или строка "true" из старого хранилища. */
export function isLocalUpscaleEnabled(): boolean {
    const value = GlobalConfig.Config.get('localUpscaleEnabled');
    return value === true || value === 'true';
}

export const UPSCALE_TIMEOUT_MS = 60000;
/** Таймаут апскейла в пути чата: меньше бюджета фазы контекста (15 с), чтобы откат успел в draw. */
export const CHAT_UPSCALE_TIMEOUT_MS = 10000;

/** Собственный таймаут запроса - не AbortError: вызывающие откатываются, а не пробрасывают отмену. */
export class UpscaleTimeoutError extends Error {
    constructor() {
        super('upscale timeout');
        this.name = 'UpscaleTimeoutError';
    }
}

export interface UpscaleResult {
    image: string;
    width?: number;
    height?: number;
}

export interface UpscaleTransportResponse {
    status: number;
    responseText: string;
}

export interface UpscaleTransportDetails {
    method: string;
    url: string;
    data: string;
    headers: Record<string, string>;
    timeout: number;
    onload: (response: UpscaleTransportResponse) => void;
    onerror: (response: UpscaleTransportResponse) => void;
    ontimeout: (response: UpscaleTransportResponse) => void;
    onabort: (response: UpscaleTransportResponse) => void;
}

export interface UpscaleTransportHandle {
    abort(): void;
}

/** Транспорт в форме GM_xmlhttpRequest; в тестах подставляется фейк. */
export type UpscaleTransport = (details: UpscaleTransportDetails) => UpscaleTransportHandle;

/** Режимы апскейла GMagpie, которые предлагаем в настройках ('' - авто: режим из настроек самого GMagpie). */
export const LOCAL_UPSCALE_MODES = ['', 'vsr', 'vsr-deblur', 'acnet', 'anime', 'pixelated'];

/**
 * Нормализует режим апскейла из хранилища/опции: trim + lowercase + allowlist.
 * Всё вне списка (включая original и не-строки) - '' (авто, поле в запрос не пишется).
 * Единственная точка принуждения - сборка тела в requestUpscale.
 */
export function normalizeUpscaleMode(raw: unknown): string {
    if (typeof raw !== 'string') {
        return '';
    }
    const value = raw.trim().toLowerCase();
    return (LOCAL_UPSCALE_MODES as readonly string[]).includes(value) ? value : '';
}

/** Пресеты разрешения апскейла вьюера: целевой бокс (ширина или высота - что раньше по пропорциям). */
export const UPSCALE_RESOLUTION_BOXES: Record<'2k' | '4k', {w: number; h: number}> = {
    '2k': {w: 2560, h: 1440},
    '4k': {w: 3840, h: 2160},
};

/** Нормализует пресет разрешения из хранилища: trim + lowercase + allowlist, всё прочее - авто (''). */
export function normalizeUpscaleResolution(raw: unknown): string {
    if (typeof raw !== 'string') {
        return '';
    }
    const value = raw.trim().toLowerCase();
    return value === '2k' || value === '4k' ? value : '';
}

/**
 * Эффективный размер запроса: авто - display-need как есть, пресет - целевой бокс
 * (display-need в пресете не участвует). Аргумент режима нормализуется внутри.
 */
export function computeEffectiveNeed(needW: number, needH: number, mode: unknown): {w: number; h: number} {
    const box = UPSCALE_RESOLUTION_BOXES[normalizeUpscaleResolution(mode) as '2k' | '4k'];
    return box ? {w: box.w, h: box.h} : {w: needW, h: needH};
}

export interface RequestUpscaleOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
    maxWidth?: number;
    maxHeight?: number;
    /** Режим апскейла GMagpie (сырое значение из настроек, нормализуется внутри); пусто - авто. */
    upscaler?: unknown;
    /** Endpoint (результат normalizeUpscaleAddress); по умолчанию UPSCALE_URL. */
    url?: string;
    transport?: UpscaleTransport;
}

function defaultTransport(details: UpscaleTransportDetails): UpscaleTransportHandle {
    const gmRequest = (globalThis as {GM_xmlhttpRequest?: unknown}).GM_xmlhttpRequest;
    if (typeof gmRequest !== 'function') {
        throw new Error('GM_xmlhttpRequest unavailable');
    }
    return (gmRequest as UpscaleTransport)(details);
}

function parseUpscaleResponse(response: UpscaleTransportResponse): UpscaleResult {
    let parsed: unknown;
    try {
        parsed = JSON.parse(response.responseText);
    } catch {
        throw new Error(`upscale invalid JSON (HTTP ${response.status})`);
    }

    const record = (parsed && typeof parsed === 'object') ? parsed as Record<string, unknown> : {};
    const backendError = typeof record.error === 'string' && record.error ? record.error : undefined;
    if (response.status < 200 || response.status >= 300) {
        throw new Error(`upscale HTTP ${response.status}: ${backendError ?? response.responseText.slice(0, 120)}`);
    }
    if (backendError) {
        throw new Error(`upscale error: ${backendError}`);
    }
    if (typeof record.image !== 'string' || !record.image.startsWith('data:image/')) {
        throw new Error('upscale response has no image data URL');
    }

    return {
        image: record.image,
        width: typeof record.width === 'number' ? record.width : undefined,
        height: typeof record.height === 'number' ? record.height : undefined,
    };
}

/**
 * Отправляет data URL оригинала в локальный GMagpie и возвращает результат.
 * Любую проблему (нет транспорта, HTTP-ошибка, битый ответ, таймаут) бросает
 * исключением - вызывающие откатываются на обычный путь. Отмена по сигналу -
 * AbortError; собственный таймаут - UpscaleTimeoutError.
 */
export function requestUpscale(imageDataUrl: string, options: RequestUpscaleOptions = {}): Promise<UpscaleResult> {
    const {signal, timeoutMs = UPSCALE_TIMEOUT_MS, maxWidth, maxHeight} = options;
    if (signal?.aborted) {
        return Promise.reject(abortError());
    }

    const transport = options.transport ?? defaultTransport;
    const body: Record<string, unknown> = {image: imageDataUrl};
    if (maxWidth !== undefined) {
        body.maxWidth = maxWidth;
    }
    if (maxHeight !== undefined) {
        body.maxHeight = maxHeight;
    }
    const upscaler = normalizeUpscaleMode(options.upscaler);
    if (upscaler) {
        body.upscaler = upscaler;
    }

    return new Promise<UpscaleResult>((resolve, reject) => {
        let settled = false;
        let handle: UpscaleTransportHandle | undefined;

        const cleanup = () => signal?.removeEventListener('abort', onAbort);
        const settleResolve = (value: UpscaleResult) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            resolve(value);
        };
        const settleReject = (error: unknown) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            reject(error);
        };
        const onAbort = () => {
            try {
                handle?.abort();
            } catch {
                // отмена уже не обязана: отклонение ниже всё равно фиксирует итог
            }
            settleReject(abortError());
        };

        signal?.addEventListener('abort', onAbort, {once: true});

        try {
            handle = transport({
                method: 'POST',
                url: options.url ?? UPSCALE_URL,
                data: JSON.stringify(body),
                headers: {'Content-Type': 'application/json'},
                timeout: timeoutMs,
                onload: (response) => {
                    try {
                        settleResolve(parseUpscaleResponse(response));
                    } catch (e) {
                        settleReject(e);
                    }
                },
                onerror: () => settleReject(new Error('upscale request failed')),
                ontimeout: () => settleReject(new UpscaleTimeoutError()),
                onabort: () => settleReject(abortError()),
            });
        } catch (e) {
            settleReject(e instanceof Error ? e : new Error(String(e)));
        }

        if (signal?.aborted) {
            onAbort();
        }
    });
}

/**
 * Blob - data URL через FileReader. Abort отклоняется AbortError (форма,
 * которую распознаёт isAbortError); уже отменённый сигнал не читаем вовсе.
 */
export function blobToDataUrl(blob: Blob, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
        return Promise.reject(abortError());
    }

    return new Promise<string>((resolve, reject) => {
        let settled = false;
        const reader = new FileReader();

        const cleanup = () => signal?.removeEventListener('abort', onAbort);
        const settleResolve = (value: string) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            resolve(value);
        };
        const settleReject = (error: unknown) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            reject(error);
        };
        const onAbort = () => {
            try {
                reader.abort();
            } catch {
                // чтение уже могло завершиться; исход фиксирует settleReject ниже
            }
            settleReject(abortError());
        };

        reader.onload = () => settleResolve(String(reader.result ?? ''));
        reader.onerror = () => settleReject(reader.error ?? new Error('blob read failed'));
        reader.onabort = () => settleReject(abortError());
        signal?.addEventListener('abort', onAbort, {once: true});

        try {
            reader.readAsDataURL(blob);
        } catch (e) {
            settleReject(e);
        }

        if (signal?.aborted) {
            onAbort();
        }
    });
}

/**
 * Достаточно ли картинка велика для требуемого размера - по любой из сторон.
 * Невалидный (нулевой) need - не достаточно: вызывающий при этом запрос не делает.
 */
export function isLargeEnoughForSize(width: number, height: number, needWidth: number, needHeight: number): boolean {
    if (needWidth <= 0 || needHeight <= 0) {
        return false;
    }
    return width >= needWidth || height >= needHeight;
}

export interface ContentNeed {
    needW: number;
    needH: number;
    valid: boolean;
}

/**
 * Нужный размер в device px по видимому контенту картинки, а не по рамке элемента:
 * при object-fit: contain контент вписан в рамку, при none - натурального размера
 * и обрезан рамкой, при cover/fill и прочих значениях видимая область - рамка.
 * Невалидные размеры или DPR - valid:false и нулевой need.
 */
export function computeContentNeed(frameW: number, frameH: number, naturalW: number, naturalH: number, objectFit: string, dpr: number): ContentNeed {
    const invalid = !Number.isFinite(frameW) || !Number.isFinite(frameH) || !Number.isFinite(naturalW) || !Number.isFinite(naturalH) || !Number.isFinite(dpr)
        || frameW <= 0 || frameH <= 0 || naturalW <= 0 || naturalH <= 0 || dpr <= 0;
    if (invalid) {
        return {needW: 0, needH: 0, valid: false};
    }

    let cssW = frameW;
    let cssH = frameH;
    if (objectFit === 'contain') {
        const scale = Math.min(frameW / naturalW, frameH / naturalH);
        cssW = naturalW * scale;
        cssH = naturalH * scale;
    } else if (objectFit === 'none') {
        cssW = Math.min(naturalW, frameW);
        cssH = Math.min(naturalH, frameH);
    }

    return {needW: Math.ceil(cssW * dpr), needH: Math.ceil(cssH * dpr), valid: true};
}
