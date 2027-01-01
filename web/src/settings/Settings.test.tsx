// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  changePersonal,
  deleteMemory,
  getPersonal,
  putMemory,
  saveSearchSettings,
  type AIConfig,
  type GitStatus,
  type Personal,
  type SearchStatusResponse,
} from '../api'
import type { Session } from '../session/session'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import { stateShared } from '../sync/appState'
import { giveDialogs, render } from '../ui/testingDom'
import { Settings } from './Settings'
import type { SettingsValues } from './values'
import { buildSettingsIndex } from './settingsSearch'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getPersonal: vi.fn(),
  getModels: vi.fn(async () => ({ config: ai, models: [] })),
  getSearchStatus: vi.fn(async () => searchStatus),
  changePersonal: vi.fn(async (change: object) => ({ ...personal, ...change })),
  putMemory: vi.fn(async (id: string, line: object) => ({ id, ...line, at: new Date().toISOString() })),
  deleteMemory: vi.fn(async () => {}),
  saveSearchSettings: vi.fn(),
}))
vi.mock('../spelling/readDictionary', () => ({
  readDictionary: async () => ({ name: 'Finnish', files: { rules: '', words: '' } }),
}))
giveDialogs()

const personal: Personal = {
  instructions: 'Use metric units.',
  remember: true,
  askFirst: false,
  logCalls: false,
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
const searchStatus: SearchStatusResponse = {
  settings: { webBackend: 'auto', papersEnabled: true, semanticModel: '' },
  index: { state: 'idle', offline: { notes: 0, pdfs: 0, pdfPages: 0, pdfPending: 0 } },
}
const values: SettingsValues = {
  theme: 'system',
  fontSize: 0,
  contentWidth: 'narrow',
  skinTone: '',
  revealMarkup: false,
  invisibles: false,
  spelling: true,
  shortcuts: {},
  ai: { enabled: true },
}

let small = false
let page: HTMLElement
const $ = <T extends HTMLElement>(selector: string) => page.querySelector<T>(selector)!
const more = (name: string) =>
  [...page.querySelectorAll<HTMLButtonElement>('.settings-more')].find((b) => b.textContent.startsWith(name))!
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
const press = (target: Element, key: string) =>
  act(
    async () =>
      void target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
  )
const title = () => page.querySelector('.dialog-body h2')!.textContent
const lines = () => [...page.querySelectorAll('.memory-list li .memory-text')].map((line) => line.textContent)

async function open(change: Partial<Parameters<typeof Settings>[0]> = {}) {
  const props: Parameters<typeof Settings>[0] = {
    session: { trusted: false, theme: 'system', ai } as Session,
    values,
    dictionaries: { watch: () => () => {}, list: [] } as unknown as OwnDictionaries,
    onModels: () => {},
    git: { status: undefined, stuck: false, show: () => {}, refresh: async () => {} },
    sync: {
      status: 'Synced',
      pending: 0,
      online: true,
      expired: false,
      error: '',
      flush: vi.fn(async () => {}),
      sync: vi.fn(async () => {}),
    },
    onSignOut: vi.fn(async () => {}),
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
    matches: small && ['(max-width: 760px)', '(pointer: coarse)'].includes(query),
    addEventListener() {},
    removeEventListener() {},
  }))
})

it('names each Settings combobox via aria-labelledby', async () => {
  await open()
  const named = (label: string) =>
    [...page.querySelectorAll('[role="combobox"]')].find((el) => {
      const id = el.getAttribute('aria-labelledby')
      return id ? document.getElementById(id)?.textContent === label : false
    })
  expect(named('Theme')).toBeTruthy()
  expect(named('Editor font size')).toBeTruthy()
  expect(named('Content width')).toBeTruthy()
  await click('Editor')
  expect(named('Languages to check')).toBeTruthy()
})

it('shows one area beside the list of all', async () => {
  await open()
  expect([...page.querySelectorAll('nav button')].map((b) => b.textContent)).toEqual([
    'Appearance',
    'Editor',
    'Shortcuts',
    'AI',
    'Device',
    'About',
  ])
  expect(page.textContent).toContain('Theme')
  await click('Editor')
  expect(page.textContent).toContain('Check spelling')
  expect(page.textContent).not.toContain('Theme')
  expect($('nav [aria-current]').textContent).toBe('Editor')
})

