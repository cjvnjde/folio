import { OnlyCode, plain } from './diagramCode'

// A sequence diagram in a note is Mermaid code, with every message, note and frame on a
// line of its own. Mermaid's own parser says which line that is, so one of them can change
// or move while all other lines stay as they are.

/** What writes a message, by its line and its ends. */
export const signs = {
  solid: { arrow: '->>', async: '-)', both: '<<->>', line: '->', cross: '-x' },
  dotted: { arrow: '-->>', async: '--)', both: '<<-->>', line: '-->', cross: '--x' },
} as const
export type Stroke = keyof typeof signs
export type End = keyof (typeof signs)['solid']

/** The frames around messages, and the word that starts another part of one. */
export const frames = { loop: '', alt: 'else', opt: '', par: 'and', critical: 'option', break: '' } as const
export type FrameKind = keyof typeof frames
export const isFrameKind = (kind: string): kind is FrameKind => Object.hasOwn(frames, kind)
/** Whether a frame can have more than one part. */
export const hasParts = (kind: string) => isFrameKind(kind) && !!frames[kind]

/* What Mermaid's parser gives, as far as it is used here. */
interface Range {
  start: number
  end: number
}
interface Statement {
  id: string
  type: string
  range: Range
  /** Of a frame or one of its parts, or the title of a box around people. */
  label?: string
  fragment?: string
  children?: Statement[]
  text?: string
  from: string
  to: string
  arrowRange: Range
  placement: Placement
  name: string
  nameRange: Range
  dataRange?: Range
  keyword: string
  alias?: { text: string; range: Range }
  create?: boolean
  visible?: boolean
  participant: string
  active: boolean
}
export interface ParsedSequence {
  ast: { children: Statement[] }
  model: { participants: { id: string; label: string; kind: string }[] }
}

/** Someone who takes part, or something. */
export interface Person {
  id: string
  label: string
  /** How they are drawn: `box`, `actor`, `database` and others. */
  kind: string
}
interface Declared {
  line: number
  part: Statement
  box?: Box
}
/** The lines of a box around some people. */
interface Box {
  first: number
  last: number
}

/** A line of the diagram, from top to bottom. */
interface Row {
  id: string
  /** Its place among all of them. */
  index: number
  line: number
  /** The first line that belongs to it: it can bring someone in. */
  first: number
  /** The frame that it is in, if any, and the part of that. */
  frame: string
  part: string
}
type Span = [from: number, to: number]
export interface Message extends Row {
  type: 'message'
  from: string
  to: string
  text: string
  stroke: Stroke
  end: End
  /** Whether a bar on the line of someone starts or ends with it. */
  mark: '' | '+' | '-'
  /** Where its parts are in its line. */
  at: Record<'from' | 'sign' | 'mark' | 'to' | 'text', Span>
}
type Placement = 'over' | 'left' | 'right'
export interface NotePlace {
  place: Placement
  people: string[]
}
export interface Note extends Row, NotePlace {
  type: 'note'
  text: string
}
/** The start of a frame, of another part of it, or its end. */
export interface Border extends Row {
  type: 'open' | 'section' | 'close'
  of: string
  text: string
  /** One of `frames`, or another one that only the code can choose. */
  kind: string
}
export type Token = Message | Note | Border
type New<Kind extends Row> = Omit<Kind, 'id' | 'index' | 'line' | 'first' | 'frame' | 'part'>

/** The code after a change, and the line that it was about. */
export interface Change {
  text: string
  focus: number
  /** The name in the code of someone that it was about, which can be another one than before. */
  id?: string
  /** Who has to be there after it, from left to right. */
  order?: string[]
}

const styles = (Object.keys(signs) as Stroke[]).flatMap((stroke) =>
  (Object.keys(signs[stroke]) as End[]).map((end) => ({ stroke, end, sign: signs[stroke][end] as string })),
)
const indentOf = (line: string) => /^\s*/.exec(line)![0]
const deeper = (line: string) => (line.trim() ? '  ' + line : line)
const lighter = (line: string) => line.replace(/^ {1,2}|^\t/, '')

