// @vitest-environment jsdom
import './testDom'
import { act } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../api'
import { notify } from '../ui/Toasts'
import { renderView } from './drawView'
import type { ViewProps } from './viewActions'
import { OtherNotes } from './views'

vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))

const notes = {
  'Trips/Oslo.md':
    '---\nstatus: Booked # soon\nwhen: 2027-01-08\nbudget: 900\npaid: false\ntags: [city]\n---\n#winter\n- [ ] Pack',
  'Trips/Paris.md': '---\nstatus: Idea\nwhen: 2026-12-28\nbudget: 1200\npaid: true\n---\n- [x] Read',
  'Trips/Rome.md': 'No properties yet.\n',
}

/** A view with a vault behind it that keeps its notes in memory. */
async function open(source: string, texts: Record<string, string> = notes) {
  const files = new Map(Object.entries(texts))
  const entry = (path: string): Entry => ({ kind: 'note', path, id: path, revision: 1, hash: path, size: 1 })
  const host = document.body.appendChild(document.createElement('div'))
  const [controller, others] = [new AbortController(), new OtherNotes()]
  const onError = vi.fn()
  const onLink = vi.fn()
  const props = {
    doc: { id: 'Home.md', path: 'Home.md' },
    entries: [...files.keys()].map(entry),
    read: async (id: string) => ({ text: files.get(id)! }),
    editNote: async (id: string, change: (text: string) => string) => {
      const before = files.get(id)!
      const after = change(before)
      files.set(id, after)
      return { before, after }
    },
    onLink,
    onError,
  } as unknown as ViewProps
  const draw = (next = source) => act(async () => renderView(host, next, props, controller.signal, others))
  await draw()
  onTestFinished(async () => {
    await act(async () => controller.abort())
    host.remove()
  })
  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
  const run = (action: () => unknown) =>
    act(async () => {
      action()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  const field = () => document.querySelector<HTMLInputElement>('.view-editor input')!
  return {
    host,
    files,
    props,
    onError,
    onLink,
    draw,
    all,
    run,
    field,
    /** The words in every row. */
    rows: () => all('.view-rows tbody tr, .view-rows li').map((row) => row.textContent.trim()),
    cell: (note: string, column: number) =>
      all('.view-rows tbody tr')
        .find((row) => row.textContent.includes(note))!
        .querySelectorAll<HTMLElement>('td')[column],
    click: (element: HTMLElement) => run(() => element.click()),
    key: (key: string, init: KeyboardEventInit = {}, target: Element = document.activeElement!) =>
      run(() =>
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })),
      ),
    write: (value: string) =>
      run(() => {
        const input = field()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }),
    /** Presses Undo in the last message. */
    undo: () => run(() => vi.mocked(notify).mock.lastCall![1]!()),
  }
}

beforeEach(() => {
  localStorage.clear()
  vi.mocked(notify).mockClear()
})

