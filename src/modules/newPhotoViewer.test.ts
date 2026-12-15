import {describe, expect, it} from 'vitest'
import {
    AlbumObservationState,
    AlbumRestoreInput,
    applyStageTarget,
    cachedUpscaleSufficient,
    computeCenteredTranslate,
    computeInnerTarget,
    computeStageTarget,
    findInnerPhotoBox,
    findStageElement,
    getPhotoImageUrls,
    imageUrlMatchesAny,
    isWheelScrollablePanel,
    marginVarPx,
    normalizePhotoSizes,
    photoAlbumKey,
    photoKey,
    readStageVarsPx,
    readTranslatePx,
    selectOriginalPhoto,
    shouldCacheViewerUpscale,
    shouldRestorePhotoAlbum,
    shouldStartViewerUpscale,
    stageVarsEqual,
    StageElementLike,
    stripUrlQuery,
    updateAlbumObservation,
    ViewerPhotoRef,
    ViewerUpscaleGateInput,
    WheelScrollablePanelGeometry,
} from './newPhotoViewer'

// ==================== ключи ====================

describe('photoKey / photoAlbumKey', () => {
    it('строит ключи из owner_id, id и album_id', () => {
        const photo: ViewerPhotoRef = {id: 457239017, owner_id: -210164922, album_id: 265}
        expect(photoKey(photo)).toBe('-210164922_457239017')
        expect(photoAlbumKey(photo)).toBe('-210164922:265')
    })

    it('положительный owner_id идёт без знака', () => {
        const photo: ViewerPhotoRef = {id: 42, owner_id: 123, album_id: -15}
        expect(photoKey(photo)).toBe('123_42')
        expect(photoAlbumKey(photo)).toBe('123:-15')
    })
})

// ==================== shouldRestorePhotoAlbum ====================

const postPhoto: ViewerPhotoRef = {id: 100, owner_id: -10, album_id: 7}
const nextAlbumPhoto: ViewerPhotoRef = {id: 101, owner_id: -10, album_id: 7}
const foreignPhoto: ViewerPhotoRef = {id: 999, owner_id: 5, album_id: 3}
const foreignSameAlbumPhoto: ViewerPhotoRef = {id: 998, owner_id: -10, album_id: 7}

function restoreInput(patch: Partial<AlbumRestoreInput> = {}): AlbumRestoreInput {
    return {
        featureEnabled: true,
        isMessenger: false,
        contextType: 'single',
        total: 1,
        isLoading: false,
        photo: postPhoto,
        attachedAlbumKey: photoAlbumKey(postPhoto),
        lastAlbumPhotoKey: photoKey(postPhoto),
        ...patch,
    }
}

describe('shouldRestorePhotoAlbum', () => {
    it('восстанавливает при возврате к последнему фото альбома в одиночном контексте', () => {
        expect(shouldRestorePhotoAlbum(restoreInput())).toBe(true)
    })

    it('восстанавливает, когда чужое фото другого альбома уже сменилось фото из альбома', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({
            photo: nextAlbumPhoto,
            foreignPhotoKey: photoKey(foreignPhoto),
            foreignAlbumKey: photoAlbumKey(foreignPhoto),
        }))).toBe(true)
    })

    it('не восстанавливает на самом чужом фото, даже из того же альбома', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({
            photo: foreignSameAlbumPhoto,
            foreignPhotoKey: photoKey(foreignSameAlbumPhoto),
            foreignAlbumKey: photoAlbumKey(foreignSameAlbumPhoto),
        }))).toBe(false)
    })

    it('не восстанавливает второе чужое из того же альбома, если наблюдавшееся чужое тоже было из него', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({
            photo: nextAlbumPhoto,
            foreignPhotoKey: photoKey(foreignSameAlbumPhoto),
            foreignAlbumKey: photoAlbumKey(foreignSameAlbumPhoto),
        }))).toBe(false)
    })

    it('не восстанавливает чужое фото из другого альбома', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({photo: foreignPhoto}))).toBe(false)
    })

    it('не трогает альбомный контекст (обычное листание)', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({contextType: 'album', total: 40}))).toBe(false)
    })

    it('wall с total === 1 считает одиночным, total === 0 и total > 1 - нет', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({contextType: 'wall', total: 1}))).toBe(true)
        expect(shouldRestorePhotoAlbum(restoreInput({contextType: 'wall', total: 0}))).toBe(false)
        expect(shouldRestorePhotoAlbum(restoreInput({contextType: 'wall', total: 5}))).toBe(false)
    })

    it('не восстанавливает, пока список грузится', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({isLoading: true}))).toBe(false)
    })

    it('не восстанавливает без включённой функции (postEnd-only)', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({featureEnabled: false}))).toBe(false)
    })

    it('не восстанавливает в мессенджере', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({isMessenger: true}))).toBe(false)
    })

    it('не восстанавливает, когда альбом не подключался, фото нет или не доказано наблюдение', () => {
        expect(shouldRestorePhotoAlbum(restoreInput({attachedAlbumKey: undefined}))).toBe(false)
        expect(shouldRestorePhotoAlbum(restoreInput({photo: undefined}))).toBe(false)
        expect(shouldRestorePhotoAlbum(restoreInput({photo: null}))).toBe(false)
        expect(shouldRestorePhotoAlbum(restoreInput({
            lastAlbumPhotoKey: undefined,
            foreignPhotoKey: undefined,
            foreignAlbumKey: undefined,
        }))).toBe(false)
    })
})