it('can let this device have a view and settings of its own', async () => {
  const session = { trusted: true, theme: 'system', ai } as Session
  const sync = () =>
    [...page.querySelectorAll('label')]
      .find(({ textContent }) => textContent === 'Sync view and settings')
      ?.querySelector('input')
  const { update } = await open({ session, start: 'Device' })
  expect(sync()!.checked).toBe(true)
  await act(async () => sync()!.click())
  expect([sync()!.checked, stateShared()]).toEqual([false, false])
  expect(page.textContent).toContain('Your notes still sync.')
  await update(null)
  await open({ session, start: 'Device' })
  expect(sync()!.checked).toBe(false)
  await act(async () => sync()!.click())
  expect(stateShared()).toBe(true)
})

it('has nothing to keep apart in a browser that forgets all of it', async () => {
  await open({ start: 'Device' })
  expect(page.textContent).not.toContain('Sync view and settings')
})

it('shows sync status, triggers sync now, and signs out from Device', async () => {
  const flush = vi.fn(async () => {})
  const syncNow = vi.fn(async () => {})
  const onSignOut = vi.fn(async () => {})
  await open({
    start: 'Device',
    sync: {
      status: 'Offline · 2 pending',
      pending: 2,
      online: false,
      expired: false,
      error: '',
      flush,
      sync: syncNow,
    },
    onSignOut,
  })
  expect(page.textContent).toContain('Offline · 2 pending')
  expect(page.textContent).toContain('2 changes exist only on this device. Sync before signing out.')
  expect($('nav [aria-current] .attention')).not.toBeNull()
  await click('Retry sync')
  expect(flush).toHaveBeenCalledOnce()
  expect(syncNow).toHaveBeenCalledOnce()
  await click('Sign out')
  expect(onSignOut).toHaveBeenCalledOnce()
})

it('opens on Device when changes are waiting offline', async () => {
  await open({
    sync: {
      status: 'Offline · 1 pending',
      pending: 1,
      online: false,
      expired: false,
      error: '',
      flush: async () => {},
      sync: async () => {},
    },
  })
  expect(title()).toBe('Device')
})

it('opens where an update waits', async () => {
  await open({ deployed: 'v2' })
  expect(page.querySelector('.dialog-body h2')!.textContent).toBe('About')
})

it('opens at the area that a message leads to', async () => {
  await open({ deployed: 'v2', start: 'AI' })
  expect(page.querySelector('.dialog-body h2')!.textContent).toBe('AI')
})

it('adds the language of a new dictionary to those that are chosen by then', async () => {
  let added!: () => void
  const add = () => new Promise((resolve) => (added = () => resolve({ id: 'fi', name: 'Finnish' })))
  const dictionaries = { watch: () => () => {}, list: [], add } as unknown as OwnDictionaries
  const update = vi.fn()
  const chosen = (...spellingLanguages: string[]) => ({ ...values, spellingLanguages })
  const shown = await open({ start: 'Editor', dictionaries, update, values: chosen('en', 'en-gb') })
  const files = $<HTMLInputElement>('[type=file]')
  Object.defineProperty(files, 'files', { value: [new File([], 'fi.dic')] })
  await act(async () => void files.dispatchEvent(new Event('change', { bubbles: true })))
  await click('Add')
  await shown.update(<Settings {...shown.props} values={chosen('en-gb')} />)
  await act(async () => added())
  expect(update).toHaveBeenCalledExactlyOnceWith({ spellingLanguages: ['en-gb', 'fi'] })
})

it('says that what is stored about the owner is loading', async () => {
  let answer = (_: Personal) => {}
  vi.mocked(getPersonal).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  await open()
  await click('AI')
  expect(page.textContent).toContain('Loading…')
  await act(async () => answer(personal))
  expect(page.textContent).not.toContain('Loading…')
  expect(page.textContent).toContain('Memory')
})

it('says what works without asking, and can bring the questions back', async () => {
  await open({
    start: 'AI',
    session: { ai: { ...ai, servers: [{ name: 'Tracker' }] } } as unknown as Session,
  })
  const part = [...page.querySelectorAll('.settings-part')].find((p) =>
    p.textContent.includes('without asking'),
  )!
  const box = part.querySelector('input')!
  expect(box.checked).toBe(true)
  expect(part.textContent).toContain('changes things in Tracker')
  await act(async () => box.click())
  expect(changePersonal).toHaveBeenCalledWith({ askFirst: true })
  expect(box.checked).toBe(false)
  expect(part.textContent).toContain('It asks before it changes something in Tracker.')
})

