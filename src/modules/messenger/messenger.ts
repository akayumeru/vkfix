import {Logger} from "../../classes/Logger";
import {GlobalConfig} from "../../GlobalConfig";
import {querySelectorWithTimeout} from "../../common/helpers/querySelectorWithTimeout";
import {APIInteractor} from "../../classes/ApiInteractor";
import {extractQuotedTexts} from "../../common/helpers/extractQuotedTexts";
import {computed, createApp, h, ref, shallowReactive, watch} from "vue";
import VPhotoStickersPopup from "./VPhotoStickersPopup.vue";
import VPhotoStickersGallery from "./VPhotoStickersGallery.vue";
import {VKLocation} from "../../classes/VKLocation";
import {Album, Photo, PhotoSticker} from "./types";
import {initializeStickerSearch, smartStickerSearch} from "../../classes/AdvancedStickerFilter";
import {debounce} from "es-toolkit";
import {useEventListener} from "@vueuse/core";
import {PhotoCache} from "../../classes/PhotoCache";
import {getPhotoImageKey, getPhotoKey, reduceStickerPopup, StickerPopupEvent} from "./photoStickerUtils";
import {getComposerText} from "./composerText";
import {chooseEscapeLayer} from "./autocomplete/suggestionState";
import {
    clearHistoryStickersForPeer,
    clearSuggestedImages,
    initComposerAutocomplete,
    isPanelOpen,
    requestHistoryStickers,
    resetHistoryStickers,
} from "./autocomplete/composerAutocomplete";
import {
    EMPTY_GALLERY_HISTORY,
    GalleryHistoryState,
    mergeSuggestedStickers,
    reduceGalleryHistory,
} from "./autocomplete/gallerySuggestions";
import {readAutocompleteSettings} from "./autocomplete/settings";
import {getTopStickerWords} from "./photoStickerEmoji";

/** Сколько частых слов каталога подсказываем модели */
const CATALOG_WORDS_LIMIT = 80;


/**
 * Сколько стикеров показываем в панели над полем ввода.
 * Панель прокручивается по горизонтали, больше туда всё равно не смотрят,
 * а лишние картинки грузились бы на каждое нажатие клавиши.
 */
const STICKERS_POPUP_LIMIT = 30;

/** Максимум, который photos.get отдаёт за один вызов. */
const PHOTOS_GET_COUNT = 1000;

/** Сколько ждём отрисовку мессенджера: при открытии по прямой ссылке React успевает не сразу. */
const MESSENGER_RENDER_TIMEOUT_MS = 15000;

const isEnabledPhotoStickers = GlobalConfig.Config.get('messenger.photo-stickers') as boolean;
const photoStickersAlbumIds = GlobalConfig.Config.get('messenger.photo-stickers.albums') as string;
let photoStickersInitState = ref<boolean | null>(false) // null - идёт инициализация
const popupStickerEl = ref<HTMLDivElement | null>(null)
const convoMainComposer = ref<HTMLDivElement | null>(null)
const composerInputInput = ref<HTMLSpanElement | null>(null)
const messageText = ref('')
/** Поколение ввода: отложенный показ стикеров старого поколения после Esc отбрасывается */
const debounceShowStickers = debounce((text: string, generation: number) => {
    void showStickers(text, generation)
}, 200)
const photoCache = PhotoCache.getInstance()
let albumIds: number[] | undefined
let needUpdatePhotos = true

/** Перезапрашиваем альбомы из-за незагрузившихся картинок только один раз за сессию. */
let isReloadingFailedPhotos = false

/** Фото-стикеры по ключу `${owner_id}_${id}` - чтобы искать подсказку по ссылке на фото в DOM. */
const photoStickersById = new Map<string, PhotoSticker>()

/** Счётчик обновлений {@link photoStickersById} - на него подписываются потребители вне мессенджера. */
export const photoStickersVersion = ref(0)

/** Те же стикеры, но по имени файла картинки - для мест, где VK не отдаёт id фотографии. */
const photoStickersByImageKey = new Map<string, PhotoSticker>()

export function getPhotoSticker(ownerId: number, photoId: number): PhotoSticker | undefined {
    return photoStickersById.get(getPhotoKey(ownerId, photoId))
}

export function getPhotoStickerByImageUrl(url: string): PhotoSticker | undefined {
    const imageKey = getPhotoImageKey(url)

    return imageKey === undefined ? undefined : photoStickersByImageKey.get(imageKey)
}

