import {ChatMessage} from './chatHistory';
import {OpenAiContentPart} from './openaiClient';
import {isAbortError} from './errors';
import {Logger} from '../../../classes/Logger';
import {blobToDataUrl, CHAT_UPSCALE_TIMEOUT_MS, isLargeEnoughForSize, normalizeUpscaleAddress, normalizeUpscaleMode, requestUpscale} from '../../upscaleApi';
import {GlobalConfig} from '../../../GlobalConfig';

/** Последние уникальные URL фото-вложений (не больше maxImages) */
export function selectRecentImageUrls(messages: ChatMessage[], maxImages: number): string[] {
    if (maxImages <= 0) {
        return [];
    }

    const seen = new Set<string>();
    const result: string[] = [];

    for (let i = messages.length - 1; i >= 0 && result.length < maxImages; i--) {
        const attachments = messages[i].attachments;
        // внутри сообщения последнее вложение - самое новое
        for (let j = attachments.length - 1; j >= 0; j--) {
            const attachment = attachments[j];
            if (attachment.type !== 'photo' || !attachment.url || seen.has(attachment.url)) {
                continue;
            }

            seen.add(attachment.url);
            result.push(attachment.url);

            if (result.length >= maxImages) {
                break;
            }
        }
    }

    return result.reverse();
}

/** Map с жёстким лимитом и вытеснением самого старого (LRU не нужен: записи не переиспользуются) */
export class BoundedCache<T> {
    private readonly map = new Map<string, T>();

    constructor(private readonly limit: number) {}

    get(key: string): T | undefined {
        return this.map.get(key);
    }

    set(key: string, value: T): void {
        this.map.delete(key);
        this.map.set(key, value);

        while (this.map.size > this.limit) {
            const oldest = this.map.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.map.delete(oldest);
        }
    }

    get size(): number {
        return this.map.size;
    }

    delete(key: string): boolean {
        return this.map.delete(key);
    }
}

export const MAX_IMAGE_SIDE = 768;

/** Кэш картинок на сессию: ограничен, чтобы не держать мегабайты base64 */
export const imageCache = new BoundedCache<string>(20);

export interface ImageLoaderDeps {
    fetch: typeof fetch;
    decode: (blob: Blob) => Promise<ImageBitmap>;
    draw: (bitmap: ImageBitmap, width: number, height: number) => string | undefined;
    /** Опционально: blob оригинала в data URL для апскейла (дефолт - общий хелпер). */
    blobToDataUrl?: (blob: Blob, signal: AbortSignal) => Promise<string>;
    /** Опционально: апскейл data URL через локальный GMagpie (дефолт - requestUpscale, 10 с, лимит 768). */
    upscale?: (dataUrl: string, signal: AbortSignal, mode?: string) => Promise<{image: string; width?: number; height?: number}>;
    /** Опционально: включён ли локальный апскейл (дефолт - настройка localUpscaleEnabled, читается при каждом вызове). */
    upscaleEnabled?: () => boolean;
    /** Опционально: режим апскейла GMagpie (дефолт - настройка localUpscaleMode, читается при каждом вызове). */
    upscaleMode?: () => string;
}

/** Семантика boolSetting: boolean true или строка "true" из старого хранилища. */
function defaultUpscaleEnabled(): boolean {
    const value = GlobalConfig.Config.get('localUpscaleEnabled');
    return value === true || value === 'true';
}

function defaultUpscaleMode(): string {
    return normalizeUpscaleMode(GlobalConfig.Config.get('localUpscaleMode'));
}

const defaultDeps: ImageLoaderDeps = {
    fetch: (input, init) => fetch(input, init),
    decode: blob => createImageBitmap(blob),
    upscaleEnabled: defaultUpscaleEnabled,
    upscaleMode: defaultUpscaleMode,
    blobToDataUrl: (blob, signal) => blobToDataUrl(blob, signal),
    upscale: (dataUrl, signal, mode) => requestUpscale(dataUrl, {
        signal,
        timeoutMs: CHAT_UPSCALE_TIMEOUT_MS,
        maxWidth: MAX_IMAGE_SIDE,
        maxHeight: MAX_IMAGE_SIDE,
        upscaler: mode,
        url: normalizeUpscaleAddress(GlobalConfig.Config.get('localUpscaleAddress')),
    }),
    draw: (bitmap, width, height) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const context = canvas.getContext('2d');
        if (!context) {
            return undefined;
        }

        context.drawImage(bitmap, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', 0.7);
    },
};

/**
 * Скачивает картинку и уменьшает её до MAX_IMAGE_SIDE, возвращая data URL.
 * При включённом апскейле маленькая картинка уходит в локальный GMagpie,
 * при любой его ошибке (кроме abort) - откат на обычный downscale.
 * Ошибки/CORS → undefined (текстовый маркер вложения остаётся).
 */
export async function loadImageDataUrl(
    url: string,
    signal: AbortSignal,
    deps: ImageLoaderDeps = defaultDeps,
    cache: BoundedCache<string> = imageCache,
): Promise<string | undefined> {
    const cached = cache.get(url);
    if (cached) {
        return cached;
    }

    try {
        const response = await deps.fetch(url, {mode: 'cors', signal});
        if (!response.ok) {
            return undefined;
        }

        const blob = await response.blob();
        const bitmap = await deps.decode(blob);

        const upscaleEnabled = deps.upscaleEnabled ? deps.upscaleEnabled() : defaultUpscaleEnabled();
        if (upscaleEnabled
            && !isLargeEnoughForSize(bitmap.width, bitmap.height, MAX_IMAGE_SIDE, MAX_IMAGE_SIDE)) {
            try {
                const toDataUrl = deps.blobToDataUrl ?? defaultDeps.blobToDataUrl;
                const upscale = deps.upscale ?? defaultDeps.upscale;
                if (toDataUrl && upscale) {
                    const originalDataUrl = await toDataUrl(blob, signal);
                    const mode = deps.upscaleMode ? deps.upscaleMode() : defaultUpscaleMode();
                    const result = await upscale(originalDataUrl, signal, mode);
                    if (typeof result.image !== 'string' || !result.image.startsWith('data:image/')) {
                        throw new Error('upscale result is not an image data URL');
                    }
                    if ((result.width !== undefined && result.width > MAX_IMAGE_SIDE)
                        || (result.height !== undefined && result.height > MAX_IMAGE_SIDE)) {
                        throw new Error('upscale result exceeds size limit');
                    }
                    cache.set(url, result.image);
                    return result.image;
                }
            } catch (error) {
                if (isAbortError(error)) {
                    throw error;
                }
                Logger.warn('chatImages: апскейл не удался, откат на обычный downscale', {e: error});
            }
        }

        const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));

        const dataUrl = deps.draw(bitmap, width, height);
        if (dataUrl) {
            cache.set(url, dataUrl);
        }

        return dataUrl;
    } catch (error) {
        if (isAbortError(error)) {
            throw error;
        }

        return undefined;
    }
}

export function buildImagePart(dataUrl: string): OpenAiContentPart {
    return {type: 'image_url', image_url: {url: dataUrl}};
}