it('can toggle full AI call logging', async () => {
  await open({ start: 'AI' })
  const item = page.querySelector('[data-setting-id="ai-log-calls"]')!
  const box = item.querySelector('input')!
  expect(box.checked).toBe(false)
  await act(async () => box.click())
  expect(changePersonal).toHaveBeenCalledWith({ logCalls: true })
  expect(box.checked).toBe(true)
})

it('goes from page to page on a phone, which has no keys, and back with Escape', async () => {
  small = true
  const { props } = await open()
  expect([...page.querySelectorAll('nav small')].map((state) => state.textContent)).toEqual([
    'System, narrow',
    'Spelling on',
    'luna',
    'Synced',
    'Development build',
  ])
  await click('AI')
  expect(page.querySelector('nav')).toBeNull()
  expect(more('Memory').textContent).toContain('2 things')
  await act(async () => more('Memory').click())
  expect(title()).toBe('Memory')
  expect(lines()).toEqual(['Likes tea', 'Has a dog'])
  const cancel = () => act(async () => page.dispatchEvent(new Event('cancel', { cancelable: true })))
  await cancel()
  expect(title()).toBe('AI')
  expect(document.activeElement).toBe(more('Memory'))
  await cancel()
  expect(document.activeElement?.textContent).toContain('AI')
  expect(props.close).not.toHaveBeenCalled()
  await cancel()
  expect(props.close).toHaveBeenCalled()
})

it('opens the Models sub-page from AI and restores focus on back', async () => {
  await open({
    start: 'AI',
    session: {
      trusted: false,
      theme: 'system',
      ai: {
        ...ai,
        model: 'models/gemini-4-neon',
        models: { 'models/gemini-4-neon': ['medium'], 'models/gemini-4-carbon': ['high'] },
        imageModels: ['models/gemini-3-pro-image'],
      },
    } as unknown as Session,
  })
  const row = more('Models')
  expect(row.textContent).toContain('gemini-4-neon · 2 chat, 1 picture')
  expect(row.textContent).toContain('3 enabled')
  await act(async () => row.click())
  expect(title()).toBe('Models')
  expect(page.textContent).toContain('Chat')
  expect(page.textContent).toContain('Pictures')
  await act(async () => page.dispatchEvent(new Event('cancel', { cancelable: true })))
  expect(title()).toBe('AI')
  expect(document.activeElement).toBe(more('Models'))
})

