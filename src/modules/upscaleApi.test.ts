import {afterEach, describe, expect, it, vi} from 'vitest'
import {
    blobToDataUrl,
    computeContentNeed,
    computeEffectiveNeed,
    isLargeEnoughForSize,
    normalizeUpscaleAddress,
    normalizeUpscaleMode,
    normalizeUpscaleResolution,
    requestUpscale,
    UPSCALE_TIMEOUT_MS,
    UPSCALE_URL,
    UpscaleTimeoutError,
    UpscaleTransport,
    UpscaleTransportDetails,
} from './upscaleApi'
import {isAbortError} from './messenger/autocomplete/errors'

function fakeTransport(
    respond: (details: UpscaleTransportDetails) => void,
    captured: {details?: UpscaleTransportDetails; aborted?: boolean} = {},
): UpscaleTransport {
    return (details) => {
        captured.details = details
        queueMicrotask(() => respond(details))
        return {
            abort: () => {
                captured.aborted = true
            },
        }
    }
}

function okResponse(image = 'data:image/jpeg;base64,AAA'): string {
    return JSON.stringify({image, width: 640, height: 480})
}

describe('requestUpscale', () => {
    it('успех: POST JSON на loopback, дефолтный таймаут 60 с', async () => {
        const captured: {details?: UpscaleTransportDetails} = {}
        const transport = fakeTransport((d) => d.onload({status: 200, responseText: okResponse()}), captured)

        await expect(requestUpscale('data:image/png;base64,ORIG', {transport}))
            .resolves.toEqual({image: 'data:image/jpeg;base64,AAA', width: 640, height: 480})

        expect(captured.details?.method).toBe('POST')
        expect(captured.details?.url).toBe(UPSCALE_URL)
        expect(captured.details?.timeout).toBe(UPSCALE_TIMEOUT_MS)
        expect(JSON.parse(captured.details?.data ?? '{}')).toEqual({image: 'data:image/png;base64,ORIG'})
    })

    it('maxWidth/maxHeight уходят в тело только когда заданы', async () => {
        const captured: {details?: UpscaleTransportDetails} = {}
        const transport = fakeTransport((d) => d.onload({status: 200, responseText: okResponse()}), captured)

        await requestUpscale('data:image/png;base64,ORIG', {transport, maxWidth: 768, maxHeight: 768, timeoutMs: 10000})

        expect(captured.details?.timeout).toBe(10000)
        expect(JSON.parse(captured.details?.data ?? '{}')).toEqual({
            image: 'data:image/png;base64,ORIG',
            maxWidth: 768,
            maxHeight: 768,
        })
    })

    it('HTTP-ошибка с {error} отклоняется с кодом и текстом бэкенда', async () => {
        const transport = fakeTransport((d) => d.onload({status: 503, responseText: JSON.stringify({error: 'backend busy'})}))
        await expect(requestUpscale('data:image/png;base64,X', {transport})).rejects.toThrow(/503.*backend busy/)
    })

    it('поле error при HTTP 200 отклоняется', async () => {
        const transport = fakeTransport((d) => d.onload({status: 200, responseText: JSON.stringify({error: 'nope'})}))
        await expect(requestUpscale('data:image/png;base64,X', {transport})).rejects.toThrow(/nope/)
    })

    it('битый JSON и отсутствие картинки отклоняются', async () => {
        const badJson = fakeTransport((d) => d.onload({status: 200, responseText: 'not json'}))
        await expect(requestUpscale('data:image/png;base64,X', {transport: badJson})).rejects.toThrow(/invalid JSON/)

        const noImage = fakeTransport((d) => d.onload({status: 200, responseText: JSON.stringify({width: 1})}))
        await expect(requestUpscale('data:image/png;base64,X', {transport: noImage})).rejects.toThrow(/no image/)

        const notData = fakeTransport((d) => d.onload({status: 200, responseText: JSON.stringify({image: 'http://x/y.jpg'})}))
        await expect(requestUpscale('data:image/png;base64,X', {transport: notData})).rejects.toThrow(/no image/)
    })

    it('onerror отклоняется обычной ошибкой, ontimeout - UpscaleTimeoutError не AbortError', async () => {
        const netFail = fakeTransport((d) => d.onerror({status: 0, responseText: ''}))
        await expect(requestUpscale('data:image/png;base64,X', {transport: netFail})).rejects.toThrow(/request failed/)

        const slow = fakeTransport((d) => d.ontimeout({status: 0, responseText: ''}))
        const timeoutError = await requestUpscale('data:image/png;base64,X', {transport: slow}).catch((e) => e)
        expect(timeoutError).toBeInstanceOf(UpscaleTimeoutError)
        expect(isAbortError(timeoutError)).toBe(false)
    })

    it('уже отменённый сигнал отклоняется AbortError без вызова транспорта', async () => {
        const transport = vi.fn<UpscaleTransport>(() => ({abort: () => {}}))
        const controller = new AbortController()
        controller.abort()

        await expect(requestUpscale('data:image/png;base64,X', {transport, signal: controller.signal}))
            .rejects.toMatchObject({name: 'AbortError'})
        expect(transport).not.toHaveBeenCalled()
    })

    it('отмена во время запроса вызывает handle.abort и отклоняется AbortError; поздний ответ игнорируется', async () => {
        const captured: {details?: UpscaleTransportDetails; aborted?: boolean} = {}
        let savedDetails: UpscaleTransportDetails | undefined
        const transport: UpscaleTransport = (details) => {
            savedDetails = details
            return {
                abort: () => {
                    captured.aborted = true
                },
            }
        }
        const controller = new AbortController()
        const promise = requestUpscale('data:image/png;base64,X', {transport, signal: controller.signal})
        const expectation = expect(promise).rejects.toMatchObject({name: 'AbortError'})

        controller.abort()
        savedDetails?.onload({status: 200, responseText: okResponse()})

        await expectation
        expect(captured.aborted).toBe(true)
    })

    it('двойной сеттл транспорта: побеждает первый ответ', async () => {
        const transport = fakeTransport((d) => {
            d.onload({status: 200, responseText: okResponse('data:image/jpeg;base64,FIRST')})
            d.onload({status: 200, responseText: okResponse('data:image/jpeg;base64,SECOND')})
            d.onerror({status: 0, responseText: ''})
        })
        await expect(requestUpscale('data:image/png;base64,X', {transport}))
            .resolves.toMatchObject({image: 'data:image/jpeg;base64,FIRST'})
    })

    it('кастомный url из настройки доходит до транспорта', async () => {
        const captured: {details?: UpscaleTransportDetails} = {}
        const transport = fakeTransport((d) => d.onload({status: 200, responseText: okResponse()}), captured)

        await requestUpscale('data:image/png;base64,ORIG', {transport, url: 'http://127.0.0.1:9999/upscale'})

        expect(captured.details?.url).toBe('http://127.0.0.1:9999/upscale')
    })

    it('без GM_xmlhttpRequest отклоняется (нет транспорта)', async () => {
        await expect(requestUpscale('data:image/png;base64,X')).rejects.toThrow(/GM_xmlhttpRequest unavailable/)
    })
})

