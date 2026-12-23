// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { drafting } from './PropertyTable'
import { openNote, settled } from './testNote'

beforeEach(() => localStorage.setItem('folio.properties.open', '1'))

const part = (row: number, name: string) =>
  document.querySelector<HTMLInputElement>(`[data-row="${row}"][data-part="${name}"]`)!
async function type(input: HTMLInputElement, text: string) {
  input.focus()
  // React compares with the last value that it saw.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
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
