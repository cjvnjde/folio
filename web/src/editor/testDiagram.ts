// Opens a diagram of a note for tests, on its canvas. Use it with the jsdom environment, and
// load the editor for its kind first.
import { onTestFinished, vi } from 'vitest'
import { editDiagram } from './openDiagram'
import { openView } from './presentation'
import { setView } from './reveal'
import { openNote, settled } from './testNote'

// jsdom doesn't load images.
vi.stubGlobal(
  'Image',
  class extends Image {
    override decode = () => Promise.resolve()
  },
)
// Nothing glides to its place: a zoom can't be animated on a page without a size.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('reduced-motion'),
  addEventListener() {},
  removeEventListener() {},
}))
const nowhere = new DOMRect()
Element.prototype.getBoundingClientRect = function () {
  return this.matches('.fr-widget') ? new DOMRect(0, 0, 700, 300) : nowhere
}

/** Resolves once nothing on the page changes any more. */
async function quiet() {
  let same = 0,
    last = ''
  while (same < 3 || document.querySelector('.is-coming')) {
    await settled()
    const now = document.body.innerHTML
    same = now === last ? same + 1 : 0
    last = now
  }
}

export async function openDiagram(code: string, eol = '\n') {
  const onError = vi.fn()
  const text = `Before\n\n\`\`\`mermaid\n${code}\n\`\`\`\n\nAfter`.replaceAll('\n', eol)
  const note = await openNote(text, { onError })
  const { view } = note
  const canvas = () => document.querySelector<HTMLElement>('.folio-diagram:not(.is-coming)')
  const run = async (action: () => unknown) => {
    action()
    await quiet()
  }
  // React takes the canvas away itself.
  onTestFinished(() => run(() => view.dispatch({ effects: setView.of(null) })))
  const from = view.state.doc.toString().indexOf('```')
  const to = view.state.doc.toString().lastIndexOf('```') + 3
  await run(() => editDiagram(view, { from, to }))
  return {
    ...note,
    onError,
    canvas,
    do: run,
    isOpen: () => !!view.state.facet(openView),
    /** The code of the diagram, as the note has it. */
    code: () => note.text().split(eol).slice(3, -3).join('\n'),
    key: (key: string, modifiers: KeyboardEventInit = {}) =>
      run(() =>
        (document.activeElement?.closest('.folio-diagram')
          ? document.activeElement
          : canvas()
        )?.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers }),
        ),
      ),
    press: (name: string) =>
      run(() => document.querySelector<HTMLElement>(`.folio-edit-tools [aria-label="${name}"]`)!.click()),
    /** Writes into the open text field. */
    type: (text: string) => {
      document.querySelector<HTMLTextAreaElement>('.diagram-text')!.value = text
    },
  }
}