describe('blobToDataUrl', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    class FakeReader {
        result: string | null = null
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        onabort: (() => void) | null = null
        error: Error | null = null
        aborted = false

        readAsDataURL(_blob: Blob): void {
            this.result = 'data:image/png;base64,FAKE'
            queueMicrotask(() => this.onload?.())
        }

        abort(): void {
            this.aborted = true
            queueMicrotask(() => this.onabort?.())
        }
    }

    it('читает blob в data URL, abort отклоняется AbortError', async () => {
        vi.stubGlobal('FileReader', FakeReader)
        await expect(blobToDataUrl(new Blob(['x']))).resolves.toBe('data:image/png;base64,FAKE')

        const controller = new AbortController()
        const promise = blobToDataUrl(new Blob(['x']), controller.signal)
        const expectation = expect(promise).rejects.toMatchObject({name: 'AbortError'})
        controller.abort()
        await expectation
    })

    it('уже отменённый сигнал не читает', async () => {
        vi.stubGlobal('FileReader', FakeReader)
        const controller = new AbortController()
        controller.abort()
        await expect(blobToDataUrl(new Blob(['x']), controller.signal)).rejects.toMatchObject({name: 'AbortError'})
    })
})

describe('isLargeEnoughForSize', () => {
    it('достаточно, если требуемое достигнуто по любой стороне', () => {
        expect(isLargeEnoughForSize(1280, 200, 1000, 800)).toBe(true)
        expect(isLargeEnoughForSize(200, 1280, 1000, 800)).toBe(true)
        expect(isLargeEnoughForSize(1000, 800, 1000, 800)).toBe(true)
    })

    it('недостаточно, если меньше требуемого с обеих сторон или размеры нулевые', () => {
        expect(isLargeEnoughForSize(999, 799, 1000, 800)).toBe(false)
        expect(isLargeEnoughForSize(0, 0, 1000, 800)).toBe(false)
        expect(isLargeEnoughForSize(0, 900, 1000, 800)).toBe(true)
    })

    it('невалидный need - не достаточно', () => {
        expect(isLargeEnoughForSize(4000, 4000, 0, 800)).toBe(false)
        expect(isLargeEnoughForSize(4000, 4000, 1000, 0)).toBe(false)
        expect(isLargeEnoughForSize(4000, 4000, 0, 0)).toBe(false)
    })
})

