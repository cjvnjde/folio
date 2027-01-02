import type { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { plainText } from '../../markdown/plain'
import {
  highlightColorId,
  matchColorSpanOpen,
  matchHighlightMarkOpen,
  parseSafeColor,
  safeStyleColor,
  textColorId,
} from '../../markdown/textColors'
import { formatting } from '../text/presentation'
import { editorState, show } from '../testing/testState'
import { activeColors, highlightColorFormat, textColorFormat } from './colorFormat'
import { formatSelection } from './format'

function visible(state: EditorState) {
  let pos = 0
  let result = ''
  state.facet(formatting)!.hidden.between(0, state.doc.length, (from, to) => {
    result += state.sliceDoc(pos, from)
    pos = to
  })
  return result + state.sliceDoc(pos)
}

function applyText(marked: string, id: Parameters<typeof textColorFormat>[1], toggle = true) {
  const state = editorState(marked)
  return show(state.update(textColorFormat(state, id, toggle)).state)
}

function applyHighlight(marked: string, id: Parameters<typeof highlightColorFormat>[1], toggle = true) {
  const state = editorState(marked)
  return show(state.update(highlightColorFormat(state, id, toggle)).state)
}

describe('safe color parsing and grammar', () => {
  it('validates safe hex and named colors and rejects arbitrary CSS', () => {
    expect(parseSafeColor('#C43343')).toBe('#c43343')
    expect(parseSafeColor('#abc')).toBe('#aabbcc')
    expect(parseSafeColor('crimson')).toBe('crimson')
    expect(parseSafeColor('url(javascript:alert(1))')).toBeNull()
    expect(parseSafeColor('red; position:fixed')).toBeNull()

    expect(safeStyleColor('color: #c43343;', 'color')).toBe('#c43343')
    expect(safeStyleColor('color: #c43343; position: fixed', 'color')).toBeNull()
    expect(safeStyleColor('background-color: #dcebff', 'background')).toBe('#dcebff')
    expect(safeStyleColor('background: rgb(220, 235, 255)', 'background')).toBe('#dcebff')
    expect(textColorId('#c43343')).toBe('red')
    expect(highlightColorId('#dcebff')).toBe('blue')

    expect(matchColorSpanOpen('<span style="color:#c43343">hi</span>')).toEqual({
      length: 28,
      color: '#c43343',
    })
    expect(matchColorSpanOpen('<span class="x">hi</span>')).toBeNull()
    expect(matchHighlightMarkOpen('<mark style="background:#dcebff">hi</mark>')).toEqual({
      length: 33,
      color: '#dcebff',
    })
    expect(matchHighlightMarkOpen('<mark>hi</mark>')).toBeNull()
  })

  it('parses colored spans and highlights without hijacking bare <span> or <mark>', () => {
    const nodes = (text: string) => {
      const found: string[] = []
      markdownSupport.language.parser.parse(text).iterate({
        enter({ name }) {
          if (/^(?:TextColor|HighlightColor|Highlight|HTMLTag)$/.test(name)) found.push(name)
        },
      })
      return found
    }
    expect(nodes('a <span style="color:#c43343">red</span> and <span>plain</span>')).toEqual([
      'TextColor',
      'HTMLTag',
      'HTMLTag',
    ])
    expect(nodes('a <mark style="background:#dcebff">blue</mark> and <mark>bare</mark>')).toEqual([
      'HighlightColor',
      'HTMLTag',
      'HTMLTag',
    ])
    expect(nodes('==<span style="color:#c43343">**both**</span>==')).toEqual(['Highlight', 'TextColor'])
  })

  it('hides color and highlight tags in Live Preview and strips them in plainText', () => {
    const doc =
      'A <span style="color:#c43343">red</span> and <mark style="background:#dcebff">blue</mark> word'
    expect(visible(editorState(`${doc}‸`))).toBe('A red and blue word')
    expect(plainText(doc)).toBe('A red and blue word')
  })
})

describe('inline text color formatting', () => {
  it('wraps, swaps, clears, and toggles off on re-picking the active color', () => {
    expect(applyText('hello ‸world‸', 'red')).toBe('hello <span style="color:#c43343">‸world‸</span>')
    expect(applyText('hello <span style="color:#c43343">‸world‸</span>', 'blue')).toBe(
      'hello <span style="color:#2268bd">‸world‸</span>',
    )
    expect(applyText('hello <span style="color:#c43343">‸world‸</span>', 'default')).toBe('hello ‸world‸')
    expect(applyText('hello <span style="color:#c43343">‸world‸</span>', 'red')).toBe('hello ‸world‸')
  })

  it('splits a colored span when recoloring or clearing a sub-range', () => {
    expect(applyText('<span style="color:#c43343">one ‸two‸ three</span>', 'default')).toBe(
      '<span style="color:#c43343">one</span> ‸two‸ <span style="color:#c43343">three</span>',
    )
    expect(applyText('<span style="color:#c43343">one ‸two‸ three</span>', 'blue')).toBe(
      '<span style="color:#c43343">one</span> <span style="color:#2268bd">‸two‸</span> <span style="color:#c43343">three</span>',
    )
  })

  it('handles crossing boundaries, inner spans, and adjacent identical merges cleanly', () => {
    expect(applyText('<span style="color:#c43343">one ‸two</span> three‸', 'blue')).toBe(
      '<span style="color:#c43343">one</span> <span style="color:#2268bd">‸two three‸</span>',
    )
    expect(applyText('‸one <span style="color:#c43343">two‸ three</span>', 'blue')).toBe(
      '<span style="color:#2268bd">‸one two‸</span> <span style="color:#c43343">three</span>',
    )
    expect(applyText('‸one <span style="color:#c43343">two</span> three‸', 'blue')).toBe(
      '<span style="color:#2268bd">‸one two three‸</span>',
    )
    expect(applyText('<span style="color:#c43343">a</span>‸b‸', 'red')).toBe(
      '<span style="color:#c43343">a‸b‸</span>',
    )
  })

  it('formats each paragraph separately in a multi-paragraph selection', () => {
    expect(applyText('‸first line\n\nsecond line‸', 'green')).toBe(
      '<span style="color:#2f7a4d">‸first line</span>\n\n<span style="color:#2f7a4d">second line‸</span>',
    )
  })
})

describe('inline highlight color formatting', () => {
  it('uses == for yellow highlight and <mark style="background:..."> for other colors', () => {
    expect(applyHighlight('hello ‸world‸', 'yellow')).toBe('hello ==‸world‸==')
    expect(applyHighlight('hello ==‸world‸==', 'blue')).toBe(
      'hello <mark style="background:#dcebff">‸world‸</mark>',
    )
    expect(applyHighlight('hello <mark style="background:#dcebff">‸world‸</mark>', 'yellow')).toBe(
      'hello ==‸world‸==',
    )
    expect(applyHighlight('hello ==‸world‸==', 'none')).toBe('hello ‸world‸')
    expect(applyHighlight('hello ==‸world‸==', 'yellow')).toBe('hello ‸world‸')
  })

  it('merges adjacent == highlights instead of writing ==== and supports formatSelection("highlight")', () => {
    expect(applyHighlight('==a==‸b‸', 'yellow')).toBe('==a‸b‸==')
    const state = editorState('make ‸this‸ pop')
    expect(show(state.update(formatSelection(state, 'highlight')).state)).toBe('make ==‸this‸== pop')
  })

  it('combines text color and highlight independently', () => {
    const step1 = editorState('hello ‸world‸')
    const colored = step1.update(textColorFormat(step1, 'red')).state
    const both = colored.update(highlightColorFormat(colored, 'yellow')).state
    expect(show(both)).toBe('hello <span style="color:#c43343">==‸world‸==</span>')
    expect(activeColors(both)).toEqual({ text: 'red', highlight: 'yellow' })
    const uncolored = both.update(textColorFormat(both, 'default')).state
    expect(show(uncolored)).toBe('hello ‸==world==‸')
    expect(activeColors(uncolored)).toEqual({ text: '', highlight: 'yellow' })
    const plain = uncolored.update(highlightColorFormat(uncolored, 'none')).state
    expect(show(plain)).toBe('hello ‸world‸')
    expect(activeColors(plain)).toEqual({ text: '', highlight: '' })
  })

  it('reports activeColors accurately for plain, uniform, custom, and mixed selections', () => {
    expect(activeColors(editorState('‸plain‸'))).toEqual({ text: '', highlight: '' })
    expect(activeColors(editorState('<span style="color:#2268bd">‸blue‸</span>'))).toEqual({
      text: 'blue',
      highlight: '',
    })
    expect(activeColors(editorState('<span style="color:#123456">‸custom‸</span>'))).toEqual({
      text: '#123456',
      highlight: '',
    })
    expect(activeColors(editorState('‸plain <span style="color:#c43343">red</span>‸'))).toEqual({
      text: null,
      highlight: '',
    })
    expect(activeColors(editorState('‸==a== <mark style="background:#dcebff">b</mark>‸'))).toEqual({
      text: '',
      highlight: null,
    })
  })
})