describe('changing values in a table', () => {
  const table = 'folder: Trips\ncolumns: [note, status, when, budget, paid, tags, folder]'

  it('writes a text into its note, and takes it back', async () => {
    const view = await open(table)
    await view.click(view.cell('Oslo', 1))
    expect(view.field().value).toBe('Booked')
    await view.write('On hold')
    await view.key('Enter', {}, view.field())
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'].replace('Booked', 'On hold'))
    expect(view.cell('Oslo', 1).textContent).toBe('On hold')
    expect(notify).toHaveBeenLastCalledWith('Changed status of “Oslo”', expect.any(Function))
    await view.undo()
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'])
    expect(view.cell('Oslo', 1).textContent).toBe('Booked')
  })

  it('offers the values of the other notes', async () => {
    const view = await open(table)
    await view.click(view.cell('Rome', 1))
    const values = view.all('.view-editor [role=option]')
    expect(values.map((one) => one.textContent)).toEqual(['Booked', 'Idea'])
    await view.click(values[1])
    expect(view.files.get('Trips/Rome.md')).toBe('---\nstatus: Idea\n---\nNo properties yet.\n')
  })

  it('has a field for each kind of value', async () => {
    const view = await open(table)
    const typeOf = async (column: number) => {
      await view.click(view.cell('Oslo', column))
      const { type } = view.field()
      await view.key('Escape', {}, view.field())
      return type
    }
    expect([await typeOf(2), await typeOf(3)]).toEqual(['date', 'number'])
    // The note without it gets a value like that of the others.
    await view.click(view.cell('Rome', 3))
    await view.write('300')
    await view.key('Enter', {}, view.field())
    expect(view.files.get('Trips/Rome.md')).toContain('budget: 300\n')
    await view.click(view.cell('Oslo', 4).querySelector('input')!)
    expect(view.files.get('Trips/Oslo.md')).toContain('paid: true')
    expect(view.cell('Oslo', 4).querySelector('input')!.checked).toBe(true)
  })

  it('changes the tags of the property and leaves those in the text alone', async () => {
    const view = await open(table)
    expect(view.cell('Oslo', 5).textContent).toBe('city, winter')
    await view.click(view.cell('Oslo', 5))
    const selected = () => view.all('.view-editor [aria-selected=true]').map((one) => one.textContent)
    expect(selected()).toEqual(['city'])
    await view.write('snow')
    await view.key('Enter', {}, view.field())
    expect(selected()).toEqual(['city', 'snow'])
    await view.key('Enter', {}, view.field())
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'].replace('[city]', '[city, snow]'))
    expect(view.cell('Oslo', 5).textContent).toBe('city, snow, winter')
  })

  it('can not change the name, the place and the last edit of a note', async () => {
    const view = await open('columns: [note, folder, path, edited, status]')
    const editable = [...view.cell('Oslo', 0).parentElement!.children].map((cell) =>
      cell.matches('.is-editable'),
    )
    expect(editable).toEqual([false, false, false, true, true])
    // No entry has a date here, so it could be a property.
    view.props.entries = view.props.entries.map((entry) => ({ ...entry, editedAt: '2026-12-24T10:00:00Z' }))
    await view.draw()
    expect(view.cell('Oslo', 3).matches('.is-editable')).toBe(false)
  })

  it('changes nothing and shows the note anew if the value is another one now', async () => {
    const view = await open(table)
    const changed = notes['Trips/Oslo.md'].replace('Booked', 'Done')
    view.files.set('Trips/Oslo.md', changed)
    await view.click(view.cell('Oslo', 1))
    await view.write('On hold')
    await view.key('Enter', {}, view.field())
    expect(view.files.get('Trips/Oslo.md')).toBe(changed)
    expect(view.cell('Oslo', 1).textContent).toBe('Done')
    expect(view.onError).toHaveBeenCalledWith('This note has changed. The view now shows what is in it.')
  })

  it('only takes back its own change if the note went on', async () => {
    const view = await open(table)
    await view.click(view.cell('Oslo', 4).querySelector('input')!)
    view.files.set('Trips/Oslo.md', view.files.get('Trips/Oslo.md') + '\nMore')
    await view.undo()
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'] + '\nMore')
  })

  it('goes from cell to cell with the arrow keys, and undoes with the keyboard', async () => {
    const view = await open(table)
    view.cell('Oslo', 0).querySelector('button')!.focus()
    await view.key('ArrowRight')
    expect(document.activeElement).toBe(view.cell('Oslo', 1))
    await view.key('ArrowDown')
    expect(document.activeElement).toBe(view.cell('Paris', 1))
    await view.key('Enter')
    await view.write('')
    await view.key('Enter', {}, view.field())
    expect(view.files.get('Trips/Paris.md')).toContain('status: ""\n')
    expect(document.activeElement).toBe(view.cell('Paris', 1))
    await view.key('z', { metaKey: true })
    expect(view.files.get('Trips/Paris.md')).toBe(notes['Trips/Paris.md'])
  })

  it('only shows the notes where nothing can be changed', async () => {
    const view = await open(table)
    view.props.editNote = undefined
    await view.draw()
    expect(view.all('.is-editable')).toEqual([])
  })
})

describe('a view of tasks', () => {
  it('ticks a task in its note', async () => {
    const view = await open('source: tasks\nlayout: list\ncolumns: [task, note]')
    const box = (label: string) => view.host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    expect([box('Pack').checked, box('Read').checked]).toEqual([false, true])
    await view.click(box('Pack'))
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'].replace('[ ]', '[x]'))
    expect(box('Pack').checked).toBe(true)
    expect(notify).toHaveBeenLastCalledWith('“Pack” is done', expect.any(Function))
    await view.undo()
    expect(box('Pack').checked).toBe(false)
    expect(view.onLink).not.toHaveBeenCalled()
  })

  it('has the checkbox at the state if the task does not show', async () => {
    const view = await open('source: tasks\ncolumns: [note, done]')
    expect(view.rows()).toEqual(['Oslo Open', 'Paris Done'])
    await view.click(view.cell('Paris', 1).querySelector('input')!)
    expect(view.rows()).toEqual(['Oslo Open', 'Paris Open'])
  })
})

describe('groups', () => {
  const grouped = 'columns: [note]\ngroup: status'

  it('puts rows under the names of their groups', async () => {
    const view = await open(grouped)
    expect(view.rows()).toEqual(['Booked1', 'Oslo', 'Idea1', 'Paris', 'No status1', 'Rome'])
    await view.draw(grouped + '\norder: [~, Idea, Later]\nhidden: [Booked]')
    expect(view.rows()).toEqual(['No status1', 'Rome', 'Idea1', 'Paris'])
    expect(view.host.querySelector('small')!.textContent).toBe('2 notes')
    await view.draw(grouped + '\nlimit: 2')
    expect(view.host.querySelector('small')!.textContent).toBe('2 of 3 notes')
    expect(view.rows().at(-1)).toBe('No status0 of 1')
  })

  it('keeps a closed group closed, also in another layout', async () => {
    const view = await open(grouped)
    await view.click(view.all('.view-group')[0])
    expect(view.rows()).not.toContain('Oslo')
    expect(view.all('.view-group')[0].getAttribute('aria-expanded')).toBe('false')
    await view.draw(grouped + '\nlayout: list')
    expect(view.rows()).toEqual(['Paris', 'Rome'])
    await view.click(view.all('.view-group')[0])
    expect(view.rows()).toEqual(['Oslo', 'Paris', 'Rome'])
  })
})
