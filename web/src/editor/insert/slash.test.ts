import { CompletionContext, type Completion } from '@codemirror/autocomplete'
import { history, undo } from '@codemirror/commands'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { Decoration, type EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import type { Entry } from '../../api'
import { formatting } from '../text/presentation'
import { markdownSupport } from '../../markdown/grammar'
import { insertBlock } from './insert'
import { rank, slashCommands } from './slash'

const live = formatting.of({
  hidden: Decoration.none,
  links: [],
  focused: true,
  open: () => {},
})

function state(text: string, formatted = true) {
  return EditorState.create({
    doc: text.replace('|', ''),
    selection: { anchor: text.indexOf('|') },
    extensions: [markdownSupport, history(), formatted ? live : []],
  })
}

function commands(text: string, formatted = true) {
  const current = state(text, formatted)
  const source = slashCommands(() => {})
  return source(new CompletionContext(current, current.selection.main.head, false))
}

// Picks a command by name.
function choose(text: string, label: string, insert: Parameters<typeof slashCommands>[0]) {
  let current = state(text)
  const result = slashCommands(insert)(new CompletionContext(current, current.selection.main.head, false))!
  const option = result.options.find((option) => option.label === label)!
  const view = {
    get state() {
      return current
    },
    dispatch(spec: TransactionSpec) {
      current = current.update(spec).state
    },
    focus() {},
  } as unknown as EditorView
  ;(option.apply as (view: EditorView, completion: Completion, from: number, to: number) => void)(
    view,
    option,
    result.from,
    result.to ?? current.selection.main.head,
  )
  return current
}

// The document with the caret as "|".
function shown({ doc, selection }: EditorState) {
  const { head } = selection.main
  return doc.sliceString(0, head) + '|' + doc.sliceString(head)
}

const pick = (text: string, label: string, insert: Parameters<typeof slashCommands>[0] = () => {}) =>
  shown(choose(text, label, insert))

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
    expect(commands('- [ ] Text ![a](a.png)/|')?.options.length).toBeGreaterThan(10)
    expect(commands('Text ![[a.png]]/he|')?.options[0].label).toBe('Heading 1')
    expect(commands('Text [a](a.png)/|')).toBeNull()
    expect(commands('/ x|')).toBeNull()
    expect(commands('/zzzz|')).toBeNull()
    expect(commands('`a /|`')).toBeNull()
    expect(commands('/|', false)).toBeNull()
  })

  it('offers to generate an image only with a model for it', () => {
    const labels = (text: string, model: boolean) => {
      const current = state(text)
      const source = slashCommands(
        () => {},
        (action) => action !== 'generate' || model,
      )
      return source(new CompletionContext(current, current.selection.main.head, false))?.options.map(
        (o) => o.label,
      )
    }
    expect(labels('/gen|', true)?.[0]).toBe('Generate image')
    expect(labels('/gen|', false)).not.toContain('Generate image')
    expect(labels('/youtube|', false)).toEqual(['Image or video from link'])
    const both = ['Image or video', 'Image or video from link']
    expect(labels('/image|', true)?.slice(0, 3)).toEqual([...both, 'Generate image'])
    expect(labels('/image|', false)).toEqual(both)
    expect(labels('/video|', true)).toEqual(both)
  })

  it('turns the line into the chosen block and removes the query', () => {
    expect(pick('/h2|', 'Heading 2')).toBe('## |')
    expect(pick('Intro /quo|', 'Quote')).toBe('> Intro |')
    expect(pick('- item /check|', 'Checklist')).toBe('- [ ] item |')
    expect(pick('# Title /h1|', 'Heading 1')).toBe('# Title |')
    expect(pick('## Old /text|', 'Text')).toBe('Old |')
  })

  it('puts a block in place of a bare marker, as one step to undo', () => {
    for (const text of ['- a\n- |\n- b', '> > |', 'Some| text']) {
      let chosen = choose(text.replace('|', ' /div|'), 'Divider', (view) => insertBlock(view, 'divider'))
      expect(chosen.sliceDoc()).toMatch(/^(?:- a\n\n---\n\n\n- b|---\n\n|Some {2}text\n\n---\n\n)$/)
      undo({ state: chosen, dispatch: (tr) => (chosen = tr.state) })
      expect(shown(chosen)).toBe(text.replace('|', ' |'))
    }
  })
  it('keeps the place of a file, a recording or a picture that is still to come', () => {
    expect(pick('- a\n- /attach|', 'Attach files…')).toBe('- a\n|')
    expect(pick('> [!TIP]\n> a\n> /attach|\n> b', 'Attach files…')).toBe('> [!TIP]\n> a\n> |\n> b')
    expect(pick('> [!TIP]\n> a\n> /link|\n> b', 'Image or video from link')).toBe('> [!TIP]\n> a\n> |\n> b')
    expect(pick('> /link|', 'Image or video from link')).toBe('> |')
  })

  it('puts inline equations and code into the line', () => {
    const inserted: string[] = []
    const insert = (_: EditorView, kind: string) => void inserted.push(kind)
    expect(pick('- /equ|', 'Equation', insert)).toBe('- |')
    expect(pick('So /code|', 'Inline code', insert)).toBe('So |')
    pick('- /equ|', 'Equation block', insert)
    expect(inserted).toEqual(['equation', 'inlineCode', 'math'])
    const found = commands('/equation|')!.options.map((option) => option.label)
    expect(found.slice(0, 2)).toEqual(['Equation', 'Equation block'])
  })

  it('lists one callout, and each type of it in a search', () => {
    const labels = (text: string) => commands(text)!.options.map(({ label }) => label)
    expect(labels('/|').filter((label) => /Callout|Note|Error/.test(label))).toEqual(['Callout'])
    expect(labels('/callout|')).toEqual(['Note', 'Tip', 'Important', 'Warning', 'Error'])
    expect(commands('/note|')!.options[0]).toMatchObject({ label: 'Note', detail: 'Callout' })
    expect(labels('/caution|')).toEqual(['Error'])
    expect(labels('/footnote|')[0]).toBe('Footnote')
  })
  it('changes the type of a callout from its title', () => {
    const labels = commands('> [!NOTE] Title /|')!.options.map(({ label }) => label)
    expect(labels).toEqual([
      'Note',
      'Tip',
      'Important',
      'Warning',
      'Error',
      'Footnote',
      'Inline code',
      'Equation',
    ])
    expect(pick('> [!NOTE] Title /err|\n> text', 'Error')).toBe('> [!ERROR] Title|\n> text')
    expect(pick('> [!NOTE] /err| Title', 'Error')).toBe('> [!ERROR] | Title')
    expect(pick('> [!Tip] /tip|', 'Tip')).toBe('> [!Tip] |')
    // In the text they add a callout.
    expect(commands('> [!NOTE]\n> /head|')!.options[0].label).toBe('Heading 1')
  })
  it('lists templates after the blocks, and finds them by name or as a template', () => {
    const list = () =>
      ['Trip plan', 'Meeting notes'].map(
        (name) => ({ id: name, path: `Templates/${name}.md`, kind: 'note' }) as Entry,
      )
    const labels = (text: string) => {
      const current = state(text)
      const source = slashCommands(
        () => {},
        () => true,
        { list, insert: async () => {}, preview: () => () => null },
      )
      return source(new CompletionContext(current, current.selection.main.head, false))?.options.map(
        (o) => o.label,
      )
    }
    expect(labels('/|')?.slice(-3)).toEqual(['Attach files…', 'Trip plan', 'Meeting notes'])
    expect(labels('/template|')).toEqual(['Trip plan', 'Meeting notes'])
    expect(labels('/meet|')?.[0]).toBe('Meeting notes')
  })
})
