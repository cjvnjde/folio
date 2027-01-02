// @vitest-environment jsdom
import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { decorate } from '../preview/decorate'
import { PreviewSizes } from '../parts/resize'
import { OtherNotes } from '../views/views'
import { formatting } from '../text/presentation'
import { readAlignedBlocks } from '../text/alignment'
import { alignFormat, currentAlignment } from '../typing/alignFormat'
import { formatSelection } from '../typing/format'
import type { EditorProps } from '../types'
import { alignment, alignmentTags, leaveAlignmentGap, shownAlignments } from './aligned'

function props(text: string, source = false): EditorProps {
  return {
    doc: { id: 'n1', path: 'Note.md', text, revision: 1, threads: [] },
    source,
    revealMarkup: false,
    invisibles: false,
    spelling: 'off',
    title: null,
    pageTitle: () => 'Note',
    onChange: () => {},
    onSelection: () => {},
    onTag: () => {},
    tags: async () => ({ tags: [], partial: false }),
    onMediaComment: () => {},
    saveThread: async () => {},
    onThread: () => {},
    entries: [],
    read: async () => {
      throw new Error('unused')
    },
    editNote: async () => ({ before: '', after: '' }),
    createNote: async () => {
      throw new Error('unused')
    },
    assetURL: async () => '',
    openAsset: () => {},
    editAsset: async () => {
      throw new Error('unused')
    },
    onLink: () => {},
    onError: () => {},
    onFiles: async () => '',
    onPaint: async () => undefined,
    dark: false,
    onScroll: () => {},
  } as unknown as EditorProps
}

function makeState(text: string, anchor = 0, head = anchor, source = false) {
  const p = props(text, source)
  const extensions = [markdownSupport, alignment(() => p)]
  if (!source) {
    extensions.push(
      formatting.of({
        hidden: decorate(
          EditorState.create({ doc: text, extensions: [markdownSupport, alignment(() => p)] }),
          { from: 0, to: text.length, focused: true, ime: false, revealed: null, view: null },
          { props: p, open: () => {}, sizes: new PreviewSizes('n1', text), others: new OtherNotes() },
        ).hidden!,
        links: [],
        focused: true,
        revealed: null,
        open: () => {},
      }),
    )
  }
  return EditorState.create({
    doc: text,
    selection: EditorSelection.single(anchor, head),
    extensions,
  })
}

describe('readAlignedBlocks', () => {
  it('pairs <div align="..."> and </div> wrappers and ignores plain inner <div> blocks', () => {
    const text = ['<div align="center">', '', '## Heading', '', '<div>plain html</div>', '', '</div>'].join(
      '\n',
    )
    const state = makeState(text)
    const { list, tags } = readAlignedBlocks(markdownSupport.language.parser.parse(text), state.doc)
    expect(list).toHaveLength(1)
    expect(list[0].align).toBe('center')
    expect(state.sliceDoc(list[0].body, list[0].end)).toBe('## Heading\n\n<div>plain html</div>')
    expect(tags.size).toBe(2)
  })

  it('leaves unbalanced wrappers untouched as literal HTML', () => {
    const text = '<div align="center">\n\nUnclosed paragraph'
    const state = makeState(text)
    expect(shownAlignments(state)).toEqual([])
    expect(alignmentTags(state).size).toBe(0)
  })

  it('is disabled in Source mode', () => {
    const text = '<div align="right">\n\nSigned\n\n</div>'
    const state = makeState(text, 0, 0, true)
    expect(shownAlignments(state)).toEqual([])
    expect(alignmentTags(state).size).toBe(0)
  })
})

