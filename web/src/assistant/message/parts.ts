import { parser } from '@lezer/markdown'
import type { Entry, Passage } from '../../api'
import type { EditorHandle } from '../../editor/types'
import { findAgain, matches, partKey, type Quoted } from '../../markdown/passages'
import { pageName } from '../../vault/fileTypes'
import { codeAt } from './codeAt'
import type { PromptDraft } from './drafts'

// A part is what a message points at: a quote, which is words of the note or of a file, or an
// image, which is a picture or a detail of one. Each of the two has numbers of its own, which are
// the same in the whole chat. A part goes along with a message as long as it has a preview above
// it. A label in the text only says where it is meant.

export const partLimit = 16

type Numbered = Pick<Passage, 'id' | 'image'>
/** The label of a part, as a message and an answer have it in their text. A person sees "@quote 2". */
export const partLabel = (part: Numbered) => `@${partKey(part)}`
export const partName = (part: Numbered) => partLabel(part).replace(':', ' ')

// Until December 2026, only words could be a part. A label was "@selection:2".
const label = String.raw`@(quote|image|selection):([1-9]\d*)(?![\p{L}\p{N}_/])`
const named = (kind: string, id: string) => ({ id: Number(id), image: kind === 'image' })
const labels = new RegExp(String.raw`(?<![\p{L}\p{N}_@/])${label}`, 'gu')
const atStart = new RegExp(`^${label}`, 'u')
export const startsLabel = (text: string) => atStart.test(text)

/** A text with its labels as a person reads them. */
export const withNames = (text: string) =>
  text.replace(labels, (_, kind: string, id: string) => partName(named(kind, id)))

/** The labels in some text that stand for one of these parts. The last one with a label counts. */
function labelsIn(text: string, parts: Passage[]) {
  const found: { from: number; to: number; passage: Passage }[] = []
  if (!parts.length || !text.includes('@')) return found
  for (const match of text.matchAll(labels)) {
    const key = partKey(named(match[1], match[2]))
    const passage = parts.findLast((part) => partKey(part) === key)
    if (passage) found.push({ from: match.index, to: match.index + match[0].length, passage })
  }
  return found
}

/** The same in Markdown. A label in an example of code stands for nothing. */
export function partMentions(text: string, parts: Passage[] = []) {
  const found = labelsIn(text, parts)
  if (!found.length) return found
  const tree = parser.parse(text)
  return found.filter(({ from }) => !codeAt(tree, from + 1))
}

/** Whether two parts are the same place in a note or in a file. */
export function samePart(a: Quoted, b: Quoted) {
  const places = ['from', 'quote', 'note', 'file', 'page', 'place'] as const
  const same = places.every((key) => a[key] === b[key])
  const [one, other] = [a.frame, b.frame]
  return (
    same &&
    (one === other ||
      (!!one &&
        !!other &&
        (['x', 'y', 'width', 'height'] as const).every((side) => one[side] === other[side])))
  )
}

const sameNumber = (a: Numbered, b: Numbered) => partKey(a) === partKey(b)
const nextNumber = (parts: Passage[], image = false) =>
  Math.max(0, ...parts.filter((part) => !!part.image === image).map(({ id }) => id)) + 1

/** Adds a part to those of a message. One that the chat has already keeps its number. */
export function addPart(range: Quoted, passages: Passage[] = [], chat: Passage[] = []) {
  const here = passages.find((one) => samePart(one, range))
  if (here) return { passage: here, passages }
  const known = chat.findLast((one) => samePart(one, range))
  const { from, to, quote, note, file, page, place, frame } = range
  const image = !!file && (range.image || !quote)
  const id =
    known && !passages.some((one) => sameNumber(one, known))
      ? known.id
      : nextNumber([...chat, ...passages], image)
  const passage: Passage = {
    id,
    ...(image && { image }),
    from,
    to,
    quote,
    ...(note && { note }),
    ...(file && { file, page, place, frame }),
  }
  return { passage, passages: [...passages, passage] }
}

/**
 * A message whose parts have no number that one of the others has for another place. If one of them
 * needs another number, all that are new count on from the others.
 */
export function renumber<T extends PromptDraft>(message: T, others: Passage[] = []): T {
  const { text, passages = [] } = message
  const known = (part: Passage) => others.findLast((one) => samePart(one, part))
  const fits = (part: Passage) =>
    known(part)?.id === part.id || (!known(part) && !others.some((one) => sameNumber(one, part)))
  if (passages.every(fits)) return message
  const taken = [...others]
  const numbers = new Map<Passage, Passage>()
  for (const part of passages) {
    const next = { ...part, id: known(part)?.id ?? nextNumber(taken, part.image) }
    taken.push(next)
    numbers.set(part, next)
  }
  const renamed = partMentions(text, passages).reduceRight(
    (text, { from, to, passage }) => text.slice(0, from) + partLabel(numbers.get(passage)!) + text.slice(to),
    text,
  )
  return { ...message, text: renamed, passages: [...numbers.values()] }
}

