import {
  layered,
  type LayoutContext,
  type LayoutEdge,
  type LayoutGraph,
  type LayoutModel,
  type LayoutModelEdge,
  type LayoutModelGroup,
  type LayoutModelNode,
  type Point,
  type Size,
} from '@mermaid-js/core/layout'
import { honourSides } from '@mermaid-js/core/layout/sides'
import { ahead, opposite, type Side, type Sides } from './sides'

// How flowcharts are laid out. Mermaid places the boxes, unless the code says where
// they are, as in `A@{ x: 40, y: 120 }`. Mermaid reads such lines, but its own layout
// ignores them, so this one keeps the boxes there and lets Mermaid draw the arrows.
// The places of boxes in a group count from the same corner as all others.

interface Rect {
  x0: number
  y0: number
  x1: number
  y1: number
}
type Way = [Side, Side]

const all: Side[] = ['left', 'right', 'top', 'bottom']

const rectOf = ({ x, y, width, height }: Point & Size): Rect => ({
  x0: x - width / 2,
  y0: y - height / 2,
  x1: x + width / 2,
  y1: y + height / 2,
})
const meet = (a: Rect, b: Rect, room = 0) =>
  a.x0 < b.x1 + room && b.x0 < a.x1 + room && a.y0 < b.y1 + room && b.y0 < a.y1 + room
const around = (rects: Rect[]): Rect => ({
  x0: Math.min(...rects.map((one) => one.x0)),
  y0: Math.min(...rects.map((one) => one.y0)),
  x1: Math.max(...rects.map((one) => one.x1)),
  y1: Math.max(...rects.map((one) => one.y1)),
})
const middleOf = ({ x0, y0, x1, y1 }: Rect): Point => ({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 })
const isSideways = (side: Side) => side === 'left' || side === 'right'

/** The layout of a flowchart. Without places and sides, it is Mermaid's own. */
export function layoutFlowchart(graph: LayoutGraph, sides: Sides = {}, context?: LayoutContext) {
  const auto = layered(graph, context)
  if (graph.grid) return auto
  if (graph.nodes.some(({ pin }) => pin)) return new Placed(graph, auto, sides).draw()
  if (!graph.edges.some(({ id }) => sides[id])) return auto
  return honourSides(
    {
      ...graph,
      edges: graph.edges.map((edge) => (sides[edge.id] ? { ...edge, sides: sides[edge.id] } : edge)),
    },
    auto,
  )
}

/** A layout with some boxes in places of their own. */
class Placed {
  private readonly nodes = new Map<string, LayoutModelNode>()
  private readonly groups = new Map<string, LayoutModelGroup>()

  constructor(
    private readonly graph: LayoutGraph,
    private readonly auto: LayoutModel,
    private readonly sides: Sides,
  ) {
    for (const { id, pin } of graph.nodes) if (pin) this.nodes.set(id, { ...auto.nodes.get(id)!, ...pin })
    for (const { id, pin } of graph.nodes) if (!pin) this.nodes.set(id, this.find(id))
    for (const { id, parent } of graph.groups) if (parent === undefined) this.wrap(id)
  }

  draw() {
    const { graph } = this
    const ways = new Map(graph.edges.map((edge) => [edge, this.waysOf(edge)]))
    const first = (edge: LayoutEdge) => ways.get(edge)![0]
    const model = this.route(graph.edges, first)
    // An arrow that would run through a box tries its other ways.
    let changed = false
    for (const edge of graph.edges) {
      if (edge.source === edge.target || !this.isBlocked(edge, model)) continue
      const free = ways.get(edge)!.find(
        (way) =>
          !this.isBlocked(
            edge,
            this.route([edge], () => way),
          ),
      )
      if (!free || free === first(edge)) continue
      ways.set(edge, [free])
      changed = true
    }
    const last = changed ? this.route(graph.edges, first) : model
    this.straighten(last)
    for (const { id, source, target, label } of graph.edges) {
      const edge = last.edges.get(id)!
      if (label && source !== target) edge.label = onLongest(edge.points, label)
    }
    this.placeTitles(last)
    return fit(graph, last)
  }

