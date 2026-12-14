import {describe, expect, it} from 'vitest'
import {
    AlbumObservationState,
    AlbumRestoreInput,
    isWheelScrollablePanel,
    photoAlbumKey,
    photoKey,
    shouldRestorePhotoAlbum,
    updateAlbumObservation,
    ViewerPhotoRef,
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
