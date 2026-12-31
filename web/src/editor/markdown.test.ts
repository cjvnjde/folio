import { CompletionContext } from '@codemirror/autocomplete'
import type { Entry } from '../api'
import type { EditorProps } from './types'
import { describe, expect, it } from 'vitest'
import { syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { currentBlock, formatSelection } from './typing/format'
import { continueMarkdown } from './typing/enter'
import { dragLink, wikiTarget } from '../vault/links'
import { fileSuggestions, noteMentions } from './marks/completions'
import { markdownSupport } from '../markdown/grammar'
import { placeMedia } from './typing/input'

// These ranges determine which characters may turn into interactive widgets.
function spans(text: string) {
  const links: string[] = [],
    embeds: string[] = [],
    formulas: string[] = []
  markdownSupport.language.parser.parse(text).iterate({
    enter(node) {
      if (node.name === 'Wiki') links.push(text.slice(node.from, node.to))
      if (node.name === 'WikiEmbed') embeds.push(text.slice(node.from, node.to))
      if (node.name === 'InlineMath' || node.name === 'DisplayMath')
        formulas.push(text.slice(node.from, node.to))
    },
  })
  return { links, embeds, formulas }
}

describe('live Markdown', () => {
  it.each([
    ['1. one\n- two\n3. three\n4. four', ['1. one', '- two', '3. three\n4. four']],
    ['- one\n  - two\n2. three', ['- one\n  - two', '- two', '2. three']],
    // In the middle of a paragraph it is a number like any other.
    ['- one\n  1990. two', ['- one\n  1990. two']],
    ['one\n1990. two', []],
  ])('finds the lists of %j', (text, lists) => {
    const found: string[] = []
    markdownSupport.language.parser.parse(text).iterate({
      enter({ name, from, to }) {
        if (name.endsWith('List')) found.push(text.slice(from, to))
      },
    })
    expect(found).toEqual(lists)
  })
  it('keeps YAML, escapes, comments and code examples inert without losing nearby aliases or image sizes', () => {
    const text =
      '---\ntitle: [[private]]\n---\n\n\\[[escape]] `[[sample]]` %% [[comment]] %% [[Guide#Steps|read]]\n\n' +
      '```text\n![[sample.png]]\n```\n\n![[photo.jpg|480]]'
    expect(spans(text)).toEqual({
      links: ['[[Guide#Steps|read]]'],
      embeds: ['![[photo.jpg|480]]'],
      formulas: [],
    })
  })
  it('takes the start of a note for its header only when a line closes it', () => {
    const start = '---\nTasks: call\n\n' + 'Some more **words**.\n'.repeat(20)
    const names = (state: EditorState) => {
      const top = syntaxTree(state).topNode
      return [top.firstChild!.name, top.lastChild!.name]
    }
    const open = EditorState.create({ doc: start + 'End', extensions: markdownSupport })
    expect(names(open)).toEqual(['HorizontalRule', 'Paragraph'])
    const closed = open.update({ changes: { from: start.length, insert: '---\n' } }).state
    expect(names(closed)).toEqual(['Frontmatter', 'Paragraph'])
    const again = closed.update({ changes: { from: start.length, to: start.length + 4 } }).state
    expect(names(again)).toEqual(['HorizontalRule', 'Paragraph'])
  })
  it.each(['"', "'"])(
    'keeps multiline srcdoc isolated across blank lines and ends at the closing tag (%s)',
    (q) => {
      const raw = `<iframe title="a > b"\n srcdoc=${q}<style>p { margin: 0 }</style>\n\n# [[private]]\n![[private.png]]\n</iframe>\n<script>1 > 0</script>${q}></iframe>`
      const text = `[[before]]\n${raw}\n![[after.png]]`
      const tree = markdownSupport.language.parser.parse(text)
      const frame = tree.topNode.getChild('FrameBlock')!
      expect(text.slice(frame.from, frame.to)).toBe(raw)
      expect(spans(text)).toEqual({ links: ['[[before]]'], embeds: ['![[after.png]]'], formulas: [] })
    },
  )
  it('keeps wrapped iframe examples and regular fences inert alongside an actual embed', () => {
    const raw = `<iframe srcdoc='<p>example</p>\n\n[[example]]'></iframe>`
    const text = `\`${raw}\`\n\n\`\`\`html\n${raw}\n\`\`\`\n\n${raw}\n[[after]]`
    const root = markdownSupport.language.parser.parse(text).topNode
    expect(root.getChildren('FrameBlock').map((node) => node.from)).toEqual([text.lastIndexOf(raw)])
    expect(root.firstChild?.name).toBe('FrameCode')
    expect(root.firstChild?.nextSibling?.name).toBe('FencedCode')
    expect(spans(text).links).toEqual(['[[after]]'])
  })
  it('does not activate a multiline code example with backticks on their own lines', () => {
    const text = "`\n<iframe srcdoc='<p>[[not a link]]</p>'></iframe>\n`\n[[after]]"
    const tree = markdownSupport.language.parser.parse(text)
    expect(tree.topNode.firstChild?.name).toBe('FrameCode')
    expect(spans(text).links).toEqual(['[[after]]'])
  })
  it('leaves markdown following an incomplete iframe or a prose example alone', () => {
    const text = `<iframe srcdoc="unfinished\n\n[[after]]\n\nSee \`<iframe srcdoc='hi'></iframe>\` and [[more]].`
    expect(spans(text).links).toEqual(['[[after]]', '[[more]]'])
  })
  it('separates display math from nearby monetary values and inline math', () => {
    const text = 'It costs $5 or $7. Evaluate $x^2$.\n\n$$\n\\frac{1}{2}\n$$\n\nafter'
    expect(spans(text).formulas).toEqual(['$x^2$', '$$\n\\frac{1}{2}\n$$'])
  })
  it.each([
    ['- work\n  - [x] done', '- work\n  - [x] done\n  - [ ] '],
    ['[] first', '[] first\n[] '],
    ['[ ] first\n[x] second', '[ ] first\n[x] second\n[ ] '],
    ['- [] first', '- [] first\n- [] '],
    ['[x] first\n[ ] ', '[x] first\n'],
    ['- [ ] first\n- [ ] ', '- [ ] first\n'],
    ['1. first', '1. first\n2. '],
  ])('continues or exits a list without rewriting its existing markers: %s', (doc, expected) => {
    let state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [markdownSupport],
    })
    continueMarkdown({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.doc.toString()).toBe(expected)
  })

  it.each([
    ['> one\n> ', '> one\n'],
    ['> one\n>', '> one\n'],
    ['> > one\n> > ', '> > one\n> '],
    ['- item\n  > one\n  > ', '- item\n  > one\n  '],
    ['> one', '> one\n> '],
  ])('leaves a quote on an empty quoted line: %s', (doc, expected) => {
    let state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdownSupport] })
    continueMarkdown({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.doc.toString()).toBe(expected)
  })

  it.each([
    ['- one\n![a](a.png)', '- one\n![a](a.png)\n- '],
    ['- one\n  ![a](a.png)', '- one\n  ![a](a.png)\n- '],
    ['- one\n  - two\n    ![a](a.png)', '- one\n  - two\n    ![a](a.png)\n  - '],
    ['- [x] one\n  ![a](a.png)', '- [x] one\n  ![a](a.png)\n- [ ] '],
    ['1. one\n   ![a](a.png)|\n2. two', '1. one\n   ![a](a.png)\n2. \n3. two'],
    ['1. one\n   ![a](a.png)|\n1. two', '1. one\n   ![a](a.png)\n2. \n1. two'],
  ])('starts the next item after the last line of a list item: %s', (input, expected) => {
    const doc = input.replace('|', '')
    const at = input.includes('|') ? input.indexOf('|') : doc.length
    let state = EditorState.create({ doc, selection: { anchor: at }, extensions: [markdownSupport] })
    continueMarkdown({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.doc.toString()).toBe(expected)
  })

  it.each([
    ['- one|', '- one\n  ![p](p.png)'],
    ['- one| two', '- one\n  ![p](p.png)\n  two'],
    ['- |', '- ![p](p.png)'],
    ['text|', 'text\n![p](p.png)'],
    ['> quoted|', '> quoted\n> ![p](p.png)'],
    ['1. one|', '1. one\n   ![p](p.png)'],
    ['- [ ] |', '- [ ] ![p](p.png)'],
    ['> - one|', '> - one\n>   ![p](p.png)'],
    ['> 1. a\n>    b|', '> 1. a\n>    b\n>    ![p](p.png)'],
    ['![a](a.png)|', '![a](a.png) ![p](p.png)'],
    ['![a](a.png) |', '![a](a.png) ![p](p.png)'],
    ['![a](a.png) ![b](b.png)|', '![a](a.png) ![b](b.png) ![p](p.png)'],
    ['- ![a](a.png)|', '- ![a](a.png) ![p](p.png)'],
    ['> ![a](a.png)|', '> ![a](a.png) ![p](p.png)'],
    ['![a](a.png)| ![b](b.png)', '![a](a.png) ![p](p.png) ![b](b.png)'],
    ['|![a](a.png)', '![p](p.png)\n![a](a.png)'],
  ])('puts pasted media on its own line in its block: %s', (input, expected) => {
    const doc = input.replace('|', '')
    const state = EditorState.create({ doc, extensions: [markdownSupport] })
    const at = input.indexOf('|')
    const placed = placeMedia(state, at, at, '![p](p.png)')
    expect(state.update({ changes: placed.changes }).state.doc.toString()).toBe(expected)
  })

  it('keeps non-picture embeds on a new line behind an image', () => {
    const doc = '![a](a.png)'
    const state = EditorState.create({ doc, extensions: [markdownSupport] })
    const placed = placeMedia(state, doc.length, doc.length, '![doc](file.pdf)')
    expect(state.update({ changes: placed.changes }).state.doc.toString()).toBe(
      '![a](a.png)\n![doc](file.pdf)',
    )
  })

  it.each([
    ['# Title', 0, 3, 'h1'],
    ['### Deep', 4, 4, 'h3'],
    ['#### Four', 5, 5, null],
    ['- one\n- two', 2, 9, 'bullet'],
    ['- one\n2. two', 2, 9, null],
    ['  - [x] done', 8, 8, 'task'],
    ['> quoted', 3, 3, 'quote'],
    ['plain', 1, 2, 'text'],
  ])('names the shared text type of %j', (doc, anchor, head, expected) => {
    const state = EditorState.create({ doc, selection: { anchor, head } })
    expect(currentBlock(state)).toBe(expected)
  })

  it('keeps task shorthand in code and bracketed link labels literal', () => {
    const doc = '```\n[] sample\n```\n\n[x](https://example.com)\n\n[] real'
    const tasks: string[] = []
    markdownSupport.language.parser.parse(doc).iterate({
      enter(node) {
        if (node.name === 'TaskShorthand') tasks.push(doc.slice(node.from, node.to))
      },
    })
    expect(tasks).toEqual(['[]'])
  })

  it('toggles underline around a formatted selection without losing inner syntax', () => {
    const initial = EditorState.create({
      doc: '**one** two',
      selection: { anchor: 0, head: 7 },
      extensions: [markdownSupport],
    })
    const underlined = initial.update(formatSelection(initial, 'underline')).state
    expect(underlined.doc.toString()).toBe('<u>**one**</u> two')
    const plain = underlined.update(formatSelection(underlined, 'underline')).state
    expect(plain.doc.toString()).toBe('**one** two')
    expect(plain.sliceDoc(plain.selection.main.from, plain.selection.main.to)).toBe('**one**')
  })

  it('turns indented tasks into numbered lines and skips the next unselected line', () => {
    const doc = '  - [x] one\n  - [ ] two\nnext'
    const state = EditorState.create({ doc, selection: { anchor: 0, head: doc.indexOf('next') } })
    const result = state.update(formatSelection(state, 'number')).state
    expect(result.doc.toString()).toBe('  1. one\n  2. two\nnext')
  })
})