// ==================== updateAlbumObservation: последовательности ====================

describe('updateAlbumObservation', () => {
    it('ведёт последовательность листание -> чужое фото -> возврат', () => {
        let obs: AlbumObservationState = {}

        // открыли одиночное фото и подключили альбом
        obs = updateAlbumObservation(obs, {contextType: 'album', photo: postPhoto})
        expect(obs).toEqual({
            attachedAlbumKey: photoAlbumKey(postPhoto),
            lastAlbumPhotoKey: photoKey(postPhoto),
            foreignPhotoKey: undefined,
            foreignAlbumKey: undefined,
        })

        // пролистали в альбоме
        obs = updateAlbumObservation(obs, {contextType: 'album', photo: nextAlbumPhoto})
        expect(obs.lastAlbumPhotoKey).toBe(photoKey(nextAlbumPhoto))
        expect(obs.foreignPhotoKey).toBeUndefined()

        // открыли чужое фото - оно фиксируется как foreign, last не двигается
        obs = updateAlbumObservation(obs, {contextType: 'single', photo: foreignPhoto})
        expect(obs.foreignPhotoKey).toBe(photoKey(foreignPhoto))
        expect(obs.foreignAlbumKey).toBe(photoAlbumKey(foreignPhoto))
        expect(obs.lastAlbumPhotoKey).toBe(photoKey(nextAlbumPhoto))

        // вернулись к тому же фото в одиночном контексте - наблюдение не меняется,
        // решение о restore принимает предикат
        const beforeReturn = obs
        obs = updateAlbumObservation(obs, {contextType: 'single', photo: nextAlbumPhoto})
        expect(obs).toEqual(beforeReturn)
        expect(shouldRestorePhotoAlbum(restoreInput({
            photo: nextAlbumPhoto,
            attachedAlbumKey: obs.attachedAlbumKey,
            lastAlbumPhotoKey: obs.lastAlbumPhotoKey,
            foreignPhotoKey: obs.foreignPhotoKey,
            foreignAlbumKey: obs.foreignAlbumKey,
        }))).toBe(true)
    })

    it('переходное чужое фото при ещё альбомном контексте не двигает lastAlbumPhotoKey', () => {
        let obs: AlbumObservationState = {
            attachedAlbumKey: photoAlbumKey(postPhoto),
            lastAlbumPhotoKey: photoKey(postPhoto),
        }

        obs = updateAlbumObservation(obs, {contextType: 'album', photo: foreignPhoto})
        expect(obs.lastAlbumPhotoKey).toBe(photoKey(postPhoto))
        expect(obs.foreignPhotoKey).toBe(photoKey(foreignPhoto))
        expect(obs.attachedAlbumKey).toBe(photoAlbumKey(postPhoto))
    })

    it('переходное фото из того же альбома при альбомном контексте становится last (принятое окно R4)', () => {
        let obs: AlbumObservationState = {
            attachedAlbumKey: photoAlbumKey(postPhoto),
            lastAlbumPhotoKey: photoKey(postPhoto),
        }

        obs = updateAlbumObservation(obs, {contextType: 'album', photo: foreignSameAlbumPhoto})
        expect(obs.lastAlbumPhotoKey).toBe(photoKey(foreignSameAlbumPhoto))
        expect(obs.foreignPhotoKey).toBeUndefined()
        expect(obs.attachedAlbumKey).toBe(photoAlbumKey(postPhoto))
    })

    it('альбомный контекст без ключа записывает ключ альбома текущего фото', () => {
        const obs = updateAlbumObservation({}, {contextType: 'album', photo: nextAlbumPhoto})
        expect(obs.attachedAlbumKey).toBe(photoAlbumKey(nextAlbumPhoto))
        expect(obs.lastAlbumPhotoKey).toBe(photoKey(nextAlbumPhoto))
    })

    it('без фото и с тем же фото в одиночном контексте наблюдение не меняет', () => {
        const obs: AlbumObservationState = {
            attachedAlbumKey: photoAlbumKey(postPhoto),
            lastAlbumPhotoKey: photoKey(postPhoto),
            foreignPhotoKey: photoKey(foreignPhoto),
            foreignAlbumKey: photoAlbumKey(foreignPhoto),
        }
        expect(updateAlbumObservation(obs, {contextType: 'single', photo: undefined})).toEqual(obs)
        expect(updateAlbumObservation(obs, {contextType: 'single', photo: postPhoto})).toEqual(obs)
    })
})

