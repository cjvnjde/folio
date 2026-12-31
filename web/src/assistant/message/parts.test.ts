// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { Passage } from '../../api'
import type { EditorHandle } from '../../editor/types'
import { findAgain, isThere, type Quoted } from '../../markdown/passages'
import {
  addPart,
  inWords,
  labelParts,
  light,
  partAt,
  partLabel,
  partMentions,
  partName,
  renumber,
  showPart,
  withNames,
} from './parts'
import { file } from '../testing'

const words = (from: number, quote = 'word'): Quoted => ({ from, to: from + quote.length, quote })
const picture = (id: string, more: Partial<Quoted> = {}): Quoted => ({
  from: 0,
  to: 0,
  quote: '',
  file: id,
  ...more,
})
const frame = { x: 10, y: 20, width: 30, height: 40 }

/** Adds all of these to one message. */
const message = (...parts: Quoted[]) =>
  parts.reduce<Passage[]>((passages, part) => addPart(part, passages).passages, [])

it('counts quotes and images each on their own, in the order of the row', () => {
  const parts = message(words(0), picture('cat'), words(9), picture('paper', { page: 2, frame }))
  expect(parts.map(partLabel)).toEqual(['@quote:1', '@image:1', '@quote:2', '@image:2'])
  expect(partName(parts[3])).toBe('@image 2')
  // Shapes of a canvas have words, but they are seen.
  const { passage } = addPart({ ...picture('board', { image: true, place: 'a, b' }), quote: 'Start' }, parts)
  expect(partLabel(passage)).toBe('@image:3')
  // Nothing in the note itself is an image.
  expect(addPart({ ...words(0), image: true }).passage.image).toBeUndefined()
})

it('goes on with the numbers of the chat, and keeps that of the same place', () => {
  const chat = message(words(0), picture('cat'))
  expect(partLabel(addPart(words(20), [], chat).passage)).toBe('@quote:2')
  expect(partLabel(addPart(picture('dog'), [], chat).passage)).toBe('@image:2')
  expect(partLabel(addPart(picture('cat'), [], chat).passage)).toBe('@image:1')
  expect(partLabel(addPart(picture('cat', { frame }), [], chat).passage)).toBe('@image:2')
  const { passage, passages } = addPart(words(20), [], chat)
  expect(addPart({ ...passage }, passages, chat)).toEqual({ passage, passages })
})

it('finds labels in a text, but not in an example of code', () => {
  const parts = message(words(0), words(10), picture('cat'))
  const found = (text: string) => partMentions(text, parts).map(({ passage }) => partLabel(passage))
  expect(found('Put @quote:2 below **@image:1**, not @quote:1.')).toEqual([
    '@quote:2',
    '@image:1',
    '@quote:1',
  ])
  expect(found('a@quote:1 @quote:12 @quote:2b @image:2 `@quote:1`')).toEqual([])
  // Older messages have these.
  expect(found('Shorten @selection:2')).toEqual(['@quote:2'])
  expect(withNames('Is @image:1 like @selection:2 or me@quote:1?')).toBe(
    'Is @image 1 like @quote 2 or me@quote:1?',
  )
})

it('gives a message other numbers where a chat has them for something else', () => {
  const chat = message(words(0), picture('cat'))
  const [mine, dog] = message(words(30), picture('dog'))
  const moved = renumber({ text: 'Why @quote:1 at @image:1 or @quote:1', passages: [mine, dog] }, chat)
  expect(moved.text).toBe('Why @quote:2 at @image:2 or @quote:2')
  expect(moved.passages.map(partLabel)).toEqual(['@quote:2', '@image:2'])
  // What the chat knows already keeps its number there.
  const again = renumber({ text: '@quote:1 @quote:2', passages: message(words(30), words(0)) }, chat)
  expect(again.text).toBe('@quote:2 @quote:1')
  const fits = { text: 'Why @quote:1', passages: message(words(0)) }
  expect(renumber(fits, chat)).toBe(fits)
})

it('follows the words of the note where they are only once', () => {
  const part = words(0)
  expect(findAgain('a word', part)).toMatchObject({ from: 2, to: 6 })
  expect(findAgain('a word, a word', part)).toBe(part)
  // Nothing in the note can change what a file says.
  expect([part, picture('cat')].map((one) => isThere('other text', one))).toEqual([false, true])
})

it('shows a part where it is', () => {
  const editor = {
    getText: () => 'word',
    jump: vi.fn(),
    openFile: vi.fn((id: string) => id === 'paper'),
    showFile: vi.fn((id: string) => id === 'cat'),
  }
  const onError = vi.fn()
  const large = vi.fn(() => true)
  const show = (part: Quoted) =>
    showPart(editor as Partial<EditorHandle> as EditorHandle, part, onError, large)
  show(words(0))
  expect(editor.jump).toHaveBeenCalledWith(0, 4)
  show(picture('paper', { page: 2, frame }))
  expect(editor.openFile).toHaveBeenLastCalledWith('paper', {
    page: 2,
    words: undefined,
    place: undefined,
    frame,
  })
  show(picture('cat'))
  expect(large).not.toHaveBeenCalled()
  // A picture that was only sent is not in the note.
  show(picture('pasted'))
  expect(large).toHaveBeenCalled()
  expect(onError).not.toHaveBeenCalled()
  large.mockReturnValue(false)
  show(picture('gone'))
  expect(onError).toHaveBeenLastCalledWith('This file is gone.')
  show(words(0, 'gone'))
  expect(onError).toHaveBeenLastCalledWith('This text has changed since you selected it.')
})

it('says a message in words where there are no labels', () => {
  const entries = [file('Papers/Wind.pdf', { id: 'paper', kind: 'asset' })]
  const parts = message(words(0), picture('paper', { page: 2, frame }), words(8, 'other'))
  expect(inWords('Is @quote:1 in @image:1?', parts, entries)).toBe(
    'Is “word” in a detail of Papers/Wind.pdf, page 2?\n\n“other”',
  )
})

it('makes labels of the parts that an answer names', () => {
  const parts = message(words(0), picture('cat'))
  const answer = document.createElement('div')
  answer.innerHTML = '<p>As @quote:1 and <b>@image:1</b> show, not @quote:7.</p><code>@quote:1</code>'
  labelParts(answer, parts)
  const buttons = [...answer.querySelectorAll('button')]
  expect(buttons.map((button) => button.textContent)).toEqual(['@quote 1', '@image 1'])
  expect(buttons.map(partAt)).toEqual(parts)
  expect(answer.textContent).toBe('As @quote 1 and @image 1 show, not @quote:7.@quote:1')
})

it('lights one element of the chat for a part that the mouse is on in the page', () => {
  const root = document.createElement('div')
  root.innerHTML = `
    <div class="ai-user"><i id="old" data-part="quote:1"></i><b id="said" class="ai-part" data-part="quote:1"></b></div>
    <b id="answer" class="ai-part" data-part="quote:1"></b>
    <div class="ai-prompt">
      <i id="preview" data-part="quote:2"></i><b id="label" class="ai-part" data-part="quote:2"></b>
      <i id="alone" data-part="image:1"></i>
    </div>`
  const lit = (key?: string) => {
    light(root, key)
    return [...root.querySelectorAll('.is-lit')].map(({ id }) => id)
  }
  expect(lit('quote:2')).toEqual(['label'])
  expect(lit('image:1')).toEqual(['alone'])
  expect(lit('quote:1')).toEqual(['answer'])
  expect(lit()).toEqual([])
})
