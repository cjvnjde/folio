// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { editDiagram } from './openDiagram'
import { openView } from './presentation'
import { setView } from './reveal'
import { openNote, settled } from './testNote'

vi.stubGlobal(
  'DOMMatrixReadOnly',
  class {
    m22 = 1
  },
)
// jsdom doesn't load images.
vi.stubGlobal(
  'Image',
  class extends Image {
    override decode = () => Promise.resolve()
  },
)
// React draws by itself here, as it does in the app.
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
const nowhere = new DOMRect()
Element.prototype.getBoundingClientRect = function () {
  return this.matches('.fr-widget') ? new DOMRect(0, 0, 700, 300) : nowhere
}
await import('./diagramEditor')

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

const chart = `flowchart LR
  %% how it goes
  A[Ask] -->|now| B{Urgent?}
  B --> C[Call back]
  classDef hot fill:#fdd
  class C hot`
const fenced = (code: string) => '```mermaid\n' + code + '\n```'

async function openWith(code: string, eol = '\n') {
  const onError = vi.fn()
  const text = `Before\n\n${fenced(code)}\n\nAfter`.replaceAll('\n', eol)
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
    /** Clicks a box, or a group. */
    box: (name: string, modifiers: MouseEventInit = {}) =>
      run(() =>
        document
          .querySelector(`.react-flow__node[aria-label="${name}"]`)!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, ...modifiers })),
      ),
    press: (name: string) =>
      run(() => document.querySelector<HTMLElement>(`.folio-edit-tools [aria-label="${name}"]`)!.click()),
    /** Writes into the open text field. */
    type: (text: string) => {
      document.querySelector<HTMLTextAreaElement>('.diagram-text')!.value = text
    },
  }
}

describe('an open flowchart', () => {
  it('shows a canvas, and leaves the code alone', async () => {
    const note = await openWith(chart)
    const before = note.text()
    expect([...document.querySelectorAll('.react-flow__node-box')].map((one) => one.ariaLabel)).toEqual([
      'Ask',
      'Urgent?',
      'Call back',
    ])
    await note.key('Escape')
    expect(note.isOpen()).toBe(false)
    expect(note.canvas()).toBeNull()
    expect(note.text()).toBe(before)
  })

  it('renames a box as one step to undo', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.box('Ask')
    await note.key('Enter')
    note.type('Ask "them" [now]')
    await note.key('Enter')
    expect(note.code()).toBe(chart.replace('A[Ask]', 'A["Ask #quot;them#quot; [now]"]'))
    await note.key('z', { metaKey: true })
    expect(note.text()).toBe(before)
  })

  it('leaves the text as it was with Escape', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.box('Ask')
    await note.key('Enter')
    note.type('Other')
    await note.key('Escape')
    expect(note.text()).toBe(before)
    expect(note.isOpen()).toBe(true)
  })

  it('deletes a box with its arrows and what the code says about it', async () => {
    const note = await openWith(chart)
    await note.box('Call back')
    await note.key('Delete')
    expect(note.code()).toBe(
      'flowchart LR\n  %% how it goes\n  A[Ask] -->|now| B{Urgent?}\n  classDef hot fill:#fdd',
    )
  })

  it('adds a shape after the picked box, and undoes both with its name at once', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.box('Call back')
    await note.press('Decision')
    note.type('Done?')
    await note.key('Enter')
    expect(note.code()).toContain('C --> D{Done?}')
    await note.key('z', { metaKey: true })
    expect(note.text()).toBe(before)
  })

  it('moves a box with the arrow keys, and arranges everything again', async () => {
    const note = await openWith(chart)
    await note.box('Ask')
    await note.key('ArrowDown')
    // Every box stays where it is from now on.
    expect(note.code().match(/^  [ABC]@\{ x: \d+, y: \d+ \}$/gm)).toHaveLength(3)
    expect(note.code().startsWith(chart)).toBe(true)
    await note.press('Arrange')
    expect(note.code()).toBe(chart)
  })

  const grouped = `flowchart LR
  subgraph team [The team]
    A[Ask] --> B[Do]
    subgraph lead
      L[Plan]
    end
  end
  B --> C[Check]`

  it('puts a group around boxes, and undoes it with its name at once', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.box('Ask')
    await note.box('Call back', { shiftKey: true })
    expect([...document.querySelectorAll('.is-picked')]).toHaveLength(2)
    await note.press('Group')
    note.type('Us')
    await note.key('Enter')
    expect(note.code()).toContain('\n  subgraph group1 [Us]\n    A\n    C\n  end')
    await note.key('z', { metaKey: true })
    expect(note.text()).toBe(before)
  })

  it('names a group, adds to it and takes it away', async () => {
    const note = await openWith(grouped)
    await note.box('Group The team')
    await note.key('F2')
    note.type('Us')
    await note.key('Enter')
    expect(note.code()).toBe(grouped.replace('The team', 'Us'))
    await note.press('Rounded')
    await note.key('Escape')
    expect(note.code()).toContain('    end\n    D(New)\n  end')
    await note.box('Group Us')
    await note.press('Ungroup')
    expect(note.code()).toContain('\n  A[Ask] --> B[Do]\n  subgraph lead\n    L[Plan]\n  end\n  D(New)\n')
  })

  it('takes a group away with its last box', async () => {
    const note = await openWith(grouped)
    await note.box('Plan')
    await note.key('Delete')
    expect(note.code()).toBe(grouped.replace(/\n    subgraph lead[^]*?end/, ''))
  })

  it('has a list of the ways to arrange', async () => {
    const note = await openWith(chart)
    await note.press('Direction')
    const items = [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
    expect(items.map((one) => [one.textContent.trim(), one.ariaChecked])).toEqual([
      ['Left to right', 'true'],
      ['Top to bottom', 'false'],
      ['Right to left', 'false'],
      ['Bottom to top', 'false'],
    ])
    await note.do(() => items[1].click())
    expect(note.code()).toBe(chart.replace('LR', 'TB'))
  })

  it('keeps the line endings of the note', async () => {
    const note = await openWith(chart, '\r\n')
    await note.box('Ask')
    await note.press('Circle')
    await note.key('Enter')
    expect(note.text()).toContain('((New))\r\n')
    expect(note.text().replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
  })

  it('opens as code when there is a mistake, and goes on once that is gone', async () => {
    const note = await openWith('flowchart LR\n  A --> B[')
    const { view } = note
    expect(note.canvas()).toBeNull()
    expect(document.querySelector('.folio-edit-tools')?.childElementCount).toBe(0)
    expect(view.state.facet(openView)?.markdown).toBe(true)
    const end = view.state.doc.toString().indexOf('B[') + 2
    await note.do(() => view.dispatch({ changes: { from: end, insert: 'Good]' } }))
    expect(note.canvas()).not.toBeNull()
    await note.do(() => view.dispatch({ changes: { from: end + 4, to: end + 5 } }))
    expect(document.querySelector('.folio-edit-tools [role=status]')?.textContent).toMatch(/^Line 2: /)
  })
})
