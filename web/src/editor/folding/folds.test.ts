import { undo } from '@codemirror/commands'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, Transaction } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { collapsed, foldChanges, followFolds, longCodeAt, sectionTags, setOpen, shownSections } from './folds'
import { formatSelection } from '../typing/format'
import { BufferText, Snapshots, changesBetween } from '../text/buffer'
import { formatting } from '../text/presentation'
import { apply, backspace, del, editorState, show, type } from '../testing/testState'

const editor = (text: string, open: string[] = [], source = false) =>
  open.reduce((next, title) => set(next, title, true), editorState(text, { source }))
function set(state: EditorState, title: string, open: boolean) {
  const line = state.doc.lineAt(state.doc.toString().indexOf(title)).from
  return state.update({ effects: setOpen.of({ line, open }), userEvent: 'select' }).state
}
const hidden = (state: EditorState) => collapsed(state).map(({ from, to }) => state.sliceDoc(from, to))
const enter = (state: EditorState) => type(state, '\n', 'input')
const cut = (state: EditorState) => type(state, '', 'delete.selection')
const move = (state: EditorState, to: number, userEvent = 'select') =>
  apply(state, { selection: { anchor: to }, userEvent })

const block = (title: string, body: string) => `<details><summary>${title}</summary>\n\n${body}\n\n</details>`

/** What an open note keeps: the sections that a change turned, or turned back with a "-". */
const kept = (before: EditorState, after: EditorState, known: string[] = []) =>
  foldChanges(before, after, () => new Set(known)).map(({ section, turned }) => (turned ? '' : '-') + section)
const follow = (state: EditorState, turned: string[], writing = false) =>
  apply(state, followFolds(state, new Set(turned), writing) ?? {})

describe('what is remembered', () => {
  const two = '# One\n\na\n\n# Two\n\nb‸'
  const [one] = kept(editor(two), set(editor(two), '# One', false))

  it('is what the user opened or closed', () => {
    const before = editor(two)
    const after = set(before, '# One', false)
    expect(kept(before, after)).toEqual([one])
    expect(kept(after, set(after, '# One', true))).toEqual(['-' + one])
    expect(kept(before, apply(before, { selection: { anchor: 0 } }))).toEqual([])
  })

  it('includes what changed in a long note before all of it was read', () => {
    const long = `# One\n\na\n\n# Two\n\n\`\`\`\n${`${'x'.repeat(5000)}\n`.repeat(210)}\`\`\`\n\nb‸`
    const before = editor(long)
    const closed = set(before, '# One', false)
    expect(kept(before, closed)).toEqual([])
    ensureSyntaxTree(closed, closed.doc.length, 1e9)
    const read = apply(closed, {})
    expect(kept(closed, read)).toEqual([one])
    // It says nothing about a section that this text doesn't have.
    expect(kept(closed, read, [one, 'elsewhere'])).toEqual([])
  })

  it('goes along when a heading gets another name, and ends with the heading', () => {
    const state = set(editor('# One‸\n\na'), '# One', false)
    const named = type(state, 's')
    expect(hidden(named)).toHaveLength(1)
    const [name, before] = kept(state, named)
    expect(before).toBe('-' + one)
    const gone = apply(named, { changes: { from: 0, to: 7 }, userEvent: 'delete.selection' })
    expect(kept(named, gone)).toEqual(['-' + name])
  })

  it('stays while the text above turns the headings into something else for a moment', () => {
    const start = set(set(editor('‸\n\n# One\n\na\n\nTwo\n===\n\nb'), '# One', false), 'Two', false)
    const formula = type(start, '$$')
    expect(shownSections(formula)).toEqual([])
    expect(kept(start, formula)).toEqual([])
    const back = apply(formula, { changes: { from: 0, to: 2 } })
    expect(hidden(back)).toHaveLength(2)
    expect(kept(formula, back)).toEqual([])
  })
})

