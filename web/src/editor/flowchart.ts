import { applyChanges, inOrder, type Change } from './textChanges'

// A flowchart in a note is Mermaid code. Mermaid's own parser says where each box,
// arrow and label is written, so one of them can change while everything else stays as
// it is: comments, order, names, styles and line endings.

/** The shapes to choose from, and the brackets that write them. */
export const shapes = {
  square: ['[', ']'],
  round: ['(', ')'],
  diamond: ['{', '}'],
  circle: ['((', '))'],
  stadium: ['([', '])'],
  cylinder: ['[(', ')]'],
  lean_right: ['[/', '/]'],
  hexagon: ['{{', '}}'],
  subroutine: ['[[', ']]'],
} as const
export type Shape = keyof typeof shapes

export type Direction = 'TB' | 'BT' | 'LR' | 'RL'
export type Line = 'normal' | 'dotted' | 'thick' | 'invisible'
export type Head = 'open' | 'point' | 'circle' | 'cross'

export interface Point {
  x: number
  y: number
}

export interface Box {
  id: string
  label: string
  /** One of `shapes`, or another one that only the code can choose. */
  shape: string
}
export interface Arrow {
  id: string
  from: string
  to: string
  label: string
  line: Line
  head: Head
  /** Whether it has the head at both ends. */
  both: boolean
  /** How many ranks it covers at least, from the length of its sign. */
  length: number
}

/** Thrown for a diagram that can only be changed in its code. The message says why. */
export class OnlyCode extends Error {}

/* What Mermaid's parser gives, as far as it is used here. */
interface Range {
  start: number
  end: number
}
interface Label {
  range: Range
  type: string
}
interface NodePart {
  type: 'Node'
  range: Range
  name: string
  nameRange: Range
  label?: Label
  dataRange?: Range
}
interface EdgePart {
  type: 'Edge'
  range: Range
  from: string
  to: string
  edgeId: string
  linkRange: Range
  label?: Label
}
interface Statement {
  type: string
  range: Range
  name?: string
  /** Of a group. */
  title?: Label
  refs?: string[]
  children?: Statement[]
}
export interface Parsed {
  ast: { children: Statement[] }
  model: {
    direction: Direction
    vertices: { id: string; text: string; type?: string; classes: string[]; styles: string[] }[]
    edges: {
      id: string
      start: string
      end: string
      text: string
      type: string
      stroke: Line
      length?: number
      style?: string[]
      classes: string[]
    }[]
    subgraphs: { id: string; title: string; nodes: string[]; classes: string[]; dir?: string }[]
  }
}

/** Some boxes and the arrows between them, in one statement. */
interface Chain {
  range: Range
  group: string
  edges: EdgePart[]
  /** The signs between its parts. */
  links: Range[]
  /** The boxes between its signs: `A & B` is one part. */
  parts: NodePart[][]
}
/** The line that says where a box is. */
interface Place extends Point {
  id: string
  range: Range
  dataRange: Range
}

/** A change of the code, and what the flowchart then has to be. */
export interface Edit {
  changes: Change[]
  fits: (after: Flowchart) => boolean
}

// What a change must leave alone, unless it is about it.
interface Content {
  boxes: Map<string, Box & { group: string; rest: string }>
  arrows: (Omit<Arrow, 'id'> & { rest: string })[]
  groups: Map<string, { title: string; group: string; rest: string }>
}

const entities: Record<string, string> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  num: '#',
  nbsp: '\u00a0',
}

