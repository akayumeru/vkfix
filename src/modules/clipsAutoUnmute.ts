import {useMutationObserver} from "@vueuse/core";
import {throttle} from "es-toolkit";
import {Logger} from "../classes/Logger";
import {GlobalConfig} from "../GlobalConfig";

/** Подпись кнопки, когда звук выключен. У включённого звука подпись другая - "Выключить звук". */
const UNMUTE_LABEL = 'Включить звук';

/** Жмём кнопку только один раз на элемент, иначе перебьём ручное выключение звука. */
const PROCESSED_ATTR = 'data-vkfix-unmuted';

/**
 * В ленте карточки клипов играют прямо в постах, и включать звук там нельзя:
 * VK заглушает им музыку пользователя. Звук включаем, только когда клип открыт на весь экран:
 * - модальное окно в ленте (z=clip-... в адресе), страница клипа (/clip-...) и вкладка Клипы;
 * - в диалогах отдельного адреса нет - плеер открывается поверх переписки.
 */
export function isClipOpenedFullscreen(): boolean {
    const url = new URL(window.location.href);

    if (url.pathname.startsWith('/im') || url.pathname.startsWith('/clip')) {
        return true;
    }

    // z может быть закодирован частично (z=clip-...%3Ffrom%3Dfeed), searchParams раскодирует целиком
    return (url.searchParams.get('z') || '').startsWith('clip-');
}

/**
 * Лента под модальным окном клипа остаётся в DOM - у карточек позади плеера тоже
 * есть кнопки звука. Нажимаем только ту, которую ничего не перекрывает.
 */
export function isTopmost(buttonEl: HTMLButtonElement): boolean {
    const rect = buttonEl.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    if (!rect.width || !rect.height || x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
        return false;
    }

    const top = document.elementFromPoint(x, y);
    return !!top && (top === buttonEl || buttonEl.contains(top) || top.contains(buttonEl));
}

/**
 * VK убрал data-testid у кнопки звука в обновлённом плеере клипов,
 * ищем кнопку по её доступному имени - подписи внутри кнопки или aria-label.
 */
function findUnmuteButtons(): HTMLButtonElement[] {
    return [...document.querySelectorAll<HTMLButtonElement>('button')].filter((buttonEl) => {
        const name = (buttonEl.getAttribute('aria-label') || buttonEl.textContent || '')
            .replace(/\u00a0/g, ' ')
            .trim();
        return name === UNMUTE_LABEL;
    });
}

/** Клипы открываются со звуком, выключенным самим VK - включаем его за пользователя. */
export function initClipsAutoUnmute() {
    if (!GlobalConfig.Config.get('clipsAutoUnmute')) {
        return;
    }

    const unmuteAll = throttle(() => {
        if (!isClipOpenedFullscreen()) {
            return;
        }

        for (const buttonEl of findUnmuteButtons()) {
            if (buttonEl.hasAttribute(PROCESSED_ATTR) || !isTopmost(buttonEl)) {
                continue;
            }

            buttonEl.setAttribute(PROCESSED_ATTR, '');
            buttonEl.click();
            Logger.info('clipsAutoUnmute: включили звук', buttonEl);
        }
    }, 100);

    useMutationObserver(document.body, unmuteAll, {childList: true, subtree: true});
    unmuteAll();
}
