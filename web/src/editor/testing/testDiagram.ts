// Opens a diagram of a note for tests, on its canvas. Use it with the jsdom environment, and
// load the editor for its kind first.
import { onTestFinished, vi } from 'vitest'
import { editDiagram, type Opening } from '../diagrams/openDiagram'
import { openView } from '../text/presentation'
import { setView } from '../text/reveal'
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

/**
 * Presses keys and types texts one right after the other, without waiting for what they do.
 * Letters go into a text field, as in a browser.
 */
export function hurry(...input: string[]) {
  const isKey = /^(Mod-)?(Enter|Escape)$/
  for (const name of input.flatMap((one) => (isKey.test(one) ? one : one.split('')))) {
    const key = name.replace('Mod-', '')
    const node = document.activeElement!
    const event = { key, metaKey: key !== name, bubbles: true, cancelable: true }
    const goesOn = node.dispatchEvent(new KeyboardEvent('keydown', event))
    if (goesOn && key.length === 1 && node instanceof HTMLTextAreaElement)
      node.setRangeText(key, node.selectionStart, node.selectionEnd, 'end')
  }
}

/**
 * Makes the renderer wait with the next picture, as when it is slow. `asked` resolves once
 * it has that to draw, and `release` lets it go on.
 */
export function holdRenderer() {
  let release = () => {},
    start = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const asked = new Promise<void>((resolve) => (start = resolve))
  const spy = vi.spyOn(Worker.prototype, 'postMessage')
  spy.mockImplementationOnce(async function (this: Worker, job) {
    start()
    await held
    // Only the first call waits, so this one gets to the renderer.
    this.postMessage(job)
  })
  onTestFinished(() => spy.mockRestore())
  return { asked, release }
}

export async function openDiagram(code: string, eol = '\n', opening: Opening = {}, meanwhile = () => {}) {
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
  await run(() => {
    editDiagram(view, { from, to }, opening)
    meanwhile()
  })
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
