<template>
  <teleport to="body">
    <div v-if="visible" class="v-photo-stickers-gallery-overlay" @mousedown.self="emit('close')">
      <div
        class="v-photo-stickers-gallery"
        :style="{'--v-gallery-hover-scale': String(HOVER_SCALE)}"
        @keydown.escape="emit('close')"
      >
        <div class="v-photo-stickers-gallery__header">
          <input
            ref="searchInputEl"
            class="v-photo-stickers-gallery__search"
            type="text"
            placeholder="Поиск стикеров..."
            :value="searchQuery"
            @input="searchQuery = ($event.target as HTMLInputElement).value"
            @keydown.escape="emit('close')"
            @keydown.stop
          />
          <span class="v-photo-stickers-gallery__count">{{ filteredStickers.length }}{{ hasMore ? '+' : '' }}</span>
          <span
            v-if="slots.status"
            class="v-photo-stickers-gallery__status"
            role="status"
            aria-live="polite"
          >Подбираю…</span>
          <span
            v-if="slots.note"
            class="v-photo-stickers-gallery__status"
            role="status"
            aria-live="polite"
          >{{ slots.note }}</span>
        </div>
        <div v-if="showEmojiPanel" class="v-photo-stickers-gallery__emoji-panel">
          <button
            v-for="emoji in topEmoji"
            :key="emoji"
            type="button"
            class="v-photo-stickers-gallery__emoji"
            :class="{'v-photo-stickers-gallery__emoji--active': searchQuery === emoji}"
            :aria-pressed="searchQuery === emoji"
            :title="`Показать все фото со смайлом ${emoji}`"
            @mousedown.prevent
            @click="selectEmoji(emoji)"
          >{{ emoji }}</button>
        </div>
        <div ref="gridEl" class="v-photo-stickers-gallery__grid">
          <div
            v-for="n in slots.skeletons"
            :key="`skeleton-${n}`"
            class="v-photo-stickers-gallery__skeleton"
            aria-hidden="true"
          />
          <a
            v-for="sticker in filteredStickers"
            :key="sticker.photo.id"
            class="v-photo-stickers-gallery__item"
            :href="getPhotoStickerHref(sticker)"
            @click.prevent.stop="onSend(sticker)"
            @mouseenter="onItemMouseEnter"
            @mousemove="onItemMouseMove"
            @mouseleave="onItemMouseLeave"
          >
            <div class="v-photo-stickers-gallery__img-wrap">
              <img
                class="v-photo-stickers-gallery__img"
                :src="getPhotoStickerUrl(sticker)"
                :alt="sticker.photo.text"
                loading="lazy"
                @dragstart.prevent
              />
            </div>
            <div class="v-photo-stickers-gallery__label">{{ sticker.suggestions[0] }}</div>
            <span
              v-if="suggestedIds.has(sticker.photo.id)"
              class="v-photo-stickers-gallery__ai"
              aria-hidden="true"
            >AI</span>
          </a>
          <div v-if="slots.empty" class="v-photo-stickers-gallery__empty">
            Нет стикеров
          </div>
        </div>
      </div>
    </div>
  </teleport>
</template>
<script lang="ts" setup>
import {computed, nextTick, ref, useTemplateRef, watch} from "vue";
import {useInfiniteScroll} from "@vueuse/core";
import {clamp} from "es-toolkit";
import {PhotoSticker} from "./types";
import {smartStickerSearch} from "../../classes/AdvancedStickerFilter";
import {getPhotoStickerHref, getPhotoStickerUrl} from "./photoStickerUtils";
import {getTopStickerEmoji} from "./photoStickerEmoji";
import {gallerySlots, type GalleryHistoryState} from "./autocomplete/gallerySuggestions";
import {uniqBy} from "es-toolkit";

/** Сколько стикеров добавляется за одну подгрузку при скролле */
const PAGE_SIZE = 60;

/** Сколько смайлов показываем в панели быстрой фильтрации. */
const EMOJI_PANEL_LIMIT = 30;

/**
 * Масштаб карточки на hover: тултип клэмпится по границам сетки с учётом
 * финального визуального размера. Значение отдаётся в CSS-переменную и
 * используется в scss, чтобы масштаб и клэмп не разъезжались.
 */
const HOVER_SCALE = 1.04;

