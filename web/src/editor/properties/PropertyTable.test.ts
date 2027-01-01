// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { Entry } from '../../api'
import { leaveFields } from '../../lib/leaving'
import { drafting } from './PropertyTable'
import { openNote, settled } from '../testing/testNote'
import { keepState } from '../../sync/appState'

beforeEach(() => keepState('properties', true))

const part = (row: number, name: string) =>
  document.querySelector<HTMLInputElement>(`[data-row="${row}"][data-part="${name}"]`)!
async function type(input: HTMLInputElement, text: string) {
  input.focus()
  // React compares with the last value that it saw.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, text)
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  await settled()
}
async function press(key: string, isComposing = false) {
  document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }),
  )
  await settled()
}
async function choose(row: number, name: string) {
  const button = part(row, 'type')
  button.focus()
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  await settled()
  const item = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (one) => one.textContent === name,
  )!
  item.focus()
  item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  item.click()
  await settled()
}

describe('the properties of a note', () => {
  it('keep a typed value when another property changes on another device', async () => {
    const { sync, text } = await openNote('---\nstatus: open\nowner: me\n---\nBody')
    await type(part(0, 'value'), 'waiting')
    sync('---\nstatus: open\nowner: you\n---\nBody')
    await settled()
    expect(part(0, 'value').value).toBe('waiting')
    expect(part(1, 'value').value).toBe('you')
    part(0, 'value').blur()
    await settled()
    expect(text()).toBe('---\nstatus: "waiting"\nowner: you\n---\nBody')
  })

  it('are saved when the note is left or out of sight', async () => {
    const { text } = await openNote('---\nstatus: open\n---\nBody')
    await type(part(0, 'value'), 'waiting')
    leaveFields()
    expect(text()).toBe('---\nstatus: "waiting"\n---\nBody')
    await type(part(0, 'value'), 'closed')
    leaveFields(true)
    expect(text()).toBe('---\nstatus: "closed"\n---\nBody')
  })

  it('have a text with several lines, where Shift+Enter begins a new one', async () => {
    const { text } = await openNote('---\ninstructions: |\n  One\n  Two\n---\nBody')
    const value = part(0, 'value')
    expect(value.value).toBe('One\nTwo')
    await type(value, 'One\nTwo\nThree')
    value.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }),
    )
    await settled()
    expect(text()).not.toContain('Three')
    await press('Enter')
    expect(text()).toBe('---\ninstructions: |\n  One\n  Two\n  Three\n---\nBody')
  })

  it('let an empty property become a date before the day is chosen', async () => {
    const note = '---\ndue:\n---\nBody'
    const { text } = await openNote(note)
    await choose(0, 'Date')
    expect(part(0, 'type').textContent).toBe('Date')
    expect(text()).toBe(note)
    await type(part(0, 'value'), '2027-01-02')
    part(0, 'value').blur()
    await settled()
    expect(text()).toBe('---\ndue: "2027-01-02"\n---\nBody')
  })

  it('keep the caret in place when the first property is saved', async () => {
    const { view, text } = await openNote('Body')
    view.dispatch({ effects: drafting.of(true) })
    await settled()
    expect(document.activeElement).toBe(part(0, 'name'))
    await type(part(0, 'name'), 'status')
    await type(part(0, 'value'), 'open')
    part(0, 'value').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settled()
    expect(text()).toBe('---\nstatus: "open"\n---\nBody')
    expect(document.activeElement).toBe(part(0, 'value'))
  })
})