describe('note mentions', () => {
  const here = 'Personal/Inbox.md'
  function complete(text: string) {
    const state = EditorState.create({ doc: text, extensions: [markdownSupport] })
    const note: Entry = {
      id: 'a',
      path: 'Travel/Map [winter] #1 (draft).md',
      revision: 1,
      hash: '',
      kind: 'note',
      size: 1,
    }
    return noteMentions(new CompletionContext(state, text.length, false), here, [
      note,
      { ...note, path: here },
      { ...note, kind: 'folder' },
      { ...note, kind: 'asset' },
      { ...note, deleted: true },
    ])
  }

  it('uses the title and an escaped path in a portable Markdown link', () => {
    const result = complete('See @map')
    expect(result?.from).toBe(4)
    expect(result?.options).toHaveLength(1)
    expect(result?.options[0].apply).toBe(
      '[Map \\[winter\\] #1 (draft)](../Travel/Map%20%5Bwinter%5D%20%231%20%28draft%29.md)',
    )
    expect(complete('@')?.options.length).toBe(1)
  })
  it.each([
    'person@example',
    'https://host/@name',
    '\\@escaped',
    '```text\n@demo',
    '[[Note@name',
    'Hi @name\n',
  ])('leaves %s alone', (text) => {
    expect(complete(text)).toBeNull()
  })
})