/**
 * Усиление чувствительности зума у краёв: чем ближе курсор к краю карточки,
 * тем сильнее origin смещается к нему.
 */
const EDGE_GAIN = 0.6;

/**
 * Отступ пикселей по каждой стороне блока фото: наведение на самый край
 * неудобно, поэтому внешнее кольцо origin не двигает - зум там и так у края.
 */
const EDGE_INSET = 6;

const props = defineProps<{
  visible: boolean;
  photos: PhotoSticker[];
  suggested: PhotoSticker[];
  suggestedLoading?: boolean;
  /** Подбор по истории включён настройкой */
  suggestedEnabled?: boolean;
  /** Исход последнего подбора */
  suggestedOutcome?: GalleryHistoryState['outcome'];
}>();

const emit = defineEmits<{
  (e: "sendSticker", sticker: PhotoSticker): void;
  (e: "close"): void;
}>();

const searchQuery = ref("");
const visibleLimit = ref(PAGE_SIZE);
const searchInputEl = useTemplateRef("searchInputEl");
const gridEl = useTemplateRef("gridEl");

// Ранжирование всегда полное, лениво только отрисовываем: иначе на тысячах
// стикеров создаётся столько же узлов DOM и запросов за картинками
const filteredStickers = computed(() => {
  const query = searchQuery.value.trim();

  if (!query) {
    // Предложенные нейросетью - первыми, без дублей с обычной выдачей
    return uniqBy([...props.suggested, ...props.photos.toReversed()], sticker => sticker.photo.id)
      .slice(0, visibleLimit.value);
  }

  return smartStickerSearch(props.photos, query, visibleLimit.value);
});

// Выдача обрезана ровно по лимиту — значит, дальше может быть ещё
const hasMore = computed(() => filteredStickers.value.length >= visibleLimit.value);

/** Что показать: скелетоны/статус/пусто/заметку - решает чистая gallerySlots */
const slots = computed(() => gallerySlots({
  suggestedLoading: Boolean(props.suggestedLoading),
  searchQuery: searchQuery.value,
  suggestedCount: props.suggested.length,
  resultCount: filteredStickers.value.length,
  suggestedEnabled: props.suggestedEnabled,
  suggestedOutcome: props.suggestedOutcome,
}));

/** Id стикеров, подобранных нейросетью: на них рисуем значок AI */
const suggestedIds = computed(() => new Set(props.suggested.map(item => item.photo.id)));

/** Смайлы из подсказок всех стикеров - по частоте в уникальных стикерах. */
const topEmoji = computed(() => getTopStickerEmoji(props.photos, EMOJI_PANEL_LIMIT));

const showEmojiPanel = computed(() => topEmoji.value.length > 0);

/**
 * Клик по смайлу заменяет запрос поиску: эмодзи-путь отдаёт все фото со смайлом
 * в подсказках. Повторный клик по активному чипу снимает фильтр - у кнопки с
 * aria-pressed состояние должно меняться нажатием.
 */
function selectEmoji(emoji: string) {
  searchQuery.value = searchQuery.value === emoji ? '' : emoji;
  searchInputEl.value?.focus();
}

useInfiniteScroll(gridEl, showMore, {
  distance: 200,
  canLoadMore: () => hasMore.value
});

watch(searchQuery, () => {
  visibleLimit.value = PAGE_SIZE;
  gridEl.value?.scrollTo({top: 0});
});

watch(() => props.visible, async (v) => {
  if (v) {
    searchQuery.value = "";
    visibleLimit.value = PAGE_SIZE;
    await nextTick();
    searchInputEl.value?.focus();
  }
});

function showMore() {
  visibleLimit.value += PAGE_SIZE;
}

function onSend(sticker: PhotoSticker) {
  emit("sendSticker", sticker);
  emit("close");
}

/**
 * При наведении текст уходит из карточки в тултип: фото перестаёт жаться
 * длинной подписью и занимает всю карточку, а сам текст всплывает сбоку -
 * в сторону, где в модалке больше свободного места.
 */