it('adds, changes and removes what is remembered', async () => {
  await open()
  await click('AI')
  await act(async () => more('Memory').click())
  expect($('nav [aria-current]').textContent).toBe('AI')
  await type($<HTMLInputElement>('[aria-label="Add something to remember"]'), ' Has a car ')
  await click('Add')
  expect(putMemory).toHaveBeenLastCalledWith(expect.any(String), { text: 'Has a car', details: '' })
  expect(lines()).toEqual(['Has a car', 'Likes tea', 'Has a dog'])

  await click('Likes tea')
  const field = $<HTMLInputElement>('.memory-list .memory-field input')
  await type(field, 'Likes green tea')
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(putMemory).toHaveBeenLastCalledWith('tea', { text: 'Likes green tea', details: '' })
  expect(lines()).toEqual(['Has a car', 'Likes green tea', 'Has a dog'])
  // The keyboard goes on from the line that it changed, but doesn't come back to one that was left.
  expect(document.activeElement!.textContent).toBe('Likes green tea')
  await click('Has a dog')
  await act(async () => $('.memory-add input').focus())
  expect($('.memory-list .memory-field')).toBeNull()
  expect(document.activeElement).toBe($('.memory-add input'))

  $('[aria-label="Forget “Has a dog”"]').focus()
  await click('Forget “Has a dog”')
  expect(deleteMemory).toHaveBeenCalledWith('dog')
  expect(lines()).toEqual(['Has a car', 'Likes green tea'])
  // The keyboard goes on from the line that is there now.
  expect(document.activeElement!.getAttribute('aria-label')).toBe('Forget “Likes green tea”')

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

it('keeps the next line that is written while one is being saved', async () => {
  await open({ start: 'AI' })
  await act(async () => more('Memory').click())
  const field = $<HTMLInputElement>('.memory-add input')
  let save!: () => void
  vi.mocked(putMemory).mockImplementationOnce(
    (id, line) =>
      new Promise((resolve) => (save = () => resolve({ id, ...line, at: personal.memories[1].at }))),
  )
  await type(field, 'Has a car')
  await click('Add')
  await type(field, 'Has a boat')
  await act(async () => save())
  expect(lines()).toContain('Has a car')
  expect(field.value).toBe('Has a boat')
})

it('shows the instructions as they were written, also before they are saved', async () => {
  await open({ start: 'AI' })
  vi.mocked(changePersonal).mockReturnValueOnce(new Promise(() => {}))
  await type($<HTMLTextAreaElement>('textarea'), 'Use feet.')
  await click('Editor')
  await click('AI')
  expect($<HTMLTextAreaElement>('textarea').value).toBe('Use feet.')
})

it('keeps a longer text with a line of memory', async () => {
  await open()
  await click('AI')
  await act(async () => more('Memory').click())
  const add = '.memory-add textarea'
  expect($(add)).toBeNull()
  await type($<HTMLInputElement>('.memory-add input'), 'How I write minutes')
  await type($<HTMLTextAreaElement>(add), 'Decisions first.\n\nThen tasks.')
  await click('Add')
  const line = { text: 'How I write minutes', details: 'Decisions first.\n\nThen tasks.' }
  expect(putMemory).toHaveBeenLastCalledWith(expect.any(String), line)
  expect($(add)).toBeNull()

  await click('How I write minutes' + line.details)
  const field = $<HTMLTextAreaElement>('.memory-list textarea')
  expect(field.value).toBe(line.details)
  const press = (key: string, more: KeyboardEventInit = {}) =>
    act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...more })))
  await type(field, 'Only tasks.')
  await press('Enter', { shiftKey: true })
  expect(putMemory).toHaveBeenCalledOnce()
  // Going to the other part of the field doesn't leave it.
  await act(async () => $('.memory-list .memory-field input').focus())
  expect(putMemory).toHaveBeenCalledOnce()
  await press('Enter')
  expect(putMemory).toHaveBeenLastCalledWith(expect.any(String), { ...line, details: 'Only tasks.' })

  await click('Forget “How I write minutes”')
  expect(lines()).toEqual(['Likes tea', 'Has a dog'])
})

it('saves a memory with Enter, and starts a new line with Shift and Enter', async () => {
  await open()
  await click('AI')
  await act(async () => more('Memory').click())
  const press = async (key: string, more: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
    await act(async () => document.activeElement!.dispatchEvent(event))
    return event
  }
  const first = $<HTMLInputElement>('.memory-add input')
  first.focus()
  await type(first, 'How I write minutes')
  // The next line is the one with the details.
  await press('Enter', { shiftKey: true })
  const details = $<HTMLTextAreaElement>('.memory-add textarea')
  expect(document.activeElement).toBe(details)
  expect(putMemory).not.toHaveBeenCalled()
  await type(details, 'Decisions first.')
  expect((await press('Enter', { shiftKey: true })).defaultPrevented).toBe(false)
  expect(putMemory).not.toHaveBeenCalled()
  await press('Enter')
  expect(putMemory).toHaveBeenLastCalledWith(expect.any(String), {
    text: 'How I write minutes',
    details: 'Decisions first.',
  })
  expect(first.value).toBe('')
  // The next one can be written right away.
  expect(document.activeElement).toBe(first)
})

it('changes the default emoji skin tone in Appearance', async () => {
  const update = vi.fn()
  await open({ start: 'Appearance', update })
  const medium = page.querySelector<HTMLElement>('.skin-tones button[aria-label="Medium"]')!
  expect(medium.getAttribute('aria-checked')).toBe('false')
  await act(async () => medium.click())
  expect(update).toHaveBeenCalledWith({ skinTone: 'medium' })
})

