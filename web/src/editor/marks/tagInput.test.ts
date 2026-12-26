import { CompletionContext, type Completion, type CompletionResult } from '@codemirror/autocomplete'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { expect, it, vi } from 'vitest'
import type { Tag } from '../../api'
import type { EditorProps } from '../types'
import { markdownSupport } from '../../markdown/grammar'
import { tagSuggestions } from './tagInput'

const known: Tag[] = [
  { name: 'trip', notes: ['a', 'b', 'me'] },
  { name: 'trip/hiking', notes: ['a'] },
  { name: 'old', notes: ['me'] },
]
const tags = vi.fn(async () => ({ tags: known, partial: false }))
const props = () => ({ doc: { id: 'me' }, tags }) as unknown as EditorProps

async function suggest(text: string, source = tagSuggestions(props)) {
  const state = EditorState.create({ doc: text.replace('|', ''), extensions: [markdownSupport] })
  return { state, result: await source(new CompletionContext(state, text.indexOf('|'), false)) }
}
const names = (result: CompletionResult | null) =>
  result?.options.map((option) =>
    [option.displayLabel ?? option.label, option.detail].filter(Boolean).join(': '),
  )

it('suggests the tags of other notes and of this one as it is now', async () => {
  expect(names((await suggest('#food here and #|')).result)).toEqual([
    'food: 1 note',
    'trip: 2 notes',
    'trip/hiking: 1 note',
  ])
  expect(names((await suggest('go #tri|')).result)).toEqual([
    'trip: 2 notes',
    'trip/hiking: 1 note',
    'New tag tri',
  ])
  expect(names((await suggest('go #12|')).result)).toBeUndefined()
})

it('asks once for a word', async () => {
  const source = tagSuggestions(props)
  tags.mockClear()
  for (const text of ['#|', '#t|', '#tr|']) await suggest(text, source)
  expect(tags).toHaveBeenCalledTimes(1)
})

it.each(['`#t|`', 'a#t|', '# |', '[x](a#t|)', '#trip/hiking|', '## t|'])('leaves %j alone', async (text) => {
  expect((await suggest(text)).result).toBeNull()
})

it.each([
  ['#tr|', '#trip |'],
  ['#tr| x', '#trip |x'],
  ['(#tr|)', '(#trip|)'],
  ['\\#tr|', '#trip |'],
])('writes the tag in %j', async (text, expected) => {
  const { state, result } = await suggest(text)
  let next = state
  const view = {
    state,
    dispatch: (spec: TransactionSpec) => (next = state.update(spec).state),
  } as unknown as EditorView
  const option = result!.options[0] as Completion & { apply: (...args: unknown[]) => void }
  option.apply(view, option, result!.from, result!.to)
  const { head } = next.selection.main
  expect(next.sliceDoc(0, head) + '|' + next.sliceDoc(head)).toBe(expected)
})

it('offers no new tag for one that is there in another form of its accents', async () => {
  tags.mockResolvedValueOnce({ tags: [{ name: 'U\u0308bung', notes: ['a', 'b'] }], partial: false })
  expect(names((await suggest('#\u00fcbun|')).result)).toEqual(['U\u0308bung: 2 notes', 'New tag \u00fcbun'])
  tags.mockResolvedValueOnce({ tags: [{ name: 'U\u0308bung', notes: ['a'] }], partial: false })
  expect((await suggest('#\u00fcbung|')).result).toBeNull()
})