  // A box without a place, such as a new one, goes next to one that it is connected to.
  private find(id: string) {
    const { graph, auto, nodes } = this
    const own = auto.nodes.get(id)!
    const beside = graph.edges
      .map(({ source, target }) => (source === id ? target : target === id ? source : ''))
      .find((other) => nodes.has(other))
    const next = beside ?? nodes.keys().next().value!
    const was = auto.nodes.get(next)!,
      is = nodes.get(next)!
    const box = { ...own, x: own.x + is.x - was.x, y: own.y + is.y - was.y }
    while ([...nodes.values()].some((other) => meet(rectOf(box), rectOf(other), 16))) box.y += 20
    return box
  }

  // A group is as large as what is in it, with the room around it that Mermaid gives.
  private wrap(id: string): LayoutModelGroup {
    const { graph, auto, nodes } = this
    const boxes = graph.nodes.filter(({ parent }) => parent === id)
    const groups = graph.groups.filter(({ parent }) => parent === id)
    const was = auto.groups.get(id)!
    if (!boxes.length && !groups.length) {
      this.groups.set(id, was)
      return was
    }
    const inside = around([
      ...boxes.map((one) => rectOf(nodes.get(one.id)!)),
      ...groups.map((one) => rectOf(this.wrap(one.id))),
    ])
    const own = around([
      ...boxes.map((one) => rectOf(auto.nodes.get(one.id)!)),
      ...groups.map((one) => rectOf(auto.groups.get(one.id)!)),
    ])
    const old = rectOf(was)
    const [left, right, top, bottom] = [
      own.x0 - old.x0,
      old.x1 - own.x1,
      own.y0 - old.y0,
      old.y1 - own.y1,
    ].map((room) => Math.min(room, 56))
    const title = graph.groups.find((one) => one.id === id)!.title?.width ?? 0
    const width = Math.max(inside.x1 - inside.x0 + left + right, title + 24)
    const height = inside.y1 - inside.y0 + top + bottom
    const x = (inside.x0 - left + inside.x1 + right) / 2,
      y = inside.y0 - top + height / 2
    const made = {
      ...{ x, y, width, height },
      title: { x, y: inside.y0 - top + was.title.y - old.y0 },
    }
    this.groups.set(id, made)
    return made
  }

  private at(id: string) {
    return rectOf(this.nodes.get(id) ?? this.groups.get(id)!)
  }

  private route(edges: LayoutEdge[], wayOf: (edge: LayoutEdge) => Way): LayoutModel {
    const { graph, auto, nodes, groups } = this
    const model: LayoutModel = {
      ...auto,
      nodes: new Map(nodes),
      groups: new Map([...groups].map(([id, group]) => [id, { ...group, title: { ...group.title } }])),
      edges: new Map(edges.map((edge) => [edge.id, this.start(edge)])),
    }
    const sided = edges.map((edge) => {
      const [source, target] = wayOf(edge)
      return { ...edge, sides: { source, target } }
    })
    // The margin is added at the end, once for everything.
    return honourSides({ ...graph, edges: sided, diagramPadding: -1e6 }, model)
  }

  // The ways an arrow can leave one box and reach another, the best first.
  private waysOf({ id, source, target }: LayoutEdge): Way[] {
    if (source === target) return [['top', 'top']]
    const { direction, edges } = this.graph
    const a = this.at(source),
      b = this.at(target)
    const gap = { right: b.x0 - a.x1, left: a.x0 - b.x1, bottom: b.y0 - a.y1, top: a.y0 - b.y1 }
    // Straight across when there is room for it, or else around one corner.
    const level = a.y0 < b.y1 - 12 && b.y0 < a.y1 - 12,
      stacked = a.x0 < b.x1 - 12 && b.x0 < a.x1 - 12
    const room = (side: Side) => gap[side] * (side === ahead[direction] ? 1.6 : 1)
    const sides = all.toSorted((one, two) => room(two) - room(one))
    const straight = sides
      .filter((side) => gap[side] >= ((isSideways(side) ? level : stacked) ? 4 : 24))
      .map((side): Way => [side, opposite[side]])
    const from = middleOf(a),
      to = middleOf(b)
    const past = {
      right: to.x > a.x1 + 14,
      left: to.x < a.x0 - 14,
      bottom: to.y > a.y1 + 14,
      top: to.y < a.y0 - 14,
    }
    const before = {
      right: from.x < b.x0 - 24,
      left: from.x > b.x1 + 24,
      bottom: from.y < b.y0 - 24,
      top: from.y > b.y1 + 24,
    }
    const bends = sides.flatMap((one) =>
      sides
        .filter((two) => isSideways(two) !== isSideways(one) && past[one] && before[two])
        .map((two): Way => [one, opposite[two]]),
    )
    const loops = (isSideways(sides[0]) ? all.toReversed() : all.toReversed().toSorted(sideways)).map(
      (side): Way => [side, side],
    )
    // Of two arrows between the same boxes, the second goes around, so that both labels
    // have room.
    const pair = edges.filter(
      (one) =>
        (one.source === source && one.target === target) || (one.source === target && one.target === source),
    )
    const second = pair[0].id !== id && pair.some((one) => one.label)
    const ways = second
      ? [...loops.slice(0, 2), ...bends, ...straight, ...loops]
      : [...straight, ...bends, ...loops]
    return this.held(id, ways)
  }