/** The text of a label the way one reads it. */
export const plain = (text: string) =>
  text
    .replace(/\s*<br\s*\/?>\s*/gi, '\n')
    .replace(/&(?:#(\d+)|(quot|amp|lt|gt|num|nbsp));/g, (_, code: string, name: string) =>
      code ? String.fromCodePoint(Number(code)) : entities[name],
    )

const signs: Record<string, string> = { '#': '35', '"': 'quot', '<': 'lt', '>': 'gt', '&': 'amp' }

/** Writes text as a label, in quotes when Mermaid needs them. */
export function written(text: string, quoted = false) {
  const clean = text.trim().replace(/[ \t]*\r?\n[ \t]*/g, '\n')
  const simple = /^[\p{L}\p{N}](?:[\p{L}\p{N} ,.'’!?+-]*[\p{L}\p{N},.'’!?+])?$/u.test(clean)
  if (!quoted && simple && !/--|\bend\b/i.test(clean)) return clean
  const safe = clean
    .replace(/[#"<>&]/g, (sign) => `#${signs[sign]};`)
    .replace(/^`|`$/g, '#96;')
    .replaceAll('\n', '<br>')
  return `"${safe || ' '}"`
}

/** The sign of an arrow, such as `-.->|text|`. */
export function linkOf({ line, head, both, length, label }: Omit<Arrow, 'id' | 'from' | 'to'>) {
  const open = head === 'open'
  const text = label && `|${written(label)}|`
  if (line === 'invisible') return '~'.repeat(length + 2) + text
  const body =
    line === 'dotted'
      ? `-${'.'.repeat(length)}-`
      : (line === 'thick' ? '=' : '-').repeat(length + (open ? 2 : 1))
  const end = { open: '', point: '>', circle: 'o', cross: 'x' }[head]
  return (both ? end.replace('>', '<') : '') + body + end + text
}

/** A flowchart as it is written in the note. Its changes are only described, not made. */
export class Flowchart {
  readonly direction: Direction
  readonly boxes: Map<string, Box>
  readonly arrows: Arrow[]
  /** The groups of boxes, with their titles. */
  readonly groups: Map<string, string>
  /** The group that each box or group is in. */
  readonly parents: Map<string, string>

  private readonly newline: string
  private readonly header: Statement
  private readonly chains: Chain[] = []
  private readonly places: Place[] = []
  private readonly others: Statement[] = []
  /** What is not in a group: chains, and the groups themselves. */
  private readonly outer: Range[] = []
  private readonly blocks = new Map<string, Statement>()
  private readonly mentions: NodePart[]
  private readonly written: Map<string, { edge: EdgePart; chain: Chain }>
  private readonly content: Content

  constructor(
    readonly text: string,
    { ast, model }: Parsed,
  ) {
    this.newline = /\r?\n/.exec(text)?.[0] ?? '\n'
    this.direction = model.direction
    this.header = ast.children.find(({ type }) => type === 'Header')!
    this.groups = new Map(model.subgraphs.map(({ id, title }) => [id, plain(title) || id]))
    this.parents = new Map(model.subgraphs.flatMap(({ id, nodes }) => nodes.map((inside) => [inside, id])))
    this.sort(ast.children, '')
    this.written = new Map(
      this.chains.flatMap((chain) => chain.edges.map((edge) => [edge.edgeId, { edge, chain }])),
    )
    this.mentions = this.chains.flatMap(({ parts }) => parts.flat())
    if (this.mentions.some(({ name, dataRange }) => dataRange && !this.written.has(name)))
      throw new OnlyCode('This flowchart has settings in “@{ }”. Change it in its code.')
    const vertices = model.vertices.filter(({ id }) => !this.groups.has(id))
    this.boxes = new Map(
      vertices.map(({ id, text, type }) => [id, { id, label: plain(text), shape: type ?? 'square' }]),
    )
    this.arrows = model.edges.map(({ id, start, end, text, type, stroke, length }) => ({
      id,
      from: start,
      to: end,
      label: plain(text),
      line: stroke,
      head: type.replace(/^(?:double_)?arrow_/, '') as Head,
      both: type.startsWith('double_'),
      length: length ?? 1,
    }))
    this.content = {
      boxes: new Map(
        vertices.map(({ id, classes, styles }) => [
          id,
          { ...this.boxes.get(id)!, group: this.groupOf(id), rest: [...classes, ...styles].join() },
        ]),
      ),
      groups: new Map(
        model.subgraphs.map(({ id, title, classes, dir = '' }) => [
          id,
          { title: plain(title), group: this.groupOf(id), rest: [dir, ...classes].join() },
        ]),
      ),
      arrows: this.arrows.map(({ id: _, ...arrow }, i) => ({
        ...arrow,
        rest: [...model.edges[i].classes, ...(model.edges[i].style ?? [])].join(),
      })),
    }
  }

  private sort(statements: Statement[], group: string) {
    for (const one of statements) {
      const place = one.type === 'Chain' && placeOf(one, this.text)
      if (!group && !place && /^(?:Chain|Subgraph)$/.test(one.type)) this.outer.push(one.range)
      if (place) this.places.push(place)
      else if (one.type === 'Chain') this.chains.push(chainOf(one, group))
      else if (one.type === 'Subgraph') {
        this.blocks.set(one.name ?? '', one)
        this.sort(one.children ?? [], one.name ?? '')
      } else if (one.type === 'Embed')
        throw new OnlyCode('This flowchart has another diagram in it. Change it in its code.')
      else this.others.push(one)
    }
  }

  /** Whether the boxes stay where they were put, instead of where Mermaid puts them. */
  get free() {
    return this.places.length > 0
  }
  /** Where a box was put. */
  placeOf(id: string): Point | undefined {
    return this.places.findLast((one) => one.id === id)
  }
  arrow(id: string) {
    return this.arrows.find((one) => one.id === id)
  }
  has({ kind, id }: { kind: 'box' | 'arrow' | 'group'; id: string }) {
    return kind === 'arrow' ? !!this.arrow(id) : (kind === 'box' ? this.boxes : this.groups).has(id)
  }
  /** What to call a box or a group. */
  nameOf(id: string) {
    return this.boxes.get(id)?.label ?? this.groups.get(id) ?? id
  }
  /** The group that a box or a group is in, or nothing. */
  groupOf(id: string) {
    return this.parents.get(id) ?? ''
  }
  /** A group and all that it is in, from the inside out. */
  around(group: string): string[] {
    return group ? [group, ...this.around(this.groupOf(group))] : []
  }
  /** The boxes in a group, and in the groups inside it. */
  inside(group: string): string[] {
    return [...this.parents]
      .filter(([, parent]) => parent === group)
      .flatMap(([id]) => (this.groups.has(id) ? this.inside(id) : [id]))
  }

  /* What can change */

  rename(id: string, text: string): Edit {
    const all = this.mentions.filter(({ name }) => name === id)
    const label = all.findLast((one) => one.label)?.label
    const at = all[0].nameRange.end
    const change = label
      ? put(label.range, written(text, label.type !== 'text'))
      : put({ start: at, end: at }, `[${written(text)}]`)
    return this.edit([change], ({ boxes }) => {
      boxes.get(id)!.label = tidy(text) || ' '
    })
  }

  /** Writes the title of a group. */
  retitle(id: string, text: string): Edit {
    const { start, title } = { ...this.blocks.get(id)!.range, title: this.blocks.get(id)!.title! }
    const { range, type } = title
    const [, before] = /^\s*subgraph\b(.*)$/s.exec(this.text.slice(start, range.start))!
    if (before.includes('[') || isNamed(id)) {
      // `subgraph team` has only a name, which stays.
      const change = before.includes('[')
        ? put(range, written(text, type !== 'text'))
        : put({ start: range.end, end: range.end }, ` [${written(text)}]`)
      return this.edit([change], ({ groups }) => void (groups.get(id)!.title = tidy(text) || ' '))
    }
    // In `subgraph The team`, a title of one word would become the name.
    const name = /\s/.test(text.trim()) ? id : this.freeGroup()
    const change = put(range, name === id ? written(text, true) : `${name} [${written(text)}]`)
    return this.edit([change], ({ boxes, groups }) => {
      const group = { ...groups.get(id)!, title: tidy(text) || ' ' }
      groups.delete(id)
      for (const one of [...boxes.values(), ...groups.values()]) if (one.group === id) one.group = name
      groups.set(name, group)
    })
  }

  reshape(id: string, shape: Shape): Edit {
    const [open, close] = shapes[shape]
    const all = this.mentions.filter(({ name }) => name === id)
    const one = all.findLast(({ label }) => label) ?? all[0]
    const start = one.nameRange.end
    // The name of a style can follow the brackets.
    const [style] = /(?:\s*:::[\w-]+)?$/.exec(this.text.slice(start, one.range.end))!
    const label = one.label ? this.cut(one.label.range) : written(id)
    const range = { start, end: one.range.end - style.length }
    return this.edit([put(range, open + label + close)], ({ boxes }) => {
      boxes.get(id)!.shape = shape
    })
  }

  /** Lets Mermaid place all boxes, in this direction. */
  arrange(direction: Direction): Edit {
    const changes = this.places.map(({ range }) => put(this.whole(range), ''))
    if (direction !== this.direction) {
      const { start } = this.header.range
      const old = this.cut(this.header.range).trimEnd()
      changes.push(put({ start, end: start + old.length }, `${/^\S+/.exec(old)![0]} ${direction}`))
    }
    const edit = this.edit(changes)
    return { ...edit, fits: (after) => after.direction === direction && !after.free && edit.fits(after) }
  }

  /** Writes where boxes are, as `A@{ x: 40, y: 120 }`. That is Mermaid's own way to say it. */
  place(places: ReadonlyMap<string, Point>): Edit {
    const changes: Change[] = [],
      fresh: string[] = []
    const indent = this.newline + this.indent(this.header.range.start) + '  '
    for (const [id, { x, y }] of places) {
      const data = `@{ x: ${Math.round(x)}, y: ${Math.round(y)} }`
      const old = this.places.findLast((one) => one.id === id)
      if (!old) fresh.push(indent + id + data)
      else if (this.cut(old.dataRange) !== data) changes.push(put(old.dataRange, data))
    }
    const at = this.places.at(-1)?.range.end ?? this.text.trimEnd().length
    if (fresh.length) changes.push(put({ start: at, end: at }, fresh.join('')))
    return this.edit(changes)
  }

  /** Writes one arrow in another way. One that shares its sign with others gets its own. */
  restyle(id: string, wanted: Partial<Pick<Arrow, 'label' | 'line' | 'head' | 'both'>>): Edit {
    const { chain, edge } = this.written.get(id)!
    const arrow = { ...this.arrow(id)!, ...wanted }
    // Only heads can be at both ends, and an invisible line has none.
    if (arrow.line === 'invisible') arrow.head = 'open'
    if (arrow.head === 'open') arrow.both = false
    const expect = ({ arrows }: Content) => {
      const { label, line, head, both } = arrow
      Object.assign(arrows[this.orderOf(id)], { label: tidy(label), line, head, both })
    }
    if (isShared(chain, edge))
      return this.rewrite(new Map([[chain, { replace: new Map([[edge, linkOf(arrow)]]) }]]), { expect })
    if (edge.label && wanted.label && Object.keys(wanted).length === 1)
      return this.edit([put(edge.label.range, written(wanted.label, edge.label.type !== 'text'))], expect)
    const old = this.cut(edge.linkRange)
    const [before] = /^\s*(?:[\w-]+@)?/.exec(old)!,
      [after] = /\s*$/.exec(old)!
    // A letter next to a name would become a part of it: `Ax--xB`, `A---oB`.
    const sign = linkOf(arrow)
    const start = !before && /^\w/.test(sign) ? ' ' : before,
      end = !after && /^\w/.test(this.text.slice(edge.linkRange.end)) && arrow.head === 'open' ? ' ' : after
    return this.edit([put(edge.linkRange, start + sign + end)], expect)
  }

  /** Lets an arrow start or end at another box. */
  redirect(id: string, ends: { from?: string; to?: string }): Edit {
    const { chain, edge } = this.written.get(id)!
    let sign = this.cut(edge.linkRange).trim()
    if (isShared(chain, edge)) sign = sign.replace(/^[\w-]+@(?=\S)/, '')
    const { from, to } = { ...this.arrow(id)!, ...ends }
    if (!this.holds(chain.group, [from, to]))
      return this.rewrite(new Map([[chain, { gone: edge }]]), {
        moved: [{ id, from, to }],
        lines: [`${from} ${sign} ${to}`],
      })
    const plan: Plan = { replace: new Map([[edge, sign]]), ends: new Map([[edge, ends]]) }
    return this.rewrite(new Map([[chain, plan]]), {
      expect: ({ arrows }) => void Object.assign(arrows[this.orderOf(id)], ends),
    })
  }

  connect(from: string, to: string): Edit {
    return this.add(from, `${from} --> ${to}`, { from, to })
  }

  /**
   * Adds a box, with an arrow from the one before it if there is one. It goes into this
   * group, or into none with ''. Otherwise it is where the box before it is.
   */
  grow(from: string | undefined, shape: Shape, label: string, group?: string): Edit & { id: string } {
    const id = this.freeName()
    const [open, close] = shapes[shape]
    const text = id + open + written(label) + close
    const box = { id, label, shape, group }
    if (!from) return { id, ...this.add('', text, {}, box) }
    return { id, ...this.add(from, `${from} --> ${text}`, { from, to: id }, box) }
  }

  /** Puts boxes into other groups, or out of all groups with ''. */
  regroup(homes: ReadonlyMap<string, string>): Edit {
    return this.rehouse(homes)
  }

  /** Moves boxes, some of them into other groups. */
  move(places: ReadonlyMap<string, Point>, homes: ReadonlyMap<string, string>): Edit {
    const edit = this.regroup(homes)
    return { ...edit, changes: [...edit.changes, ...this.place(places).changes].sort(inOrder) }
  }

  /** Puts a new group around boxes, inside of the groups that all of them are in. */
  wrap(ids: string[], title: string): Edit & { id: string } {
    const [first, ...others] = ids.map((id) => this.around(this.groupOf(id)))
    const parent = first.find((group) => others.every((one) => one.includes(group))) ?? ''
    const id = this.freeGroup()
    return { id, ...this.rehouse(new Map(ids.map((box) => [box, id])), { id, title, parent }) }
  }

  /** Adds a group with a new box in it. */
  growGroup(title: string, shape: Shape, label: string, parent = ''): Edit & { id: string; box: string } {
    const id = this.freeGroup(),
      box = this.freeName()
    const [open, close] = shapes[shape]
    const change = this.block({ id, title, parent }, [box + open + written(label) + close])
    const expect = ({ groups }: Content) => void groups.set(id, { title, group: parent, rest: '' })
    return { id, box, ...this.edit([change], expect, { id: box, label, shape, group: id }) }
  }

  /** Takes a group away. What is in it stays, in the group around it if there is one. */
  ungroup(id: string): Edit {
    const { range, children = [] } = this.blocks.get(id)!
    const parent = this.groupOf(id)
    const about = this.chains.filter(({ parts }) => parts.flat().some(({ name }) => name === id))
    const arrows = this.arrows.filter(({ from, to }) => from === id || to === id)
    const edit = this.rewrite(new Map(about.map((chain) => [chain, { boxes: new Set([id]) }])), {
      arrows: new Set(arrows.map((one) => one.id)),
      about: id,
      expect: ({ boxes, groups }) => {
        groups.delete(id)
        for (const one of [...boxes.values(), ...groups.values()]) if (one.group === id) one.group = parent
      },
    })
    // Its direction would become the one of everything around it.
    const inner = children
      .filter(({ type }) => type === 'Direction')
      .map(({ range }) => put(this.whole(range), ''))
    const outer: Change[] = []
    for (const change of edit.changes)
      (change.from >= range.start && change.to <= range.end ? inner : outer).push(change)
    const start = this.lineEnd(range.start),
      end = Math.max(start, this.lineStart(range.end) - this.newline.length)
    const moved = inner
      .sort(inOrder)
      .map(({ from, to, insert }) => ({ from: from - start, to: to - start, insert }))
    const text = applyChanges(this.text.slice(start, end), moved)
    // The lines move out by as much as they were further in than the group.
    const outside = this.indent(range.start)
    const lines = text.split(this.newline).filter((line, i) => i || line.trim())
    const [inside = ''] = lines.flatMap((line) => (line.trim() ? /^[ \t]*/.exec(line)! : []))
    const left = lines
      .map((line) => (line.startsWith(inside) ? outside + line.slice(inside.length) : line))
      .join(this.newline)
    outer.push(
      left.trim()
        ? put({ start: this.lineStart(range.start), end: range.end }, left)
        : put(this.whole(range), ''),
    )
    return { ...edit, changes: outer.sort(inOrder) }
  }

  removeArrow(id: string): Edit {
    const { chain, edge } = this.written.get(id)!
    return this.rewrite(new Map([[chain, { gone: edge }]]), { arrows: new Set([id]) })
  }

  /** Takes a box away, with its arrows and the lines that are only about it. */
  removeBox(id: string): Edit {
    const about = this.chains.filter(({ parts }) => parts.flat().some(({ name }) => name === id))
    const arrows = this.arrows.filter(({ from, to }) => from === id || to === id)
    return this.rewrite(new Map(about.map((chain) => [chain, { boxes: new Set([id]) }])), {
      arrows: new Set(arrows.map((one) => one.id)),
      about: id,
      expect: ({ boxes }) => void boxes.delete(id),
    })
  }

  /* How a change is written */

  private edit(changes: Change[], expect?: (content: Content) => void, added?: NewBox): Edit {
    const wanted = copy(this.content)
    expect?.(wanted)
    return {
      changes: changes.filter(({ from, to, insert }) => this.text.slice(from, to) !== insert).sort(inOrder),
      fits: ({ content }) => {
        // A new box takes the styles that Mermaid gives it, and the group unless it has one.
        if (added) {
          const { rest = '', group = '' } = content.boxes.get(added.id) ?? {}
          wanted.boxes.set(added.id, { ...added, group: added.group ?? group, rest })
        }
        return same(wanted, content)
      },
    }
  }

  private cut({ start, end }: Range) {
    return this.text.slice(start, end)
  }
  private orderOf(id: string) {
    return this.arrows.findIndex((one) => one.id === id)
  }
  private lineStart(at: number) {
    return this.text.lastIndexOf('\n', at - 1) + 1
  }
  private lineEnd(at: number) {
    return at + /^[^\r\n]*/.exec(this.text.slice(at))![0].length
  }
  private indent(at: number) {
    return /^[ \t]*/.exec(this.text.slice(this.lineStart(at)))![0]
  }

  private freeName() {
    for (let i = 0; ; i++) {
      const name = String.fromCharCode(65 + (i % 26)) + (i < 26 ? '' : Math.floor(i / 26))
      if (!this.boxes.has(name) && !this.groups.has(name) && !this.written.has(name)) return name
    }
  }

  private freeGroup() {
    for (let i = 1; ; i++) {
      const name = `group${i}`
      if (!this.boxes.has(name) && !this.groups.has(name) && !this.written.has(name)) return name
    }
  }

  // Mermaid puts a box into the first group that names it. So an arrow to a box outside
  // of a group has to be written outside too.
  private holds(group: string, ids: (string | undefined)[]) {
    const inside = group ? this.inside(group) : []
    return !group || ids.every((id) => !id || !this.boxes.has(id) || inside.includes(id))
  }

  // New lines below a statement, or below everything outside of the groups.
  private line(statement: string | string[], below = this.outer.at(-1)) {
    const { start, end } = below ?? this.header.range
    const at = this.lineEnd(end)
    const indent = this.newline + this.indent(start) + (below ? '' : '  ')
    return put(
      { start: at, end: at },
      [statement]
        .flat()
        .map((one) => indent + one)
        .join(''),
    )
  }
  // New lines at the end of a group, or outside of all groups.
  private lineIn(group: string, statement: string | string[]) {
    if (!group) return this.line(statement)
    const { range, children = [] } = this.blocks.get(group)!
    const last = children.at(-1)
    if (last) return this.line(statement, last.range)
    const at = this.lineEnd(range.start)
    const indent = this.newline + this.indent(range.start) + '  '
    return put(
      { start: at, end: at },
      [statement]
        .flat()
        .map((one) => indent + one)
        .join(''),
    )
  }
  // A new group with these lines in it.
  private block({ id, title, parent }: NewGroup, lines: string[]) {
    return this.lineIn(parent, [
      `subgraph ${id} [${written(title)}]`,
      ...lines.map((line) => '  ' + line),
      'end',
    ])
  }
  private isBefore(id: string, at: number) {
    return this.written.get(id)!.edge.linkRange.start < at
  }

  // A new statement gets a line of its own, below the last one about this box.
  private add(id: string, statement: string, arrow: { from?: string; to?: string }, box?: NewBox): Edit {
    let home = box?.group
    const changes: Change[] = []
    // A box in another group than the one before it is named in that group first.
    if (box && home && arrow.from && !this.holds(home, [arrow.from])) {
      changes.push(this.lineIn(home, statement.slice(statement.indexOf(box.id + shapeStart(box)))))
      statement = `${arrow.from} --> ${box.id}`
      home = ''
    }
    const about = this.chains.filter(
      ({ parts, group }) =>
        parts.flat().some(({ name }) => name === id) &&
        (home === undefined || home === group) &&
        this.holds(group, [arrow.from, arrow.to]),
    )
    const below = about.findLast(({ group }) => group === about[0].group)
    const change = below ? this.line(statement, below.range) : this.lineIn(home ?? '', statement)
    const order = this.arrows.filter((one) => this.isBefore(one.id, change.from)).length
    changes.push(change)
    if (arrow.from) changes.push(...this.renumber((i) => (i >= order ? i + 1 : i)))
    const { from, to } = arrow
    const plainArrow = { label: '', line: 'normal', head: 'point', both: false, length: 1, rest: '' } as const
    const expect = ({ arrows }: Content) => {
      if (from && to) arrows.splice(order, 0, { from, to, ...plainArrow })
    }
    return this.edit(changes, expect, box)
  }

  // Takes boxes and arrows out of the statements that have them.
  private rewrite(
    plans: Map<Chain, Plan>,
    about: {
      /** The arrows that go away. */
      arrows?: Set<string>
      /** A box or group that goes away, with the lines about it. */
      about?: string
      /** Arrows that get lines of their own outside of the groups. */
      moved?: { id: string; from: string; to: string }[]
      /** Those lines, and others. */
      lines?: string[]
      changes?: Change[]
      expect?: (content: Content) => void
    },
  ): Edit {
    const { arrows = new Set(), about: box, moved = [], lines = [] } = about
    const changes = [...(about.changes ?? [])]
    const kept = [...plans].map(([chain, plan]) => ({ chain, pieces: this.pieces(chain, plan) }))
    // A box that is still named elsewhere needs no line of its own.
    const named = new Map<string, string[]>()
    const count = (nodes: { name: string }[], { group }: Chain) => {
      for (const { name } of nodes) named.set(name, [...(named.get(name) ?? []), group])
    }
    for (const chain of this.chains) if (!plans.has(chain)) count(chain.parts.flat(), chain)
    for (const { chain, pieces } of kept)
      for (const { linked, nodes } of pieces) if (linked) count(nodes, chain)
    for (const { chain, pieces } of kept) {
      const texts: string[] = []
      for (const { text, nodes, linked } of pieces) {
        const bare = !linked && nodes.every(({ range, nameRange }) => range?.end === nameRange?.end)
        const known = nodes.every(({ name }) =>
          named.get(name)?.some((group) => !chain.group || group === chain.group),
        )
        if (bare && known) continue
        if (!linked) count(nodes, chain)
        texts.push(text)
      }
      if (texts.length)
        changes.push(put(chain.range, texts.join(this.newline + this.indent(chain.range.start))))
      else changes.push(put(this.whole(chain.range), ''))
    }
    for (const { id, range } of this.places) if (id === box) changes.push(put(this.whole(range), ''))
    if (box) changes.push(...this.forget(box))
    // The settings of an arrow with a name, `e1@{ … }`.
    for (const chain of this.chains)
      if (!plans.has(chain) && chain.parts.flat().every(({ name }) => arrows.has(name)))
        changes.push(put(this.whole(chain.range), ''))
    const order = this.arrows
      .map(({ id }) => id)
      .filter((id) => !arrows.has(id) && !moved.some((one) => one.id === id))
    if (lines.length) {
      const change = this.line(lines)
      changes.push(change)
      const before = order.filter((id) => this.isBefore(id, change.from)).length
      order.splice(before, 0, ...moved.map(({ id }) => id))
    }
    const places = new Map(order.map((id, i) => [id, i]))
    changes.push(...this.renumber((i) => (this.arrows[i] ? places.get(this.arrows[i].id) : i)))
    return this.edit(changes, (content) => {
      for (const { id, from, to } of moved) Object.assign(content.arrows[this.orderOf(id)], { from, to })
      content.arrows = order.map((id) => content.arrows[this.orderOf(id)])
      about.expect?.(content)
    })
  }

  // Puts boxes into other groups, where they are named. In the groups that they leave,
  // nothing names them any more, so their arrows are written outside.
  private rehouse(homes: ReadonlyMap<string, string>, fresh?: NewGroup) {
    const around = (home: string) =>
      home && home === fresh?.id ? [home, ...this.around(fresh.parent)] : this.around(home)
    const plans = new Map<Chain, Plan>()
    const moved: { id: string; from: string; to: string; sign: string }[] = []
    // How a box is written, with its text and its shape.
    const texts = new Map<string, string>()
    for (const chain of this.chains) {
      const nodes = chain.parts.flat()
      const boxes = new Set(
        nodes
          .map(({ name }) => name)
          .filter(
            (name) => chain.group && homes.has(name) && !around(homes.get(name)!).includes(chain.group),
          ),
      )
      if (!boxes.size) continue
      plans.set(chain, { boxes })
      for (const { name, range, nameRange } of nodes)
        if (boxes.has(name) && range.end > nameRange.end) texts.set(name, this.cut(range))
      for (const edge of chain.edges) {
        const { edgeId: id, from, to } = edge
        if (!boxes.has(from) && !boxes.has(to)) continue
        const sign = this.cut(edge.linkRange).trim()
        moved.push({ id, from, to, sign: isShared(chain, edge) ? sign.replace(/^[\w-]+@(?=\S)/, '') : sign })
      }
    }
    moved.sort((one, other) => this.orderOf(one.id) - this.orderOf(other.id))
    const isNamedIn = (id: string, fits: (group: string) => boolean) =>
      this.chains.some(
        (chain) =>
          fits(chain.group) &&
          !plans.get(chain)?.boxes?.has(id) &&
          chain.parts.flat().some(({ name }) => name === id),
      )
    const take = (id: string) => {
      const text = texts.get(id) ?? id
      texts.delete(id)
      return text
    }
    const inside = new Map<string, string[]>()
    for (const [id, home] of homes)
      if (home && (texts.has(id) || !isNamedIn(id, (group) => group === home)))
        inside.set(home, [...(inside.get(home) ?? []), take(id)])
    const lines = moved.map(({ from, to, sign }) => {
      const start = take(from)
      return `${start} ${sign} ${take(to)}`
    })
    for (const [id, home] of homes)
      if (
        !home &&
        (texts.has(id) ||
          (!isNamedIn(id, () => true) && !moved.some((one) => one.from === id || one.to === id)))
      )
        lines.push(take(id))
    const changes = [...inside].map(([home, lines]) =>
      fresh && home === fresh.id ? this.block(fresh, lines) : this.lineIn(home, lines),
    )
    return this.rewrite(plans, {
      ...{ moved, lines, changes },
      expect: ({ boxes, groups }) => {
        if (fresh) groups.set(fresh.id, { title: fresh.title, group: fresh.parent, rest: '' })
        for (const [id, home] of homes) boxes.get(id)!.group = home
      },
    })
  }

  // The lines about a box: `style A …`, `class A,B …` and `click A …`.
  private forget(box: string) {
    return this.others.flatMap(({ type, range, refs }) => {
      if (!refs?.includes(box) || !/^(?:Style|Class|Click)$/.test(type)) return []
      const [, word, names, rest] = /^(\s*\w+\s+)([^\s,]+(?:\s*,\s*[^\s,]+)*)([^]*)$/.exec(this.cut(range))!
      const left = names.split(/\s*,\s*/).filter((name) => name !== box)
      return left.length ? put(range, word + left.join(',') + rest) : put(this.whole(range), '')
    })
  }

  // `linkStyle 2` counts the arrows, so it follows when there are more or fewer.
  private renumber(place: (i: number) => number | undefined) {
    return this.others.flatMap(({ type, range }) => {
      if (type !== 'LinkStyle') return []
      const match = /^(\s*linkStyle\s+)(\d+(?:\s*,\s*\d+)*)([^]*)$/.exec(this.cut(range))
      if (!match) return []
      const [, word, numbers, rest] = match
      const before = numbers.split(/\s*,\s*/).map(Number)
      const after = before.map(place).filter((i) => i !== undefined)
      if (after.join() === before.join()) return []
      return after.length ? put(range, word + after.join(',') + rest) : put(this.whole(range), '')
    })
  }

  // A statement with its line, if there is nothing else on it.
  private whole({ start, end }: Range): Range {
    const from = this.lineStart(start),
      to = this.lineEnd(end)
    if (this.text.slice(from, start).trim() || this.text.slice(end, to).trim()) {
      const [more] = /^[ \t]*;?[ \t]*/.exec(this.text.slice(end))!
      return { start, end: end + more.length }
    }
    if (!from) return { start: from, end: Math.min(this.text.length, to + this.newline.length) }
    return { start: from - (this.text[from - 2] === '\r' ? 2 : 1), end: to }
  }

  // What is left of `A --> B & C --> D`, as one or more statements.
  private pieces({ parts, links, edges }: Chain, plan: Plan): Piece[] {
    const { boxes, gone, replace, ends } = plan
    const pieces: Piece[] = []
    const left = parts.map((part) => part.filter(({ name }) => !boxes?.has(name)))
    let now: Piece = { text: '', nodes: [], linked: false }
    const end = () => {
      if (now.nodes.length) pieces.push(now)
      now = { text: '', nodes: [], linked: false }
    }
    parts.forEach((part, i) => {
      const nodes = left[i]
      now.text +=
        nodes.length === part.length
          ? this.cut({ start: part[0].range.start, end: part.at(-1)!.range.end })
          : nodes.map(({ range }) => this.cut(range)).join(' & ')
      now.nodes.push(...nodes)
      const link = links[i]
      if (!link) return end()
      const stay = edges.filter(
        (edge) =>
          edge.linkRange.start === link.start &&
          edge !== gone &&
          !boxes?.has(edge.from) &&
          !boxes?.has(edge.to),
      )
      const whole = nodes.length * left[i + 1].length
      if (whole && stay.length === whole && !stay.some((edge) => replace?.has(edge))) {
        now.text += this.cut(link)
        now.linked = true
        return
      }
      end()
      const sign = this.cut(link)
        .trim()
        .replace(/^[\w-]+@/, '')
      for (const edge of stay) {
        const { from, to } = { ...edge, ...ends?.get(edge) }
        const text = `${from} ${replace?.get(edge) ?? sign} ${to}`
        pieces.push({ text, nodes: [{ name: from }, { name: to }], linked: true })
      }
    })
    return pieces
  }
}

/** What happens to one statement. */
interface Plan {
  /** The boxes that it doesn't name any more, nor their arrows. */
  boxes?: ReadonlySet<string>
  gone?: EdgePart
  replace?: Map<EdgePart, string>
  ends?: Map<EdgePart, { from?: string; to?: string }>
}
interface Piece {
  text: string
  nodes: { name: string; range?: Range; nameRange?: Range }[]
  /** Whether it has an arrow. */
  linked: boolean
}

interface NewGroup {
  id: string
  title: string
  parent: string
}
type NewBox = Box & { group?: string }
const shapeStart = ({ shape }: Box) => shapes[shape as Shape][0]
// Mermaid makes up a name for a group that has only a title.
const isNamed = (group: string) => !/^subGraph\d+$/.test(group)

const put = ({ start, end }: Range, insert: string): Change => ({ from: start, to: end, insert })
const tidy = (text: string) =>
  plain(
    written(text, true)
      .slice(1, -1)
      .replace(/#(\w+);/g, decoded),
  ).trim()
const decoded = (_: string, name: string) => (/^\d/.test(name) ? `&#${name};` : `&${name};`)
const isShared = (chain: Chain, { linkRange }: EdgePart) =>
  chain.edges.filter((one) => one.linkRange.start === linkRange.start).length > 1

const copy = ({ boxes, arrows, groups }: Content): Content => ({
  boxes: new Map([...boxes].map(([id, box]) => [id, { ...box }])),
  arrows: arrows.map((arrow) => ({ ...arrow })),
  groups: new Map([...groups].map(([id, group]) => [id, { ...group }])),
})
const listed = ({ boxes, arrows, groups }: Content) => {
  const values = (one: object) => Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1))
  // A name that Mermaid made up can be another one after a change.
  const called = (id: string) => (isNamed(id) ? id : 'the group ' + groups.get(id)?.title)
  const inside = <One extends { group: string }>(one: One) => values({ ...one, group: called(one.group) })
  return JSON.stringify([
    [...boxes.keys()].sort().map((id) => inside(boxes.get(id)!)),
    arrows.map(({ from, to, ...arrow }) => values({ ...arrow, from: called(from), to: called(to) })),
    [...groups].map(([id, group]) => [called(id), inside(group)].flat().join()).sort(),
  ])
}
const same = (one: Content, other: Content) => listed(one) === listed(other)

// A line that only says where a box is.
function placeOf({ children = [], range }: Statement, text: string): Place | undefined {
  const [{ name, nameRange, dataRange }] = children as unknown as NodePart[]
  if (children.length > 1 || !dataRange || nameRange.end !== dataRange.start) return
  const [, a, one, b, two] =
    /^@\{\s*([xy]):\s*(-?\d+)\s*,\s*([xy]):\s*(-?\d+)\s*\}$/.exec(
      text.slice(dataRange.start, dataRange.end),
    ) ?? []
  if (!a || a === b) return
  const [x, y] = a === 'x' ? [one, two] : [two, one]
  return { id: name, range, dataRange, x: Number(x), y: Number(y) }
}

function chainOf({ children = [], range }: Statement, group: string): Chain {
  const all = children as unknown as (NodePart | EdgePart)[]
  const nodes = all.filter((one) => one.type === 'Node'),
    edges = all.filter((one) => one.type === 'Edge')
  const links = [
    ...new Map(edges.map(({ linkRange }) => [linkRange.start, linkRange] as const)).values(),
  ].sort((a, b) => a.start - b.start)
  const parts = [...links, { start: Infinity }].map(({ start }, i) =>
    nodes.filter(({ range }) => range.start < start && range.start >= (links[i - 1]?.end ?? 0)),
  )
  return { range, group, edges, links, parts }
}

/** The code of a flowchart after a change. */
export const changed = (flow: Flowchart, { changes }: Edit) => applyChanges(flow.text, changes)
