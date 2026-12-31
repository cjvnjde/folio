// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ChatMessage, OwnerQuestion } from '../../api'
import { render } from '../../ui/testingDom'
import css from './questions.css?raw'
import { Activity, Messages } from './Messages'
import { workspace } from '../testing'

const view = vi.hoisted(() => ({ set: (_: string) => {}, made: 0 }))
vi.mock('../../editor/media/htmlPreview', async (original) => ({
  ...(await original<typeof import('../../editor/media/htmlPreview')>()),
  answerView(html: string, set: (text: string) => void) {
    view.set = set
    view.made++
    const frame = document.createElement('iframe')
    frame.title = html
    return frame
  },
}))
const answer = vi.fn(async () => true)
beforeEach(() => {
  answer.mockClear()
  view.made = 0
})

const { doc, options } = workspace()
const user: ChatMessage = { id: 'q', author: 'user', text: 'Go', at: '' }
const asking = (question: Partial<OwnerQuestion>, error?: string) => (
  <Activity
    chat
    pending={{
      user,
      controller: new AbortController(),
      ai: true,
      question: { id: 'a', question: 'Which color?', ...question, error, answer },
    }}
    {...{ doc, options }}
  />
)
const click = (button: HTMLElement) => act(async () => button.click())

it('lets the owner choose, without taking the focus', async () => {
  const choices = [{ label: 'Blue', description: 'Like the sea' }, { label: 'Red' }]
  const { host, button } = await render(asking({ choices }))
  expect(host.querySelector('[role=status]')!.textContent).toBe('Which color?')
  expect(host.querySelector('.ai-cards')).toBeNull()
  expect(document.activeElement).toBe(document.body)
  expect(button('Continue')).toBeUndefined()
  let there = (_: boolean) => {}
  answer.mockReturnValueOnce(new Promise((resolve) => (there = resolve)))
  await click(button('BlueLike the sea'))
  expect(answer.mock.calls).toEqual([[{ chosen: ['Blue'] }]])
  // One answer is enough, unless it did not get through.
  expect(button('Red').disabled && button('You decide').disabled).toBe(true)
  await act(async () => there(false))
  await click(button('You decide'))
  expect(answer.mock.lastCall).toEqual([{ decide: true }])
})

it('shows what each choice means, and takes a click anywhere on it', async () => {
  const choices = [
    { label: 'Table', view: '| a |\n| - |\n| 1 |' },
    { label: 'Link', view: 'See [there](https://example.org) ![](https://example.org/a.png)' },
  ]
  const { host } = await render(asking({ choices }))
  const [table, link] = host.querySelectorAll<HTMLElement>('.ai-cards > li')
  await click(link.querySelector('a')!)
  expect(answer).not.toHaveBeenCalled()
  await click(table.querySelector('td')!)
  expect(answer.mock.calls).toEqual([[{ chosen: ['Table'] }]])
})

it('scrolls choice cards sideways with arrows like a gallery, without selecting a card', async () => {
  const choices = ['One', 'Two', 'Three', 'Four'].map((label) => ({ label, view: `\`${label}\`` }))
  const { host } = await render(asking({ choices }))
  const strip = host.querySelector<HTMLElement>('.ai-cards-reel > .ai-cards')!
  const previous = host.querySelector<HTMLButtonElement>('[aria-label="Previous choice"]')!
  const next = host.querySelector<HTMLButtonElement>('[aria-label="Next choice"]')!
  expect(previous.hidden).toBe(true)
  expect(next.hidden).toBe(true)

  let left = 0
  Object.defineProperties(strip, {
    clientWidth: { get: () => 500 },
    scrollWidth: { get: () => 984 },
    scrollLeft: {
      get: () => left,
      set: (value: number) => {
        left = value
      },
    },
  })
  strip.scrollTo = vi.fn(({ left: to }: ScrollToOptions) => {
    left = to ?? left
    strip.dispatchEvent(new Event('scroll'))
  }) as typeof strip.scrollTo
  ;[...strip.children].forEach((card, index) =>
    Object.defineProperty(card, 'offsetLeft', { get: () => index * 248 }),
  )
  await act(async () => void strip.dispatchEvent(new Event('scroll')))
  expect(previous.hidden).toBe(true)
  expect(next.hidden).toBe(false)

  // Pressing the arrow keeps focus untouched and steps to the next card.
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  await act(async () => void next.dispatchEvent(down))
  expect(down.defaultPrevented).toBe(true)
  await click(next)
  expect(left).toBe(248)
  expect(previous.hidden).toBe(false)
  expect(next.hidden).toBe(false)
  expect(answer).not.toHaveBeenCalled()

  await click(next)
  expect(left).toBe(484)
  expect(next.hidden).toBe(true)

  await click(previous)
  expect(left).toBe(248)
  expect(previous.hidden).toBe(false)
})