describe('normalizeUpscaleAddress', () => {
    it('пусто, пробелы и не-строки - дефолт', () => {
        expect(normalizeUpscaleAddress('')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('   ')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress(undefined)).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress(null)).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress(true)).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress(48123)).toBe(UPSCALE_URL)
    })

    it('голый хост:порт и хвостовые слэши получают схему и /upscale без удвоения', () => {
        expect(normalizeUpscaleAddress('127.0.0.1:9999')).toBe('http://127.0.0.1:9999/upscale')
        expect(normalizeUpscaleAddress('http://127.0.0.1:48123/')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('http://127.0.0.1:48123/upscale')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('//127.0.0.1:48123')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('127.0.0.1')).toBe(UPSCALE_URL)
    })

    it('схема форсится в http, путь игнорируется', () => {
        expect(normalizeUpscaleAddress('https://127.0.0.1:48123')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('http://127.0.0.1:9999/anything/else')).toBe('http://127.0.0.1:9999/upscale')
    })

    it('не-loopback и битый ввод - дефолт', () => {
        expect(normalizeUpscaleAddress('http://localhost:48123')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('http://example.com:48123')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('http://')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('://x')).toBe(UPSCALE_URL)
        expect(normalizeUpscaleAddress('127.0.0.1:abc')).toBe(UPSCALE_URL)
    })
})

describe('normalizeUpscaleMode и тело запроса с режимом', () => {
    it('валидные режимы проходят, кейс и пробелы нормализуются', () => {
        expect(normalizeUpscaleMode('vsr')).toBe('vsr')
        expect(normalizeUpscaleMode('VSR')).toBe('vsr')
        expect(normalizeUpscaleMode(' acnet ')).toBe('acnet')
        expect(normalizeUpscaleMode('vsr-deblur')).toBe('vsr-deblur')
        expect(normalizeUpscaleMode('ANIME')).toBe('anime')
        expect(normalizeUpscaleMode(' anime ')).toBe('anime')
        expect(normalizeUpscaleMode('pixelated')).toBe('pixelated')
        expect(normalizeUpscaleMode('')).toBe('')
    })

    it('original и мусор - авто (пустая строка)', () => {
        expect(normalizeUpscaleMode('original')).toBe('')
        expect(normalizeUpscaleMode('ORIGINAL')).toBe('')
        expect(normalizeUpscaleMode('unknown-mode')).toBe('')
        expect(normalizeUpscaleMode(true)).toBe('')
        expect(normalizeUpscaleMode(123)).toBe('')
        expect(normalizeUpscaleMode(null)).toBe('')
        expect(normalizeUpscaleMode(undefined)).toBe('')
    })

    it('выбранный режим пишется в тело запроса', async () => {
        const captured: {details?: UpscaleTransportDetails} = {}
        const transport = fakeTransport((d) => d.onload({status: 200, responseText: okResponse()}), captured)

        await requestUpscale('data:image/png;base64,ORIG', {transport, upscaler: 'ACNet'})
        expect(JSON.parse(captured.details!.data as string).upscaler).toBe('acnet')
    })

    it('авто и мусорное значение поле upscaler не пишут', async () => {
        for (const upscaler of ['', 'original', 'bogus', true, undefined] as unknown[]) {
            const captured: {details?: UpscaleTransportDetails} = {}
            const transport = fakeTransport((d) => d.onload({status: 200, responseText: okResponse()}), captured)
            await requestUpscale('data:image/png;base64,ORIG', {transport, upscaler})
            expect(JSON.parse(captured.details!.data as string)).not.toHaveProperty('upscaler')
        }
    })
})