describe('what is collapsed elsewhere', () => {
  const note = '# One\n\na\n\n## Two\n\nb\n\n# Three\n\nc'
  const [one, two] = ['# One', '## Two'].map(
    (title) => kept(editor(note), set(editor(note), title, false))[0],
  )
  const at = (text: string) => editor(note.replace(text, '‸' + text))

  it('shows in the open note, and is not news', () => {
    const start = at('c')
    const state = follow(start, [one, 'unknown'])
    expect(hidden(state)).toEqual(['\na\n\n## Two\n\nb\n'])
    expect(kept(start, state, [one])).toEqual([one])
    expect(followFolds(state, new Set([one]), false)).toBeUndefined()
    expect(hidden(follow(state, [two]))).toEqual(['\nb\n'])
    expect(hidden(follow(state, []))).toEqual([])
  })

  it('moves the caret out of the way, but not while the owner writes there', () => {
    expect(show(follow(at('b'), [one, two]))).toContain('# One‸')
    expect(hidden(follow(at('b'), [one, two], true))).toEqual([])
    expect(hidden(follow(at('a'), [one, two], true))).toEqual(['\nb\n'])
  })

  it('opens a collapsible block and long code', () => {
    const state = editor(`${block('A', 'text')}\n\n\`\`\`\n${'x\n'.repeat(30)}\`\`\`\n\nend‸`)
    const opened = set(set(state, '<details>', true), '```', true)
    const keys = kept(state, opened)
    expect(keys).toHaveLength(2)
    expect(hidden(follow(state, keys))).toEqual([])
    expect(hidden(follow(opened, []))).toEqual(hidden(state))
  })
})

