import {afterEach, describe, expect, it, vi} from 'vitest'
import {isClipOpenedFullscreen, isTopmost} from './clipsAutoUnmute'

// ==================== isClipOpenedFullscreen ====================

function stubUrl(href: string) {
    vi.stubGlobal('window', {location: {href}, innerWidth: 1000, innerHeight: 800})
}

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('isClipOpenedFullscreen', () => {
    it('не включает звук у карточек клипов в ленте - иначе VK ставит музыку пользователя на паузу', () => {
        stubUrl('https://vk.ru/feed')
        expect(isClipOpenedFullscreen()).toBe(false)
    })

    it('включает звук в модалке клипа, открытой из ленты (z=clip-...)', () => {
        stubUrl('https://vk.ru/feed?z=clip-66746959_456244743%3Ffrom%3Dfeed%26tracker%3D%257B%2522primaryKey%2522%253A%2522clips_click_top_feed%2522%257D')
        expect(isClipOpenedFullscreen()).toBe(true)
    })

    it('не путает с фото-модалкой (z=photo-...)', () => {
        stubUrl('https://vk.ru/feed?z=photo-38914682_457333963%2F696e900e17d6980a85')
        expect(isClipOpenedFullscreen()).toBe(false)
    })

    it('включает звук на странице клипа и во вкладке Клипы', () => {
        stubUrl('https://vk.ru/clip-66746959_456244743')
        expect(isClipOpenedFullscreen()).toBe(true)

        stubUrl('https://vk.ru/clips')
        expect(isClipOpenedFullscreen()).toBe(true)
    })

    it('в диалогах отдельного адреса у клипа нет - там всегда включаем', () => {
        stubUrl('https://vk.ru/im/convo/2000000593?entrypoint=list_all')
        expect(isClipOpenedFullscreen()).toBe(true)
    })

    it('не срабатывает на других страницах (профиль, сообщество)', () => {
        stubUrl('https://vk.ru/id1')
        expect(isClipOpenedFullscreen()).toBe(false)

        stubUrl('https://vk.ru/public/club')
        expect(isClipOpenedFullscreen()).toBe(false)
    })
})

// ==================== isTopmost ====================

interface ButtonRect {
    left: number
    top: number
    width: number
    height: number
}

function makeButton(rect: ButtonRect, descendants: unknown[] = []) {
    return {
        getBoundingClientRect: () => ({
            ...rect,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height,
        }),
        contains: (node: unknown) => descendants.includes(node),
    } as unknown as HTMLButtonElement
}

function stubDom(elementFromPoint: unknown) {
    vi.stubGlobal('window', {innerWidth: 1000, innerHeight: 800})
    vi.stubGlobal('document', {elementFromPoint: vi.fn(() => elementFromPoint)})
}

describe('isTopmost', () => {
    const onScreen: ButtonRect = {left: 700, top: 600, width: 24, height: 24}

    it('не трогает кнопку карточки в ленте, когда поверх неё модальное окно клипа', () => {
        const modalOverlay = {tag: 'div', contains: () => false}
        const button = makeButton(onScreen)
        stubDom(modalOverlay)

        expect(isTopmost(button)).toBe(false)
    })

    it('нажимает кнопку, когда она ничего не перекрывает', () => {
        const button = makeButton(onScreen)
        stubDom(button)

        expect(isTopmost(button)).toBe(true)
    })

    it('считает видимой кнопку, если под курсором её иконка', () => {
        const icon = {}
        const button = makeButton(onScreen, [icon])
        stubDom(icon)

        expect(isTopmost(button)).toBe(true)
    })

    it('не трогает кнопки за пределами экрана (карточки ленты под окном)', () => {
        const button = makeButton({left: 700, top: -1900, width: 24, height: 24})
        stubDom(null)

        expect(isTopmost(button)).toBe(false)
        expect(document.elementFromPoint).not.toHaveBeenCalled()
    })

    it('не трогает кнопки с нулевым размером', () => {
        const button = makeButton({left: 700, top: 600, width: 0, height: 0})
        stubDom(null)

        expect(isTopmost(button)).toBe(false)
    })
})
