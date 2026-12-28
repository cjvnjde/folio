// @vitest-environment jsdom
import '../testing/testDom'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { editEquation } from './equationWidget'
import { insertBlock } from '../insert/insert'
import { editorState, show } from '../testing/testState'

const field = vi.hoisted(() => ({
  opened: vi.fn(),
  receive: vi.fn(),
  type: vi.fn(),
  destroy: vi.fn(),
}))
vi.mock('./equationEditor', () => ({
  EquationEditor: class {
    constructor(options: unknown) {
      field.opened(options)
    }
    receive = field.receive
    type = field.type
    destroy = field.destroy
  },
}))

let view: EditorView
const open = (text: string) => {
  view = new EditorView({ state: editorState(text), parent: document.body })
  return view
}
const settled = () => vi.waitFor(() => expect(field.opened).toHaveBeenCalled())
// What CodeMirror does with typed text.
const typed = (text: string) =>
  view.state
    .facet(EditorView.inputHandler)
    .some((handler) => handler(view, 0, 0, text, () => view.state.update({})))

beforeEach(() => vi.clearAllMocks())
afterEach(() => view.destroy())

// The first test, because the field is only loaded once.
it('keeps the formula on the page until the field is there', async () => {
  open('So $x$ holds‸')
  const body = view.contentDOM.querySelector('.fr-inlineMath .fr-body')!
  body.innerHTML = '<span class="katex">𝑥</span>'
  editEquation(view, { from: 3, to: 6 })
  expect(view.contentDOM.querySelector('.folio-equation')!.textContent).toBe('𝑥')
  await settled()
})

it('opens an equation in its place, at the clicked point', async () => {
  open('So $x$ holds‸')
  editEquation(view, { from: 3, to: 6 }, { x: 5, y: 7 })
  expect(view.contentDOM.querySelector('.folio-equation')).not.toBeNull()
  // Undo brings the caret back to this place.
  expect(show(view.state)).toBe('So $x$‸ holds')
  await settled()
  expect(field.opened.mock.lastCall![0]).toMatchObject({
    kind: 'inlineMath',
    source: 'x',
    isNew: false,
    point: { x: 5, y: 7 },
  })
})

it('keeps what is typed before the field is there', async () => {
  open('So ‸')
  insertBlock(view, 'equation')
  expect(typed('a')).toBe(true)
  expect(typed('/b')).toBe(true)
  expect(show(view.state)).toBe('So $‸\\square‸$')
  await settled()
  expect(field.opened.mock.lastCall![0]).toMatchObject({ source: '\\square', isNew: true })
  expect(field.type).toHaveBeenCalledWith('a/b')
})

it('stays open until the field is there when Enter is pressed early', async () => {
  open('So $x$ holds‸')
  editEquation(view, { from: 3, to: 6 })
  typed('2')
  for (const key of ['Backspace', 'Enter'])
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  expect(show(view.state)).toBe('So $x$‸ holds')
  expect(view.contentDOM.querySelector('.folio-equation')).not.toBeNull()
  await settled()
  expect(field.type).toHaveBeenCalledWith('2\n')
})

it('tells the field about other edits, and closes with the equation', async () => {
  open('So $x$ holds‸')
  editEquation(view, { from: 3, to: 6 })
  await settled()
  view.dispatch({ changes: { from: 4, to: 5, insert: 'y' } })
  expect(field.receive).toHaveBeenLastCalledWith('y')
  expect(field.opened).toHaveBeenCalledTimes(1)
  expect(field.destroy).not.toHaveBeenCalled()
  view.dispatch({ selection: { anchor: 0 } })
  expect(field.destroy).toHaveBeenCalled()
  expect(view.contentDOM.querySelector('.folio-equation')).toBeNull()
})
