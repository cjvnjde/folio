import { expect, it } from 'vitest'
import type { Patch } from '../../markdown/passages'
import { anchor } from '../../markdown/passages'
import { applyChange, edited } from './changes'
import { note, workspace } from '../testing'

/** What a comment on the words between the brackets is about after an answer wrote `after` over `before`. */
function commented(text: string, before: string, after: string, meanwhile = (text: string) => text) {
  const from = text.indexOf('[')
  const to = text.indexOf(']') - 1
  const base = text.replace(/[[\]]/g, '')
  const at = base.indexOf(before)
  const doc = note(base)
  const quote = base.slice(from, to)
  const thread = {
    ...anchor(doc, { from, to, quote }),
    id: 'talk',
    updatedAt: '',
    status: 'open' as const,
    messages: [],
  }
  const { editor, options, vault } = workspace({ ...doc, threads: [thread] })
  const now = meanwhile(base)
  const moved = now.length - base.length
  vault.doc = { ...vault.doc, text: now, threads: [{ ...thread, from: from + moved, to: to + moved }] }
  editor.apply.mockImplementation((older, patches, _sizes, applied) => {
    const placed = patches.map((patch) =>
      older === now ? patch : { ...patch, from: patch.from + moved, to: patch.to + moved },
    )
    vault.doc = { ...vault.doc, text: edited(now, placed) }
    applied?.(placed)
    return true
  })
  const patch: Patch = { from: at, to: at + before.length, quote: before, replacement: after }
  expect(applyChange(options, doc.id, base, [patch], thread)).toBe(true)
  const [saved] = vault.doc.threads
  return {
    text: vault.doc.text,
    // A comment that is not saved again follows its words like any other.
    about: vault.thread.mock.calls.length ? saved.quote : null,
    fits: !vault.thread.mock.calls.length || vault.doc.text.slice(saved.from, saved.to) === saved.quote,
  }
}

it.each([
  ['in it', 'one [two] three', 'two', '2', '2'],
  ['at its end', 'one [two] three', 'two', 'two and a half', 'two and a half'],
  ['in the sentence around it', 'one [two] three', 'one two three', 'one 2 three', '2'],
  ['over its start', 'one [two] three', 'one two', 'a pair', 'a pair'],
  ['over its end', 'one [two] three', 'two three', 'the rest', 'the rest'],
  ['in an emoji', 'one [😀] three', '😀', '😁', '😁'],
  ['with its words in a longer passage', 'one [two] three', 'one two three', '1, two, 3', null],
  ['before it', 'one [two] three', 'one', '1', null],
  ['after it', 'one [two] three', 'three', '3', null],
  ['and nothing is left of it', 'one [two] three', 'one two three', '\n', null],
])('keeps a comment on its passage when an answer writes %s', (_, text, before, after, about) => {
  expect(commented(text, before, after)).toEqual({
    text: text.replace(/[[\]]/g, '').replace(before, () => after),
    about,
    fits: true,
  })
})

it('finds the passage of a comment after somebody typed above it', () => {
  const typed = (text: string) => `Oh, ${text}`
  expect(commented('one [two] three', 'two', '2', typed)).toEqual({
    text: 'Oh, one 2 three',
    about: '2',
    fits: true,
  })
  expect(commented('one [two] three', 'one two', '1 + 1', typed)).toMatchObject({
    text: 'Oh, 1 + 1 three',
    about: '1 + 1',
  })
})