// ==================== isWheelScrollablePanel ====================

describe('isWheelScrollablePanel', () => {
    const boundary = {boundaryWidth: 1236, boundaryHeight: 1145}

    function panel(patch: Partial<WheelScrollablePanelGeometry>): WheelScrollablePanelGeometry {
        return {overflowY: 'auto', width: 331, height: 916, ...boundary, ...patch}
    }

    it('колонка комментариев уже модалки - панель при auto и при scroll', () => {
        expect(isWheelScrollablePanel(panel({}))).toBe(true)
        expect(isWheelScrollablePanel(panel({overflowY: 'scroll'}))).toBe(true)
    })

    it('полноразмерный скроллер модалки/стейджа - не панель', () => {
        expect(isWheelScrollablePanel(panel({width: 1236, height: 1145}))).toBe(false)
    })

    it('ровно 90% границы по обеим сторонам - не панель, уже хотя бы с одной - панель', () => {
        expect(isWheelScrollablePanel({
            overflowY: 'auto', width: 900, height: 900, boundaryWidth: 1000, boundaryHeight: 1000,
        })).toBe(false)
        expect(isWheelScrollablePanel({
            overflowY: 'auto', width: 899, height: 900, boundaryWidth: 1000, boundaryHeight: 1000,
        })).toBe(true)
        expect(isWheelScrollablePanel({
            overflowY: 'auto', width: 900, height: 899, boundaryWidth: 1000, boundaryHeight: 1000,
        })).toBe(true)
    })

    it('широкая короткая панель - панель, непрокручиваемые overflow - не панель', () => {
        expect(isWheelScrollablePanel(panel({width: 1200, height: 500}))).toBe(true)
        expect(isWheelScrollablePanel(panel({overflowY: 'hidden'}))).toBe(false)
        expect(isWheelScrollablePanel(panel({overflowY: 'visible'}))).toBe(false)
        expect(isWheelScrollablePanel(panel({overflowY: 'clip'}))).toBe(false)
    })

    it('нулевые размеры элемента и границы - не панель', () => {
        expect(isWheelScrollablePanel(panel({width: 0}))).toBe(false)
        expect(isWheelScrollablePanel(panel({height: 0}))).toBe(false)
        expect(isWheelScrollablePanel(panel({boundaryWidth: 0, boundaryHeight: 0}))).toBe(false)
    })

    it('предки стейджа из живого замера (visible/hidden/clip уже модалки) - не панели', () => {
        expect(isWheelScrollablePanel(panel({overflowY: 'visible', width: 710, height: 919}))).toBe(false)
        expect(isWheelScrollablePanel(panel({overflowY: 'hidden', width: 1041, height: 979}))).toBe(false)
        expect(isWheelScrollablePanel(panel({overflowY: 'clip', width: 710, height: 919}))).toBe(false)
    })
})

// ==================== апскейл во вьюере: чистые помощники ====================

