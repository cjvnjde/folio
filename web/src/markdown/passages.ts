import type { Document } from '../api'

// A stretch of a note's source, with the text it had when it was taken.
// Offsets count UTF-16 units.
export interface SourceRange {
  from: number
  to: number
  quote: string
}
/** What a message quotes: a part of the note, or words of a file. Those have no place in the note. */
export interface Quoted extends SourceRange {
  file?: string
  /** The page of a PDF. */
  page?: number
}
export interface Patch extends SourceRange {
  replacement: string
}

// Offsets refer to exact UTF-16 source, not rendered text or CodeMirror's LF view.
function boundary(text: string, at: number) {
  return (
    Number.isInteger(at) &&
    at >= 0 &&
    at <= text.length &&
    !(text[at - 1] === '\r' && text[at] === '\n') &&
    !(text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff)
  )
}

export function matches(text: string, range: SourceRange) {
  return (
    boundary(text, range.from) &&
    boundary(text, range.to) &&
    range.from <= range.to &&
    text.slice(range.from, range.to) === range.quote
  )
}

export function scope({ from, to, quote }: SourceRange): SourceRange {
  return { from, to, quote }
}

export function anchor(doc: Document, range: SourceRange) {
  const { text } = doc
  const start = Math.max(0, range.from - 64)
  const end = Math.min(text.length, range.to + 64)
  return {
    ...scope(range),
    documentId: doc.id,
    baseRevision: doc.revision,
    prefix: text.slice(boundary(text, start) ? start : start + 1, range.from),
    suffix: text.slice(range.to, boundary(text, end) ? end : end - 1),
    visible:
      range.quote
        .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/(\*\*|__|~~|`+)(.+?)\1/g, '$2')
        .replace(/\s+/g, ' ')
        .trim() || range.quote,
  }
}
