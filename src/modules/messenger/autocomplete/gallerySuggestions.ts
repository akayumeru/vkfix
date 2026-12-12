import {uniqBy} from 'es-toolkit';
import type {PhotoSticker} from '../types';

/** Состояние подбора стикеров по истории, которое показывает галерея */
export interface GalleryHistoryState {
    peerId?: number;
    requestId: number;
    loading: boolean;
    /** Чем закончился последний подбор: пусто / готово / не удалось */
    outcome: 'idle' | 'ready' | 'empty' | 'unavailable';
    stickers: PhotoSticker[];
}

/** Событие сервиса подбора: старт/финиш запроса или сброс без привязки к peer'у */
export interface GalleryHistoryEvent {
    peerId?: number;
    requestId: number;
    loading: boolean;
    /** Нет поля - сохранить уже показанный список (старт запроса, ошибка, отмена) */
    stickers?: PhotoSticker[];
    /** Сброс (смена чата, уход из мессенджера): очищает состояние независимо от peer'а */
    reset?: boolean;
}

export const EMPTY_GALLERY_HISTORY: GalleryHistoryState = {
    requestId: 0,
    loading: false,
    outcome: 'idle',
    stickers: [],
};

/**
 * Применяет событие подбора по истории: только для текущего peer'а и не старше
 * уже применённого запроса. Поздний ответ после смены чата отбрасывается.
 */
export function reduceGalleryHistory(
    state: GalleryHistoryState,
    event: GalleryHistoryEvent,
    currentPeerId: number | undefined,
): GalleryHistoryState {
    if (event.reset) {
        return {...EMPTY_GALLERY_HISTORY, requestId: event.requestId};
    }

    if (event.peerId === undefined || event.peerId !== currentPeerId) {
        return state;
    }

    if (event.requestId < state.requestId) {
        return state;
    }

    if (event.loading) {
        // Старт запроса не стирает уже показанные подсказки
        return {...state, peerId: event.peerId, requestId: event.requestId, loading: true, outcome: 'idle'};
    }

    const stickers = event.stickers ?? state.stickers;
    // Поле stickers есть только у завершённого подбора; без него - ошибка/отмена/не запускалось
    const outcome = event.stickers === undefined
        ? (state.stickers.length ? 'ready' : 'unavailable')
        : (event.stickers.length ? 'ready' : 'empty');

    return {
        peerId: event.peerId,
        requestId: event.requestId,
        loading: false,
        outcome,
        stickers,
    };
}

/** История первая, затем картинки к вариантам; дубли схлопываются по id фото */
export function mergeSuggestedStickers(history: PhotoSticker[], variants: PhotoSticker[]): PhotoSticker[] {
    return uniqBy([...history, ...variants], sticker => sticker.photo.id);
}

/** Сколько скелетонов резервируем под подсказки по истории */
export const GALLERY_SUGGESTED_SLOTS = 5;

export interface GallerySlotsInput {
    suggestedLoading: boolean;
    searchQuery: string;
    suggestedCount: number;
    resultCount: number;
    /** Подбор по истории включён настройкой */
    suggestedEnabled?: boolean;
    /** Исход последнего подбора */
    suggestedOutcome?: GalleryHistoryState['outcome'];
}

export interface GallerySlots {
    /** Сколько ячеек-скелетонов показать в начале сетки */
    skeletons: number;
    /** Показывать ли статус подбора в шапке */
    status: boolean;
    /** Показывать ли «Нет стикеров» */
    empty: boolean;
    /** Заметка о результате подбора: ничего не нашлось / не удалось */
    note: string | null;
}

/**
 * Что показать в галерее: скелетоны вместо пустой полосы загрузки, статус в шапке,
 * пустое состояние и заметку об исходе подбора. При непустом поиске подбор
 * не резервирует место; при выключенном подборе не показываем ничего.
 */
export function gallerySlots(input: GallerySlotsInput): GallerySlots {
    const enabled = input.suggestedEnabled ?? true;
    const searching = input.searchQuery.trim() !== '';
    const status = input.suggestedLoading && !searching;
    const skeletons = status && input.suggestedCount === 0 ? GALLERY_SUGGESTED_SLOTS : 0;
    const empty = input.resultCount === 0 && (searching || !input.suggestedLoading);
    const note = !enabled || searching || input.suggestedLoading
        ? null
        : input.suggestedOutcome === 'empty'
            ? 'Ничего не подобралось'
            : input.suggestedOutcome === 'unavailable'
                ? 'Не удалось подобрать'
                : null;

    return {skeletons, status, empty, note};
}