describe('normalizePhotoSizes / selectOriginalPhoto', () => {
    it('orig_photo в приоритете, размеры из него', () => {
        const photo = {
            orig_photo: {url: 'https://cdn/orig.jpg', width: 1280, height: 929},
            sizes: [{url: 'https://cdn/s.jpg', width: 72, height: 52}],
        }
        expect(selectOriginalPhoto(photo)).toEqual({url: 'https://cdn/orig.jpg', width: 1280, height: 929})
    })

    it('без orig берёт крупнейший по ширине из массива, Map и record', () => {
        const entries = [
            {url: 'https://cdn/small.jpg', width: 72, height: 52},
            {url: 'https://cdn/big.jpg', width: 1280, height: 929},
            {url: 'https://cdn/mid.jpg', width: 640, height: 464},
        ]
        expect(selectOriginalPhoto({sizes: entries})?.url).toBe('https://cdn/big.jpg')
        expect(selectOriginalPhoto({sizes: new Map([['s', entries[0]], ['z', entries[1]]])} )?.url).toBe('https://cdn/big.jpg')
        expect(selectOriginalPhoto({sizes: {s: entries[0], z: entries[1]}})?.url).toBe('https://cdn/big.jpg')
    })

    it('битые записи игнорируются, пусто - undefined', () => {
        expect(normalizePhotoSizes([null, {}, {url: 42}, {url: 'https://cdn/a.jpg', width: 'x'}]))
            .toEqual([{url: 'https://cdn/a.jpg', width: 0, height: 0}])
        expect(normalizePhotoSizes(undefined)).toEqual([])
        expect(normalizePhotoSizes(null)).toEqual([])
        expect(selectOriginalPhoto({})).toBeUndefined()
        expect(selectOriginalPhoto(null)).toBeUndefined()
        expect(selectOriginalPhoto({orig_photo: {url: ''}, sizes: []})).toBeUndefined()
    })
})

describe('getPhotoImageUrls / imageUrlMatchesAny', () => {
    it('собирает orig и sizes без дублей', () => {
        const urls = getPhotoImageUrls({
            orig_photo: {url: 'https://cdn/orig.jpg?q=1'},
            sizes: [
                {url: 'https://cdn/orig.jpg?q=1'},
                {url: 'https://cdn/big.jpg'},
            ],
        })
        expect(urls).toEqual(['https://cdn/orig.jpg?q=1', 'https://cdn/big.jpg'])
    })

    it('матчер срезает query и не матчит data URL', () => {
        expect(stripUrlQuery('https://cdn/a.jpg?quality=90&cs=1280x0#x')).toBe('https://cdn/a.jpg')
        expect(imageUrlMatchesAny('https://cdn/a.jpg?cs=1280x0', ['https://cdn/a.jpg?quality=9'])).toBe(true)
        expect(imageUrlMatchesAny('https://cdn/other.jpg', ['https://cdn/a.jpg'])).toBe(false)
        expect(imageUrlMatchesAny('data:image/jpeg;base64,AAA', ['https://cdn/a.jpg'])).toBe(false)
        expect(imageUrlMatchesAny('', ['https://cdn/a.jpg'])).toBe(false)
    })
})

describe('shouldStartViewerUpscale / shouldCacheViewerUpscale', () => {
    function gate(patch: Partial<ViewerUpscaleGateInput> = {}): ViewerUpscaleGateInput {
        return {
            enabled: true,
            needValid: true,
            sufficient: false,
            cached: false,
            inflightSameKey: false,
            globalCooldownLeftMs: 0,
            ...patch,
        }
    }

    it('все условия чисты - стартовать', () => {
        expect(shouldStartViewerUpscale(gate())).toBe(true)
        expect(shouldStartViewerUpscale(gate({failedAgeMs: 30001}))).toBe(true)
    })

    it('выкл, невалидный need, достаточно, в кэше, тот же inflight - не стартовать', () => {
        expect(shouldStartViewerUpscale(gate({enabled: false}))).toBe(false)
        expect(shouldStartViewerUpscale(gate({needValid: false}))).toBe(false)
        expect(shouldStartViewerUpscale(gate({sufficient: true}))).toBe(false)
        expect(shouldStartViewerUpscale(gate({cached: true}))).toBe(false)
        expect(shouldStartViewerUpscale(gate({inflightSameKey: true}))).toBe(false)
    })

    it('свежий failed и глобальный кулдаун блокируют', () => {
        expect(shouldStartViewerUpscale(gate({failedAgeMs: 0}))).toBe(false)
        expect(shouldStartViewerUpscale(gate({failedAgeMs: 29999}))).toBe(false)
        expect(shouldStartViewerUpscale(gate({globalCooldownLeftMs: 1}))).toBe(false)
    })

    it('кэшируем только после успешной предзагрузки', () => {
        expect(shouldCacheViewerUpscale(true)).toBe(true)
        expect(shouldCacheViewerUpscale(false)).toBe(false)
    })

    it('кэш достаточен только под need не больше запрошенного (стадия выросла - нужен новый запрос)', () => {
        const entry = {image: 'data:,x', needW: 888, needH: 1020}
        expect(cachedUpscaleSufficient(entry, 888, 1020)).toBe(true)
        expect(cachedUpscaleSufficient(entry, 800, 900)).toBe(true)
        expect(cachedUpscaleSufficient(entry, 890, 1020)).toBe(true)
        expect(cachedUpscaleSufficient(entry, 891, 1020)).toBe(false)
        expect(cachedUpscaleSufficient(entry, 888, 1023)).toBe(false)
        expect(cachedUpscaleSufficient(entry, 1500, 1700)).toBe(false)
        expect(cachedUpscaleSufficient(undefined, 100, 100)).toBe(false)
    })
})

