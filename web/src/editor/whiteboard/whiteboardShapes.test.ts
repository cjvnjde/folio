import { setCustomTextMetricsProvider } from '@excalidraw/element'
import type {
  ExcalidrawArrowElement,
  ExcalidrawElement,
  ExcalidrawTextElement,
} from '@excalidraw/element/types'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CanvasEdit, Shape } from '../../api'
import { outline, problems } from './whiteboardOutline'
import { applyShapes, goBack, ShapeMistake } from './whiteboardShapes'

// Every letter is half as wide as it is high.
beforeAll(() =>
  setCustomTextMetricsProvider({ getLineWidth: (text, font) => text.length * parseFloat(font) * 0.5 }),
)
afterAll(() => setCustomTextMetricsProvider(undefined))

const change = (elements: readonly ExcalidrawElement[], ...edits: Omit<CanvasEdit, 'id'>[]) =>
  applyShapes(
    elements,
    edits.map((edit, at) => ({ ...edit, id: `s${at}` })),
  )
const draw = (...add: Shape[]) => change([], { add }).elements
const byText = (elements: readonly ExcalidrawElement[], text: string) =>
  outline(elements).find((shape) => shape.text === text)!
const boxes: Shape[] = [
  { id: 'a', kind: 'rect', x: 0, y: 0, width: 160, height: 80, text: 'Start' },
  {
    id: 'b',
    kind: 'ellipse',
    x: 400,
    y: 0,
    width: 160,
    height: 80,
    text: 'End',
    color: 'blue',
    filled: true,
  },
]
const arrow: Shape = { id: 'ab', kind: 'arrow', from: 'a', to: 'b', text: 'next' }

describe('new shapes', () => {
  it('describes shapes in the words that made them', () => {
    const { elements, nameOf } = change([], { add: [...boxes, arrow] })
    const [a, b, ab] = outline(elements, nameOf)
    expect(a).toEqual({ id: 'a', kind: 'rect', x: 0, y: 0, width: 160, height: 80, text: 'Start' })
    expect(b).toMatchObject({ id: 'b', kind: 'ellipse', text: 'End', color: 'blue', filled: true })
    expect(ab).toMatchObject({ id: 'ab', kind: 'arrow', from: 'a', to: 'b', text: 'next' })
    expect(ab.heads).toBeUndefined()
  })

  it('ends an arrow at the edges of its boxes', () => {
    const [from, to] = byText(draw(...boxes, arrow), 'next').points!
    expect(from[0]).toBeGreaterThanOrEqual(160)
    expect(from[0]).toBeLessThan(175)
    expect(to[0]).toBeGreaterThan(385)
    expect(to[0]).toBeLessThanOrEqual(400)
    expect(from[1]).toBeCloseTo(40, 0)
    expect(to[1]).toBeCloseTo(40, 0)
  })

  it('keeps the way of an arrow between its ends', () => {
    const points = [
      [80, 200],
      [480, 200],
    ]
    const way = outline(draw(...boxes, { ...arrow, points })).at(-1)!.points!
    expect(way).toHaveLength(4)
    expect(way.slice(1, 3)).toEqual(points)
  })

  it('makes a box large enough for its text', () => {
    const text = 'A long line of words that needs some more room'
    const [free, narrow] = outline(
      draw(
        { id: 'free', kind: 'rect', x: 0, y: 0, text },
        { id: 'narrow', kind: 'rect', x: 0, y: 200, width: 120, height: 40, text },
      ),
    )
    expect(free.width).toBeGreaterThan(text.length * 10)
    expect(narrow.width).toBe(120)
    expect(narrow.height).toBeGreaterThan(100)
  })

  it('gives shapes IDs that no other device uses', () => {
    const [first] = applyShapes([], [{ id: 'x1', add: [boxes[0]] }]).elements
    const [second] = applyShapes([], [{ id: 'x2', add: [boxes[0]] }]).elements
    expect(first.id).not.toBe(second.id)
  })

  it('draws lines, strokes, texts and pictures', () => {
    const pictures = new Map([['assets/cat.png', { id: 'hash', width: 800, height: 400 }]])
    const add: Shape[] = [
      { id: 'line', kind: 'line', x: 10, y: 20, width: 100, height: 50, dashed: true, stroke: 'bold' },
      { id: 'pen', kind: 'pen', points: [[50, 0], [0, 30], [20, 60]], sketch: true }, // prettier-ignore
      { id: 'text', kind: 'text', x: 0, y: 300, text: 'Title', textSize: 36, color: 'red' },
      { id: 'cat', kind: 'image', x: 0, y: 500, image: 'assets/cat.png' },
    ]
    const shapes = outline(applyShapes([], [{ id: 's', add }], { pictures }).elements)
    expect(shapes[0]).toMatchObject({ kind: 'line', points: [[10, 20], [110, 70]], dashed: true, stroke: 'bold' }) // prettier-ignore
    expect(shapes[1]).toMatchObject({ kind: 'pen', x: 0, y: 0, width: 50, height: 60, sketch: true })
    expect(shapes[2]).toMatchObject({ kind: 'text', text: 'Title', textSize: 36, color: 'red' })
    expect(shapes[3]).toMatchObject({ kind: 'image', width: 400, height: 200 })
  })

  it('explains what is wrong', () => {
    const wrong = (...add: Shape[]) => {
      expect(() => draw(...boxes, ...add)).toThrow(ShapeMistake)
    }
    wrong({ id: 'a', kind: 'rect', x: 0, y: 0 })
    wrong({ id: 'no good', kind: 'rect', x: 0, y: 0 })
    wrong({ id: 'c', kind: 'rect' })
    wrong({ id: 'c', kind: 'arrow', from: 'a', to: 'z' })
    wrong({ id: 'c', kind: 'arrow', from: 'a' })
    wrong({ id: 'c', kind: 'text', x: 0, y: 0 })
    wrong({ id: 'c', kind: 'image', x: 0, y: 0, image: 'gone.png' })
  })
})

