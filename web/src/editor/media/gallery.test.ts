import { deleteCharBackward, deleteCharForward } from '@codemirror/commands'
import { EditorSelection, EditorState, type Transaction } from '@codemirror/state'
import { EditorView, type Command } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { describe, expect, it } from 'vitest'
import type { EditorProps } from '../types'
import { galleryAt, stepPicture } from './gallery'
import { galleryEdits } from '../typing/input'
import { markdownSupport } from '../../markdown/grammar'
import { preview } from '../preview/preview'

const a = '![a](a.png)',
  b = '![[b.jpg|300]]',
  c = '![c](https://example.com/c)'

function editor(doc: string, selected = '') {
  const from = doc.indexOf(selected)
  const note = { id: 'note', path: 'note.md', text: doc }
  const props = { doc: note, source: false, entries: [] } as unknown as EditorProps
  return EditorState.create({
    doc,
    selection: EditorSelection.single(from, from + selected.length),
    extensions: [markdownSupport, galleryEdits, preview(() => props)],
  })
}
const selected = ({ selection: { main }, doc }: EditorState) => doc.sliceString(main.from, main.to)

describe('a gallery', () => {
  const found = (doc: string, pos = 0) => {
    const state = editor(doc)
    return galleryAt(syntaxTree(state), state.doc, pos)?.map(({ target, alt, width }) => [target, alt, width])
  }
  it('is a line with several pictures and nothing else', () => {
    expect(found(`${a} ${b}  ${c}`)).toEqual([
      ['a.png', 'a', 0],
      ['b.jpg', '', 300],
      ['https://example.com/c', 'c', 0],
    ])
    expect(found(`- item\n  ${a} ${b}`, 9)).toHaveLength(2)
  })
  it('can be in a quote, a callout, a list item or a collapsible block, and moved in', () => {
    for (const marks of ['> ', '- ', '1. ', '- [ ] ', '> - [x] ', '  '])
      expect(found(marks + `${a} ${b}`, marks.length)).toHaveLength(2)
    expect(found(`> [!note] Title\n> ${a} ${b}`, 20)).toHaveLength(2)
    expect(found(`<details>\n<summary>More</summary>\n\n${a} ${b}\n\n</details>`, 40)).toHaveLength(2)
    // Four spaces make code.
    expect(found(`    ${a} ${b}`, 4)).toBeUndefined()
    expect(found(`# ${a} ${b}`, 2)).toBeUndefined()
  })
  it('mixes images and videos', () => {
    expect(found(`${a} ![clip](assets/clip.mp4) ![[Trip.MOV|300]]`)).toEqual([
      ['a.png', 'a', 0],
      ['assets/clip.mp4', 'clip', 0],
      ['Trip.MOV', '', 300],
    ])
    expect(found(`${a} ![song](song.mp3)`)).toBeUndefined()
  })
  it('is not a single picture, a line with text or pictures on several lines', () => {
    expect(found(a)).toBeUndefined()
    expect(found(`${a} and ${b}`)).toBeUndefined()
    expect(found(`${a}\n${b}`)).toBeUndefined()
    expect(found(`${a} ![[Note]]`)).toBeUndefined()
    expect(found(`\`${a} ${b}\``)).toBeUndefined()
  })
})

describe('the pictures of a gallery', () => {
  it('are stepped through one by one', () => {
    let state = editor(`${a} ${b} ${c}`)
    const steps: string[] = []
    for (let i = 0; i < 4; i++) {
      state = state.update({ selection: stepPicture(state, true)! }).state
      steps.push(selected(state))
    }
    expect(steps).toEqual([a, b, c, ''])
    expect(stepPicture(state, true)).toBeNull()
    state = state.update({ selection: stepPicture(state, false)! }).state
    expect(selected(state)).toBe(c)
  })
  // Runs a delete command with the picture selected or the caret at `at`.
  const press = (command: Command, at: string | number) => {
    let state = editor(`One\n\n${a} ${b} ${c}\n\nTwo`, typeof at === 'string' ? at : '')
    if (typeof at === 'number') state = state.update({ selection: { anchor: at } }).state
    // The commands only need these of a view.
    const view: EditorView = Object.create(EditorView.prototype, {
      state: { get: () => state },
      dispatch: { value: (tr: Transaction) => (state = tr.state) },
    })
    command(view)
    return state
  }
  it('are deleted one at a time', () => {
    const line = (at: string | number, command = deleteCharBackward) => press(command, at).doc.line(3).text
    expect(line(a)).toBe(`${b} ${c}`)
    expect(line(b)).toBe(`${a} ${c}`)
    expect(line(c)).toBe(`${a} ${b}`)
    const start = 5,
      end = start + `${a} ${b} ${c}`.length
    expect(line(end)).toBe(`${a} ${b}`)
    expect(line(start, deleteCharForward)).toBe(`${b} ${c}`)
    expect(press(deleteCharForward, start).selection.main.head).toBe(start)
  })
})
