// @vitest-environment jsdom
import '../testing/testDom'
import { act } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { notify } from '../../ui/Toasts'
import { dateLabel } from '../../vault/dates'
import { renderView } from './drawView'
import type { ViewProps } from './viewActions'
import { OtherNotes } from './views'
import { changeSettings, type KeepSettings } from './viewSettings'

const closeNotice = vi.hoisted(() => vi.fn())
vi.mock('../../ui/Toasts', () => ({ notify: vi.fn(() => closeNotice) }))
// These tests tell React when to draw.
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

const notes = {
  'Trips/Oslo.md':
    '---\nstatus: Booked # soon\nwhen: 2027-01-08\nbudget: 900\npaid: false\ntags: [city]\n---\n#winter\n- [ ] Pack',
  'Trips/Paris.md': '---\nstatus: Idea\nwhen: 2026-12-28\nbudget: 1200\npaid: true\n---\n- [x] Read',
  'Trips/Rome.md': 'No properties yet.\n',
}

/** A view with a vault behind it that keeps its notes in memory. */
async function open(source: string, texts: Record<string, string> = notes, more: Partial<ViewProps> = {}) {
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
    createNote: async (path: string, _: 'note', text: string) => {
      files.set(path, text)
      props.entries = [...props.entries, entry(path)]
      others.changed(path)
      return entry(path)
    },
    onLink,
    onError,
    ...more,
  } as unknown as ViewProps
  let yaml = source
  const keep = vi.fn<KeepSettings>((settings) => {
    for (const { from, to, insert } of changeSettings(yaml, settings).toReversed())
      yaml = yaml.slice(0, from) + insert + yaml.slice(to)
    void renderView(host, yaml, props, controller.signal, others)
  })
  const draw = (next = source) =>
    act(async () => {
      yaml = next
      await renderView(host, next, props, controller.signal, others, keep)
    })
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
  /** Waits for what comes some frames later. React may draw all the time, also on a slow machine. */
  const until = async (check: () => void) => {
    const end = performance.now() + 20_000
    for (;;) {
      await run(() => {})
      try {
        return check()
      } catch (error) {
        if (performance.now() > end) throw error
      }
    }
  }
  const field = () => document.querySelector<HTMLInputElement>('.view-editor input')!
  return {
    host,
    files,
    props,
    keep,
    onError,
    onLink,
    draw,
    all,
    run,
    until,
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

/** A click right after a drop is a part of the drag, so it does nothing. */
const afterDrop = () => new Promise((resolve) => setTimeout(resolve, 60))

beforeEach(() => {
  localStorage.clear()
  vi.mocked(notify).mockClear()
  closeNotice.mockClear()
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

  it.each([
    [[900, 1200, 600], []],
    [
      [4, 5, 4, 5],
      ['4', '5'],
    ],
  ])('offers numbers only if they come back, such as those of a rating: %j', async (numbers, offered) => {
    const texts = numbers.map((n, i): [string, string] => [`Trips/${i}.md`, `---\nstars: ${n}\n---\n`])
    const view = await open('folder: Trips\ncolumns: [note, stars]', Object.fromEntries(texts))
    await view.click(view.cell('0', 1))
    expect(view.all('.view-editor [role=option]').map((one) => one.textContent)).toEqual(offered)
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

  it.each(['" foo "', '[a, a]', '[a, ""]', "'it''s'", '1e3', '[a, b]'])(
    'leaves %s as it is when nothing is changed',
    async (value) => {
      const text = `---\nstatus: ${value}\n---\n`
      const view = await open('columns: [note, status]', { 'A.md': text })
      await view.click(view.cell('A', 1))
      await view.key('Enter', {}, view.field())
      expect(view.all('.view-editor')).toEqual([])
      expect(view.files.get('A.md')).toBe(text)
      expect(notify).not.toHaveBeenCalled()
    },
  )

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

  it('does not add what was typed to find another value of a list', async () => {
    const view = await open(table, { ...notes, 'Trips/Rome.md': '---\ntags: [hiking]\n---\n' })
    await view.click(view.cell('Oslo', 5))
    await view.write('hik')
    await view.click(view.all('.view-editor [role=option]')[0])
    expect(view.field().value).toBe('')
    await view.key('Enter', {}, view.field())
    expect(view.files.get('Trips/Oslo.md')).toContain('tags: [city, hiking]\n')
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

  it('takes a new property away again if the note went on', async () => {
    const view = await open(table)
    await view.click(view.cell('Rome', 1))
    await view.click(view.all('.view-editor [role=option]')[0])
    view.files.set('Trips/Rome.md', view.files.get('Trips/Rome.md') + 'More')
    await view.undo()
    expect(view.files.get('Trips/Rome.md')).toBe(notes['Trips/Rome.md'] + 'More')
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
    expect(closeNotice).not.toHaveBeenCalled()
    await view.key('z', { metaKey: true })
    expect(view.files.get('Trips/Paris.md')).toBe(notes['Trips/Paris.md'])
    // The message about the change says nothing true any more.
    expect(closeNotice).toHaveBeenCalledOnce()
  })

  it('only shows the notes where nothing can be changed', async () => {
    const view = await open(table)
    view.props.editNote = undefined
    await view.draw()
    expect(view.all('.is-editable')).toEqual([])
  })
})

describe('a list', () => {
  it('names a number and a tick, and leaves out what is empty', async () => {
    const view = await open('layout: list\ncolumns: [note, when, budget, paid, tags]')
    const items = view.all('.view-rows li').map((row) => [...row.children].map((one) => one.textContent))
    expect(items).toEqual([
      ['Oslo', dateLabel('2027-01-08'), 'budget 900', 'city, winter'],
      ['Paris', dateLabel('2026-12-28'), 'budget 1200', 'paid'],
      ['Rome'],
    ])
  })

  it('does not repeat what the name of the group says', async () => {
    const list = 'layout: list\ncolumns: [note, status, budget]\ngroup: status'
    const view = await open(list)
    expect(view.rows()).toEqual(['Oslobudget 900', 'Parisbudget 1200', 'Rome'])
    await view.draw(list.replace('list', 'cards'))
    expect(view.all('.view-card-values').map((one) => one.textContent)).toEqual(['budget 900', 'budget 1200'])
  })

  it('can begin with a property, which then has the link', async () => {
    const view = await open('layout: list\ncolumns: [status, budget]')
    expect(view.rows()).toEqual(['Bookedbudget 900', 'Ideabudget 1200', '—'])
    await view.click(view.all('.fr-link')[2])
    expect(view.onLink).toHaveBeenCalledWith('Trips/Rome.md', false, 'Home.md')
  })

  it('says only once whether a task is done', async () => {
    const view = await open('source: tasks\nlayout: list\ncolumns: [task, done, note]')
    expect(view.rows()).toEqual(['PackOslo', 'ReadParis'])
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

describe('cards', () => {
  const picture = (path: string): Entry => ({
    kind: 'asset',
    path,
    id: path,
    revision: 1,
    hash: path,
    size: 9,
  })
  // The cards are only near the screen when a test says so.
  function screen() {
    const watched = new Map<Element, (records: { isIntersecting: boolean }[]) => void>()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly run: (records: { isIntersecting: boolean }[]) => void) {}
        observe = (element: Element) => void watched.set(element, this.run)
        disconnect() {}
      },
    )
    return (card: HTMLElement) => watched.get(card.querySelector('.view-cover')!)!([{ isIntersecting: true }])
  }
  const covered = {
    'Trips/Oslo.md': '---\nstatus: Booked\nbudget: 900\n---\n![[a.png]]',
    'Trips/Paris.md': '# Paris\n\nA **long** weekend. ![](gone.png)',
    'Trips/Rome.md': '',
  }

  it('leave out the code of what a note shows as a view or a diagram', async () => {
    const near = screen()
    const view = await open('layout: cards', {
      'Overview.md':
        'All trips.\n\n```folio-view\nsource: notes\n```\n\n~~~~mermaid\nflowchart LR\n~~~~\n\n```js\nrun()\n```\nThe end.',
    })
    await view.run(() => near(view.all('.view-card')[0]))
    expect(view.host.querySelector('.view-cover')!.textContent).toBe('All trips.\nrun()\nThe end.')
  })

  it('show the first picture, or how the text begins, once they are near', async () => {
    const near = screen()
    const view = await open('layout: cards\ncolumns: [note, status, budget]', covered)
    const assetURL = vi.fn(async (id: string) => 'blob:' + id)
    view.props.assetURL = assetURL
    view.props.entries = [...view.props.entries, picture('Trips/a.png')]
    const read = vi.spyOn(view.props, 'read')
    await view.draw()
    read.mockClear()
    const cards = view.all('.view-card')
    expect(cards.map((card) => card.textContent)).toEqual(['OsloBookedbudget 900', 'Paris', 'Rome'])
    expect(read).not.toHaveBeenCalled()
    await view.run(() => near(cards[0]))
    expect(read.mock.calls).toEqual([['Trips/Oslo.md']])
    expect(cards[0].querySelector('img')!.src).toBe('blob:Trips/a.png')
    expect(cards[0].querySelector('img')!.alt).toBe('')
    // A heading with the name of the note would be there twice.
    await view.run(() => near(cards[1]))
    expect(cards[1].querySelector('.view-cover')!.textContent).toBe('A long weekend.')
    await view.run(() => near(cards[2]))
    expect(cards[2].querySelector('.view-cover')!.innerHTML).toContain('<svg')
    expect(assetURL).toHaveBeenCalledTimes(1)
    await view.run(() => cards[0].querySelector('img')!.dispatchEvent(new Event('error')))
    expect(cards[0].querySelector('img')).toBeNull()
    await view.click(cards[1])
    expect(view.onLink).toHaveBeenCalledWith('Trips/Paris.md', false, 'Home.md')
  })

  it('show all of them for a PDF, and say when each is there', async () => {
    const waits: Promise<unknown>[] = []
    const view = await open('layout: cards', covered, { wait: (task) => void waits.push(task) })
    await act(() => Promise.all(waits))
    // The picture is not in this vault, and the last note has nothing to show.
    expect(view.all('.view-cover').map((one) => one.textContent)).toEqual(['a.png', 'A long weekend.', ''])
  })

  it('can be in groups, and have tasks', async () => {
    screen()
    const view = await open('layout: cards\ngroup: status')
    expect(view.all('.view-group').map((one) => one.textContent)).toEqual(['Booked1', 'Idea1', 'No status1'])
    await view.draw('layout: cards\nsource: tasks')
    expect(view.all('.view-card').map((one) => one.textContent.trim())).toEqual(
      ['Pack Oslo', 'Read Paris'].map((one) => one.replace(' ', '')),
    )
    expect(view.all('.view-cover')).toEqual([])
  })
})

describe('a board', () => {
  const board = 'layout: board\ncolumns: [note, status, budget, paid, tags]'
  type View = Awaited<ReturnType<typeof open>>
  const columns = (view: View) =>
    view.all('.view-column').map((column) => {
      const cards = [...column.querySelectorAll('.view-card .fr-link')].map((one) => one.textContent)
      return [column.ariaLabel, ...cards].join(': ')
    })
  const header = (priority: string) => `---\npriority: ${priority}\n---\n`
  /** Gives the columns their places, side by side, and returns a mouse to drag with. */
  function layOut(view: View) {
    const placeOf = (element: Element) =>
      200 * Math.max(view.all('.view-column').indexOf(element.closest<HTMLElement>('.view-column')!), 0)
    const places = [
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.matches('.view-board')) return new DOMRect(0, 0, 800, 400)
        const height = this.matches('.view-card, .view-card *') ? 50 : 400
        // There is some space between two columns.
        return new DOMRect(placeOf(this), 0, 192, height)
      }),
      vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
        return placeOf(this)
      }),
    ]
    onTestFinished(() => places.forEach((place) => place.mockRestore()))
    return (type: string, clientX: number, target: EventTarget = document, clientY = 20) =>
      view.run(() =>
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0, buttons: 1 }),
        ),
      )
  }
  async function moveTo(view: View, name: string, to: string, from = '') {
    const column = from ? `[aria-label="${from}"] ` : ''
    await view.click(view.host.querySelector<HTMLElement>(`${column}[aria-label="Move “${name}”"]`)!)
    await view.click(view.all('[role=menuitemradio]').find((one) => one.textContent === to)!)
  }

  it('has a column for each status, and one for notes without it', async () => {
    const view = await open(board)
    expect(columns(view)).toEqual(['Booked: Oslo', 'Idea: Paris', 'No status: Rome'])
    // Empty values, the status and boxes that are not ticked would only be noise.
    expect(view.all('.view-card').map((card) => card.innerText || card.textContent)).toEqual([
      'Oslobudget 900city, winter',
      'Parisbudget 1200paid',
      'Rome',
    ])
    await view.draw(board + '\norder: [Idea, Later]\nhidden: [""]')
    expect(columns(view)).toEqual(['Idea: Paris', 'Later', 'Booked: Oslo'])
  })

  it('opens a note with a click on its card', async () => {
    const view = await open(board)
    await view.click(view.all('.view-card')[0])
    expect(view.onLink).toHaveBeenCalledWith('Trips/Oslo.md', false, 'Home.md')
  })

  it('moves a card with the menu, which keeps the focus', async () => {
    const view = await open(board)
    await moveTo(view, 'Oslo', 'Idea')
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'].replace('Booked', 'Idea'))
    expect(columns(view)).toEqual(['Booked', 'Idea: Oslo: Paris', 'No status: Rome'])
    expect(document.activeElement!.ariaLabel).toBe('Move “Oslo”')
    expect(notify).toHaveBeenLastCalledWith('Moved “Oslo” to Idea', expect.any(Function))
    expect(view.onLink).not.toHaveBeenCalled()
    await view.undo()
    expect(columns(view)).toEqual(['Booked: Oslo', 'Idea: Paris', 'No status: Rome'])
  })

  it('keeps a column when its last card leaves', async () => {
    const view = await open(board + '\nhidden: [Later]\norder: [Later]')
    // Another card is left, or there is none for the column in any case.
    await moveTo(view, 'Rome', 'Idea')
    expect(columns(view)).toEqual(['Booked: Oslo', 'Idea: Paris: Rome'])
    await moveTo(view, 'Rome', 'Booked')
    expect(view.keep).not.toHaveBeenCalled()
    await moveTo(view, 'Paris', 'Booked')
    expect(view.keep).toHaveBeenLastCalledWith({ order: ['Booked', 'Idea', 'Later'] })
    expect(columns(view)).toEqual(['Booked: Oslo: Paris: Rome', 'Idea'])
    await moveTo(view, 'Paris', 'Idea')
    await moveTo(view, 'Paris', 'Booked')
    expect(columns(view)).toEqual(['Booked: Oslo: Paris: Rome', 'Idea'])
    expect(view.keep).toHaveBeenCalledTimes(1)
  })

  it('writes nothing about a column if its card can not leave', async () => {
    const view = await open(board + '\ngroup: tags')
    await moveTo(view, 'Oslo', 'No tags', 'winter')
    expect(view.onError).toHaveBeenCalled()
    expect(view.keep).not.toHaveBeenCalled()
  })

  it('takes a value away, and replaces only one in a list', async () => {
    const view = await open(board)
    await moveTo(view, 'Paris', 'No status')
    expect(view.files.get('Trips/Paris.md')).toContain('status: ""\n')
    await view.draw(board + '\ngroup: tags')
    expect(columns(view)).toEqual(['city: Oslo', 'winter: Oslo', 'No tags: Paris: Rome'])
    await moveTo(view, 'Rome', 'city')
    expect(view.files.get('Trips/Rome.md')).toBe('---\ntags: [city]\n---\nNo properties yet.\n')
    await moveTo(view, 'Rome', 'winter')
    expect(view.files.get('Trips/Rome.md')).toContain('tags: [winter]')
    // The tag winter is a word in the text of this one.
    await moveTo(view, 'Oslo', 'No tags', 'winter')
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'])
    expect(view.onError).toHaveBeenCalledWith('The tag “winter” is in the text of “Oslo”. Change it there.')
  })

  it('moves a card whose note spells the tag of its column in another way', async () => {
    const view = await open(board + '\ngroup: tags', {
      'One.md': '---\ntags: [Work]\n---\n',
      'Two.md': '---\ntags: [plan, work]\n---\n',
      'Three.md': '---\ntags: ["#WORK"]\n---\n',
      'Four.md': '---\ntags: [Later]\n---\n',
    })
    expect(columns(view)).toEqual(['Later: Four', 'plan: Two', 'Work: One: Three: Two'])
    await moveTo(view, 'Two', 'Later', 'Work')
    expect(view.files.get('Two.md')).toBe('---\ntags: [plan, Later]\n---\n')
    await moveTo(view, 'Three', 'No tags', 'Work')
    expect(view.files.get('Three.md')).toBe('---\ntags: []\n---\n')
    expect(view.onError).not.toHaveBeenCalled()
    expect(columns(view)).toEqual(['Later: Four: Two', 'plan: Two', 'Work: One', 'No tags: Three'])
  })

  it('moves a card to a value of another kind', async () => {
    const values = { One: '1', Two: 'Later', Three: 'true', Four: 'maybe' }
    const view = await open(
      board + '\ngroup: priority\norder: [Soon]',
      Object.fromEntries(Object.entries(values).map(([name, value]) => [name + '.md', header(value)])),
    )
    for (const [name, to] of [
      ['Two', '1'],
      ['One', 'maybe'],
      ['Three', 'maybe'],
      ['Three', '1'],
      ['Two', 'Soon'],
    ]) {
      await moveTo(view, name, to)
      expect(view.files.get(name + '.md')).toBe(header(to))
    }
    expect(view.onError).not.toHaveBeenCalled()
  })

  it('shares its room between the columns', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        `N${i}.md`,
        `---\nstatus: ${i < 9 ? 'A' : i < 11 ? 'B' : 'C'}\n---`,
      ]),
    )
    const view = await open('layout: board\nlimit: 8', many)
    expect(view.all('.view-column h3').map((one) => one.textContent)).toEqual(['A5 of 9', 'B2', 'C1'])
    await view.draw('layout: board\nfilters: {status: D}')
    expect(columns(view)).toEqual(['No status'])
    expect(view.all('.view-new')).toHaveLength(1)
  })

  it('has tasks, open and done', async () => {
    const view = await open('source: tasks\nlayout: board\ncolumns: [task, note]')
    expect(columns(view)).toEqual(['Open: Pack', 'Done: Read'])
    await moveTo(view, 'Pack', 'Done')
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'].replace('[ ]', '[x]'))
    expect(columns(view)).toEqual(['Open', 'Done: Pack: Read'])
  })

  it('does not move notes between folders', async () => {
    const view = await open(board + '\ngroup: folder')
    expect(columns(view)).toEqual(['Trips: Oslo: Paris: Rome'])
    expect(view.all('.view-card-menu, .view-new')).toEqual([])
  })

  it('creates a note in a column, with what the filters ask for', async () => {
    const view = await open(board + '\nfolder: Trips\nfilters: {tags: city, paid: false}')
    expect(columns(view)).toEqual(['Booked: Oslo'])
    await view.click(view.all('.view-new')[0])
    const name = document.activeElement as HTMLInputElement
    const write = (value: string) =>
      view.run(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, value)
      })
    await write('Oslo')
    await view.key('Enter')
    expect(view.files.get('Trips/Oslo 2.md') ?? view.files.get('Trips/Oslo (2).md')).toBe(
      '---\ntags: [city]\npaid: false\nstatus: Booked\n---\n',
    )
    // The next one can follow at once.
    expect([document.activeElement, name.value]).toEqual([name, ''])
    await view.key('Escape')
    expect(view.all('.view-new-name')).toEqual([])
  })

  it('gives a name with a slash back, and makes no folder of it', async () => {
    const view = await open(board)
    await view.click(view.all('.view-new')[0])
    const name = document.activeElement as HTMLInputElement
    await view.run(() => name.setRangeText('24/7 support'))
    await view.key('Enter')
    expect(view.onError).toHaveBeenCalledWith('A title cannot contain a slash.')
    expect(name.value).toBe('24/7 support')
    expect(view.files.size).toBe(3)
  })

  it('creates a note with the tags of the filter, the column and the template', async () => {
    const view = await open(board + '\nfolder: Trips\ngroup: tags\nfilters: {tags: city}', {
      ...notes,
      'Templates/Trips.md': '---\nfolder: Trips\ntags: [Winter, plan]\n---\n',
    })
    expect(columns(view)).toEqual(['city: Oslo', 'winter: Oslo'])
    await view.click(view.all('.view-new')[1])
    await view.run(() => (document.activeElement as HTMLInputElement).setRangeText('Alps'))
    await view.key('Enter')
    expect(view.files.get('Trips/Alps.md')).toBe('---\ntags: [Winter, plan, city]\n---\n')
  })

  it('moves a card that is dragged, and shows where it can go', async () => {
    const view = await open('layout: board\nhidden: [Later]')
    const mouse = layOut(view)
    const ghost = () =>
      view.all('.view-card[data-dragging]').map((card) => card.closest('.view-column')!.ariaLabel)
    // Without a note that has none, there is no column for it before a card is dragged.
    await moveTo(view, 'Rome', 'Idea')
    expect(columns(view)).toEqual(['Booked: Oslo', 'Idea: Paris: Rome'])
    await view.run(() => (document.activeElement as HTMLElement).blur())
    await mouse('mousedown', 20, view.all('.view-card')[0])
    await mouse('mousemove', 40)
    expect(columns(view)).toEqual(['Booked: Oslo', 'Idea: Paris: Rome', 'No status'])
    // That makes no room by taking it from the others: they would move away from under the card.
    expect(view.all('.view-board')[0].style.gridAutoColumns).toBe('192px')
    expect(ghost()).toEqual(['Booked'])
    await mouse('mousemove', 260)
    expect(view.all('[data-over]').map((one) => one.ariaLabel)).toEqual(['Idea'])
    // It is already where it would go, in the order of the view, and the numbers wait.
    expect(columns(view)).toEqual(['Booked', 'Idea: Oslo: Paris: Rome', 'No status'])
    expect(view.all('.view-column h3').map((one) => one.textContent)).toEqual([
      'Booked1',
      'Idea2',
      'No status0',
    ])
    expect(ghost()).toEqual(['Idea'])
    // Between two columns it belongs to the nearest one, and outside of the board it goes back.
    await mouse('mousemove', 394)
    expect(ghost()).toEqual(['Idea'])
    await mouse('mousemove', 398)
    expect(ghost()).toEqual(['No status'])
    await mouse('mousemove', 260, document, 900)
    expect([ghost(), view.all('[data-over]')]).toEqual([['Booked'], []])
    await mouse('mousemove', 260)
    await mouse('mouseup', 260)
    expect(ghost()).toEqual([])
    expect(view.all('.view-column h3').map((one) => one.textContent)).toEqual(['Booked0', 'Idea3'])
    expect(columns(view)).toEqual(['Booked', 'Idea: Oslo: Paris: Rome'])
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'].replace('Booked', 'Idea'))
    expect(view.onLink).not.toHaveBeenCalled()
    await afterDrop()
    await view.key('z', { metaKey: true })
    expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'])
    expect(columns(view)).toEqual(['Booked: Oslo', 'Idea: Paris: Rome'])
  })

  describe('with a column that is dragged by its name', () => {
    const name = (view: View, column: string) =>
      view.host.querySelector<HTMLElement>(`[aria-label="${column}"] > h3`)!
    const inBoard = (view: View) => columns(view).slice(0, 3)
    const ghost = (view: View) => view.all('.view-column[data-dragging]').map((one) => one.ariaLabel)

    it('shows it where it would go, and writes the order down', async () => {
      const view = await open(board)
      const mouse = layOut(view)
      await mouse('mousedown', 20, name(view, 'Booked'))
      await mouse('mousemove', 40)
      expect(ghost(view)).toEqual(['Booked'])
      expect(inBoard(view)).toEqual(['Booked: Oslo', 'Idea: Paris', 'No status: Rome'])
      // All of it is lifted, with its cards.
      expect(view.all('.view-dragged .view-column').map((one) => one.textContent)).toEqual([
        'Booked1Oslobudget 900city, winter New note',
      ])
      await mouse('mousemove', 260)
      expect(inBoard(view)).toEqual(['Idea: Paris', 'Booked: Oslo', 'No status: Rome'])
      // It stays there while the pointer does, and also when that slips off the board.
      await mouse('mousemove', 262, document, -90)
      expect(inBoard(view)).toEqual(['Idea: Paris', 'Booked: Oslo', 'No status: Rome'])
      expect(view.keep).not.toHaveBeenCalled()
      await mouse('mouseup', 262, document, -90)
      // Nobody asked for a column without a status that stays when it is empty.
      expect(view.keep.mock.calls).toEqual([[{ order: ['Idea', 'Booked'] }, true]])
      expect([ghost(view), inBoard(view)]).toEqual([[], ['Idea: Paris', 'Booked: Oslo', 'No status: Rome']])
      expect(view.files.get('Trips/Oslo.md')).toBe(notes['Trips/Oslo.md'])
    })

    it('can put it last, behind the one without a value', async () => {
      const view = await open(board)
      const mouse = layOut(view)
      await mouse('mousedown', 20, name(view, 'Booked'))
      for (const x of [40, 260, 900]) await mouse('mousemove', x)
      await mouse('mouseup', 900)
      expect(view.keep.mock.calls).toEqual([[{ order: ['Idea', '', 'Booked'] }, true]])
      expect(inBoard(view)).toEqual(['Idea: Paris', 'No status: Rome', 'Booked: Oslo'])
    })

    it('puts it back with Escape, or when it is dropped where it was', async () => {
      const view = await open(board)
      const mouse = layOut(view)
      const before = columns(view)
      await mouse('mousedown', 20, name(view, 'Booked'))
      for (const x of [40, 260]) await mouse('mousemove', x)
      await view.run(() =>
        document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true })),
      )
      expect([ghost(view), inBoard(view)]).toEqual([[], before])
      await mouse('mouseup', 260)
      await afterDrop()
      await mouse('mousedown', 20, name(view, 'Booked'))
      for (const x of [40, 260, 60]) await mouse('mousemove', x)
      await mouse('mouseup', 60)
      expect([ghost(view), inBoard(view)]).toEqual([[], before])
      expect(view.keep).not.toHaveBeenCalled()
    })

    it('puts it back and says why if the order can not be written', async () => {
      const view = await open(board)
      const mouse = layOut(view)
      view.keep.mockImplementationOnce(() => {
        throw new Error('Change this by hand.')
      })
      await mouse('mousedown', 20, name(view, 'Booked'))
      for (const x of [40, 260]) await mouse('mousemove', x)
      await mouse('mouseup', 260)
      expect(view.onError).toHaveBeenCalledWith('Change this by hand.')
      expect(inBoard(view)).toEqual(['Booked: Oslo', 'Idea: Paris', 'No status: Rome'])
    })

    it('leaves the only one alone', async () => {
      const view = await open(board + '\ngroup: folder')
      const mouse = layOut(view)
      await mouse('mousedown', 20, name(view, 'Trips'))
      await mouse('mousemove', 40)
      expect(ghost(view)).toEqual([])
    })
  })
})

