import type { Entry } from '../api'
import { canvasPath, sheetPath } from './fileTypes'
import { basename, noteName } from './paths'

/** The name of an entry as people see it: a note without its extension. */
export const label = (entry: Pick<Entry, 'kind' | 'path'>) =>
  entry.kind === 'note' ? noteName(entry.path) : basename(entry.path)

/** A name without the ending of a canvas or a sheet, where anyone sees what it is. */
export const withoutFormat = (name: string) => name.replace(canvasPath, '').replace(sheetPath, '')
/** The name of a page in its header. */
export const headerLabel = (entry: Pick<Entry, 'kind' | 'path'>) => withoutFormat(label(entry))

// Keep the icon in the portable filename, not in the note's Markdown.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function splitTitle(name: string) {
  if (/^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}]|[0-9#*]\uFE0F?\u20E3)/u.test(name)) {
    const icon = graphemes.segment(name).containing(0)!.segment
    if (name[icon.length] === ' ' && name.length > icon.length + 1)
      return { icon, title: name.slice(icon.length + 1) }
  }
  return { icon: '', title: name }
}

// The name of a new page isn't a title yet.
export const pageTitle = (name: string) => (/^Untitled(?: \(\d+\))?$/.test(name.trim()) ? '' : name.trim())
