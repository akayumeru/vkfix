import {describe, it, expect} from 'vitest'
import {
  computeUiLayout,
  hidesComposerPlaceholder,
  panelHints,
  PLACEHOLDER_CLASS,
  PlaceholderContainerLike,
  PlaceholderState,
  RectLike,
  syncPlaceholderVisibility,
} from './suggestionUi'

const editor: RectLike = {left: 0, top: 0, right: 800, bottom: 60, width: 800, height: 60}

function caret(left: number, top: number): RectLike {
  return {left, top, right: left + 2, bottom: top + 18, width: 2, height: 18}
}

describe('suggestionUi: computeUiLayout', () => {
  it('ставит панель под полем, если сверху места нет', () => {
    const layout = computeUiLayout(caret(100, 100), editor, {width: 1000, height: 800}, {width: 300, height: 200})

    expect(layout.placement).toBe('below')
    expect(layout.panelTop).toBe(64)
    expect(layout.panelLeft).toBe(8)
    expect(layout.ghostLeft).toBe(100)
    expect(layout.ghostTop).toBe(100)
  })

  it('уходит над полем у нижнего края экрана', () => {
    const lowEditor = {...editor, top: 700, bottom: 760}
    const layout = computeUiLayout(caret(100, 700), lowEditor, {width: 1000, height: 800}, {width: 300, height: 200})

    expect(layout.placement).toBe('above')
    expect(layout.panelTop).toBe(496)
  })

  it('якорится на поле, а не на каретке: панель не уезжает вправо', () => {
    const layout = computeUiLayout(caret(950, 100), editor, {width: 1000, height: 800}, {width: 300, height: 200})

    // поле начинается слева (0), каретка далеко справа (950) - панель по полю
    expect(layout.panelLeft).toBe(8)
    expect(layout.panelWidth).toBe(300)
    expect(layout.ghostLeft).toBeLessThanOrEqual(992)
    expect(layout.ghostMaxWidth).toBeGreaterThanOrEqual(120)
  })

  it('панель не шире поля и прижимается к правому краю экрана', () => {
    const rightEditor = {...editor, left: 900, right: 1100, width: 200}
    const layout = computeUiLayout(caret(950, 100), rightEditor, {width: 1000, height: 800}, {width: 500, height: 100})

    expect(layout.panelWidth).toBe(220)
    expect(layout.panelLeft).toBe(Math.max(8, 1000 - 220 - 8))
  })

  it('ghost не выходит за нижнюю границу поля', () => {
    const layout = computeUiLayout(caret(100, 55), editor, {width: 1000, height: 800}, {width: 300, height: 200})

    expect(layout.ghostTop).toBe(42)
  })
})

function fakeContainer(): PlaceholderContainerLike & {classes: Set<string>} {
  const classes = new Set<string>()
  return {
    classes,
    classList: {
      add: (className: string) => classes.add(className),
      remove: (className: string) => classes.delete(className),
    },
  }
}

describe('suggestionUi: syncPlaceholderVisibility', () => {
  it('ставит класс и переносит его при show в другом контейнере', () => {
    const a = fakeContainer()
    const b = fakeContainer()
    let state: PlaceholderState = {active: null}

    state = syncPlaceholderVisibility(state, a, true)
    expect(a.classes.has(PLACEHOLDER_CLASS)).toBe(true)

    state = syncPlaceholderVisibility(state, b, true)
    expect(a.classes.has(PLACEHOLDER_CLASS)).toBe(false)
    expect(b.classes.has(PLACEHOLDER_CLASS)).toBe(true)

    state = syncPlaceholderVisibility(state, null, false)
    expect(b.classes.has(PLACEHOLDER_CLASS)).toBe(false)
    expect(state.active).toBeNull()
  })

  it('идемпотентен при повторном show', () => {
    const a = fakeContainer()
    let state: PlaceholderState = {active: null}

    state = syncPlaceholderVisibility(state, a, true)
    state = syncPlaceholderVisibility(state, a, true)

    expect(a.classes.size).toBe(1)
  })

  it('info-строка не скрывает плейсхолдер', () => {
    expect(hidesComposerPlaceholder('ghost')).toBe(true)
    expect(hidesComposerPlaceholder('panel')).toBe(true)
    expect(hidesComposerPlaceholder('info')).toBe(false)
  })

  it('panelHints: Tab у выбранной строки, номера у остальных', () => {
    expect(panelHints(3, 1)).toEqual(['1', 'Tab', '3'])
    expect(panelHints(0, 0)).toEqual([])
  })
})