const stickersStore = shallowReactive<{
    photos: PhotoSticker[]
    stickers: PhotoSticker[]
    suggested: PhotoSticker[]
    popupSuppressed: boolean
    suggestionPanelVisible: boolean
    /** Поле ввода пусто - попап стикеров без ввода не показываем */
    draftEmpty: boolean
    stickersGeneration: number
    teleportEl?: HTMLDivElement
    onSendSticker(sticker: PhotoSticker): void
    onLoadFailed(sticker: PhotoSticker): void
}>({
    photos: [], stickers: [], suggested: [], popupSuppressed: false, suggestionPanelVisible: false, draftEmpty: true, stickersGeneration: 0, onLoadFailed: async (sticker: PhotoSticker) => {
        if (isReloadingFailedPhotos || albumIds === undefined) {
            return
        }

        // картинка не открылась даже после повторов - значит ссылки в кэше мёртвые, забираем альбомы заново
        isReloadingFailedPhotos = true
        Logger.error('messenger: фото не загрузилось после всех попыток, перезапрашиваем альбомы', sticker.photo)
        await loadPhotos(albumIds)
        // показанные подсказки держат старые объекты с мёртвыми ссылками - пересобираем их
        await showStickers(messageText.value)
    }, onSendSticker: async (sticker: PhotoSticker) => {
        stickersStore.stickers = []
        Logger.info('onSendSticker: sticker', sticker)
        const peerId = VKLocation.getPeerId()
        if (peerId === undefined) {
            Logger.info('onSendSticker: not found peer_id', VKLocation.getQueryParams())
            return
        }

        const composerDrafts = await getComposerDrafts()
        Logger.info('onSendSticker: composerDrafts', composerDrafts)
        const cmid: number | undefined = composerDrafts.length !== 1 ? undefined : composerDrafts[0]?.reply?.cmid
        await APIInteractor.callApi({
            method: 'messages.send',
            data: {
                peer_id: peerId,
                random_id: Math.round(Math.random() * 10000000),
                attachment: `photo${sticker.photo.owner_id}_${sticker.photo.id}`,
                forward: cmid === undefined ? undefined : JSON.stringify({
                    peer_id: peerId,
                    conversation_message_ids: cmid,
                    is_reply: 1,
                })
            }
        })

        // скроллим мессенджер вниз
        setTimeout(() => {
            const el = popupStickerEl.value.querySelector(`.ConvoHistory__wrapper > div[data-scrollbar="scrollable"]`)
            if (el) {
                el.scrollTo(0, el.scrollHeight)
            }
        }, 200)

        // сбрасываем текст с поля ввода
        if (composerInputInput.value) {
            composerInputInput.value.textContent = ''
            stickersStore.draftEmpty = true
        }

        // история изменилась - подсказки по ней устарели
        clearHistoryStickersForPeer(peerId)

        // сбрасываем ответное сообщение
        if (cmid !== undefined) {
            const resetEl = popupStickerEl.value.querySelector<HTMLButtonElement>('.Composer__button.ComposerOverMessage__close')
            Logger.info('onSendSticker: resetEl', resetEl)
            resetEl.click()
        }
    }
})

/** Применяет событие попапа через редьюсер поколений */
function dispatchStickerPopup(event: StickerPopupEvent): void {
    const next = reduceStickerPopup({
        stickers: stickersStore.stickers,
        popupSuppressed: stickersStore.popupSuppressed,
        generation: stickersStore.stickersGeneration,
    }, event)
    stickersStore.stickers = next.stickers
    stickersStore.popupSuppressed = next.popupSuppressed
    stickersStore.stickersGeneration = next.generation
}

/** Скрыть попап и предложенные картинки; отложенный показ старого поколения не вернёт его */
function hideStickers(): void {
    clearSuggestedImages()
    dispatchStickerPopup({type: 'escape'})
}

/** Подсказки галереи по истории - отдельно от suggested попапа */
const galleryHistory = shallowReactive<GalleryHistoryState>({...EMPTY_GALLERY_HISTORY})

/** Словарь каталога для поисковых запросов модели: пересчитывается при смене каталога */
const catalogWords = computed(() => getTopStickerWords(stickersStore.photos, CATALOG_WORDS_LIMIT))

