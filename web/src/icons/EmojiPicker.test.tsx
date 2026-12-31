// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { suggestEmoji, type Entry } from '../api'
import { render, type } from '../ui/testing'
import { EmojiPicker } from './EmojiPicker'
import type { OwnIcon } from './ownIcons'

vi.mock('../api', async (original) => ({ ...(await original<object>()), suggestEmoji: vi.fn() }))

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollTo = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const vault = { assetURL: async (id: string) => `data:,${id}`, online: true }
const own = (name: string): OwnIcon => ({
  entry: { id: name, hash: name, kind: 'asset', path: `${name}.png` } as Entry,
  name,
  kept: [],
  notes: [],
})

async function open(props: Partial<ComponentProps<typeof EmojiPicker>> = {}) {
  const select = vi.fn(),
    edit = vi.fn()
  const all = { icon: '', own: [], vault, select, edit, ...props }
  const { host, rerender } = render(<EmojiPicker {...all} />)
  // The pictures have their addresses.
  await act(async () => {})
  const field = host.querySelector('input')!
  const button = (name: string) => host.querySelector<HTMLElement>(`button[aria-label="${name}"]`)
  const line = (text: string) =>
    [...host.querySelectorAll<HTMLElement>('.emoji-ask')].find((one) => one.textContent.includes(text))
  const press = (key: string) =>
    act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  const update = (next: typeof props) => rerender(<EmojiPicker {...all} {...next} />)
  const headings = () => [...host.querySelectorAll('h3')].map((one) => one.textContent)
  return { host, field, select, edit, button, line, press, update, headings }
}

it('keeps the caret in the search when a category is chosen', async () => {
  const { field, button } = await open()
  const category = button('Animals and nature')!
  // The browser moves the focus on a press, unless that is prevented.
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  await act(async () => category.dispatchEvent(press))
  expect(press.defaultPrevented).toBe(true)
  await act(async () => category.click())
  expect(category.getAttribute('aria-pressed')).toBe('true')
  expect(document.activeElement).toBe(field)
})

it('shows the icons of the owner above the emoji', async () => {
  const plane = own('A paper plane'),
    cat = own('My cat')
  const { host, field, select, edit, button, press, update, headings } = await open({ own: [plane, cat] })
  expect(headings()).toEqual(['Yours', 'Emoji'])
  await press('Enter')
  expect(select).toHaveBeenLastCalledWith(plane.entry)

  // The search finds both.
  type(field, 'cat')
  expect(button('A paper plane')).toBeNull()
  expect(button('My cat')).not.toBeNull()
  expect(button('cat face')).not.toBeNull()
  await press('ArrowDown')
  await press('Enter')
  expect(select).toHaveBeenLastCalledWith(expect.stringMatching(/\p{Extended_Pictographic}/u))

  await act(async () => button('Edit My cat')!.click())
  expect(edit).toHaveBeenLastCalledWith(cat)

  await act(async () => button('Your icons')!.click())
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(2)
  // The last one was deleted.
  update({ own: [] })
  expect(headings()).toEqual([])
  expect(button('Your icons')).toBeNull()
  expect(host.querySelectorAll('[role="option"]').length).toBeGreaterThan(50)
})

it('chooses another icon with Enter after the one at the cursor was deleted', async () => {
  const plane = own('A paper plane'),
    cat = own('My cat')
  const { host, select, button, press, update } = await open({ own: [plane, cat] })
  await act(async () => button('Your icons')!.click())
  await press('ArrowRight')
  update({ own: [plane] })
  expect(host.querySelector('[data-current]')?.ariaLabel).toBe('A paper plane')
  await press('Enter')
  expect(select).toHaveBeenLastCalledWith(plane.entry)
})