describe('normalizeUpscaleResolution и computeEffectiveNeed', () => {
    it('пресеты проходят после trim/lower, прочее - авто', () => {
        expect(normalizeUpscaleResolution('2k')).toBe('2k')
        expect(normalizeUpscaleResolution(' 4K ')).toBe('4k')
        expect(normalizeUpscaleResolution('')).toBe('')
        expect(normalizeUpscaleResolution('1080p')).toBe('')
        expect(normalizeUpscaleResolution(true)).toBe('')
        expect(normalizeUpscaleResolution(undefined)).toBe('')
    })

    it('авто: effective равен display-need при любом значении', () => {
        expect(computeEffectiveNeed(1280, 1391, '')).toEqual({w: 1280, h: 1391})
        expect(computeEffectiveNeed(1280, 1391, 'bogus')).toEqual({w: 1280, h: 1391})
        expect(computeEffectiveNeed(0, 0, '')).toEqual({w: 0, h: 0})
    })

    it('пресет: effective равен боксу независимо от need (меньше и больше бокса)', () => {
        expect(computeEffectiveNeed(1280, 1391, '4k')).toEqual({w: 3840, h: 2160})
        expect(computeEffectiveNeed(4000, 3000, '4k')).toEqual({w: 3840, h: 2160})
        expect(computeEffectiveNeed(4000, 3000, '2k')).toEqual({w: 2560, h: 1440})
        expect(computeEffectiveNeed(0, 0, '2K')).toEqual({w: 2560, h: 1440})
    })
})

describe('computeContentNeed', () => {
    it('contain: контент ограничен высотой рамки, need - от контента, не от рамки', () => {
        // рамка 560x500, картинка 460x500, DPR 1.34: масштаб 1 - контент 460x500
        expect(computeContentNeed(560, 500, 460, 500, 'contain', 1.34)).toEqual({needW: 617, needH: 670, valid: true})
    })

    it('contain: контент ограничен шириной рамки', () => {
        expect(computeContentNeed(800, 400, 400, 400, 'contain', 1)).toEqual({needW: 400, needH: 400, valid: true})
    })

    it('contain: рамка больше картинки - контент масштабируется до рамки', () => {
        expect(computeContentNeed(800, 800, 400, 200, 'contain', 2)).toEqual({needW: 1600, needH: 800, valid: true})
    })

    it('cover и fill: видимая область - рамка', () => {
        expect(computeContentNeed(560, 500, 460, 500, 'cover', 2)).toEqual({needW: 1120, needH: 1000, valid: true})
        expect(computeContentNeed(560, 500, 460, 500, 'fill', 2)).toEqual({needW: 1120, needH: 1000, valid: true})
        expect(computeContentNeed(560, 500, 460, 500, 'normal', 2)).toEqual({needW: 1120, needH: 1000, valid: true})
    })

    it('none: натуральный размер, обрезанный рамкой по каждой стороне', () => {
        expect(computeContentNeed(800, 600, 1000, 300, 'none', 1)).toEqual({needW: 800, needH: 300, valid: true})
        expect(computeContentNeed(800, 600, 100, 300, 'none', 3)).toEqual({needW: 300, needH: 900, valid: true})
    })

    it('невалидные размеры и DPR - невалидный need', () => {
        const invalid = {needW: 0, needH: 0, valid: false}
        expect(computeContentNeed(0, 500, 460, 500, 'contain', 1)).toEqual(invalid)
        expect(computeContentNeed(560, 0, 460, 500, 'contain', 1)).toEqual(invalid)
        expect(computeContentNeed(560, 500, 0, 500, 'contain', 1)).toEqual(invalid)
        expect(computeContentNeed(560, 500, 460, 500, 'contain', 0)).toEqual(invalid)
        expect(computeContentNeed(Number.NaN, 500, 460, 500, 'contain', 1)).toEqual(invalid)
    })
})