  // While the diagram is edited, an arrow keeps the sides that it was drawn to.
  private held(id: string, ways: Way[]) {
    const { source, target } = this.sides[id] ?? {}
    if (!source && !target) return ways
    const held = ways.filter(([one, two]) => (!source || one === source) && (!target || two === target))
    const [[one, two]] = ways
    return held.length ? held : [[source ?? one, target ?? two] satisfies Way]
  }

  // An arrow before it is routed. A loop on one box moves along with it.
  private start({ id, source, target, label }: LayoutEdge): LayoutModelEdge {
    const { auto, nodes } = this
    const was = auto.edges.get(id)!
    if (source === target && nodes.has(source)) {
      const from = auto.nodes.get(source)!,
        to = nodes.get(source)!
      const move = <P extends Point>(point: P): P => ({
        ...point,
        x: point.x + to.x - from.x,
        y: point.y + to.y - from.y,
      })
      return { ...was, points: was.points.map(move), label: was.label && move(was.label) }
    }
    const from = middleOf(this.at(source)),
      to = middleOf(this.at(target))
    return {
      points: [
        { ...from, axis: 'h' },
        { ...to, axis: 'h' },
      ],
      label: label && { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
      ports: was.ports,
    }
  }

  // A title is in the middle of its group, or at one side when an arrow runs through it.
  private placeTitles({ groups, edges }: LayoutModel) {
    for (const { id, title } of this.graph.groups) {
      const group = groups.get(id)!
      if (!title?.width) continue
      const aside = (group.width - title.width) / 2 - 12
      const free = [0, -aside, aside].find((by) => {
        const room = { width: title.width + 16, height: title.height }
        const area = rectOf({ ...room, x: group.x + by, y: group.title.y })
        return ![...edges.values()].some(({ points }) => through(points, area))
      })
      group.title.x = group.x + (free ?? 0)
    }
  }

  private isBlocked({ id, source, target }: LayoutEdge, { edges }: LayoutModel) {
    const { points } = edges.get(id)!
    for (const [name, box] of this.nodes)
      if (name !== source && name !== target && through(points, rectOf(box))) return true
    return false
  }

  // Arrows that are nearly straight become straight, when there is room for their ends on
  // the boxes. One with a bend and a label bends near its start, which leaves the label
  // the longer part. And between boxes that are close together, one bends in the gap
  // instead of going around it.
  private straighten(model: LayoutModel) {
    const { graph } = this
    const boxes = new Map(graph.nodes.map((node) => [node.id, node]))
    const flows = isSideways(ahead[graph.direction])
    const reach = (id: string, side: Side) => {
      const node = boxes.get(id)
      if (!node) return 0
      const long = (isSideways(side) ? node.height : node.width) - 24
      const slanted = isSideways(side) === flows || !/^rect|stadium|subproc|round/.test(node.shape ?? '')
      return Math.max(0, slanted ? Math.min(long, node.span ?? long) : long) / 2
    }
    const ends = graph.edges.flatMap(({ id, source, target }) => {
      const { points, ports } = model.edges.get(id)!
      return [
        { box: source, side: ports.source, point: points[0] },
        { box: target, side: ports.target, point: points.at(-1)! },
      ]
    })
    for (const { id, source, target, label } of graph.edges) {
      const route = model.edges.get(id)!
      const { points, ports } = route
      if (points.length < 4 || source === target || ports.target !== opposite[ports.source]) continue
      const p = points[0],
        q = points.at(-1)!
      const [k, along] = isSideways(ports.source) ? (['y', 'x'] as const) : (['x', 'y'] as const)
      const far = q[along] - p[along]
      if (/right|bottom/.test(ports.source) !== far > 0) continue
      const clear = (line: Point[]) =>
        ![...model.nodes].some(
          ([name, box]) => name !== source && name !== target && through(line, rectOf(box)),
        )
      // A tiny bend looks like a mistake.
      const apart = Math.abs(p[k] - q[k]) < 8 ? 7 : 14
      const allows = (point: Point, box: string, side: Side, to: number) => {
        const node = model.nodes.get(box)
        if (!node) return point[k] === to
        const taken = ends.some(
          (one) =>
            one.point !== point &&
            one.box === box &&
            one.side === side &&
            Math.abs(one.point[k] - to) < apart,
        )
        const most = Math.max(reach(box, side), Math.abs(point[k] - node[k]))
        return !taken && Math.abs(to - node[k]) <= most + 0.01
      }
      const to = [p[k], q[k], (p[k] + q[k]) / 2].find(
        (to) =>
          allows(p, source, ports.source, to) &&
          allows(q, target, ports.target, to) &&
          clear([
            { ...p, [k]: to },
            { ...q, [k]: to },
          ]),
      )
      if (to !== undefined) {
        p[k] = q[k] = to
        route.points = [p, q]
        continue
      }
      const bend = (track: number) => [p, { ...p, [along]: track }, { ...q, [along]: track }, q]
      if (points.length > 4) {
        const others = [...model.edges.values()].flatMap((one) =>
          one === route ? [] : one.points.slice(1, -1).map((point) => point[along]),
        )
        const beside = (track: number) => Math.min(20, ...others.map((one) => Math.abs(one - track)))
        const [best] = [1 / 2, 1 / 3, 2 / 3]
          .map((part) => p[along] + far * part)
          .filter((track) => clear(bend(track)))
          .toSorted((one, two) => beside(two) - beside(one))
        if (best !== undefined) route.points = bend(best)
      } else if (label) {
        const track = p[along] + Math.sign(far) * 18
        const room = (k === 'y' ? label.width : label.height) + 24
        if (Math.abs(q[along] - track) > room && clear(bend(track))) route.points = bend(track)
      }
    }
  }
}

const sideways = (one: Side, two: Side) => Number(isSideways(two)) - Number(isSideways(one))

function through(points: Point[], { x0, y0, x1, y1 }: Rect) {
  const inner = { x0: x0 + 2, y0: y0 + 2, x1: x1 - 2, y1: y1 - 2 }
  return points.some((to, i) => {
    const from = points[i - 1]
    return from && meet(around([from, to].map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y }))), inner)
  })
}

