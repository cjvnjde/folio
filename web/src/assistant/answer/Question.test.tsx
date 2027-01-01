// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ChatMessage, OwnerQuestion } from '../../api'
import { type } from '../../ui/testing'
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
const click = (el: HTMLElement) => act(async () => el.click())
const rowFor = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll<HTMLLabelElement>('.ai-q-row')].find((el) => el.textContent.includes(text))!

it('lets the owner pick a radio option and confirm, without stealing focus on mount', async () => {
  const choices = [{ label: 'Blue', description: 'Like the sea' }, { label: 'Red' }]
  const { host, button } = await render(asking({ choices }))
  expect(host.querySelector('[role=status]')!.textContent).toBe('Which color?')
  expect(host.querySelector('.ai-cards')).toBeNull()
  expect(document.activeElement).toBe(document.body)
  expect(button('Continue').disabled).toBe(true)

  await click(rowFor(host, 'Blue').querySelector('input')!)
  expect(answer).not.toHaveBeenCalled()
  expect(button('Continue').disabled).toBe(false)

  let there = (_: boolean) => {}
  answer.mockReturnValueOnce(new Promise((resolve) => (there = resolve)))
  await click(button('Continue'))
  expect(answer.mock.calls).toEqual([[{ chosen: ['Blue'] }]])
  // Controls disable while sending, and re-enable if delivery failed.
  expect(rowFor(host, 'Red').querySelector('input')!.disabled && button('You decide').disabled).toBe(true)
  await act(async () => there(false))
  await click(button('You decide'))
  expect(answer.mock.lastCall).toEqual([{ decide: true }])
})

it('supports an inline Other input on radio and checkbox choices', async () => {
  const choices = [{ label: 'Blue' }, { label: 'Red' }]
  const { host, button } = await render(asking({ choices, other: true }))
  await click(rowFor(host, 'Other').querySelector('input')!)
  const otherInput = host.querySelector<HTMLInputElement>('.ai-q-other-input input')!
  expect(otherInput).not.toBeNull()
  expect(button('Continue').disabled).toBe(true)
  await act(async () => type(otherInput, 'Emerald'))
  expect(button('Continue').disabled).toBe(false)
  await click(button('Continue'))
  expect(answer.mock.calls).toEqual([[{ words: 'Emerald' }]])

  answer.mockClear()
  const multi = await render(asking({ id: 'b', choices, several: true, other: true }))
  await click(rowFor(multi.host, 'Red').querySelector('input')!)
  await click(rowFor(multi.host, 'Other').querySelector('input')!)
  const multiOther = multi.host.querySelector<HTMLInputElement>('.ai-q-other-input input')!
  await act(async () => type(multiOther, 'Teal'))
  await click(multi.button('Continue'))
  expect(answer.mock.calls).toEqual([[{ chosen: ['Red'], words: 'Teal' }]])
})

it('shows what each choice means on preview cards, and takes a click anywhere on it', async () => {
  const choices = [
    { label: 'Table', view: '| a |\n| - |\n| 1 |' },
    { label: 'Link', view: 'See [there](https://example.org) ![](https://example.org/a.png)' },
  ]
  const { host, button } = await render(asking({ choices }))
  const [table, link] = host.querySelectorAll<HTMLElement>('.ai-cards > li')
  await click(link.querySelector('a')!)
  expect(table.dataset.chosen).toBeUndefined()
  expect(link.dataset.chosen).toBeUndefined()
  await click(table.querySelector('td')!)
  expect(table.dataset.chosen).toBe('true')
  expect(table.querySelector<HTMLInputElement>('input[type="radio"]')!.checked).toBe(true)
  await click(button('Continue'))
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
  const box = codeCard.querySelector<HTMLInputElement>('.ai-choice-foot input[type="checkbox"]')!
  expect(box.checked).toBe(false)
  const calloutIcon = calloutCard.querySelector<SVGElement>('.ai-markdown svg')!
  expect(calloutIcon).not.toBeNull()
  expect(getComputedStyle(calloutIcon).opacity).not.toBe('0')
  await click(box)
  expect(box.checked).toBe(true)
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

it('takes several checkboxes in the order in which they show', async () => {
  const choices = ['A', 'B', 'C'].map((label) => ({ label }))
  const { host, button } = await render(asking({ choices, several: true }))
  expect(button('Continue').disabled).toBe(true)
  for (const label of ['C', 'B', 'A', 'B']) await click(rowFor(host, label).querySelector('input')!)
  expect(rowFor(host, 'A').querySelector<HTMLInputElement>('input')!.checked).toBe(true)
  expect(rowFor(host, 'B').querySelector<HTMLInputElement>('input')!.checked).toBe(false)
  expect(answer).not.toHaveBeenCalled()
  await click(button('Continue'))
  expect(answer.mock.calls).toEqual([[{ chosen: ['A', 'C'] }]])
})

it('renders a combined form with checkboxes, radio buttons, text and textarea inputs', async () => {
  const fields = [
    {
      id: 'sections',
      label: 'Sections to include',
      kind: 'checkbox',
      choices: [{ label: 'Takeaways' }, { label: 'Links' }],
    },
    {
      id: 'style',
      label: 'Layout style',
      kind: 'radio',
      other: true,
      choices: [{ label: 'Compact' }, { label: 'Table' }],
    },
    {
      id: 'title',
      label: 'Note title',
      kind: 'text',
      value: 'Weekly Digest',
      placeholder: 'Title',
    },
    {
      id: 'notes',
      label: 'Extra notes',
      kind: 'textarea',
      optional: true,
    },
  ]
  const { host, button } = await render(asking({ question: 'Configure digest?', fields }))
  // Pre-filled title counts as 1 of 4 answered, but required checkboxes + radio still disable Continue.
  expect(host.querySelector('.ai-q-count')!.textContent).toBe('1/4 answered')
  expect(button('Continue').disabled).toBe(true)

  await click(rowFor(host, 'Links').querySelector('input')!)
  await click(rowFor(host, 'Takeaways').querySelector('input')!)
  await click(rowFor(host, 'Other').querySelector('input')!)
  const other = host.querySelector<HTMLInputElement>('.ai-q-other-input input')!
  await act(async () => type(other, 'Grid'))
  expect(host.querySelector('.ai-q-count')!.textContent).toBe('3/4 answered')
  expect(button('Continue').disabled).toBe(false)

  const title = host.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!
  await act(async () => type(title, '  Reading Digest  '))
  await click(button('Continue'))
  expect(answer.mock.calls).toEqual([
    [
      {
        fields: {
          sections: { chosen: ['Takeaways', 'Links'] },
          style: { value: 'Grid' },
          title: { value: 'Reading Digest' },
        },
      },
    ],
  ])
})

it('submits a single-line text field on Enter when ready', async () => {
  const fields = [{ id: 'name', label: 'Name', kind: 'text', placeholder: 'Your name' }]
  const { host } = await render(asking({ question: 'Who is this for?', fields }))
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!
  await act(async () => type(input, 'Alex'))
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(answer.mock.calls).toEqual([[{ fields: { name: { value: 'Alex' } } }]])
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