describe('alignFormat', () => {
  it('wraps, switches, toggles, and unwraps cleanly while preserving caret offset', () => {
    const s0 = makeState('Hello world', 6)
    expect(currentAlignment(s0)).toBe('left')

    const s1 = s0.update(formatSelection(s0, 'alignCenter')).state
    expect(s1.doc.toString()).toBe('<div align="center">\n\nHello world\n\n</div>')
    expect(s1.sliceDoc(s1.selection.main.head)).toBe('world\n\n</div>')
    expect(currentAlignment(s1)).toBe('center')

    const s2 = s1.update(formatSelection(s1, 'alignRight')).state
    expect(s2.doc.toString()).toBe('<div align="right">\n\nHello world\n\n</div>')
    expect(currentAlignment(s2)).toBe('right')

    // Repeating the same non-left alignment toggles back to plain left Markdown.
    const s3 = s2.update(formatSelection(s2, 'alignRight')).state
    expect(s3.doc.toString()).toBe('Hello world')
    expect(s3.selection.main.head).toBe(6)
    expect(currentAlignment(s3)).toBe('left')
  })

  it('splits a multi-block wrapper cleanly when re-aligning a middle paragraph', () => {
    const text = '<div align="center">\n\nFirst\n\nSecond\n\nThird\n\n</div>'
    const atSecond = text.indexOf('Second')
    const state = makeState(text, atSecond, atSecond + 6)
    const next = state.update(alignFormat(state, 'left')).state
    expect(next.doc.toString()).toBe(
      '<div align="center">\n\nFirst\n\n</div>\n\nSecond\n\n<div align="center">\n\nThird\n\n</div>',
    )
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe('Second')
  })

  it('merges adjacent wrappers when aligning a neighboring block to match', () => {
    const text = '<div align="center">\n\nFirst\n\n</div>\n\nSecond'
    const atSecond = text.indexOf('Second')
    const state = makeState(text, atSecond)
    const next = state.update(alignFormat(state, 'center')).state
    expect(next.doc.toString()).toBe('<div align="center">\n\nFirst\n\nSecond\n\n</div>')
  })

  it('keeps blank lines around wrappers when aligning tight neighboring paragraphs', () => {
    const text = 'Above\nMiddle\nBelow'
    const atMiddle = text.indexOf('Middle')
    const state = makeState(text, atMiddle)
    const next = state.update(alignFormat(state, 'center')).state
    expect(next.doc.toString()).toBe('Above\n\n<div align="center">\n\nMiddle\n\n</div>\n\nBelow')
    expect(shownAlignments(next)).toHaveLength(1)
  })

  it('never wraps YAML frontmatter', () => {
    const text = '---\ntitle: Test\n---\n\nBody'
    const state = makeState(text, 4)
    expect(state.update(alignFormat(state, 'center')).state.doc.toString()).toBe(text)
  })
})

describe('alignment editing guards', () => {
  it('moves caret across hidden wrapper tags without trapping inside them', () => {
    const text = 'Before\n\n<div align="center">\n\nMiddle\n\n</div>\n\nAfter'
    const state = makeState(text)
    const [block] = shownAlignments(state)
    expect(leaveAlignmentGap(state, block.from, true, block.from - 1)).toBe(block.body)
    expect(leaveAlignmentGap(state, block.body - 1, false, block.body)).toBe(block.from - 1)
    expect(leaveAlignmentGap(state, block.end + 1, true, block.end)).toBe(block.to + 1)
    expect(leaveAlignmentGap(state, block.to, false, block.to + 1)).toBe(block.end)
  })

  it('removes an empty wrapper on Backspace instead of trapping the caret', () => {
    const text = '<div align="center">\n\n\n\n</div>'
    const initial = makeState(text)
    const [block] = shownAlignments(initial)
    const state = makeState(text, block.body)
    const next = state.update({
      changes: { from: block.body - 1, to: block.body },
      userEvent: 'delete.backward',
    }).state
    expect(next.doc.toString()).toBe('')
  })

  it('strips the matching closing tag if an edit deletes only the opening tag', () => {
    const text = '<div align="center">\n\nHello\n\n</div>'
    const state = makeState(text, 0, 20)
    const next = state.update({
      changes: { from: 0, to: 20, insert: '' },
      userEvent: 'delete.selection',
    }).state
    expect(next.doc.toString().trim()).toBe('Hello')
  })
})