describe('the properties of the other notes', () => {
  const texts: Record<string, string> = {
    'Crete.md': '---\nstatus: planned\nwhen: 2027-05-01\ncountries: [Greece]\n---\n',
    'Oslo.md': '---\nstatus: booked\nwhen: 2027-06-01\n---\n',
    'Rome.md': '---\nstatus: planned\ncountries: [Italy, Vatican City]\n---\n',
  }
  const entries: Entry[] = Object.keys(texts).map((path) => ({
    id: path,
    path,
    kind: 'note',
    hash: '',
    size: 0,
    revision: 1,
  }))
  const open = (text: string) =>
    openNote(text, {
      entries,
      read: async (id) => ({ text: texts[id] }) as never,
      tags: async () => ({ tags: [{ name: 'trip', notes: ['Crete.md'] }], partial: false }),
    })
  const options = () => [...document.querySelectorAll('[role=option]')].map((one) => one.textContent)

  it('give a new property its name, its type and its value', async () => {
    const { view, text } = await open('Body')
    view.dispatch({ effects: drafting.of(true) })
    await settled()
    expect(options()).toEqual([
      'tags',
      'description',
      'instructions',
      'spelling',
      'status',
      'countries',
      'when',
    ])
    await type(part(0, 'name'), 'wh')
    expect(options()).toEqual(['when'])
    await press('ArrowDown')
    await press('Enter')
    expect(part(0, 'type').textContent).toBe('Date')
    expect(document.activeElement).toBe(part(0, 'value'))

    await type(part(0, 'name'), 'sta')
    await press('ArrowDown')
    await press('Enter')
    expect(document.activeElement).toBe(part(0, 'value'))
    expect(options()).toEqual(['booked', 'planned'])
    await press('ArrowDown')
    await press('Enter')
    expect(text()).toBe('---\nstatus: "booked"\n---\nBody')
    await press('Escape')
    expect(view.hasFocus).toBe(true)
  })

  it('offer the items that a list does not have yet', async () => {
    const { text } = await open('---\ncountries: [Italy]\ntags: []\n---\nBody')
    part(0, 'value').focus()
    await settled()
    expect(options()).toEqual([])
    await press('ArrowDown')
    expect(options()).toEqual(['Greece', 'Vatican City'])
    await press('ArrowDown')
    await press('Enter')
    expect(part(0, 'value').value).toBe('Italy, Greece')
    await type(part(0, 'value'), 'Italy, Greece, vat')
    await press('ArrowDown')
    await press('Enter')
    expect(text()).toContain('countries: ["Italy","Greece","Vatican City"]')
    part(1, 'value').focus()
    await settled()
    expect(options()).toEqual(['trip'])
  })

  it('show at the first click on a value', async () => {
    await open('---\nstatus: planned\n---\nBody')
    part(0, 'value').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    part(0, 'value').focus()
    await settled()
    expect(options()).toEqual(['booked'])
  })

  it('leave a new value as it was typed', async () => {
    const { text } = await open('---\nstatus: open\n---\nBody')
    await type(part(0, 'value'), 'plan')
    expect(options()).toEqual(['planned'])
    await press('Enter')
    expect(text()).toBe('---\nstatus: "plan"\n---\nBody')
  })

  it('close at Escape, before it takes back what was typed', async () => {
    const note = '---\nstatus: open\n---\nBody'
    const { view, text } = await open(note)
    await type(part(0, 'value'), 'plan')
    const offered = options()
    // It belongs to an input method then.
    await press('Escape', true)
    expect([part(0, 'value').value, options()]).toEqual(['plan', offered])
    await press('Escape')
    expect(options()).toEqual([])
    expect(part(0, 'value').value).toBe('plan')
    await press('Escape')
    expect(part(0, 'value').value).toBe('open')
    expect(text()).toBe(note)
    expect(view.hasFocus).toBe(true)
  })
})

