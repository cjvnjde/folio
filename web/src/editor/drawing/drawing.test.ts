import { describe as suite, expect, it } from 'vitest'
import { safeObjects } from './drawingFile'
import { behind, change, describe } from './drawing'

const image = { x: 0, y: 0, width: 2000, height: 500 }
const at = (x: number, y: number) => ({ x, y })

suite('marks from the assistant', () => {
  it('places marks on the picture with the colors and widths of the tools', async () => {
    const objects = change(
      [],
      {
        marks: [
          { kind: 'line', color: 'green', size: 'thin', points: [at(100, 500), at(600, 500)] },
          { kind: 'arrow', points: [at(500, 100), at(500, 900)] },
          { kind: 'rect', color: 'blue', points: [at(400, 800), at(200, 200)] },
          { kind: 'ellipse', points: [at(0, 0), at(500, 1000)] },
          { kind: 'pen', points: [at(0, 0), at(250, 500), at(500, 0)] },
          { kind: 'highlighter', color: 'yellow', points: [at(100, 200), at(900, 200)] },
          { kind: 'line', color: '#1D7874', points: [at(100, 500), at(600, 500)] },
        ],
      },
      image,
    )
    // Saved like marks drawn by hand, so the tools can edit them later.
    expect(safeObjects(JSON.parse(JSON.stringify(objects)))).toHaveLength(7)
    expect(objects[0]).toMatchObject({
      type: 'Path',
      path: [
        ['M', 200, 250],
        ['L', 1200, 250],
      ],
      stroke: '#2a9d4b',
      strokeWidth: 6,
      fill: 'transparent',
    })
    expect(objects[1]).toMatchObject({ stroke: '#e5383b', fill: '#e5383b', strokeWidth: 12 })
    expect(objects[2]).toMatchObject({ type: 'Rect', left: 400, top: 100, width: 400, height: 300 })
    expect(objects[3]).toMatchObject({ type: 'Ellipse', left: 0, top: 0, rx: 500, ry: 250 })
    expect(objects[5]).toMatchObject({ stroke: '#ffd60a', strokeWidth: 48, opacity: 0.4 })
    expect(objects[6]).toMatchObject({ stroke: '#1d7874' })
    const placed = await describe(objects, image)
    expect(placed.map(({ id, kind }) => [id, kind])).toEqual([
      [1, 'line'],
      [2, 'arrow'],
      [3, 'rect'],
      [4, 'ellipse'],
      [5, 'pen'],
      [6, 'highlighter'],
      [7, 'line'],
    ])
    expect(placed[2].color).toBe('blue')
    expect(placed[6].color).toBe('#1d7874')
    // The box includes half of the line on each side.
    expect(placed[2].from.x).toBeGreaterThan(190)
    expect(placed[2].from.x).toBeLessThanOrEqual(200)
    expect(placed[2].to.y).toBeGreaterThanOrEqual(800)
  })

  it('replaces and removes earlier marks by number and keeps the others as they are', () => {
    const line = { kind: 'line' as const, points: [at(0, 0), at(1000, 1000)] }
    const before = change(
      [],
      { marks: [line, { ...line, color: 'blue' }, { ...line, color: 'black' }] },
      image,
    )
    const after = change(before, { marks: [{ ...line, color: 'white' }], remove: [2] }, image)
    expect(after.map((object) => object.stroke)).toEqual(['#e5383b', '#111111', '#ffffff'])
    expect(after[0]).toBe(before[0])
    expect(change(before, { marks: [], remove: [1, 2, 3] }, image)).toEqual([])
    expect(() => change(before, { marks: [], remove: [4] }, image)).toThrow(/changed/)
  })

  it('counts from the edges of what is shown of a cropped picture', async () => {
    const part = { x: 100, y: 200, width: 500, height: 100 }
    const marks = [{ kind: 'rect' as const, points: [at(0, 0), at(500, 1000)] }]
    const [box] = change([], { marks }, part)
    expect(box).toMatchObject({ left: 100, top: 200, width: 250, height: 100 })
    const [placed] = await describe([{ ...box, strokeWidth: 0 }], part)
    expect(placed).toMatchObject({ from: at(0, 0), to: at(500, 1000) })
    // One on a part that was cut away is still there, beside the grid.
    expect((await describe([box], { ...part, x: 1100 }))[0].to.x).toBeLessThan(0)
  })

  it('puts the label of an arrow behind its tail without touching it', () => {
    // Pointing right, down and diagonally up to the left.
    expect(behind(at(300, 50), at(500, 50), 100, 40, 10)).toEqual({ x: 240, y: 50 })
    expect(behind(at(300, 50), at(300, 90), 100, 40, 10)).toEqual({ x: 300, y: 20 })
    const { x, y } = behind(at(300, 300), at(200, 200), 100, 40, 10)
    expect(x).toBeCloseTo(y)
    expect(y - 20).toBeGreaterThan(300)
  })
})
