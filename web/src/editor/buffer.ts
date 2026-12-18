import {
  ChangeSet,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Text,
} from '@codemirror/state'
import { diff } from '@codemirror/merge'
import type { Patch, Range } from '../types'

// CodeMirror counts a line break as one position. The vault, thread and AI
// coordinates count UTF-16 units of the exact file, including both CR and LF.
export class BufferText {
  private readonly crlf: number[] = []
  readonly newline: string
  constructor(
    readonly text: string,
    fallback = '\n',
  ) {
    this.newline = /\r\n?|\n/.exec(text)?.[0] ?? fallback
    for (let i = text.indexOf('\r\n'); i !== -1; i = text.indexOf('\r\n', i + 2)) this.crlf.push(i)
  }
  private count(pos: number, normalized: boolean) {
    let lo = 0,
      hi = this.crlf.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.crlf[mid] - (normalized ? mid : 0) < pos) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  raw(pos: number) {
    return pos + this.count(pos, true)
  }
  cm(pos: number) {
    return pos - this.count(pos, false)
  }
  edit(changes: ChangeSet, doc: Text) {
    if (this.newline === '\n' && !this.text.includes('\r')) return new BufferText(doc.toString())
    let start = 0,
      result = ''
    changes.iterChanges((from, to, _a, _b, inserted) => {
      result +=
        this.text.slice(start, this.raw(from)) + inserted.sliceString(0, inserted.length, this.newline)
      start = this.raw(to)
    })
    return new BufferText(result + this.text.slice(start), this.newline)
  }
}

export const exact = StateEffect.define<BufferText>()
export const buffer = StateField.define<BufferText>({
  create: (state) => new BufferText(state.doc.toString()),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(exact)) return effect.value
    return tr.docChanged ? value.edit(tr.changes, tr.newDoc) : value
  },
})

export function selection(state: EditorState): Range | null {
  const main = state.selection.main
  if (main.empty) return null
  const source = state.field(buffer),
    from = source.raw(main.from),
    to = source.raw(main.to)
  return { from, to, quote: source.text.slice(from, to) }
}

export function normalize(text: string) {
  return text.replace(/\r\n?/g, '\n')
}

export function changesBetween(before: string, after: string) {
  const a = normalize(before),
    b = normalize(after)
  return ChangeSet.of(
    diff(a, b, { scanLimit: 500, timeout: 35 }).map((c) => ({
      from: c.fromA,
      to: c.toA,
      insert: b.slice(c.fromB, c.toB),
    })),
    a.length,
  )
}

function boundary(text: string, pos: number) {
  return (
    Number.isSafeInteger(pos) &&
    pos >= 0 &&
    pos <= text.length &&
    !(text[pos - 1] === '\r' && text[pos] === '\n') &&
    !(/[\uD800-\uDBFF]/.test(text.charAt(pos - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(pos)))
  )
}

function unique(text: string, quote: string) {
  return quote.length > 0 && text.indexOf(quote) === text.lastIndexOf(quote)
}

// Remember positions, not document copies, across local typing. Snapshots are
// captured by getText before a request and again when constructing its inverse.
export class Snapshots {
  private tracked = new Map<string, { base: BufferText; changes?: ChangeDesc }>()
  capture(source: BufferText) {
    this.tracked.delete(source.text)
    if (this.tracked.size >= 24) this.tracked.delete(this.tracked.keys().next().value!)
    this.tracked.set(source.text, { base: source })
    return source.text
  }
  update(changes: ChangeSet, remote: boolean) {
    // A remote diff isn't an authoritative mapping for repeated phrases.
    if (remote) this.tracked.clear()
    else if (!changes.empty)
      for (const snapshot of this.tracked.values()) {
        snapshot.changes = snapshot.changes?.composeDesc(changes) ?? changes.desc
      }
  }
  prepare(text: string, patches: Patch[], current: BufferText) {
    if (!patches.length) return null
    const snapshot = this.tracked.get(text)
    const base = text === current.text ? current : (snapshot?.base ?? new BufferText(text))
    const changes =
      base === current ? undefined : (snapshot?.changes ?? changesBetween(text, current.text))
    const mapped: Patch[] = []
    let end = 0,
      result = '',
      last = -1
    for (const patch of patches.toSorted((a, b) => a.from - b.from)) {
      const { quote, replacement } = patch
      if (
        !boundary(text, patch.from) ||
        !boundary(text, patch.to) ||
        patch.from > patch.to ||
        text.slice(patch.from, patch.to) !== quote ||
        /[\uD800-\uDFFF]/u.test(replacement) ||
        replacement.includes('\0')
      )
        return null
      let { from, to } = patch
      if (changes) {
        if (!snapshot && (!unique(text, quote) || !unique(current.text, quote))) return null
        const a = base.cm(from),
          b = base.cm(to)
        let touched = false
        changes.iterChangedRanges((start, stop) => {
          if (a === b ? start <= a && stop >= b : start < b && stop > a) touched = true
        })
        if (touched) return null
        from = current.raw(changes.mapPos(a, 1))
        to = current.raw(changes.mapPos(b, -1))
      }
      if (from < end || from === last || from > to || current.text.slice(from, to) !== quote) return null
      result += current.text.slice(end, from) + replacement
      mapped.push({ from, to, quote, replacement })
      last = from
      end = to
    }
    result += current.text.slice(end)
    if (result === current.text) return null
    const edits = mapped.map((p) => ({
      from: current.cm(p.from),
      to: current.cm(p.to),
      insert: p.replacement,
    }))
    return { mapped, edits, source: new BufferText(result, current.newline) }
  }
}
