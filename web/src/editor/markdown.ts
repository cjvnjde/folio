import {
  autocompletion,
  type CompletionContext,
  type Completion,
  type CompletionSource,
} from '@codemirror/autocomplete'
import { Language, syntaxTree } from '@codemirror/language'
import { commonmarkLanguage, insertNewlineContinueMarkupCommand, markdown } from '@codemirror/lang-markdown'
import type { EditorState, StateCommand } from '@codemirror/state'
import { languages } from '@codemirror/language-data'
import type { Input, PartialParse, SyntaxNode } from '@lezer/common'
import { GFM, type MarkdownConfig, type MarkdownParser } from '@lezer/markdown'
import { tags } from '@lezer/highlight'
import { iconFolder } from '../pageIcons'
import { noteLink } from '../paths'
import { headings } from '../headings'
import { yamlStart } from '../properties'
import { blankAt } from '../blank'
import { tagAt } from '../tags'
import type { Entry } from '../api'
import type { EditorProps } from './types'
import { imagePath, picturePath, resolve, videoPath } from './embeds'
import { htmlLimit } from './htmlPreview'
import { icon, type IconName } from './icons'

// CommonMark HTML blocks end at the next blank line. A quoted srcdoc can
// contain those, headings and even fences. Look ahead before consuming any
// lines so incomplete input can't swallow the rest of the note.
const inputs = new WeakMap<PartialParse, Input>()
const frameStart = /^ {0,3}(?:(`{1,2})[ \t]*)?<iframe(?=\s|$)/i
const codeDelimiter = /^ {0,3}(`{1,2})[ \t]*$/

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
// Parse non-CommonMark spans in the Markdown parser so escaped markers,
// examples in code fences and ordinary incomplete input stay literal.
const extra: MarkdownConfig = {
  wrap(inner, input, _, ranges) {
    if (ranges.length === 1 && ranges[0].from === 0 && ranges[0].to === input.length) inputs.set(inner, input)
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
  ],
  parseBlock: [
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
        const yaml = cx.lineStart === 0 && /^\uFEFF?---\s*$/.test(line.text) && yamlStart.test(cx.peekLine())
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
        const match = (name: string, re: RegExp) => {
          re.lastIndex = i
          const found = re.exec(cx.text)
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
        if (char === 33 && cx.char(pos + 1) === 91) return match('WikiEmbed', /!\[\[[^\[\]\n]+\]\]/y)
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

const continueList = insertNewlineContinueMarkupCommand({ nonTightLists: false })

// A line that holds only images or embeds, with optional indentation.
export const mediaLine = /^[ \t]*(?:(?:!\[\[[^\[\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]*\)|<img\b[^>\n]*>)[ \t]*)+$/i

// Enter at the end of a list item's last line, such as an image under its
// text, starts the next item at the same level instead of a continuation.
function nextItem(target: Parameters<StateCommand>[0]) {
  const { state, dispatch } = target,
    { head } = state.selection.main
  const line = state.doc.lineAt(head)
  if (head !== line.to || !/\S/.test(line.text)) return false
  let item = syntaxTree(state).resolveInner(head, -1)
  while (item.parent && item.name !== 'ListItem') {
    if (/^(?:FencedCode|CodeBlock|Blockquote|HTMLBlock|Table)$/.test(item.name)) return false
    item = item.parent
  }
  if (item.name !== 'ListItem' || item.from >= line.from || item.to > line.to) return false
  const first = state.doc.lineAt(item.from)
  const marker = /^([ \t]*)(?:([-+*])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/.exec(
    first.text.slice(item.from - first.from),
  )
  if (!marker || !/^[ \t]*$/.test(first.text.slice(0, item.from - first.from))) return false
  const indent = first.text.slice(0, item.from - first.from) + marker[1]
  const number = marker[3] ? Number(marker[3]) + 1 : 0
  const insert =
    state.lineBreak +
    indent +
    (marker[2] ?? `${number}${marker[4]}`) +
    (marker[5].length > 4 ? ' ' : marker[5]) +
    (marker[6] ? '[ ] ' : '')
  const changes: { from: number; to?: number; insert: string }[] = [{ from: head, insert }]
  // Renumber the following items of an ordered list.
  if (number)
    for (
      let next = item.nextSibling, n = number + 1;
      next?.name === 'ListItem';
      next = next.nextSibling, n++
    ) {
      const at = /^[ \t]*\d{1,9}/.exec(state.sliceDoc(next.from, next.from + 16))
      if (!at) break
      const digits = /\d+/.exec(at[0])!
      changes.push({ from: next.from + digits.index, to: next.from + at[0].length, insert: String(n) })
    }
  dispatch(
    state.update({
      changes,
      selection: { anchor: head + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

// Enter on an empty line of a quote ends the quote there, as it ends a list
// on an empty item. In a nested quote it leaves the inner one.
function leaveQuote({ state, dispatch }: Parameters<StateCommand>[0]) {
  const { head } = state.selection.main
  const line = state.doc.lineAt(head)
  if (head !== line.to || !/^[ \t]*(?:>[ \t]*)+$/.test(line.text)) return false
  const mark = line.from + line.text.lastIndexOf('>')
  let node = syntaxTree(state).resolveInner(mark, 1),
    listed = false
  if (node.name !== 'QuoteMark') return false
  for (; node.parent; node = node.parent) listed ||= node.name === 'ListItem'
  // Outside a list, the spaces before the mark would indent the next line.
  const from = !listed && !/\S/.test(state.sliceDoc(line.from, mark)) ? line.from : mark
  dispatch(
    state.update({
      changes: { from, to: line.to },
      selection: { anchor: from },
      scrollIntoView: true,
      userEvent: 'delete',
    }),
  )
  return true
}

// Standard Markdown lists, including nested and numbered lists, use the
// Markdown command. Also continue shorthand without rewriting it on disk.
export const continueMarkdown: StateCommand = (target) => {
  const { state, dispatch } = target,
    { head, empty } = state.selection.main
  if (!empty) return false
  const line = state.doc.lineAt(head)
  if (leaveQuote(target) || nextItem(target)) return true
  const match = /^([ \t]*)([-+*][ \t]+)?(\[[ xX]?\])([ \t]*)(?=\S|$)/.exec(line.text)
  if (!match || head < line.from + match[0].length) return continueList(target)
  const marker = line.from + match[1].length + (match[2]?.length ?? 0)
  if (syntaxTree(state).resolve(marker + 1).name !== 'TaskShorthand') return continueList(target)
  const prefix = match[0].replace(/[xX]/, ' ')
  const exit = line.text.length === prefix.length
  const from = exit ? line.from : head
  const insert = exit ? '' : '\n' + prefix
  dispatch(
    state.update({
      changes: { from, to: head, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

// Wiki links keep names as written, escaping only what would end or split them.
export function wikiPath(path: string) {
  return path.replace(/[%#?\[\]|]/g, encodeURIComponent)
}

// The shortest wiki path that opens this file and no other: its name if possible.
export function wikiTarget(entry: Entry, source: string, entries: Entry[]) {
  const path = wikiPath(entry.kind === 'note' ? entry.path.replace(/\.md$/i, '') : entry.path)
  const target = [path.slice(path.lastIndexOf('/') + 1), path].find((target) => {
    const found = resolve(target, true, source, entries)
    return found.length === 1 && found[0].id === entry.id
  })
  return target ?? wikiPath(entry.path)
}

export function dragLink(entry: Entry, source: string, entries: Entry[]) {
  const embed = entry.kind === 'asset' && (picturePath.test(entry.path) || /\.html?$/i.test(entry.path))
  return `${embed ? '!' : ''}[[${wikiTarget(entry, source, entries)}]]`
}

export type Suggestion = Completion & { icon?: IconName }

// Shows the name of a file with its folder beside it. The start of the name
// matches best, until a slash asks for a path.
function suggestFile(entry: Entry, query: string, prefix = ''): Suggestion {
  const path = entry.kind === 'note' ? entry.path.replace(/\.md$/i, '') : entry.path
  const at = path.lastIndexOf('/')
  const name = path.slice(at + 1),
    folder = at > 0 ? path.slice(0, at) : undefined
  return {
    label: prefix + (folder && !query.includes('/') ? `${name} ${folder}` : path),
    displayLabel: name,
    detail: folder,
    icon:
      entry.kind === 'note'
        ? 'note'
        : imagePath.test(entry.path)
          ? 'image'
          : videoPath.test(entry.path)
            ? 'film'
            : 'file',
  }
}

function sameSearch(query: string, valid: RegExp) {
  return (text: string) => valid.test(text) && text.includes('/') === query.includes('/')
}

// Whether the text here is code, a link or another part that is taken as written.
export function literal(state: EditorState, pos: number) {
  for (let node: SyntaxNode | null = syntaxTree(state).resolve(pos, 1); node; node = node.parent)
    if (
      /^(InlineCode|FencedCode|CodeBlock|FrameBlock|FrameCode|Frontmatter|Comment|CommentBlock|NoteComment|HTMLBlock|HTMLTag|Link|Image|URL|Autolink|Wiki|WikiEmbed|InlineMath|DisplayMath)$/.test(
        node.name,
      )
    )
      return true
  return false
}

export function noteMentions(context: CompletionContext, path: string, entries: Entry[]) {
  const match = context.matchBefore(/@[^@\[\]\n`]*$/)
  if (!match) return null
  const { state } = context
  if (match.from && !/[\s([{“‘"']/.test(state.sliceDoc(match.from - 1, match.from))) return null
  if (literal(state, match.from)) return null
  const options: Suggestion[] = []
  for (const entry of entries) {
    if (entry.deleted || entry.kind !== 'note' || entry.path === path) continue
    options.push({ ...suggestFile(entry, match.text, '@'), apply: noteLink(path, entry.path) })
  }
  return { from: match.from, options, validFor: sameSearch(match.text, /^@[^@\[\]\n`]*$/) }
}

export function fileSuggestions(props: () => EditorProps) {
  return async function suggest(context: CompletionContext) {
    const match = context.matchBefore(/\[\[[^\[\]\n|]*/)
    if (!match) return noteMentions(context, props().doc.path, props().entries)
    for (let node = syntaxTree(context.state).resolve(match.from, 1); node;) {
      if (
        /^(?:InlineCode|FencedCode|CodeBlock|FrameBlock|FrameCode|Frontmatter|Comment|CommentBlock|NoteComment)$/.test(
          node.name,
        )
      )
        return null
      if (!node.parent) break
      node = node.parent
    }
    const { entries, doc, read } = props()
    const after = context.state.doc.sliceString(context.pos, context.pos + 2)
    const query = match.text.slice(2),
      hash = query.indexOf('#')
    const close = after.startsWith('|') || after === ']]' ? '' : after.startsWith(']') ? ']' : ']]'
    let from = match.from + 2
    const options: Suggestion[] = []
    if (hash === -1) {
      // Links mostly go to notes, and embeds to files.
      const first = context.state.sliceDoc(Math.max(0, match.from - 1), match.from) === '!' ? 'asset' : 'note'
      for (const entry of entries) {
        // As with "@", not the note itself. Page icons are the app's own files.
        if (entry.deleted || entry.kind === 'folder' || entry.id === doc.id) continue
        if (entry.path.startsWith(`${iconFolder}/`)) continue
        options.push({
          ...suggestFile(entry, query),
          boost: entry.kind === first ? 1 : 0,
          apply: wikiTarget(entry, doc.path, entries) + close,
        })
      }
      return { from, options, validFor: sameSearch(query, /^[^\[\]\n#|]*$/) }
    } else {
      const name = query.slice(0, hash)
      const matches = name ? resolve(name, true, doc.path, entries) : [doc]
      if (matches.length !== 1 || matches[0].kind !== 'note') return null
      let text: string
      try {
        text = matches[0].id === doc.id ? context.state.doc.toString() : (await read(matches[0].id)).text
      } catch {
        return null
      }
      if (context.aborted) return null
      from += hash + 1
      for (const heading of headings(text)) {
        options.push({
          label: heading.title,
          detail: `H${heading.level}`,
          apply: heading.slug + close,
          icon: 'heading',
        })
      }
      for (const block of text.matchAll(/(?:^|\s)(\^[\w-]+)[ \t]*$/gm))
        options.push({ label: block[1], apply: block[1] + close, icon: 'link' })
    }
    return { from, options, validFor: /^[^\[\]\n#|]*$/ }
  }
}

export function wikiPicker(props: () => EditorProps, extra: CompletionSource[] = []) {
  return autocompletion({
    override: [fileSuggestions(props), ...extra],
    activateOnTypingDelay: 65,
    maxRenderedOptions: 30,
    icons: false,
    addToOptions: [{ render: ({ icon: name }: Suggestion) => (name ? icon(name) : null), position: 20 }],
  })
}
