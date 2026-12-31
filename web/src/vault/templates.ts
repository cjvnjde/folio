import dayjs from 'dayjs'
import advancedFormat from 'dayjs/plugin/advancedFormat'
import isoWeek from 'dayjs/plugin/isoWeek'
import timezone from 'dayjs/plugin/timezone'
import utc from 'dayjs/plugin/utc'
import weekOfYear from 'dayjs/plugin/weekOfYear'
import weekYear from 'dayjs/plugin/weekYear'
import { isCollection, parseDocument, visit, type Scalar } from 'yaml'
import { markdownSupport } from '../markdown/grammar'
import { htmlImages } from '../markdown/htmlImages'
import { keepsBlanks, templateNotes } from './noteFolders'
import { dirname, linkPath, relative } from './paths'
import { isProject } from './projects'
import { byName, folded } from '../lib/text'
import { bodyStart, properties, propertyPatches, type Field } from '../markdown/properties'
import type { Document, Entry } from '../api'

// Week numbers, years and time zones for formats such as {{date:[Week] W}}.
// internal/templates has the same rules for the assistant and MCP.
for (const plugin of [utc, timezone, advancedFormat, isoWeek, weekOfYear, weekYear]) dayjs.extend(plugin)

type ReadNote = (id: string) => Promise<Pick<Document, 'text'>>

// A template is an ordinary note in the folder Templates at the root of the vault.
export const { has: isTemplate, notes: templates, path: templateFolder } = templateNotes

export interface Values {
  // Empty while the page has no title of its own.
  title: string
  now?: Date
}
const automatic = /\{\{[ \t]*(date|time|title)[ \t]*(?::[ \t]*([^{}\r\n]*[^{}\s])[ \t]*)?\}\}/gi
const formats: Record<string, string> = { date: 'YYYY-MM-DD', time: 'HH:mm' }

function fill(text: string, { title, now }: Values, write = (_kind: string, value: string) => value) {
  return text.replace(automatic, (all, name: string, format: string | undefined) => {
    const kind = name.toLowerCase()
    if (kind === 'title') return title ? write(kind, title) : all
    return write(kind, dayjs(now).format(format ?? formats[kind]))
  })
}

