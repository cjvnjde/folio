import type { Text } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { enclosing, isRaw } from './nodes'

// A footnote has a marker in the text, such as "[^1]", and its own text on a line that
// starts with "[^1]:". Further lines of that text are indented. The grammar reads the
// markers, but it takes the text for a paragraph, or for the address of a link when it
// is one word.

/** The text of a footnote. */
export interface Footnote {
  label: string
  /** Where its marker starts. */
  from: number
  /** Where the text starts. */
  start: number
  to: number
  /** The marks of the quote around it, in front of each line. */
  prefix: string
  /** The lines as they are read, and as they are written. The first starts at `start`. */
  lines: { text: string; raw: string }[]
}

/** A marker in the text. */
export interface FootnoteMarker {
  label: string
  from: number
  to: number
}

const definition = /^([ \t>]*)\[\^([^\s[\]]+)\]:[ \t]*/
const isShown = (tree: Tree, pos: number) => !enclosing(tree.resolveInner(pos, 1), isRaw)
const sameLabel = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

// The paragraph or the like that starts at a position, and what holds it.
function paragraph(tree: Tree, pos: number) {
  const names = /^(?:Paragraph|LinkReference)$/
  const parent = enclosing(tree.resolveInner(pos, 1), (name) => names.test(name))?.parent
  return parent ? `${parent.name} ${parent.from}` : null
}

function readText(tree: Tree, doc: Text, at: number): Footnote {
  const first = doc.lineAt(at)
  const [head, lead, label] = definition.exec(first.text)!
  const prefix = /^(?:[ \t]*>)*/.exec(lead)![0]
  const start = first.from + head.length
  const lines = [{ text: first.text.slice(head.length), raw: first.text.slice(head.length) }]
  const holder = paragraph(tree, at)
  let to = first.to
  let blank: typeof lines = []
  for (let n = first.number + 1; n <= doc.lines; n++) {
    const line = doc.line(n)
    if (!line.text.startsWith(prefix) || definition.test(line.text)) break
    const rest = line.text.slice(prefix.length).replace(prefix && /^ /, '')
    if (!rest.trim()) {
      blank.push({ text: '', raw: line.text })
      continue
    }
    // A line that is not indented goes on with the paragraph above it.
    const goesOn = !blank.length && paragraph(tree, line.to - rest.trimStart().length) === holder
    if (!goesOn && !/^(?: {4}|\t)/.test(rest)) break
    lines.push(...blank, { text: rest.replace(/^(?: {1,4}|\t)/, ''), raw: line.text })
    blank = []
    to = line.to
  }
  return { label, from: first.from + lead.length, start, to, prefix, lines }
}

/** The texts of all footnotes, in the order of the note. */
export function footnoteTexts(tree: Tree, doc: Text) {
  const found: Footnote[] = []
  for (const { index, 1: lead } of doc.toString().matchAll(new RegExp(definition, 'gm')))
    if (isShown(tree, index + lead.length)) found.push(readText(tree, doc, index + lead.length))
  return found
}

/** The text that a marker leads to. */
export const footnoteText = (tree: Tree, doc: Text, label: string) =>
  footnoteTexts(tree, doc).find((one) => sameLabel(one.label, label))

/** Whether the marker that starts here is the one in front of a footnote's text. */
export function startsText(doc: Text, from: number) {
  const line = doc.lineAt(from)
  return definition.exec(line.text)?.[1].length === from - line.from
}

/** Whether another marker ends right at a position. */
export function followsMarker(doc: Text, pos: number) {
  const line = doc.lineAt(pos)
  return /\[\^[^\s[\]]+\]$/.test(line.text.slice(0, pos - line.from))
}

/** The markers in the text, all of them or those with the same label. */
export function footnoteMarkers(tree: Tree, doc: Text, label?: string) {
  const found: FootnoteMarker[] = []
  for (const { index: from, 0: mark, 1: name } of doc.toString().matchAll(/\[\^([^\s[\]]+)\]/g))
    if ((!label || sameLabel(name, label)) && isShown(tree, from) && !startsText(doc, from))
      found.push({ label: name, from, to: from + mark.length })
  return found
}

/** The next number that no footnote has. */
export function nextNumber(tree: Tree, doc: Text) {
  const labels = [...footnoteTexts(tree, doc), ...footnoteMarkers(tree, doc)].map(({ label }) => label)
  return Math.max(0, ...labels.filter((label) => /^\d{1,9}$/.test(label)).map(Number)) + 1
}
