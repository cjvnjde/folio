import { isMap, isScalar, isSeq, parseDocument, visit } from 'yaml'
import type { Pair } from 'yaml'
import { inlineYAML } from '../../markdown/yaml'
import type { Change, Span } from '../text/textChanges'

// Some blocks have their settings as YAML in the note, such as a dynamic view or a chart.
// This reads them, and changes single ones in the text.

export type Plain = string | number | boolean

export const isPlain = (value: unknown): value is Plain =>
  ['string', 'number', 'boolean'].includes(typeof value)

/** Names in a sentence: “a, b or c”. */
export const either = (names: readonly string[]) => `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`

/** The YAML is valid, but written in a way that single settings can't be changed in it. */
export const unusual = () => new Error('This can only be changed in its source.')

function parse(text: string) {
  const doc = parseDocument(text, { logLevel: 'silent', prettyErrors: false })
  const [error] = doc.errors
  if (!error) return doc
  const line = text.slice(0, error.pos[0]).split('\n').length
  const bracket = /end with a ([\]}])$/.exec(error.message)?.[1]
  const reason = bracket
    ? `Add the missing “${bracket}”`
    : error.code === 'DUPLICATE_KEY'
      ? 'This setting is there twice'
      : error.message
  throw new Error(`Line ${line} is not valid YAML. ${reason}.`)
}

/**
 * Reads YAML with one of these settings on each line. The error of one that can't be read
 * says what to correct.
 */
export function readYaml(text: string, names: readonly string[], example: string): Map<unknown, unknown> {
  const doc = parse(text)
  visit(doc, {
    Alias(_, { source }) {
      throw new Error(`Write out what “*${source}” stands for.`)
    },
  })
  const found: unknown = doc.toJS({ mapAsMap: true, maxAliasCount: 0 })
  if (!(found instanceof Map)) throw new Error(`Write one setting on each line, such as “${example}”.`)
  const unknown = [...found.keys()].map((key) => String(key)).find((key) => !names.includes(key))
  if (unknown !== undefined) throw new Error(`“${unknown}” is not a setting. Use ${either(names)}.`)
  return found
}

type Written = Plain | string[] | Record<string, Plain>

function spanOf(node: unknown): Span {
  if (!isScalar(node) || !node.range) throw unusual()
  return { from: node.range[0], to: node.range[1] }
}
// Where a value ends, without a comment after it.
function endOf(value: unknown) {
  if (!isMap(value) && !isSeq(value)) return spanOf(value).to
  if (value.flow) return value.range![1]
  return spanOf(isMap(value) ? value.items.at(-1)?.value : value.items.at(-1)).to
}

/** Collects the changes that new settings need in the YAML, and leaves the rest as it is. */
export class YamlEditing {
  readonly changes: Change[] = []
  private readonly newline: string
  private readonly pairs: Pair[]

  constructor(private readonly text: string) {
    this.newline = /\r?\n/.exec(text)?.[0] ?? '\n'
    const { contents } = parse(text)
    if (!isMap(contents) || contents.flow) throw unusual()
    this.pairs = contents.items
    visit(contents, {
      Node(_, node) {
        if (node.tag || ('anchor' in node && node.anchor)) throw unusual()
        if (isScalar(node) && node.type?.startsWith('BLOCK')) throw unusual()
      },
    })
    for (const { key } of this.pairs) if (this.lead(spanOf(key).from).trim()) throw unusual()
  }

  private lineStart(at: number) {
    return this.text.lastIndexOf('\n', at - 1) + 1
  }
  // Where a line ends, without its line break.
  private lineEnd(at: number) {
    const [line] = /^[^\r\n]*/.exec(this.text.slice(at))!
    return at + line.length
  }
  // What is on the line in front of this place.
  private lead(at: number) {
    return this.text.slice(this.lineStart(at), at)
  }
  private put(from: number, to: number, insert: string) {
    if (this.text.slice(from, to) !== insert) this.changes.push({ from, to, insert })
  }
  // The line break in front goes too, or the one after the first line.
  private removeLines({ from, to }: Span) {
    const start = this.lineStart(from),
      end = this.lineEnd(to)
    if (start) this.put(start - this.newline.length, end, '')
    else this.put(start, Math.min(this.text.length, end + this.newline.length), '')
  }
  private find(name: string) {
    return this.pairs.find(({ key }) => isScalar(key) && key.value === name)
  }
  has(name: string) {
    return !!this.find(name)
  }