// ==================== расширение стадии: чистые вычислители и апплаер ====================

/** Минимальный фейк DOM-элемента: инлайн-стиль хранится картой свойств, setProperty её обновляет. */
function fakeStageEl(
    initialStyle = '',
    rect = {width: 0, height: 0},
    className = '',
    parent: StageElementLike | null = null,
): StageElementLike {
    const props = new Map<string, string>()
    for (const part of initialStyle.split(';')) {
        const idx = part.indexOf(':')
        if (idx > 0) {
            props.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim())
        }
    }
    return {
        parentElement: parent,
        className,
        isConnected: true,
        getAttribute: (name: string) => (name === 'style'
            ? [...props.entries()].map(([k, v]) => `${k}: ${v}`).join('; ')
            : null),
        style: {
            setProperty: (name: string, value: string) => {
                props.set(name, value)
            },
        },
        getBoundingClientRect: () => ({x: 0, y: 0, ...rect}),
    }
}

describe('computeStageTarget', () => {
    it('стадия = попаут минус комментарии по ширине и весь попаут по высоте', () => {
        expect(computeStageTarget(1236, 1145, 331)).toEqual({w: 905, h: 1145})
    })

    it('целевые px округляются до целых', () => {
        expect(computeStageTarget(1000.4, 800.6, 300.2)).toEqual({w: 700, h: 801})
    })

    it('клампы: комментарии не положительны / стадия слишком мала / невалиды - null', () => {
        expect(computeStageTarget(1236, 1145, 0)).toBeNull()
        expect(computeStageTarget(1236, 1145, -10)).toBeNull()
        expect(computeStageTarget(500, 800, 400)).toBeNull()
        expect(computeStageTarget(1236, 100, 331)).toBeNull()
        expect(computeStageTarget(Number.NaN, 1145, 331)).toBeNull()
        expect(computeStageTarget(1236, 1145, Number.POSITIVE_INFINITY)).toBeNull()
    })
})

describe('stageVarsEqual / readStageVarsPx', () => {
    it('сравнивает строки переменных с целью', () => {
        expect(stageVarsEqual('905px', '1145px', {w: 905, h: 1145})).toBe(true)
        expect(stageVarsEqual('710px', '1145px', {w: 905, h: 1145})).toBe(false)
        expect(stageVarsEqual(undefined, '1145px', {w: 905, h: 1145})).toBe(false)
    })

    it('читает только целочисленные px-значения', () => {
        const px = fakeStageEl('--vkui_internal--inline-size: 710px; --vkui_internal--block-size: 1062px')
        expect(readStageVarsPx(px)).toEqual({inline: 710, block: 1062})
        const pct = fakeStageEl('--vkui_internal--inline-size: 100%; --vkui_internal--block-size: 100%')
        expect(readStageVarsPx(pct)).toBeNull()
        expect(readStageVarsPx(fakeStageEl(''))).toBeNull()
    })
})

