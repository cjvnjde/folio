import type { LayoutModel, Side } from '@mermaid-js/core/layout'
import { registerLayoutLoaders, render } from 'mermaid'
import { expect, it } from 'vitest'
import { layoutFlowchart } from './flowLayout'
import type { Sides } from './sides'

let sides: Sides = {}
let model: LayoutModel
registerLayoutLoaders([
  {
    name: 'folio',
    supports: ['pin'],
    loader: async () => (graph, context) => (model = layoutFlowchart(graph, sides, context)),
  },
])
async function draw(source: string, hints: Sides = {}) {
  sides = hints
  const { svg } = await render('x', source, { config: { layout: 'folio', deterministic: true } })
  return { ...model, svg }
}
const cornerOf = ({ nodes }: LayoutModel, id: string) => {
  const { x, y, width, height } = nodes.get(id)!
  return { x: x - width / 2, y: y - height / 2 }
}
/** How far the drawing was moved to start at its corner. */
const shift = (one: LayoutModel, id: string, at: { x: number; y: number }) => {
  const { x, y } = cornerOf(one, id)
  return { x: x - at.x, y: y - at.y }
}

const repair =
  'flowchart LR\n  A([New]) --> B{Urgent?}\n  B -->|Yes| C[Call back]\n  B -->|No| D[List]\n  C --> E\n  D --> E'

it('draws a flowchart without places as Mermaid does', async () => {
  const { svg } = await render('x', repair, { config: { deterministic: true } })
  expect((await draw(repair)).svg).toBe(svg)
})

it('puts boxes where the code says, and the others next to them', async () => {
  const drawn = await draw(`${repair}\n  A@{ x: 0, y: 0 }\n  B@{ x: 300, y: 200 }\n  C@{ x: 700, y: 40 }`)
  const { x, y } = shift(drawn, 'A', { x: 0, y: 0 })
  expect(cornerOf(drawn, 'B')).toEqual({ x: expect.closeTo(300 + x), y: expect.closeTo(200 + y) })
  expect(cornerOf(drawn, 'C')).toEqual({ x: expect.closeTo(700 + x), y: expect.closeTo(40 + y) })
  const boxes = [...drawn.nodes.values()]
  for (const one of boxes)
    for (const other of boxes)
      if (one !== other)
        expect(
          Math.abs(one.x - other.x) >= (one.width + other.width) / 2 ||
            Math.abs(one.y - other.y) >= (one.height + other.height) / 2,
        ).toBe(true)
})

it('leads an arrow around a box that is in its way', async () => {
  const { edges, nodes } = await draw(
    'flowchart LR\n  A --> B\n  C\n  A@{ x: 0, y: 0 }\n  B@{ x: 600, y: 0 }\n  C@{ x: 300, y: 0 }',
  )
  const { points } = edges.get('L_A_B_0')!
  const { x, y, width, height } = nodes.get('C')!
  points.slice(1).forEach((to, i) => {
    const from = points[i]
    const beside =
      Math.max(from.x, to.x) <= x - width / 2 ||
      Math.min(from.x, to.x) >= x + width / 2 ||
      Math.max(from.y, to.y) <= y - height / 2 ||
      Math.min(from.y, to.y) >= y + height / 2
    expect(beside).toBe(true)
  })
})

it('wraps a group around its boxes', async () => {
  const { groups, nodes } = await draw(
    'flowchart LR\n  subgraph g [Group]\n    A --> B\n  end\n  A@{ x: 0, y: 0 }\n  B@{ x: 400, y: 300 }',
  )
  const group = groups.get('g')!
  for (const { x, y, width, height } of nodes.values()) {
    expect(Math.abs(x - group.x) + width / 2).toBeLessThan(group.width / 2)
    expect(Math.abs(y - group.y) + height / 2).toBeLessThan(group.height / 2)
  }
})

it('has the title in the middle of its group, unless an arrow runs through it', async () => {
  const at = async (y: number) => {
    const { groups } = await draw(
      `flowchart TB\n  subgraph g [Group]\n    A\n    B\n    C\n  end\n  D --> B\n  A@{ x: 0, y: 0 }\n  B@{ x: 200, y: 0 }\n  C@{ x: 400, y: 0 }\n  D@{ x: 200, y: ${y} }`,
    )
    const { x, title } = groups.get('g')!
    return Math.abs(title.x - x)
  }
  expect(await at(300)).toBeLessThan(1)
  expect(await at(-300)).toBeGreaterThan(40)
})

it.each<[string, string]>([
  ['that Mermaid places', repair],
  ['with places', `${repair}\n  A@{ x: 0, y: 0 }\n  B@{ x: 300, y: 200 }`],
])('holds an arrow to the sides of boxes %s', async (_, source) => {
  const hint: { source: Side; target: Side } = { source: 'bottom', target: 'bottom' }
  const { edges, nodes } = await draw(source, { L_A_B_0: hint })
  const { ports, points } = edges.get('L_A_B_0')!
  expect(ports).toEqual(hint)
  const from = nodes.get('A')!
  expect(points[0].y).toBeCloseTo(from.y + from.height / 2, 0)
  // The others keep their own.
  const before = (await draw(source)).edges.get('L_B_C_0')!
  expect(edges.get('L_B_C_0')!.ports).toEqual(before.ports)
})

it('draws short arrows between close boxes without a detour', async () => {
  // Beside each other, nearly in line, and with less room than Mermaid wants.
  for (const [x, y] of [
    [170, 0],
    [170, 3],
    [180, 30],
    [200, -70],
  ]) {
    const { edges } = await draw(`flowchart LR\n  A --> B\n  A@{ x: 0, y: 0 }\n  B@{ x: ${x}, y: ${y} }`)
    const { points } = edges.get('L_A_B_0')!
    const long = points
      .slice(1)
      .reduce((sum, to, i) => sum + Math.abs(to.x - points[i].x) + Math.abs(to.y - points[i].y), 0)
    const [from, to] = [points[0], points.at(-1)!]
    expect(long).toBeCloseTo(Math.abs(to.x - from.x) + Math.abs(to.y - from.y))
  }
})
