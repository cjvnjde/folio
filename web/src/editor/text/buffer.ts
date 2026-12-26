import {
  ChangeSet,
  MapMode,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Text,
} from '@codemirror/state'
import { diff } from '@codemirror/merge'
import { invertedEffects } from '@codemirror/commands'
import type { Patch, SourceRange } from '../../markdown/passages'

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
  edit(changes: ChangeSet, doc: Text, endings?: string[], previousBreaks?: Map<number, string>) {
    if (!endings && this.newline === '\n' && !this.text.includes('\r')) return new BufferText(doc.toString())
    let start = 0,
      line = 0,
      result = ''
    // Joining a standalone CR directly to an LF would silently collapse
    // two editor lines into one file separator. Extend just the first break.
    function append(part: string) {
      if (part.startsWith('\n') && result.endsWith('\r')) result += '\n'
      result += part
    }
    changes.iterChanges((from, to, at, _b, inserted) => {
      const text = endings
        ? inserted.toString().replace(/\n/g, (_, offset: number) => {
            const ending = endings[line++] ?? this.newline
            // A grouped backspace can also remove the extended break itself.
            return previousBreaks?.get(at + offset) ?? ending
          })
        : inserted.sliceString(0, inserted.length, this.newline)
      append(this.text.slice(start, this.raw(from)))
      const previous = previousBreaks?.get(at - 1)
      if (previous === '\r' && result.endsWith('\r\n')) result = result.slice(0, -1)
      if (previous === '\r\n' && result.endsWith('\r')) result += '\n'
      append(text)
      start = this.raw(to)
    })
    append(this.text.slice(start))
    return new BufferText(result, this.newline)
  }
}

/**
 * The text of the file after a change, from whoever knows it byte by byte. It counts only
 * if it is the text that the editor then has: a rule may have added a change of its own.
 */
export const exact = StateEffect.define<BufferText>()
// CodeMirror's inverse changes contain LF only. Keep the separator of every
// removed line break and any adjacent CR that may have been extended to CRLF.
// Map the preceding character separately from the start of a deletion.
const adjacentBreak = StateEffect.define<{ at: number; ending: string }>({
  map({ at, ending }, changes) {
    return { at: changes.mapPos(Math.min(at, changes.length)), ending }
  },
})
// One effect for each break, so that breaks typed and deleted in the same undo
// step can't take each other's ending. It goes away with the break itself.
const removedBreak = StateEffect.define<{ at: number; ending: string }>({
  map({ at, ending }, changes) {
    const pos = changes.mapPos(Math.min(at, changes.length), 1, MapMode.TrackAfter)
    return pos === null ? undefined : { at: pos, ending }
  },
})
export const buffer = StateField.define<BufferText>({
  create: (state) => new BufferText(state.doc.toString()),
  update(value, tr) {
    const known = tr.effects.find((effect) => effect.is(exact))?.value
    if (known && normalize(known.text) === tr.newDoc.toString()) return known
    if (!tr.docChanged) return value
    const removed = tr.effects.filter((effect) => effect.is(removedBreak))
    const adjacent = tr.effects.filter((effect) => effect.is(adjacentBreak))
    if (!removed.length && !adjacent.length) return value.edit(tr.changes, tr.newDoc)
    removed.sort((a, b) => a.value.at - b.value.at)
    const endings = removed.map((effect) => effect.value.ending)
    const previousBreaks = new Map(adjacent.map(({ value }) => [value.at, value.ending]))
    return value.edit(tr.changes, tr.newDoc, endings, previousBreaks)
  },
  provide: (field) =>
    invertedEffects.of((tr) => {
      const source = tr.startState.field(field)
      const effects: StateEffect<unknown>[] = []
      const restoring = tr.effects.some((effect) => effect.is(adjacentBreak))
      tr.changes.iterChangedRanges((from, to) => {
        const start = source.raw(from)
        if (source.text[start - 1] === '\r') {
          effects.push(adjacentBreak.of({ at: from - 1, ending: '\r' }))
        } else if (restoring && source.text.endsWith('\r\n', start)) {
          effects.push(adjacentBreak.of({ at: from - 1, ending: '\r\n' }))
        }
        if (from === to) return
        for (const found of source.text.slice(start, source.raw(to)).matchAll(/\r\n?|\n/g))
          effects.push(removedBreak.of({ at: source.cm(start + found.index), ending: found[0] }))
      })
      return effects
    }),
})

// Text of the note as it is stored, between two positions of the editor.
export function passage(state: EditorState, start: number, end: number): SourceRange {
  const source = state.field(buffer),
    from = source.raw(start),
    to = source.raw(end)
  return { from, to, quote: source.text.slice(from, to) }
}

export function selection(state: EditorState): SourceRange | null {
  const main = state.selection.main
  return main.empty ? null : passage(state, main.from, main.to)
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
    const changes = base === current ? undefined : (snapshot?.changes ?? changesBetween(text, current.text))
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