const galleryState = shallowReactive<{
    visible: boolean
    onSendSticker(sticker: PhotoSticker): void
}>({
    visible: false,
    onSendSticker: async (sticker: PhotoSticker) => {
        stickersStore.onSendSticker(sticker)
    }
})

useEventListener(composerInputInput, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Shift') {
        return
    }

    if ((e.key === 'Escape' || e.key === 'Enter' || !composerInputInput.value)) {
        if (e.key === 'Escape') {
            // Скрытый список не держит Esc: иначе VK не выйдет из чата
            if (stickerPopupVisible()) {
                e.stopPropagation()
            }

            hideStickers()
        } else if (stickersStore.stickers.length) {
            stickersStore.stickers = []
        }

        // даже если стикеров нет, всё равно дальше не обрабатываем, чтобы стикеры повторно не появились после скрытия вкшных стикеров на Escape
        return
    }

    const currentText = getComposerText(composerInputInput.value)

    setTimeout(() => {
        if (!composerInputInput.value) {
            return
        }

        // Игнорируем, если текст не изменился
        const newText = getComposerText(composerInputInput.value);
        if (currentText === newText) {
            return
        }

        dispatchStickerPopup({type: 'input'})
        stickersStore.stickers = []
        messageText.value = newText
        debounceShowStickers(newText, stickersStore.stickersGeneration)
        Logger.info(`messenger: keydown ${e.key}, text: ${newText}`)
    })
}, {capture: true})

useEventListener('keydown', (e: KeyboardEvent) => {
    if (!isEnabledPhotoStickers) {
        return
    }

    // Галерея - на Ctrl+Shift+Space. Голый Shift+Space остаётся обычным пробелом,
    // пробел подавляем только в composer'е
    if (!(e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Space')) {
        return
    }

    if (!isMessengerComposerFocused()) {
        return
    }

    e.preventDefault()
    e.stopImmediatePropagation()
    if (!galleryState.visible && stickersStore.photos.length) {
        requestHistoryStickers()
    }
    galleryState.visible = !galleryState.visible
}, {capture: true})

/** Цель Esc - в мессенджере: фокус в ConvoMain или ничего не сфокусировано */
function isMessengerContext(): boolean {
    const active = document.activeElement
    if (!active || active === document.body || active === document.documentElement) {
        return true
    }
    return Boolean(active.closest('.ConvoMain'))
}

/** Попап стикеров реально в DOM: учитывает удержанный lastStickers */
function stickerPopupVisible(): boolean {
    return document.querySelector('.v-photo-stickers-popup') !== null
}

// Единый Esc на window-capture: успевает раньше обработчиков VK в document/bubble
useEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape') {
        return
    }

    const layer = chooseEscapeLayer({
        panelVisible: isPanelOpen(),
        galleryVisible: galleryState.visible,
        stickersVisible: stickerPopupVisible(),
        stickersInContext: isMessengerContext(),
    })

    if (layer === 'gallery') {
        e.preventDefault()
        e.stopImmediatePropagation()
        galleryState.visible = false
    } else if (layer === 'stickers') {
        e.preventDefault()
        e.stopImmediatePropagation()
        hideStickers()
    }
}, {capture: true})

useEventListener(composerInputInput, 'input', () => {
    if (albumIds !== undefined && needUpdatePhotos) {
        loadPhotos(albumIds).then()
        needUpdatePhotos = false
    }
})

useEventListener(composerInputInput, 'focus', () => {
    showStickers(getComposerText(composerInputInput.value)).then()
})

useEventListener('focusout', () => {
  if (!stickersStore.stickers.length) {
    return
  }

  setTimeout(() => {
    if (document.activeElement === composerInputInput.value || document.activeElement.classList.contains('v-photo-sticker__img')) {
      return
    }

    stickersStore.stickers = []
  })
})

watch(popupStickerEl, (popupStickerEl) => {
    if (!popupStickerEl) {
        return
    }

    convoMainComposer.value = popupStickerEl.querySelector('.ConvoMain__composer')
}, {flush: 'sync'})

watch(convoMainComposer, (convoMainComposer) => {
    Logger.info('messenger: watch convoMainComposer', convoMainComposer)
    if (!convoMainComposer) {
        return
    }

    observer.disconnect()
    observer.observe(convoMainComposer, observerConfig)
    updateComposerInputInput()
}, {flush: 'sync'})

