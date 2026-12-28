// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { editorState } from '../testing/testState'
import { openNote, settled } from '../testing/testNote'
import { setOpen, shownSections } from './folds'
import { previewText } from './sectionPreview'

/** The text that the preview of the first section has. */
function preview(text: string) {
  const state = editorState(text)
  const part = previewText(state, shownSections(state)[0].section)
  return part && state.sliceDoc(part.from, part.to).trim()
}

it('has what the section hides', () => {
  expect(preview('# One\n\nText.\n\n## Two\n\nMore.\n\n# Three\n\nOther.‸')).toBe('Text.\n\n## Two\n\nMore.')
  expect(preview('<details><summary>Title</summary>\n\n- a\n- b\n\n</details>\n\nAfter‸')).toBe('- a\n- b')
  expect(preview('<details><summary>Title</summary>\n\n\n</details>\n\nAfter‸')).toBeNull()
})

it('has only the start of a long section', () => {
  const line = 'Some words of a long text.\n'
  const text = preview(`# One\n\n${line.repeat(1000)}\n‸`)!
  expect(text.length).toBeLessThan(6100)
  expect(text.endsWith(line.trim())).toBe(true)
  // What is drawn from its code needs all of it.
  const code = `\`\`\`mermaid\nflowchart LR\n${'  A --> B\n'.repeat(1000)}\`\`\``
  expect(preview(`# One\n\n${code}\n\nAfter\n‸`)).toBe(code)
})

it('shows while the mouse rests on the arrow of a collapsed section, and closes with a move', async () => {
  const { view } = await openNote('# One\n\nThe **hidden** text.\n\n# Two\n\nAnother.')
  // Nothing has a place in this test.
  view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 0 })
  const card = () => document.querySelector('.folio-section-preview.is-ready')
  const move = (x: number) =>
    view.dom
      .querySelector('.folio-fold')!
      .dispatchEvent(
        Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: x }), { pointerType: 'mouse' }),
      )
  const rested = () => new Promise((done) => setTimeout(done, 500))

  move(0)
  await rested()
  await settled()
  expect(card()).toBeNull()

  view.dispatch({ effects: setOpen.of({ line: 0, open: false }) })
  move(50)
  await vi.waitUntil(card)
  expect(card()!.textContent.trim()).toBe('The hidden text.')
  expect(card()!.querySelector('strong')!.textContent).toBe('hidden')
  move(60)
  expect(document.querySelector('.folio-section-preview')).toBeNull()
})