describe('the properties that Folio itself works with', () => {
  const options = () => [...document.querySelectorAll('[role=option]')].map((one) => one.textContent)
  async function add(path: string, text = '') {
    const note = await openNote(text, { doc: { id: 'note', path, text, revision: 1, threads: [] } as never })
    if (text) document.querySelector<HTMLElement>('.add-field')!.click()
    else note.view.dispatch({ effects: drafting.of(true) })
    await settled()
    return note
  }

  it.each([
    ['Trips/Crete.md', []],
    ['Templates/Trip.md', ['folder']],
    ['skills/Work/Review.md', ['folder', 'manual', 'servers']],
    ['automations/Work/Today.md', ['schedule', 'writes', 'servers']],
  ])('are offered in %s before any note has them', async (path, own) => {
    await add(path)
    expect(options()).toEqual([...own, 'tags', 'description', 'instructions', 'spelling'])
  })

  it('are not offered again to a note that has them, also as YAML that the table leaves out', async () => {
    await add('Note.md', '---\ndescription: A trip\ninstructions: ["Short, please"]\n---\nBody')
    expect(options()).toEqual(['tags', 'spelling'])
  })

  it('come with their type', async () => {
    const { text } = await add('Automations/Today.md')
    await type(part(0, 'name'), 'serv')
    await press('ArrowDown')
    await press('Enter')
    expect(part(0, 'type').textContent).toBe('List')
    await type(part(0, 'value'), 'Tracker, English')
    await press('Enter')
    expect(text()).toBe('---\nservers: ["Tracker","English"]\n---\n')
  })

  it.each([
    ['Skills/Review.md', 'manual', 'Checkbox'],
    ['Skills/Review.md', 'folder', 'List'],
    ['Skills/Review.md', 'servers', 'List'],
    ['Templates/Trip.md', 'folder', 'Text'],
    ['Work/Plan.md', 'manual', 'Text'],
    ['Work/Plan.md', 'spelling', 'Checkbox'],
    ['Work/Plan.md', 'tags', 'List'],
  ])('have in %s, when typed out, the type of %s: %s', async (path, name, is) => {
    await add(path)
    await type(part(0, 'name'), name)
    expect(part(0, 'type').textContent).toBe(is)
  })

  it('offer manual as a Checkbox and folder as a List in Skills/', async () => {
    const { text } = await add('Skills/Review.md')
    await type(part(0, 'name'), 'man')
    await press('ArrowDown')
    await press('Enter')
    expect(part(0, 'type').textContent).toBe('Checkbox')
    await press('Enter')
    expect(text()).toBe('---\nmanual: false\n---\n')
  })
})

it.each([
  ['Templates/Trip.md', '---\nfolder: ""\n---\n', ['/', 'Work', 'Work/Thesis']],
  ['Skills/Review.md', '---\nfolder: []\n---\n', ['/', 'Work', 'Work/Thesis']],
])('offers in %s the folders that it can be for, without those for files', async (path, text, offered) => {
  const paths = ['Work', 'Work/Thesis', 'Work/assets', 'assets', 'assets/photos', 'Skills', 'Templates/Trips']
  const entries = paths.map((path) => ({ id: path, path, kind: 'folder', hash: '', size: 0, revision: 1 }))
  const doc = { id: 'note', path, text, revision: 1, threads: [] }
  await openNote(text, { doc: doc as never, entries: entries as never })
  part(0, 'value').focus()
  await settled()
  expect([...document.querySelectorAll('[role=option]')].map((one) => one.textContent)).toEqual(offered)
})

describe('the instructions of a note', () => {
  const servers = ['English', 'Tracker'].map((name) => ({ name, host: name + '.example' }))
  const options = () => [...document.querySelectorAll('[role=option]')].map((one) => one.textContent)
  const marks = () => [...document.querySelectorAll('.property-marked mark')].map((one) => one.textContent)

  it('offer the MCP servers after an "@" and mark their names', async () => {
    const { text } = await openNote('---\ninstructions: Use @English\n---\nBody', { servers })
    expect(marks()).toEqual(['@English'])
    await type(part(0, 'value'), 'Use @English and @')
    expect(options()).toEqual(['English', 'Tracker'])
    await type(part(0, 'value'), 'Use @English and @tr')
    expect(options()).toEqual(['Tracker'])
    await press('Enter')
    // The sentence can go on.
    expect(part(0, 'value').value).toBe('Use @English and @Tracker')
    expect(marks()).toEqual(['@English', '@Tracker'])
    expect(text()).not.toContain('Tracker')
    await press('Enter')
    expect(text()).toBe('---\ninstructions: "Use @English and @Tracker"\n---\nBody')
  })

  it('offer them in a list too', async () => {
    const { text } = await openNote('---\ninstructions: [Be brief]\n---\nBody', { servers })
    await type(part(0, 'value'), 'Be brief, Use @eng')
    await press('Enter')
    await press('Enter')
    expect(text()).toContain('instructions: ["Be brief","Use @English"]')
  })

  it('are the only property that names them', async () => {
    await openNote('---\nsource: Use @English\n---\nBody', { servers })
    await type(part(0, 'value'), 'Use @')
    expect([options(), marks()]).toEqual([[], []])
  })
})