watch(composerInputInput, (composerInputInput) => {
    Logger.info('messenger: watch composerInputInput', composerInputInput)
    if (!composerInputInput) {
        return
    }

    stickersStore.teleportEl = convoMainComposer.value.querySelector('.ConvoMain__composerContent.ConvoComposer')
    messageText.value = composerInputInput.textContent
}, {flush: 'sync'})

watch([composerInputInput, messageText], () => {
    showStickers(messageText.value).then()
})

// возвращает инфу о текущем вводе сообщения (например reply)
async function getComposerDrafts(): Promise<ComposerDraft[]> {
    const peerId = VKLocation.getPeerId()
    if (peerId === undefined) {
        Logger.info('messenger: not found peer_id', VKLocation.getQueryParams())
        return []
    }

    // typeof: обращение к необъявленному глобалу бросило бы ReferenceError
    if (typeof MECommonContext === 'undefined') {
        return []
    }

    return (await MECommonContext).store.getState().composerDrafts?.[peerId] ?? []
}


const observerConfig: MutationObserverInit = {
    childList: true
};

function updateComposerInputInput() {
    stickersStore.stickers = []
    composerInputInput.value = convoMainComposer.value?.querySelector<HTMLSpanElement>('.ComposerInput__input')
    if (!composerInputInput.value) {
        Logger.info('messenger: not found .ComposerInput__input')
        return
    }

    messageText.value = composerInputInput.value?.textContent ?? '';
    if (!messageText.value) {
        Logger.info('messenger observer: messageText empty:');
        stickersStore.stickers = []
        return
    }
}

const observerCallback: MutationCallback = (mutations) => {
    mutations.forEach((mutation) => {
        if (mutation.type === 'characterData' || mutation.type === 'childList') {
            updateComposerInputInput()
        }
    });
};

const observer = new MutationObserver(observerCallback);

function getConvoComposerEditing() {
    return popupStickerEl.value?.querySelector('.ConvoComposer__editing')
}

/** Фокус в поле ввода сообщений мессенджера (а не в поиске или другом input) */
function isMessengerComposerFocused(): boolean {
    const active = document.activeElement
    const composer = active instanceof Element ? active.closest('.ComposerInput__input') : null
    return Boolean(composer && composer.closest('.ConvoMain'))
}

export async function messenger() {
    // messenger() вызывается на любое изменение URL внутри /im/convo/, поэтому
    // сброс истории - только при реальной смене чата (reset сам сверяет peer)
    const peerId = VKLocation.getPeerId()
    resetHistoryStickers(peerId)
    if (galleryState.visible) {
        requestHistoryStickers()
    }

    // при повторной инициализации сбрасываем предыдущие подсказки
    stickersStore.stickers = []
    stickersStore.suggested = []
    initComposerAutocomplete(isEnabledPhotoStickers ? {
        searchStickers: (query, limit) => smartStickerSearch(stickersStore.photos, query, limit),
        onSuggestedImages: stickers => {
            stickersStore.suggested = stickers
        },
        onSuggestionPanelVisibility: visible => {
            stickersStore.suggestionPanelVisible = visible
        },
        getCatalogVersion: () => photoStickersVersion.value,
        getCatalogWords: () => catalogWords.value,
        onHistorySuggested: event => {
            Object.assign(galleryHistory, reduceGalleryHistory(galleryHistory, event, VKLocation.getPeerId()))
        },
        showStickers: showStickersNow,
        hideStickers,
    } : undefined)

    if (!isEnabledPhotoStickers) {
        return
    }

    // при переходе внутри VK мессенджер уже отрисован, а при открытии по прямой ссылке - ещё нет, поэтому ждём
    const reforgedRootEl = await querySelectorWithTimeout({
        selectors: '#reforged-root',
        timeout: MESSENGER_RENDER_TIMEOUT_MS,
    });
    if (!reforgedRootEl) {
        Logger.info('messenger: not found #reforged-root')
        return;
    }

    popupStickerEl.value = await querySelectorWithTimeout<HTMLDivElement>({
        selectors: `#popup-sticker-convo-main-history-container`,
        timeout: MESSENGER_RENDER_TIMEOUT_MS,
    });
    if (!popupStickerEl.value) {
        Logger.info('messenger: not found #popup-sticker-convo-main-history-container')
        return;
    }


    Logger.info('messenger: composerInputInput success!', composerInputInput.value)
    await initPhotoStickers()
    Logger.info('messenger: success! stickersStore:', stickersStore)
}


