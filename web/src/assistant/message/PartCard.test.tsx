// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { Passage } from '../../api'
import { render } from '../../ui/testingDom'
import { PartCard } from './PartCard'
import { file, note, workspace } from '../testing'

const part = (fields: Partial<Passage> = {}): Passage => ({
  id: 1,
  from: 0,
  to: 5,
  quote: 'hello',
  ...fields,
})

/** What the card says about where a part of the chat of `page` is from. */
async function from(fields: Partial<Passage>, open = 'page') {
  const page = note('hello world')
  const budget = note('hello', { id: 'budget', path: 'Work/Budget.md' })
  const paper = file('assets/Paper.pdf', { id: 'paper', kind: 'asset' })
  const sheets = file('assets/Trips.xlsx', { id: 'sheets', kind: 'asset' })
  const { options } = workspace(page, [page, budget, paper, sheets])
  const doc = open === 'budget' ? budget : page
  const { host } = await render(
    <PartCard {...{ part: part(fields), vault: options.vault }} chat="page" open={doc} />,
  )
  return host.querySelector('small')!.textContent
}

it('names the note of a part, unless that one is open', async () => {
  expect(await from({})).toBe('This note')
  expect(await from({}, 'budget')).toBe('Page')
  expect(await from({ note: 'budget' })).toBe('Budget')
  expect(await from({ note: 'budget' }, 'budget')).toBe('This note')
  expect(await from({ note: 'gone' })).toBe('A note that is gone')
})

it('names the file of a part, with its page', async () => {
  expect(await from({ file: 'paper', page: 3 })).toBe('Paper.pdf, page 3')
  expect(await from({ file: 'gone' })).toBe('A file that is gone')
})

it('names the place in an Office file as its program does', async () => {
  const place = 'sheet Trips, cell B7'
  expect(await from({ file: 'sheets', page: 1, place })).toBe('Trips.xlsx, sheet Trips, cell B7')
})
