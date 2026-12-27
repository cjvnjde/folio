// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { openView } from '../text/presentation'
import { settled } from '../testing/testNote'
import { holdRenderer, hurry, openDiagram } from '../testing/testDiagram'

vi.stubGlobal(
  'DOMMatrixReadOnly',
  class {
    m22 = 1
  },
)
await import('./diagramEditor')

const chart = `flowchart LR
  %% how it goes
  A[Ask] -->|now| B{Urgent?}
  B --> C[Call back]
  classDef hot fill:#fdd
  class C hot`

async function openWith(code: string, eol?: string) {
  const note = await openDiagram(code, eol)
  return {
    ...note,
    /** Clicks a box, or a group. */
    box: (name: string, modifiers: MouseEventInit = {}) =>
      note.do(() =>
        document
          .querySelector(`.react-flow__node[aria-label="${name}"]`)!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, ...modifiers })),
      ),
  }
}

const place = ({ style }: HTMLElement) => style.transform.match(/-?[\d.]+/g)!.map(Number)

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

  it('leaves a box where it is dropped, also below the canvas', async () => {
    await openWith(chart)
    const canvas = document.querySelector<HTMLElement>('.react-flow__viewport')!
    const stage = document.querySelector<HTMLElement>('.diagram-stage')!
    const box = () => document.querySelector<HTMLElement>('.react-flow__node[aria-label="Ask"]')!
    const [x, y] = place(box()),
      view = canvas.style.transform,
      height = parseFloat(stage.style.height)
    const mouse = async (type: string, clientY: number, target: Node = document) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: 100, clientY })
      Object.defineProperty(event, 'view', { value: window })
      target.dispatchEvent(event)
      for (let i = 0; i < 4; i++) await settled()
    }
    await mouse('mousedown', 100, box())
    for (const y of [120, 300, 500]) await mouse('mousemove', y)
    // The others stay in their places, and there is room for this one.
    expect(canvas.style.transform).toBe(view)
    expect(parseFloat(stage.style.height)).toBeGreaterThan(height + 300)
    await mouse('mouseup', 500)
    const zoom = Number(/scale\((.*)\)/.exec(view)![1])
    expect(place(box())).toEqual([x, y + 400 / zoom])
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

  it('has what was typed for a new box before that was drawn', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.box('Call back')
    await note.do(() => hurry('Mod-Enter', 'Wait'))
    expect(document.querySelector<HTMLTextAreaElement>('.diagram-text')?.value).toBe('Wait')
    await note.do(() => hurry(' more', 'Enter'))
    expect(note.code()).toContain('B --> C[Call back]\n')
    expect(note.code()).toContain('C --> D[Wait more]')
    await note.key('z', { metaKey: true })
    expect(note.text()).toBe(before)
  })

  it('adds one box after another as fast as they are typed', async () => {
    const note = await openWith(chart)
    await note.box('Call back')
    await note.do(() => hurry('Mod-Enter', 'One', 'Mod-Enter', 'Two', 'Mod-Enter', 'No', 'Escape'))
    expect(note.code()).toContain('C --> D[One]')
    expect(note.code()).toContain('D --> E[Two]')
    expect(note.code()).toContain('E --> F[New]')
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.activeElement).toBe(note.canvas())
  })

  it('has what was typed for a new flowchart before that was open', async () => {
    const typed = () => hurry('Start', 'Enter')
    const note = await openDiagram('flowchart LR\n  A --> B', '\n', { isNew: true }, typed)
    expect(note.text()).toBe('Before\n\n```mermaid\nflowchart LR\n  A[Start] --> B\n```\n\nAfter')
    expect(document.activeElement).toBe(note.canvas())
  })

  it('keeps the toolbar below when the diagram grows in a short note', async () => {
    const sizes = new Map<Element, () => void>()
    const { ResizeObserver } = globalThis
    onTestFinished(() => {
      vi.stubGlobal('ResizeObserver', ResizeObserver)
      vi.restoreAllMocks()
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly changed: () => void) {}
        observe(element: Element) {
          sizes.set(element, this.changed)
        }
        unobserve() {}
        disconnect() {}
      },
    )
    const note = await openWith(chart)
    // Nothing has a size in jsdom, and CodeMirror places nothing while the note is out of view.
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(900)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(700)
    const canvas = note.canvas()!
    let height = 100
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === canvas) return new DOMRect(0, 100, 600, height)
      // The gutters are at the sides and have no width.
      const after = this.matches('.cm-gutters-after')
      return this.matches('.cm-gutters')
        ? new DOMRect(after ? 900 : 0, 0, 0, 700)
        : new DOMRect(0, 0, 900, 700)
    })
    await note.do(() => note.view.requestMeasure())
    const top = async (now: number) => {
      height = now
      await note.do(() => sizes.get(canvas)?.())
      return document.querySelector<HTMLElement>('.folio-edit-tools')!.style.top
    }
    expect(await top(100)).toBe('206px')
    expect(await top(300)).toBe('406px')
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

  it('leaves an undo alone that comes while a move is drawn', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.box('Ask')
    await note.key('ArrowDown')
    const moved = note.text()
    const renderer = holdRenderer()
    await note.key('ArrowDown')
    await renderer.asked
    await note.key('z', { metaKey: true })
    await note.do(renderer.release)
    expect(note.text()).toBe(before)
    await note.key('z', { metaKey: true, shiftKey: true })
    expect(note.text()).toBe(moved)
  })

  it('leaves an undo alone that comes while a new text is drawn', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.box('Ask')
    await note.key('Enter')
    note.type('Other')
    const renderer = holdRenderer()
    await note.key('Enter')
    await renderer.asked
    expect(note.code()).toContain('A[Other]')
    await note.key('z', { metaKey: true })
    await note.do(renderer.release)
    expect(note.text()).toBe(before)
    expect(document.querySelector('.react-flow__node-box')?.ariaLabel).toBe('Ask')
  })

  it('keeps what another device wrote while a change is drawn', async () => {
    const note = await openWith(chart)
    await note.box('Call back')
    const renderer = holdRenderer()
    await note.press('Decision')
    await renderer.asked
    const synced = note.text().replace('C[Call back]', 'C[Call them]')
    await note.do(() => note.sync(synced))
    await note.do(renderer.release)
    expect(note.text()).toBe(synced)
    expect(document.querySelector('.typed-ahead')).toBeNull()
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.activeElement).toBe(note.canvas())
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