describe('a calendar', () => {
  const calendar = 'layout: calendar\ndate: when\ncolumns: [note, status]'
  const dated = {
    'Trips/Oslo.md': '---\nwhen: 2026-12-10T09:30 # early\nstatus: Booked\n---',
    'Trips/Paris.md': '---\nwhen: 2026-12-10\n---',
    'Trips/Rome.md': '---\nwhen: 2027-01-02\n---',
    'Trips/Crete.md': '---\nwhen: 2027-03-05\n---',
    'Trips/Alps.md': 'No date\n',
  }
  type View = Awaited<ReturnType<typeof open>>
  /** What is written on the days that have something. */
  const days = (view: View) =>
    view
      .all('.view-day-cell')
      .filter((cell) => cell.childElementCount > 1)
      .map((cell) => cell.innerText || [...cell.children].map((one) => one.textContent).join(' '))
  const day = (view: View, date: string) => view.host.querySelector<HTMLElement>(`[data-day="${date}"]`)!
  const title = (view: View) => view.host.querySelector('header h3')!.textContent
  const press = (view: View, name: string) =>
    view.click(view.all('button').find((one) => (one.ariaLabel ?? one.textContent.trim()) === name)!)

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-24T12:00'), toFake: ['Date'] })
    vi.stubGlobal('innerWidth', 1200)
    onTestFinished(() => void vi.useRealTimers())
  })

  it('has the notes on their days, also those of the next month that it shows', async () => {
    const view = await open(calendar, dated)
    expect(title(view)).toBe('December 2026')
    expect(days(view)).toEqual(['10 Paris 09:30Oslo', '2 Rome'])
    expect(view.host.querySelector('[aria-current=date]')!.textContent).toBe('24')
    expect(view.host.querySelector('small')!.textContent).toBe(
      '2 notes · 2 in other months · 1 without a date',
    )
  })

  it('says when only some of the notes show', async () => {
    const view = await open(calendar + '\nlimit: 1', dated)
    expect(days(view)).toEqual(['10 09:30Oslo'])
    const count = () => view.host.querySelector('small')!.textContent
    expect(count()).toBe('1 of 2 notes · 2 in other months · 1 without a date')
    await view.draw(calendar + '\nfilters: {status: Gone}')
    expect(count()).toBe('No matching notes')
  })

  it('goes to other months and back', async () => {
    const view = await open(calendar, dated)
    await press(view, 'Next month')
    expect([title(view), ...days(view)]).toEqual(['January 2027', '2 Rome'])
    // Another view of the note does not lose the place, and neither does this one when it is drawn anew.
    await view.draw()
    expect(title(view)).toBe('January 2027')
    await press(view, 'Today')
    await press(view, 'Previous month')
    expect(title(view)).toBe('November 2026')
    await press(view, 'Today')
    expect(title(view)).toBe('December 2026')
  })

  /** The popup at the title, with the months or the years. */
  const months = (view: View) => {
    const [popup] = view.all('.view-months[data-open]')
    if (!popup) return
    const all = [...popup.querySelectorAll<HTMLElement>('[tabindex]')].filter((one) => one.ariaLabel)
    const labels = (selector: string) =>
      all.filter((one) => one.matches(selector)).map((one) => one.ariaLabel)
    return {
      year: popup.querySelector('header .edit-menu')!.textContent,
      names: all.map((one) => one.textContent),
      filled: labels('[data-filled]'),
      shown: labels('[aria-pressed=true]'),
      now: labels('[aria-current]'),
    }
  }

  it('goes to any month from its title', async () => {
    const view = await open(calendar, dated)
    await press(view, 'December 2026')
    expect(months(view)).toEqual({
      year: '2026',
      names: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
      filled: ['December 2026, 2 entries'],
      shown: ['December 2026, 2 entries'],
      now: ['December 2026, 2 entries'],
    })
    await press(view, 'Next year')
    expect(months(view)).toMatchObject({
      year: '2027',
      filled: ['January 2027, 1 entry', 'March 2027, 1 entry'],
      shown: [],
      now: [],
    })
    await press(view, 'March 2027, 1 entry')
    expect(months(view)).toBeUndefined()
    expect([title(view), ...days(view)]).toEqual(['March 2027', '5 Crete'])
    await press(view, 'Today')
    expect(title(view)).toBe('December 2026')
  })

  it('goes to any year', async () => {
    const view = await open(calendar, dated)
    await press(view, 'December 2026')
    await press(view, '2026')
    expect(months(view)).toMatchObject({
      year: '2021 – 2032',
      filled: ['2026, 2 entries', '2027, 2 entries'],
      shown: ['2026, 2 entries'],
      now: ['2026, 2 entries'],
    })
    await press(view, 'Later years')
    // Back at the months, the year is the one that was there before.
    await press(view, '2033 – 2044')
    expect(months(view)!.year).toBe('2026')
    await press(view, '2026')
    await press(view, 'Earlier years')
    await press(view, '2019, no entries')
    expect(months(view)!.year).toBe('2019')
    expect(document.activeElement!.ariaLabel).toBe('January 2019, no entries')
    expect(title(view)).toBe('December 2026')
    await press(view, 'May 2019, no entries')
    expect(title(view)).toBe('May 2019')
    await press(view, 'Today')
  })

  it('goes from month to month in the popup with the arrow keys', async () => {
    const view = await open(calendar, dated)
    await press(view, 'December 2026')
    const focused = () => document.activeElement!.ariaLabel!.split(',')[0]
    await view.until(() => expect(focused()).toBe('December 2026'))
    await view.key('ArrowUp')
    await view.key('ArrowLeft')
    expect(focused()).toBe('August 2026')
    await view.key('ArrowDown')
    await view.key('ArrowDown')
    expect([focused(), months(view)!.year]).toEqual(['February 2027', '2027'])
    await view.key('Escape')
    expect(months(view)).toBeUndefined()
    await view.until(() => expect(document.activeElement!.textContent).toBe('December 2026'))
  })

  it('goes from day to day with the arrow keys', async () => {
    const view = await open(calendar, dated)
    day(view, '2026-12-24').focus()
    await view.key('ArrowDown')
    await view.key('ArrowRight')
    expect(document.activeElement).toBe(day(view, '2027-01-01'))
    expect(title(view)).toBe('January 2027')
    // A click can also have put the focus on a day.
    day(view, '2027-01-08').focus()
    await view.key('ArrowUp')
    expect(document.activeElement).toBe(day(view, '2027-01-01'))
    await press(view, 'Today')
  })

  it('has a list for each day, where the date can be changed without dragging', async () => {
    const view = await open(calendar, dated)
    await view.click(day(view, '2026-12-10'))
    const list = () => view.all('[role=dialog] .view-card').map((one) => one.textContent)
    expect(list()).toEqual(['Paris', 'OsloBooked'])
    await press(view, 'Change the date of “Paris”')
    expect(view.field().type).toBe('date')
    await view.write('2026-12-11')
    await view.key('Enter', {}, view.field())
    expect(view.files.get('Trips/Paris.md')).toBe('---\nwhen: 2026-12-11\n---')
    expect(list()).toEqual(['OsloBooked'])
    expect(days(view)).toEqual(['10 09:30Oslo', '11 Paris', '2 Rome'])
  })

  it('opens the list at the day that was clicked last, and closes it with a second click', async () => {
    const view = await open(calendar, dated)
    // Everything is where its column is.
    const places = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const cell = this.closest<HTMLElement>('.view-day-cell')
      const at = cell ? view.all('.view-day-cell').indexOf(cell) : 0
      return new DOMRect((at % 7) * 100, Math.floor(at / 7) * 100, 20, 20)
    })
    onTestFinished(() => places.mockRestore())
    const list = () => {
      const [found, ...others] = view.all('[role=dialog][data-open]')
      expect(others).toEqual([])
      if (!found) return
      const at = new DOMMatrix(found.parentElement!.style.transform)
      return { cards: found.querySelectorAll('.view-card').length, left: at.e }
    }
    const column = (date: string) =>
      (view.all('.view-day-cell').indexOf(day(view, date).parentElement!) % 7) * 100
    for (const [date, cards] of [
      ['2026-12-10', 2],
      ['2026-12-08', 0],
      ['2027-01-02', 1],
    ] as const) {
      await view.click(day(view, date))
      expect(list()).toEqual({ cards, left: column(date) })
    }
    await view.click(day(view, '2027-01-02').parentElement!)
    // It fades out first, and the next one would open beside it.
    await view.until(() => expect(view.all('[role=dialog]')).toEqual([]))
    day(view, '2027-01-02').focus()
    await view.click(day(view, '2027-01-02'))
    expect(list()?.cards).toBe(1)
    // The list takes the focus a frame later, and gives it back a frame after it is closed.
    await view.until(() => expect(document.activeElement!.closest('[role=dialog]')).not.toBeNull())
    await view.key('Escape')
    expect(list()).toBeUndefined()
    await view.until(() => expect(document.activeElement).toBe(day(view, '2027-01-02')))
  })

  it('counts a day that does not exist as no date', async () => {
    const view = await open(calendar, {
      ...dated,
      'Trips/Never.md': '---\nwhen: 2026-12-32\n---',
      'Trips/Nor.md': '---\nwhen: 2027-02-30\n---',
    })
    expect(view.host.querySelector('small')!.textContent).toBe(
      '2 notes · 2 in other months · 3 without a date',
    )
  })

  it('stays at today when the next day begins, unless somebody looks at another one', async () => {
    vi.useFakeTimers({
      now: new Date('2026-12-31T23:59:30'),
      toFake: ['Date', 'setInterval', 'clearInterval'],
    })
    const view = await open(calendar, dated)
    const today = () => view.host.querySelector<HTMLElement>('[aria-current=date]')?.dataset.day
    expect([title(view), today()]).toEqual(['December 2026', '2026-12-31'])
    await view.run(() => vi.advanceTimersByTime(60_000))
    expect([title(view), today()]).toEqual(['January 2027', '2027-01-01'])
    await press(view, 'Next month')
    await view.run(() => vi.advanceTimersByTime(24 * 60 * 60_000))
    expect(title(view)).toBe('February 2027')
    await press(view, 'Today')
    expect([title(view), today()]).toEqual(['January 2027', '2027-01-02'])
  })

  it('creates a note on a day', async () => {
    const view = await open(calendar + '\nfolder: Trips', dated)
    await view.click(day(view, '2026-12-31'))
    await press(
      view,
      `New note on ${new Date(2026, 11, 31).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}`,
    )
    const name = document.activeElement as HTMLInputElement
    name.value = 'Party'
    await view.key('Enter')
    expect(view.files.get('Trips/Party.md')).toBe('---\nwhen: 2026-12-31\n---\n')
    expect(days(view)).toContain('31 Party')
  })

  it('moves a note that is dragged, and keeps its time', async () => {
    const view = await open(calendar, dated)
    const places = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.matches('.view-days')) return new DOMRect(0, 0, 700, 600)
      const at = view.all('.view-day-cell').indexOf(this.closest<HTMLElement>('.view-day-cell')!)
      return new DOMRect((Math.max(at, 0) % 7) * 100, Math.floor(Math.max(at, 0) / 7) * 100, 100, 100)
    })
    onTestFinished(() => places.mockRestore())
    const to = view.all('.view-day-cell').indexOf(day(view, '2026-12-16').parentElement!)
    const mouse = (type: string, clientX: number, clientY: number, target: EventTarget = document) =>
      view.run(() =>
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0, buttons: 1 }),
        ),
      )
    const chip = view.all('.view-chip').find((one) => one.textContent.includes('Oslo'))!
    await mouse('mousedown', 10, 10, chip)
    await mouse('mousemove', 30, 30)
    await mouse('mousemove', (to % 7) * 100 + 50, Math.floor(to / 7) * 100 + 50)
    // It is already on its new day. The note only changes when it is let go.
    expect(days(view)).toEqual(['10 Paris', '16 09:30Oslo', '2 Rome'])
    expect(view.files.get('Trips/Oslo.md')).toBe(dated['Trips/Oslo.md'])
    await mouse('mouseup', (to % 7) * 100 + 50, Math.floor(to / 7) * 100 + 50)
    expect(view.files.get('Trips/Oslo.md')).toBe(dated['Trips/Oslo.md'].replace('12-10', '12-16'))
    expect(days(view)).toEqual(['10 Paris', '16 09:30Oslo', '2 Rome'])
    await view.key('z', { metaKey: true })
    expect(view.files.get('Trips/Oslo.md')).toBe(dated['Trips/Oslo.md'])
    await afterDrop()
  })

  it('shows marks and the list of one day where there is little room', async () => {
    vi.stubGlobal('innerWidth', 375)
    const view = await open(calendar, dated)
    expect(view.all('.view-chip')).toEqual([])
    expect(day(view, '2026-12-10').parentElement!.querySelectorAll('.view-marks > i')).toHaveLength(2)
    await view.click(day(view, '2026-12-10'))
    expect(view.all('.view-day-list .view-card').map((one) => one.textContent)).toEqual([
      'Paris',
      'OsloBooked',
    ])
  })

  it('has all names of a full day for a PDF, also on a small screen', async () => {
    vi.stubGlobal('innerWidth', 375)
    const names = Array.from({ length: 9 }, (_, i) => `Trip ${i + 1}`)
    const texts = names.map((name) => [`${name}.md`, '---\nwhen: 2026-12-10\n---\n'])
    const view = await open(calendar, Object.fromEntries(texts), { wait: () => {} })
    expect(view.all('.view-chip').map((one) => one.textContent)).toEqual(names)
    // Its title is only a text.
    expect([title(view), view.all('h3 button').length]).toEqual(['December 2026', 0])
  })

  it('only shows the last edits', async () => {
    const view = await open('layout: calendar\ndate: edited', dated)
    view.props.entries = view.props.entries.map((entry) => ({ ...entry, editedAt: '2026-12-22T10:00:00Z' }))
    await view.draw()
    expect(days(view)).toEqual(['22 Alps Crete Oslo 2 more'])
    await view.click(day(view, '2026-12-22'))
    expect(view.all('[role=dialog] :is(.view-card-menu, .view-new)')).toEqual([])
  })

  it('has the last edits of a day in the order of the time here', async () => {
    const view = await open('layout: calendar\ndate: edited', dated)
    // In most zones, one of these times is on another day in UTC.
    const hours: Record<string, number> = { 'Trips/Rome.md': 0, 'Trips/Oslo.md': 12, 'Trips/Alps.md': 23 }
    view.props.entries = view.props.entries
      .filter(({ id }) => id in hours)
      .map((entry) => ({ ...entry, editedAt: new Date(2026, 11, 22, hours[entry.id], 30).toISOString() }))
    await view.draw()
    expect(days(view)).toEqual(['22 Rome Oslo Alps'])
  })

  it('shows notes that are called like their day, without a way to add one', async () => {
    const view = await open('layout: calendar\ndate: note', { 'Daily/2026-12-22.md': 'Nothing much' })
    expect(days(view)).toEqual(['22 2026-12-22'])
    await view.click(day(view, '2026-12-22'))
    expect(view.all('[role=dialog] .view-card')).toHaveLength(1)
    expect(view.all('[role=dialog] :is(.view-card-menu, .view-new)')).toEqual([])
  })
})