// A label sits on the longest straight part of its arrow.
function onLongest(points: Point[], { width, height }: Size) {
  let best = points[0],
    most = -Infinity
  points.forEach((to, i) => {
    const from = points[i - 1]
    if (!from) return
    const long = Math.abs(to.x - from.x) + Math.abs(to.y - from.y) - (from.y === to.y ? width : height)
    if (long <= most + 1) return
    most = long
    best = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
  })
  return best
}

// Moves everything so that the drawing starts at its corner.
function fit(graph: LayoutGraph, model: LayoutModel): LayoutModel {
  const pad = graph.diagramPadding ?? 0
  const { nodes, groups, edges } = model
  const box = around([
    ...[...nodes.values(), ...groups.values()].map(rectOf),
    ...[...edges.values()].flatMap(({ points }) =>
      points.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })),
    ),
    ...graph.edges.flatMap(({ id, label }) => (label ? rectOf({ ...edges.get(id)!.label!, ...label }) : [])),
  ])
  const move = <P extends Point>(point: P): P => ({
    ...point,
    x: point.x - box.x0 + pad,
    y: point.y - box.y0 + pad,
  })
  return {
    ...model,
    width: box.x1 - box.x0 + 2 * pad,
    height: box.y1 - box.y0 + 2 * pad,
    nodes: new Map([...nodes].map(([id, node]) => [id, move(node)])),
    groups: new Map([...groups].map(([id, group]) => [id, { ...move(group), title: move(group.title) }])),
    edges: new Map(
      [...edges].map(([id, edge]) => [
        id,
        { ...edge, points: edge.points.map(move), label: edge.label && move(edge.label) },
      ]),
    ),
  }
}
