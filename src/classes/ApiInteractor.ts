import {Logger} from "./Logger";

export class APIInteractor {
    static async callApiRaw(endpoint: string, data: BodyInit, signal?: AbortSignal) {
        if (signal?.aborted) {
            throw abortError();
        }

        // data может содержать access_token в FormData - сам data в лог не пишем
        Logger.log('Call API Raw', endpoint)
        const response = await fetch(endpoint, {
            method: 'POST',
            body: data,
            credentials: "same-origin",
            signal,
        })
        let result
        try {
            result = await response.json()
        } catch (error) {
            Logger.error('APIInteractor: ответ API не JSON', response.status, error)
            return {error: {error_code: -1, error_msg: `invalid API response (HTTP ${response.status})`}}
        }
        Logger.log('Call API Raw result', result)
        if (result.error?.error_code === 6) {
            await abortableSleep(3000, signal)
            if (signal?.aborted) {
                throw abortError()
            }
            return APIInteractor.callApiRaw(endpoint, data, signal)
        }

        return result
    }

    static async callApi(cParams: ICallApiParams) {
        // по возможности используем ВКшный request, который умеет спрашивать капчу и обрабатывать таймаут.
        // Сравнивать с undefined нужно через typeof: обращение к необъявленному глобалу бросило бы
        // ReferenceError до фолбэка, ради которого ветка и написана
        if (typeof MECommonContext !== 'undefined') {
            const context = await MECommonContext
            const request = context.browserEnv.api.request(cParams.method, cParams.data)
            const signal = cParams.signal
            const onAbort = () => {
                try {
                    // abord - так называется метод отмены в самом VK API
                    request.abord()
                } catch {
                    // запрос мог уже завершиться
                }
            }

            if (signal) {
                if (signal.aborted) {
                    onAbort()
                } else {
                    signal.addEventListener('abort', onAbort, {once: true})
                }
            }

            try {
                return {response: await request.response}
            } finally {
                signal?.removeEventListener('abort', onAbort)
            }
        }

        // Пример доступа к window страницы
        const pageWindow = unsafeWindow;
        const endpoint = `https://api.vk.com/method/${cParams.method}?v=5.251&client_id=6287487`
        const token = getWebToken(pageWindow)
        if (!token) {
            Logger.error('APIInteractor: не найден токен VK в localStorage')
            // форма ответа как у VK-ошибки авторизации: вызывающие проверяют наличие response
            return {error: {error_code: 5, error_msg: 'user authorization failed: no access_token'}}
        }

        const form = new FormData()
        form.set('access_token', token)

        if (cParams.data) {
            const keys = Object.keys(cParams.data)

            for (const key of keys) {
                if (cParams.data[key] === undefined) continue

                form.set(key, cParams.data[key].toString())
            }
        }

        return await APIInteractor.callApiRaw(endpoint, form, cParams.signal)
    }
}

/** Отмена в форме, которую понимают и fetch, и потребители APIInteractor */
function abortError(): DOMException {
    return new DOMException('Aborted', 'AbortError')
}

/** Пауза между попытками, которая прерывается отменой запроса */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(abortError())
            return
        }

        const timer = setTimeout(() => {
            cleanup()
            resolve()
        }, ms)

        const onAbort = () => {
            clearTimeout(timer)
            cleanup()
            reject(abortError())
        }

        const cleanup = () => signal?.removeEventListener('abort', onAbort)

        signal?.addEventListener('abort', onAbort, {once: true})
    })
}

/**
 * Токен веб-сессии VK из localStorage. Может отсутствовать (разлогинен, VK сменил ключ)
 * или быть битым - тогда undefined, а не исключение в середине отправки.
 */
function getWebToken(pageWindow: Window & typeof globalThis): string | undefined {
    try {
        const auth = pageWindow.localStorage.getItem('6287487:web_token:login:auth')
        if (!auth) {
            return undefined
        }

        const parsed = JSON.parse(auth)
        return typeof parsed?.access_token === 'string' ? parsed.access_token : undefined
    } catch (error) {
        Logger.error('APIInteractor: не удалось разобрать токен', error)
        return undefined
    }
}


export interface ICallApiParams {
    method: string;
    data?: {
        [U: string]: string | number;
    };
    /** Отмена запроса: fetch получает signal, VK-запрос отменяется через abord() */
    signal?: AbortSignal;
}
