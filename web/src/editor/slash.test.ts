import { CompletionContext, type Completion } from '@codemirror/autocomplete'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { Decoration, type EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { formatting } from './format'
import { markdownSupport } from './markdown'
import { rank, slashCommands } from './slash'

const live = formatting.of({ hidden: Decoration.none, links: [], focused: true, open: () => {} })

function state(text: string, formatted = true) {
  return EditorState.create({
    doc: text.replace('|', ''),
    selection: { anchor: text.indexOf('|') },
    extensions: [markdownSupport, formatted ? live : []],
  })
}

function commands(text: string, formatted = true) {
  const current = state(text, formatted)
  const source = slashCommands(() => {})
  return source(new CompletionContext(current, current.selection.main.head, false))
}

// Picks a command by name and returns the document with the caret as "|".
function pick(text: string, label: string) {
  let current = state(text)
  const result = slashCommands(() => {})(new CompletionContext(current, current.selection.main.head, false))!
  const option = result.options.find((option) => option.label === label)!
  const view = {
    get state() {
      return current
    },
    dispatch(spec: TransactionSpec) {
      current = current.update(spec).state
    },
  } as unknown as EditorView
  ;(option.apply as (view: EditorView, completion: Completion, from: number, to: number) => void)(
    view,
    option,
    result.from,
    result.to ?? current.selection.main.head,
  )
  const head = current.selection.main.head
  return current.doc.sliceString(0, head) + '|' + current.doc.sliceString(head)
}

describe('slash commands', () => {
  it('ranks name prefixes above aliases and scattered letters', () => {
    const heading = { label: 'Heading 2', aliases: 'subtitle h2' }
    expect(rank(heading, 'head')).toBeGreaterThan(rank(heading, 'h2'))
    expect(rank(heading, 'h2')).toBeGreaterThan(rank(heading, 'hg2'))
    expect(rank({ label: 'Numbered list', aliases: 'ol' }, 'list')).toBe(4)
    expect(rank({ label: 'Divider' }, 'table')).toBe(0)
  })

  it('opens at the start of a block or after a space, only in formatted Live Preview', () => {
    expect(commands('/|')?.options.length).toBeGreaterThan(10)
    expect(commands('- /|')?.from).toBe(2)
    expect(commands('Some text /he|')?.options[0].label).toBe('Heading 1')
    expect(commands('and/or|')).toBeNull()
    expect(commands('/ x|')).toBeNull()
    expect(commands('/zzzz|')).toBeNull()
    expect(commands('`a /|`')).toBeNull()
    expect(commands('/|', false)).toBeNull()
  })

  it('turns the line into the chosen block and removes the query', () => {
    expect(pick('/h2|', 'Heading 2')).toBe('## |')
    expect(pick('Intro /quo|', 'Quote')).toBe('> Intro |')
    expect(pick('- item /check|', 'Checklist')).toBe('- [ ] item |')
    expect(pick('# Title /h1|', 'Heading 1')).toBe('# Title |')
    expect(pick('## Old /text|', 'Text')).toBe('Old |')
  })
})