it('goes through the skin tones with the arrow keys, from the one that is chosen', async () => {
  const update = vi.fn()
  await open({ update, values: { ...values, skinTone: 'medium' } })
  const tones = [...page.querySelectorAll<HTMLElement>('.skin-tones [role=radio]')]
  expect(tones.filter((tone) => tone.tabIndex === 0).map((tone) => tone.ariaLabel)).toEqual(['Medium'])

  // The search leads to the chosen one as well.
  const search = $<HTMLInputElement>('[aria-label="Search settings"]')
  await type(search, 'skin tone')
  await press(search, 'Enter')
  await act(async () => new Promise((done) => setTimeout(done)))
  expect(document.activeElement!.ariaLabel).toBe('Medium')

  await press(document.activeElement!, 'ArrowRight')
  expect(document.activeElement!.ariaLabel).toBe('Medium-dark')
  expect(update).toHaveBeenCalledExactlyOnceWith({ skinTone: 'medium-dark' })
})

it('searches settings from the sidebar and jumps straight to a nested AI sub-page', async () => {
  await open({
    session: {
      trusted: true,
      theme: 'system',
      ai: {
        ...ai,
        canManage: true,
        providers: [{ id: 'p1', name: 'OpenRouter', host: 'openrouter.ai', status: 'active' }],
        search: { webBackend: 'brave', papersEnabled: true },
      },
    } as unknown as Session,
  })
  const search = $<HTMLInputElement>('[aria-label="Search settings"]')
  await type(search, 'brave')
  expect(title()).toBe('Search')
  const rows = [...page.querySelectorAll<HTMLButtonElement>('.settings-result')]
  expect(rows.length).toBeGreaterThan(0)
  expect(rows[0].textContent).toContain('Web search provider')
  expect(rows[0].querySelector('mark')?.textContent?.toLowerCase()).toBe('brave')

  await act(async () => rows[0].click())
  expect(search.value).toBe('')
  expect(title()).toBe('Search')
  expect(page.querySelector('[data-setting-id="search-web"]')?.classList.contains('is-setting-hit')).toBe(
    true,
  )
})

it('supports keyboard navigation, Escape to clear search first, and / shortcut to focus search', async () => {
  const { props } = await open()
  const search = $<HTMLInputElement>('[aria-label="Search settings"]')

  // Pressing / focuses the search field.
  await act(async () =>
    page.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })),
  )
  expect(document.activeElement).toBe(search)

  await type(search, 'spelling')
  const rows = () => [...page.querySelectorAll<HTMLButtonElement>('.settings-result')]
  expect(rows()[0].getAttribute('data-active')).toBe('true')

  // ArrowDown moves selection, Enter jumps to that setting.
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })),
  )
  expect(rows()[1].getAttribute('data-active')).toBe('true')

  // Escape clears search without closing Settings.
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  )
  expect(search.value).toBe('')
  expect(props.close).not.toHaveBeenCalled()

  // Typing and pressing Enter jumps straight to the matched setting.
  await type(search, 'invisible')
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
  )
  expect(title()).toBe('Editor')
  expect(page.querySelector('[data-setting-id="invisibles"]')?.classList.contains('is-setting-hit')).toBe(
    true,
  )
})

it('tells a screen reader which result of the search is selected', async () => {
  await open()
  const search = $<HTMLInputElement>('[aria-label="Search settings"]')
  expect(search.role).toBe('combobox')
  expect(search.ariaExpanded).toBe('false')
  await type(search, 'spelling')
  expect(search.ariaExpanded).toBe('true')
  const list = document.getElementById(search.getAttribute('aria-controls')!)!
  expect(list.role).toBe('listbox')
  const options = [...list.querySelectorAll<HTMLElement>('[role=option]')]
  expect(options.length).toBeGreaterThan(1)
  const selected = () => options.filter((option) => option.ariaSelected === 'true')
  for (const key of ['ArrowDown', 'ArrowUp']) {
    await press(search, key)
    expect(selected().map((option) => option.id)).toEqual([search.getAttribute('aria-activedescendant')])
    expect(selected()[0]).toBe(options[key === 'ArrowDown' ? 1 : 0])
  }
  await type(search, 'zzzznothingmatches')
  expect(search.ariaExpanded).toBe('false')
  expect(search.hasAttribute('aria-activedescendant')).toBe(false)
})