function getWords(str: string) {
    // Разделяем по пробелам, но сохраняем эмодзи последовательности
    const tokens = str.toLowerCase().split(/[\s]+/).filter(x => x.length > 0);
    
    const result: string[] = [];
    for (const token of tokens) {
        // Извлекаем буквы/цифры
        const letterMatches = token.match(/[а-яёa-z0-9]+/g);
        if (letterMatches) {
            result.push(...letterMatches);
        }
        
        // Извлекаем эмодзи (включая вариационные селекторы и модификаторы)
        // Простой подход: извлекаем всё, что содержит emoji code points
        const emojiMatches = token.match(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]+[\uFE0E\uFE0F\u200D\u{1F3FB}-\u{1F3FF}\u20E3]*/gu);
        if (emojiMatches) {
            result.push(...emojiMatches);
        }
    }
    
    return result;
}

async function getAlbumsIds(): Promise<number[]> {
    const albumsIds: number[] = photoStickersAlbumIds
        .split(',')
        .map(x => x.trim())
        .filter(x => x.length)
        .map(x => Number(x))
    if (albumsIds.length > 0) {
        return albumsIds
    }

    const albumsResult = await APIInteractor.callApi({
        method: 'photos.getAlbums',
        data: {
            need_system: 1,
            album_ids: photoStickersAlbumIds,
        }
    })
    const albums: Album[] = albumsResult.response.items
    return albums.map(x => x.id)
}

/** Подсказки фото-стикеров включены: и к вариантам, и по истории */
function canSuggestStickers(): boolean {
    const current = readAutocompleteSettings()
    return current.imageSuggestions && current.maxImageSuggestions > 0
}

export async function initPhotoStickers(): Promise<void> {
    if (!isEnabledPhotoStickers || photoStickersInitState.value === true) {
        return
    }

    // если инициализация уже идёт, ждем завершения
    if (photoStickersInitState.value === null) {
        return new Promise((resolve) => {
            watch(photoStickersInitState, () => {
                resolve()
            }, {once: true})
        })
    }

    photoStickersInitState.value = null
    try {
        albumIds = await getAlbumsIds()
        const cachedPhotos: PhotoSticker[] = []
        for (const albumId of albumIds) {
            cachedPhotos.push(...(await photoCache.getPhotos(albumId) ?? []))
        }

        if (cachedPhotos.length) {
            setPhotos(cachedPhotos)
        } else {
            await loadPhotos(albumIds)
        }

        const stickersAppEl = document.createElement('div')
        const app = createApp({render: () => h(VPhotoStickersPopup, stickersStore)});
        app.mount(stickersAppEl);
        document.body.appendChild(stickersAppEl)

        const galleryAppEl = document.createElement('div')
        const galleryApp = createApp({
            render: () => h(VPhotoStickersGallery, {
                visible: galleryState.visible,
                photos: stickersStore.photos,
                suggested: mergeSuggestedStickers(galleryHistory.stickers, stickersStore.suggested),
                suggestedLoading: galleryHistory.loading,
                suggestedEnabled: canSuggestStickers(),
                suggestedOutcome: galleryHistory.outcome,
                onSendSticker: galleryState.onSendSticker,
                onClose: () => { galleryState.visible = false }
            })
        });
        galleryApp.mount(galleryAppEl);
        document.body.appendChild(galleryAppEl)

        photoStickersInitState.value = true
        Logger.info('messenger: cached init', stickersStore.photos)
    } catch (ex: any) {
        Logger.error('messenger: initPhotoStickers', ex)
        stickersStore.photos = []
        stickersStore.stickers = []
        photoStickersInitState.value = false
    }
}

function photosToStickers(photos: Photo[]): PhotoSticker[] {
    const newArray: PhotoSticker[] = []
    for (const photo of photos) {
        if (!photo.text) {
            continue;
        }

        const suggestions = extractQuotedTexts(photo.text)
        if (!suggestions) {
            continue;
        }
        newArray.push({
            photo,
            suggestions,
            lowerSuggestions: suggestions.map(s => s.toLocaleLowerCase()),
            lowerWords: suggestions.map(s => getWords(s)).flat(),
        })
    }

    return newArray
}

