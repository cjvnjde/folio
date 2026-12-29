import type { Document, Frame } from '../api'

// A stretch of a note's source, with the text it had when it was taken.
// Offsets count UTF-16 units.
export interface SourceRange {
  from: number
  to: number
  quote: string
}
/**
 * What a message points at: a part of a note, or of a file. That one has no place in a note, and
 * no words if it is a picture or a detail of one.
 */
export interface Quoted extends SourceRange {
  /** The note that it is in, unless that is the one of the chat. */
  note?: string
  file?: string
  /** The page of a PDF. */
  page?: number
  /** Where it is in a table, or the IDs of the shapes of a canvas. */
  place?: string
  /** The detail of the page or the picture. */
  frame?: Frame
  /** It is seen rather than read: a picture, a detail or shapes. */
  image?: boolean
}
/** What tells a part of a chat from its others. Images have numbers of their own. */
export const partKey = ({ id, image }: { id: number; image?: boolean }) =>
  `${image ? 'image' : 'quote'}:${id}`
export interface Patch extends SourceRange {
  replacement: string
}

// Offsets refer to exact UTF-16 source, not rendered text or CodeMirror's LF view.
export function boundary(text: string, at: number) {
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

/** The note that a part of a chat is in, with the ID of the note or the key of the chat. */
export const noteOfPart = ({ file, note }: Quoted, chat: string) => (file ? undefined : (note ?? chat))

/** Whether a part of the note is still where it was. One of a file has no place in it. */
export const isThere = (text: string, part: Quoted) => !!part.file || matches(text, part)

/** A part where its words are now, if the note has them only once. */
export function findAgain<T extends Quoted>(text: string, part: T): T {
  if (isThere(text, part)) return part
  const from = text.indexOf(part.quote)
  if (from < 0 || text.indexOf(part.quote, from + 1) > 0) return part
  return { ...part, from, to: from + part.quote.length }
}

/** The parts of a chat, with those of the open note where their words are now. */
export const findParts = <T extends Quoted>(
  parts: T[],
  chat: string,
  open?: Pick<Document, 'id' | 'text'>,
): T[] =>
  open ? parts.map((part) => (noteOfPart(part, chat) === open.id ? findAgain(open.text, part) : part)) : parts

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