describe('changes to shapes', () => {
  const start = () => draw(...boxes, arrow)
  const idOf = (elements: readonly ExcalidrawElement[], text: string) => byText(elements, text).id

  it('moves the text and the arrow with a box', () => {
    const before = start()
    const { elements } = change(before, { change: [{ id: idOf(before, 'End'), x: 0, y: 400 }] })
    const text = elements.find((one) => one.type === 'text' && one.text === 'End')!
    expect(text.y).toBeGreaterThan(400)
    const [from, to] = byText(elements, 'next').points!
    expect(from[1]).toBeGreaterThanOrEqual(80)
    expect(to[1]).toBeLessThanOrEqual(400)
    expect(to[1]).toBeGreaterThan(385)
  })

  it('leaves everything else as it was, for the merge', () => {
    const before = start()
    const copy = structuredClone(before)
    const { elements } = change(before, { change: [{ id: idOf(before, 'Start'), color: 'red' }] })
    expect(before).toEqual(copy)
    const versions = (all: readonly ExcalidrawElement[]) => new Map(all.map((one) => [one.id, one.version]))
    const [old, now] = [versions(before), versions(elements)]
    const changed = [...now].filter(([id, version]) => version !== old.get(id)).map(([id]) => id)
    const box = elements.find(({ id }) => id === idOf(before, 'Start'))!
    expect(changed.toSorted()).toEqual(
      [box.id, box.boundElements!.find(({ type }) => type === 'text')!.id].toSorted(),
    )
    expect(now.get(box.id)).toBeGreaterThan(old.get(box.id)!)
  })

  it('wraps a text, and gives a short one no more room than it needs', () => {
    const text = { id: 'a', kind: 'text', x: 0, y: 0, text: 'one two' } as const
    const [short] = draw({ ...text, width: 300 })
    expect(short).toMatchObject({ width: 70, autoResize: true })
    const [long] = draw({ ...text, width: 40 })
    expect(long).toMatchObject({ width: 40, text: 'one\ntwo', originalText: 'one two', autoResize: false })
    const [again] = change([long], { change: [{ id: long.id, width: 200 }] }).elements
    expect(again).toMatchObject({ width: 70, text: 'one two', autoResize: true })
  })

  it('keeps the proportions of a picture', () => {
    const cat = { id: 'cat', kind: 'image', x: 0, y: 0, image: 'assets/cat.png' } as const
    const pictures = new Map([[cat.image, { id: 'file', width: 800, height: 400 }]])
    const add = [{ ...cat, width: 300, height: 300 }]
    const wide = applyShapes([], [{ id: 's', add }], { pictures }).elements
    expect(outline(wide)[0]).toMatchObject({ x: 0, y: 75, width: 300, height: 150 })
    const tall = change(wide, { change: [{ id: wide[0].id, y: 0, height: 100 }] }).elements
    expect(outline(tall)[0]).toMatchObject({ x: 0, y: 0, width: 200, height: 100 })
    const moved = change(tall, { change: [{ id: wide[0].id, x: 50 }] }).elements
    expect(outline(moved)[0]).toMatchObject({ x: 50, y: 0, width: 200, height: 100 })
  })

  it('gives a picture without a size of its own the one that a page shows it in', () => {
    const logo = { id: 'logo', kind: 'image', x: 10, y: 20, image: 'assets/logo.svg' } as const
    const pictures = new Map([[logo.image, { id: 'file', width: 0, height: 0 }]])
    const [plain] = applyShapes([], [{ id: 's', add: [logo] }], { pictures }).elements
    expect(plain).toMatchObject({ x: 10, y: 20, width: 300, height: 150 })
    const add = [{ ...logo, width: 100, height: 100 }]
    const [inRoom] = applyShapes([], [{ id: 's', add }], { pictures }).elements
    expect(inRoom).toMatchObject({ x: 10, y: 45, width: 100, height: 50 })
  })

  it('gives a label the color of its box, or one of its own', () => {
    const before = draw(
      { id: 'a', kind: 'rect', x: 0, y: 0, text: 'Same', color: 'blue' },
      { id: 'b', kind: 'rect', x: 300, y: 0, text: 'Own', color: 'blue', textColor: 'default' },
    )
    expect(outline(before).map(({ color, textColor }) => [color, textColor])).toEqual([
      ['blue', undefined],
      ['blue', 'default'],
    ])
    const red = before.filter(({ type }) => type !== 'text').map(({ id }) => ({ id, color: 'red' as const }))
    const { elements } = change(before, { change: red })
    expect(outline(elements).map(({ color, textColor }) => [color, textColor])).toEqual([
      ['red', undefined],
      ['red', 'default'],
    ])
    const [{ id }] = elements
    const [first] = outline(change(elements, { change: [{ id, textColor: 'green' }] }).elements)
    expect(first).toMatchObject({ color: 'red', textColor: 'green' })
  })

  it('writes, changes and removes the text of a box', () => {
    const before = draw({ id: 'a', kind: 'diamond', x: 0, y: 0 })
    const { id } = before[0]
    const written = change(before, { change: [{ id, text: 'One' }] }).elements
    expect(outline(written)[0].text).toBe('One')
    const changed = change(written, { change: [{ id, text: 'Two', textSize: 28 }] }).elements
    expect(outline(changed)[0]).toMatchObject({ text: 'Two', textSize: 28 })
    const removed = change(changed, { change: [{ id, text: '' }] }).elements
    expect(outline(removed)[0].text).toBeUndefined()
    expect(removed[0].boundElements).toEqual([])
  })

  it('takes the text and the connections of a removed shape with it', () => {
    const before = start()
    const { elements } = change(before, { remove: [idOf(before, 'End')] })
    expect(outline(elements).map(({ text }) => text)).toEqual(['Start', 'next'])
    const left = elements.find((one) => one.type === 'arrow') as ExcalidrawArrowElement
    expect(left.startBinding).not.toBeNull()
    expect(left.endBinding).toBeNull()
  })

  it('connects an arrow with another shape', () => {
    const before = draw(
      ...boxes,
      { ...arrow, id: 'ab' },
      { id: 'c', kind: 'rect', x: 0, y: 400, text: 'Other' },
    )
    const other = idOf(before, 'Other')
    const { elements } = change(before, { change: [{ id: idOf(before, 'next'), to: other }] })
    const shape = byText(elements, 'next')
    expect(shape.to).toBe(other)
    expect(shape.points!.at(-1)![1]).toBeLessThanOrEqual(400)
    const end = elements.find(({ id }) => id === idOf(before, 'End'))!
    expect(end.boundElements?.some(({ type }) => type === 'arrow')).toBe(false)
    const loose = change(elements, { change: [{ id: shape.id, to: '' }] }).elements
    expect(byText(loose, 'next').to).toBeUndefined()
  })

  it('moves and resizes a stroke from its corner', () => {
    const before = draw({ id: 'pen', kind: 'pen', points: [[50, 0], [0, 30], [20, 60]] }) // prettier-ignore
    const [{ id }] = before
    const at = (edit: Omit<Shape, 'id'>) => outline(change(before, { change: [{ id, ...edit }] }).elements)[0]
    expect(at({ x: 100, y: 100 })).toMatchObject({ x: 100, y: 100, width: 50, height: 60 })
    expect(at({ width: 100, height: 30 })).toMatchObject({ x: 0, y: 0, width: 100, height: 30 })
  })

  it('groups shapes and changes their order', () => {
    const before = start()
    const [a, b] = ['Start', 'End'].map((text) => idOf(before, text))
    const { elements, nameOf } = change(
      before,
      { change: [{ id: a, group: 'pair' }, { id: b, group: 'pair', layer: 'back' }] }, // prettier-ignore
    )
    const shapes = outline(elements, nameOf)
    expect(shapes.map(({ text }) => text)).toEqual(['End', 'Start', 'next'])
    expect(shapes[0].group).toBe('pair')
    expect(shapes[1].group).toBe('pair')
    const order = elements.map(({ index }) => index!)
    expect(order.toSorted()).toEqual(order)
  })

  it('knows a shape by the name it got in an earlier step', () => {
    const { elements, touched, nameOf } = change(
      [],
      { add: boxes },
      { add: [arrow], change: [{ id: 'a', x: 50 }] },
    )
    expect(byText(elements, 'Start').x).toBe(50)
    expect(byText(elements, 'next').from).toBe(byText(elements, 'Start').id)
    expect([...touched].map(nameOf)).not.toContain('b')
  })

  it('knows it by that name after a save, too, unless there are two', () => {
    const saved = applyShapes([], [{ id: '0a1b2c3d', add: boxes }]).elements
    const { elements } = change(saved, { add: [arrow], change: [{ id: 'a', x: 50 }] })
    expect(byText(elements, 'Start').x).toBe(50)
    expect(byText(elements, 'next').to).toBe(byText(elements, 'End').id)
    const twice = applyShapes(saved, [{ id: '4e5f6a7b', add: [{ ...boxes[0], text: 'Again' }] }]).elements
    expect(() => change(twice, { remove: ['a'] })).toThrow('no shape with the ID "a"')
    expect(byText(change(twice, { remove: ['b'] }).elements, 'End')).toBeUndefined()
  })

  it('leaves out what is gone meanwhile, once the changes are final', () => {
    const before = start()
    const edits: CanvasEdit[] = [
      {
        id: 's',
        remove: ['gone'],
        add: [{ id: 'x', kind: 'arrow', from: 'gone', to: 'gone' }],
        change: [{ id: 'gone', x: 1 }, { id: idOf(before, 'Start'), x: 20 }], // prettier-ignore
      },
    ]
    expect(() => applyShapes(before, edits)).toThrow(ShapeMistake)
    const { elements } = applyShapes(before, edits, { strict: false })
    expect(outline(elements)).toHaveLength(3)
    expect(byText(elements, 'Start').x).toBe(20)
  })

  it('goes back to an older version, as a change that can be undone', () => {
    const older = start()
    const moved = idOf(older, 'Start')
    const now = change(older, { change: [{ id: moved, x: 300 }], add: [{ id: 'new', kind: 'rect', x: 0, y: 500 }], remove: [idOf(older, 'End')] }).elements // prettier-ignore
    const back = goBack(older, now)
    expect(outline(back)).toEqual(outline(older))
    const versions = new Map(now.map((element) => [element.id, element]))
    for (const element of back) {
      const { version, versionNonce } = versions.get(element.id) ?? {}
      const same = older.find(({ id }) => id === element.id)?.versionNonce === versionNonce
      // Nothing of the canvas is left out, and only what differs is newer than there.
      if (same) expect(element).toMatchObject({ version, versionNonce })
      else expect(element.version).toBeGreaterThan(version!)
    }
    expect(back).toHaveLength(now.length)
    expect(goBack(older, older)).toEqual(older)
  })

  it('puts the text beside an arrow in its middle', () => {
    const label = start().find((one) => one.type === 'text' && one.text === 'next') as ExcalidrawTextElement
    expect(label.x + label.width / 2).toBeCloseTo(280, -1)
    expect(label.y + label.height / 2).toBeCloseTo(40, -1)
  })
})

describe('what looks wrong', () => {
  const found = (...add: Shape[]) => {
    const { elements, touched, nameOf } = change([], { add })
    return problems(elements, touched, nameOf)
  }
  it('finds boxes that overlap, but not those in another', () => {
    expect(found(...boxes, arrow)).toEqual([])
    expect(found(boxes[0], { id: 'c', kind: 'rect', x: 100, y: 40 })).toEqual(['a and c overlap.'])
    expect(
      found({ id: 'c', kind: 'rect', x: -20, y: -20, width: 700, height: 200 }, ...boxes, arrow),
    ).toEqual([])
  })
  it('finds an arrow that goes through a box', () => {
    expect(found(...boxes, { id: 'c', kind: 'rect', x: 220, y: 0 }, arrow)).toEqual(['ab goes through c.'])
  })
})
