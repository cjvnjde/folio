// @vitest-environment jsdom
import { ContextMenu } from '@base-ui/react/context-menu'
import { createElement as h, type ReactNode } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { render, unmount } from '../parts/reactWidget'
import { canvasMenus } from '../render/blockMenu'
import { openView } from '../text/presentation'
import { rebuilt } from './sequencePicture'
import { holdRenderer, hurry, openDiagram } from '../testing/testDiagram'

// jsdom has no layout. This is close enough to what a browser measures.
Object.assign(SVGElement.prototype, {
  getBBox(this: SVGElement) {
    const of = (name: string) => Number(this.getAttribute(name))
    if (this.localName === 'text') {
      const width = this.textContent.trim().length * 8
      return new DOMRect(of('x') - width / 2, of('y') - 8, width, 17)
    }
    if (this.localName === 'rect') return new DOMRect(of('x'), of('y'), of('width'), of('height'))
    const inner = this.querySelector<SVGGraphicsElement>('rect, text')
    if (inner) return inner.getBBox()
    const [x, y] = (this.getAttribute('d') ?? this.getAttribute('points') ?? '0 0').match(/[\d.]+/g)!
    return new DOMRect(Number(x), Number(y), 40, 30)
  },
})
// Everything goes to its place at once.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('reduced-motion'),
  addEventListener() {},
  removeEventListener() {},
}))
await import('./sequenceEditor')

const chart = `sequenceDiagram
  %% who takes part
  participant A as Ann
  actor B as Bob
  A->>B: Ask
  B-->>A: Answer
  loop Every day
    A->>B: Again
  end`

async function openWith(code: string, eol?: string) {
  const note = await openDiagram(code, eol)
  const svg = () => document.querySelector<SVGSVGElement>('.sequence-stage')!
  /** A part of the canvas, by its kind and its text. */
  const part = (role: string, text: string) => {
    const name = role === 'line' ? '.seq-participant' : '[data-id]'
    const { id } = [...svg().querySelectorAll<SVGElement>(`.sequence-picture ${name}`)].findLast((one) =>
      one.textContent.includes(text),
    )!.dataset
    return svg().querySelector<SVGElement>(`.sequence-part[data-role=${role}][data-id="${id}"]`)!
  }
  /** The middle of a part, or a point of the picture, on the screen. */
  const at = ([x, y]: [number, number]) => {
    const [left, top, width] = svg().getAttribute('viewBox')!.split(' ').map(Number)
    const zoom = Number(svg().getAttribute('width')) / width
    return { clientX: (x - left) * zoom, clientY: (y - top) * zoom }
  }
  const middle = (one: Element): [number, number] => {
    const { x, y, width, height } = [...one.querySelectorAll<SVGGraphicsElement>('.sequence-area')]
      .at(-1)!
      .getBBox()
    return [x + width / 2, y + height / 2]
  }
  const send = (target: EventTarget, type: string, point: [number, number], more: PointerEventInit = {}) =>
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, ...at(point), ...more }),
    )
  return {
    ...note,
    part,
    middle,
    click: (one: Element, more: PointerEventInit = {}) =>
      note.do(() => {
        send(one, 'pointerdown', middle(one), more)
        send(window, 'pointerup', middle(one), more)
      }),
    /** Drags something by a distance in the picture, and lets go. */
    drag: async (one: Element, [x, y]: [number, number], { from = middle(one), drops = true } = {}) => {
      const to: [number, number] = [from[0] + x, from[1] + y]
      await note.do(() => {
        send(one, 'pointerdown', from)
        send(window, 'pointermove', [from[0] + Math.sign(x) * 9, from[1] + Math.sign(y) * 9])
        send(window, 'pointermove', to)
      })
      if (drops) await note.do(() => send(window, 'pointerup', to))
    },
    /** Opens the right-click menu for a part or for a place without any, and gives its items. */
    menu: async (target: Element = svg(), point: [number, number] = [0, 0]) => {
      const canvas = note.canvas()!
      const host = document.createElement('div')
      onTestFinished(() => unmount(host))
      let items: ReactNode
      const open = (event: MouseEvent) => ({ items } = canvasMenus.get(canvas)!(event))
      canvas.addEventListener('contextmenu', open, { once: true })
      target.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, ...at(point) }))
      // A click elsewhere would close the diagram.
      const layer = { className: 'folio-diagram-layer' }
      const popup = h(ContextMenu.Positioner, layer, h(ContextMenu.Popup, null, items))
      await note.do(() =>
        render(host, h(ContextMenu.Root, { open: true }, h(ContextMenu.Portal, null, popup))),
      )
      const found = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
      return new Map(found.map((one) => [one.textContent.trim(), one]))
    },
    people: () =>
      [...svg().querySelectorAll('.seq-participant .seq-actor-top')].map((one) => one.textContent.trim()),
    messages: () =>
      [...svg().querySelectorAll('.sequence-picture .seq-messageText')].map((one) => one.textContent),
  }
}