describe('findStageElement / applyStageTarget', () => {
    it('находит ближайший px-предок с rect по переменным, %-предков пропускает', () => {
        const boundary = fakeStageEl('', {width: 2000, height: 2000}, 'vkitInternalModalBox')
        const stage = fakeStageEl('--vkui_internal--inline-size: 710px; --vkui_internal--block-size: 1062px', {width: 710, height: 1062}, '', boundary)
        const pct = fakeStageEl('--vkui_internal--inline-size: 100%; --vkui_internal--block-size: 100%', {width: 710, height: 1062}, '', stage)
        const img = fakeStageEl('', {width: 710, height: 1002}, '', pct)
        expect(findStageElement(img, boundary)).toBe(stage)
    })

    it('rect не совпадает с переменными - не подходит; за границу-модалку не поднимается', () => {
        const boundary = fakeStageEl('', {width: 2000, height: 2000}, 'vkitInternalModalBox')
        const stage = fakeStageEl('--vkui_internal--inline-size: 710px; --vkui_internal--block-size: 1062px', {width: 100, height: 100}, '', boundary)
        const img = fakeStageEl('', {width: 710, height: 1002}, '', stage)
        expect(findStageElement(img, boundary)).toBeNull()
    })

    it('ставит переменные при различии и не трогает при равенстве', () => {
        const el = fakeStageEl('--vkui_internal--inline-size: 710px; --vkui_internal--block-size: 1062px', {width: 710, height: 1062})
        expect(applyStageTarget(el, {w: 905, h: 1145})).toBe(true)
        expect(readStageVarsPx(el)).toEqual({inline: 905, block: 1145})
        expect(applyStageTarget(el, {w: 905, h: 1145})).toBe(false)
        expect(readStageVarsPx(el)).toEqual({inline: 905, block: 1145})
    })
})

describe('центрирование модалки (translate обёртки VK)', () => {
    it('читает инлайн translate в px, прочее - null', () => {
        expect(readTranslatePx(fakeStageEl('transform: translate(185px, 277px)'))).toEqual({x: 185, y: 277})
        expect(readTranslatePx(fakeStageEl('transform: translate(-10px, 5px)'))).toEqual({x: -10, y: 5})
        expect(readTranslatePx(fakeStageEl(''))).toBeNull()
        expect(readTranslatePx(fakeStageEl('transform: none'))).toBeNull()
    })

    it('новый translate сдвигает rect модалки в центр попаута', () => {
        // модалка выросла до 1234x1143, но translate остался старым: rect x=185,y=293 при попауте 1236x1145
        expect(computeCenteredTranslate(
            {x: 185, y: 277},
            {x: 185, y: 293},
            {w: 1234, h: 1143},
            {x: 0, y: 0, w: 1236, h: 1145},
        )).toEqual({x: 1, y: -15})
    })

    it('уже отцентрированная модалка не двигается', () => {
        expect(computeCenteredTranslate(
            {x: 10, y: 20},
            {x: 100, y: 50},
            {w: 800, h: 600},
            {x: 0, y: 0, w: 1000, h: 700},
        )).toEqual({x: 10, y: 20})
    })
})

describe('внутренний блок фото', () => {
    it('цель: пропорции фото вписаны в доступную область стадии, целые px', () => {
        // доступно 905x1085, фото 460x500: масштаб по ширине
        expect(computeInnerTarget(905, 1085, 460, 500)).toEqual({w: 905, h: 984})
        // ландшафт в доступной области: масштаб по ширине
        expect(computeInnerTarget(905, 1085, 850, 566)).toEqual({w: 905, h: 603})
        expect(computeInnerTarget(0, 1085, 460, 500)).toBeNull()
        expect(computeInnerTarget(905, 1085, 0, 500)).toBeNull()
        expect(computeInnerTarget(Number.NaN, 1085, 460, 500)).toBeNull()
    })

    it('marginVarPx: px как есть, auto - 0, отсутствие переменной - null', () => {
        expect(marginVarPx('--vkui_internal--margin-inline-end: 56px;', '--vkui_internal--margin-inline-end')).toBe(56)
        expect(marginVarPx('--vkui_internal--margin-block-end: auto;', '--vkui_internal--margin-block-end')).toBe(0)
        expect(marginVarPx('transform: translate(1px, 2px)', '--vkui_internal--margin-block-end')).toBeNull()
    })

    it('находит блок с дробными px-переменными ниже стадии и не поднимается выше неё', () => {
        const stage = fakeStageEl('--vkui_internal--inline-size: 905px; --vkui_internal--block-size: 1145px', {width: 905, height: 1145}, '', null)
        const inner = fakeStageEl(
            '--vkui_internal--inline-size: 459.99999999999994px; --vkui_internal--block-size: 500.13196480938416px',
            {width: 460, height: 500}, '', stage,
        )
        const img = fakeStageEl('', {width: 460, height: 500}, '', inner)
        expect(findInnerPhotoBox(img, stage)).toBe(inner)
        // над стадией блок не ищется
        expect(findInnerPhotoBox(img, inner)).toBeNull()
    })
})
