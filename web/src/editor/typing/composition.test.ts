// @vitest-environment jsdom
import '../testing/testDom'
import { StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { expect, it, onTestFinished } from 'vitest'
import { editorState, show } from '../testing/testState'
import { composition, followContext } from './composition'
import { withFormatting } from './conversion'

function openNote(marked: string) {
  const view = new EditorView({
    state: editorState(marked),
    parent: document.body,
    dispatchTransactions: (transactions, view) => view.update(withFormatting(transactions)),
  })
  onTestFinished(() => view.destroy())
  view.dispatch({ effects: StateEffect.appendConfig.of(composition) })
  return view
}

// One character that an input method shows first and then accepts, such as a dead key.
async function compose(view: EditorView, events: EventTarget, text: string) {
  events.dispatchEvent(new CompositionEvent('compositionstart'))
  view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type.compose' })
  events.dispatchEvent(new CompositionEvent('compositionend'))
  await new Promise((done) => setTimeout(done))
}

it('formats symbols of an input method once it is done with them', async () => {
  const view = openNote('a `x‸')
  await compose(view, view.contentDOM, '`')
  expect(show(view.state)).toBe('a `x`‸')
  await compose(view, view.contentDOM, '~')
  expect(show(view.state).replaceAll('\\', '')).toBe('a `x`~‸')
})

it('does the same in Chrome on Android, which does not tell the page', async () => {
  const view = openNote('a `x‸')
  const editContext = new EventTarget()
  Object.assign(view.contentDOM, { editContext })
  followContext(view)
  await compose(view, editContext, '`')
  expect(show(view.state)).toBe('a `x`‸')
})

it('has nothing left to do in a note that was closed meanwhile', async () => {
  const view = openNote('a `x‸')
  view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart'))
  view.contentDOM.dispatchEvent(new CompositionEvent('compositionend'))
  view.destroy()
  await new Promise((done) => setTimeout(done))
  expect(show(view.state)).toBe('a `x‸')
})
