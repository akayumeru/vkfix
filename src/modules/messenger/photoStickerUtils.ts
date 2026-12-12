import {uniqBy} from "es-toolkit";
import { PhotoSticker } from "./types";

export function getPhotoKey(ownerId: number, photoId: number): string {
  return `${ownerId}_${photoId}`;
}

/**
 * Имя файла из ссылки на картинку VK без расширения и параметров.
 * У всех размеров одной фотографии оно одинаковое, поэтому годится как её опознавательный знак
 * там, где VK не отдаёт ни owner_id, ни id - например в выборе фотографии для записи.
 */
export function getPhotoImageKey(url: string): string | undefined {
  return url.split("?")[0].split("/").at(-1)?.replace(/\.[a-z0-9]+$/i, "");
}

export function getPhotoStickerUrl(sticker: PhotoSticker): string {
  return (
    sticker.photo.sizes.find((s) => s.type === "x")?.url ??
    sticker.photo.sizes[0].url
  );
}

export function getPhotoStickerHref(sticker: PhotoSticker): string {
  const albumId = sticker.photo.album_id === -15
    ? "000"
    : sticker.photo.album_id.toString();
  const { owner_id: ownerId, id: photoId } = sticker.photo;

  return `https://${window.location.host}/album${ownerId}_${albumId}?z=photo${ownerId}_${photoId}`;
}

export interface PopupStickersOptions {
  popupSuppressed: boolean;
  /** Видна панель текстовых подсказок: фото-стикеры с ней одновременно не показываем */
  suggestionPanelVisible: boolean;
  /** Поле ввода пусто: без ввода не показываем ничего */
  draftEmpty: boolean;
}

/**
 * Стикеры попапа: пусто, пока попап подавлен, видна текстовая панель или пуст черновик;
 * иначе предложенные первыми, дубли схлопываются по id фото.
 */
export function visiblePopupStickers(
  suggested: PhotoSticker[],
  stickers: PhotoSticker[],
  options: PopupStickersOptions,
): PhotoSticker[] {
  if (options.popupSuppressed || options.suggestionPanelVisible || options.draftEmpty) {
    return [];
  }

  return uniqBy([...suggested, ...stickers], sticker => sticker.photo.id);
}

/** Состояние попапа фото-стикеров: что показано и можно ли его вернуть отложенным показом */
export interface StickerPopupState {
  stickers: PhotoSticker[];
  popupSuppressed: boolean;
  generation: number;
}

export type StickerPopupEvent =
  | { type: "input" }
  | { type: "escape" }
  | { type: "show"; generation: number; stickers: PhotoSticker[] };

export const EMPTY_STICKER_POPUP: StickerPopupState = {
  stickers: [],
  popupSuppressed: false,
  generation: 0,
};

/**
 * Редьюсер попапа: поколение отсекает отложенный показ, запланированный до Esc.
 * Esc подавляет попап до следующего ввода или актуального показа.
 */
export function reduceStickerPopup(
  state: StickerPopupState,
  event: StickerPopupEvent,
): StickerPopupState {
  switch (event.type) {
    case "input":
      return { ...state, generation: state.generation + 1, popupSuppressed: false };
    case "escape":
      return { ...state, generation: state.generation + 1, stickers: [], popupSuppressed: true };
    case "show":
      if (event.generation !== state.generation) {
        return state;
      }
      return { ...state, stickers: event.stickers, popupSuppressed: false };
  }
}
