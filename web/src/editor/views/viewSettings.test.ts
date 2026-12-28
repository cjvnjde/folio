import { describe, expect, it } from 'vitest'
import {
  changeSettings,
  openSettings,
  orderOf,
  otherSource,
  readSettings,
  type ViewSettings,
} from './viewSettings'
import { applyChanges } from '../text/textChanges'

const change = (text: string, wanted: Partial<ViewSettings>) =>
  applyChanges(text, changeSettings(text, wanted))
const filters = (values: Record<string, string | number | boolean>) => new Map(Object.entries(values))

describe('reading the settings of a view', () => {
  it('fills in what is not written', () => {
    expect(readSettings('layout: list')).toEqual({
      tasks: false,
      layout: 'list',
      folder: '',
      columns: ['note', 'status', 'tags'],
      filters: new Map(),
      sort: 'note',
      limit: 100,
      date: '',
      group: '',
      order: [],
      hidden: [],
    })
    expect(readSettings('group: rating\norder: [5, "", ~, high]\nhidden: [false]')).toMatchObject({
      group: 'rating',
      order: ['5', '', '', 'high'],
      hidden: ['false'],
    })
    expect(readSettings('source: tasks\nfolder: /Work/Plans/\nfilters:')).toMatchObject({
      tasks: true,
      folder: 'Work/Plans',
      columns: ['task', 'note', 'done'],
      filters: new Map(),
    })
  })

  it.each([
    ['', 'Write one setting on each line, such as “source: notes”.'],
    ['notes', 'Write one setting on each line, such as “source: notes”.'],
    ['source: notes\ncolumns: [note', 'Line 2 is not valid YAML. Add the missing “]”.'],
    ['sort: note\r\nlimit: 5\r\nsort: due', 'Line 3 is not valid YAML. This setting is there twice.'],
    [
      'colums: [note]',
      '“colums” is not a setting. Use source, layout, folder, columns, filters, sort, limit, date, group, order or hidden.',
    ],
    ['source: files', '“source” is notes or tasks.'],
    ['layout: calendar\ndate: [when]', '“date” is the name of one property, such as due.'],
    ['layout: grid', '“layout” is table, list, board, cards or calendar.'],
    ['folder: 2026', '“folder” is the path of a folder, such as Projects.'],
    ['columns: note', '“columns” is a list of 1 to 20 names, such as [note, status].'],
    ['columns: []', '“columns” is a list of 1 to 20 names, such as [note, status].'],
    [
      `columns: [${Array(21).fill('note').join()}]`,
      '“columns” is a list of 1 to 20 names, such as [note, status].',
    ],
    ['filters: {tags: [a, b]}', '“filters” has one value for each property, such as {status: active}.'],
    ['sort: 5', '“sort” is one name, with a minus sign in front to start with the last one.'],
    ['limit: 501', '“limit” is a number from 1 to 500.'],
    ['limit: 2.5', '“limit” is a number from 1 to 500.'],
    ['group: [status]', '“group” is the name of one property, such as status.'],
    ['order: Done', '“order” is a list of values that the groups have, such as [Active, Done].'],
    ['hidden: [[a]]', '“hidden” is a list of values that the groups have, such as [Active, Done].'],
    ['folder: &a Work\nsort: *a', 'Write out what “*a” stands for.'],
  ])('says what to correct in %j', (text, message) => {
    expect(() => readSettings(text)).toThrow(message)
  })
})