  /** Writes a setting in place of the value it has, or on a new line at the end. */
  set(name: string, value: Written) {
    const pair = this.find(name)
    const text = inlineYAML(value)
    if (!pair) {
      const end = this.text.trimEnd().length
      const indent = this.lead(spanOf(this.pairs[0].key).from)
      return this.put(end, end, `${this.newline}${indent}${name}: ${text}`)
    }
    const { key, value: node } = pair
    const colon = this.text.indexOf(':', spanOf(key).to) + 1
    if ((isMap(node) || isSeq(node)) && node.range) {
      if (node.flow) return this.put(node.range[0], node.range[1], text)
      // The value has lines of its own. The first line can have a comment.
      const first = this.text.slice(colon, this.lineStart(node.range[0])).trimEnd()
      return this.put(colon, this.lineEnd(endOf(node)), ` ${text}${first}`)
    }
    const { from, to } = spanOf(node)
    if (from < to) return this.put(from, to, text)
    // There is no value yet, but there can be a comment.
    this.put(colon, colon, ' ' + text)
  }

  /** Takes a setting away. The YAML needs at least one, so the only one is emptied. */
  remove(name: string, empty: '' | [] | Record<string, never>) {
    const pair = this.find(name)
    if (!pair) return
    if (this.pairs.length === 1) return this.set(name, empty)
    this.removeLines({ from: spanOf(pair.key).from, to: endOf(pair.value) })
  }

  // Takes some items out of a list or a map, and gives the ones that stay.
  private take(items: Span[], goes: (index: number) => boolean, flow: boolean) {
    const last = items.findLastIndex((_, i) => !goes(i))
    items.forEach((item, i) => {
      if (!goes(i)) return
      if (!flow) this.removeLines(item)
      // Each one goes with the comma after it. The last ones take the one in front.
      else if (i < last) this.put(item.from, items[i + 1].from, '')
      else if (i === last + 1) this.put(items[last].to, items.at(-1)!.to, '')
    })
    return items.filter((_, i) => !goes(i))
  }
  private append({ from, to }: Span, texts: string[], flow: boolean) {
    const at = flow ? to : this.lineEnd(to)
    const lead = flow ? ', ' : this.newline + this.lead(from)
    this.put(at, at, texts.map((text) => lead + text).join(''))
  }

  /** Writes a list. What was in it already keeps its quotes, and its comment. */
  list(name: string, wanted: string[]) {
    if (!wanted.length) return this.remove(name, [])
    const node = this.find(name)?.value
    if (!isSeq(node) || !node.items.length) return this.set(name, wanted)
    const flow = !!node.flow
    const items = node.items.map((item) => {
      const { from, to } = spanOf(item)
      if (flow) return { from, to, item }
      if (!/^[ \t]*-[ \t]+$/.test(this.lead(from))) throw unusual()
      return { from, to: from + this.text.slice(from, this.lineEnd(to)).trimEnd().length, item }
    })
    const left = [...items]
    const texts = wanted.map((one) => {
      const at = left.findIndex(
        ({ item }) => isScalar<Plain | null>(item) && String(item.value ?? '') === one,
      )
      if (at < 0) return inlineYAML(one)
      const [{ from, to }] = left.splice(at, 1)
      return this.text.slice(from, to)
    })
    const gone = new Set(left.slice(0, Math.max(0, items.length - wanted.length)))
    // The texts go into the places that stay, in their order.
    const places = this.take(items, (i) => gone.has(items[i]), flow)
    places.forEach(({ from, to }, i) => this.put(from, to, texts[i]))
    this.append(places.at(-1)!, texts.slice(places.length), flow)
  }

  /** Writes a map. What stays the same in it is left alone. */
  map(name: string, wanted: Map<string, Plain>) {
    if (!wanted.size) return this.remove(name, {})
    const node = this.find(name)?.value
    const nameOf = ({ key }: Pair) => (isScalar(key) ? String(key.value) : '')
    if (!isMap(node) || !node.items.some((item) => wanted.has(nameOf(item))))
      return this.set(name, Object.fromEntries(wanted))
    const { items } = node
    const flow = !!node.flow
    const spans = items.map(({ key, value }) => ({ from: spanOf(key).from, to: spanOf(value).to }))
    if (!flow && spans.some(({ from }) => this.lead(from).trim())) throw unusual()
    const places = this.take(spans, (i) => !wanted.has(nameOf(items[i])), flow)
    const added = new Map(wanted)
    for (const item of items) {
      const value = wanted.get(nameOf(item))
      added.delete(nameOf(item))
      if (value === undefined || (isScalar(item.value) && item.value.value === value)) continue
      const { from, to } = spanOf(item.value)
      this.put(from, to, inlineYAML(value))
    }
    const texts = [...added].map(([one, value]) => inlineYAML({ [one]: value }).slice(1, -1))
    this.append(places.at(-1)!, texts, flow)
  }
}