describe('an open sequence diagram', () => {
  it('shows a canvas, and leaves the code alone', async () => {
    const note = await openWith(chart)
    const before = note.text()
    expect(note.people()).toEqual(['Ann', 'Bob'])
    expect(note.messages()).toEqual(['Ask', 'Answer', 'Again'])
    // The caret of the note would show on top of the canvas.
    note.view.focus()
    expect(getSelection()!.rangeCount).toBe(1)
    await note.click(note.part('message', 'Answer'))
    expect(document.activeElement).toBe(note.canvas())
    expect(getSelection()!.rangeCount).toBe(0)
    await note.key('Escape')
    await note.key('Escape')
    expect(note.isOpen()).toBe(false)
    expect(note.canvas()).toBeNull()
    expect(note.text()).toBe(before)
  })

  it('moves a message with a drag, as one step to undo', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.drag(note.part('message', 'Answer'), [0, -70])
    expect(note.code()).toBe(
      chart.replace('  A->>B: Ask\n  B-->>A: Answer', '  B-->>A: Answer\n  A->>B: Ask'),
    )
    expect(note.messages()).toEqual(['Answer', 'Ask', 'Again'])
    await note.key('z', { metaKey: true })
    expect(note.text()).toBe(before)
    expect(note.messages()).toEqual(['Ask', 'Answer', 'Again'])
  })

  it('shows what a drag would give, and forgets it with Escape', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.drag(note.part('message', 'Answer'), [0, 90], { drops: false })
    expect(note.messages()).toEqual(['Ask', 'Again', 'Answer'])
    expect(document.querySelector('.sequence-lift')).not.toBeNull()
    expect(note.text()).toBe(before)
    await note.key('Escape')
    expect(note.messages()).toEqual(['Ask', 'Answer', 'Again'])
    expect(document.querySelector('.sequence-lift')).toBeNull()
    expect(note.text()).toBe(before)
  })

  it('moves someone to the other side', async () => {
    const note = await openWith(chart)
    await note.drag(note.part('person', 'Ann'), [400, 0])
    expect(note.people()).toEqual(['Bob', 'Ann'])
    expect(note.code()).toBe(
      chart.replace('  participant A as Ann\n  actor B as Bob', '  actor B as Bob\n  participant A as Ann'),
    )
  })

  it('names someone whose name in the code has spaces, and keeps them picked', async () => {
    const note = await openWith('sequenceDiagram\n  Web App->>B: Ask\n  B-->>Web App: Answer')
    await note.click(note.part('person', 'Web App'))
    await note.key('Enter')
    note.type('Shop')
    await note.key('Enter')
    expect(note.people()).toEqual(['Shop', 'B'])
    expect(note.code()).toBe(
      'sequenceDiagram\n  participant A as Shop\n  participant B\n  A->>B: Ask\n  B-->>A: Answer',
    )
    expect(note.part('person', 'Shop').classList).toContain('is-picked')
    await note.key('z', { metaKey: true })
    expect(note.people()).toEqual(['Web App', 'B'])
  })

  it('pulls a message out of a line, then adds its reply', async () => {
    const note = await openWith(chart)
    const before = note.text()
    const line = note.part('line', 'Ann'),
      [x, y] = note.middle(line)
    const { height } = line.querySelector<SVGGraphicsElement>('.sequence-area')!.getBBox()
    const from: [number, number] = [x, y + height / 2 - 2]
    await note.drag(line, [note.middle(note.part('line', 'Bob'))[0] - x, 0], { from })
    note.type('Thanks & bye; #1')
    await note.key('Enter', { metaKey: true })
    note.type('Bye')
    await note.key('Enter')
    expect(note.code()).toBe(chart + '\n  A->>B: Thanks & bye#59; #35;1\n  B-->>A: Bye')
    // A message and its text are one step.
    await note.key('z', { metaKey: true })
    expect(note.code()).toBe(chart + '\n  A->>B: Thanks & bye#59; #35;1')
    await note.key('z', { metaKey: true })
    expect(note.text()).toBe(before)
  })

  it('adds someone where a message is dropped, and undoes it all at once', async () => {
    const note = await openWith(chart)
    const before = note.text()
    const line = note.part('line', 'Bob'),
      [x] = note.middle(line)
    const top = note.middle(note.part('message', 'Ask'))[1]
    await note.drag(line, [150, 0], { from: [x, top - 30] })
    note.type('Cleo')
    await note.key('Enter')
    note.type('Hello')
    await note.key('Enter')
    expect(note.people()).toEqual(['Ann', 'Bob', 'Cleo'])
    expect(note.code()).toBe(
      chart
        .replace('actor B as Bob', 'actor B as Bob\n  participant C as Cleo')
        .replace('  A->>B: Ask', '  B->>C: Hello\n  A->>B: Ask'),
    )
    await note.key('z', { metaKey: true })
    expect(note.text()).toBe(before)
  })

  it('has room for a text that is typed, but only until then', async () => {
    const note = await openWith(chart)
    await note.click(note.part('person', 'Ann'))
    const height = () => Number(document.querySelector('.sequence-stage')!.getAttribute('height'))
    await note.key('Enter', { metaKey: true })
    const open = height()
    expect(note.code()).toBe(chart + '\n  A->>B:')
    await note.key('Enter')
    expect(note.code()).toBe(chart + '\n  A->>B:')
    expect(height()).toBeLessThan(open)
  })

  it('has what was typed for a new message before that was drawn', async () => {
    const note = await openWith(chart)
    await note.click(note.part('message', 'Again'))
    await note.do(() => hurry('Mod-Enter', 'Yes', 'Mod-Enter', 'Why', 'Enter'))
    expect(note.code()).toContain('    A->>B: Again\n    B-->>A: Yes\n    A->>B: Why\n  end')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('has all that was typed for a new diagram before that was open', async () => {
    const code = 'sequenceDiagram\n  participant A as First\n  participant B as Second'
    const typed = () => hurry('Ann', 'Enter', 'Bob', 'Enter', 'Mod-Enter', 'Hello', 'Enter')
    const note = await openDiagram(code, '\n', { isNew: true }, typed)
    expect(note.code()).toBe(code.replace('First', 'Ann').replace('Second', 'Bob') + '\n  B->>A: Hello')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('puts a frame around the picked messages', async () => {
    const note = await openWith(chart)
    await note.click(note.part('message', 'Ask'))
    await note.click(note.part('message', 'Answer'), { shiftKey: true })
    await note.press('More frames')
    const items = [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
    expect(items.map((one) => one.textContent.trim())).toEqual([
      ...['Loop', 'Either or', 'Optional', 'At the same time', 'Critical', 'Stop'],
    ])
    await note.do(() => items[1].click())
    note.type('It is new')
    await note.key('Enter')
    const framed = chart.replace(
      '  A->>B: Ask\n  B-->>A: Answer',
      '  alt It is new\n    A->>B: Ask\n    B-->>A: Answer\n  end',
    )
    expect(note.code()).toBe(framed)
    await note.press('Kind')
    const kinds = [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
    expect(kinds.filter((one) => one.ariaChecked === 'true')).toEqual([kinds[1]])
    await note.do(() => kinds[2].click())
    expect(note.code()).toBe(framed.replace('alt', 'opt'))
    await note.press('Ungroup')
    expect(note.code()).toBe(chart)
  })

  it('has what fits to a part in its right-click menu', async () => {
    const note = await openWith(chart)
    const names = [...(await note.menu(note.part('message', 'Ask'))).keys()]
    expect(names).toEqual(['Edit text', 'Reply', 'Add note', 'Put in a loop', 'Style', 'Delete message'])
  })

  it('adds someone at the place without any part that was clicked', async () => {
    const note = await openWith(chart)
    const [x] = note.middle(note.part('person', 'Bob'))
    const menu = await note.menu(undefined, [x - 5, 0])
    expect([...menu.keys()].slice(0, 5)).toEqual([
      'Add box',
      'Add person',
      'Add note',
      'Add loop',
      'Show numbers',
    ])
    await note.do(() => menu.get('Add box')!.click())
    expect(note.code()).toMatch(/participant A as Ann\n {2}participant C\b.*\n {2}actor B as Bob\n/)
  })

  it('works with the keyboard alone', async () => {
    const note = await openWith(chart)
    const said = () => document.querySelector('.folio-diagram [role=status]')?.textContent
    await note.key('Tab')
    expect(said()).toBe('Ann')
    await note.key('ArrowRight')
    expect(note.people()).toEqual(['Bob', 'Ann'])
    await note.key('Tab')
    await note.key('Tab', { shiftKey: true })
    await note.key('Tab', { shiftKey: true })
    expect(said()).toBe('Bob')
    for (let i = 0; i < 2; i++) await note.key('Tab')
    expect(said()).toBe('Ann to Bob: Ask')
    await note.key('ArrowDown')
    expect(note.messages()).toEqual(['Answer', 'Ask', 'Again'])
    await note.key('x')
    expect(document.querySelector<HTMLTextAreaElement>('.diagram-text')?.value).toBe('x')
    await note.key('Escape')
    await note.key('Delete')
    expect(note.messages()).toEqual(['Answer', 'Again'])
  })

  it('says so when someone can’t be moved to a place, and changes nothing', async () => {
    const note = await openWith(
      'sequenceDiagram\n  A->>B: Ask\n  create participant C\n  B->>C: New\n  C->>A: Hi',
    )
    await note.key('Tab')
    await note.key('ArrowRight')
    expect(note.people()).toEqual(['B', 'A', 'C'])
    const moved = note.text()
    await note.key('ArrowRight')
    expect(note.onError.mock.calls).toEqual([['That can only be changed in the code of the diagram.']])
    expect(note.text()).toBe(moved)
    expect(note.people()).toEqual(['B', 'A', 'C'])
  })

  it('leaves an undo alone that comes while a move is drawn', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.click(note.part('message', 'Ask'))
    await note.key('ArrowDown')
    const moved = note.text()
    const renderer = holdRenderer()
    await note.key('ArrowDown')
    await renderer.asked
    await note.key('z', { metaKey: true })
    await note.do(renderer.release)
    expect(note.text()).toBe(before)
    expect(note.messages()).toEqual(['Ask', 'Answer', 'Again'])
    await note.key('z', { metaKey: true, shiftKey: true })
    expect(note.text()).toBe(moved)
  })

  it('leaves an undo alone that comes while a new text is drawn', async () => {
    const note = await openWith(chart)
    const before = note.text()
    await note.click(note.part('message', 'Ask'))
    await note.key('Enter')
    note.type('Other')
    const renderer = holdRenderer()
    await note.key('Enter')
    await renderer.asked
    expect(note.code()).toContain('A->>B: Other')
    await note.key('z', { metaKey: true })
    await note.do(renderer.release)
    expect(note.text()).toBe(before)
    expect(note.messages()).toEqual(['Ask', 'Answer', 'Again'])
  })

  it('keeps what another device wrote while a change is drawn', async () => {
    const note = await openWith(chart)
    await note.click(note.part('message', 'Again'))
    const renderer = holdRenderer()
    await note.key('Enter', { metaKey: true })
    await renderer.asked
    const synced = note.text().replace('B: Ask', 'B: Hello')
    await note.do(() => note.sync(synced))
    await note.do(renderer.release)
    expect(note.text()).toBe(synced)
    expect(note.messages()).toEqual(['Hello', 'Answer', 'Again'])
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.activeElement).toBe(note.canvas())
  })

  it('keeps the line endings of the note', async () => {
    const note = await openWith(chart, '\r\n')
    await note.click(note.part('message', 'Ask'))
    await note.press('Note')
    note.type('One\nTwo')
    await note.key('Enter')
    expect(note.text()).toContain('  Note over A,B: One<br>Two\r\n')
    expect(note.text().replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
  })

  it('opens as code when there is a mistake, and goes on once that is gone', async () => {
    const note = await openWith('sequenceDiagram\n  A->>B: Hi\n  loop')
    const { view } = note
    expect(note.canvas()).toBeNull()
    expect(view.state.facet(openView)?.markdown).toBe(true)
    const end = view.state.doc.toString().indexOf('loop') + 4
    await note.do(() => view.dispatch({ changes: { from: end, insert: '\n    B->>A: Yes\n  end' } }))
    expect(note.canvas()).not.toBeNull()
    expect(note.messages()).toEqual(['Hi', 'Yes'])
  })
})

it('makes the picture only out of shapes, colors and text', () => {
  const picture = rebuilt(`<svg viewBox="0 0 9 9" font-family="x;y" onload="a()">
    <script>a()</script><style>* { color: red }</style>
    <g class="note message" data-id="<b>" onclick="a()" style="color: red" filter="url(#a)">
      <text fill="url(https://a.example)" x="1" y="2;" stroke="#fff">Hi <tspan x="3">you</tspan></text>
      <foreignObject><img src="x" onerror="a()"></foreignObject>
      <image href="https://a.example" /><use href="#a" />
    </g></svg>`)
  expect(picture.outerHTML.replace(/\s*\n\s*/g, '')).toBe(
    '<g class="sequence-picture"><g class="seq-note seq-message" data-id="&lt;b&gt;">' +
      '<text x="1" stroke="#fff">Hi <tspan x="3">you</tspan></text></g></g>',
  )
})