describe('changing the settings of a view', () => {
  const view = [
    '# Everything for work',
    'source: notes',
    '',
    "folder: 'Projects' # only this folder",
    'columns: [note, "due date",  status] # in this order',
    'filters: {tags: work, "due date": 2027-01-08}',
    'sort: "due date"   # the closest first',
    '# The end',
  ].join('\n')

  it('writes one value and leaves everything else as it is', () => {
    expect(change(view, { folder: 'Work/2027' })).toBe(view.replace("'Projects'", 'Work/2027'))
    expect(change(view, { sort: '-status' })).toBe(view.replace('sort: "due date"', 'sort: -status'))
    expect(change(view, { tasks: true, columns: ['note', 'due date', 'status'] })).toBe(
      view.replace('source: notes', 'source: tasks'),
    )
    expect(change(view, {})).toBe(view)
    expect(changeSettings(view, readSettings(view))).toEqual([])
  })

  it('adds a setting at the end', () => {
    expect(change(view, { layout: 'list' })).toBe(view + '\nlayout: list')
    expect(change('  source: notes\n\n', { limit: 5 })).toBe('  source: notes\n  limit: 5\n\n')
  })

  it('puts a value in front of the comment of an empty setting', () => {
    expect(change('folder: # all\nfilters:', { folder: 'Work', filters: filters({ done: false }) })).toBe(
      'folder: Work # all\nfilters: {done: false}',
    )
  })

  it('takes away the line of an empty setting', () => {
    expect(change(view, { folder: '' })).toBe(view.replace(/folder.*\n/, ''))
    expect(change(view, { filters: new Map() })).toBe(view.replace(/filters.*\n/, ''))
    expect(change('folder: Work\nsort: due', { folder: '' })).toBe('sort: due')
    expect(change('sort: due\nfolder: Work', { folder: '' })).toBe('sort: due')
    expect(change('folder: Work # here', { folder: '' })).toBe('folder: "" # here')
    expect(change('filters: {tags: work}', { filters: new Map() })).toBe('filters: {}')
    expect(
      change('filters:\n  tags: work # w\n  done: true\n# Next\nsort: due', { filters: new Map() }),
    ).toBe('# Next\nsort: due')
  })

  it('empties the only setting, also when its value has lines of its own', () => {
    expect(change('filters: {status: open}', { filters: new Map() })).toBe('filters: {}')
    expect(change('filters:\n  status: open\n  tags: x # both\n', { filters: new Map() })).toBe(
      'filters: {}\n',
    )
    expect(change('filters: # mine\r\n  status: open', { filters: new Map() })).toBe('filters: {} # mine')
    expect(change('order:\n- high\n- low', { order: [] })).toBe('order: []')
  })
  it('puts other filters in place of those with lines of their own', () => {
    expect(change('filters:\n  status: open\nlayout: list', { filters: filters({ tags: 'x' }) })).toBe(
      'filters: {tags: x}\nlayout: list',
    )
  })
  it('adds, removes and moves columns between brackets', () => {
    const columns = (...names: string[]) => change(view, { columns: names }).split('\n')[4]
    expect(columns('note', 'due date', 'status', 'owner, first')).toBe(
      'columns: [note, "due date",  status, "owner, first"] # in this order',
    )
    expect(columns('due date', 'status')).toBe('columns: ["due date",  status] # in this order')
    expect(columns('note', 'status')).toBe('columns: [note, status] # in this order')
    expect(columns('note')).toBe('columns: [note] # in this order')
    expect(columns('status', 'note', 'due date')).toBe('columns: [status, note,  "due date"] # in this order')
    expect(columns('path')).toBe('columns: [path] # in this order')
    expect(change('columns: [\n  note, # name\n  due,\n]', { columns: ['due', 'note', 'tags'] })).toBe(
      'columns: [\n  due, # name\n  note, tags,\n]',
    )
  })

  it('moves a column on a line of its own together with its comment', () => {
    const list = 'columns:\n  - note # name\n  # Dates\n  - "due date"\n  - status\nsort: note'
    expect(change(list, { columns: ['status', 'note', 'due date'] })).toBe(
      'columns:\n  - status\n  # Dates\n  - note # name\n  - "due date"\nsort: note',
    )
    expect(change(list, { columns: ['note', 'due date', 'status', 'tags'] })).toBe(
      list.replace('  - status\n', '  - status\n  - tags\n'),
    )
    expect(change(list, { columns: ['note', 'status'] })).toBe(list.replace('  - "due date"\n', ''))
    expect(change('columns:\n- note\n- due', { columns: ['note'] })).toBe('columns:\n- note')
  })

  it('writes and takes away the groups', () => {
    expect(change('sort: due', { group: 'status', order: ['Active', ''] })).toBe(
      'sort: due\ngroup: status\norder: [Active, ""]',
    )
    const numbers = 'group: rating\norder:\n  - 5 # best\n  - 1\nhidden: [3]\nsort: due'
    expect(change(numbers, { order: ['1', '5'] })).toBe(
      'group: rating\norder:\n  - 1\n  - 5 # best\nhidden: [3]\nsort: due',
    )
    expect(change(numbers, { order: [], hidden: [] })).toBe('group: rating\nsort: due')
    expect(change(numbers, { group: '' })).toBe(numbers.replace('group: rating\n', ''))
    expect(change('order: [a]', { order: [] })).toBe('order: []')
    expect(change('order: []', { order: ['b'] })).toBe('order: [b]')
  })

  it('writes columns that were not written before', () => {
    expect(change('sort: due', { columns: ['note', 'due'] })).toBe('sort: due\ncolumns: [note, due]')
    expect(change('columns: [note, note, due]', { columns: ['note', 'due'] })).toBe('columns: [note, due]')
  })

  it('changes one filter and leaves the others alone', () => {
    const inline = (values: Parameters<typeof filters>[0]) =>
      change(view, { filters: filters(values) }).split('\n')[5]
    expect(inline({ tags: 'home', 'due date': '2027-01-08' })).toBe(
      'filters: {tags: home, "due date": 2027-01-08}',
    )
    expect(inline({ tags: 'work', 'due date': '2027-01-08', rating: 4.5, status: '4.5' })).toBe(
      'filters: {tags: work, "due date": 2027-01-08, rating: 4.5, status: "4.5"}',
    )
    expect(inline({ 'due date': '2027-01-08' })).toBe('filters: {"due date": 2027-01-08}')
    expect(inline({ tags: 'work' })).toBe('filters: {tags: work}')
    expect(inline({ owner: 'Sam' })).toBe('filters: {owner: Sam}')

    const lines = 'filters:\n  tags: work # w\n  done: false # open\nsort: due'
    expect(change(lines, { filters: filters({ tags: 'work', done: true }) })).toBe(
      lines.replace('false', 'true'),
    )
    expect(change(lines, { filters: filters({ done: false }) })).toBe(lines.replace('  tags: work # w\n', ''))
    expect(change(lines, { filters: filters({ tags: 'work', done: false, 'a: b': 'x' }) })).toBe(
      lines.replace('# open\n', '# open\n  "a: b": x\n'),
    )
  })

  it('writes the settings of the other layouts, and takes them away', () => {
    const board = change('layout: list', { layout: 'board', group: 'step', order: ['To do', '1', ''] })
    expect(board).toBe('layout: board\ngroup: step\norder: [To do, "1", ""]')
    expect(readSettings(board)).toMatchObject({ group: 'step', order: ['To do', '1', ''], date: '' })
    // What another layout needs is still there after a change of the layout.
    const month = change(board, { layout: 'calendar', date: 'due' })
    expect(month).toBe(board.replace('board', 'calendar') + '\ndate: due')
    expect(change(month, { date: '', group: '', order: [] })).toBe('layout: calendar')
  })

  it('keeps the line endings of the note', () => {
    const windows = view.replaceAll('\n', '\r\n')
    const wanted = { folder: '', layout: 'list', columns: ['note'], sort: 'note' } as const
    const changed = change(windows, { ...wanted, columns: [...wanted.columns] })
    expect(changed).toBe(change(view, { ...wanted, columns: [...wanted.columns] }).replaceAll('\n', '\r\n'))
    const lines = 'filters:\r\n  tags: work\r\n  done: false\r\ncolumns:\r\n  - note\r\n  - due\r\n'
    expect(change(lines, { columns: ['note', 'due', 'tags'], filters: filters({ tags: 'work' }) })).toBe(
      'filters:\r\n  tags: work\r\ncolumns:\r\n  - note\r\n  - due\r\n  - tags\r\n',
    )
  })

  it('leaves YAML alone that it can’t follow', () => {
    const message = 'This can only be changed in its source.'
    for (const text of [
      '{source: notes, layout: list}',
      'folder: &here Work',
      'folder: !!str Work',
      'folder: >-\n  Work',
      '? source\n: notes',
    ]) {
      expect(() => readSettings(text)).not.toThrow()
      expect(openSettings(text)).toEqual({ settings: null, message })
      expect(() => changeSettings(text, { limit: 5 })).toThrow(message)
    }
    expect(openSettings(view)).toEqual({ settings: readSettings(view), message: '' })
    // It is a comment to this, but the end of the settings to YAML.
    expect(() => changeSettings('sort: due\n...\n', { limit: 5 })).toThrow(message)
    // The view itself says what is wrong with this.
    expect(openSettings('sort: [due]')).toEqual({ settings: null, message: '' })
  })
})

