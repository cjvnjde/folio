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

/** The size of a file as people read it. */
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

/** The start of a text, never with half of an emoji at its end. */
export const startOf = (text: string, length: number) => text.slice(0, length).replace(/[\ud800-\udbff]$/, '')

/** A text as a pattern that finds exactly this text. */
export const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
