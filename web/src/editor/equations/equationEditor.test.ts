// @vitest-environment jsdom
import './testing'
import { EditorView } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { renderNow } from '../parts/reactWidget'
import { editorState } from '../testing/testState'
import { basics, menus } from './equationSymbols'
import type { EquationEditor } from './equationEditor'
import { editEquation } from './equationWidget'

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

it('draws each part on its button', async () => {
  // MathLive tells that it has no MathML for a line above, which nobody needs here.
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const { EquationTools } = await import('./EquationTools')
  const host = document.createElement('div')
  const state = { latex: false, visual: true, words: false, matrix: false }
  const editor = { subscribe: () => () => {}, getState: () => state }
  renderNow(host, createElement(EquationTools, { editor: editor as unknown as EquationEditor }))
  for (const { name } of menus) {
    const menu = host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!
    flushSync(() => menu.click())
    const buttons = host.querySelectorAll('.edit-row > button:not(:last-child), .equation-grid button')
    expect(buttons.length).toBeGreaterThan(basics.length + menus.length)
    for (const button of buttons)
      expect(button.querySelector('.ML__latex')?.textContent, button.ariaLabel!).toBeTruthy()
  }
})
