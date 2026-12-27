// @vitest-environment jsdom
import '../testing/testDom'
import { EditorView } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { expect, it, onTestFinished, vi } from 'vitest'
import { editorState } from '../testing/testState'
import { editEquation } from './equationWidget'

// Node gets a build of MathLive without the field.
vi.mock('mathlive', () => vi.importActual('../../../node_modules/mathlive/mathlive.mjs'))
// jsdom loads no fonts and scrolls nowhere.
vi.stubGlobal(
  'FontFace',
  class {
    load = async () => this
  },
)
Element.prototype.scroll = () => {}
Object.defineProperty(document, 'fonts', { value: Object.assign([], { add() {}, ready: Promise.resolve() }) })

/** Opens the equation of a note. */
async function open(markdown: string) {
  const view = new EditorView({ state: editorState(`So\n\n${markdown}\n\nEnd‸`), parent: document.body })
  onTestFinished(() => view.destroy())
  editEquation(view, { from: 4, to: 4 + markdown.length })
  const find = () => view.contentDOM.querySelector<MathfieldElement>('math-field')
  const field = await vi.waitFor(() => {
    expect(find()?.value).toBeTruthy()
    return find()!
  })
  return {
    field,
    text: () => view.state.sliceDoc(4, view.state.doc.length - 5),
    edit: (change: () => unknown) => {
      change()
      field.dispatchEvent(new InputEvent('input'))
    },
    leave: async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await vi.waitFor(() => expect(find()).toBeNull())
    },
  }
}

it.each([
  '$a + b$',
  '$x \\in \\{1, \\dots, n\\}$',
  '$x^{}$',
  '$$\n\\begin{align*}\na &= b \\\\\n  &= c\n\\end{align*}\n$$',
])('leaves %j as it is when nothing is changed', async (markdown) => {
  const { text, leave } = await open(markdown)
  await leave()
  expect(text()).toBe(markdown)
})

it('writes every edit, and the LaTeX of the note again when an edit is taken back', async () => {
  const markdown = '$x \\in \\{1, \\dots, n\\}$'
  const { field, text, edit, leave } = await open(markdown)
  edit(() => field.insert('z', { format: 'latex' }))
  expect(text()).toBe('$x\\in\\{1,\\dots,n\\}z$')
  edit(() => field.executeCommand('deleteBackward'))
  expect(text()).toBe(markdown)
  await leave()
  expect(text()).toBe(markdown)
})
