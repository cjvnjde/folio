// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { changePersonal, deleteMemory, getPersonal, putMemory, type AIConfig, type Personal } from '../api'
import { render } from '../assistant/testingDom'
import type { Session } from '../session/session'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import { Settings, type SettingsValues } from './Settings'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getPersonal: vi.fn(),
  changePersonal: vi.fn(async (change: object) => ({ ...personal, ...change })),
  putMemory: vi.fn(async (id: string, text: string) => ({ id, text, at: new Date().toISOString() })),
  deleteMemory: vi.fn(async () => {}),
}))
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLElement.prototype.showPopover = () => {}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}

const personal: Personal = {
  instructions: 'Use metric units.',
  remember: true,
  memories: [
    { id: 'dog', text: 'Has a dog', at: '2026-01-02T10:00:00Z' },
    { id: 'tea', text: 'Likes tea', at: '2026-01-03T10:00:00Z' },
  ],
}
const ai = {
  configured: true,
  endpoint: 'example.org',
  model: 'lab/luna',
  models: { 'lab/luna': [] },
  imageModels: [],
} as unknown as AIConfig
const values: SettingsValues = {
  theme: 'system',
  fontSize: 0,
  contentWidth: 'narrow',
  revealMarkup: false,
  invisibles: false,
  spelling: true,
  ai: { enabled: true },
}

let small = false
let page: HTMLElement
const $ = <T extends HTMLElement>(selector: string) => page.querySelector<T>(selector)!
const click = async (name: string) =>
  act(async () =>
    [...page.querySelectorAll('button')]
      .find((b) => (b.ariaLabel ?? b.querySelector('span')?.textContent ?? b.textContent) === name)!
      .click(),
  )
function type(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const lines = () => [...page.querySelectorAll('.memory-list li .memory-text')].map((line) => line.textContent)

async function open(change: Partial<Parameters<typeof Settings>[0]> = {}) {
  const props: Parameters<typeof Settings>[0] = {
    session: { trusted: false, theme: 'system', ai } as Session,
    values,
    dictionaries: { watch: () => () => {}, list: [] } as unknown as OwnDictionaries,
    onModels: () => {},
    git: { status: undefined, stuck: false, show: () => {}, refresh: async () => {} },
    pending: 0,
    update: () => {},
    close: vi.fn(),
    ...change,
  }
  const shown = await render(<Settings {...props} />)
  page = document.querySelector('dialog')!
  return { ...shown, props }
}

beforeEach(() => {
  small = false
  vi.clearAllMocks()
  vi.mocked(getPersonal).mockResolvedValue(personal)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: small && query === '(max-width: 760px)',
    addEventListener() {},
    removeEventListener() {},
  }))
})

it('shows one area beside the list of all', async () => {
  await open()
  expect([...page.querySelectorAll('nav button')].map((b) => b.textContent)).toEqual([
    'Appearance',
    'Editor',
    'AI',
    'Memory',
    'About',
  ])
  expect(page.textContent).toContain('Theme')
  await click('Editor')
  expect(page.textContent).toContain('Check spelling')
  expect(page.textContent).not.toContain('Theme')
  expect($('nav [aria-current]').textContent).toBe('Editor')
})

it('opens where an update waits', async () => {
  await open({ deployed: 'v2' })
  expect(page.querySelector('.dialog-body h2')!.textContent).toBe('About')
})

it('opens at the area that a message leads to', async () => {
  await open({ deployed: 'v2', start: 'AI' })
  expect(page.querySelector('.dialog-body h2')!.textContent).toBe('AI')
})

it('goes from page to page on a phone, and back with Escape', async () => {
  small = true
  const { props } = await open()
  expect([...page.querySelectorAll('nav small')].map((state) => state.textContent)).toEqual([
    'System, narrow',
    'Spelling on',
    'luna',
    '2 things',
    'Development build',
  ])
  await click('Memory')
  expect(page.querySelector('nav')).toBeNull()
  expect(lines()).toEqual(['Likes tea', 'Has a dog'])
  const cancel = () => act(async () => page.dispatchEvent(new Event('cancel', { cancelable: true })))
  await cancel()
  expect(document.activeElement?.textContent).toContain('Memory')
  expect(props.close).not.toHaveBeenCalled()
  await cancel()
  expect(props.close).toHaveBeenCalled()
})

it('adds, changes and removes what is remembered', async () => {
  await open()
  await click('Memory')
  await type($<HTMLInputElement>('[aria-label="Add something to remember"]'), ' Has a car ')
  await click('Add')
  expect(putMemory).toHaveBeenLastCalledWith(expect.any(String), 'Has a car')
  expect(lines()).toEqual(['Has a car', 'Likes tea', 'Has a dog'])

  await click('Likes tea')
  const field = $<HTMLInputElement>('.memory-field')
  await type(field, 'Likes green tea')
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(putMemory).toHaveBeenLastCalledWith('tea', 'Likes green tea')
  expect(lines()).toEqual(['Has a car', 'Likes green tea', 'Has a dog'])

  await click('Forget “Has a dog”')
  expect(deleteMemory).toHaveBeenCalledWith('dog')
  expect(lines()).toEqual(['Has a car', 'Likes green tea'])

  vi.mocked(putMemory).mockRejectedValueOnce(new Error('The memory is full.'))
  await type($<HTMLInputElement>('[aria-label="Add something to remember"]'), 'One more')
  await click('Add')
  expect($('[role=alert]').textContent).toBe('The memory is full.')
  expect($<HTMLInputElement>('[aria-label="Add something to remember"]').value).toBe('One more')

  await act(async () => $<HTMLInputElement>('[role=switch]').click())
  expect(changePersonal).toHaveBeenCalledWith({ remember: false })
  expect(page.textContent).toContain('saves nothing new')
})

it('saves the instructions by itself, also when the window closes at once', async () => {
  vi.useFakeTimers()
  try {
    const { update } = await open()
    await click('AI')
    const field = $<HTMLTextAreaElement>('textarea')
    expect(field.value).toBe('Use metric units.')
    await type(field, 'Use')
    await type(field, 'Use feet.')
    expect(changePersonal).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTime(1000))
    expect(changePersonal).toHaveBeenCalledExactlyOnceWith({ instructions: 'Use feet.' })
    expect(page.textContent).toContain('Saved')
    await type(field, 'Use miles.')
    await update(<p />)
    expect(changePersonal).toHaveBeenLastCalledWith({ instructions: 'Use miles.' })
  } finally {
    vi.useRealTimers()
  }
})
