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
import { matches, type Patch, type SourceRange } from '../../markdown/passages'
import { beside } from './beside'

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

function normalize(text: string) {
  return text.replace(/\r\n?/g, '\n')
}

type Hunk = { from: number; to: number; insert: string }

function splitLines(text: string) {
  const lines: string[] = []
  const offsets: number[] = []
  let at = 0
  while (at < text.length) {
    const nl = text.indexOf('\n', at)
    const end = nl < 0 ? text.length : nl + 1
    offsets.push(at)
    lines.push(text.slice(at, end))
    at = end
  }
  offsets.push(text.length)
  return { lines, offsets }
}

/**
 * Splits a multi-line replacement at unchanged line boundaries without breaking apart
 * ordinary single-line edits. Also narrows a pure prefix/suffix insertion or deletion
 * at a line break (e.g. "body" -> "body\n\n# New").
 */
function lineDiff(a: string, b: string): Hunk[] {
  if (a === b) return []
  if (!a || !b) return [{ from: 0, to: a.length, insert: b }]
  const sa = splitLines(a),
    sb = splitLines(b)
  const ids = new Map<string, number>()
  let next = 0
  const encode = (lines: string[]) => {
    let out = ''
    for (const line of lines) {
      let code = ids.get(line)
      if (code === undefined) {
        if (next === 0xd800) next = 0xe000
        if (next > 0xffff) return null
        code = next++
        ids.set(line, code)
      }
      out += String.fromCharCode(code)
    }
    return out
  }
  const ea = encode(sa.lines),
    eb = encode(sb.lines)
  if (ea === null || eb === null) return [{ from: 0, to: a.length, insert: b }]
  return diff(ea, eb, { scanLimit: 500, timeout: 35 }).map((c) => {
    const from = sa.offsets[c.fromA],
      to = sa.offsets[c.toA]
    const insert = b.slice(sb.offsets[c.fromB], sb.offsets[c.toB])
    const old = a.slice(from, to)
    if (!old || !insert) return { from, to, insert }
    if (insert.startsWith(old) && insert[old.length] === '\n')
      return { from: to, to, insert: insert.slice(old.length) }
    if (insert.endsWith(old) && insert[insert.length - old.length - 1] === '\n')
      return { from, to: from, insert: insert.slice(0, insert.length - old.length) }
    if (old.startsWith(insert) && old[insert.length] === '\n')
      return { from: from + insert.length, to, insert: '' }
    if (old.endsWith(insert) && old[old.length - insert.length - 1] === '\n')
      return { from, to: to - insert.length, insert: '' }
    return { from, to, insert }
  })
}

const rawSlice = (buf: BufferText, from: number, to: number) => buf.text.slice(buf.raw(from), buf.raw(to))

function sameBreak(rawA: BufferText | undefined, rawB: BufferText | undefined, posA: number, posB: number) {
  if (!rawA || !rawB) return true
  if (
    rawA.newline === '\n' &&
    rawB.newline === '\n' &&
    !rawA.text.includes('\r') &&
    !rawB.text.includes('\r')
  )
    return true
  return rawSlice(rawA, posA, posA + 1) === rawSlice(rawB, posB, posB + 1)
}

/**
 * Slides pure insertions and deletions onto the rightmost line boundary inside their
 * identical-result window, so a diff doesn't split a heading mark like "# " or encroach
 * on the blank line of a collapsed section above.
 */
function alignHunks(a: string, b: string, hunks: Hunk[], rawA?: BufferText, rawB?: BufferText): Hunk[] {
  const out: Hunk[] = []
  let delta = 0
  for (let i = 0; i < hunks.length; i++) {
    const h = hunks[i]
    const min = out.length ? out[out.length - 1].to : 0
    const max = i + 1 < hunks.length ? hunks[i + 1].from : a.length
    const prevDelta = delta
    delta += h.insert.length - (h.to - h.from)
    let next = h
    if (h.from === h.to && h.insert.length > 0) {
      const len = h.insert.length
      const same = (pa: number, pb: number) =>
        a[pa] === b[pb] && (a[pa] !== '\n' || sameBreak(rawA, rawB, pa, pb))
      let lo = h.from,
        hi = h.from
      while (lo > min && same(lo - 1, lo - 1 + prevDelta + len)) lo--
      while (hi < max && same(hi, hi + prevDelta)) hi++
      for (let p = hi; p >= lo; p--) {
        if ((p === 0 || a[p - 1] === '\n') && b[p + prevDelta + len - 1] === '\n') {
          next = { from: p, to: p, insert: b.slice(p + prevDelta, p + prevDelta + len) }
          break
        }
      }
    } else if (h.from < h.to && h.insert.length === 0) {
      const len = h.to - h.from
      const same = (p1: number, p2: number) =>
        a[p1] === a[p2] && (a[p1] !== '\n' || sameBreak(rawA, rawA, p1, p2))
      let lo = h.from,
        hi = h.from
      while (lo > min && same(lo - 1, lo - 1 + len)) lo--
      while (hi + len < max && same(hi, hi + len)) hi++
      for (let p = hi; p >= lo; p--) {
        if ((p === 0 || a[p - 1] === '\n') && a[p + len - 1] === '\n') {
          next = { from: p, to: p + len, insert: '' }
          break
        }
      }
    }
    out.push(next)
  }
  return out
}