describe('wiki links to files', () => {
  const entries = [
    'Launch.md',
    'Trips/Lake.md',
    'Trips/Map #1.md',
    'Trips/assets/lake.png',
    'Work/Launch.md',
    'Work/Lake.md',
    'Work/Sink.md',
    'Work/Sink.md.png',
  ].map((path): Entry => ({
    id: path,
    path,
    revision: 1,
    hash: '',
    kind: path.endsWith('.md') ? 'note' : 'asset',
    size: 1,
  }))
  const entry = (path: string) => entries.find((e) => e.path === path)!

  it.each([
    ['Work/Sink.md', 'Index.md', 'Sink'],
    ['Trips/Map #1.md', 'Index.md', 'Map %231'],
    ['Trips/assets/lake.png', 'Index.md', 'lake.png'],
    // Another note has the same name.
    ['Trips/Lake.md', 'Index.md', 'Trips/Lake'],
    ['Trips/Lake.md', 'Trips/Plan.md', 'Lake'],
    // A note at the vault root wins, even over one in the same folder.
    ['Work/Launch.md', 'Work/Plan.md', 'Work/Launch'],
    ['Launch.md', 'Work/Plan.md', 'Launch'],
  ])('writes %s in %s as %s', (path, source, target) => {
    expect(wikiTarget(entry(path), source, entries)).toBe(target)
  })

  it('embeds dropped pictures and links dropped notes', () => {
    expect(dragLink(entry('Work/Sink.md'), 'Index.md', entries)).toBe('[[Sink]]')
    expect(dragLink(entry('Trips/assets/lake.png'), 'Index.md', entries)).toBe('![[lake.png]]')
    const boat = { ...entry('Trips/assets/lake.png'), id: 'boat', path: 'Trips/assets/boat.mov' }
    expect(dragLink(boat, 'Index.md', [...entries, boat])).toBe('![[boat.mov]]')
  })

  it('suggests names with their folder, notes before files', async () => {
    const suggest = async (text: string) => {
      const state = EditorState.create({ doc: text, extensions: [markdownSupport] })
      const props = { entries, doc: { path: 'Index.md' } } as unknown as EditorProps
      return fileSuggestions(() => props)(new CompletionContext(state, text.length, false))
    }
    const { options } = (await suggest('See [[si'))!
    const sink = options.find((o) => o.label === 'Sink Work')!
    expect(sink).toMatchObject({ displayLabel: 'Sink', detail: 'Work', apply: 'Sink]]' })
    const picture = options.find((o) => o.label === 'lake.png Trips/assets')!
    expect(sink.boost).toBeGreaterThan(picture.boost!)
    expect((await suggest('[[work/si'))!.options.map((o) => o.label)).toContain('Work/Sink')
    const embed = (await suggest('![[la'))!.options
    expect(embed.find((o) => o.label === picture.label)!.boost).toBeGreaterThan(embed[0].boost!)
  })

  // The list only shows names with the letters that were typed. A file from a Mac can
  // have a "u" with a separate mark there.
  it('suggests a name by the letters that people type, and links to it as it is saved', async () => {
    const mac: Entry = { ...entry('Launch.md'), id: 'mac', path: 'Bu\u0308cher/U\u0308bung.md' }
    const props = { entries: [mac], doc: { path: 'Index.md' } } as unknown as EditorProps
    const suggest = (text: string) => {
      const state = EditorState.create({ doc: text, extensions: [markdownSupport] })
      return fileSuggestions(() => props)(new CompletionContext(state, text.length, false))
    }
    expect((await suggest('[[\u00dcb'))!.options).toMatchObject([
      { label: '\u00dcbung B\u00fccher', apply: 'U\u0308bung]]' },
    ])
    expect((await suggest('[[B\u00fccher/'))!.options[0].label).toBe('B\u00fccher/\u00dcbung')
    expect((await suggest('@\u00dcb'))!.options[0].label).toBe('@\u00dcbung B\u00fccher')
  })

  it('leaves out the note itself and page icons', async () => {
    const icon: Entry = { ...entry('Trips/assets/lake.png'), id: 'icon', path: 'assets/page-icons/icon.png' }
    const text = 'See [['
    const state = EditorState.create({ doc: text, extensions: [markdownSupport] })
    const props = { entries: [...entries, icon], doc: entry('Launch.md') } as unknown as EditorProps
    const result = await fileSuggestions(() => props)(new CompletionContext(state, text.length, false))
    const labels = result!.options.map((o) => o.label)
    expect(labels).toContain('Launch Work')
    expect(labels).not.toContain('Launch')
    expect(labels.some((label) => label.includes('icon.png'))).toBe(false)
  })
})
