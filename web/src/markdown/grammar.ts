import { Language } from '@codemirror/language'
import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import type { Input, PartialParse } from '@lezer/common'
import { GFM, type DelimiterType, type Line, type MarkdownConfig, type MarkdownParser } from '@lezer/markdown'
import { tags } from '@lezer/highlight'
import { blankAt } from './blank'
import { htmlLimit } from './htmlLimit'
import { bodyStart, headerLimit } from './properties'
import { tagAt } from './tags'
import { matchColorSpanOpen, matchHighlightMarkOpen } from './textColors'

// CommonMark HTML blocks end at the next blank line. A quoted srcdoc can
// contain those, headings and even fences. Look ahead before consuming any
// lines so incomplete input can't swallow the rest of the note.
const inputs = new WeakMap<PartialParse, Input>()
const frameStart = /^ {0,3}(?:(`{1,2})[ \t]*)?<iframe(?=\s|$)/i
const footnoteStart = /^\[\^[^\s[\]]+\]:/
const codeDelimiter = /^ {0,3}(`{1,2})[ \t]*$/

const hasHeader = (input: Input) => bodyStart(input.read(0, Math.min(input.length, headerLimit))) > 0

function frameEnd(input: Input, from: number, ticks: string) {
  const limit = Math.min(input.length, from + htmlLimit)
  let quote = ''
  for (let pos = from; pos < limit;) {
    const chunk = input.chunk(pos)
    for (let i = 0; i < chunk.length && pos < limit; i++, pos++) {
      const ch = chunk[i]
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '<') return
      else if (ch === '>') {
        const tail = input.read(pos, Math.min(limit, pos + 1024))
        const close = ticks
          ? /^>\s*<\/iframe\s*>[ \t]*(?:\r?\n[ \t]*)?(`{1,2})[ \t]*(?=\r?\n|$)/i.exec(tail)
          : /^>\s*<\/iframe\s*>[ \t]*(?=\r?\n|$)/i.exec(tail)
        if (!close || (close[1] ?? '') !== ticks) return
        const end = pos + close[0].length
        if (end === pos + tail.length && end !== input.length) return
        return end
      }
    }
  }
}

const highlight = { resolve: 'Highlight', mark: 'HighlightMark' }
const underline = { resolve: 'Underline', mark: 'UnderlineMark' }
const textColor: DelimiterType = {}
const highlightColor: DelimiterType = {}
// Parse non-CommonMark spans in the Markdown parser so escaped markers,
// examples in code fences and ordinary incomplete input stay literal.
const extra: MarkdownConfig = {
  wrap(inner, input, fragments, ranges) {
    if (ranges.length !== 1 || ranges[0].from !== 0 || ranges[0].to !== input.length) return inner
    // The line that closes a header can be far below what it changes.
    const old = fragments[0]?.tree.topNode.firstChild
    if (old && (old.name === 'Frontmatter') !== hasHeader(input)) return base.startParse(input, [], ranges)
    inputs.set(inner, input)
    return inner
  },
  defineNodes: [
    { name: 'FrameBlock', block: true },
    { name: 'FrameCode', block: true },
    { name: 'Wiki', style: tags.link },
    { name: 'WikiEmbed', style: tags.url },
    { name: 'Footnote', style: tags.labelName },
    'Tag',
    'Blank',
    { name: 'NoteComment', style: tags.comment },
    { name: 'InlineMath', style: tags.special(tags.string) },
    { name: 'DisplayMath', block: true, style: tags.special(tags.string) },
    { name: 'Frontmatter', block: true, style: tags.meta },
    'TaskShorthand',
    'Underline',
    { name: 'UnderlineMark', style: tags.processingInstruction },
    'Highlight',
    { name: 'HighlightMark', style: tags.processingInstruction },
    'TextColor',
    { name: 'TextColorMark', style: tags.processingInstruction },
    'HighlightColor',
    { name: 'HighlightColorMark', style: tags.processingInstruction },
  ],
  parseBlock: [
    {
      // The text of a footnote is a paragraph. If it is one word or link, the parser would
      // take it for the address of a reference link.
      name: 'FolioFootnote',
      after: 'LinkReference',
      leaf(_, leaf) {
        if (footnoteStart.test(leaf.content)) leaf.parsers.pop()
        return null
      },
      endLeaf: (_, line) => footnoteStart.test(line.text.slice(line.pos)),
    },
    {
      // "2." below a bullet starts a numbered list. The parser would take the line for more
      // text of the bullet, because in the middle of a paragraph only "1." starts one.
      name: 'FolioNumber',
      endLeaf: (cx, line) =>
        (line as Line & { depth: number }).depth < cx.depth &&
        /^\d{1,9}[.)](?:[ \t]|$)/.test(line.text.slice(line.pos)),
    },
    {
      name: 'FolioFrame',
      before: 'HTMLBlock',
      endLeaf: (cx, line) =>
        cx.depth === 1 &&
        (frameStart.test(line.text) || (codeDelimiter.test(line.text) && frameStart.test(cx.peekLine()))),
      parse(cx, line) {
        if (cx.depth !== 1) return false
        const delimiter = codeDelimiter.exec(line.text)
        const start = frameStart.exec(delimiter ? cx.peekLine() : line.text)
        const input = start && inputs.get(cx)
        if (!start || !input || (delimiter && start[1])) return false
        const from = cx.lineStart,
          ticks = delimiter?.[1] ?? start[1] ?? ''
        const tickFrom = from + line.text.indexOf(ticks)
        const tag = from + (delimiter ? line.text.length + 1 : 0) + start[0].length
        const to = frameEnd(input, tag, ticks)
        if (!to || (ticks && to <= from + line.text.length)) return false
        const open = tag - '<iframe'.length
        while (cx.lineStart + line.text.length < to) cx.nextLine()
        const end = cx.lineStart + line.text.trimEnd().length - ticks.length
        const html = cx.elt('HTMLBlock', open, end)
        const children = ticks
          ? [cx.elt('CodeMark', tickFrom, open), html, cx.elt('CodeMark', end, to)]
          : [html]
        cx.nextLine()
        cx.addElement(cx.elt(ticks ? 'FrameCode' : 'FrameBlock', from, to, children))
        return true
      },
    },
    {
      name: 'FolioBlock',
      before: 'HorizontalRule',
      endLeaf: (_, line) => /^\$\$\s*$/.test(line.text),
      parse(cx, line) {
        const input = cx.lineStart === 0 && /^\uFEFF?---\s*$/.test(line.text) && inputs.get(cx)
        const yaml = input && hasHeader(input)
        if (!yaml && !/^\$\$\s*$/.test(line.text)) return false
        const end = yaml ? /^(?:---|\.\.\.)\s*$/ : /^\$\$\s*$/
        const from = cx.lineStart
        while (cx.nextLine()) {
          if (end.test(line.text)) {
            cx.nextLine()
            break
          }
        }
        cx.addElement(cx.elt(yaml ? 'Frontmatter' : 'DisplayMath', from, cx.prevLineEnd()))
        return true
      },
    },
  ],
  parseInline: [
    {
      name: 'FolioInline',
      before: 'HTMLTag',
      parse(cx, char, pos) {
        if (char === 60) {
          if (cx.slice(pos, pos + 3) === '<u>') return cx.addDelimiter(underline, pos, pos + 3, true, false)
          if (cx.slice(pos, pos + 4) === '</u>') return cx.addDelimiter(underline, pos, pos + 4, false, true)
          const ahead = cx.slice(pos, Math.min(cx.end, pos + 96))
          const spanOpen = matchColorSpanOpen(ahead)
          if (spanOpen) return cx.addDelimiter(textColor, pos, pos + spanOpen.length, true, false)
          if (ahead.slice(0, 7).toLowerCase() === '</span>') {
            const open = cx.findOpeningDelimiter(textColor)
            if (open !== null) {
              const start = cx.getDelimiterAt(open)!
              const content = cx.takeContent(open)
              return cx.addElement(
                cx.elt('TextColor', start.from, pos + 7, [
                  cx.elt('TextColorMark', start.from, start.to),
                  ...content,
                  cx.elt('TextColorMark', pos, pos + 7),
                ]),
              )
            }
          }
          const markOpen = matchHighlightMarkOpen(ahead)
          if (markOpen) return cx.addDelimiter(highlightColor, pos, pos + markOpen.length, true, false)
          if (ahead.slice(0, 7).toLowerCase() === '</mark>') {
            const open = cx.findOpeningDelimiter(highlightColor)
            if (open !== null) {
              const start = cx.getDelimiterAt(open)!
              const content = cx.takeContent(open)
              return cx.addElement(
                cx.elt('HighlightColor', start.from, pos + 7, [
                  cx.elt('HighlightColorMark', start.from, start.to),
                  ...content,
                  cx.elt('HighlightColorMark', pos, pos + 7),
                ]),
              )
            }
          }
        }
        if (
          char !== 91 &&
          char !== 33 &&
          char !== 61 &&
          char !== 37 &&
          char !== 36 &&
          char !== 35 &&
          char !== 123
        )
          return -1
        const i = pos - cx.offset
        if (char === 35) {
          const name = tagAt(cx.text, i)
          return name ? cx.addElement(cx.elt('Tag', pos, pos + 1 + name.length)) : -1
        }
        const find = (re: RegExp) => {
          re.lastIndex = i
          return re.exec(cx.text)
        }
        const match = (name: string, re: RegExp) => {
          const found = find(re)
          return found ? cx.addElement(cx.elt(name, pos, pos + found[0].length)) : -1
        }
        if (char === 123) {
          const found = blankAt(cx.text, i)
          return found ? cx.addElement(cx.elt('Blank', pos, pos + found[0].length)) : -1
        }
        if (char === 91) {
          if (cx.char(pos + 1) === 91) return match('Wiki', /\[\[[^\[\]\n]+\]\]/y)
          if (cx.char(pos + 1) === 94) return match('Footnote', /\[\^[^\s\[\]]+\]/y)
          if (!i || cx.text[i - 1] === '\n') return match('TaskShorthand', /\[[ xX]?\](?=[ \t\n]|$)/y)
        }
        if (char === 33 && cx.char(pos + 1) === 91) {
          // The end of a sentence with a footnote, and not a picture.
          if (find(/!\[\^[^\s\[\]]+\](?!\()/y)) return pos + 1
          return match('WikiEmbed', /!\[\[[^\[\]\n]+\]\]/y)
        }
        if (char === 61 && cx.char(pos + 1) === 61)
          return cx.addDelimiter(highlight, pos, pos + 2, true, true)
        if (char === 37 && cx.char(pos + 1) === 37) return match('NoteComment', /%%[\s\S]+?%%/y)
        if (char === 36) {
          if (cx.char(pos + 1) === 36) return match('InlineMath', /\$\$[^$\n]+\$\$/y)
          return match('InlineMath', /\$(?!\s)(?:\\[^\n]|[^$\\\n])+(?<!\s)\$(?!\d)/y)
        }
        return -1
      },
    },
  ],
}

// Install the input wrapper on the block parser itself, before markdown()
// wraps it in the mixed-language parser for HTML and fenced code.
const base = (commonmarkLanguage.parser as MarkdownParser).configure([GFM, extra])
export const markdownSupport = markdown({
  base: new Language(commonmarkLanguage.data, base),
  addKeymap: false,
  codeLanguages: languages,
  completeHTMLTags: false,
})

/**
 * The Markdown of a cell of a table. It has no blocks: "- " or "# " at its start is only text.
 */
export const cellLanguage = new Language(
  commonmarkLanguage.data,
  base.configure({
    remove: [
      'LinkReference',
      'IndentedCode',
      'FencedCode',
      'Blockquote',
      'HorizontalRule',
      'BulletList',
      'OrderedList',
      'ATXHeading',
      'HTMLBlock',
      'SetextHeading',
      'Table',
      'TaskList',
      'FolioFootnote',
      'FolioFrame',
      'FolioBlock',
    ],
  }),
)

// A line that holds only images or embeds, with optional indentation.
export const mediaLine = /^[ \t]*(?:(?:!\[\[[^\[\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]*\)|<img\b[^>\n]*>)[ \t]*)+$/i