function unchangedBreaksMatch(
  current: BufferText,
  source: BufferText,
  fromA: number,
  fromB: number,
  oldLen: number,
  hunks: Hunk[],
) {
  let prevA = 0,
    prevB = 0
  for (const h of hunks) {
    const gap = h.from - prevA
    if (
      gap > 0 &&
      rawSlice(current, fromA + prevA, fromA + h.from) !==
        rawSlice(source, fromB + prevB, fromB + prevB + gap)
    )
      return false
    prevA = h.to
    prevB += gap + h.insert.length
  }
  const tail = oldLen - prevA
  return (
    tail <= 0 ||
    rawSlice(current, fromA + prevA, fromA + oldLen) === rawSlice(source, fromB + prevB, fromB + prevB + tail)
  )
}

export function changesBetween(before: string, after: string) {
  const a = normalize(before),
    b = normalize(after)
  const raw = diff(a, b, { scanLimit: 500, timeout: 35 }).map((c) => ({
    from: c.fromA,
    to: c.toA,
    insert: b.slice(c.fromB, c.toB),
  }))
  return ChangeSet.of(alignHunks(a, b, raw), a.length)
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
    const changes = base === current ? undefined : snapshot?.changes
    const mapped: Patch[] = []
    let end = 0,
      result = '',
      last = -1
    for (const patch of patches.toSorted((a, b) => a.from - b.from)) {
      const { quote } = patch
      let { replacement } = patch
      if (!matches(text, patch) || /[\uD800-\uDFFF]/u.test(replacement) || replacement.includes('\0'))
        return null
      let { from, to } = patch
      const a = base.cm(from),
        b = base.cm(to)
      let touched = false
      changes?.iterChangedRanges((start, stop) => {
        if (a === b ? start <= a && stop >= b : start < b && stop > a) touched = true
      })
      if (!quote && base !== current && (touched || !changes)) {
        const place = beside(base, current, from, replacement, changes ?? changesBetween(text, current.text))
        if (!place) return null
        from = to = place.at
        replacement = place.text
      } else if (changes) {
        if (touched) return null
        from = current.raw(changes.mapPos(a, 1))
        to = current.raw(changes.mapPos(b, -1))
      } else if (base !== current) {
        // Nobody followed the changes, and a comparison can take the start of a new paragraph
        // for the start of this one. Words that are there only once are the same ones.
        if (!unique(text, quote) || !unique(current.text, quote)) return null
        from = current.text.indexOf(quote)
        to = from + quote.length
      }
      if (from < end || from === last || !matches(current.text, { from, to, quote })) return null
      result += current.text.slice(end, from) + replacement
      mapped.push({ from, to, quote, replacement })
      last = from
      end = to
    }
    result += current.text.slice(end)
    if (result === current.text) return null
    const source = new BufferText(result, current.newline)
    const docNorm = normalize(current.text),
      resultNorm = normalize(result)
    const hunks: Hunk[] = []
    let rawShift = 0
    for (const p of mapped) {
      const fromA = current.cm(p.from),
        toA = current.cm(p.to)
      const fromB = source.cm(p.from + rawShift)
      rawShift += p.replacement.length - (p.to - p.from)
      const oldNorm = normalize(p.quote),
        newNorm = normalize(p.replacement)
      if (oldNorm === newNorm) {
        hunks.push({ from: fromA, to: toA, insert: newNorm })
        continue
      }
      const sub = lineDiff(oldNorm, newNorm)
      const keepSplit =
        (!p.quote.includes('\r') && !p.replacement.includes('\r')) ||
        unchangedBreaksMatch(current, source, fromA, fromB, oldNorm.length, sub)
      if (keepSplit) {
        for (const h of sub) hunks.push({ from: fromA + h.from, to: fromA + h.to, insert: h.insert })
      } else {
        hunks.push({ from: fromA, to: toA, insert: newNorm })
      }
    }
    const edits = alignHunks(docNorm, resultNorm, hunks, current, source)
    return { mapped, edits, source }
  }
}
