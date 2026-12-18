import { autocompletion, type CompletionContext, type Completion } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { insertNewlineContinueMarkupCommand, markdown } from '@codemirror/lang-markdown'
import type { StateCommand } from '@codemirror/state'
import { languages } from '@codemirror/language-data'
import { GFM, type MarkdownConfig } from '@lezer/markdown'
import { tags } from '@lezer/highlight'
import { headings } from '../headings'
import type { EditorProps, Entry } from '../types'
import { resolve } from './embeds'

const highlight = { resolve: 'Highlight', mark: 'HighlightMark' }
const underline = { resolve: 'Underline', mark: 'UnderlineMark' }
// Parse non-CommonMark spans in the Markdown parser so escaped markers,
// examples in code fences and ordinary incomplete input stay literal.
const extra: MarkdownConfig = {
  defineNodes: [
    { name: 'Wiki', style: tags.link },
    { name: 'WikiEmbed', style: tags.url },
    { name: 'Footnote', style: tags.labelName },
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
      name: 'FolioBlock',
      before: 'HorizontalRule',
      endLeaf: (_, line) => /^\$\$\s*$/.test(line.text),
      parse(cx, line) {
        const yaml =
          cx.lineStart === 0 &&
          /^\uFEFF?---\s*$/.test(line.text) &&
          /^\s*(?:#|[\w.-]+\s*:)/.test(cx.peekLine())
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
        if (char !== 91 && char !== 33 && char !== 61 && char !== 37 && char !== 36) return -1
        const i = pos - cx.offset
        const match = (name: string, re: RegExp) => {
          re.lastIndex = i
          const found = re.exec(cx.text)
          return found ? cx.addElement(cx.elt(name, pos, pos + found[0].length)) : -1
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

export const markdownSupport = markdown({
  extensions: [GFM, extra],
  addKeymap: false,
  codeLanguages: languages,
  completeHTMLTags: false,
})

const continueList = insertNewlineContinueMarkupCommand({ nonTightLists: false })

// Standard Markdown lists, including nested and numbered lists, use the
// Markdown command. Also continue shorthand without rewriting it on disk.
export const continueMarkdown: StateCommand = (target) => {
  const { state, dispatch } = target, { head, empty } = state.selection.main
  if (!empty) return false
  const line = state.doc.lineAt(head)
  const match = /^([ \t]*)([-+*][ \t]+)?(\[[ xX]?\])([ \t]*)(?=\S|$)/.exec(line.text)
  if (!match || head < line.from + match[0].length) return continueList(target)
  const marker = line.from + match[1].length + (match[2]?.length ?? 0)
  if (syntaxTree(state).resolve(marker + 1).name !== 'TaskShorthand') return continueList(target)
  const prefix = match[0].replace(/[xX]/, ' ')
  const exit = line.text.length === prefix.length
  const from = exit ? line.from : head
  const insert = exit ? '' : '\n' + prefix
  dispatch(state.update({
    changes: { from, to: head, insert },
    selection: { anchor: from + insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  }))
  return true
}

function wikiPath(path: string) {
  return path.replace(/[%#?\[\]|]/g, encodeURIComponent)
}

export function dragLink(entry: Entry) {
  const image = entry.kind === 'asset' && /\.(?:png|jpe?g|webp|gif|svg)$/i.test(entry.path)
  return `${image ? '!' : ''}[[${wikiPath(entry.path)}]]`
}

export function wikiPicker(props: () => EditorProps) {
  async function suggest(context: CompletionContext) {
    const match = context.matchBefore(/\[\[[^\[\]\n|]*/)
    if (!match) return null
    for (let node = syntaxTree(context.state).resolve(match.from, 1); node;) {
      if (
        /^(?:InlineCode|FencedCode|CodeBlock|Frontmatter|Comment|CommentBlock|NoteComment)$/.test(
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
    const options: Completion[] = []
    if (hash === -1) {
      for (const entry of entries) {
        if (entry.deleted || entry.kind === 'folder') continue
        const path = wikiPath(entry.path)
        options.push({
          label: entry.path,
          type: entry.kind === 'note' ? 'text' : 'file',
          apply: path + close,
        })
      }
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
          type: 'property',
        })
      }
      for (const block of text.matchAll(/(?:^|\s)(\^[\w-]+)[ \t]*$/gm))
        options.push({ label: block[1], apply: block[1] + close, type: 'reference' })
    }
    return { from, options, validFor: /^[^\[\]\n#|]*$/ }
  }
  return autocompletion({ override: [suggest], activateOnTypingDelay: 65, maxRenderedOptions: 30 })
}