function setPhotos(photos: PhotoSticker[]) {
    stickersStore.photos = photos
    photoStickersById.clear()
    photoStickersByImageKey.clear()
    for (const sticker of photos) {
        photoStickersById.set(getPhotoKey(sticker.photo.owner_id, sticker.photo.id), sticker)
        // ссылки на разные размеры ведут на один файл, так что ключей у фотографии несколько
        for (const size of sticker.photo.sizes) {
            const imageKey = getPhotoImageKey(size.url)
            if (imageKey !== undefined) {
                photoStickersByImageKey.set(imageKey, sticker)
            }
        }
    }

    Logger.info('messenger: ключи картинок фото-стикеров', {
        count: photoStickersByImageKey.size,
        examples: [...photoStickersByImageKey.keys()].slice(0, 3),
    })
    photoStickersVersion.value++
    // старые объекты стикеров (и URL в них) больше не действительны - отменяем подбор и сбрасываем подсказки
    resetHistoryStickers()
    Object.assign(galleryHistory, EMPTY_GALLERY_HISTORY)
    initializeStickerSearch(stickersStore.photos)
}

async function loadPhotos(albumIds: number[]) {
    const photos: PhotoSticker[] = []
    for (const albumId of albumIds) {
        try {
            const items: PhotoSticker[] = []
            let offset = 0
            let total = Infinity
            // photos.get отдаёт максимум PHOTOS_GET_COUNT за раз, поэтому ходим страницами, пока альбом не кончится
            while (offset < total) {
                const photosResult = await APIInteractor.callApi({
                    method: 'photos.get',
                    data: {
                        album_id: albumId,
                        count: PHOTOS_GET_COUNT,
                        offset,
                    }
                })
                const response = photosResult.response
                total = response.count
                const pageItems: Photo[] = response.items
                items.push(...photosToStickers(pageItems))
                Logger.info(`messenger: loadPhotos album ${albumId}, offset ${offset}, получено ${pageItems.length} из ${total}`)
                if (!pageItems.length) {
                    break
                }

                offset += pageItems.length
            }

            photos.push(...items)
            await photoCache.setPhotos(albumId, items)
        } catch (error) {
            Logger.error(`Failed to load photos for album ${albumId}:`, error)
        }
    }

    setPhotos(photos)
    Logger.info('messenger: update cache photos', photos)
}

/** Синхронная часть показа: поиск по тексту и применение через редьюсер поколений */
function applyStickersSearch(text: string, generation: number): boolean {
    if (getConvoComposerEditing()) {
        // Режим редактирования сообщения: подсказки не показываем вообще
        dispatchStickerPopup({type: 'show', generation, stickers: []})
        return false
    }

    // «Пусто» - тот же критерий, что у модели: одни пробелы считаются пустым полем
    const empty = text.trim() === ''
    stickersStore.draftEmpty = empty
    if (empty || !composerInputInput.value) {
        // Без ввода не показываем ничего: ни совпадений, ни suggested, ни остатков
        dispatchStickerPopup({type: 'show', generation, stickers: []})
        return false
    }

    const textLower = text.toLocaleLowerCase()
    Logger.info(`messenger words`, getWords(textLower))
    const found = smartStickerSearch(stickersStore.photos, textLower, STICKERS_POPUP_LIMIT);
    dispatchStickerPopup({type: 'show', generation, stickers: found})

    // предотвращаем появление стикеров после отправки сообщения
    if (getComposerText(composerInputInput.value) !== text) {
        dispatchStickerPopup({type: 'show', generation, stickers: []})
    }

    Logger.info(`messenger find stickers`, stickersStore.stickers)
    return stickersStore.stickers.length + stickersStore.suggested.length > 0
}

async function showStickers(text: string, generation = stickersStore.stickersGeneration): Promise<boolean> {
    await initPhotoStickers()
    if (photoStickersInitState.value === false) {
        return false
    }

    return applyStickersSearch(text, generation)
}

/** Синхронный показ для Ctrl+Space: если каталог ещё не загружен, показывать нечего */
function showStickersNow(): boolean {
    if (photoStickersInitState.value !== true) {
        return false
    }

    const text = composerInputInput.value ? getComposerText(composerInputInput.value) : ''
    return applyStickersSearch(text, stickersStore.stickersGeneration)
}