import { insertNewlineAndIndent } from '@codemirror/commands'
import type { EditorState, Transaction } from '@codemirror/state'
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
import { backspace, editorState, show, type as typeAt } from '../testing/testState'
import { activeColors, highlightColorFormat, textColorFormat } from './colorFormat'
import { continueMarkdown } from './enter'
import { activeFormats, formatSelection } from './format'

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
    expect(show(both)).toBe('hello ==<span style="color:#c43343">‸world‸</span>==')
    expect(activeColors(both)).toEqual({ text: 'red', highlight: 'yellow' })
    const uncolored = both.update(textColorFormat(both, 'default')).state
    expect(show(uncolored)).toBe('hello ==‸world‸==')
    expect(activeColors(uncolored)).toEqual({ text: '', highlight: 'yellow' })
    const plain = uncolored.update(highlightColorFormat(uncolored, 'none')).state
    expect(show(plain)).toBe('hello ‸world‸')
    expect(activeColors(plain)).toEqual({ text: '', highlight: '' })
  })

  it('splits nested color and highlight spans cleanly on partial selections without exposing raw HTML', () => {
    // Reproduces selecting from plain text partway into a red + blue-highlighted phrase.
    const doc =
      'P‸lain text with <span style="color:#c43343"><mark style="background:#dcebff">c‸olored highlight</mark></span> words.'
    const state = editorState(doc)
    const next = state.update(textColorFormat(state, 'yellow')).state
    expect(show(next)).toBe(
      'P<span style="color:#946300">‸lain text with</span> <mark style="background:#dcebff"><span style="color:#946300">c‸</span><span style="color:#c43343">olored highlight</span></mark> words.',
    )
    expect(visible(next)).toBe('Plain text with colored highlight words.')
    expect(activeColors(next)).toEqual({ text: 'yellow', highlight: null })

    // Selecting strictly inside nested <span style="color:..."><mark style="background:...">...
    const inner = editorState(
      '<span style="color:#c43343"><mark style="background:#dcebff">‸colored‸ highlight</mark></span>',
    )
    const recolored = inner.update(textColorFormat(inner, 'yellow')).state
    expect(show(recolored)).toBe(
      '<mark style="background:#dcebff"><span style="color:#946300">‸colored‸</span> <span style="color:#c43343">highlight</span></mark>',
    )
    expect(visible(recolored)).toBe('colored highlight')

    const cleared = inner.update(textColorFormat(inner, 'default')).state
    expect(show(cleared)).toBe(
      '<mark style="background:#dcebff">‸colored‸ <span style="color:#c43343">highlight</span></mark>',
    )
    expect(visible(cleared)).toBe('colored highlight')

    // Partially crossing bold emphasis while coloring.
    const boldCross = editorState('‸Hello **bold‸ colored** world')
    const boldColored = boldCross.update(textColorFormat(boldCross, 'red')).state
    expect(show(boldColored)).toBe('<span style="color:#c43343">‸Hello **bold‸**</span> **colored** world')
    expect(visible(boldColored)).toBe('Hello bold colored world')

    // Partially crossing a highlight while re-highlighting.
    const hlCross = editorState('Plain ‸text <mark style="background:#dcebff">col‸ored</mark> end')
    const reHl = hlCross.update(highlightColorFormat(hlCross, 'green')).state
    expect(show(reHl)).toBe(
      'Plain <mark style="background:#d9f2e2">‸text col‸</mark><mark style="background:#dcebff">ored</mark> end',
    )
    expect(visible(reHl)).toBe('Plain text colored end')

    // Partially crossing ==yellow== + red text, then applying another highlight on the same selection.
    const yellowRed = editorState('P‸lain ==<span style="color:#c43343">c‸olored</span>== end')
    const stepA = yellowRed.update(textColorFormat(yellowRed, 'blue')).state
    expect(visible(stepA)).toBe('Plain colored end')
    expect(activeColors(stepA)).toEqual({ text: 'blue', highlight: null })
    const stepB = stepA.update(highlightColorFormat(stepA, 'purple')).state
    expect(visible(stepB)).toBe('Plain colored end')
    expect(activeColors(stepB)).toEqual({ text: 'blue', highlight: 'purple' })

    // Partially crossing bold inside a colored span, with no space at the split boundary.
    const midWordBold = editorState('P‸lain <span style="color:#c43343">**c‸olored**</span> end')
    const splitBold = midWordBold.update(textColorFormat(midWordBold, 'blue')).state
    expect(visible(splitBold)).toBe('Plain colored end')
    expect(activeColors(splitBold)).toEqual({ text: 'blue', highlight: '' })

    // Selecting partially across inline code keeps the code span whole (never injects HTML inside backticks).
    const codeCross = editorState('See ‸the `co‸de` here')
    const codeColored = codeCross.update(textColorFormat(codeCross, 'red')).state
    expect(show(codeColored)).toBe('See <span style="color:#c43343">‸the `code`‸</span> here')
    expect(visible(codeColored)).toBe('See the code here')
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

describe('selections across images, blocks, formatting, and special syntax', () => {
  it('never wraps standalone images, inline images, audio embeds, footnotes, or dictated links', () => {
    expect(applyText('‸![photo](pic.png)‸', 'red')).toBe('‸![photo](pic.png)‸')
    expect(applyText('‸![[pic.png]]‸', 'red')).toBe('‸![[pic.png]]‸')
    expect(applyText('‸<img src="pic.png">‸', 'red')).toBe('‸<img src="pic.png">‸')
    expect(applyHighlight('‸![photo](pic.png)‸', 'blue')).toBe('‸![photo](pic.png)‸')

    expect(applyText('Before ‸![pic](a.png)‸ after', 'red')).toBe('Before ‸![pic](a.png)‸ after')
    expect(applyText('Before ‸![[a.mp3]]‸ after', 'red')).toBe('Before ‸![[a.mp3]]‸ after')
    expect(applyText('‸Before ![pic](a.png) after‸', 'red')).toBe(
      '<span style="color:#c43343">‸Before</span> ![pic](a.png) <span style="color:#c43343">after‸</span>',
    )
    expect(applyText('‸One\n\n![pic](a.png)\n\nTwo‸', 'red')).toBe(
      '<span style="color:#c43343">‸One</span>\n\n![pic](a.png)\n\n<span style="color:#c43343">Two‸</span>',
    )
    expect(applyHighlight('‸Claim[^1]‸\n\n[^1]: Note', 'yellow')).toBe('==‸Claim==[^1]‸\n\n[^1]: Note')
    expect(applyText('‸Hello world [Dictated 0:28](Talk.m4a)‸', 'red')).toBe(
      '<span style="color:#c43343">‸Hello world</span> [Dictated 0:28](Talk.m4a)‸',
    )
  })

  it('does not inject HTML into fenced code blocks, display math, or YAML frontmatter', () => {
    expect(applyText('```js\nconst ‸x = 1‸\n```', 'red')).toBe('```js\nconst ‸x = 1‸\n```')
    expect(applyText('```js\nconst x‸ = 1\n```', 'red')).toBe('```js\nconst x‸ = 1\n```')
    expect(applyHighlight('$$\n‸x^2‸\n$$', 'yellow')).toBe('$$\n‸x^2‸\n$$')
    expect(applyText('---\ntitle: ‸Note‸\n---\n\nBody', 'blue')).toBe('---\ntitle: ‸Note‸\n---\n\nBody')
  })

  it('un-bolds and un-underlines partial ranges inside nested color and highlight without breaking HTML', () => {
    const boldNested = editorState(
      '**<mark style="background:#dcebff"><span style="color:#c43343">‸colored‸ highlight</span></mark>**',
    )
    const unbolded = boldNested.update(formatSelection(boldNested, 'bold')).state
    expect(show(unbolded)).toBe(
      '<mark style="background:#dcebff"><span style="color:#c43343">‸colored‸ **highlight**</span></mark>',
    )
    expect(visible(unbolded)).toBe('colored highlight')

    const underNested = editorState('<u><span style="color:#c43343">‸one‸ two</span></u>')
    const ununder = underNested.update(formatSelection(underNested, 'underline')).state
    expect(show(ununder)).toBe('<span style="color:#c43343">‸one‸ <u>two</u></span>')
    expect(visible(ununder)).toBe('one two')
  })

  it('handles links, headings, lists, checklists, callouts, table cells, aligned blocks, and emoji cleanly', () => {
    // Inside link label vs crossing link boundary
    expect(applyText('[hello ‸world‸](https://example.org)', 'red')).toBe(
      '[hello <span style="color:#c43343">‸world‸</span>](https://example.org)',
    )
    expect(applyText('See ‸the [link‸ text](https://example.org)', 'red')).toBe(
      'See <span style="color:#c43343">‸the [link text](https://example.org)‸</span>',
    )

    // Headings, lists, checklists, callouts
    expect(applyText('## ‸Section title‸', 'purple')).toBe(
      '## <span style="color:#8452a1">‸Section title‸</span>',
    )
    expect(applyText('- ‸one\n- [ ] two‸', 'green')).toBe(
      '- <span style="color:#2f7a4d">‸one</span>\n- [ ] <span style="color:#2f7a4d">two‸</span>',
    )
    expect(applyText('> [!NOTE] ‸Title\n> Body line‸', 'orange')).toBe(
      '> [!NOTE] <span style="color:#c05a17">‸Title</span>\n> <span style="color:#c05a17">Body line‸</span>',
    )

    // Table cell (never touches pipe delimiters)
    expect(applyText('| ‸cell text‸ | other |\n| --- | --- |\n| a | b |', 'blue')).toBe(
      '| <span style="color:#2268bd">‸cell text‸</span> | other |\n| --- | --- |\n| a | b |',
    )

    // Across alignment wrapper boundary
    expect(applyText('<div align="center">\n\n‸First\n\n</div>\n\nSecond‸', 'red')).toBe(
      '<div align="center">\n\n<span style="color:#c43343">‸First</span>\n\n</div>\n\n<span style="color:#c43343">Second‸</span>',
    )

    // Soft line break inside a paragraph and Unicode emoji
    const soft = editorState('Line ‸one\nLine‸ two')
    const softColored = soft.update(textColorFormat(soft, 'red')).state
    expect(visible(softColored)).toBe('Line one\nLine two')
    expect(applyText('Hello ‸🚀👨‍👩‍👧‍👦 café‸!', 'blue')).toBe(
      'Hello <span style="color:#2268bd">‸🚀👨‍👩‍👧‍👦 café‸</span>!',
    )
  })

  it('unwraps empty colored spans on Backspace and splits cleanly on Enter', () => {
    const oneChar = editorState('<span style="color:#c43343">a‸</span>')
    expect(show(backspace(oneChar))).toBe('‸')

    let split = editorState('<span style="color:#c43343">hello‸world</span>')
    const dispatch = (tr: Transaction) => (split = tr.state)
    if (!continueMarkdown({ state: split, dispatch })) insertNewlineAndIndent({ state: split, dispatch })
    expect(split.doc.toString()).toBe(
      '<span style="color:#c43343">hello</span>\n<span style="color:#c43343">world</span>',
    )
    expect(visible(split)).toBe('hello\nworld')
  })

  it('toggles bold/italic/underline/strike cleanly at and across touching color and highlight boundaries', () => {
    const doc =
      '<mark style="background:#dcebff"><span style="color:#c43343">Hello **bo**</span></mark>**ld text**'
    const oEnd = doc.indexOf('bo') + 2
    const closeBold1 = oEnd + 2
    const closeSpan = closeBold1 + '</span>'.length
    const closeMark = closeSpan + '</mark>'.length
    const openBold2 = closeMark + 2
    const textEnd = doc.indexOf('ld text') + 'ld text'.length
    const fullEnd = doc.length

    // Selecting "ld text" starting from ANY hidden boundary between "bo" and "ld text" must only un-bold "ld text".
    for (const from of [oEnd, closeBold1, closeSpan, closeMark, openBold2]) {
      for (const to of [textEnd, fullEnd]) {
        const state = editorState(doc.slice(0, from) + '‸' + doc.slice(from, to) + '‸' + doc.slice(to))
        expect(activeFormats(state)).toEqual(['bold'])
        const next = state.update(formatSelection(state, 'bold')).state
        expect(next.doc.toString()).toBe(
          '<mark style="background:#dcebff"><span style="color:#c43343">Hello **bo**</span></mark>ld text',
        )
        expect(visible(next)).toBe('Hello bold text')
      }
    }

    // Selecting "bo" ending at ANY hidden boundary between "bo" and "ld text" must only un-bold "bo".
    const bStart = doc.indexOf('bo')
    const openBold1 = bStart - 2
    for (const from of [openBold1, bStart]) {
      for (const to of [oEnd, closeBold1, closeSpan, closeMark, openBold2]) {
        const state = editorState(doc.slice(0, from) + '‸' + doc.slice(from, to) + '‸' + doc.slice(to))
        expect(activeFormats(state)).toEqual(['bold'])
        const next = state.update(formatSelection(state, 'bold')).state
        expect(next.doc.toString()).toBe(
          '<mark style="background:#dcebff"><span style="color:#c43343">Hello bo</span></mark>**ld text**',
        )
        expect(visible(next)).toBe('Hello bold text')
      }
    }

    // Selecting "bold" across </span></mark> un-bolds both halves cleanly without touching "Hello" or "text".
    const acrossBold = editorState(
      '<mark style="background:#dcebff"><span style="color:#c43343">Hello **‸bo**</span></mark>**ld‸ text**',
    )
    expect(activeFormats(acrossBold)).toEqual(['bold'])
    const unboldedWord = acrossBold.update(formatSelection(acrossBold, 'bold')).state
    expect(unboldedWord.doc.toString()).toBe(
      '<mark style="background:#dcebff"><span style="color:#c43343">Hello bo</span></mark>ld **text**',
    )
    expect(visible(unboldedWord)).toBe('Hello bold text')

    // Selecting "Hello bold text" makes all of it bold first, then toggling Bold again clears bold everywhere.
    const wholeLine = editorState(
      '<mark style="background:#dcebff"><span style="color:#c43343">‸Hello **bo**</span></mark>**ld text‸**',
    )
    expect(activeFormats(wholeLine)).toEqual([])
    const allBold = wholeLine.update(formatSelection(wholeLine, 'bold')).state
    expect(allBold.doc.toString()).toBe(
      '<mark style="background:#dcebff"><span style="color:#c43343">**Hello bo**</span></mark>**ld text**',
    )
    expect(activeFormats(allBold)).toEqual(['bold'])
    expect(visible(allBold)).toBe('Hello bold text')

    const noneBold = allBold.update(formatSelection(allBold, 'bold')).state
    expect(noneBold.doc.toString()).toBe(
      '<mark style="background:#dcebff"><span style="color:#c43343">Hello bo</span></mark>ld text',
    )
    expect(activeFormats(noneBold)).toEqual([])
    expect(visible(noneBold)).toBe('Hello bold text')

    // Crossing a colored span boundary with italic/underline/strike never expands to unselected text.
    const cross = editorState('<span style="color:#c43343">Hello ‸world</span> and‸ more')
    const crossedItalic = cross.update(formatSelection(cross, 'italic')).state
    expect(crossedItalic.doc.toString()).toBe('<span style="color:#c43343">Hello *world*</span> *and* more')
    expect(visible(crossedItalic)).toBe('Hello world and more')
    expect(activeFormats(crossedItalic)).toEqual(['italic'])

    // Adjacent bold span outside a colored span merges cleanly instead of producing "****".
    const adj = editorState('<span style="color:#c43343">‸a</span>b‸**c**')
    const adjBold = adj.update(formatSelection(adj, 'bold')).state
    expect(adjBold.doc.toString()).toBe('<span style="color:#c43343">**a**</span>**bc**')
    expect(visible(adjBold)).toBe('abc')
  })

  it('keeps multi-paragraph selections spanning both paragraphs when one is already styled', () => {
    const state = editorState('‸<span style="color:#c43343">First</span>\n\nSecond‸')
    const next = state.update(textColorFormat(state, 'red')).state
    expect(next.doc.toString()).toBe(
      '<span style="color:#c43343">First</span>\n\n<span style="color:#c43343">Second</span>',
    )
    expect(visible(next)).toBe('First\n\nSecond')
    expect(activeColors(next)).toEqual({ text: 'red', highlight: '' })
  })

  it('keeps literally typed color and highlight HTML tags escaped in Live Preview', () => {
    let state = editorState('‸')
    for (const ch of '<span style="color:#c43343">hi</span>') state = typeAt(state, ch)
    expect(visible(state)).toBe('<span style="color:#c43343">hi</span>')
  })
})