it('hides block toolbars inside choice card previews without hiding preview SVGs', async () => {
  const sheet = document.head.appendChild(document.createElement('style'))
  onTestFinished(() => sheet.remove())
  sheet.textContent = css
  const choices = [
    { label: 'Code', view: '```\nAnime/\n  Nia Liston.md\n```' },
    { label: 'Other', view: '> [!note] Folder\n> Example' },
  ]
  const { host } = await render(asking({ choices, several: true }))
  const [codeCard, calloutCard] = host.querySelectorAll<HTMLElement>('.ai-cards > li')
  const tools = codeCard.querySelector<HTMLElement>('.fr-block-tools')!
  expect(getComputedStyle(tools).display).toBe('none')
  const check = codeCard.querySelector<SVGElement>(':scope > button > svg')!
  expect(getComputedStyle(check).opacity).toBe('0')
  const calloutIcon = calloutCard.querySelector<SVGElement>('.ai-markdown svg')!
  expect(calloutIcon).not.toBeNull()
  expect(getComputedStyle(calloutIcon).opacity).not.toBe('0')
  await click(codeCard.querySelector(':scope > button')!)
  expect(getComputedStyle(check).opacity).toBe('1')
})

it('says that it waits, and not that it thinks', async () => {
  const folds = { open: {}, toggle: () => {} }
  const pending = {
    user,
    controller: new AbortController(),
    ai: true,
    activity: [{ kind: 'read', text: 'Read', query: 'Rome.md' } as const],
    question: { id: 'a', question: 'Which color?', choices: [{ label: 'Blue' }], answer },
  }
  const line = (host: HTMLElement) => host.querySelector('.ai-did summary')!.textContent.trim()
  const { host, update } = await render(<Activity chat {...{ pending, folds, doc, options }} />)
  expect(line(host)).toBe('Waiting for your answer')
  const offline = { ...pending, progress: 'Waiting for the connection…' }
  await update(<Activity chat pending={offline} {...{ folds, doc, options }} />)
  expect(line(host)).toBe('Waiting for the connection…')
})

it('takes several in the order in which they show', async () => {
  const choices = ['A', 'B', 'C'].map((label) => ({ label }))
  const { button } = await render(asking({ choices, several: true }))
  expect(button('Continue').disabled).toBe(true)
  for (const label of ['C', 'B', 'A', 'B']) await click(button(label))
  expect(button('A').ariaPressed).toBe('true')
  expect(button('B').ariaPressed).toBe('false')
  expect(answer).not.toHaveBeenCalled()
  await click(button('Continue'))
  expect(answer.mock.calls).toEqual([[{ chosen: ['A', 'C'] }]])
})

it('sends what is set in a view only when the owner says so', async () => {
  const { host, button, update } = await render(asking({ view: '<p>x' }))
  expect(button('Use this').disabled).toBe(true)
  await act(async () => view.set('2 nights'))
  await act(async () => view.set('3 nights'))
  expect(host.textContent).toContain('3 nights')
  // An answer that did not get through leaves the view as it is.
  await update(asking({ view: '<p>x' }, 'Offline.'))
  expect(host.querySelector('[role=alert]')!.textContent).toBe('Offline.')
  expect(view.made).toBe(1)
  expect(answer).not.toHaveBeenCalled()
  await click(button('Use this'))
  expect(answer.mock.calls).toEqual([[{ set: '3 nights' }]])
})

it('keeps what was asked and answered above the answer, and does not count the time as work', async () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 26, 9, minute)).toISOString()
  const activity = [
    { kind: 'question', text: 'Asked', query: 'Which color?', note: 'Red', waited: 55 * 60 },
  ] as const
  const items: ChatMessage[] = [
    { ...user, at: at(0) },
    { id: 'a', author: 'ai', text: 'Painted.', at: at(57), activity: [...activity] },
  ]
  const folds = { open: {}, toggle: () => {} }
  const { host } = await render(<Messages chat {...{ items, doc, options, folds }} />)
  expect(host.querySelector('.ai-answered')!.textContent).toBe('Which color? Red')
  expect(host.querySelector('.ai-did summary')!.textContent).toContain('Worked for 2 min')
})