describe('headings', () => {
  const note = '# One\n\na\n\n## Two\n\nb\n\n### Three\n\nc\n\n## Four\n\nd\n\n# Five‸'

  it('hide everything up to the next heading of their level', () => {
    const state = editor(note)
    expect(hidden(state)).toEqual([])
    expect(hidden(set(state, '## Two', false))).toEqual(['\nb\n\n### Three\n\nc\n'])
    expect(hidden(set(state, '# One', false))).toEqual([
      '\na\n\n## Two\n\nb\n\n### Three\n\nc\n\n## Four\n\nd\n',
    ])
  })

  it('keep the state of the headings inside them', () => {
    let state = set(set(editor(note), '### Three', false), '## Two', false)
    expect(hidden(state)).toHaveLength(1)
    state = set(state, '## Two', true)
    expect(hidden(state)).toEqual(['\nc\n'])
  })

  it('have nothing to collapse without text below them', () => {
    const state = editor('# One\n\n## Two\n\n## Three\n\ntext\n\n#\n\n```\n# code\n```‸')
    expect(shownSections(state).map(({ section }) => state.sliceDoc(section.line, section.head))).toEqual([
      '# One',
      '## Three',
    ])
  })

  it('stay collapsed while the note changes around them', () => {
    let state = set(editor(note), '## Two', false)
    state = apply(state, { changes: { from: 0, insert: 'New\n\n' }, userEvent: 'input.paste' })
    state = apply(state, { changes: { from: state.doc.length, insert: '!' }, userEvent: 'input.type' })
    expect(hidden(state)).toEqual(['\nb\n\n### Three\n\nc\n'])
  })

  it('open for a caret that is put into them, but not for one passing by', () => {
    const state = set(editor(note), '## Two', false)
    const end = note.indexOf('## Two') + 6
    const passed = move(move(state, end), end + 1)
    expect(show(passed)).toContain('c\n\n## ‸Four')
    expect(show(move(passed, passed.selection.main.head - 4))).toContain('## Two‸')
    expect(hidden(passed)).toHaveLength(1)
    expect(hidden(move(state, note.indexOf('\nc'), 'select.search'))).toEqual([])
  })

  it('open when Enter adds a line below them', () => {
    const state = enter(set(editor('# One‸\n\ntext'), '# One', false))
    expect(show(state)).toBe('# One\n‸\n\ntext')
    expect(hidden(state)).toEqual([])
  })

  it('open for changes by the assistant, not for those from another device', () => {
    const state = set(editor(note), '## Two', false)
    const changes = { from: note.indexOf('\nc') + 1, insert: 'x' }
    expect(hidden(apply(state, { changes, userEvent: 'input.ai' }))).toEqual([])
    expect(hidden(apply(state, { changes, annotations: Transaction.remote.of(true) }))).toHaveLength(1)
  })

  it('stay collapsed next to assistant edits that insert or delete sections between them', () => {
    const text = '# One\n\na\n\n# Two\n\nb\n\n# Three\n\nc'
    const folded = (source: string, titles: string[]) =>
      titles.reduce((state, title) => set(state, title, false), editor(source))
    const ai = (state: EditorState, quote: string, replacement: string, from?: number) => {
      const doc = state.doc.toString()
      const at = from ?? doc.indexOf(quote)
      const prepared = new Snapshots().prepare(
        doc,
        [{ from: at, to: at + quote.length, quote, replacement }],
        new BufferText(doc),
      )!
      return apply(state, { changes: prepared.edits, userEvent: 'input.ai' })
    }
    const base = folded('‸' + text, ['# One', '# Two', '# Three'])

    // Context-padded patch_note targeting the next heading, the previous body, or both.
    for (const [quote, replacement] of [
      ['# Two', '# Mid\n\nm\n\n# Two'],
      ['a\n\n# Two', 'a\n\n# Mid\n\nm\n\n# Two'],
      ['a', 'a\n\n# Mid\n\nm'],
    ]) {
      expect(hidden(ai(base, quote, replacement))).toEqual(['\na\n', '\nb\n', '\nc'])
    }

    // Pure insertion after the previous section's last line (patch_note with after).
    expect(hidden(ai(base, '', '\n# Mid\n\nm\n', text.indexOf('\n# Two')))).toEqual(['\na\n', '\nb\n', '\nc'])

    // write_note Difference that splits inside the "# " heading prefix.
    expect(hidden(ai(base, '', 'Mid\n\nm\n\n# ', text.indexOf('# Two') + 2))).toEqual([
      '\na\n',
      '\nb\n',
      '\nc',
    ])

    // Deleting a middle section via a Difference split inside "# " leaves both neighbors collapsed.
    expect(hidden(ai(base, 'Two\n\nb\n\n# ', '', text.indexOf('# Two') + 2))).toEqual(['\na\n', '\nc'])

    // Editing a section's body using the next heading as context opens only the edited section.
    expect(hidden(ai(base, 'a\n\n# Two', 'a\na2\n\n# Two'))).toEqual(['\nb\n', '\nc'])

    // A whole-note write_note editing sections above and below leaves a middle folded heading closed.
    expect(hidden(ai(base, 'a\n\n# Two\n\nb\n\n# Three\n\nc', 'a1\n\n# Two\n\nb\n\n# Three\n\nc1'))).toEqual([
      '\nb\n',
    ])

    // Inserting a blank line + heading where there was no blank line keeps both neighbors collapsed,
    // even when the caret sits at the start of the following heading.
    const tight = folded('# One\n\na\n‸# Two\n\nb', ['# One', '# Two'])
    expect(hidden(ai(tight, '# Two', '\n# Mid\n\nm\n\n# Two'))).toEqual(['\na\n', '\nb'])

    // Appending a new section at the end of the note leaves the last collapsed heading closed.
    const end = folded('‸# One\n\na', ['# One'])
    expect(hidden(ai(end, '', '\n\n# Two\n\nb', end.doc.length))).toEqual(['\na\n'])

    // Splitting a collapsed heading's body in the middle opens it so the moved text isn't hidden.
    const split = folded('‸# One\n\na\nb', ['# One'])
    expect(hidden(ai(split, 'a\nb', 'a\n\n# Two\n\nb'))).toEqual([])

    // Remote sync inserting a heading between collapsed headings keeps both collapsed.
    const remote = apply(base, {
      changes: changesBetween(text, text.replace('# Two', '# Mid\n\nm\n\n# Two')),
      annotations: Transaction.remote.of(true),
    })
    expect(hidden(remote)).toEqual(['\na\n', '\nb\n', '\nc'])
  })

  it('show their text again once they are gone', () => {
    const state = set(editor('‸## One\n‸text\n\n## Two\n\nmore'), '## One', false)
    expect(hidden(cut(state))).toEqual([])
  })

  it('are never collapsed in Source', () => {
    expect(shownSections(editor(note, [], true))).toEqual([])
  })
})

