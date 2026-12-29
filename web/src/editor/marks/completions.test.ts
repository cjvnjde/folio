// @vitest-environment jsdom
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { beforeEach, expect, it } from 'vitest'
import type { Entry } from '../../api'
import { markdownSupport } from '../../markdown/grammar'
import { keepState } from '../../sync/appState'
import type { EditorProps } from '../types'
import { fileSuggestions } from './completions'

const note = (path: string): Entry => ({ id: path, path, kind: 'note', revision: 1, size: 1, hash: '' })
const entries = [note('Here.md'), note('Trips/Rome.md'), note('Trips/Roman food.md')]

beforeEach(() => localStorage.clear())

it.each(['See @rom', 'See [[rom'])('puts notes that the owner hid after all others: %s', async (text) => {
  keepState('hidden:Trips/Rome.md', true)
  const state = EditorState.create({ doc: text, extensions: [markdownSupport] })
  const suggest = fileSuggestions(() => ({ entries, doc: entries[0] }) as EditorProps)
  const { options } = (await suggest(new CompletionContext(state, text.length, false)))!
  // A section comes after what has none, however well it matches.
  expect(options.map(({ displayLabel, section }) => [displayLabel, !!section])).toEqual([
    ['Rome', true],
    ['Roman food', false],
  ])
})