const names: Record<string, string> = { '&': 'amp', '#': '35', ';': '59', '<': 'lt' }
/** Writes text so that Mermaid takes it as it is. */
const encode = (text: string) =>
  text
    .trim()
    // An ampersand is only special at the start of a code such as `&lt;`.
    .replace(/&(?=#?\w+;)|[#;<]/g, (sign) => `#${names[sign]};`)
    .replace(/^((?:no)?wrap):/i, '$1#58;')
    .replace(/\s*\n\s*/g, '<br>')

export const messageLine = (
  from: string,
  to: string,
  text = '',
  { stroke = 'solid', end = 'arrow' }: { stroke?: Stroke; end?: End } = {},
) => `${from}${signs[stroke][end]}${to}: ${encode(text)}`.trimEnd()
const noteLine = ({ place, people }: NotePlace) =>
  place === 'over' ? `over ${people.join(',')}` : `${place} of ${people[0]}`
const personLine = ({ id, label = '', kind = 'box' }: { id: string; label?: string; kind?: string }) =>
  (kind === 'actor' ? 'actor ' : 'participant ') +
  id +
  (kind === 'box' || kind === 'actor' ? '' : `@{ "type": "${kind}" }`) +
  (label && ` as ${encode(label)}`)

/** Takes out the end of a bar that Mermaid doesn't accept, because the bar starts later. */
export function withoutBar({ text, focus }: Change, line: number): Change {
  const lines = text.split('\n')
  if (/^\s*deactivate\b/.test(lines[line])) {
    lines.splice(line, 1)
    if (focus > line) focus--
  } else lines[line] = lines[line].replace(/((?:<<)?-[-x)>]*)-(?=\s*[^->\s])/, '$1')
  return { text: lines.join('\n'), focus }
}

interface Line {
  text: string
}
/** The lines of a diagram while they change. Each one keeps its place among the others. */
class Draft {
  readonly old: readonly Line[]
  private now: Line[]
  /** How many there are without the empty ones at the end. */
  private readonly filled: number

  constructor(lines: string[]) {
    this.old = lines.map((text) => ({ text }))
    this.now = [...this.old]
    this.filled = lines.findLastIndex((line) => line.trim()) + 1
  }
  lines(first: number, last = first) {
    return this.old.slice(first, last + 1)
  }
  cut(lines: Line[]) {
    this.now = this.now.filter((line) => !lines.includes(line))
    return lines
  }
  /** Puts lines before an old one with this number, or before the next one that is left. */
  put(lines: Line[], before: number) {
    const next = this.old.slice(before, this.filled).find((line) => this.now.includes(line))
    let at = next ? this.now.indexOf(next) : this.now.length
    if (!next) while (at && !this.now[at - 1].text.trim()) at--
    this.now.splice(at, 0, ...lines)
  }
  putBeside(line: Line, beside: Line, after: boolean) {
    this.now.splice(this.now.indexOf(beside) + Number(after), 0, line)
  }
  /** The lines from one to another, in any order. */
  between(one: Line, other: Line) {
    const ends = [one, other].map((line) => this.now.indexOf(line)).sort((a, b) => a - b)
    return this.now.slice(ends[0], ends[1] + 1)
  }
  placeOf = (line: Line) => this.now.indexOf(line)
  done(about?: Line): Change {
    return { text: this.now.map(({ text }) => text).join('\n'), focus: about ? this.placeOf(about) : -1 }
  }
}

/** A sequence diagram, and how its code can change. A slot is a place between two tokens. */
export class Sequence {
  /** From left to right. */
  readonly people: readonly Person[]
  readonly tokens: readonly Token[]
  private readonly lines: string[]
  private readonly declared = new Map<string, Declared>()
  /** The lines that start and end a bar by themselves. */
  private readonly bars: { line: number; who: string; active: boolean }[] = []
  private readonly numbering: { line: number; on: boolean }[] = []
  /** The lines with the links and other details of someone. */
  private readonly details: { line: number; who: string }[] = []
  /** Every place that names someone. */
  private readonly mentions: { who: string; line: number; at: Span }[] = []
  private header = 0

  constructor(
    readonly text: string,
    { ast, model }: ParsedSequence,
    private readonly focus = -1,
  ) {
    this.lines = text.split('\n')
    this.people = model.participants.map(({ id, label, kind }) => ({
      id,
      label: plain(label),
      kind: kind === 'participant' ? 'box' : kind,
    }))
    this.tokens = this.read(ast.children)
  }

  private read(statements: Statement[]) {
    const { text, lines } = this
    const starts = [0]
    for (const line of lines) starts.push(starts.at(-1)! + line.length + 1)
    const lineOf = (offset: number) => starts.findLastIndex((start) => start <= offset)
    const tokens: Token[] = []
    let first: number | undefined

    const walk = (parts: Statement[], frame = '', part = '', box?: Box) => {
      for (const one of parts) {
        const { type, id, range } = one
        const line = lineOf(range.start),
          last = lineOf(range.end - 1)
        const within = ({ start, end }: Range): Span => [start - starts[line], end - starts[line]]
        const add = (token: New<Message> | New<Note> | New<Border>, at = line) => {
          const row = { id, index: tokens.length, line: at, first: first ?? at, frame, part }
          tokens.push({ ...row, ...token })
          first = undefined
        }
        const isAlone =
          !lines[line].slice(0, range.start - starts[line]).trim() &&
          /^\s*;?\s*(?:%%.*)?$/.test(lines[last].slice(range.end - starts[last]))
        if (!isAlone && type !== 'Section')
          throw new OnlyCode('This diagram has several parts in one line. Change it in its code.')

        if (one.nameRange)
          this.mentions.push({ who: one.name ?? one.participant, line, at: within(one.nameRange) })
        for (const ref of one.children ?? [])
          if (ref.type === 'ParticipantRef')
            this.mentions.push({ who: ref.name, line, at: within(ref.range) })
        if (type === 'Header') this.header = line
        else if (type === 'Autonumber') this.numbering.push({ line, on: one.visible !== false })
        else if (type === 'Activation') this.bars.push({ line, who: one.participant, active: one.active })
        else if (/^(?:Links?|Properties|Details)$/.test(type))
          this.details.push({ line, who: one.participant })
        else if (type === 'Participant') {
          // These two belong to the message after them.
          if (one.create || one.keyword === 'destroy') first ??= line
          if (one.keyword !== 'destroy') this.declared.set(one.name, { line, part: one, box })
        } else if (type === 'Box') walk(one.children!, frame, part, { first: line, last })
        else if (type === 'Message') {
          const [from, to] = one.children!
          const written = text.slice(one.arrowRange.start, one.arrowRange.end)
          const sign = written.trim(),
            start = within(one.arrowRange)[0] + written.indexOf(sign)
          // Some arrows end with a minus of their own.
          const mark = sign.endsWith('+') ? '+' : /^(?:<<)?-.*-$/.test(sign) ? '-' : ''
          const ends = start + sign.length - mark.length
          const { stroke, end } = styles.find((one) => one.sign === sign.slice(0, ends - start)) ?? {
            stroke: sign.includes('--') ? 'dotted' : 'solid',
            end: 'arrow',
          }
          const after = within(to.range)[1]
          const gap = /^\s*:\s*(?:(?:no)?wrap:\s*)?/i.exec(lines[line].slice(after))?.[0].length ?? 0
          const at = {
            from: within(from.range),
            sign: [start, ends] satisfies Span,
            mark: [ends, ends + mark.length] satisfies Span,
            to: within(to.range),
            text: [after + gap, Math.max(after + gap, within(range)[1])] satisfies Span,
          }
          const said = plain(one.text ?? '')
          add({ type: 'message', from: one.from, to: one.to, text: said, stroke, end, mark, at })
        } else if (type === 'Note') {
          const people = one.children!.map(({ name }) => name)
          add({ type: 'note', place: one.placement, people, text: plain(one.text ?? '') })
        } else if (type === 'Fragment' || type === 'Rect') {
          const border = { of: id, text: plain(one.label ?? ''), kind: one.fragment ?? 'rect' }
          add({ type: 'open', ...border })
          walk(one.children!, id, id)
          first = undefined
          add({ type: 'close', ...border }, last)
        } else if (type === 'Section') {
          const { kind } = tokens.find((token) => token.id === frame) as Border
          add({ type: 'section', of: frame, text: plain(one.label ?? ''), kind })
          // It stands beside what comes after it.
          walk(one.children!, frame, id)
        }
      }
    }
    walk(statements)
    return tokens
  }

  /** A message, a note, a frame by its start, or another part of a frame. */
  readonly get = (id: string) => this.tokens.find((token) => token.id === id && token.type !== 'close')
  readonly person = (id: string) => this.people.find((one) => one.id === id)
  closeOf(id: string) {
    return this.tokens.find((token) => token.type === 'close' && token.of === id)!
  }
  /** The tokens of a message, a note or a whole frame. */
  span(id: string) {
    const token = this.get(id)!
    return token.type === 'open' ? this.tokens.slice(token.index, this.closeOf(id).index + 1) : [token]
  }
  /** The slot after a message, a note, a whole frame, or the start of a part. */
  after = (id: string) => this.span(id).at(-1)!.index + 1
  /** What the change before was about. */
  get focused() {
    return this.focus < 0
      ? undefined
      : this.tokens.find(({ line, type }) => line === this.focus && type !== 'close')
  }
  /** Whether the messages have numbers. */
  get isNumbered() {
    return this.numbering.some(({ on }) => on)
  }
  private message(id: string) {
    return this.get(id) as Message
  }
  private borders(id: string) {
    return this.tokens.filter((token) => 'of' in token && token.of === id)
  }

  /* Slots */

  private lineAt(slot: number, tokens: readonly Token[]) {
    const before = tokens.at(slot - 1)
    if (!slot || !before) return tokens.at(0)?.first ?? this.lines.length
    return this.lastLine(before) + 1
  }
  // The bars that start or end below a message stay with it.
  private lastLine({ type, line }: Token) {
    if (type === 'message') while (this.bars.some((bar) => bar.line === line + 1)) line++
    return line
  }
  private indentAt(slot: number, tokens: readonly Token[]) {
    const before = slot ? tokens[slot - 1] : undefined,
      next = tokens.at(slot)
    const own = (token: Token) => indentOf(this.lines[token.line])
    if (!before) return next ? own(next) : '  '
    if (before.type !== 'open' && before.type !== 'section') return own(before)
    return next && next.type !== 'section' && next.type !== 'close' ? own(next) : own(before) + '  '
  }
  /** The slots that a border of a frame can go to. Each part keeps something in it. */
  room({ index, type }: Border) {
    const rest = this.tokens.toSpliced(index, 1),
      slots = [index]
    const ends = (at: number, start: Border['type']) =>
      !rest[at] || ['section', start].includes(rest[at].type)
    const isFree = (slot: number) =>
      (type === 'close' || !ends(slot, 'close')) && (type === 'open' || !ends(slot - 1, 'open'))
    const past = (token: Token, other: 'open' | 'close') =>
      rest.findIndex((one) => one.type === other && 'of' in token && one.of === token.of)
    for (let at = index; !ends(at, 'close');) {
      at = rest[at].type === 'open' ? past(rest[at], 'close') + 1 : at + 1
      if (isFree(at)) slots.push(at)
    }
    for (let at = index; at && !ends(at - 1, 'open');) {
      at = rest[at - 1].type === 'close' ? past(rest[at - 1], 'open') : at - 1
      if (isFree(at)) slots.unshift(at)
    }
    return slots
  }

  /* Changes of one line */

  private rewrite(line: number, make: (text: string) => string) {
    const draft = new Draft(this.lines),
      [one] = draft.lines(line)
    one.text = make(one.text)
    return draft.done(one)
  }
  setMessage(id: string, wanted: Partial<Pick<Message, 'from' | 'to' | 'text' | 'stroke' | 'end'>>) {
    const { line, at, ...was } = this.message(id)
    return this.rewrite(line, (text) => {
      const put = ([from, to]: Span, value?: string) => {
        if (value !== undefined) text = text.slice(0, from) + value + text.slice(to)
      }
      const { stroke = was.stroke, end = was.end } = wanted
      // From right to left, so that the places before stay right.
      if (wanted.text !== undefined) {
        const said = encode(wanted.text)
        put(at.text, said && !/\s$/.test(text.slice(0, at.text[0])) ? ' ' + said : said)
      }
      put(at.to, wanted.to)
      put(at.sign, wanted.stroke || wanted.end ? signs[stroke][end] : undefined)
      put(at.from, wanted.from)
      return wanted.text === '' ? text.trimEnd() : text
    })
  }
  setNote(id: string, wanted: Partial<NotePlace> & { text?: string }) {
    return this.rewrite(this.get(id)!.line, this.noteText(id, wanted))
  }
  private noteText(id: string, wanted: Partial<NotePlace> & { text?: string }) {
    const { place, people } = { ...(this.get(id) as Note), ...wanted }
    return (line: string) => {
      const next = line.replace(
        /^(\s*note\s+)(.*?)(\s*:\s*(?:(?:no)?wrap:\s*)?)(.*)$/i,
        (_, note: string, where: string, colon: string, text: string) =>
          note +
          (wanted.place || wanted.people ? noteLine({ place, people }) : where) +
          colon +
          (wanted.text === undefined ? text : encode(wanted.text)),
      )
      return wanted.text === '' ? next.trimEnd() : next
    }
  }
  /** Names a frame, or a part of it. */
  setTitle(id: string, title: string) {
    return this.rewrite(this.get(id)!.line, (text) =>
      `${/^\s*\w+/.exec(text)![0]} ${encode(title)}`.trimEnd(),
    )
  }

  /* Changes of several lines */

  /** Takes frames away that a change leaves empty. */
  private clean(draft: Draft, tokens: readonly Token[]) {
    const isFull = (all: readonly Token[], id: string) => {
      const [from, to] = ['open', 'close'].map((type) =>
        all.findIndex((one) => one.type === type && 'of' in one && one.of === id),
      )
      return all.slice(from, to).some(({ type }) => type === 'message' || type === 'note')
    }
    for (const { type, id } of tokens)
      if (type === 'open' && isFull(this.tokens, id) && !isFull(tokens, id))
        for (const { line } of this.borders(id)) draft.cut(draft.lines(line))
  }
  insert(slot: number, text: string) {
    const draft = new Draft(this.lines),
      indent = this.indentAt(slot, this.tokens)
    const added = text.split('\n').map((line) => ({ text: indent + line }))
    draft.put(added, this.lineAt(slot, this.tokens))
    return draft.done(added[0])
  }
  addNote(slot: number, note: NotePlace) {
    return this.insert(slot, `Note ${noteLine(note)}: `)
  }
  /** Moves a message, a note or a frame to a slot between the others. A note can get another place. */
  move(id: string, slot: number, place?: NotePlace) {
    const moved = this.span(id),
      rest = this.tokens.filter((token) => !moved.includes(token))
    const [head] = moved,
      draft = new Draft(this.lines)
    const lines = draft.lines(head.first, this.lastLine(moved.at(-1)!))
    const about = lines[head.line - head.first]
    if (slot !== head.index) {
      const from = indentOf(about.text),
        to = this.indentAt(slot, rest)
      draft.cut(lines)
      for (const line of lines) if (line.text.startsWith(from)) line.text = to + line.text.slice(from.length)
      draft.put(lines, this.lineAt(slot, rest))
    }
    if (place) about.text = this.noteText(id, place)(about.text)
    this.clean(draft, rest.toSpliced(slot, 0, ...moved))
    return draft.done(about)
  }
  /** Moves the start or the end of a frame, or the line between two of its parts. */
  moveBorder({ index, line, type, of }: Border, slot: number) {
    const draft = new Draft(this.lines),
      [border] = draft.lines(line)
    if (slot !== index) {
      const rest = this.tokens.toSpliced(index, 1)
      // Its place before, to see what it passes.
      const was = { text: '' }
      draft.putBeside(was, border, true)
      draft.cut([border])
      draft.put([border], this.lineAt(slot, rest))
      const grows = (type === 'open') === draft.placeOf(border) < draft.placeOf(was)
      for (const one of draft.between(border, was))
        if (type !== 'section' && one !== border && one !== was)
          one.text = grows ? deeper(one.text) : lighter(one.text)
      draft.cut([was])
    }
    return draft.done(type === 'close' ? draft.old[this.get(of)!.line] : border)
  }
  setKind(id: string, kind: FrameKind) {
    const draft = new Draft(this.lines),
      [first, ...others] = this.borders(id).map(({ line }) => draft.old[line])
    first.text = first.text.replace(/\w+/, kind)
    for (const line of others.slice(0, -1))
      if (frames[kind]) line.text = line.text.replace(/\w+/, frames[kind])
      else draft.cut([line])
    return draft.done(first)
  }
  /** Adds another part to a frame, below the others. */
  addPart(id: string) {
    const { kind, line } = this.closeOf(id) as Border
    const draft = new Draft(this.lines),
      added = { text: indentOf(this.lines[line]) + frames[kind as FrameKind] }
    draft.put([added], line)
    return draft.done(added)
  }
  /** Takes away messages, notes, parts of frames, or whole frames. */
  remove(ids: string[]) {
    const draft = new Draft(this.lines),
      gone = ids.flatMap((id) => this.span(id))
    for (const token of gone) draft.cut(draft.lines(token.first, this.lastLine(token)))
    this.clean(
      draft,
      this.tokens.filter((token) => !gone.includes(token)),
    )
    return draft.done()
  }
  /** Takes a frame away and keeps what is in it. */
  unwrap(id: string) {
    const draft = new Draft(this.lines),
      own = this.borders(id)
    for (const line of draft.lines(own[0].line, own.at(-1)!.line)) line.text = lighter(line.text)
    for (const { line } of own) draft.cut(draft.lines(line))
    return draft.done()
  }
  /** Puts a frame around these, and around everything between them. */
  wrap(ids: string[], kind: FrameKind) {
    const chains = ids.map((id) => {
      const chain = [this.get(id)!]
      while (chain.at(-1)!.frame) chain.push(this.get(chain.at(-1)!.frame)!)
      return chain
    })
    // The innermost part of a frame that has all of them.
    const { part } = chains[0].find((one) =>
      chains.every((chain) => chain.some((other) => other.part === one.part)),
    )!
    const inside = chains
      .map((chain) => chain.find((one) => one.part === part)!)
      .sort((one, other) => one.index - other.index)
    const [first] = inside,
      end = Math.min(this.lines.length, this.lineAt(this.after(inside.at(-1)!.id), this.tokens))
    const draft = new Draft(this.lines),
      indent = indentOf(this.lines[first.line]),
      added = { text: indent + kind }
    for (const line of draft.lines(first.first, end - 1)) line.text = deeper(line.text)
    draft.put([{ text: indent + 'end' }], end)
    draft.put([added], first.first)
    return draft.done(added)
  }
  toggleNumbers() {
    const draft = new Draft(this.lines)
    for (const { line } of this.numbering) draft.cut(draft.lines(line))
    if (!this.isNumbered) draft.putBeside({ text: '  autonumber' }, draft.old[this.header], true)
    return draft.done()
  }

  /* Bars: someone works on a message until they answer. */

  toggleBar(id: string) {
    const draft = new Draft(this.lines),
      message = this.message(id),
      on = message.mark !== '+'
    const mark = ({ line, at }: Message, mark: Message['mark']) => {
      const [one] = draft.lines(line)
      one.text = one.text.slice(0, at.mark[0]) + mark + one.text.slice(at.mark[1])
    }
    const end = on ? this.answerTo(message) : this.endOf(message)
    mark(message, on ? '+' : '')
    if (end && 'at' in end) mark(end, on ? '-' : '')
    else if (end) draft.cut(draft.lines(end.line))
    else if (on) {
      const text = `${indentOf(this.lines[message.line])}deactivate ${message.to}`
      draft.put([{ text }], this.lineAt(this.tokens.length, this.tokens))
    }
    return draft.done(draft.old[message.line])
  }
  /** The reply, or else the next message from the one who got it. */
  private answerTo({ index, from, to }: Message) {
    const next = this.tokens
      .slice(index + 1)
      .filter((one) => one.type === 'message')
      .filter((one) => one.from === to && one.to !== to && one.mark !== '-')
    return next.find((one) => one.to === from) ?? next.at(0)
  }
  /** Where the bar ends that starts with a message. */
  private endOf({ line, to }: Message) {
    const messages = this.tokens.filter((one) => one.type === 'message')
    let open = 1
    for (const one of [...messages, ...this.bars].sort((a, b) => a.line - b.line)) {
      if (one.line <= line) continue
      if ('who' in one ? one.who === to && !one.active : one.mark === '-' && one.from === to) open--
      else if ('who' in one ? one.who === to : one.mark === '+' && one.to === to) open++
      if (!open) return one
    }
  }

  /* People */

  /**
   * The lines of everyone. Who is only named in messages gets a line too, because their
   * place depends on that otherwise.
   */
  private everyone(own?: { id: string; line: string }) {
    const draft = new Draft(this.lines)
    let line = this.top
    const people = this.people.map(({ id }) => {
      const declared = this.declared.get(id)
      if (declared && !declared.part.create) line = (declared.box?.last ?? declared.line) + 1
      if (declared) return { id, line: draft.old[declared.line], box: declared.box }
      const added = { text: '  ' + (id === own?.id ? own.line : personLine({ id })) }
      draft.put([added], line)
      return { id, line: added, box: undefined }
    })
    return { draft, people }
  }
  private get top() {
    let line = this.header + 1
    while (this.numbering.some((one) => one.line === line)) line++
    return line
  }
  /** Puts the line of someone between those of two others. */
  private place(
    { draft, people }: ReturnType<Sequence['everyone']>,
    one: Line,
    index: number,
    others = people,
  ) {
    const left = others.at(index - 1),
      right = others.at(index)
    if (!index || !left) {
      if (!right) draft.put([one], this.top)
      else draft.putBeside(one, right.box ? draft.old[right.box.first] : right.line, false)
    } else if (left.box && left.box !== right?.box) draft.putBeside(one, draft.old[left.box.last], true)
    else draft.putBeside(one, left.line, true)
  }
  /** A name in the code that nobody has. */
  private get freeId() {
    const names = [
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
      Array.from({ length: 300 }, (_, i) => `P${i + 1}`),
    ].flat()
    return names.find((name) => !this.person(name))!
  }
  /** Adds someone between the others, and gives their name in the code. */
  addPerson(index: number, person: Partial<Person>): Change & { id: string } {
    const id = this.freeId
    const all = this.everyone()
    const beside = (all.people[index - 1] ?? all.people[index])?.line.text
    const added = { text: (beside ? indentOf(beside) : '  ') + personLine({ ...person, id }) }
    this.place(all, added, index)
    return { ...all.draft.done(), id }
  }
  movePerson(id: string, index: number): Change {
    if (this.people[index]?.id === id) return { text: this.text, focus: -1 }
    const all = this.everyone()
    const own = all.people.find((one) => one.id === id)!
    all.draft.cut([own.line])
    this.place(
      all,
      own.line,
      index,
      all.people.filter((one) => one !== own),
    )
    const order = this.people.map((one) => one.id).filter((one) => one !== id)
    return { ...all.draft.done(), order: order.toSpliced(index, 0, id) }
  }
  /** Changes the label or the shape of someone, and gives their name in the code. */
  setPerson(id: string, wanted: Partial<Pick<Person, 'label' | 'kind'>>): Change & { id: string } {
    const now = this.person(id)
    if (now && /\s/.test(id)) return this.shorten({ ...now, ...wanted })
    const declared = this.declared.get(id)
    if (!declared) return { ...this.everyone({ id, line: personLine({ ...wanted, id }) }).draft.done(), id }
    const { line, part } = declared
    const within = (offset: number) => offset - part.range.start + indentOf(this.lines[line]).length
    const change = this.rewrite(line, (text) => {
      const { alias } = part
      if (wanted.label !== undefined) {
        const end = within(part.range.end)
        text = alias
          ? text.slice(0, within(alias.range.start)) +
            encode(wanted.label) +
            text.slice(within(alias.range.end))
          : `${text.slice(0, end)} as ${encode(wanted.label)}${text.slice(end)}`
      }
      if (wanted.kind) {
        const end = within((part.dataRange ?? part.nameRange).end)
        const start = indentOf(text) + (part.create ? 'create ' : '')
        // The label can be in what is written about the shape.
        const label = part.alias || now?.label === id ? '' : now?.label
        text = start + personLine({ id, label, kind: wanted.kind }) + text.slice(end)
      }
      return text
    })
    return { ...change, focus: -1, id }
  }
  /**
   * Gives someone a short name in the code. Mermaid takes no label and no shape for one with
   * spaces: `participant Web App as Shop` is someone else.
   */
  private shorten({ id: old, label, kind }: Person): Change & { id: string } {
    const id = this.freeId
    const declared = this.declared.get(old)
    const own = personLine({ id, label, kind })
    const draft = declared ? new Draft(this.lines) : this.everyone({ id: old, line: own }).draft
    // From right to left, so that the places before stay right.
    const mentions = this.mentions.filter(({ who }) => who === old).sort((a, b) => b.at[0] - a.at[0])
    for (const { line, at } of mentions) {
      const one = draft.old[line]
      const part = line === declared?.line ? declared.part : undefined
      one.text = part
        ? indentOf(one.text) + (part.create ? 'create ' : '') + own + one.text.slice(at[1])
        : one.text.slice(0, at[0]) + id + one.text.slice(at[1])
    }
    return { ...draft.done(), id }
  }
  /** Takes someone away, with their messages and their part in notes. */
  removePerson(id: string) {
    const draft = new Draft(this.lines),
      own = this.declared.get(id)
    if (own) draft.cut(draft.lines(own.line))
    const isGone = (token: Token) =>
      token.type === 'message'
        ? token.from === id || token.to === id
        : token.type === 'note' && token.people.every((one) => one === id)
    for (const token of this.tokens)
      if (isGone(token)) draft.cut(draft.lines(token.first, this.lastLine(token)))
      else if (token.type === 'note' && token.people.includes(id)) {
        const [line] = draft.lines(token.line)
        line.text = this.noteText(token.id, { people: token.people.filter((one) => one !== id) })(line.text)
      }
    for (const { line, who } of [...this.bars, ...this.details]) if (who === id) draft.cut(draft.lines(line))
    this.clean(
      draft,
      this.tokens.filter((token) => !isGone(token)),
    )
    return draft.done()
  }
}