function onItemMouseEnter(e: MouseEvent) {
  const item = e.currentTarget as HTMLElement;
  const label = item.querySelector<HTMLElement>('.v-photo-stickers-gallery__label');
  if (!label) {
    return;
  }

  label.classList.add('v-photo-stickers-gallery__label--tooltip');

  const itemRect = item.getBoundingClientRect();
  const modalRect = gridEl.value?.closest('.v-photo-stickers-gallery')?.getBoundingClientRect() ?? document.body.getBoundingClientRect();
  const spaceRight = modalRect.right - itemRect.right;
  const spaceLeft = itemRect.left - modalRect.left;

  label.style.left = '';
  label.style.right = '';

  if (spaceRight >= spaceLeft) {
    label.style.left = 'calc(100% + 6px)';
  } else {
    label.style.right = 'calc(100% + 6px)';
  }

  // по вертикали центрируем относительно карточки, но не выпускаем за видимую
  // область сетки: сетка со своим скроллом обрезала бы тултип у крайних рядов.
  // По горизонтали она клиппит так же (overflow-y: auto вычисляет overflow-x в
  // auto), поэтому тултип держим в видимой области и там: на момент входа
  // карточка ещё не масштабирована, rect'ы в layout-координатах, а границы
  // сетки делим на HOVER_SCALE - финальный визуальный масштаб карточки
  const gridRect = gridEl.value?.getBoundingClientRect();
  const labelHeight = label.offsetHeight;
  const labelWidth = label.offsetWidth;
  const labelLeft = label.getBoundingClientRect().left;
  let top = (itemRect.height - labelHeight) / 2;
  let left = labelLeft;

  if (gridRect) {
    const margin = 4;
    const minTop = gridRect.top + margin - itemRect.top;
    const maxTop = gridRect.bottom - margin - labelHeight - itemRect.top;
    top = Math.min(Math.max(top, minTop), Math.max(maxTop, minTop));

    const centerX = itemRect.left + itemRect.width / 2;
    const toLayout = (visual: number) => centerX + (visual - centerX) / HOVER_SCALE;
    const minLeft = toLayout(gridRect.left + margin);
    const maxLeft = toLayout(gridRect.right - margin) - labelWidth;
    const clampedLeft = clamp(left, minLeft, Math.max(maxLeft, minLeft));

    if (clampedLeft !== left) {
      label.style.left = '';
      label.style.right = '';
      label.style.left = `${clampedLeft - itemRect.left}px`;
    }
  }

  label.style.top = `${top}px`;
}

function onItemMouseLeave(e: MouseEvent) {
  const label = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('.v-photo-stickers-gallery__label');
  if (!label) {
    return;
  }

  label.classList.remove('v-photo-stickers-gallery__label--tooltip');
  label.style.left = '';
  label.style.right = '';
  label.style.top = '';
}

/**
 * t в [0, 1] - позиция курсора; возвращает усиленную позицию origin в [0, 1].
 * Кривая монотонна: 0.5 остаётся центром, у краёв наклон растёт.
 */
function edgeWeight(t: number): number {
  const d = t - 0.5;
  const gain = 1 + EDGE_GAIN * Math.abs(d) * 2;
  return clamp(0.5 + d * gain, 0, 1);
}

/**
 * Зумfollow'ит курсор: точка фото под мышью остаётся под мышью, поэтому
 * показывается именно та часть фото, где находится курсор - в процентах
 * его позиции внутри блока фото.
 *
 * У краёв чувствительность усилена: чем ближе курсор к краю карточки, тем
 * сильнее origin смещается к нему, и у самого края прилипает к 0% или 100%
 * раньше курсора - углы фото не требуют парковать мышь ровно в углу.
 */
function onItemMouseMove(e: MouseEvent) {
  const item = e.currentTarget as HTMLElement;
  const img = item.querySelector<HTMLImageElement>('.v-photo-stickers-gallery__img');
  const wrap = img?.parentElement;
  if (!img || !wrap) {
    return;
  }

  // rect берём у обёртки: сама картинка в зуме трансформирована и её rect увеличен
  const rect = wrap.getBoundingClientRect();
  const innerWidth = Math.max(rect.width - EDGE_INSET * 2, 1);
  const innerHeight = Math.max(rect.height - EDGE_INSET * 2, 1);
  const x = edgeWeight(clamp((e.clientX - rect.left - EDGE_INSET) / innerWidth, 0, 1)) * 100;
  const y = edgeWeight(clamp((e.clientY - rect.top - EDGE_INSET) / innerHeight, 0, 1)) * 100;
  img.style.transformOrigin = `${x}% ${y}%`;
}
</script>
<style lang="scss">
.v-photo-stickers-gallery-overlay {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.4);
}