it('shows only the first icons of many, and all of them on request', async () => {
  const many = Array.from({ length: 40 }, (_, i) => own(`Icon ${i}`))
  const { host, headings } = await open({ own: many })
  expect(headings()).toEqual(['YoursAll 40', 'Emoji'])
  expect(host.querySelectorAll('.own-icon')).toHaveLength(24)
  await act(async () => host.querySelector<HTMLElement>('h3 button')!.click())
  expect(host.querySelectorAll('.own-icon')).toHaveLength(40)
})

it('leaves the cursor where it is when suggestions for another search arrive', async () => {
  let answer!: (emoji: string[]) => void
  vi.mocked(suggestEmoji).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const { host, field, line, press } = await open({ suggest: true })
  const current = () => host.querySelector('[data-current]')!.ariaLabel
  type(field, 'party')
  await act(async () => line('Suggest emoji')!.click())
  type(field, 'animal')
  await press('ArrowDown')
  const chosen = current()
  await act(async () => answer(['🎈']))
  expect(current()).toBe(chosen)

  // The ones for this search are shown first.
  type(field, 'party')
  await press('ArrowDown')
  expect(line('AI suggestions are shown first')).toBeDefined()
  type(field, 'animal')
  await act(async () => line('Suggest emoji')!.click())
  await act(async () => answer(['🎈']))
  expect(current()).toBe('balloon')
})

it('paints what the search says, and tells what became of it', async () => {
  const paint = vi.fn(async () => {})
  const { field, line, update, headings } = await open({ paint })
  expect(line('Paint')).toBeUndefined()
  type(field, 'a paper plane ')
  await act(async () => line('Paint “a paper plane”')!.click())
  expect(paint).toHaveBeenCalledExactlyOnceWith('a paper plane')

  update({ paint, painting: { description: 'a paper plane' } })
  type(field, '')
  expect(headings()).toEqual(['Yours', 'Emoji'])
  const busy = line('Painting “a paper plane”…')!
  expect(busy.hasAttribute('disabled')).toBe(true)

  // It can be tried again, also with other words.
  update({ paint, painting: { description: 'a paper plane', error: 'The provider is busy.' } })
  await act(async () => line('The provider is busy.')!.click())
  expect(paint).toHaveBeenLastCalledWith('a paper plane')
  type(field, 'a kite')
  expect(line('Paint “a kite”')).toBeDefined()
})

it('shows recent emoji at the top and lets Enter pick the first one', async () => {
  const { select, headings, press, field } = await open({ recent: ['🚀', '🔥'] })
  expect(headings()).toEqual(['Recent', 'Emoji'])
  await press('Enter')
  expect(select).toHaveBeenLastCalledWith('🚀')

  // Searching hides the Recent section.
  type(field, 'cat')
  expect(headings()).toEqual([])
})

it('renders the default skin tone and opens one-off tones on right-click', async () => {
  const { host, field, select, button } = await open({ skinTone: 'medium' })
  type(field, 'waving hand')
  const wave = button('waving hand: medium skin tone')!
  expect(wave.textContent).toBe('👋🏽')

  // Right-click opens the six-tone strip; Escape closes only the strip.
  await act(async () =>
    wave.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
  )
  const strip = host.querySelector('.emoji-tones')!
  expect(strip.querySelectorAll('button')).toHaveLength(6)
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  )
  expect(host.querySelector('.emoji-tones')).toBeNull()

  // Picking a one-off tone selects that exact variant.
  await act(async () =>
    wave.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
  )
  await act(async () => host.querySelector<HTMLElement>('.emoji-tones button[title="Dark"]')!.click())
  expect(select).toHaveBeenLastCalledWith('👋🏿')
  expect(host.querySelector('.emoji-tones')).toBeNull()
})

it.each(['icons', 'emoji'] as const)('says that no %s match', async (things) => {
  const { host, field } = await open({ things })
  expect(field.placeholder).toBe(`Search ${things}…`)
  type(field, 'zzzznothing')
  expect(host.querySelector('[role=status]')!.textContent).toBe(`No matching ${things}`)
})