it('has each setting of all pages in the search, and nothing that no page shows', async () => {
  const session = {
    trusted: true,
    theme: 'system',
    ai: {
      ...ai,
      canManage: true,
      providers: [
        { id: '', name: 'openrouter', host: 'openrouter.ai', source: 'env', status: 'active' },
        { id: 'p1', name: 'proxy', host: 'example.org', source: 'settings', status: 'active' },
      ],
      allServers: [
        { id: 'linear', name: 'linear', host: 'mcp.linear.app', source: 'env', status: 'active' },
        { id: 'm1', name: 'github', host: 'github.com', source: 'settings', status: 'active' },
      ],
      search: searchStatus.settings,
    },
  } as unknown as Session
  const git = { mode: 'local', remote: '', remoteBranch: '', preview: [], leftOut: [], commits: [] }
  const status = git as unknown as GitStatus
  await open({ session, git: { status, stuck: false, show: () => {}, refresh: async () => {} } })
  const shown = new Set<string>()
  const look = () => {
    for (const part of page.querySelectorAll<HTMLElement>('[data-setting-id]'))
      shown.add(part.dataset.settingId!)
  }
  for (const area of [...page.querySelectorAll('nav button')].map((button) => button.textContent)) {
    await click(area)
    look()
    for (const subpage of [...page.querySelectorAll('.settings-more > span:first-child')].map(
      (name) => name.firstChild!.textContent!,
    )) {
      await act(async () => more(subpage).click())
      expect(title()).toBe(subpage)
      look()
      await click('Back')
    }
  }
  const index = buildSettingsIndex({
    ...{ session, values, git: status, gitStuck: false, dictionaries: [] },
    ...{ touch: false, phone: false, canNotify: false },
  })
  expect([...shown].toSorted()).toEqual(index.map(({ id }) => id).toSorted())
})

it.each([true, false])('finds the notifications only where the browser can show them (%s)', async (can) => {
  if (can) {
    const pushManager = { getSubscription: async () => null }
    for (const [on, name, value] of [
      [navigator, 'serviceWorker', { getRegistration: async () => ({ pushManager }) }],
      [window, 'Notification', { permission: 'default' }],
    ] as const) {
      Object.defineProperty(on, name, { configurable: true, value })
      onTestFinished(() => void Reflect.deleteProperty(on, name))
    }
  }
  await open({ session: { trusted: true, theme: 'system', ai } as unknown as Session })
  await type($<HTMLInputElement>('[aria-label="Search settings"]'), 'notifications')
  const found = [...page.querySelectorAll('.settings-result-title')].map((title) => title.textContent)
  expect(found.includes('Notifications on this device')).toBe(can)
})

it('shows an empty message when nothing matches and clears search when clicking an area', async () => {
  await open()
  const search = $<HTMLInputElement>('[aria-label="Search settings"]')
  await type(search, 'zzzznothingmatches')
  expect(page.querySelector('.settings-search-empty')?.textContent).toBe('No matching settings')
  await click('Editor')
  expect(search.value).toBe('')
  expect(title()).toBe('Editor')
})

it('searches from the Settings list on a phone and opens the picked page', async () => {
  small = true
  await open()
  const search = $<HTMLInputElement>('[aria-label="Search settings"]')
  await type(search, 'invisible')
  const row = page.querySelector<HTMLButtonElement>('.settings-result')!
  expect(row.textContent).toContain('Show invisible characters')
  await act(async () => row.click())
  expect(title()).toBe('Editor')
  expect(page.querySelector('[data-setting-id="invisibles"]')?.classList.contains('is-setting-hit')).toBe(
    true,
  )
})

const semantic = {
  trusted: true,
  theme: 'system',
  ai: {
    ...ai,
    canManage: true,
    search: { webBackend: 'auto', papersEnabled: true, semanticModel: 'p1::embed' },
  },
} as unknown as Session

it('leaves semantic search on for the other devices when AI is turned off', async () => {
  const update = vi.fn()
  await open({ start: 'AI', update, session: semantic })
  await act(async () => $<HTMLInputElement>('[data-setting-id="ai-enabled"] input').click())
  expect(update).toHaveBeenCalledWith({ ai: { enabled: false } })
  expect(saveSearchSettings).not.toHaveBeenCalled()
})