describe('collapsible blocks', () => {
  it('start collapsed, unless the Markdown says otherwise', () => {
    expect(hidden(editor(`${block('A', 'text')}\n‸`))).toEqual(['\ntext\n\n</details>'])
    expect(hidden(editor(`${block('A', 'text').replace('<details>', '<details open>')}\n‸`))).toEqual([])
  })

  it('format their text once they open', () => {
    const drawn = (state: EditorState) => {
      let found = 0
      state.facet(formatting)!.hidden.between(0, state.doc.length, (from, to) => {
        if (state.sliceDoc(from, to) === '**') found++
      })
      return found
    }
    const state = editor(`${block('A', '**text**')}\n‸`)
    expect(drawn(state)).toBe(0)
    expect(drawn(set(state, '<details>', true))).toBe(2)
  })

  it('read the usual ways to write them', () => {
    const titles = (text: string) => {
      const state = editor(text + '\n‸')
      return shownSections(state).map(({ section }) => state.sliceDoc(section.details!.title, section.head))
    }
    expect(titles('<details>\n<summary>A</summary>\n\ntext\n</details>')).toEqual(['A'])
    expect(titles('<details>\n  <summary><b>A</b></summary>\n\ntext\n\n</details>')).toEqual(['A'])
    expect(titles(`${block('A', 'x')}\n${block('B', 'y')}`)).toEqual(['A', 'B'])
    expect(titles(block('A', block('B', 'x')))).toEqual(['A'])
  })

  it('leave other HTML alone', () => {
    for (const text of [
      '<details><summary>A</summary>\ntext\n</details>',
      '<details><summary>A</summary>\n\ntext',
      '<div>\n\ntext\n\n</div>',
      '```\n<details><summary>A</summary>\n\n</details>\n```',
    ]) {
      const state = editor(text + '\n\n‸')
      expect(shownSections(state)).toEqual([])
      expect(sectionTags(state).size).toBe(0)
    }
  })

  it('end the sections of the headings inside them', () => {
    const state = editor(`# One\n\n${block('A', '# In\n\ntext')}\n\nafter\n\n# Two‸`, ['<details>'])
    expect(hidden(set(state, '# In', false))).toEqual(['\ntext'])
    expect(hidden(set(state, '# One', false))).toEqual([`\n${block('A', '# In\n\ntext')}\n\nafter\n`])
  })

  it('go on from the title to the text with Enter', () => {
    const state = enter(editor(block('Ti‸tle', '')))
    expect(show(state)).toBe(block('Ti', '‸tle'))
    expect(hidden(state)).toEqual([])
    expect(show(enter(editor(block('Title‸', 'text'))))).toBe(block('Title', '‸\ntext'))
  })

  it('make room above them with Enter at the start of the title', () => {
    expect(show(enter(editor(block('‸Title', 'text'))))).toBe('\n' + block('‸Title', 'text'))
    expect(show(enter(editor('‸' + block('Title', 'text'))))).toBe('\n' + block('‸Title', 'text'))
    expect(show(type(editor('‸' + block('Title', 'text')), 'a'))).toBe(block('a‸Title', 'text'))
  })

  it('keep a title on one line of plain text', () => {
    expect(show(type(editor(block('a‸', 'x')), '<'))).toBe(block('a&lt;‸', 'x'))
    expect(show(type(editor(block('a‸', 'x')), 'b\nc', 'input.paste'))).toBe(block('ab c‸', 'x'))
    expect(show(type(editor(block('a‸', 'x')), '*'))).toBe(block('a*‸', 'x'))
    const bold = editor(block('‸a‸', 'x'))
    expect(apply(bold, formatSelection(bold, 'bold')).doc.eq(bold.doc)).toBe(true)
    expect(apply(bold, formatSelection(bold, 'h1')).doc.eq(bold.doc)).toBe(true)
  })

  it('turn into plain text with Backspace at the start of the title', () => {
    const state = editor(`up\n\n${block('‸A', 'text')}\n\ndown`)
    const plain = backspace(state)
    expect(show(plain)).toBe('up\n\n‸A\n\ntext\n\ndown')
    undo({ state: plain, dispatch: (tr) => expect(tr.state.doc.eq(state.doc)).toBe(true) })
    expect(show(backspace(editor(`up\n\n${block('‸', '')}\n\ndown`)))).toBe('up\n\n‸\n\ndown')
  })

  it('keep their tags when text next to them is deleted', () => {
    const note = `up\n\n${block('A', 'text')}\n\ndown`
    const at = (before: string, open = true) =>
      editor(note.replace(before, before + '‸'), open ? ['<details>'] : [])
    expect(show(backspace(at('</summary>\n\n')))).toBe(note.replace('A', 'A‸'))
    expect(show(del(at('>A')))).toBe(note.replace('A', 'A‸'))
    expect(show(del(at('text')))).toBe(note.replace('text', 'text‸'))
    expect(show(backspace(at('</details>\n')))).toBe(note.replace('text', 'text‸'))
    expect(show(backspace(at('</details>\n', false)))).toBe(note.replace('A', 'A‸'))
  })

  it('lose all of their tags when a deletion takes some of them', () => {
    expect(show(cut(editor(`u‸p\n\n${block('Ti‸tle', 'text')}\n\ndown`)))).toBe('u‸tle\n\ntext\n\ndown')
    expect(show(cut(editor(`${block('A', 'te‸xt')}\n\ndo‸wn`, ['<details>'])))).toBe('A\n\nte‸wn')
    expect(show(cut(editor(`up\n‸\n${block('A', 'text')}\n‸\ndown`)))).toBe('up\n‸\ndown')
  })

  it('stay whole when a selection only reaches their edge', () => {
    const text = block('A', 'text')
    expect(show(cut(editor(`‸up\n\n<details><summary>‸${text.slice(18)}`)))).toBe(`‸${text}`)
    expect(show(cut(editor(`u‸p\n‸${text}`)))).toBe(`u‸\n${text}`)
    expect(show(type(editor(`u‸p\n‸${text}`), 'x'))).toBe(`ux‸\n${text}`)
    const note = `${text}\n\ndown`
    const broken = cut(editor(note.replace('A</', 'A‸</').replace('\n\ndown', '\n‸\ndown')))
    expect(broken.doc.toString()).toBe(note)
    // The caret can't end up in the closing tag either.
    const state = editor(note.replace('down', '‸down'), ['<details>'])
    expect(show(backspace(state))).toBe(note.replace('text', 'text‸'))
  })

  it('let the caret pass over their hidden tags', () => {
    const note = `up\n\n${block('A', 'text')}\n\ndown`
    const title = note.indexOf('A</'),
      body = note.indexOf('text'),
      below = note.indexOf('\n\ndown') + 1
    const step = (from: number, to: number, open: boolean) => {
      const state = editor(note + '‸', open ? ['<details>'] : [])
      return move(move(state, from), to).selection.main.head
    }
    expect(step(title + 1, title + 2, true)).toBe(body)
    expect(step(body, body - 1, true)).toBe(title + 1)
    expect(step(body + 4, body + 5, true)).toBe(below)
    // End stays on the title.
    expect(step(title, title + 11, true)).toBe(title + 1)
    expect(step(title + 1, title + 2, false)).toBe(below)
    expect(step(below, below - 1, false)).toBe(title + 1)
  })

  it('pass the caret from code at their end', () => {
    const note = block('A', '```\ncode\n```')
    const end = note.indexOf('code') + 4
    const step = (text: string) => move(move(editor(text, ['<details>']), end), end + 1).selection.main.head
    expect(step(`${note}\n‸`)).toBe(note.length + 1)
    expect(step(`${note}‸`)).toBe(end)
  })

  it('keeps text below a block out of it when a selection goes', () => {
    const one = block('One', 'text')
    expect(show(cut(editor(`${one}\n‸\nab‸cd`)))).toBe(`${one}\n\n‸cd`)
    expect(show(type(editor(`${one}\n‸\nab‸cd`), 'x'))).toBe(`${one}\n\nx‸cd`)
  })

  it('stay collapsed when the assistant inserts items or another block between them', () => {
    const note = `${block('One', 'a')}\n\n${block('Two', 'b')}\n`
    const state = editor(note + '‸')
    const ai = (quote: string, replacement: string) => {
      const from = note.indexOf(quote)
      const prepared = new Snapshots().prepare(
        note,
        [{ from, to: from + quote.length, quote, replacement }],
        new BufferText(note),
      )!
      return apply(state, { changes: prepared.edits, userEvent: 'input.ai' })
    }
    expect(hidden(ai('</details>\n\n<details>', '</details>\n\n- item\n\n<details>'))).toEqual(hidden(state))
    expect(hidden(ai('<details><summary>Two', `${block('Mid', 'm')}\n\n<details><summary>Two`))).toHaveLength(
      3,
    )
  })
})