.v-photo-stickers-gallery {
  width: min(680px, 92vw);
  max-height: min(75vh, 600px);
  background: #232323;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5);

  &__header {
    display: flex;
    align-items: center;
    padding: 12px 16px;
    gap: 10px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    flex-shrink: 0;
  }

  &__search {
    flex: 1;
    background: rgba(255, 255, 255, 0.08);
    border: none;
    border-radius: 8px;
    padding: 8px 12px;
    color: #fff;
    font-size: 14px;
    outline: none;

    &::placeholder {
      color: rgba(255, 255, 255, 0.4);
    }
  }

  &__count {
    color: rgba(255, 255, 255, 0.4);
    font-size: 13px;
    white-space: nowrap;
  }

  &__emoji-panel {
    display: flex;
    gap: 2px;
    padding: 8px 12px 0;
    overflow-x: auto;
    flex-shrink: 0;
    color-scheme: dark;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.2) transparent;

    &::-webkit-scrollbar {
      height: 6px;
    }

    &::-webkit-scrollbar-track {
      background: transparent;
    }

    &::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.2);
      border-radius: 3px;
    }
  }

  &__emoji {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 32px;
    height: 32px;
    padding: 0 4px;
    border: none;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.08);
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    transition: background 0.15s ease;

    &:hover {
      background: rgba(255, 255, 255, 0.16);
    }

    &--active {
      background: rgba(255, 255, 255, 0.24);
    }
  }

  &__grid {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 12px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    grid-auto-rows: 130px;
    gap: 10px;
    align-content: start;
    color-scheme: dark;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.2) transparent;

    &::-webkit-scrollbar {
      width: 6px;
    }

    &::-webkit-scrollbar-track {
      background: transparent;
    }

    &::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.2);
      border-radius: 3px;

      &:hover {
        background: rgba(255, 255, 255, 0.35);
      }
    }
  }

  &__item {
    position: relative;
    border-radius: 8px;
    overflow: hidden;
    cursor: pointer;
    transition: transform 0.15s ease;
    background: rgba(255, 255, 255, 0.04);
    display: flex;
    flex-direction: column;
    height: 100%;

    &:hover {
      transform: scale(var(--v-gallery-hover-scale, 1.04));
      // тултип должен выйти за пределы карточки: без клиппинга и поверх соседних карточек
      overflow: visible;
      z-index: 5;
    }
  }

  // значок у стикеров, подобранных нейросетью
  &__ai {
    position: absolute;
    top: 4px;
    left: 4px;
    z-index: 2;
    padding: 1px 4px;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.65);
    color: #fff;
    font-size: 10px;
    line-height: 1.4;
    font-weight: 600;
    letter-spacing: 0.3px;
    pointer-events: none;
  }

  &__img-wrap {
    flex: 1;
    min-height: 0;
    // зум увеличенной картинки обрезается здесь, а не на карточке:
    // на карточке overflow снят, чтобы тултип текста выходил наружу
    overflow: hidden;
    border-radius: 8px 8px 0 0;
  }

  &__img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    transition: transform 0.2s ease;
  }

  // зум вокруг точки под курсором: transform-origin задаёт onItemMouseMove
  &__item:hover &__img {
    transform: scale(2);
  }
  &__label {
    padding: 6px 8px;
    color: rgba(255, 255, 255, 0.85);
    font-size: 12px;
    line-height: 1.35;
    word-break: break-word;
    text-align: left;

    // при наведении текст покидает карточку и всплывает сбоку от фото
    &--tooltip {
      position: absolute;
      z-index: 10;
      width: max-content;
      max-width: 240px;
      padding: 6px 10px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.92);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
      color: #fff;
      // тултип висит поверх соседних карточек и не должен перехватывать наведение
      pointer-events: none;
    }
  }

  &__empty {
    grid-column: 1 / -1;
    text-align: center;
    color: rgba(255, 255, 255, 0.4);
    padding: 40px 0;
    font-size: 14px;
  }

  &__status {
    color: rgba(255, 255, 255, 0.5);
    font-size: 13px;
    white-space: nowrap;
  }

  &__skeleton {
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.06);
    animation: v-photo-stickers-pulse 1.4s ease-in-out infinite;
  }
}

@keyframes v-photo-stickers-pulse {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .v-photo-stickers-gallery__skeleton {
    animation: none;
  }
}
</style>