it('says that semantic search still sends notes while AI is off, and leads to it', async () => {
  await open({ start: 'AI', session: semantic, values: { ...values, ai: { enabled: false } } })
  expect($('[data-setting-id="ai-enabled"] small').textContent).toContain(
    'except your notes for semantic search',
  )
  expect(more('Search')).toBeTruthy()
})

it('preserves unsaved form state when searching in Settings', async () => {
  await open({
    start: 'AI',
    session: {
      trusted: true,
      theme: 'system',
      ai: { ...ai, canManage: true, providers: [] },
    } as unknown as Session,
  })
  await act(async () => more('Providers').click())
  await click('Add AI provider')
  const keyInput = $<HTMLInputElement>('[aria-label="Provider API key"]')
  await type(keyInput, 'sk-unsaved-secret')

  const search = $<HTMLInputElement>('[aria-label="Search settings"]')
  await type(search, 'theme')
  expect(title()).toBe('Search')
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  )
  expect(title()).toBe('Providers')
  expect($<HTMLInputElement>('[aria-label="Provider API key"]').value).toBe('sk-unsaved-secret')
})

it('does not re-highlight or re-focus an old settings search hit when returning later', async () => {
  vi.useFakeTimers()
  try {
    await open()
    const search = $<HTMLInputElement>('[aria-label="Search settings"]')
    await type(search, 'invisible')
    await act(async () =>
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
    )
    await act(async () => vi.advanceTimersByTime(1600))
    expect(page.querySelector('[data-setting-id="invisibles"]')?.classList.contains('is-setting-hit')).toBe(
      false,
    )

    // Leave Editor and come back later: old hit must not replay.
    await click('Appearance')
    await click('Editor')
    await act(async () => vi.advanceTimersByTime(50))
    const row = page.querySelector('[data-setting-id="invisibles"]')!
    expect(row.classList.contains('is-setting-hit')).toBe(false)
    expect(document.activeElement).not.toBe(row.querySelector('input'))
  } finally {
    vi.useRealTimers()
  }
})

it('scrolls to, highlights and focuses each setting that is picked from the search, not only the first', async () => {
  vi.useFakeTimers()
  try {
    await open()
    const search = $<HTMLInputElement>('[aria-label="Search settings"]')
    for (const [query, id] of [
      ['invisible', 'invisibles'],
      ['font size', 'fontSize'],
      ['invisible', 'invisibles'],
    ]) {
      await type(search, query)
      await act(async () =>
        search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
      )
      await act(async () => vi.advanceTimersByTime(50))
      expect($('.is-setting-hit').dataset.settingId).toBe(id)
      expect(document.activeElement!.closest<HTMLElement>('[data-setting-id]')?.dataset.settingId).toBe(id)
      await act(async () => vi.advanceTimersByTime(1600))
    }
  } finally {
    vi.useRealTimers()
  }
})

it('moves through grouped settings results in visual top-to-bottom order with arrow keys', async () => {
  await open({
    session: {
      trusted: true,
      theme: 'system',
      ai: {
        ...ai,
        canManage: true,
        providers: [{ id: 'p1', name: 'OpenRouter', host: 'openrouter.ai', status: 'active' }],
        search: { webBackend: 'auto', papersEnabled: true, semanticModel: 'p1::embed' },
      },
    } as unknown as Session,
  })
  const search = $<HTMLInputElement>('[aria-label="Search settings"]')
  await type(search, 'search')
  const rows = () => [...page.querySelectorAll<HTMLButtonElement>('.settings-result')]
  expect(rows().length).toBeGreaterThanOrEqual(3)
  expect(rows().map((r) => Number(r.dataset.resultIndex))).toEqual(rows().map((_, i) => i))

  for (let i = 0; i < Math.min(4, rows().length); i++) {
    expect(rows()[i].getAttribute('data-active')).toBe('true')
    await act(async () =>
      search.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      ),
    )
  }
})

it.each([
  ['Models', 'Models'],
  ['AI → Models', 'Models'],
  ['Settings > AI > MCP', 'MCP servers'],
  ['Shortcuts', 'Shortcuts'],
  ['Device', 'Device'],
  ['Settings > Device', 'Device'],
  ['Editor → invisibles', 'Editor'],
  ['invisibles', 'Editor'],
])('opens directly to %s (%s) via section', async (section, expected) => {
  await open({ section })
  expect(title()).toBe(expected)
})