describe('the order of groups to write down', () => {
  const settings = (order: string[], hidden: string[] = []) => ({
    ...readSettings('layout: board'),
    order,
    hidden,
  })
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')

  it('has all of them, and those that are hidden', () => {
    expect(orderOf(['B', 'A'], 0, settings(['X', 'A'], ['X']))).toEqual(['B', 'A', 'X'])
  })

  it('leaves out the one without a value while that is last anyway', () => {
    expect(orderOf(['B', 'A', ''], 0, settings([]))).toEqual(['B', 'A'])
    expect(orderOf(['', 'B', 'A'], 0, settings([]))).toEqual(['', 'B', 'A'])
    // Somebody has put it there.
    expect(orderOf(['B', 'A', ''], 0, settings(['A', 'B', '']))).toEqual(['B', 'A', ''])
  })

  it('has only the first of many, as the others follow by name', () => {
    const others = letters.filter((one) => one !== 'K')
    expect(orderOf(['K', ...others], 0, settings([]))).toEqual(['K'])
    expect(orderOf([...others.slice(0, 3), 'K', ...others.slice(3)], 3, settings([]))).toEqual([
      'A',
      'B',
      'C',
      'K',
    ])
    // Z was put there before, so it does not follow by name.
    const left = letters.filter((one) => !'KZ'.includes(one))
    expect(orderOf(['K', 'Z', ...left], 0, settings(['Z']))).toEqual(['K', 'Z'])
  })
})

describe('changing between notes and tasks', () => {
  const flip = (text: string) => change(text, otherSource(readSettings(text)))

  it('takes the usual columns of the other one', () => {
    const notes = 'source: notes\ncolumns: [note, status, tags]\nsort: note'
    const tasks = 'source: tasks\ncolumns: [task, note, done]\nsort: note'
    expect(flip(notes)).toBe(tasks)
    expect(flip(tasks)).toBe(notes)
    expect(flip('layout: list')).toBe('layout: list\nsource: tasks')
  })

  it('keeps the columns that were chosen', () => {
    expect(flip('columns: [note, "due date"] # c\nfilters: {tags: work}')).toBe(
      'columns: [task, note, "due date"] # c\nfilters: {tags: work}\nsource: tasks',
    )
  })

  it('leaves out what only tasks have', () => {
    expect(
      flip('source: tasks\ncolumns: [task, due]\nfilters: {done: false, tags: work}\nsort: -task\nlimit: 5'),
    ).toBe('source: notes\ncolumns: [due]\nfilters: {tags: work}\nsort: note\nlimit: 5')
    expect(flip('source: tasks\ncolumns: [task, done]\nfilters: {done: false}')).toBe(
      'source: notes\ncolumns: [note]',
    )
  })
})