const plainValue = /^\p{L}[\p{L}\p{N} _-]*$/u
// What ends text without quotes in YAML, or makes something else of it. In a list
// with brackets, a few more characters do.
const needsQuotes =
  // oxlint-disable-next-line no-control-regex
  /^[\s,[\]{}#&*!|>'"%@`]|^[-?:](?:\s|$)|:(?:\s|$)|\s#|\s$|[\x00-\x1f\x7f]/
const needsFlowQuotes = /[,[\]{}]/
// Where a value goes in the header, while YAML tells what is around it.
const mark = /\uE000(\d+)\uE001/g

// Fills in the properties of a template, and leaves the other blanks empty. A title
// can have any characters, so what is around a blank decides how its value is written.
function fillHeader(header: string, given: Values) {
  const values: { text: string; written: string; title: boolean }[] = []
  header = withoutBlanks(
    fill(header, given, (kind, text) => {
      values.push({ text, written: text, title: kind === 'title' })
      return `\uE000${values.length - 1}\uE001`
    }),
  )
  const put = (text: string, write: (value: (typeof values)[number]) => string) =>
    text.replace(mark, (all, at: string) => (values[+at] ? write(values[+at]) : all))
  const { start, end } = properties(header)
  const texts: { node: Scalar<string>; flow: boolean }[] = []
  visit(parseDocument(header.slice(start, end), { logLevel: 'silent' }), {
    Scalar(_, node, path) {
      if (typeof node.value === 'string')
        texts.push({
          node: node as Scalar<string>,
          flow: path.some((around) => isCollection(around) && !!around.flow),
        })
    },
  })
  for (const { node, flow } of texts) {
    if (node.type !== 'PLAIN') {
      put(node.value, (value) => {
        if (node.type === 'QUOTE_DOUBLE') value.written = JSON.stringify(value.text).slice(1, -1)
        else if (node.type === 'QUOTE_SINGLE') value.written = value.text.replaceAll("'", "''")
        return ''
      })
      continue
    }
    // A title that is the whole value stays text, also if it is a number or a date.
    let only = false
    const filled = put(node.value, (value) => {
      only = value.title && /^\uE000\d+\uE001$/.test(node.value)
      return value.text
    })
    if (
      filled !== node.value &&
      ((only && !plainValue.test(filled)) ||
        needsQuotes.test(filled) ||
        (flow && needsFlowQuotes.test(filled)))
    )
      header = header.replace(node.value, () => JSON.stringify(filled))
  }
  return put(header, (value) => value.written)
}
// Properties have no place to select, so a blank there leaves an empty value.
const withoutBlanks = (header: string) => header.replace(/[ \t]*(["']?)\{\{[^{}\r\n]+\}\}\1/g, '')

const folderField = (text: string) => properties(text).fields.find((field) => field.name === 'folder')

// The folders whose new notes start from a template, without slashes around them.
function folders(text: string) {
  // Text around a blank isn't YAML yet.
  const field = folderField(withoutBlanks(text.slice(0, bodyStart(text))))
  if (!field?.value.trim()) return []
  return (field.type === 'List' ? field.value.split(',') : [field.value]).map((path) =>
    folded(path.trim().replace(/^\/+|\/+$/g, '')),
  )
}

// The properties and the text of a template with everything filled in that
// Folio knows. Where its own notes go stays with the template.
export function fillTemplate(text: string, values: Values) {
  text = text.replace(/^\uFEFF/, '')
  const start = bodyStart(text)
  let header = start ? fillHeader(text.slice(0, start), values) : '',
    body = fill(text.slice(start), values)
  // The other properties are worth more than the title.
  if (properties(header).error) {
    const untitled = fillHeader(text.slice(0, start), { ...values, title: '' })
    if (!properties(untitled).error) header = untitled
  }
  const own = header && folderField(header)
  if (own) header = header.slice(0, own.start) + header.slice(own.end)
  if (header && !properties(header).keys.size) {
    header = ''
    body = body.replace(/^(?:[ \t]*(?:\r\n?|\n))+/, '')
  }
  return { header, body }
}

// Adds a template's properties to a note. Its own values stay, and lists get
// the new items.
export function headerChanges(text: string, header: string) {
  if (!header) return []
  if (!bodyStart(text))
    return [{ from: 0, to: 0, insert: header + '\n' + (/^\s*(?:\n|$)/.test(text) ? '' : '\n') }]
  const { fields, keys, error } = properties(text)
  if (error) return []
  const items = (field: Field) => field.value.split(/,\s*/).filter(Boolean)
  const merged: Field[] = fields.map(({ name, type, value }) => ({ name, type, value }))
  for (const { name, type, value } of properties(header).fields) {
    const own = merged.find((field) => field.name === name)
    if (!own) {
      if (!keys.has(name)) merged.push({ name, type, value })
    } else if (!own.value) Object.assign(own, { type, value })
    else if (own.type === 'List' && type === 'List') {
      const known = new Set(items(own).map((item) => item.toLowerCase()))
      const added = items({ name, type, value }).filter((item) => !known.has(item.toLowerCase()))
      if (added.length) own.value = [...items(own), ...added].join(', ')
    }
  }
  return propertyPatches(text, merged).map(({ from, to, replacement }) => ({ from, to, insert: replacement }))
}

// Text copied to another folder keeps its relative links working.
export function relocate(text: string, from: string, to: string) {
  if (dirname(from) === dirname(to)) return text
  const edits: { from: number; to: number; insert: string }[] = []
  const move = (start: number, end: number, target: string) => {
    if (/^(?:[a-z][a-z\d+.-]*:|[/#?])|\{\{/i.test(target)) return
    const path = linkPath(target, false, from)?.path
    if (path)
      edits.push({ from: start, to: end, insert: relative(to, path) + (/[?#].*$/.exec(target)?.[0] ?? '') })
  }
  markdownSupport.language.parser.parse(text).iterate({
    enter({ name, from: start, to: end, node }) {
      if (name !== 'URL' || !/^(?:Link|Image|LinkReference)$/.test(node.parent?.name ?? '')) return
      const angle = text[start] === '<' ? 1 : 0
      move(start + angle, end - angle, text.slice(start + angle, end - angle))
    },
  })
  for (const image of htmlImages(text)) move(image.start, image.end, image.src)
  return edits
    .sort((a, b) => b.from - a.from)
    .reduce((result, edit) => result.slice(0, edit.from) + edit.insert + result.slice(edit.to), text)
}

export async function readTemplate(entry: Entry, path: string, read: ReadNote) {
  return relocate((await read(entry.id)).text, entry.path, path)
}

// What a new note at this path starts with: the template of its folder, or of
// the closest folder around it. A project note is about the folder, so it starts empty.
// A slow connection doesn't hold back the page.
export async function newNote(path: string, title: string, entries: Entry[], read: ReadNote) {
  if (keepsBlanks(path) || isProject({ kind: 'note', path })) return ''
  const parent = folded(`${dirname(path)}/`)
  const found: { depth: number; entry: Entry; text: string }[] = []
  const reads = templates(entries).map(async (entry) => {
    const { text } = await read(entry.id)
    for (const folder of folders(text))
      if (!folder || parent.startsWith(folder + '/')) found.push({ depth: folder.length, entry, text })
  })
  await Promise.race([Promise.allSettled(reads), new Promise((resolve) => setTimeout(resolve, 2000))])
  const [best] = found.sort((a, b) => b.depth - a.depth || byName(a.entry.path, b.entry.path))
  if (!best) return ''
  const { header, body } = fillTemplate(relocate(best.text, best.entry.path, path), { title })
  return header + body
}