/**
 * What becomes of a message when its text changes: a label that comes back or is pasted brings its
 * part along, if one of the known ones has it.
 */
export function retyped(passages: Passage[] = [], text: string, known: Passage[]) {
  const missing = new Set(
    partMentions(text, [...known, ...passages])
      .map(({ passage }) => passage)
      .filter((one) => !passages.some((other) => sameNumber(other, one))),
  )
  return { text, passages: missing.size ? [...passages, ...missing] : passages }
}

/** The parts of two messages in one. */
export function joinParts(first: Passage[] = [], second: Passage[] = []) {
  const all = [...first, ...second.filter((part) => !first.some((one) => sameNumber(one, part)))]
  return all.length ? all : undefined
}

/**
 * Shows a part in the open note, or in the file that it is from. A picture that the note doesn't have is
 * shown `large`, if there is one of it to enlarge.
 */
export function showPart(
  editor: EditorHandle | null,
  part: Quoted,
  onError: (message: string) => void,
  large?: () => boolean,
) {
  const { file, page, quote, place, frame } = part
  if (file) {
    const shown =
      editor?.openFile(file, { page, words: quote || undefined, place, frame }) ||
      editor?.showFile(file) ||
      large?.()
    if (!shown) onError('This file is gone.')
    return
  }
  const { from, to } = editor ? findAgain(editor.getText(), part) : part
  if (editor && matches(editor.getText(), { from, to, quote })) editor.jump(from, to)
  else onError('This text has changed since you selected it.')
}

/** What a part is called where it has no number: its words, or else its file. */
function inWord({ quote, file, page, frame }: Passage, entries: Entry[]) {
  if (quote) return `“${quote}”`
  const path = entries.find(({ id }) => id === file)?.path ?? 'a file'
  const place = pageName(path, page)
  return `${frame ? 'a detail of ' : ''}${path}${place ? `, ${place}` : ''}`
}

/** A message with the words of its parts, for a place that has only text. */
export function inWords(text: string, parts: Passage[] = [], entries: Entry[] = []) {
  const mentions = partMentions(text, parts)
  const words = mentions.reduceRight(
    (words, { from, to, passage }) => words.slice(0, from) + inWord(passage, entries) + words.slice(to),
    text,
  )
  const others = parts.filter((part) => !mentions.some(({ passage }) => passage === part))
  return [words, ...others.map((part) => inWord(part, entries))].filter(Boolean).join('\n\n')
}

// The elements that stand for a part, such as its label and its preview.
const shown = new WeakMap<Element, Passage>()
const stands = '[data-part]'

/** Makes an element stand for a part. A click on it shows the part. */
export function standFor(element: HTMLElement, part: Passage) {
  element.dataset.part = partKey(part)
  shown.set(element, part)
}
export function partAt(target: EventTarget | null) {
  const element = target instanceof Element ? target.closest(stands) : null
  return element ? shown.get(element) : undefined
}

/** The label of a part, to press. */
export function partButton(part: Passage) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'ai-part'
  button.textContent = partName(part)
  standFor(button, part)
  return button
}

/** Puts labels in place of what `find` knows in the text of an answer, but not in code and links. */
export function labelText(
  content: Node,
  find: (text: string) => { from: number; to: number; label: () => Node }[],
) {
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
  const found: [Text, ReturnType<typeof find>][] = []
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (!text.data.includes('@') || text.parentElement?.closest('code, pre, a, button')) continue
    const labels = find(text.data)
    if (labels.length) found.push([text, labels])
  }
  for (const [text, labels] of found)
    for (const { from, to, label } of labels.toReversed()) {
      text.splitText(to)
      text.splitText(from).replaceWith(label())
    }
}

/** Makes labels of what an answer calls the parts of its chat. */
export function labelParts(content: Node, parts: Passage[]) {
  labelText(content, (text) =>
    labelsIn(text, parts).map(({ from, to, passage }) => ({ from, to, label: () => partButton(passage) })),
  )
}

/**
 * Shows which part the mouse is on in the page, or none any more. One element is enough: the label
 * in the unsent message, or its preview without one, or else the last label in the chat.
 */
export function light(root: HTMLElement, key?: string) {
  const same = [...root.querySelectorAll<HTMLElement>(stands)].filter(({ dataset }) => dataset.part === key)
  const unsent = same.filter((element) => element.closest('.ai-prompt'))
  const here = unsent.length ? unsent : same
  const one = here.findLast((element) => element.matches('.ai-part')) ?? here.at(-1)
  for (const element of root.querySelectorAll('.is-lit')) element.classList.toggle('is-lit', element === one)
  one?.classList.add('is-lit')
}
