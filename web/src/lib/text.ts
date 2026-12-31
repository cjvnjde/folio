const mark = '\uFEFF'

/**
 * The text of a file. A byte order mark at its start is no part of it, and `encode` puts it
 * back. Fails for anything but UTF-8, because saving would damage what can't be read.
 */
export function decode(bytes: ArrayBuffer) {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (cause) {
    throw new Error('Folio can’t show this file, because its text is not in UTF-8.', { cause })
  }
  const marked = text.startsWith(mark)
  return { text: marked ? text.slice(1) : text, marked }
}

export const encode = (text: string, marked: boolean) => new Blob([marked ? mark : '', text])

/** A number with the marks between its thousands that the owner is used to. */
export const count = (number: number) => number.toLocaleString()

/** The size of a file as people read it. */
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

/** The start of a text, never with half of an emoji at its end. */
export const startOf = (text: string, length: number) => text.slice(0, length).replace(/[\ud800-\udbff]$/, '')

/** A short key for a text. Two texts can have the same one, only that this is very rare. */
export function hash(text: string) {
  let value = 0x811c9dc5
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193)
  return (value >>> 0).toString(36)
}

/** A text as a pattern that finds exactly this text. */
export const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

/**
 * The same for two texts that look the same. A name or a text from a Mac can have a "u"
 * with a separate mark where another one has the letter "ü". Never write it into a note.
 */
export const oneForm = (text: string) => text.normalize('NFC')
/** The same for two names that differ only in capital letters or in the form of an accent. */
export const folded = (text: string) => oneForm(oneForm(text).toLowerCase())

const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
/** The order of names in a list: "Trip 9" comes before "Trip 10". */
export const byName = compare

/** Markdown without the backslashes that keep its symbols as they are. */
export const withoutEscapes = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1')
