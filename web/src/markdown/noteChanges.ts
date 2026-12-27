import { encodeValue, properties, propertyPatches, type Field, type PropertyType } from './properties'
import { inlineYAML } from './yaml'

// Changes that a view makes in the text of a note, open or not. Each one touches the value or
// the checkbox that the view showed, and nothing else in the note.

/** The note doesn't have what the view showed any more, so nothing was changed. */
export class Outdated extends Error {
  constructor() {
    super('This note has changed. The view now shows what is in it.')
  }
}

export interface Value {
  type: PropertyType
  value: string
}

/** A property of a note as it is written there, without the tags in the text. */
export const storedValue = (text: string, name: string): Value | undefined =>
  properties(text).fields.find((field) => field.name === name)

/** Gives a property another value, if it still has the one that was `seen`. */
export function withProperty(text: string, name: string, seen: string, { type, value }: Value) {
  const { fields, end } = properties(text)
  const before = fields.find((field) => field.name === name)
  if ((before?.value ?? '') !== seen) throw new Outdated()
  if (!before && !value) return text
  // A number or a date has to have a value, so none is an empty text.
  const field: Field = { name, type: value || type === 'List' ? type : 'Text', value }
  const patches = propertyPatches(text, [
    ...fields.map((other) => ({ ...(other === before ? field : other), was: other.name })),
    ...(before ? [] : [field]),
  ])
  // Only the value is written, or the line of a new property. The other patches tidy up
  // keys that the view didn't show, such as one with spaces around it.
  const [from, to] = before ? [before.from, before.to] : [end, end]
  const { replacement } = patches.find((patch) => patch.from === from && patch.to === to) ?? {}
  if (replacement === undefined) return text
  const encoded = encodeValue(field)
  const at = replacement.lastIndexOf(encoded)
  return (
    text.slice(0, from) +
    replacement.slice(0, at) +
    asWritten(field) +
    replacement.slice(at + encoded.length) +
    text.slice(to)
  )
}

/** Takes a property out of the note, if it still has the value that was `seen`. */
export function withoutProperty(text: string, name: string, seen: string) {
  const { fields } = properties(text)
  const before = fields.find((field) => field.name === name)
  if (before?.value !== seen) throw new Outdated()
  const rest = fields.filter((other) => other !== before).map((other) => ({ ...other, was: other.name }))
  // Without any others, the whole header goes.
  const { from, to } = propertyPatches(text, rest).find(
    (patch) => patch.from <= before.start && patch.to >= before.end,
  )!
  return text.slice(0, from) + text.slice(to)
}

// Like the owner would write it, without quotes that it doesn't need.
function asWritten(field: Field) {
  if (field.type === 'List') return inlineYAML(JSON.parse(encodeValue(field)))
  return field.type === 'Text' || field.type === 'Date' ? inlineYAML(field.value) : encodeValue(field)
}

export interface Task {
  /** Where its checkbox starts. */
  at: number
  /** The text behind the checkbox. */
  label: string
  done: boolean
}

/** What is behind a checkbox, on the same line. */
export const taskLabel = (text: string, from: number) =>
  text
    .slice(from, from + 512)
    .split(/[\r\n]/, 1)[0]
    .trim()

/** Ticks a task or takes the tick away, if the task is still in its place. */
export function withTask(text: string, { at, label, done }: Task, tick: boolean) {
  const [box, mark] = /^\[([ xX]?)\]/.exec(text.slice(at, at + 3)) ?? []
  if (box === undefined || /x/i.test(mark) !== done || taskLabel(text, at + box.length) !== label)
    throw new Outdated()
  return tick === done ? text : text.slice(0, at + 1) + (tick ? 'x' : ' ') + text.slice(at + box.length - 1)
}
