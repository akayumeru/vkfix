import {ChatMessage} from './chatHistory';
import {OpenAiContentPart} from './openaiClient';
import {isAbortError} from './errors';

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
}

const defaultDeps: ImageLoaderDeps = {
    fetch: (input, init) => fetch(input, init),
    decode: blob => createImageBitmap(blob),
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

        const bitmap = await deps.decode(await response.blob());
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