describe('long code', () => {
  const lines = (count: number, from = 1) =>
    Array.from({ length: count }, (_, i) => `line ${i + from};`).join('\n')
  const code = (count: number) => `\`\`\`js\n${lines(count)}\n\`\`\``
  const at = (state: EditorState, text: string) => state.doc.toString().indexOf(text)
  const sizes = (state: EditorState) =>
    shownSections(state).flatMap(({ section, open }) => (section.code ? [open ? 'open' : section.code] : []))

  it('shows its first lines', () => {
    const state = editor(`a\n\n${code(78)}\n\nb‸`)
    expect(hidden(state)).toEqual([lines(63, 16)])
    expect(sizes(state)).toEqual([78])
    expect(longCodeAt(state, at(state, '```'))?.section.code).toBe(78)
  })

  it('is longer than twenty lines, and has an end', () => {
    expect(sizes(editor(code(20) + '\n‸'))).toEqual([])
    expect(sizes(editor(code(21) + '\n‸'))).toEqual([21])
    expect(sizes(editor(`‸\n\`\`\`\n${lines(30)}`))).toEqual([])
  })

  it('can be in lists, quotes and collapsible blocks', () => {
    const inside = (mark: string) => code(30).replaceAll('\n', '\n' + mark)
    const note = `- a\n\n  - ${inside('    ')}\n\n> [!tip] b\n> ${inside('> ')}\n\n${block('c', code(30))}\n‸`
    expect(sizes(editor(note))).toEqual([30, 30])
    expect(sizes(editor(note, ['<details>']))).toEqual([30, 30, 30])
  })

  it('leaves alone what is drawn in place of its code', () => {
    const drawn = (kind: string) => code(30).replace('js', kind)
    const note = ['mermaid', 'html-embed', 'folio-chart', 'folio-view'].map(drawn).join('\n\n')
    expect(sizes(editor(`${note}\n\n${drawn('html')}\n‸`))).toEqual([30])
  })

  it('is all there in Source', () => {
    expect(hidden(editor(code(30) + '\n‸', [], true))).toEqual([])
  })

  it('opens for a caret that goes on to its hidden lines, and for what selects them', () => {
    const state = editor(`${code(30)}\n\nb‸`)
    const end = at(state, 'line 15;') + 8
    const last = move(state, end)
    expect(sizes(last)).toEqual([30])
    const next = move(last, end + 1)
    expect(sizes(next)).toEqual(['open'])
    expect(show(next)).toContain('line 15;\n‸line 16;')
    expect(sizes(move(state, at(state, 'line 25;'), 'select.search'))).toEqual(['open'])
    expect(sizes(apply(state, { selection: { anchor: at(state, 'line 25;') } }))).toEqual(['open'])
  })

  it('stays short for a click, and for a selection that goes across it', () => {
    const state = editor(`a\n\n${code(30)}\n\nb‸`)
    const click = move(state, at(state, 'line 30;') + 9, 'select.pointer')
    expect(show(click)).toContain('line 15;‸\n')
    expect(sizes(click)).toEqual([30])
    const all = apply(state, { selection: { anchor: 0, head: state.doc.length }, userEvent: 'select' })
    expect(sizes(all)).toEqual([30])
  })

  it('opens for an edit in its hidden lines, but not for one from another device', () => {
    const state = editor(`${code(30)}\n\nb‸`)
    const changes = { from: at(state, 'line 25;'), insert: 'x' }
    expect(sizes(apply(state, { changes, userEvent: 'input.ai' }))).toEqual(['open'])
    expect(sizes(apply(state, { changes, annotations: Transaction.remote.of(true) }))).toEqual([30])
    expect(sizes(enter(move(state, at(state, 'line 15;') + 8)))).toEqual(['open'])
  })

  it('stays open while it is written, and when the caret leaves', () => {
    let state = editor(`a\n\n\`\`\`js\n${lines(19)}‸\n\`\`\``)
    for (let i = 0; i < 3; i++) state = type(enter(state), 'x')
    expect(sizes(state)).toEqual(['open'])
    expect(sizes(move(state, 0))).toEqual(['open'])
  })

  it('starts short when it is pasted as a whole', () => {
    expect(sizes(type(editor('a\n\n‸'), code(30) + '\n', 'input.paste'))).toEqual([30])
    // Only the lines are new, and the caret is in them.
    expect(sizes(type(editor('```\na\n‸\n```'), lines(30), 'input.paste'))).toEqual(['open'])
  })

  it('stays short while a fence is written above it', () => {
    let state = editor(`‸\n\n${code(30)}\n\n${code(40)}\n`)
    state = type(state, '```')
    expect(sizes(state)).not.toContain('open')
    state = type(enter(state), '```')
    expect(sizes(state)).toEqual([30, 40])
  })

  it('goes with its heading, and comes back as it was', () => {
    let state = editor(`# One\n\n${code(30)}\n\n# Two‸`)
    const line = at(state, '```')
    state = set(state, '# One', false)
    expect(hidden(state)).toEqual([`\n${code(30)}\n`])
    state = set(state, '# One', true)
    expect(sizes(state)).toEqual([30])
    state = apply(state, { effects: setOpen.of({ line, open: true }) })
    expect(sizes(set(set(state, '# One', false), '# One', true))).toEqual(['open'])
  })

  it('is remembered only while it is open', () => {
    const state = editor(`${code(30)}\n\n${code(40)}\n‸`)
    const opened = set(state, '```js', true)
    expect(sizes(opened)).toEqual(['open', 40])
    const keys = kept(state, opened)
    expect(keys).toHaveLength(1)
    expect(kept(opened, set(opened, '```js', false))).toEqual(['-' + keys[0]])
    // Nothing about it is stored just because the note was opened.
    expect(kept(state, type(state, 'text'))).toEqual([])
  })
})
