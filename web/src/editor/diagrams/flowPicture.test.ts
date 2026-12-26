// @vitest-environment jsdom
import type { LayoutModel } from '@mermaid-js/core/layout'
import { prepare, registerLayoutLoaders, render } from 'mermaid'
import { expect, it } from 'vitest'
import { Flowchart, type Parsed } from './flowchart'
import { layoutFlowchart } from './flowLayout'
import { boundsOf, closest, distance, meet, onTitle, takeApart } from './flowPicture'

let model: LayoutModel
registerLayoutLoaders([
  {
    name: 'folio',
    supports: ['pin'],
    loader: async () => (graph, context) => (model = layoutFlowchart(graph, {}, context)),
  },
])
async function pictureOf(source: string) {
  const { parse } = await prepare(source)
  const { svg } = await render('x', source, { config: { layout: 'folio', deterministic: true } })
  return takeApart(svg, new Flowchart(source, structuredClone(parse) as unknown as Parsed), model)
}
const imageOf = (src: string) => decodeURIComponent(src.slice(src.indexOf(',') + 1))

const chart = `flowchart LR
  subgraph team [The team]
    A[Ask] -->|now| B{Urgent?}
  end
  B --> C[Call back]
  A@{ x: 40, y: 60 }
  B@{ x: 300, y: 20 }
  C@{ x: 700, y: 60 }`

it('has every box where the code says, as an image of its own', async () => {
  const { boxes, groups } = await pictureOf(chart)
  expect([...boxes.keys()]).toEqual(['A', 'B', 'C'])
  for (const [id, x, y] of [
    ['A', 40, 60],
    ['B', 300, 20],
    ['C', 700, 60],
  ] as const) {
    expect(boxes.get(id)!.x).toBeCloseTo(x)
    expect(boxes.get(id)!.y).toBeCloseTo(y)
  }
  expect(imageOf(boxes.get('A')!.src)).toContain('Ask')
  expect(imageOf(boxes.get('A')!.src)).not.toContain('Urgent')
  const team = groups.get('team')!
  expect(imageOf(team.src)).toContain('The team')
  expect(team.x).toBeLessThan(40)
  expect(team.x + team.width).toBeGreaterThan(boxes.get('B')!.x + boxes.get('B')!.width)
})

it('keeps the image of a box that only moved', async () => {
  const before = await pictureOf(chart),
    after = await pictureOf(chart.replace('x: 40, y: 60', 'x: 44, y: 91'))
  expect(after.boxes.get('A')!.src).toBe(before.boxes.get('A')!.src)
  expect(after.boxes.get('A')!.y).toBeCloseTo(91)
})

it('knows where arrows start and end, and where their labels are', async () => {
  const { arrows, boxes } = await pictureOf(chart)
  const [first, second] = arrows
  expect(first.id).toBe('L_A_B_0')
  expect(first.sides).toEqual({ source: 'right', target: 'left' })
  expect(distance(boxes.get('A')!, first.start)).toBeLessThan(2)
  expect(distance(boxes.get('B')!, first.end)).toBeLessThan(2)
  expect(imageOf(first.label!.src)).toContain('now')
  expect(second.label).toBeUndefined()
  expect(second.middle.x).toBeGreaterThan(second.start.x)
  expect(second.middle.x).toBeLessThan(second.end.x)
  // The line and its head, with colors and numbers only.
  expect(second.strokes.map(({ head }) => head)).toEqual([false, true])
  expect(second.strokes[0].attributes).toMatchObject({ fill: 'none', d: second.d })
})

it('leaves scripts and addresses out of the images', async () => {
  const { boxes } = await pictureOf(
    'flowchart LR\n  A["<img src=x onerror=alert(1)><script>alert(1)</script>Hi"] --> B\n  click B "https://example.com"',
  )
  expect(boxes.size).toBe(2)
  for (const { src } of boxes.values()) {
    expect(src).toMatch(/^data:image\/svg\+xml,/)
    const image = document.createElement('template')
    image.innerHTML = imageOf(src)
    expect(image.content.querySelector('script, img, a, foreignObject')).toBeNull()
    for (const { attributes } of image.content.querySelectorAll('*'))
      for (const { name, value } of attributes) {
        expect(name).not.toMatch(/^on|href/)
        if (name !== 'xmlns') expect(value).not.toMatch(/https?:/)
      }
  }
})

it('finds what is close to a point', async () => {
  const picture = await pictureOf(chart)
  expect(closest(picture, { x: 50, y: 70 }, 10)).toEqual({ kind: 'box', id: 'A' })
  const { x, y } = picture.arrows[0].middle
  expect(closest(picture, { x, y }, 10)).toEqual({ kind: 'arrow', id: 'L_A_B_0' })
  expect(closest(picture, { x: 50, y: 400 }, 10)).toBeNull()
  // Beside its boxes, a group has the point.
  const { x: left, y: top, title } = picture.groups.get('team')!
  const corner = { x: left + 4, y: top + 4 }
  expect(closest(picture, corner, 3)).toEqual({ kind: 'group', id: 'team' })
  expect(onTitle(picture, 'team', corner)).toBe(true)
  expect(onTitle(picture, 'team', { x: left + 4, y: title.y + 60 })).toBe(false)
})

it('measures the drawing without the room around it', async () => {
  const picture = await pictureOf(chart)
  const all = boundsOf(picture),
    { frame } = picture
  expect(all.x).toBeCloseTo(picture.groups.get('team')!.x)
  expect(all.x + all.width).toBeCloseTo(700 + picture.boxes.get('C')!.width)
  expect(frame.x).toBeLessThan(all.x)
  expect(meet(all, picture.boxes.get('C')!)).toBe(true)
})
